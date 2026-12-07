/**
 * 整库导出为 SQL 脚本（结构 + 数据）。
 *
 * 设计取向：宁可「够用且可读」也不要「假装能完美还原」。
 * - 表：DROP TABLE IF EXISTS + CREATE TABLE（MySQL 用 SHOW CREATE TABLE 原样还原；
 *   PG 没有 SHOW CREATE TABLE，用 information_schema 里的列信息重新拼）
 * - 视图：DROP VIEW + CREATE VIEW
 * - 函数/存储过程：MySQL 用 SHOW CREATE 包 DELIMITER；PG 用 pg_get_functiondef
 * - 触发器：MySQL 用 SHOW CREATE TRIGGER；PG 用 pg_get_triggerdef
 *
 * 明确不支持（会在脚本头部写清楚）：外键约束的依赖顺序、MySQL 的 EVENT、
 * 用户/权限、以及 binlog 位置之类的东西。恢复时如遇顺序问题，先关掉外键检查。
 */

import { quoteIdent, quoteString } from './ddl.js'
import { createWriter, safeFileName } from './transfer.js'

/** 每批取多少行去拼 INSERT */
const ROW_BATCH = 500

function header(conn, database, tables, views, routines, triggers) {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const lines = [
    `-- DBShell 整库导出`,
    `-- 数据库：${database}`,
    `-- 类型：${conn.driver === 'postgres' ? 'PostgreSQL' : 'MySQL / MariaDB'}`,
    `-- 时间：${now}`,
    `-- 内容：${tables} 张表，${views} 个视图，${routines} 个函数/存储过程，${triggers} 个触发器`,
    `--`,
    `-- 说明：`,
    `--   1. 脚本按「表 → 视图 → 函数 → 触发器」顺序输出，可用 mysql / psql 直接导入；`,
    `--   2. 不包含用户、权限、事件、外键顺序处理；表很多且互相引用外键时，`,
    `--      建议先 SET FOREIGN_KEY_CHECKS=0 / SET session_replication_role='replica'；`,
    `--   3. 大表数据按每批 ${ROW_BATCH} 行生成 INSERT，导入可能较慢。`,
    '',
  ]
  if (conn.driver === 'mysql') {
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
  return String(ddl || '').replace(/\bDEFINER\s*=\s*`?[^`@\s]*`?@`?[^`\s]*`?\s*/gi, '')
}

/** 把多行 INSERT 合并成一条，减少文件体积和导入次数 */
function packInserts(statements) {
  return statements.join('')
}

/**
 * 主入口：边生成边通过 write() 输出，避免整库内容堆在内存里。
 * 返回统计信息。
 */
export async function dumpDatabase(conn, driver, database, write) {
  const tables = await driver.listTables(conn, database)
  const views = tables.filter((table) => table.type === 'view')
  const baseTables = tables.filter((table) => table.type !== 'view')

  let routineList = []
  try {
    routineList = await driver.listRoutines(conn, database)
  } catch {
    routineList = []
  }
  let triggerList = []
  try {
    triggerList = await driver.listTriggers(conn, database)
  } catch {
    triggerList = []
  }

  write(header(conn, database, baseTables.length, views.length, routineList.length, triggerList.length))

  // 从零还原时目标库还不存在，脚本要自己把库建出来并切过去。
  // PostgreSQL 的 CREATE DATABASE 不能对「当前连接的库」执行，所以 PG 只提示。
  if (conn.driver !== 'postgres') {
    write(`CREATE DATABASE IF NOT EXISTS ${quoteIdent(database, 'mysql')} DEFAULT CHARACTER SET utf8mb4;\n`)
    write(`USE ${quoteIdent(database, 'mysql')};\n\n`)
  } else {
    write(`-- 注意：PostgreSQL 需要先手动建好数据库 ${database} 再执行本脚本\n\n`)
  }

  const stats = { tables: 0, views: 0, routines: 0, triggers: 0, rows: 0 }
  const isPg = conn.driver === 'postgres'
  const schemaOf = (table) => table.schema || (isPg ? 'public' : database)

  await driver.withClient(conn, database, async (client) => {
    /* ---------- 1. 表结构与数据 ---------- */
    for (const table of baseTables) {
      const schema = schemaOf(table)
      const ref = isPg
        ? `${quoteIdent(schema, 'postgres')}.${quoteIdent(table.name, 'postgres')}`
        : `\`${database}\`.\`${table.name}\``

      write(`\n-- ---------- 表 ${schema}.${table.name} ----------\n`)
      // INSERT 用的是不带模式前缀的表名，所以每张表前先切好当前库/模式
      if (isPg) write(`SET search_path TO ${quoteIdent(schema, 'postgres')};\n`)
      else write(`USE ${quoteIdent(database, 'mysql')};\n`)
      write(`DROP TABLE IF EXISTS ${ref};\n`)

      if (isPg) {
        // PG 没有 SHOW CREATE TABLE，按列信息重建
        const detail = await driver.describeTable(conn, database, schema, table.name)
        const spec = {
          schema,
          table: table.name,
          comment: detail?.comment || '',
          columns: (detail?.columns || []).map((column) => ({
            name: column.name,
            type: column.type,
            length: column.length,
            precision: column.precision,
            scale: column.scale,
            nullable: column.nullable,
            defaultValue: column.default,
            comment: column.comment,
            primaryKey: Boolean(column.primaryKey),
          })),
        }
        const { createTableSql } = await import('./ddl.js')
        const statements = createTableSql(spec, 'postgres')
        write(`${statements.join(';\n')};\n`)
      } else {
        const detail = await driver.describeTable(conn, database, schema, table.name)
        if (detail?.ddl) write(`${detail.ddl};\n`)
        else write(`-- 无法获取 ${table.name} 的建表语句（权限不足？）\n`)
      }

      // 数据
      let writer = null
      let tableRows = 0
      let wroteAny = false
      await driver.streamRows(conn, database, `SELECT * FROM ${ref}`, {
        batchSize: ROW_BATCH,
        limit: 0,
        onFields: (fields) => {
          // 必须先拿到真实列名才能拼 INSERT 的列清单
          writer = createWriter('sql', {
            table: table.name,
            columns: (fields || []).map((field) => ({ name: field.name })),
            dialect: isPg ? 'postgres' : 'mysql',
          })
          write(writer.start())
        },
        onBatch: (rows) => {
          if (!rows.length || !writer) return
          wroteAny = true
          tableRows += rows.length
          write(packInserts(rows.map((row) => writer.row(row))))
        },
      })
      if (wroteAny) write(`-- ${table.name}: ${tableRows} 行\n`)
      stats.tables += 1
      stats.rows += tableRows
    }

    /* ---------- 2. 视图 ---------- */
    for (const view of views) {
      const schema = schemaOf(view)
      const ref = isPg
        ? `${quoteIdent(schema, 'postgres')}.${quoteIdent(view.name, 'postgres')}`
        : `\`${database}\`.\`${view.name}\``
      write(`\n-- ---------- 视图 ${schema}.${view.name} ----------\n`)
      try {
        if (isPg) {
          const result = await client.query(`SELECT pg_get_viewdef(${quoteString(ref)}::regclass, true)`)
          const body = result.rows?.[0]?.pg_get_viewdef
          write(`DROP VIEW IF EXISTS ${ref};\n`)
          write(`CREATE VIEW ${ref} AS\n${String(body || '').trim()}\n;\n`)
        } else {
          const [rows] = await client.query(`SHOW CREATE VIEW ${ref}`)
          const ddl = stripDefiner(showCreateValue(rows))
          write(`DROP VIEW IF EXISTS ${ref};\n`)
          if (ddl) write(`${ddl};\n`)
        }
        stats.views += 1
      } catch (err) {
        write(`-- 视图 ${view.name} 导出失败：${err?.message || err}\n`)
      }
    }

    /* ---------- 3. 函数 / 存储过程 ---------- */
    for (const routine of routineList) {
      const name = routine.name
      const schema = routine.schema || (isPg ? 'public' : database)
      const kind = String(routine.type || routine.routineType || 'function').toUpperCase().includes('PROC')
        ? 'PROCEDURE'
        : 'FUNCTION'
      write(`\n-- ---------- ${kind} ${schema}.${name} ----------\n`)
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
        } else {
          const [rows] = await client.query(`SHOW CREATE ${kind} \`${database}\`.\`${name}\``)
          const ddl = stripDefiner(showCreateValue(rows))
          if (ddl) {
            write(`DROP ${kind} IF EXISTS \`${database}\`.\`${name}\`;\n`)
            write(`DELIMITER ;;\n${ddl};;\nDELIMITER ;\n`)
          } else {
            write(`-- 取不到 ${name} 的定义\n`)
          }
        }
        stats.routines += 1
      } catch (err) {
        write(`-- ${kind} ${name} 导出失败：${err?.message || err}\n`)
      }
    }

    /* ---------- 4. 触发器 ---------- */
    for (const trigger of triggerList) {
      const name = trigger.name
      write(`\n-- ---------- 触发器 ${name} ----------\n`)
      try {
        if (isPg) {
          const result = await client.query(
            `SELECT pg_get_triggerdef(t.oid, true) AS def
               FROM pg_trigger t
               JOIN pg_class c ON c.oid = t.tgrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE NOT t.tgisinternal AND t.tgname = $1 AND n.nspname = $2
              LIMIT 1`,
            [name, trigger.schema || schemaOf(trigger)],
          )
          const def = result.rows?.[0]?.def
          if (def) write(`${def};\n`)
        } else {
          const [rows] = await client.query(`SHOW CREATE TRIGGER \`${database}\`.\`${name}\``)
          const ddl = stripDefiner(showCreateValue(rows))
          if (ddl) {
            write(`DROP TRIGGER IF EXISTS \`${name}\`;\n`)
            write(`DELIMITER ;;\n${ddl};;\nDELIMITER ;\n`)
          }
        }
        stats.triggers += 1
      } catch (err) {
        write(`-- 触发器 ${name} 导出失败：${err?.message || err}\n`)
      }
    }

    if (conn.driver === 'mysql') write('\nSET FOREIGN_KEY_CHECKS=1;\n')
  })

  return stats
}

export function dumpFileName(database) {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${safeFileName(database)}_${stamp}.sql`
}