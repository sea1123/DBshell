import express from 'express'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError, normalizeDbError } from '../errors.js'
import { splitSql } from '../sql/split.js'
import { filterStatements, normalizeContentMode, contentModeLabel } from '../sql/content.js'
import { filterSqlFile } from '../sql/filter-file.js'
import { buildTableExportSchema, dumpDatabase, dumpFileName } from '../dump.js'
import { quoteIdent as quoteIdentByDialect } from '../ddl.js'
import { IMPORT_BODY_LIMIT, MAX_IMPORT_BYTES, MAX_IMPORT_MB } from '../config.js'
import { runMysqlCliImport, supportsMysqlCliDriver } from '../mysql-cli.js'
import { getExportJob, getExportJobFile, publicExportJob, startExportJob } from '../export-jobs.js'
import {
  EXPORT_FORMATS, createWriter, exportFileName, formatMeta, parseCsv, parseJson, xlsxRowLimit,
} from '../transfer.js'

export const router = express.Router()

/** 原始文本请求体：导入大文件时不再把内容 JSON 转义一遍 */
const rawImportBody = express.text({ type: () => true, limit: IMPORT_BODY_LIMIT })

function importSizeLimitMessage() {
  return `文件太大（上限 ${MAX_IMPORT_MB}MB），请拆分后再导入`
}

function assertImportSize(content) {
  const bytes = Buffer.byteLength(typeof content === 'string' ? content : String(content || ''), 'utf8')
  if (bytes > MAX_IMPORT_BYTES) throw new HttpError(400, importSizeLimitMessage())
  return bytes
}

function resolveConnection(body) {
  const connectionId = String(body.connectionId || '')
  if (!connectionId) throw new HttpError(400, '缺少 connectionId')
  const conn = getConnection(connectionId)
  const database = String(body.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')
  return { conn, database, driver: getDriver(conn.driver) }
}

function quoteIdent(name, driver) {
  const dialect = ['mariadb', 'tidb'].includes(driver) ? 'mysql' : driver
  return quoteIdentByDialect(name, dialect)
}

/** 单表导出列：不传表示导出全部列；传数组时去空、去重，空数组直接报错 */
function normalizeExportColumns(raw) {
  if (raw == null) return null
  if (!Array.isArray(raw)) throw new HttpError(400, '导出列参数不正确，应为列名数组')
  const names = []
  const seen = new Set()
  for (const item of raw) {
    const name = String(item ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  if (!names.length) throw new HttpError(400, '至少选择一列导出')
  return names
}

/** 校验所选列都存在于目标表，避免任务启动后 SQL 执行时才报错 */
async function resolveExportColumns(driver, conn, { database, schema, table, columns }) {
  if (!columns) return null
  if (typeof driver.listColumns !== 'function') return columns
  let tableColumns
  try {
    tableColumns = await driver.listColumns(conn, database, schema, table)
  } catch (err) {
    throw normalizeDbError(err)
  }
  if (!Array.isArray(tableColumns) || !tableColumns.length) {
    throw new HttpError(400, `目标表「${table}」不存在或没有列`)
  }
  const available = new Set(tableColumns.map((column) => String(column.name)))
  const missing = columns.filter((name) => !available.has(name))
  if (missing.length) throw new HttpError(400, `目标表没有这些列：${missing.join('、')}`)
  return columns
}

function parseQueryExportColumns(raw) {
  if (raw == null) return null
  if (Array.isArray(raw)) return raw
  const text = String(raw).trim()
  if (!text) return null
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed
    } catch {
      /* 不是 JSON，按逗号分隔继续解析 */
    }
  }
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 按方言生成「单表导出」的 SELECT：引用符、schema 前缀与行数限制各不相同 */
export function buildExportSelect({ driver, database, schema, table, where, limit, columns }) {
  const dialect = ['mariadb', 'tidb'].includes(driver) ? 'mysql' : driver
  const quote = (name) => quoteIdentByDialect(name, dialect)
  const schemaName = schema || (driver === 'postgres' ? 'public' : database)
  const ref =
    dialect === 'mysql'
      ? `${quote(database)}.${quote(table)}`
      : dialect === 'sqlite'
        ? quote(table)
      : `${quote(schemaName)}.${quote(table)}`
  const rowLimit = Number(limit) > 0 ? Math.floor(Number(limit)) : 0
  const conditions = where ? ` WHERE ${where}` : ''
  const selected = Array.isArray(columns)
    ? columns.map((name) => String(name ?? '').trim()).filter(Boolean)
    : []
  const selectList = selected.length ? selected.map((name) => quote(name)).join(', ') : '*'

  if (dialect === 'mssql') {
    return `SELECT ${rowLimit > 0 ? `TOP (${rowLimit}) ` : ''}${selectList} FROM ${ref}${conditions}`
  }
  if (dialect === 'oracle' || dialect === 'dameng') {
    if (rowLimit <= 0) return `SELECT ${selectList} FROM ${ref}${conditions}`
    const condition = where ? `(${where}) AND ROWNUM <= ${rowLimit}` : `ROWNUM <= ${rowLimit}`
    return `SELECT ${selectList} FROM ${ref} WHERE ${condition}`
  }
  return `SELECT ${selectList} FROM ${ref}${conditions}${rowLimit > 0 ? ` LIMIT ${rowLimit}` : ''}`
}

router.get('/export/formats', (req, res) => {
  res.json({ formats: EXPORT_FORMATS, xlsxRowLimit: xlsxRowLimit() })
})

/** 单表导出任务：把内容完整写进临时文件，进度按行累加 */
async function writeTableExport(
  conn,
  driver,
  { database, schema, table, format, where, limit, contentMode = 'all', columns = null },
  write,
  report,
) {
  let writer = null
  let rowCount = 0

  const mode = format === 'sql' ? normalizeContentMode(contentMode, 'data') : 'data'
  if (format === 'sql' && mode !== 'data') {
    report({ phase: '导出表结构', objectName: table, rows: 0 })
    const structure = await buildTableExportSchema(conn, driver, { database, schema, table })
    write(`-- ---------- 表 ${table} 表结构 ----------\n`)
    write(structure.drop)
    if (structure.create) write(structure.create)
    else write(`-- 无法获取 ${table} 的表结构（权限不足？）\n`)
    if (mode === 'schema') {
      report({ phase: '导出表结构', objectName: table, rows: 0 })
      return { rows: 0 }
    }
  }

  report({ phase: '导出数据', objectName: table, rows: 0 })
  const sql = buildExportSelect({ driver: conn.driver, database, schema, table, where, limit, columns })

  await driver.streamRows(conn, database, sql, {
    batchSize: 1000,
    limit: format === 'xlsx' ? xlsxRowLimit() : 0,
    onFields: (fields) => {
      const names = (fields || []).map((field) => field.name)
      writer = createWriter(format, {
        table,
        columns: names.map((name) => ({ name })),
        dialect: conn.driver,
      })
      write(writer.start())
    },
    onBatch: async (rows) => {
      if (!writer || !rows.length) return
      const text = writer.rows(rows)
      if (text) write(text)
      rowCount += rows.length
      report({ phase: '导出数据', objectName: table, rows: rowCount })
    },
  })

  if (!writer) {
    writer = createWriter(format, { table, columns: [], dialect: conn.driver })
    write(writer.start())
  }
  const tail = writer.end()
  if (tail) write(tail)
  report({ phase: '导出数据', objectName: table, rows: rowCount })
  return { rows: rowCount }
}

/**
 * 创建导出任务。任务在后台写入临时文件，完成后前端才下载；
 * 页面轮询进度，文件不会出现「正在下载却还没生成完」的半截状态。
 */
router.post('/export/jobs', async (req, res, next) => {
  try {
    const body = req.body || {}
    const kind = String(body.kind || 'database')
    const connectionId = String(body.connectionId || '')
    if (!connectionId) throw new HttpError(400, '缺少 connectionId')
    const conn = getConnection(connectionId)
    const driver = getDriver(conn.driver)
    const database = String(body.database || conn.database || '')
    if (!database) throw new HttpError(400, '请先选择数据库')

    if (kind === 'database') {
      if (typeof driver.listTables !== 'function') {
        throw new HttpError(400, `当前数据库类型不支持整库导出：${driver.meta.label}`)
      }
      const contentMode = normalizeContentMode(body.contentMode)
      const job = startExportJob({
        kind: 'database',
        fileName: dumpFileName(database),
        mime: 'application/sql; charset=utf-8',
        task: async (write, report) => {
          const stats = await dumpDatabase(conn, driver, database, write, {
            onProgress: report,
            contentMode,
          })
          write(
            `\n-- 导出完成：${stats.tables} 表 / ${stats.views} 视图 / ${stats.routines} 函数 / ${stats.triggers} 触发器，共 ${stats.rows} 行\n`,
          )
        },
      })
      return res.json(publicExportJob(job))
    }

    if (kind === 'table') {
      const table = String(body.table || '').trim()
      if (!table) throw new HttpError(400, '缺少表名')
      const format = String(body.format || 'csv').toLowerCase()
      if (!EXPORT_FORMATS.some((item) => item.value === format)) {
        throw new HttpError(400, `不支持的导出格式：${format}`)
      }
      const schema = String(body.schema || (conn.driver === 'postgres' ? 'public' : database))
      const where = String(body.where || '').trim()
      const limit = Number(body.limit) || 0
      let estimatedRows = Number(body.estimatedRows) || 0
      const contentMode = normalizeContentMode(body.contentMode, format === 'sql' ? 'data' : 'all')
      const exportsData = format !== 'sql' || contentMode !== 'schema'
      const columns = exportsData
        ? await resolveExportColumns(driver, conn, {
            database,
            schema,
            table,
            columns: normalizeExportColumns(body.columns),
          })
        : null
      if (format === 'sql' && contentMode === 'schema') estimatedRows = 0
      if (format === 'xlsx') estimatedRows = Math.min(estimatedRows || xlsxRowLimit(), xlsxRowLimit())
      const job = startExportJob({
        kind: 'table',
        fileName: exportFileName(table, format),
        mime: formatMeta(format).mime,
        estimatedRows,
        task: (write, report) =>
          writeTableExport(
            conn,
            driver,
            { database, schema, table, format, where, limit, contentMode, columns },
            write,
            report,
          ),
      })
      return res.json(publicExportJob(job))
    }

    throw new HttpError(400, `不支持的导出类型：${kind}`)
  } catch (err) {
    next(err)
  }
})

router.get('/export/jobs/:id', (req, res, next) => {
  const job = getExportJob(req.params.id)
  if (!job) return next(new HttpError(404, '导出任务不存在或已过期'))
  res.json(publicExportJob(job))
})

router.get('/export/jobs/:id/download', (req, res, next) => {
  const job = getExportJob(req.params.id)
  if (!job) return next(new HttpError(404, '导出任务不存在或已过期'))
  if (job.status !== 'done') {
    return next(new HttpError(409, job.status === 'error' ? '导出失败，没有可下载的文件' : '导出还没有完成'))
  }
  const filePath = getExportJobFile(job)
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return next(new HttpError(404, '导出文件已被清理，请重新导出'))
  }
  res.setHeader('Content-Type', job.mime)
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(job.fileName)}"`)
  res.setHeader('Content-Length', stat.size)
  res.setHeader('Cache-Control', 'no-store')
  const stream = fs.createReadStream(filePath)
  stream.on('error', (err) => {
    if (!res.headersSent) next(err)
    else res.destroy(err)
  })
  stream.pipe(res)
})

/** 整库导出为 SQL 脚本（结构 + 数据），流式写出 */
router.get('/export/database', async (req, res, next) => {
  const connectionId = String(req.query.connectionId || '')
  if (!connectionId) return next(new HttpError(400, '缺少 connectionId'))

  const conn = getConnection(connectionId)
  const driver = getDriver(conn.driver)
  const database = String(req.query.database || conn.database || '')
  const contentMode = normalizeContentMode(req.query.contentMode)
  if (!database) return next(new HttpError(400, '请先选择数据库'))
  if (typeof driver.listTables !== 'function') {
    return next(new HttpError(400, `当前数据库类型不支持整库导出：${driver.meta.label}`))
  }

  res.setHeader('Content-Type', 'application/sql; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(dumpFileName(database))}"`)
  res.setHeader('Cache-Control', 'no-store')

  try {
    const stats = await dumpDatabase(
      conn,
      driver,
      database,
      (chunk) => {
        if (chunk) res.write(chunk)
      },
      { contentMode },
    )
    res.write(
      `\n-- 导出完成：${stats.tables} 表 / ${stats.views} 视图 / ${stats.routines} 函数 / ${stats.triggers} 触发器，共 ${stats.rows} 行\n`,
    )
    res.end()
  } catch (err) {
    // 已经发了响应头就没法再改状态码，只能把错误写进脚本末尾
    if (res.headersSent) {
      res.write(`\n-- 导出中断：${err?.message || err}\n`)
      res.end()
      return
    }
    next(normalizeDbError(err))
  }
})

/**
 * 导出整表：流式写出，边读边发，不把结果攒在内存里。
 * 只有 xlsx 例外——它必须整份生成再打包。
 */
router.get('/export', async (req, res, next) => {
  const connectionId = String(req.query.connectionId || '')
  if (!connectionId) return next(new HttpError(400, '缺少 connectionId'))

  const conn = getConnection(connectionId)
  const driver = getDriver(conn.driver)
  const database = String(req.query.database || conn.database || '')
  const table = String(req.query.table || '').trim()
  const schema = String(req.query.schema || (conn.driver === 'postgres' ? 'public' : database))
  const format = String(req.query.format || 'csv').toLowerCase()
  const where = String(req.query.where || '').trim()
  const limit = Number(req.query.limit) || 0
  const rawColumns = parseQueryExportColumns(req.query.columns)

  if (!database) return next(new HttpError(400, '请先选择数据库'))
  if (!table) return next(new HttpError(400, '缺少表名'))

  const meta = formatMeta(format)
  let writer = null
  let rowCount = 0
  let columnNames = []

  try {
    const columns = rawColumns
      ? await resolveExportColumns(driver, conn, {
          database,
          schema,
          table,
          columns: normalizeExportColumns(rawColumns),
        })
      : null
    const sql = buildExportSelect({ driver: conn.driver, database, schema, table, where, limit, columns })
    res.setHeader('Content-Type', meta.mime)
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(exportFileName(table, format))}"`)
    res.setHeader('Cache-Control', 'no-store')

    const write = (chunk) => {
      if (chunk) res.write(chunk)
    }

    await driver.streamRows(conn, database, sql, {
      batchSize: 1000,
      limit: format === 'xlsx' ? xlsxRowLimit() : 0,
      onFields: (fields) => {
        // 必须先拿到真实列名才能写表头
        columnNames = (fields || []).map((field) => field.name)
        writer = createWriter(format, {
          table,
          columns: columnNames.map((name) => ({ name })),
          dialect: conn.driver,
        })
        write(writer.start())
      },
      onBatch: async (rows) => {
        if (!writer || !rows.length) return
        const text = writer.rows(rows)
        if (text) write(text)
        rowCount += rows.length
      },
    })

    if (!writer) {
      // 表是空的，或者字段事件没触发：补一个只有表头的文件
      writer = createWriter(format, { table, columns: [], dialect: conn.driver })
      write(writer.start())
    }
    const tail = writer.end()
    if (tail) write(tail)
    res.end()
  } catch (err) {
    if (res.headersSent) {
      res.end()
      return
    }
    next(err)
  }
})

/** 解析上传内容：CSV / JSON / SQL 脚本 */
function parseContent(content, format, options) {
  const text = String(content || '')
  if (!text.trim()) throw new HttpError(400, '文件是空的')

  if (format === 'json') return parseJson(text)
  if (format === 'csv' || format === 'txt') {
    return parseCsv(text, {
      delimiter: options.delimiter || (format === 'txt' ? '\t' : ','),
      hasHeader: options.hasHeader !== false,
    })
  }
  throw new HttpError(400, `不支持的导入格式：${format}`)
}

/** 整库导入核心循环：执行语句、收集失败项，并给调用方回调进度 */
async function executeImportStatements({
  conn,
  driver,
  database,
  connectDatabase,
  statements,
  stopOnError,
  transaction = false,
  onProgress,
}) {
  let okCount = 0
  let skipRest = false
  const failures = []
  let rolledBack = false
  let committed = false

  await driver.withClient(conn, connectDatabase, async (client, session) => {
    if (transaction) await client.query('BEGIN')
    try {
      for (let index = 0; index < statements.length; index += 1) {
        if (skipRest) break
        const sql = statements[index]
        try {
          await driver.runStatement(client, sql, { database: connectDatabase, conn, timeoutMs: 120000 })
          okCount += 1
        } catch (err) {
          failures.push({ index, status: 'error', sql: sql.slice(0, 500), error: normalizeDbError(err) })
          // 整体事务要能回滚：第一条失败就停；非事务保持原来的「遇错继续/停止」开关
          if (stopOnError || transaction) skipRest = true
        }
        if (onProgress) {
          try {
            onProgress({
              index: index + 1,
              total: statements.length,
              succeeded: okCount,
              failed: failures.length,
            })
          } catch {
            /* 进度回调不能影响导入 */
          }
        }
      }

      if (transaction) {
        if (failures.length) {
          try {
            await client.query('ROLLBACK')
            rolledBack = true
          } catch {
            if (session) session.discard = true
          }
        } else {
          try {
            await client.query('COMMIT')
            committed = true
          } catch (err) {
            if (session) session.discard = true
            failures.push({
              index: statements.length,
              status: 'error',
              sql: 'COMMIT',
              error: normalizeDbError(err),
            })
          }
        }
      }
    } catch (err) {
      if (transaction) {
        try {
          await client.query('ROLLBACK')
          rolledBack = true
        } catch {
          if (session) session.discard = true
        }
      }
      throw err
    }
  })

  if (driver.clearCaches) driver.clearCaches()
  return {
    ok: failures.length === 0,
    total: statements.length,
    succeeded: okCount,
    failed: failures.length,
    stoppedEarly: skipRest,
    failures: failures.slice(0, 200),
    rolledBack,
    committed,
  }
}

function beginProgressStream(res) {
  res.status(200)
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()
  res.on('error', () => {
    /* 客户端断开时忽略后续写入 */
  })
}

function writeProgressEvent(res, event) {
  if (res.writableEnded || res.destroyed) return
  try {
    res.write(`${JSON.stringify(event)}\n`)
  } catch {
    /* 连接已经断开 */
  }
}

function readBool(value) {
  return value === true || value === '1' || value === 'true'
}

/** 把 mysql 命令行客户端失败整理成一条前端可直接展示的错误 */
function mysqlCliErrorPayload(err) {
  if (err?.code === 'MYSQL_CLI_FAILED') {
    const stderr = String(err.stderr || '').trim()
    const clipped = stderr.length > 4000 ? `${stderr.slice(0, 4000)}\n…（错误输出较长，已截断）` : stderr
    // --force（遇错继续）时 mysql 可能以 0 退出、只在 stderr 里报 ERROR，所以这里两种都覆盖
    const prefix = err.transaction
      ? `mysql 命令行导入失败（整体事务未提交，退出码 ${err.exitCode}）`
      : err.continuedAfterError
        ? `mysql 命令行客户端报告了${Number(err.errorCount) > 1 ? ` ${err.errorCount} 个` : ''} SQL 错误（已按「遇错继续」执行后续语句）`
        : `mysql 命令行导入失败（退出码 ${err.exitCode}）`
    const txNote = err.transaction
      ? '\n（整体事务已随连接关闭回滚；MySQL 的 DDL 会隐式提交，无法回滚）'
      : ''
    return {
      message: `${clipped ? `${prefix}：\n${clipped}` : prefix}${txNote}`,
      code: err.code,
    }
  }
  return normalizeDbError(err)
}

/**
 * 导入数据到表。
 * 结构化格式（CSV/JSON）走批量 INSERT；SQL 脚本按语句顺序执行。
 */
router.post('/import', async (req, res, next) => {
  try {
    const body = req.body || {}
    const { conn, database, driver } = resolveConnection(body)
    const table = String(body.table || '').trim()
    const format = String(body.format || 'csv').toLowerCase()
    if (!table) throw new HttpError(400, '缺少表名')

    const content = String(body.content || '')
    if (!content) throw new HttpError(400, '没有读到文件内容')
    assertImportSize(content)

    if (format === 'sql') {
      const contentMode = normalizeContentMode(body.contentMode)
      const transaction = body.transaction === true
      const statements = splitSql(content, conn.driver).filter((sql) => sql.trim())
      const usable = filterStatements(statements, contentMode, conn.driver)
      if (!usable.length) {
        throw new HttpError(
          400,
          contentMode === 'all'
            ? '脚本里没有可执行的语句'
            : `按所选内容（${contentModeLabel(contentMode)}）没有可执行的语句`,
        )
      }
      const result = await executeImportStatements({
        conn,
        driver,
        database,
        connectDatabase: database,
        statements: usable,
        stopOnError: true,
        transaction,
      })
      if (!result.ok) {
        const first = result.failures?.[0]
        const suffix = result.rolledBack ? '（已整体回滚）' : ''
        throw new HttpError(
          400,
          `第 ${(first?.index ?? 0) + 1} 条语句失败：${first?.error?.message || '导入失败'}${suffix}`,
        )
      }
      return res.json({ ok: true, mode: 'sql', statements: usable.length, inserted: result.succeeded })
    }

    const parsed = parseContent(content, format, body.options || {})
    if (!parsed.rows.length) return res.json({ ok: true, inserted: 0, skipped: 0, columns: parsed.columns, message: '没有数据行' })

    const targetColumns = Array.isArray(body.columns) && body.columns.length ? body.columns : parsed.columns
    const result = await driver.bulkInsert(conn, database, {
      schema: body.schema ? String(body.schema) : undefined,
      table,
      columns: targetColumns,
      rows: parsed.rows,
    })

    res.json({ ok: true, mode: format, inserted: result.inserted, columns: targetColumns, total: parsed.rows.length })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    const normalized = normalizeDbError(err)
    res.status(400).json({ ok: false, error: normalized })
  }
})

/**
 * 整库导入：把一份 .sql 脚本按语句逐条执行。
 * 默认「遇错继续」，把失败的语句和原因一并返回，方便用户改脚本后重跑。
 */
router.post('/import/database', async (req, res, next) => {
  try {
    const body = req.body || {}
    const connectionId = String(body.connectionId || '')
    if (!connectionId) throw new HttpError(400, '缺少 connectionId')
    const conn = getConnection(connectionId)
    const driver = getDriver(conn.driver)
    // 整库还原脚本通常自带 CREATE DATABASE / USE，所以这里允许「还没选库」：
    // MySQL 可以不选库就连接；PostgreSQL 没有库连不上，退回到维护库 postgres。
    const database = String(body.database || conn.database || '')
    const connectDatabase = database || (conn.driver === 'postgres' ? 'postgres' : '')

    const content = String(body.content || '')
    if (!content.trim()) throw new HttpError(400, '没有读到文件内容')
    assertImportSize(content)

    const stopOnError = body.stopOnError === true
    const contentMode = normalizeContentMode(body.contentMode)
    const transaction = body.transaction === true
    const allStatements = splitSql(content, conn.driver).filter((sql) => sql.trim())
    const statements = filterStatements(allStatements, contentMode, conn.driver)
    if (!statements.length) {
      throw new HttpError(
        400,
        contentMode === 'all'
          ? '脚本里没有可执行的语句'
          : `按所选内容（${contentModeLabel(contentMode)}）没有可执行的语句`,
      )
    }

    res.json(
      await executeImportStatements({
        conn,
        driver,
        database,
        connectDatabase,
        statements,
        stopOnError,
        transaction,
      }),
    )
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/**
 * SQL 脚本导入：不走浏览器上传，直接让本机 mysql 客户端读本地文件。
 *
 * - 界面在 MySQL 系连接上可选用；> MAX_IMPORT_MB 的 .sql 自动走这里；
 * - contentMode = 'schema' | 'data' 时先流式过滤成临时 SQL 文件再交给 mysql；
 * - transaction = true 时用 --init-command=SET autocommit=0 包住整个脚本，成功末尾 COMMIT，
 *   出错（mysql 不加 --force）立即退出、连接关闭回滚；MySQL 的 DDL 会隐式提交，DDL 无法回滚。
 * 等价命令：mysql -u用户名 -p 数据库名 < 文件.sql（密码通过临时选项文件传递）。
 * 响应仍是 NDJSON 进度流，前端沿用导入进度条。
 */
router.post('/import/database/cli', async (req, res, next) => {
  let conn
  let database
  let filePath
  let fileStat
  let importPath
  let stopOnError
  let contentMode
  let transaction
  let filterDir = null
  try {
    const body = req.body || {}
    const connectionId = String(body.connectionId || '')
    if (!connectionId) throw new HttpError(400, '缺少 connectionId')
    conn = getConnection(connectionId)
    if (!supportsMysqlCliDriver(conn.driver)) {
      throw new HttpError(
        400,
        `只有 MySQL / MariaDB / TiDB 连接可以用本机 mysql 命令导入（当前：${conn.driver}）`,
      )
    }
    filePath = String(body.filePath || '').trim()
    if (!filePath) throw new HttpError(400, '缺少 SQL 文件路径')
    if (!path.isAbsolute(filePath)) throw new HttpError(400, '请填写 SQL 文件的绝对路径')
    try {
      fileStat = fs.statSync(filePath)
    } catch {
      throw new HttpError(400, `找不到 SQL 文件：${filePath}`)
    }
    if (!fileStat.isFile()) throw new HttpError(400, `路径不是文件：${filePath}`)
    database = String(body.database || conn.database || '')
    stopOnError = body.stopOnError === true
    contentMode = normalizeContentMode(body.contentMode)
    transaction = body.transaction === true
    importPath = filePath

    if (contentMode !== 'all') {
      filterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sql-filter-'))
      importPath = path.join(filterDir, 'filtered.sql')
      const filtered = await filterSqlFile({
        sourcePath: filePath,
        destPath: importPath,
        dialect: conn.driver,
        contentMode,
      })
      if (!filtered.matched) {
        throw new HttpError(400, `按所选内容（${contentModeLabel(contentMode)}）没有可执行的语句`)
      }
    }
  } catch (err) {
    if (filterDir) {
      try {
        fs.rmSync(filterDir, { recursive: true, force: true })
      } catch {
        /* 忽略 */
      }
    }
    return next(err instanceof HttpError ? err : normalizeDbError(err))
  }

  const displayTotal = fileStat.size
  beginProgressStream(res)
  writeProgressEvent(res, { type: 'phase', phase: 'cli', message: '正在启动本机 mysql 客户端…' })
  writeProgressEvent(res, {
    type: 'start',
    phase: 'cli',
    totalBytes: displayTotal,
    message: '正在通过 mysql 客户端导入…',
  })

  const controller = new AbortController()
  res.on('close', () => {
    // 页面被关掉 / 刷新时别把 mysql 子进程留在后台继续跑
    if (!res.writableEnded) controller.abort()
  })
  let lastSent = 0
  try {
    const result = await runMysqlCliImport({
      conn,
      database,
      filePath: importPath,
      stopOnError,
      transaction,
      signal: controller.signal,
      onProgress: ({ bytes, totalBytes, percent, elapsedMs }) => {
        const now = Date.now()
        if (percent >= 99 || now - lastSent >= 250) {
          lastSent = now
          // 过滤后的文件更小：把进度换算回用户选的原始文件大小，界面数字不会跳变
          const shownBytes =
            totalBytes > 0 && totalBytes !== displayTotal
              ? Math.min(displayTotal, Math.floor((bytes / totalBytes) * displayTotal))
              : bytes
          writeProgressEvent(res, {
            type: 'progress',
            phase: 'cli',
            bytes: shownBytes,
            totalBytes: displayTotal,
            percent,
            elapsedMs,
          })
        }
      },
    })
    writeProgressEvent(res, {
      type: 'result',
      result: {
        ok: true,
        mode: 'cli',
        exitCode: result.exitCode,
        bytes: fileStat.size,
        durationMs: result.durationMs,
        database: database || null,
        contentMode,
        transaction: transaction ? { wrapped: true, rolledBack: false, committed: true } : undefined,
        message: 'mysql 命令行导入完成',
      },
    })
    res.end()
  } catch (err) {
    writeProgressEvent(res, { type: 'error', error: mysqlCliErrorPayload(err) })
    res.end()
  } finally {
    if (filterDir) {
      try {
        fs.rmSync(filterDir, { recursive: true, force: true })
      } catch {
        /* 忽略 */
      }
    }
  }
})

/**
 * 整库导入（带进度）：请求体是原始 SQL 文本，响应是逐行 JSON（NDJSON）。
 * 前端据此显示「已执行 X / 总数 条」；最终 result 事件与老的 JSON 接口结构一致。
 */
router.post('/import/database/stream', rawImportBody, async (req, res, next) => {
  let conn
  let driver
  let database
  let connectDatabase
  let content
  try {
    content = typeof req.body === 'string' ? req.body : ''
    if (!content.trim()) throw new HttpError(400, '没有读到文件内容')
    assertImportSize(content)
    const connectionId = String(req.query.connectionId || '')
    if (!connectionId) throw new HttpError(400, '缺少 connectionId')
    conn = getConnection(connectionId)
    driver = getDriver(conn.driver)
    database = String(req.query.database || conn.database || '')
    // 整库还原脚本可能自带 CREATE DATABASE / USE，允许没选库
    connectDatabase = database || (conn.driver === 'postgres' ? 'postgres' : '')
  } catch (err) {
    return next(err instanceof HttpError ? err : normalizeDbError(err))
  }

  beginProgressStream(res)
  writeProgressEvent(res, { type: 'phase', phase: 'parse', message: '正在解析 SQL 脚本…' })
  try {
    const contentMode = normalizeContentMode(req.query.contentMode)
    const transaction = readBool(req.query.transaction)
    const allStatements = splitSql(content, conn.driver).filter((sql) => sql.trim())
    const statements = filterStatements(allStatements, contentMode, conn.driver)
    if (!statements.length) {
      writeProgressEvent(res, {
        type: 'error',
        error: {
          message:
            contentMode === 'all'
              ? '脚本里没有可执行的语句'
              : `按所选内容（${contentModeLabel(contentMode)}）没有可执行的语句`,
        },
      })
      res.end()
      return
    }
    writeProgressEvent(res, { type: 'start', phase: 'execute', total: statements.length })
    let lastSent = 0
    const result = await executeImportStatements({
      conn,
      driver,
      database,
      connectDatabase,
      statements,
      stopOnError: readBool(req.query.stopOnError),
      transaction,
      onProgress: (progress) => {
        const now = Date.now()
        if (progress.index === progress.total || now - lastSent >= 250) {
          lastSent = now
          writeProgressEvent(res, {
            type: 'progress',
            phase: 'execute',
            ...progress,
            percent: progress.total ? Math.floor((progress.index / progress.total) * 100) : 100,
          })
        }
      },
    })
    writeProgressEvent(res, { type: 'result', result })
    res.end()
  } catch (err) {
    writeProgressEvent(res, { type: 'error', error: normalizeDbError(err) })
    res.end()
  }
})

/**
 * 单表导入（带进度）：请求体是原始文件文本，元数据走查询参数。
 * SQL 模式仍按驱动 executeDdl 执行；CSV / JSON 的批量写入每个批次回报一次进度。
 */
router.post('/import/stream', rawImportBody, async (req, res, next) => {
  let conn
  let driver
  let database
  let schema
  let table
  let format
  let content
  let columns
  let options
  try {
    content = typeof req.body === 'string' ? req.body : ''
    if (!content) throw new HttpError(400, '没有读到文件内容')
    assertImportSize(content)
    const resolved = resolveConnection({
      connectionId: req.query.connectionId,
      database: req.query.database,
    })
    conn = resolved.conn
    driver = resolved.driver
    database = resolved.database
    table = String(req.query.table || '').trim()
    if (!table) throw new HttpError(400, '缺少表名')
    format = String(req.query.format || 'csv').toLowerCase()
    schema = String(req.query.schema || (conn.driver === 'postgres' ? 'public' : database))
    options = {
      delimiter: req.query.delimiter ? String(req.query.delimiter) : undefined,
      hasHeader: req.query.hasHeader === undefined ? true : readBool(req.query.hasHeader),
    }
    if (req.query.columns) {
      try {
        const parsedColumns = JSON.parse(String(req.query.columns))
        if (Array.isArray(parsedColumns)) columns = parsedColumns.map(String)
      } catch {
        throw new HttpError(400, '列名参数格式不正确')
      }
    }
  } catch (err) {
    return next(err instanceof HttpError ? err : normalizeDbError(err))
  }

  beginProgressStream(res)
  writeProgressEvent(res, { type: 'phase', phase: 'parse', message: '正在读取导入内容…' })
  try {
    if (format === 'sql') {
      const contentMode = normalizeContentMode(req.query.contentMode)
      const transaction = readBool(req.query.transaction)
      const allStatements = splitSql(content, conn.driver).filter((sql) => sql.trim())
      const statements = filterStatements(allStatements, contentMode, conn.driver)
      if (!statements.length) {
        writeProgressEvent(res, {
          type: 'error',
          error: {
            message:
              contentMode === 'all'
                ? '脚本里没有可执行的语句'
                : `按所选内容（${contentModeLabel(contentMode)}）没有可执行的语句`,
          },
        })
        res.end()
        return
      }
      writeProgressEvent(res, { type: 'start', phase: 'sql', total: statements.length })
      let lastSent = 0
      const result = await executeImportStatements({
        conn,
        driver,
        database,
        connectDatabase: database,
        statements,
        stopOnError: true,
        transaction,
        onProgress: (progress) => {
          const now = Date.now()
          if (progress.index === progress.total || now - lastSent >= 250) {
            lastSent = now
            writeProgressEvent(res, {
              type: 'progress',
              phase: 'sql',
              ...progress,
              percent: progress.total ? Math.floor((progress.index / progress.total) * 100) : 100,
            })
          }
        },
      })
      if (!result.ok) {
        const first = result.failures?.[0]
        const suffix = result.rolledBack ? '（已整体回滚）' : ''
        writeProgressEvent(res, {
          type: 'error',
          error: {
            message: `第 ${(first?.index ?? 0) + 1} 条语句失败：${first?.error?.message || '导入失败'}${suffix}`,
            code: first?.error?.code,
          },
        })
      } else {
        writeProgressEvent(res, {
          type: 'result',
          result: {
            ok: true,
            mode: 'sql',
            statements: statements.length,
            inserted: result.succeeded,
            total: result.total,
            succeeded: result.succeeded,
            failed: 0,
            stoppedEarly: false,
            failures: [],
            rolledBack: false,
            committed: result.committed,
          },
        })
      }
      res.end()
      return
    }

    const parsed = parseContent(content, format, options)
    if (!parsed.rows.length) {
      writeProgressEvent(res, {
        type: 'result',
        result: { ok: true, inserted: 0, skipped: 0, columns: parsed.columns, message: '没有数据行' },
      })
      res.end()
      return
    }
    const targetColumns = columns && columns.length ? columns : parsed.columns
    const total = parsed.rows.length
    writeProgressEvent(res, { type: 'start', phase: 'insert', total })
    let lastSent = 0
    const result = await driver.bulkInsert(conn, database, {
      schema,
      table,
      columns: targetColumns,
      rows: parsed.rows,
      onProgress: (progress) => {
        const inserted = Number(progress?.inserted) || 0
        const now = Date.now()
        if (inserted >= total || now - lastSent >= 250) {
          lastSent = now
          writeProgressEvent(res, {
            type: 'progress',
            phase: 'insert',
            inserted,
            total,
            percent: total ? Math.floor((inserted / total) * 100) : 100,
          })
        }
      },
    })
    writeProgressEvent(res, {
      type: 'result',
      result: {
        ok: true,
        mode: format,
        inserted: result.inserted,
        columns: targetColumns,
        total,
      },
    })
    res.end()
  } catch (err) {
    writeProgressEvent(res, { type: 'error', error: normalizeDbError(err) })
    res.end()
  }
})
