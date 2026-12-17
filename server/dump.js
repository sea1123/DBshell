/**
 * 整库导出为 SQL 脚本（结构 + 数据）。
 *
 * 设计取向：宁可「够用且可读」也不要「假装能完美还原」。
 * - 表：DROP TABLE + CREATE TABLE
 *     MySQL 用 SHOW CREATE TABLE 原样还原；
 *     PostgreSQL / SQL Server / Oracle / 达梦 / SQLite 用 describeTable 的列信息重拼。
 * - 视图 / 函数 / 存储过程 / 触发器：各驱动用 describeObject 取定义。
 * - 数据：每批 500 行合并成一条多行 INSERT（Oracle / 达梦保持单行），边读边写。
 * - 内容：支持 contentMode = 'all' | 'schema' | 'data'（结构 / 数据 / 两者）。
 *
 * 明确不支持：外键依赖顺序、用户/权限、事件调度、序列。
 * Oracle / 达梦的 DROP 用匿名块包一层，避免对象不存在时中断整个导入。
 */

import { createTableSql, quoteIdent, quoteString } from './ddl.js'
import { createWriter, safeFileName } from './transfer.js'
import { contentModeLabel, normalizeContentMode } from './sql/content.js'

/** 每批取多少行去拼 INSERT */
const ROW_BATCH = 500

/** 别名驱动归一到协议方言 */
function dialectOf(conn) {
  return ['mariadb', 'tidb'].includes(conn.driver) ? 'mysql' : conn.driver
}

const DIALECT_LABEL = {
  mysql: 'MySQL / MariaDB',
  postgres: 'PostgreSQL',
  mssql: 'SQL Server',
  oracle: 'Oracle',
  dameng: '达梦 DM8',
  sqlite: 'SQLite',
}

function header(conn, dialect, database, tables, views, routines, triggers, contentMode = 'all') {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const includeSchema = normalizeContentMode(contentMode) !== 'data'
  const includeData = normalizeContentMode(contentMode) !== 'schema'
  const importHint = {
    mysql: '可用 mysql 客户端直接导入',
    postgres: '需要先手动建好数据库再执行（psql -f）',
    mssql: '用 SSMS 或 sqlcmd 执行；脚本已带 USE [库名]',
    oracle: '需要先建好目标用户/模式，再用 SQL*Plus 或 DBeaver 执行',
    dameng: '需要先建好目标模式，再用 disql 或 DBeaver 执行',
    sqlite: '用 sqlite3 客户端直接对目标 .db 文件执行',
  }[dialect]
  const lines = [
    `-- DBShell 整库导出`,
    `-- 数据库：${database}`,
    `-- 类型：${DIALECT_LABEL[dialect] || dialect}`,
    `-- 时间：${now}`,
    `-- 内容：${contentModeLabel(contentMode)}`,
    `-- 范围：${tables} 张表${includeSchema ? `，${views} 个视图，${routines} 个函数/存储过程，${triggers} 个触发器` : '（只导出数据）'}`,
    `--`,
    `-- 说明：`,
    `--   1. ${importHint}；`,
    `--   2. 顺序是「表 → 视图 → 函数 → 触发器」，不包含用户/权限/事件/序列；`,
    ...(includeData ? [`--   3. 数据按每批 ${ROW_BATCH} 行合并成多行 INSERT。`] : []),
    '',
  ]
  if (dialect === 'mysql') {
    lines.push('SET NAMES utf8mb4;', 'SET FOREIGN_KEY_CHECKS=0;', '')
  }
  return `${lines.join('\n')}\n`
}

/**
 * MySQL 的 SHOW CREATE 结果列数不固定：
 *   SHOW CREATE TABLE   → (Table, Create Table)
 *   SHOW CREATE VIEW    → (View, Create View, character_set_client, collation_connection)
 *   SHOW CREATE TRIGGER → (Trigger, sql_mode, SQL Original Statement, ...)  ← 第 2 列是 sql_mode！
 * 所以不能死取第 2 列，改成优先找以 CREATE 开头的那一列。
 */
function showCreateValue(rows) {
  if (!Array.isArray(rows) || !rows.length) return null
  const first = rows[0]
  const values = Array.isArray(first) ? first : first && typeof first === 'object' ? Object.values(first) : []
  for (const value of values) {
    const text = value == null ? '' : String(value)
    if (/^\s*CREATE\b/i.test(text)) return text
  }
  // 没找到就退回「第二列」，兼容 TABLE/VIEW 的常规形态
  return values.length > 1 && values[1] != null ? String(values[1]) : values[0] != null ? String(values[0]) : null
}

/**
 * 去掉 DEFINER=user@host。导出脚本常要在别的机器/账号上还原，
 * 带着原来的 DEFINER 会遇到「没有 SUPER 权限」或「用户不存在」直接失败。
 */
function stripDefiner(ddl) {
  return String(ddl || '').replace(/\bDEFINER\s*=\s*`?[^`@\s]*`?@`?[^\s`]*`?\s*/gi, '')
}

/** SQL 语句统一补分号（定义语句里可能已经带了） */
function withSemicolon(sql) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '')
  return text ? `${text};` : ''
}

/** Oracle / 达梦没有 DROP ... IF EXISTS，用匿名块吞掉 ORA-00942 / DM 对应错误 */
function dropBlock(dialect, kind, ref) {
  return (
    `BEGIN\n` +
    `  EXECUTE IMMEDIATE ${quoteString(`DROP ${kind} ${ref}`)};\n` +
    `EXCEPTION\n` +
    `  WHEN OTHERS THEN\n` +
    `    IF SQLCODE != -942 THEN RAISE; END IF;\n` +
    `END;\n`
  )
}

/** describeTable 的列 → createTableSql 的 spec（兼容 PG 与其它驱动的字段名） */
function columnSpec(column) {
  return {
    name: column.name,
    type: column.dataType || column.type || '',
    length: column.length,
    precision: column.precision,
    scale: column.scale,
    nullable: column.nullable,
    default: column.default ?? column.defaultValue ?? null,
    comment: column.comment || '',
    primaryKey: column.key === 'PRI' || Boolean(column.primaryKey),
    autoIncrement: /auto_increment|identity/i.test(String(column.extra || '')),
  }
}

/**
 * 主入口：边生成边通过 write() 输出，避免整库内容堆在内存里。
 * 返回统计信息。
 */
export async function dumpDatabase(conn, driver, database, write, { onProgress, contentMode = 'all' } = {}) {
  const dialect = dialectOf(conn)
  const isMysql = dialect === 'mysql'
  const isPg = dialect === 'postgres'
  const isMssql = dialect === 'mssql'
  const isOracleLike = dialect === 'oracle' || dialect === 'dameng'
  const isSqlite = dialect === 'sqlite'
  const mode = normalizeContentMode(contentMode)
  const includeSchema = mode !== 'data'
  const includeData = mode !== 'schema'

  const tables = await driver.listTables(conn, database)
  const views = tables.filter((table) => table.type === 'view')
  const baseTables = tables.filter((table) => table.type !== 'view')

  let routineList = []
  if (includeSchema) {
    try {
      routineList = await driver.listRoutines(conn, database)
    } catch {
      routineList = []
    }
  }
  let triggerList = []
  if (includeSchema) {
    try {
      triggerList = await driver.listTriggers(conn, database)
    } catch {
      triggerList = []
    }
  }

  write(
    header(
      conn,
      dialect,
      database,
      baseTables.length,
      views.length,
      routineList.length,
      triggerList.length,
      mode,
    ),
  )

  const stats = { tables: 0, views: 0, routines: 0, triggers: 0, rows: 0 }
  // 进度：整库导出按「对象（表/视图/函数/触发器）」计数，数据行数实时累加
  const objectTotal =
    baseTables.length + (includeSchema ? views.length + routineList.length + triggerList.length : 0)
  let objectDone = 0
  const report = (phase, objectName, action = '') => {
    if (typeof onProgress !== 'function') return
    try {
      onProgress({ phase, objectDone, objectTotal, objectName, rows: stats.rows, action })
    } catch {
      /* 进度回调的问题不能打断导出 */
    }
  }

  // 从零还原时目标库/模式要准备好
  if (isMysql) {
    if (includeSchema) {
      write(`CREATE DATABASE IF NOT EXISTS ${quoteIdent(database, 'mysql')} DEFAULT CHARACTER SET utf8mb4;\n`)
    }
    write(`USE ${quoteIdent(database, 'mysql')};\n\n`)
  } else if (isMssql) {
    write(`USE ${quoteIdent(database, 'mssql')};\n\n`)
  } else if (isPg) {
    write(`-- 注意：PostgreSQL 需要先手动建好数据库 ${database} 再执行本脚本\n\n`)
  } else if (isOracleLike) {
    write(`-- 注意：${DIALECT_LABEL[dialect]} 需要先建好目标用户/模式再执行本脚本\n\n`)
  } else if (isSqlite) {
    write(`-- 注意：本脚本直接对目标 SQLite 文件执行\n\n`)
  }

  const schemaOf = (table) => (isSqlite ? 'main' : table.schema || (isPg ? 'public' : database))
  const refOf = (name, schema) => {
    if (isMysql) return `${quoteIdent(database, 'mysql')}.${quoteIdent(name, 'mysql')}`
    if (isSqlite) return quoteIdent(name, 'sqlite')
    return `${quoteIdent(schema, dialect)}.${quoteIdent(name, dialect)}`
  }
  const createDialect = isMysql ? 'mysql' : isPg ? 'postgres' : dialect

  await driver.withClient(conn, database, async (client) => {
    report('准备导出', '')

    /* ---------- 1. 表结构与数据 ---------- */
    const tablePhase = includeSchema ? (includeData ? '导出表' : '导出表结构') : '导出数据'
    for (const table of baseTables) {
      const schema = schemaOf(table)
      const ref = refOf(table.name, schema)

      write(`\n-- ---------- 表 ${schema}.${table.name} ----------\n`)
      report(tablePhase, table.name, 'start')
      // INSERT 用不带模式前缀的表名，PostgreSQL / MySQL 需要切到目标 schema
      if (isPg) write(`SET search_path TO ${quoteIdent(schema, 'postgres')};\n`)
      else if (isMysql) write(`USE ${quoteIdent(database, 'mysql')};\n`)

      if (includeSchema) {
        if (isOracleLike) {
          write(dropBlock(dialect, 'TABLE', ref))
        } else {
          write(`DROP TABLE IF EXISTS ${ref};\n`)
        }

        const detail = await driver.describeTable(conn, database, schema, table.name)
        if (isMysql) {
          if (detail?.ddl) write(`${detail.ddl};\n`)
          else write(`-- 无法获取 ${table.name} 的建表语句（权限不足？）\n`)
        } else {
          const spec = {
            // SQLite 单文件只有一个 main，建表语句不写模式前缀
            schema: isSqlite ? undefined : schema,
            table: table.name,
            comment: detail?.info?.comment || detail?.comment || '',
            columns: (detail?.columns || []).map(columnSpec),
          }
          const statements = createTableSql(spec, createDialect)
          write(`${statements.join(';\n')};\n`)
        }
      }

      // 数据
      let writer = null
      let tableRows = 0
      let wroteAny = false
      if (includeData) {
        await driver.streamRows(conn, database, `SELECT * FROM ${ref}`, {
          batchSize: ROW_BATCH,
          limit: 0,
          onFields: (fields) => {
            // 必须先拿到真实列名才能拼 INSERT 的列清单
            writer = createWriter('sql', {
              table: table.name,
              columns: (fields || []).map((field) => ({ name: field.name })),
              dialect,
              insertBatchSize: ROW_BATCH,
            })
            write(writer.start())
          },
          onBatch: (rows) => {
            if (!rows.length || !writer) return
            wroteAny = true
            tableRows += rows.length
            stats.rows += rows.length
            write(writer.rows(rows))
            report(tablePhase, table.name, 'rows')
          },
        })
      }
      if (includeData && wroteAny) write(`-- ${table.name}: ${tableRows} 行\n`)
      stats.tables += 1
      objectDone += 1
      report(tablePhase, table.name, 'done')
    }

    /* ---------- 2. 视图 ---------- */
    for (const view of includeSchema ? views : []) {
      const schema = schemaOf(view)
      const ref = refOf(view.name, schema)
      write(`\n-- ---------- 视图 ${schema}.${view.name} ----------\n`)
      report('导出视图', view.name, 'start')
      try {
        if (isPg) {
          const result = await client.query(`SELECT pg_get_viewdef(${quoteString(ref)}::regclass, true)`)
          const body = result.rows?.[0]?.pg_get_viewdef
          write(`DROP VIEW IF EXISTS ${ref};\n`)
          write(`CREATE VIEW ${ref} AS\n${String(body || '').trim()}\n;\n`)
        } else if (isMysql) {
          const [rows] = await client.query(`SHOW CREATE VIEW ${ref}`)
          const ddl = stripDefiner(showCreateValue(rows))
          write(`DROP VIEW IF EXISTS ${ref};\n`)
          if (ddl) write(`${ddl};\n`)
        } else {
          // SQL Server / SQLite / Oracle / 达梦：describeObject 给完整定义（Oracle 系自带 CREATE OR REPLACE）
          const definition = await driver.describeObject(conn, database, {
            type: 'view',
            schema,
            name: view.name,
          })
          if (!isOracleLike) write(`DROP VIEW IF EXISTS ${ref};\n`)
          if (definition?.sql) write(`${withSemicolon(definition.sql)}\n`)
          else write(`-- 取不到视图 ${view.name} 的定义\n`)
        }
        stats.views += 1
      } catch (err) {
        write(`-- 视图 ${view.name} 导出失败：${err?.message || err}\n`)
      } finally {
        objectDone += 1
        report('导出视图', view.name, 'done')
      }
    }

    /* ---------- 3. 函数 / 存储过程 ---------- */
    for (const routine of includeSchema ? routineList : []) {
      const name = routine.name
      const schema = routine.schema || (isPg ? 'public' : database)
      const kind = String(routine.type || routine.routineType || 'function').toUpperCase().includes('PROC')
        ? 'PROCEDURE'
        : 'FUNCTION'
      const ref = refOf(name, schema)
      write(`\n-- ---------- ${kind} ${schema}.${name} ----------\n`)
      report('导出函数 / 存储过程', name, 'start')
      try {
        if (isPg) {
          const result = await client.query(
            `SELECT pg_get_functiondef(p.oid) AS def
               FROM pg_proc p
               JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = $1 AND p.proname = $2
              LIMIT 1`,
            [schema, name],
          )
          const def = result.rows?.[0]?.def
          if (def) write(`DROP ${kind} IF EXISTS ${quoteIdent(schema, 'postgres')}.${quoteIdent(name, 'postgres')};\n${def};\n`)
          else write(`-- 取不到 ${name} 的定义\n`)
        } else if (isMysql) {
          const [rows] = await client.query(`SHOW CREATE ${kind} \`${database}\`.\`${name}\``)
          const ddl = stripDefiner(showCreateValue(rows))
          if (ddl) {
            write(`DROP ${kind} IF EXISTS \`${database}\`.\`${name}\`;\n`)
            write(`DELIMITER ;;\n${ddl};;\nDELIMITER ;\n`)
          } else {
            write(`-- 取不到 ${name} 的定义\n`)
          }
        } else if (isMssql) {
          write(`DROP ${kind} IF EXISTS ${ref};\n`)
          const definition = await driver.describeObject(conn, database, {
            type: 'routine',
            schema,
            name,
          })
          if (definition?.sql) write(`${withSemicolon(definition.sql)}\n`)
          else write(`-- 取不到 ${name} 的定义\n`)
        } else {
          // Oracle / 达梦：ALL_SOURCE 拼回来，已带 CREATE OR REPLACE
          const definition = await driver.describeObject(conn, database, {
            type: 'routine',
            schema,
            name,
          })
          if (definition?.sql) write(`${withSemicolon(definition.sql)}\n`)
          else write(`-- 取不到 ${name} 的定义\n`)
        }
        stats.routines += 1
      } catch (err) {
        write(`-- ${kind} ${name} 导出失败：${err?.message || err}\n`)
      } finally {
        objectDone += 1
        report('导出函数 / 存储过程', name, 'done')
      }
    }

    /* ---------- 4. 触发器 ---------- */
    for (const trigger of includeSchema ? triggerList : []) {
      const name = trigger.name
      const schema = trigger.schema || schemaOf(trigger)
      write(`\n-- ---------- 触发器 ${name} ----------\n`)
      report('导出触发器', name, 'start')
      try {
        if (isPg) {
          const result = await client.query(
            `SELECT pg_get_triggerdef(t.oid, true) AS def
               FROM pg_trigger t
               JOIN pg_class c ON c.oid = t.tgrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE NOT t.tgisinternal AND t.tgname = $1 AND n.nspname = $2
              LIMIT 1`,
            [name, schema],
          )
          const def = result.rows?.[0]?.def
          if (def) write(`${def};\n`)
        } else if (isMysql) {
          const [rows] = await client.query(`SHOW CREATE TRIGGER \`${database}\`.\`${name}\``)
          const ddl = stripDefiner(showCreateValue(rows))
          if (ddl) {
            write(`DROP TRIGGER IF EXISTS \`${name}\`;\n`)
            write(`DELIMITER ;;\n${ddl};;\nDELIMITER ;\n`)
          }
        } else {
          const definition = await driver.describeObject(conn, database, {
            type: 'trigger',
            schema,
            name,
          })
          if (definition?.sql) write(`${withSemicolon(definition.sql)}\n`)
          else write(`-- 取不到触发器 ${name} 的定义\n`)
        }
        stats.triggers += 1
      } catch (err) {
        write(`-- 触发器 ${name} 导出失败：${err?.message || err}\n`)
      } finally {
        objectDone += 1
        report('导出触发器', name, 'done')
      }
    }

    if (isMysql) write('\nSET FOREIGN_KEY_CHECKS=1;\n')
    report('完成', '')
  })

  return stats
}

/**
 * 单表 SQL 导出时生成「表结构」部分（DROP + CREATE）。
 * 表名不带模式前缀，和单表导出的 INSERT 保持一致（脚本在目标库/模式下执行）。
 */
export async function buildTableExportSchema(conn, driver, { database, schema, table }) {
  const dialect = dialectOf(conn)
  const isMysql = dialect === 'mysql'
  const isOracleLike = dialect === 'oracle' || dialect === 'dameng'
  const ref = quoteIdent(table, dialect)
  const drop = isOracleLike
    ? dropBlock(dialect, 'TABLE', ref)
    : `DROP TABLE IF EXISTS ${ref};\n`

  const detail = await driver.describeTable(conn, database, schema, table)
  let create = ''
  if (isMysql) {
    create = detail?.ddl ? `${detail.ddl};\n` : ''
  } else {
    const createDialect = dialect === 'postgres' ? 'postgres' : dialect
    const spec = {
      // 单表导出脚本不带模式前缀，和 INSERT 的表名一致
      schema: undefined,
      table,
      comment: detail?.info?.comment || detail?.comment || '',
      columns: (detail?.columns || []).map(columnSpec),
    }
    create = `${createTableSql(spec, createDialect).join(';\n')};\n`
  }
  return { dialect, drop, create }
}

export function dumpFileName(database) {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${safeFileName(database)}_${stamp}.sql`
}
