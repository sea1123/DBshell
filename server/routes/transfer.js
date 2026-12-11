import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError, normalizeDbError } from '../errors.js'
import { splitSql } from '../sql/split.js'
import { dumpDatabase, dumpFileName } from '../dump.js'
import { quoteIdent as quoteIdentByDialect } from '../ddl.js'
import {
  EXPORT_FORMATS, createWriter, exportFileName, formatMeta, parseCsv, parseJson, xlsxRowLimit,
} from '../transfer.js'

export const router = express.Router()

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

/** 按方言生成「单表导出」的 SELECT：引用符、schema 前缀与行数限制各不相同 */
export function buildExportSelect({ driver, database, schema, table, where, limit }) {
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

  if (dialect === 'mssql') {
    return `SELECT ${rowLimit > 0 ? `TOP (${rowLimit}) ` : ''}* FROM ${ref}${conditions}`
  }
  if (dialect === 'oracle' || dialect === 'dameng') {
    if (rowLimit <= 0) return `SELECT * FROM ${ref}${conditions}`
    const condition = where ? `(${where}) AND ROWNUM <= ${rowLimit}` : `ROWNUM <= ${rowLimit}`
    return `SELECT * FROM ${ref} WHERE ${condition}`
  }
  return `SELECT * FROM ${ref}${conditions}${rowLimit > 0 ? ` LIMIT ${rowLimit}` : ''}`
}

router.get('/export/formats', (req, res) => {
  res.json({ formats: EXPORT_FORMATS, xlsxRowLimit: xlsxRowLimit() })
})

/** 整库导出为 SQL 脚本（结构 + 数据），流式写出 */
router.get('/export/database', async (req, res, next) => {
  const connectionId = String(req.query.connectionId || '')
  if (!connectionId) return next(new HttpError(400, '缺少 connectionId'))

  const conn = getConnection(connectionId)
  const driver = getDriver(conn.driver)
  const database = String(req.query.database || conn.database || '')
  if (!database) return next(new HttpError(400, '请先选择数据库'))
  if (typeof driver.listTables !== 'function') {
    return next(new HttpError(400, `当前数据库类型不支持整库导出：${driver.meta.label}`))
  }

  res.setHeader('Content-Type', 'application/sql; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(dumpFileName(database))}"`)
  res.setHeader('Cache-Control', 'no-store')

  try {
    const stats = await dumpDatabase(conn, driver, database, (chunk) => {
      if (chunk) res.write(chunk)
    })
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

  if (!database) return next(new HttpError(400, '请先选择数据库'))
  if (!table) return next(new HttpError(400, '缺少表名'))

  const sql = buildExportSelect({ driver: conn.driver, database, schema, table, where, limit })

  const meta = formatMeta(format)
  let writer = null
  let rowCount = 0
  let columnNames = []

  try {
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
        if (!writer) return
        let buffer = ''
        for (const row of rows) {
          buffer += writer.row(row)
          rowCount += 1
          // 攒一会儿再发，减少 write 次数
          if (buffer.length > 64 * 1024) {
            write(buffer)
            buffer = ''
          }
        }
        write(buffer)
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
    if (content.length > 20 * 1024 * 1024) throw new HttpError(400, '文件太大（上限 20MB），请拆分后再导入')

    if (format === 'sql') {
      const statements = splitSql(content, conn.driver)
      const usable = statements.filter((sql) => sql.trim())
      if (!usable.length) throw new HttpError(400, '脚本里没有可执行的语句')
      await driver.executeDdl(conn, database, usable)
      return res.json({ ok: true, mode: 'sql', statements: usable.length, inserted: usable.length })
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
    if (content.length > 50 * 1024 * 1024) throw new HttpError(400, '文件太大（上限 50MB），请拆分后再导入')

    const stopOnError = body.stopOnError === true
    const statements = splitSql(content, conn.driver).filter((sql) => sql.trim())
    if (!statements.length) throw new HttpError(400, '脚本里没有可执行的语句')

    const results = []
    let okCount = 0
    let skipRest = false

    await driver.withClient(conn, connectDatabase, async (client) => {
      for (let index = 0; index < statements.length; index += 1) {
        if (skipRest) break
        const sql = statements[index]
        try {
          await driver.runStatement(client, sql, { database: connectDatabase, conn, timeoutMs: 120000 })
          okCount += 1
          results.push({ index, status: 'ok' })
        } catch (err) {
          const normalized = normalizeDbError(err)
          results.push({ index, status: 'error', sql: sql.slice(0, 500), error: normalized })
          if (stopOnError) skipRest = true
        }
      }
    })

    if (driver.clearCaches) driver.clearCaches()

    const failures = results.filter((item) => item.status === 'error')
    res.json({
      ok: failures.length === 0,
      total: statements.length,
      succeeded: okCount,
      failed: failures.length,
      stoppedEarly: skipRest,
      failures: failures.slice(0, 200),
    })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})