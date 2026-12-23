import mysql from 'mysql2/promise'
import { getPool } from '../pools.js'
import { resolveTarget } from '../tunnel.js'
import { toJsonValue } from '../sql/value.js'
import { alterTableSql, copyTableSql, createTableSql, quoteString } from '../ddl.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  findMysqlbinlog,
  parseRowEvents,
  buildRollbackStatement,
  planRollback,
  runMysqlbinlog,
  toBinlogDatetime,
} from '../rollback.js'
import { BUILTIN_INSTALL, CAPABILITY, NETWORK_CAPABILITIES, networkForm } from './meta.js'

export const meta = {
  id: 'mysql',
  label: 'MySQL',
  defaultPort: 3306,
  defaultUser: 'root',
  quote: '`',
  form: networkForm(),
  capabilities: [
    ...NETWORK_CAPABILITIES,
    CAPABILITY.BINLOG,
    CAPABILITY.CREATE_DATABASE,
    CAPABILITY.DROP_DATABASE,
  ],
  install: BUILTIN_INSTALL,
}

const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys'])

/** MySQL 协议字段类型码 → 可读类型名 */
const TYPE_NAMES = {
  0: 'DECIMAL', 1: 'TINYINT', 2: 'SMALLINT', 3: 'INT', 4: 'FLOAT', 5: 'DOUBLE', 6: 'NULL',
  7: 'TIMESTAMP', 8: 'BIGINT', 9: 'MEDIUMINT', 10: 'DATE', 11: 'TIME', 12: 'DATETIME',
  13: 'YEAR', 14: 'DATE', 15: 'VARCHAR', 16: 'BIT', 245: 'JSON', 246: 'DECIMAL',
  247: 'ENUM', 248: 'SET', 249: 'TINYBLOB', 250: 'MEDIUMBLOB', 251: 'LONGBLOB',
  252: 'BLOB', 253: 'VAR_STRING', 254: 'CHAR', 255: 'GEOMETRY',
}

function formatSeconds(ms) {
  const seconds = ms / 1000
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} 秒`
}

function connectOptions(conn, database, target) {
  const t = target || { host: conn.host, port: conn.port }
  return {
    host: t.host,
    port: t.port,
    user: conn.user,
    password: conn.password || undefined,
    database: database || undefined,
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectTimeout: 10000,
    multipleStatements: false,
  }
}

export async function test(conn) {
  const started = performance.now()
  const target = await resolveTarget(conn)
  const client = await mysql.createConnection(connectOptions(conn, conn.database, target))
  try {
    const [rows] = await client.query(
      'SELECT VERSION() AS version, CURRENT_USER() AS currentUser, @@character_set_server AS charset, @@version_comment AS comment'
    )
    const row = rows?.[0] || {}
    return {
      ok: true,
      elapsedMs: Math.round(performance.now() - started),
      serverVersion: row.version,
      currentUser: row.currentUser,
      viaSsh: target.viaSsh || undefined,
      extra: { charset: row.charset, comment: row.comment },
    }
  } finally {
    try { await client.end() } catch { try { client.destroy() } catch {} }
  }
}

export async function listDatabases(conn) {
  const pool = await getPool(conn, '')
  const [rows] = await pool.query(
    `SELECT schema_name AS name, default_character_set_name AS charset
       FROM information_schema.schemata
      ORDER BY schema_name`
  )
  return rows.map(([name, charset]) => ({
    name,
    charset: charset || undefined,
    system: SYSTEM_SCHEMAS.has(String(name).toLowerCase()),
  }))
}

/** 服务端版本，用于在侧栏展示 */
export async function serverVersion(conn) {
  const pool = await getPool(conn, '')
  const [rows] = await pool.query('SELECT VERSION() AS version')
  return rows?.[0]?.[0] ? String(rows[0][0]) : null
}

export async function listTables(conn, database) {
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT t.table_schema, t.table_name, t.table_type, t.table_rows,
            COALESCE(t.data_length, 0) + COALESCE(t.index_length, 0) AS bytes,
            t.table_comment, t.engine, t.table_collation,
            COUNT(c.column_name) AS column_count
       FROM information_schema.tables t
       LEFT JOIN information_schema.columns c
              ON c.table_schema = t.table_schema AND c.table_name = t.table_name
      WHERE t.table_schema = ?
      GROUP BY t.table_schema, t.table_name, t.table_type, t.table_rows,
               t.data_length, t.index_length, t.table_comment, t.engine, t.table_collation
      ORDER BY t.table_name`,
    [database]
  )
  return rows.map(([schema, name, type, rowEstimate, bytes, comment, engine, collation, columnCount]) => ({
    schema: String(schema),
    name: String(name),
    type: String(type).toUpperCase().includes('VIEW') ? 'view' : 'table',
    rows: rowEstimate == null ? undefined : Number(rowEstimate),
    bytes: bytes == null ? undefined : Number(bytes),
    // 视图的 TABLE_COMMENT 恒为 'VIEW'，没有展示价值
    comment: comment && String(comment).toUpperCase() !== 'VIEW' ? String(comment) : undefined,
    engine: engine ? String(engine) : undefined,
    collation: collation ? String(collation) : undefined,
    columns: columnCount == null ? undefined : Number(columnCount),
  }))
}

/** 函数 / 存储过程 */
export async function listRoutines(conn, database) {
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT routine_name, routine_type, routine_comment
       FROM information_schema.routines
      WHERE routine_schema = ?
      ORDER BY routine_type, routine_name`,
    [database]
  )
  return rows.map(([name, type, comment]) => ({
    schema: database,
    name: String(name),
    type: String(type).toUpperCase().includes('PROCEDURE') ? 'procedure' : 'function',
    comment: comment ? String(comment) : undefined,
  }))
}

/** 表属性 + 列 + 索引 + 建表语句，供「结构」页使用 */
/**
 * 树里展开表时用的轻量数据：只要各子节点的名字，不查 DDL、不查行数。
 * 一次把 列 / 索引 / 外键 / 约束 / 触发器 都取回来，避免展开时连打好几个接口。
 */
export async function tableChildren(conn, database, schema, table) {
  const targetSchema = schema || database
  const pool = await getPool(conn, database)

  const [columnRows, indexRows, fkRows, triggerRows] = await Promise.all([
    pool.query(
      `SELECT column_name, column_type, is_nullable, column_key, column_comment, column_default
         FROM information_schema.columns
        WHERE table_schema = ? AND table_name = ?
        ORDER BY ordinal_position`,
      [targetSchema, table],
    ).then(([rows]) => rows).catch(() => []),
    pool.query(
      `SELECT index_name, non_unique, column_name
         FROM information_schema.statistics
        WHERE table_schema = ? AND table_name = ?
        ORDER BY index_name, seq_in_index`,
      [targetSchema, table],
    ).then(([rows]) => rows).catch(() => []),
    pool.query(
      `SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
         FROM information_schema.key_column_usage
        WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL
        ORDER BY constraint_name, ordinal_position`,
      [targetSchema, table],
    ).then(([rows]) => rows).catch(() => []),
    pool.query(
      `SELECT trigger_name, action_timing, event_manipulation
         FROM information_schema.triggers
        WHERE event_object_schema = ? AND event_object_table = ?
        ORDER BY trigger_name`,
      [targetSchema, table],
    ).then(([rows]) => rows).catch(() => []),
  ])

  const columns = columnRows.map((row) => ({
    name: String(row[0] ?? ''),
    type: String(row[1] ?? ''),
    nullable: String(row[2] ?? '').toUpperCase() === 'YES',
    key: String(row[3] ?? ''),
    comment: row[4] ? String(row[4]) : '',
    default: row[5] == null ? null : String(row[5]),
  }))

  // 索引按名字聚合成一条，带上包含的列
  const indexMap = new Map()
  for (const row of indexRows) {
    const name = String(row[0] ?? '')
    if (!indexMap.has(name)) {
      indexMap.set(name, { name, unique: Number(row[1]) === 0, columns: [] })
    }
    if (row[2]) indexMap.get(name).columns.push(String(row[2]))
  }
  const indexes = [...indexMap.values()]

  const fkMap = new Map()
  for (const row of fkRows) {
    const name = String(row[0] ?? '')
    if (!fkMap.has(name)) {
      fkMap.set(name, { name, columns: [], referencedTable: String(row[2] ?? ''), referencedColumns: [] })
    }
    if (row[1]) fkMap.get(name).columns.push(String(row[1]))
    if (row[3]) fkMap.get(name).referencedColumns.push(String(row[3]))
  }
  const foreignKeys = [...fkMap.values()]

  // 约束：主键 / 唯一 / 外键 / CHECK
  const constraints = []
  for (const index of indexes) {
    if (index.name === 'PRIMARY') constraints.push({ name: 'PRIMARY', type: '主键', columns: index.columns })
    else if (index.unique) constraints.push({ name: index.name, type: '唯一', columns: index.columns })
  }
  for (const fk of foreignKeys) {
    constraints.push({ name: fk.name, type: '外键', columns: fk.columns })
  }

  const triggers = triggerRows.map((row) => ({
    name: String(row[0] ?? ''),
    timing: String(row[1] ?? ''),
    event: String(row[2] ?? ''),
  }))

  return { columns, indexes, foreignKeys, constraints, triggers }
}

/** 读一张表的全部索引（含类型、注释、升降序），供索引设计器用 */
export async function tableIndexes(conn, database, schema, table) {
  const targetSchema = schema || database
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT index_name, non_unique, seq_in_index, column_name, index_type,
            index_comment, collation, sub_part
       FROM information_schema.statistics
      WHERE table_schema = ? AND table_name = ?
      ORDER BY index_name, seq_in_index`,
    [targetSchema, table],
  )

  const map = new Map()
  for (const row of rows) {
    const name = String(row[0] ?? '')
    if (!map.has(name)) {
      map.set(name, {
        name,
        unique: Number(row[1]) === 0,
        primary: name === 'PRIMARY',
        type: String(row[4] ?? 'BTREE'),
        comment: row[5] ? String(row[5]) : '',
        columns: [],
      })
    }
    if (row[3]) {
      map.get(name).columns.push({
        name: String(row[3]),
        // MySQL 8 里 DESC 索引的 collation 是 D
        desc: String(row[6] ?? 'A').toUpperCase() === 'D',
        prefix: row[7] == null ? null : Number(row[7]),
      })
    }
  }
  return [...map.values()]
}

/**
 * 应用索引变更。
 * changes: [{ op: 'add' | 'drop' | 'modify', name, columns: [{name, desc, prefix}], unique, type, comment }]
 * 只接受合法标识符，SQL 由这里拼，避免把用户输入直接拼进语句。
 */
export async function applyIndexChanges(conn, database, schema, table, changes, { dryRun = false } = {}) {
  const targetSchema = schema || database
  const ref = `${quoteIdent(targetSchema)}.${quoteIdent(table)}`
  const safeName = /^[A-Za-z0-9_$\u4e00-\u9fa5]{1,64}$/
  const statements = []

  for (const change of changes || []) {
    const op = String(change.op || '').toLowerCase()
    if (op === 'drop') {
      const name = String(change.name || '')
      if (!safeName.test(name)) throw Object.assign(new Error(`索引名不合法：${name}`), { status: 400 })
      statements.push(name === 'PRIMARY' ? `ALTER TABLE ${ref} DROP PRIMARY KEY` : `ALTER TABLE ${ref} DROP INDEX ${quoteIdent(name)}`)
      continue
    }

    const name = String(change.name || '').trim()
    if (!safeName.test(name)) throw Object.assign(new Error(`索引名不合法：${name}`), { status: 400 })
    const columns = (change.columns || [])
      .map((column) => (typeof column === 'string' ? { name: column } : column))
      .filter((column) => column && String(column.name || '').trim())
    if (!columns.length) throw Object.assign(new Error(`索引 ${name} 至少要有一列`), { status: 400 })

    const columnSql = columns
      .map((column) => {
        const columnName = String(column.name).trim()
        if (!safeName.test(columnName)) {
          throw Object.assign(new Error(`列名不合法：${columnName}`), { status: 400 })
        }
        const prefix = Number(column.prefix) > 0 ? `(${Math.round(Number(column.prefix))})` : ''
        return `${quoteIdent(columnName)}${prefix}${column.desc ? ' DESC' : ''}`
      })
      .join(', ')

    const kind = change.unique ? 'UNIQUE INDEX' : 'INDEX'
    const type = String(change.type || '').toUpperCase()
    // BTREE 是默认值，写出来反而啰嗦；HASH 等才显式声明
    const using = type && type !== 'BTREE' ? ` USING ${type}` : ''
    const comment = change.comment ? ` COMMENT ${quoteString(String(change.comment))}` : ''

    if (op === 'modify') {
      // 改名时 DROP 的是「原索引名」，ADD 的才是新名
      const dropName = String(change.originalName || '').trim() || name
      if (!safeName.test(dropName)) {
        throw Object.assign(new Error(`原索引名不合法：${dropName}`), { status: 400 })
      }
      statements.push(
        dropName === 'PRIMARY'
          ? `ALTER TABLE ${ref} DROP PRIMARY KEY`
          : `ALTER TABLE ${ref} DROP INDEX ${quoteIdent(dropName)}`,
      )
    }
    statements.push(`ALTER TABLE ${ref} ADD ${kind} ${quoteIdent(name)} (${columnSql})${using}${comment}`)
  }

  if (dryRun || !statements.length) return { statements, executed: false }

  const pool = await getPool(conn, database)
  const client = await pool.getConnection()
  try {
    for (const sql of statements) await client.query(sql)
  } finally {
    client.release()
  }
  clearCaches()
  return { statements, executed: true }
}

/** 被哪些表引用（外键的「引用」方向） */
export async function tableReferencedBy(conn, database, schema, table) {
  const targetSchema = schema || database
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT constraint_name, table_name, column_name, referenced_column_name
       FROM information_schema.key_column_usage
      WHERE referenced_table_schema = ? AND referenced_table_name = ?
      ORDER BY table_name, constraint_name`,
    [targetSchema, table],
  )
  const map = new Map()
  for (const row of rows) {
    const key = `${String(row[1])}.${String(row[0])}`
    if (!map.has(key)) {
      map.set(key, { name: String(row[0] ?? ''), table: String(row[1] ?? ''), columns: [] })
    }
    if (row[2]) map.get(key).columns.push(String(row[2]))
  }
  return [...map.values()]
}
export async function describeTable(conn, database, schema, table) {
  const targetSchema = schema || database
  const pool = await getPool(conn, database)

  const [[infoRows], columns, indexes] = await Promise.all([
    pool.query(
      `SELECT table_name, engine, table_collation, table_comment, auto_increment,
              table_rows, data_length, index_length, create_time, update_time, table_type
         FROM information_schema.tables
        WHERE table_schema = ? AND table_name = ?`,
      [targetSchema, table],
    ),
    listColumns(conn, database, targetSchema, table),
    pool.query(
      `SELECT index_name, non_unique, seq_in_index, column_name, index_type
         FROM information_schema.statistics
        WHERE table_schema = ? AND table_name = ?
        ORDER BY index_name, seq_in_index`,
      [targetSchema, table],
    ).then(([rows]) => groupIndexes(rows)),
  ])

  if (!infoRows.length) {
    const err = new Error(`表 ${targetSchema}.${table} 不存在`)
    err.status = 404
    throw err
  }

  const [
    , engine, collation, comment, autoIncrement,
    rowEstimate, dataLength, indexLength, createTime, updateTime, tableType,
  ] = infoRows[0]

  let ddl = null
  try {
    const [ddlRows] = await pool.query(`SHOW CREATE TABLE ${quoteIdent(targetSchema)}.${quoteIdent(table)}`)
    ddl = ddlRows?.[0]?.[1] ? String(ddlRows[0][1]) : null
  } catch {
    /* 权限不足时拿不到 DDL，不影响其他信息 */
  }

  return {
    schema: targetSchema,
    name: String(table),
    type: String(tableType || '').toUpperCase().includes('VIEW') ? 'view' : 'table',
    info: {
      engine: engine ? String(engine) : undefined,
      collation: collation ? String(collation) : undefined,
      comment: comment && String(comment).toUpperCase() !== 'VIEW' ? String(comment) : undefined,
      autoIncrement: autoIncrement == null ? undefined : String(autoIncrement),
      rows: rowEstimate == null ? undefined : Number(rowEstimate),
      dataLength: dataLength == null ? undefined : Number(dataLength),
      indexLength: indexLength == null ? undefined : Number(indexLength),
      createdAt: createTime ? String(createTime) : undefined,
      updatedAt: updateTime ? String(updateTime) : undefined,
    },
    columns,
    indexes,
    ddl,
  }
}

function groupIndexes(rows) {
  const map = new Map()
  for (const [name, nonUnique, , columnName, indexType] of rows) {
    const key = String(name)
    if (!map.has(key)) {
      map.set(key, {
        name: key,
        unique: !Number(nonUnique),
        type: indexType ? String(indexType) : undefined,
        columns: [],
      })
    }
    map.get(key).columns.push(String(columnName))
  }
  return [...map.values()].sort((a, b) => (a.name === 'PRIMARY' ? -1 : b.name === 'PRIMARY' ? 1 : a.name.localeCompare(b.name)))
}

/**
 * 在当前库里搜表名 / 列名 / 注释。
 * 走 information_schema 而不是已加载的树，这样没展开的表也能搜到。
 */
export async function searchObjects(conn, database, keyword, limit = 200) {
  const pool = await getPool(conn, database)
  const like = `%${keyword}%`
  const [rows] = await pool.query(
    `SELECT 'table' AS kind, t.table_name AS object_name, NULL AS column_name,
            CASE WHEN t.table_comment = 'VIEW' THEN NULL ELSE t.table_comment END AS comment,
            t.table_type AS sub
       FROM information_schema.tables t
      WHERE t.table_schema = ? AND (t.table_name LIKE ? OR t.table_comment LIKE ?)
      UNION ALL
     SELECT 'column' AS kind, c.table_name AS object_name, c.column_name AS column_name,
            c.column_comment AS comment, c.column_type AS sub
       FROM information_schema.columns c
      WHERE c.table_schema = ? AND (c.column_name LIKE ? OR c.column_comment LIKE ?)
      LIMIT ${Number(limit)}`,
    [database, like, like, database, like, like],
  )

  return rows.map(([kind, objectName, columnName, comment, sub]) => ({
    kind: String(kind),
    schema: database,
    table: String(objectName),
    column: columnName == null ? undefined : String(columnName),
    comment: comment ? String(comment) : undefined,
    sub: sub ? String(sub) : undefined,
  }))
}

/* ---------------- 导出 / 导入 / 建表 ---------------- */

/** 流式读一张表：拿到字段后一批批交给调用方，不整表进内存 */
export async function streamRows(conn, database, sql, { onFields, onBatch, batchSize = 1000, limit = 0 } = {}) {
  const pool = await getPool(conn, database)
  const client = await pool.getConnection()
  let killed = false

  try {
    const raw = client.connection
    if (!raw || typeof raw.query !== 'function') throw new Error('当前驱动不支持流式读取')

    const query = raw.query(sql)
    let fields = null
    query.once('fields', (value) => { fields = value })

    let total = 0
    let batch = []
    let handledFields = false

    await new Promise((resolve, reject) => {
      const stream = query.stream({ highWaterMark: 64 })
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }

      const flush = () => {
        if (!batch.length) return
        const chunk = batch
        batch = []
        const result = onBatch?.(chunk)
        if (result && typeof result.then === 'function') {
          stream.pause()
          result.then(
            () => stream.resume(),
            (err) => {
              settled = true
              reject(err)
            },
          )
        }
      }

      stream.on('data', (row) => {
        if (!handledFields) {
          handledFields = true
          if (fields && onFields) onFields(fields)
        }
        batch.push(Array.isArray(row) ? row : Object.values(row))
        total += 1
        if (batch.length >= batchSize) flush()

        if (limit && total >= limit) {
          flush()
          killed = true
          client.__dbshellDead = true
          try { stream.pause() } catch {}
          try { query.destroy() } catch {}
          try { client.destroy() } catch {}
          finish()
        }
      })
      stream.on('error', (err) => {
        settled = true
        reject(err)
      })
      stream.on('end', () => {
        flush()
        finish()
      })
      query.on('error', (err) => {
        if (settled) return
        settled = true
        reject(err)
      })
    })

    // 一条都没取到时也要把字段交出去（空表导出仍要表头）
    if (!handledFields && fields && onFields) onFields(fields)
    flushLast(batch, onBatch)
  } finally {
    try {
      if (killed) {
        /* 已被主动断开，不归还池子 */
      } else {
        client.release()
      }
    } catch {}
  }
}

function flushLast(batch, onBatch) {
  if (batch && batch.length && onBatch) onBatch(batch)
}

/** 批量插入：一个事务、多值 INSERT */
export async function bulkInsert(conn, database, { schema, table, columns, rows, batchSize = 500, onProgress }) {
  const pool = await getPool(conn, database)
  const client = await pool.getConnection()
  const target = `${quoteId(schema || database)}.${quoteId(table)}`
  const columnSql = columns.map((name) => quoteId(name)).join(', ')
  let inserted = 0

  try {
    await client.query('START TRANSACTION')
    for (let i = 0; i < rows.length; i += batchSize) {
      const chunk = rows.slice(i, i + batchSize)
      const placeholder = `(${columns.map(() => '?').join(', ')})`
      const sql = `INSERT INTO ${target} (${columnSql}) VALUES ${chunk.map(() => placeholder).join(', ')}`
      const params = []
      for (const row of chunk) {
        for (let c = 0; c < columns.length; c += 1) params.push(row[c] ?? null)
      }
      const [result] = await client.query(sql, params)
      inserted += result.affectedRows ?? chunk.length
      onProgress?.({ inserted, total: rows.length })
    }
    await client.query('COMMIT')
    return { inserted }
  } catch (err) {
    try { await client.query('ROLLBACK') } catch {}
    throw err
  } finally {
    client.release()
  }
}

function quoteId(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

/** 生成建表/改表 DDL（不执行），供预览与实际执行共用 */
export async function buildDdl(conn, database, spec) {
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema: spec.schema || database }, 'mysql')
  }
  const pool = await getPool(conn, database)
  const current = await listColumns(conn, database, spec.schema || database, spec.table)
  const [rows] = await pool.query(
    `SELECT table_comment FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`,
    [spec.schema || database, spec.table],
  )
  const currentComment = rows?.[0]?.[0] ?? ''
  return alterTableSql({ ...spec, schema: spec.schema || database, currentComment }, current, 'mysql')
}

export async function executeDdl(conn, database, statements) {
  const pool = await getPool(conn, database)
  const client = await pool.getConnection()
  try {
    for (const sql of statements) await client.query(sql)
  } finally {
    client.release()
  }
  // 结构变了，缓存作废
  clearCaches()
}

export async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: spec.schema || database }, 'mysql')
  await executeDdl(conn, database, statements)
  return { statements }
}

/** 元数据缓存清空（刷新时调用） */
export function clearCaches() {
  typeCache.clear()
  pkCache.clear()
  kindCache.clear()
}

/** 清空表：MySQL 的 TRUNCATE 顺带把 AUTO_INCREMENT 归 1，且不能回滚 */
export async function truncateTable(conn, database, { schema, table }) {
  const pool = await getPool(conn, database)
  const ref = `${quoteId(schema || database)}.${quoteId(table)}`
  const sql = `TRUNCATE TABLE ${ref}`
  await pool.query(sql)
  // TRUNCATE 不会立刻更新信息统计，树里会继续显示清空前的行数估算；主动 ANALYZE 一次归零
  try {
    await pool.query(`ANALYZE TABLE ${ref}`)
  } catch {
    /* 没权限就算了，只是显示上的估算值 */
  }
  clearCaches()
  return { sql }
}

/** 视图 / 函数 / 存储过程 / 触发器的定义语句 */
export async function describeObject(conn, database, { type, schema, name, table }) {
  const pool = await getPool(conn, database)
  const targetSchema = schema || database
  const ref = `${quoteId(targetSchema)}.${quoteId(name)}`

  if (type === 'view') {
    const [rows] = await pool.query(`SHOW CREATE VIEW ${ref}`)
    return { sql: rows?.[0]?.[1] ? String(rows[0][1]) : null }
  }
  if (type === 'routine') {
    // 先确认是函数还是存储过程
    const [rows] = await pool.query(
      `SELECT routine_type FROM information_schema.routines WHERE routine_schema = ? AND routine_name = ?`,
      [targetSchema, name],
    )
    const kind = String(rows?.[0]?.[0] || '').toUpperCase() === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'
    const [created] = await pool.query(`SHOW CREATE ${kind} ${ref}`)
    // FUNCTION/PROCEDURE 的定义在第 3 列，前面还有 sql_mode 等列
    const row = created?.[0] || []
    const sql = row[2] ? String(row[2]) : null
    return { sql, routineType: kind.toLowerCase() }
  }
  if (type === 'trigger') {
    const [rows] = await pool.query(`SHOW CREATE TRIGGER ${ref}`)
    const row = rows?.[0] || []
    return { sql: row[2] ? String(row[2]) : null }
  }
  const err = new Error(`不支持查看该类型对象的定义：${type}`)
  err.status = 400
  throw err
}

/** 删除对象：表 / 视图 / 函数 / 存储过程 / 触发器 */
export async function dropObject(conn, database, { type, schema, name, table, routineType }) {
  const pool = await getPool(conn, database)
  const targetSchema = schema || database
  const ref = `${quoteId(targetSchema)}.${quoteId(name)}`
  let sql
  if (type === 'table') sql = `DROP TABLE ${ref}`
  else if (type === 'view') sql = `DROP VIEW ${ref}`
  else if (type === 'routine') {
    sql = `DROP ${String(routineType || 'function').toUpperCase() === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'} ${ref}`
  } else if (type === 'trigger') sql = `DROP TRIGGER ${ref}`
  else {
    const err = new Error(`不支持删除该类型对象：${type}`)
    err.status = 400
    throw err
  }
  await pool.query(sql)
  clearCaches()
  return { sql }
}

/* ---------------- 用户管理 ---------------- */

/** MySQL 5.7/8.0 的静态服务器权限清单（顺序按 Navicat 的习惯排） */
const SERVER_PRIVILEGES = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE',
  'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
  'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'EXECUTE',
  'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE',
  'CREATE USER', 'EVENT', 'TRIGGER',
  'RELOAD', 'SHUTDOWN', 'PROCESS', 'FILE', 'SUPER',
  'REPLICATION SLAVE', 'REPLICATION CLIENT', 'SHOW DATABASES',
  'CREATE TABLESPACE', 'GRANT OPTION',
]

/** 库级/表级可授予的权限（对应 Navicat「权限」页签那一排勾选框） */
const SCHEMA_PRIVILEGES = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE',
  'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
  'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'EXECUTE',
  'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE',
  'EVENT', 'TRIGGER', 'GRANT OPTION',
]

const yes = (value) => String(value ?? '').toUpperCase() === 'Y'

/* ---------------- 诊断：执行计划 / 慢 SQL / 锁 / binlog ---------------- */

/** 执行计划。用 FORMAT=JSON 拿结构化结果，再补一份传统表格方便人看 */
export async function explain(conn, database, sql) {
  const pool = await getPool(conn, database)
  const text = String(sql).trim().replace(/;\s*$/, '')

  let json = null
  try {
    const [rows] = await pool.query(`EXPLAIN FORMAT=JSON ${text}`)
    const cell = rows?.[0]?.[0] ?? Object.values(rows?.[0] || {})[0]
    json = cell ? JSON.parse(String(cell)) : null
  } catch {
    json = null
  }

  // 传统表格形态（兼容不支持 JSON 的旧版本）
  let table = []
  try {
    const [rows] = await pool.query(`EXPLAIN ${text}`)
    table = rows.map((row) => {
      const [id, selectType, tableName, partitions, type, possibleKeys, key, keyLen, ref, rows2, filtered, extra] = row
      return {
        id,
        selectType,
        table: tableName,
        type,
        possibleKeys,
        key,
        keyLen,
        ref,
        rows: rows2,
        filtered,
        extra,
        partitions,
      }
    })
  } catch {
    table = []
  }

  // 从 JSON 计划里提炼提示
  const warnings = []
  const scan = []
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.table) {
      const access = String(node.access_type || '')
      scan.push({
        table: node.table.table_name,
        accessType: access,
        rowsExamined: node.table.rows_examined_per_scan,
        rowsProduced: node.table.rows_produced_per_join,
        key: node.table.key,
        possibleKeys: node.table.possible_keys,
        filtered: node.table.filtered,
        usedColumns: node.table.used_columns,
      })
      if (access === 'ALL') {
        warnings.push(`表 ${node.table.table_name} 走的是全表扫描（access_type=ALL）`)
      } else if (!node.table.key && node.table.possible_keys) {
        warnings.push(`表 ${node.table.table_name} 有可用索引但没有用上`)
      }
      const extra = JSON.stringify(node.table)
      if (extra.includes('Using temporary')) warnings.push(`表 ${node.table.table_name} 使用了临时表`)
      if (extra.includes('Using filesort')) warnings.push(`表 ${node.table.table_name} 需要额外排序（Using filesort）`)
    }
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(json?.query_block)

  if (!json && !table.length) {
    return { available: false, reason: '无法获取执行计划（可能没有 EXPLAIN 权限）' }
  }

  return {
    available: true,
    format: json ? 'json' : 'table',
    plan: json,
    table,
    scan,
    warnings: [...new Set(warnings)],
  }
}

/** 慢查询日志。需要 slow_query_log=ON 且 log_output 包含 TABLE */
export async function slowQueries(conn, database, { limit = 200, minSeconds = 0 } = {}) {
  const pool = await getPool(conn, null)
  const [vars] = await pool.query(
    "SHOW VARIABLES WHERE Variable_name IN ('slow_query_log','slow_query_log_file','log_output','long_query_time')",
  )
  const config = {}
  for (const row of vars) config[String(row[0])] = String(row[1])
  // 统一成前端用的形状（三个分支都返回它，别让字段名不一致）
  const normalizedConfig = {
    longQueryTime: config.long_query_time,
    logFile: config.slow_query_log_file,
    slowQueryLog: config.slow_query_log,
    logOutput: config.log_output,
  }
  const logOutput = String(config.log_output || '').toUpperCase()
  const enabled = String(config.slow_query_log || '').toUpperCase() === 'ON'

  if (!enabled) {
    return {
      available: false,
      reason: '慢查询日志未开启',
      hint: '开启方式：SET GLOBAL slow_query_log = ON;',
      config: normalizedConfig,
    }
  }
  if (!logOutput.includes('TABLE')) {
    return {
      available: false,
      reason: `慢查询日志只写入了文件（log_output=${config.log_output || 'FILE'}）`,
      hint: '改成同时写表：SET GLOBAL log_output = \'FILE,TABLE\'; 之后新的慢查询就会出现在 mysql.slow_log 里',
      config: normalizedConfig,
    }
  }

  let rows = []
  try {
    const wanted = String(database || '').trim()
    const params = [Number(minSeconds) || 0]
    let where = 'WHERE query_time >= ?'
    if (wanted) {
      where += ' AND db = ?'
      params.push(wanted)
    }
    params.push(Math.min(Math.max(limit, 1), 1000))
    const [result] = await pool.query(
      `SELECT start_time, query_time, lock_time, rows_sent, rows_examined, db, sql_text
         FROM mysql.slow_log
        ${where}
        ORDER BY query_time DESC
        LIMIT ?`,
      params,
    )
    rows = result.map((row) => ({
      startTime: row[0] ? String(row[0]) : null,
      queryTime: Number(row[1]) || 0,
      lockTime: Number(row[2]) || 0,
      rowsSent: Number(row[3]) || 0,
      rowsExamined: Number(row[4]) || 0,
      database: row[5] ? String(row[5]) : '',
      sql: String(row[6] ?? ''),
    }))
  } catch (err) {
    return {
      available: false,
      reason: `读取 mysql.slow_log 失败：${err?.message || err}`,
      hint: '需要 SELECT 权限；也可以直接查看文件：' + (config.slow_query_log_file || ''),
      config,
    }
  }

  return {
    available: true,
    items: rows,
    config: normalizedConfig,
  }
}

/** 锁与长事务：MySQL 8 用 performance_schema，5.7 回退到 information_schema */
export async function locks(conn, database) {
  const pool = await getPool(conn, null)

  // 每个数据源单独兜底：某个表在特定版本/分支上不存在时，其余部分照常显示
  const notes = []

  let trxRows = []
  try {
    const [result] = await pool.query(
      `SELECT trx_id, trx_state, trx_started, TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS seconds,
              trx_mysql_thread_id, trx_rows_locked, trx_rows_modified, trx_query, trx_isolation_level
         FROM information_schema.INNODB_TRX
        ORDER BY seconds DESC
        LIMIT 200`,
    )
    trxRows = result
  } catch (err) {
    notes.push(`读不到 INNODB_TRX（${err.message}），长事务一块为空`)
  }
  let transactions = trxRows.map((row) => ({
    trxId: String(row[0] ?? ''),
    state: String(row[1] ?? ''),
    started: row[2] ? String(row[2]) : null,
    seconds: Number(row[3]) || 0,
    sessionId: Number(row[4]) || 0,
    rowsLocked: Number(row[5]) || 0,
    rowsModified: Number(row[6]) || 0,
    sql: row[7] ? String(row[7]) : '',
    isolation: String(row[8] ?? ''),
  }))

  // 会话信息：优先 information_schema.PROCESSLIST，失败就退回 SHOW FULL PROCESSLIST
  let procRows = []
  try {
    const [result] = await pool.query(
      `SELECT id, user, host, db, command, time, state, LEFT(info, 500) AS info
         FROM information_schema.PROCESSLIST
        ORDER BY time DESC
        LIMIT 500`,
    )
    procRows = result
  } catch {
    try {
      const [result] = await pool.query('SHOW FULL PROCESSLIST')
      procRows = result.map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7]])
    } catch (err) {
      notes.push(`读不到会话列表（${err.message}），可能需要 PROCESS 权限`)
    }
  }
  const allSessions = procRows.map((row) => ({
    id: Number(row[0]) || 0,
    user: String(row[1] ?? ''),
    host: String(row[2] ?? ''),
    database: String(row[3] ?? ''),
    command: String(row[4] ?? ''),
    seconds: Number(row[5]) || 0,
    state: String(row[6] ?? ''),
    sql: row[7] ? String(row[7]) : '',
  }))
  let sessions = allSessions.filter((session) => session.command !== 'Sleep')

  // 锁等待（MySQL 8: data_lock_waits；5.7 没有，退回 INNODB_LOCK_WAITS）
  let waits = []
  try {
    const [rows] = await pool.query(
      `SELECT w.requesting_engine_transaction_id, w.blocking_engine_transaction_id,
              w.requesting_thread_id, l.object_schema, l.object_name, l.index_name,
              l.lock_type, l.lock_mode
         FROM performance_schema.data_lock_waits w
         LEFT JOIN performance_schema.data_locks l
                ON l.engine_transaction_id = w.blocking_engine_transaction_id
        LIMIT 200`,
    )
    waits = rows.map((row) => ({
      waitingTrx: String(row[0] ?? ''),
      blockingTrx: String(row[1] ?? ''),
      threadId: Number(row[2]) || 0,
      database: String(row[3] ?? ''),
      table: String(row[4] ?? ''),
      index: String(row[5] ?? ''),
      lockType: String(row[6] ?? ''),
      lockMode: String(row[7] ?? ''),
    }))
  } catch {
    try {
      const [rows] = await pool.query(
        `SELECT requesting_trx_id, blocking_trx_id, requested_lock_id, blocking_lock_id
           FROM information_schema.INNODB_LOCK_WAITS LIMIT 200`,
      )
      waits = rows.map((row) => ({
        waitingTrx: String(row[0] ?? ''),
        blockingTrx: String(row[1] ?? ''),
        threadId: 0,
        database: '',
        table: '',
        index: '',
        lockType: '',
        lockMode: '',
      }))
    } catch {
      waits = []
    }
  }

  // 页面上的开关需要知道当前值
  const toggles = {}
  try {
    const [varRows] = await pool.query(
      "SHOW GLOBAL VARIABLES WHERE Variable_name IN ('innodb_print_all_deadlocks','innodb_lock_wait_timeout','innodb_deadlock_detect')",
    )
    for (const row of varRows) toggles[String(row[0])] = String(row[1])
  } catch {
    /* 读不到就留空，不影响其它内容 */
  }

  // 按数据库筛选：会话/锁等待直接看 db/object_schema，长事务按线程号映射到会话的库
  const wanted = String(database || '').trim()
  if (wanted) {
    const sessionDatabase = new Map(allSessions.map((session) => [session.id, session.database]))
    transactions = transactions.filter((trx) => sessionDatabase.get(trx.sessionId) === wanted)
    sessions = sessions.filter((session) => session.database === wanted)
    waits = waits.filter((wait) => wait.database === wanted)
  }

  return {
    available: true,
    transactions,
    sessions,
    waits,
    notes,
    toggles,
    summary: {
      transactions: transactions.length,
      sessions: sessions.length,
      waits: waits.length,
    },
  }
}

/** 终止会话（KILL） */
export async function killSession(conn, database, sessionId) {
  const pool = await getPool(conn, null)
  const id = Number(sessionId)
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('会话 ID 不合法')
    err.status = 400
    throw err
  }
  // 不能杀自己
  const [me] = await pool.query('SELECT CONNECTION_ID()')
  const selfId = Number(me?.[0]?.[0])
  if (id === selfId) {
    const err = new Error('不能终止当前连接自身的会话')
    err.status = 400
    throw err
  }
  await pool.query(`KILL ${id}`)
  return { sql: `KILL ${id}`, sessionId: id }
}

/**
 * 诊断功能的开关：把能运行时修改的变量做成开关。
 * 只有 slow_query_log / log_output / long_query_time 支持 SET GLOBAL，
 * log_bin 是启动参数，运行时改不了（只能改 my.cnf 重启），这里明确返回原因。
 */
export async function setDiagnosticSwitch(conn, database, { name, enabled, value }) {
  const pool = await getPool(conn, null)
  const key = String(name || '').toLowerCase()

  const run = async (sql) => {
    await pool.query(sql)
    return sql
  }

  try {
    if (key === 'slow_query_log') {
      const sql = await run(`SET GLOBAL slow_query_log = ${enabled ? 'ON' : 'OFF'}`)
      return { ok: true, sql, note: '只影响新会话，已建立连接里的行为不变' }
    }
    if (key === 'log_output') {
      // MariaDB 用 FILE/TABLE；部分版本要求带引号
      const target = String(value || 'TABLE').toUpperCase()
      if (!['FILE', 'TABLE', 'FILE,TABLE', 'NONE'].includes(target)) {
        const err = new Error('log_output 只能是 FILE / TABLE / FILE,TABLE / NONE')
        err.status = 400
        throw err
      }
      const sql = await run(`SET GLOBAL log_output = '${target}'`)
      return { ok: true, sql }
    }
    if (key === 'long_query_time') {
      const seconds = Number(value)
      if (!Number.isFinite(seconds) || seconds < 0) {
        const err = new Error('long_query_time 必须是非负数字')
        err.status = 400
        throw err
      }
      const sql = await run(`SET GLOBAL long_query_time = ${seconds}`)
      return { ok: true, sql }
    }
    if (key === 'innodb_print_all_deadlocks') {
      const sql = await run(`SET GLOBAL innodb_print_all_deadlocks = ${enabled ? 'ON' : 'OFF'}`)
      return { ok: true, sql, note: '开启后死锁会写进错误日志，排查看日志文件' }
    }
    if (key === 'innodb_lock_wait_timeout') {
      const seconds = Number(value)
      if (!Number.isFinite(seconds) || seconds < 1) {
        const err = new Error('innodb_lock_wait_timeout 必须是正数（秒）')
        err.status = 400
        throw err
      }
      const sql = await run(`SET GLOBAL innodb_lock_wait_timeout = ${Math.round(seconds)}`)
      return { ok: true, sql, note: '只对之后新建的会话生效' }
    }
    if (key === 'log_bin') {
      return {
        ok: false,
        runtime: false,
        reason: 'binlog 是启动参数，运行时无法开启',
        hint: '需要在 my.cnf 的 [mysqld] 里加 log-bin=mysql-bin（建议同时设 binlog_format=ROW），然后重启 MySQL 服务。',
      }
    }
    const err = new Error(`不支持的开关：${name}`)
    err.status = 400
    throw err
  } catch (err) {
    const message = String(err?.message || err)
    if (/access denied|super privilege|privilege/i.test(message)) {
      const denied = new Error(`没有权限修改该变量（需要 SUPER 或 SYSTEM_VARIABLES_ADMIN）：${message}`)
      denied.status = 403
      throw denied
    }
    throw err
  }
}

/** 连接是不是本机（只有本机才敢用 existsSync 去探真实配置文件） */
function isLocalHost(host) {
  const text = String(host || '').trim().toLowerCase()
  return text === '127.0.0.1' || text === 'localhost' || text === '::1' || text === '[::1]'
}

/**
 * 配置文件完整路径：
 *   优先从安装根目录 basedir 拼 my.ini / my.cnf（远程实例也能给出完整路径）；
 *   本机连接再探测 Windows 安装器默认的 C:\ProgramData\MySQL\MySQL Server X.Y\my.ini。
 */
export function guessConfigFile(config, host) {
  const basedir = String(config.basedir || '').replace(/[\\/]+$/, '')
  if (!basedir) return ''
  const windows = /^[A-Za-z]:[\\/]/.test(basedir)
  const separator = windows ? '\\' : '/'
  const names = windows ? ['my.ini', 'my.cnf'] : ['my.cnf', 'my.ini']
  const candidates = names.map((name) => `${basedir}${separator}${name}`)
  if (!isLocalHost(host)) return candidates[0]

  if (windows) {
    const version = /^(\d+\.\d+)/.exec(String(config.version || ''))
    if (version) candidates.push(`C:\\ProgramData\\MySQL\\MySQL Server ${version[1]}\\my.ini`)
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* 没权限就继续看下一个 */
    }
  }
  return candidates[0]
}

/** binlog 基本信息：是否开启、格式、文件列表 */
export async function binlogInfo(conn, database) {
  const pool = await getPool(conn, null)
  const [vars] = await pool.query(
    "SHOW VARIABLES WHERE Variable_name IN ('log_bin','binlog_format','binlog_row_image','binlog_expire_logs_seconds','datadir','basedir','version')",
  )
  const config = {}
  for (const row of vars) config[String(row[0])] = String(row[1])
  const enabled = String(config.log_bin || '').toUpperCase() === 'ON'

  if (!enabled) {
    const configFile = guessConfigFile(config, conn.host)
    return {
      available: false,
      reason: '当前实例没有开启 binlog',
      hint: configFile
        ? `需要改 ${configFile} 的 [mysqld] 段：加上 log-bin=mysql-bin（建议同时设置 binlog_format=ROW 和 server-id），保存后重启 MySQL 服务；没有 binlog 就无法做回滚。`
        : '需要在 my.ini / my.cnf 的 [mysqld] 段加上 log-bin=mysql-bin，保存后重启 MySQL 服务；没有 binlog 就无法做回滚。',
      configFile,
      config,
    }
  }

  let files = []
  try {
    const [rows] = await pool.query('SHOW BINARY LOGS')
    files = rows.map((row) => ({
      name: String(row[0] ?? ''),
      size: Number(row[1]) || 0,
      encrypted: row[2] ? String(row[2]) : '',
    }))
  } catch (err) {
    return {
      available: false,
      reason: `读取 binlog 列表失败：${err?.message || err}`,
      hint: '需要 REPLICATION CLIENT 权限',
      config,
    }
  }

  return {
    available: true,
    config: {
      format: config.binlog_format,
      rowImage: config.binlog_row_image,
      expireSeconds: config.binlog_expire_logs_seconds,
    },
    files,
  }
}

/**
 * 浏览某个 binlog 文件里的事件。
 * 注意：SHOW BINLOG EVENTS 只给事件元信息（类型/表/时间/大小），
 * 拿不到 ROW 事件里的具体列值；要做精确回滚需要 mysqlbinlog 解析。
 */
export async function binlogEvents(conn, database, { file, limit = 200 }) {
  const pool = await getPool(conn, null)
  // SHOW BINLOG EVENTS 不支持预编译占位符，行数只能拼进去（已限制为整数）
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)) || 200, 1), 1000)
  const [rows] = await pool.query(
    `SHOW BINLOG EVENTS IN ${quoteString(file)} LIMIT ${safeLimit}`,
  )
  const items = rows.map((row) => ({
    logName: String(row[0] ?? ''),
    pos: Number(row[1]) || 0,
    eventType: String(row[2] ?? ''),
    posRaw: row[1],
    endPos: Number(row[4]) || 0,
    serverId: Number(row[3]) || 0,
    info: row[5] ? String(row[5]) : '',
  }))
  let rowLevel = ''
  try {
    const [formatRows] = await pool.query("SHOW VARIABLES LIKE 'binlog_format'")
    rowLevel = String(formatRows?.[0]?.[1] ?? '').toUpperCase()
  } catch {
    rowLevel = ''
  }
  return { available: true, file, items, rowLevel }
}

/**
 * binlog 自动回滚：调用 mysqlbinlog 解码行事件，生成逆向 SQL。
 * 只生成不执行——执行由路由层在事务里逐条跑。
 */
export async function binlogRollback(conn, database, { file, startTime, stopTime, tables = [] } = {}) {
  const binary = findMysqlbinlog()
  if (!binary) {
    return {
      available: false,
      reason: '没有找到 mysqlbinlog',
      hint:
        '自动回滚需要 MySQL 自带的 mysqlbinlog 工具。请把它所在目录加入 PATH，' +
        '或设置环境变量 DBSHELL_MYSQLBINLOG 指向可执行文件（例如 ' +
        'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqlbinlog.exe）。',
    }
  }

  const pool = await getPool(conn, null)

  // binlog 文件在本机磁盘上的绝对路径
  const [datadirRows] = await pool.query("SHOW VARIABLES LIKE 'datadir'")
  const datadir = String(datadirRows?.[0]?.[1] || '')
  const [encRows] = await pool.query('SHOW BINARY LOGS')
  const found = encRows.find((row) => String(row[0]) === file)
  if (!found) {
    return { available: false, reason: `binlog 列表里没有 ${file}` }
  }
  if (String(found[2] || '').toLowerCase() === 'yes') {
    return {
      available: false,
      reason: '该 binlog 文件已加密',
      hint: '加密的 binlog 需要密钥，暂不支持回滚',
    }
  }

  const fullPath = datadir ? path.join(datadir, file) : file
  if (!fs.existsSync(fullPath)) {
    return {
      available: false,
      reason: `找不到 binlog 文件：${fullPath}`,
      hint: '数据库和本工具必须运行在同一台机器上（需要读取 datadir 下的文件）',
    }
  }

  // 时间范围：默认取最近 10 分钟
  const start = startTime ? new Date(startTime) : new Date(Date.now() - 10 * 60 * 1000)
  const stop = stopTime ? new Date(stopTime) : new Date()
  const args = ['--base64-output=DECODE-ROWS', '-v']
  const startText = toBinlogDatetime(start)
  const stopText = toBinlogDatetime(stop)
  if (startText) args.push(`--start-datetime=${startText}`)
  if (stopText) args.push(`--stop-datetime=${stopText}`)
  args.push(fullPath)

  let parsed
  try {
    const { stdout, stderr } = await runMysqlbinlog(binary, args)
    if (/ERROR|Access denied|\[ERROR\]/i.test(stderr) && !stdout.trim()) {
      return { available: false, reason: `mysqlbinlog 报错：${stderr.trim().slice(0, 300)}` }
    }
    parsed = parseRowEvents(stdout)
  } catch (err) {
    return { available: false, reason: String(err?.message || err) }
  }

  // 只保留当前库的事件（可再用 tables 过滤）
  const wanted = new Set((tables || []).map(String).filter(Boolean))
  const events = parsed.filter(
    (event) => event.database === database && (!wanted.size || wanted.has(event.table)),
  )

  if (!events.length) {
    return {
      available: true,
      statements: [],
      summary: { events: 0, statements: 0 },
      message: `该时间范围内没有 ${database} 下的行变更`,
    }
  }

  // 一次查出所有涉及表的列名与主键
  const tableNames = [...new Set(events.map((event) => event.table))]
  const placeholders = tableNames.map(() => '?').join(',')
  const [columnRows] = await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${placeholders})
      ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    [database, ...tableNames],
  )
  const columnsByTable = new Map()
  for (const row of columnRows) {
    const table = String(row[0])
    if (!columnsByTable.has(table)) columnsByTable.set(table, [])
    columnsByTable.get(table)[Number(row[2]) - 1] = String(row[1])
  }

  let pkRows = []
  try {
    const [result] = await pool.query(
      `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = ? AND CONSTRAINT_NAME = 'PRIMARY' AND TABLE_NAME IN (${placeholders})
        ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [database, ...tableNames],
    )
    pkRows = result
  } catch {
    pkRows = []
  }
  const pkByTable = new Map()
  for (const row of pkRows) {
    const table = String(row[0])
    if (!pkByTable.has(table)) pkByTable.set(table, [])
    pkByTable.get(table).push(String(row[1]))
  }

  // 按主键归组，算窗口内的净变化（而不是逐条逆向，避免重复语句和主键冲突）
  const planned = planRollback(events, {
    columnNamesOf: (table) => columnsByTable.get(table) || [],
    primaryKeysOf: (table) => pkByTable.get(table) || [],
  })
  const statements = planned.statements

  return {
    available: true,
    statements,
    warnings: planned.warnings,
    summary: { events: events.length, statements: statements.length },
    range: { start: startText, stop: stopText },
    binlogPath: fullPath,
    binary,
  }
}

/** TiDB 的版本串里带 TiDB 字样（别名连接也可能被当成 MySQL 协议连进来） */
export function isTiDBVersion(version, comment = '') {
  return /tidb/i.test(`${version || ''} ${comment || ''}`)
}

/**
 * 自动回滚信息。
 *
 * MySQL / MariaDB 用 binlog + mysqlbinlog；TiDB 没有本地 binlog 文件
 * （变更捕获是独立的 TiCDC / TiDB Binlog 组件），这里明确给出说明，
 * 不再让用户对着一句「没有开启 binlog」猜。
 */
export async function rollbackInfo(conn, database) {
  /** TiDB 走单独说明：它没有本地 binlog 文件，不必再连库查 binlog 变量 */
  const tidbInfo = (version, comment) => ({
    available: false,
    source: 'none',
    label: 'TiDB',
    reason: 'TiDB 没有本地 binlog 文件，无法用 mysqlbinlog 做回滚',
    hint:
      'TiDB 的变更捕获由独立的 TiCDC（或旧版 TiDB Binlog / Pump）完成，' +
      '需要先部署 TiCDC 并创建 changefeed，把变更投递到 Kafka / MySQL 等下游后再恢复；' +
      '直接在 TiDB 连接里做「回到某个时间点」暂不支持。',
    config: { version, comment },
  })
  if (conn.driver === 'tidb') return tidbInfo('', '')

  const pool = await getPool(conn, null)
  let version = ''
  let comment = ''
  try {
    const [rows] = await pool.query('SELECT VERSION() AS version, @@version_comment AS comment')
    // pool 开了 rowsAsArray，按下标取
    version = String(rows?.[0]?.[0] || '')
    comment = String(rows?.[0]?.[1] || '')
  } catch {
    /* 版本读不到不影响 binlog 检测 */
  }
  const isTiDB = isTiDBVersion(version, comment)
  if (isTiDB) return tidbInfo(version, comment)

  const info = await binlogInfo(conn, database)
  const binary = findMysqlbinlog()
  const label = /mariadb/i.test(`${version} ${comment}`) ? 'MariaDB binlog' : 'MySQL binlog'
  if (!info.available) {
    return {
      available: false,
      source: 'binlog',
      label,
      reason: info.reason,
      hint: info.hint,
      configFile: info.configFile,
      config: info.config,
      version,
    }
  }
  if (!binary) {
    return {
      available: false,
      source: 'binlog',
      label,
      reason: '没有找到 mysqlbinlog / mariadb-binlog',
      hint:
        '自动回滚需要数据库自带的 binlog 解码工具。请把 MySQL / MariaDB 的 bin 目录加入 PATH，' +
        '或设置环境变量 DBSHELL_MYSQLBINLOG 指向可执行文件。',
      files: info.files,
      config: info.config,
      version,
    }
  }

  return {
    available: true,
    source: 'binlog',
    label,
    files: info.files || [],
    config: { ...(info.config || {}), version },
    binary,
    defaults: { minutes: 10 },
    notes: [
      '只回滚 ROW 格式 binlog 里的行变更；STATEMENT 格式没有行镜像，无法生成逆向 SQL。',
      '数据库和本工具必须在同一台机器上（需要读取 datadir 下的 binlog 文件）。',
      'binlog 超过保留期或文件被清理后，对应时间窗就无法回滚。',
    ],
  }
}

/** 通用回滚预览：没选文件时自动用最新的一个 binlog */
export async function rollbackPreview(conn, database, options = {}) {
  const { file, startTime, stopTime, tables = [] } = options
  const info = await rollbackInfo(conn, database)
  if (!info.available) return info
  const chosen = file || info.files?.[info.files.length - 1]?.name
  if (!chosen) {
    return { available: false, source: 'binlog', reason: '没有可用的 binlog 文件' }
  }
  const result = await binlogRollback(conn, database, { file: chosen, startTime, stopTime, tables })
  return { ...result, source: 'binlog', label: info.label, file: chosen }
}

/**
 * 在一个事务里顺序执行多条语句；任何一条失败就整体回滚。
 * 注意：MySQL 的 DDL 会隐式提交，所以这里只该放 DML。
 */
export async function runTransaction(conn, database, statements) {
  let executed = 0
  return withClient(conn, database, async (client) => {
    await client.query('START TRANSACTION')
    try {
      for (const sql of statements) {
        await client.query(sql)
        executed += 1
      }
      await client.query('COMMIT')
      return { executed, failed: 0, committed: true, statements: statements.length }
    } catch (err) {
      try {
        await client.query('ROLLBACK')
      } catch {
        /* 回滚失败时仍要抛出原始错误 */
      }
      const detail = new Error(
        `${err.message}（第 ${executed + 1}/${statements.length} 条失败，已整体回滚）`,
      )
      detail.status = err.status || 400
      detail.failedSql = statements[executed]
      throw detail
    }
  })
}

/** 列表：账号信息 + 资源限制 + 是否超级用户 */
export async function listUsers(conn) {
  const pool = await getPool(conn, null)
  // 这个连接的 pool 开了 rowsAsArray，结果按下标取

  /**
   * 不同版本 / 分支的 mysql.user 列不完全一样（例如有些服务器没有 max_questions）。
   * 先读实际列名，再按存在的列拼 SQL，缺的列补默认值，避免整页报「Unknown column」。
   */
  let available = new Set()
  try {
    const [columnRows] = await pool.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'mysql' AND TABLE_NAME = 'user'`,
    )
    available = new Set(columnRows.map((row) => String(row[0]).toLowerCase()))
  } catch {
    available = new Set()
  }

  const pick = (column, fallbackSql = 'NULL') =>
    available.size === 0 || available.has(column.toLowerCase()) ? column : `${fallbackSql} AS ${column}`

  const hasPasswordExpr = available.has('authentication_string')
    ? "(authentication_string <> '') AS has_password"
    : available.has('password')
      ? "(password <> '') AS has_password"
      : '0 AS has_password'

  const [rows] = await pool.query(
    `SELECT ${pick('user')}, ${pick('host')}, ${pick('plugin')}, ${pick('account_locked')},
            ${pick('Super_priv')}, ${pick('Grant_priv')}, ${pick('Select_priv')}, ${pick('Insert_priv')},
            ${pick('Update_priv')}, ${pick('Delete_priv')},
            ${pick('Create_priv')}, ${pick('Drop_priv')}, ${pick('Alter_priv')},
            ${pick('max_questions', '0')}, ${pick('max_updates', '0')},
            ${pick('max_connections', '0')}, ${pick('max_user_connections', '0')},
            ${pick('ssl_type')}, ${pick('password_expired')},
            ${hasPasswordExpr}
       FROM mysql.user
      ORDER BY user, host`,
  )
  return rows.map((row) => {
    const [
      user, host, plugin, accountLocked,
      superPriv, grantPriv, selectPriv, insertPriv, updatePriv, deletePriv,
      createPriv, dropPriv, alterPriv,
      maxQuestions, maxUpdates, maxConnections, maxUserConnections,
      sslType, passwordExpired, hasPassword,
    ] = row
    return {
      name: String(user ?? ''),
      host: String(host ?? ''),
      plugin: plugin ?? null,
      locked: yes(accountLocked),
      expired: yes(passwordExpired),
      hasPassword: Number(hasPassword) === 1 || yes(hasPassword),
      superUser: yes(superPriv),
      sslType: sslType ? String(sslType) : '',
      limits: {
        maxQueries: Number(maxQuestions ?? 0),
        maxUpdates: Number(maxUpdates ?? 0),
        maxConnections: Number(maxConnections ?? 0),
        maxUserConnections: Number(maxUserConnections ?? 0),
      },
      // 保留几个常用位，列表上直接看
      globalPrivs: {
        grant: yes(grantPriv),
        select: yes(selectPriv),
        insert: yes(insertPriv),
        update: yes(updatePriv),
        delete: yes(deletePriv),
        create: yes(createPriv),
        drop: yes(dropPriv),
        alter: yes(alterPriv),
      },
    }
  })
}

/** 读取某个用户的完整权限：服务器级 + 库级 + SHOW GRANTS 原文 */
export async function getUserGrants(conn, { name, host = '%' }) {
  const pool = await getPool(conn, null)
  const account = `${quoteString(name)}@${quoteString(host)}`

  const [serverRows] = await pool.query(
    'SELECT privilege_type FROM information_schema.USER_PRIVILEGES WHERE grantee = ? ORDER BY privilege_type',
    [account],
  )
  const [schemaRows] = await pool.query(
    `SELECT table_schema, privilege_type
       FROM information_schema.SCHEMA_PRIVILEGES
      WHERE grantee = ?
      ORDER BY table_schema, privilege_type`,
    [account],
  )
  const [tableRows] = await pool.query(
    `SELECT table_schema, table_name, privilege_type
       FROM information_schema.TABLE_PRIVILEGES
      WHERE grantee = ?
      ORDER BY table_schema, table_name, privilege_type`,
    [account],
  )

  let grants = []
  try {
    const [rows] = await pool.query(`SHOW GRANTS FOR ${account}`)
    grants = rows.map((row) => String(row[0] ?? ''))
  } catch {
    grants = []
  }

  // MySQL 8 有大量动态权限（*_ADMIN 之类），静态清单里没有。
  // 用 SHOW PRIVILEGES 取全量，否则保存时 REVOKE ALL 会把它们悄悄丢掉。
  const available = [...SERVER_PRIVILEGES]
  try {
    const [privRows] = await pool.query('SHOW PRIVILEGES')
    for (const row of privRows) {
      const name = String(row[0] ?? '').trim().toUpperCase()
      if (name && !available.includes(name)) available.push(name)
    }
  } catch {
    /* 权限不够就看静态清单 */
  }
  // 当前用户实际拥有、但清单里还没出现的，也补进去
  for (const row of serverRows) {
    const name = String(row[0] ?? '').trim().toUpperCase()
    if (name && !available.includes(name)) available.push(name)
  }

  // 把「库」和「表」两级的权限各自聚合起来
  const schemaMap = new Map()
  for (const [database, privilege] of schemaRows) {
    const key = String(database)
    if (!schemaMap.has(key)) schemaMap.set(key, { database: key, table: '', privileges: [] })
    schemaMap.get(key).privileges.push(String(privilege))
  }
  for (const [database, table, privilege] of tableRows) {
    const key = `${database}.${table}`
    if (!schemaMap.has(key)) schemaMap.set(key, { database: String(database), table: String(table), privileges: [] })
    schemaMap.get(key).privileges.push(String(privilege))
  }

  return {
    name: String(name),
    host: String(host),
    serverPrivileges: serverRows.map((row) => String(row[0])),
    schemaPrivileges: [...schemaMap.values()],
    grants,
    available: { server: available, schema: SCHEMA_PRIVILEGES },
  }
}

/**
 * 把「用户表单」翻译成 SQL 语句（纯函数，预览和执行共用，保证两边一致）。
 * account 里只处理有变化的字段。
 */
export function buildUserSql(payload) {
  const {
    mode = 'update', name, host = '%', originalName, originalHost,
    plugin, password, expirePolicy = 'DEFAULT',
    limits = {}, serverPrivileges = [], schemaPrivileges = [], locked = false,
  } = payload

  const statements = []
  const account = `${quoteString(name)}@${quoteString(host)}`
  const source = `${quoteString(originalName || name)}@${quoteString(originalHost || host)}`

  if (mode === 'create') {
    const options = []
    if (plugin) options.push(`IDENTIFIED WITH ${quoteId(plugin)}`)
    if (password) options.push(`${plugin ? 'BY' : 'IDENTIFIED BY'} ${quoteString(password)}`)
    statements.push(`CREATE USER ${account}${options.length ? ` ${options.join(' ')}` : ''}`)
  } else {
    // 改了用户名/主机先重命名，后面的语句都按新账号来
    if (originalName && (originalName !== name || originalHost !== host)) {
      statements.push(`RENAME USER ${source} TO ${account}`)
    }
    if (password) {
      statements.push(
        plugin
          ? `ALTER USER ${account} IDENTIFIED WITH ${quoteId(plugin)} BY ${quoteString(password)}`
          : `ALTER USER ${account} IDENTIFIED BY ${quoteString(password)}`,
      )
    } else if (plugin) {
      statements.push(`ALTER USER ${account} IDENTIFIED WITH ${quoteId(plugin)}`)
    }

    // 资源限制：0 表示不限制
    const limitParts = []
    const limitMap = [
      ['maxQueries', 'MAX_QUERIES_PER_HOUR'],
      ['maxUpdates', 'MAX_UPDATES_PER_HOUR'],
      ['maxConnections', 'MAX_CONNECTIONS_PER_HOUR'],
      ['maxUserConnections', 'MAX_USER_CONNECTIONS'],
    ]
    for (const [key, sqlName] of limitMap) {
      if (limits[key] != null) limitParts.push(`${sqlName} ${Math.max(0, Number(limits[key]) || 0)}`)
    }
    if (limitParts.length) statements.push(`ALTER USER ${account} WITH ${limitParts.join(' ')}`)

    // 账号锁定
    statements.push(`ALTER USER ${account} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`)

    if (expirePolicy === 'NEVER') statements.push(`ALTER USER ${account} PASSWORD EXPIRE NEVER`)
    else if (expirePolicy === 'DEFAULT') statements.push(`ALTER USER ${account} PASSWORD EXPIRE DEFAULT`)
    else if (expirePolicy === 'INTERVAL') {
      statements.push(`ALTER USER ${account} PASSWORD EXPIRE INTERVAL ${Number(payload.expireDays) || 90} DAY`)
    }
  }

  // 服务器级权限：整体重置成勾选的样子
  // 不再用静态白名单过滤——MySQL 8 的动态权限（*_ADMIN）也是合法的 GRANT 目标
  const wanted = (serverPrivileges || []).map((item) => String(item).trim().toUpperCase()).filter(Boolean)
  const grantOption = wanted.includes('GRANT OPTION')
  const plain = wanted.filter((item) => item !== 'GRANT OPTION')
  statements.push(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${account}`)
  if (plain.length || grantOption) {
    const list = plain.length ? plain.map((item) => String(item).toUpperCase()).join(', ') : 'USAGE'
    statements.push(`GRANT ${list} ON *.* TO ${account}${grantOption ? ' WITH GRANT OPTION' : ''}`)
  }

  // 库级权限：每个库先清空再按勾选授予（*.* 已经在上面处理过）
  for (const entry of schemaPrivileges) {
    const database = String(entry.database || '').trim()
    if (!database || database === '*') continue
    const table = String(entry.table || '').trim()
    const target = `ON ${quoteId(database)}.${table ? quoteId(table) : '*'}`
    const items = (entry.privileges || [])
      .map((item) => String(item).toUpperCase())
      .filter((item) => SCHEMA_PRIVILEGES.includes(item))
    statements.push(`REVOKE ALL PRIVILEGES, GRANT OPTION ON ${quoteId(database)}.${table ? quoteId(table) : '*'} FROM ${account}`)
    if (items.length) {
      const withGrant = items.includes('GRANT OPTION')
      const list = items.filter((item) => item !== 'GRANT OPTION')
      if (list.length || withGrant) {
        statements.push(
          `GRANT ${list.length ? list.join(', ') : 'USAGE'} ${target} TO ${account}${withGrant ? ' WITH GRANT OPTION' : ''}`,
        )
      }
    }
  }

  statements.push('FLUSH PRIVILEGES')
  return statements
}

/** 新建用户：按表单生成 SQL 后逐条执行 */
export async function createUser(conn, payload) {
  const { name } = payload
  if (!/^[\w.-]{1,32}$/.test(String(name || ''))) {
    const err = new Error('用户名只能包含字母、数字、下划线、点、中划线，且不超过 32 个字符')
    err.status = 400
    throw err
  }
  const host = String(payload.host || '%')
  if (!/^[\w.%:-]{1,255}$/.test(host)) {
    const err = new Error('主机名格式不正确')
    err.status = 400
    throw err
  }

  const statements = buildUserSql({ ...payload, mode: 'create' })
  const pool = await getPool(conn, null)
  for (const sql of statements) await pool.query(sql)
  clearCaches()
  return { statements }
}

/** 修改用户：账号属性 + 服务器权限 + 库级权限 */
export async function updateUser(conn, payload) {
  const host = String(payload.host || '%')
  if (!/^[\w.%:-]{1,255}$/.test(host)) {
    const err = new Error('主机名格式不正确')
    err.status = 400
    throw err
  }
  const statements = buildUserSql({ ...payload, mode: 'update' })
  const pool = await getPool(conn, null)
  for (const sql of statements) await pool.query(sql)
  clearCaches()
  return { statements }
}

/** 删除用户 */
export async function dropUser(conn, { name, host = '%', confirmName }) {
  if (String(confirmName ?? '') !== String(name)) {
    const err = new Error('删除用户需要二次确认：请输入完整用户名')
    err.status = 400
    throw err
  }
  const pool = await getPool(conn, null)
  const sql = `DROP USER ${quoteString(name)}@${quoteString(host)}`
  await pool.query(sql)
  return { sql }
}

/** 新建数据库。charset/collation 为空则用服务器默认 */
export async function createDatabase(conn, { name, charset, collation, ifNotExists = false }) {
  const pool = await getPool(conn, null)
  const parts = [`CREATE DATABASE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${quoteId(name)}`]
  if (charset) parts.push(`DEFAULT CHARACTER SET ${quoteId(charset)}`)
  if (collation) parts.push(`COLLATE ${quoteId(collation)}`)
  const sql = parts.join(' ')
  await pool.query(sql)
  clearCaches()
  return { sql }
}

/** 字符集与排序规则列表：新建数据库时给下拉框用（MySQL / MariaDB / TiDB） */
export async function listCollations(conn) {
  const pool = await getPool(conn, '')
  const [charsetRows] = await pool.query(
    `SELECT character_set_name, default_collate_name
       FROM information_schema.character_sets
      ORDER BY character_set_name`,
  )
  const [collationRows] = await pool.query(
    `SELECT collation_name, character_set_name, is_default
       FROM information_schema.collations
      ORDER BY character_set_name, collation_name`,
  )
  return {
    charsets: charsetRows.map(([name, defaultCollation]) => ({
      name: String(name),
      defaultCollation: defaultCollation ? String(defaultCollation) : undefined,
    })),
    collations: collationRows.map(([name, charset, isDefault]) => ({
      name: String(name),
      charset: String(charset),
      default: String(isDefault || '').toLowerCase() === 'yes',
    })),
  }
}

/** 删除数据库。必须显式传 confirm 的名字，避免误删 */
export async function dropDatabase(conn, { name, confirmName }) {
  if (String(confirmName ?? '') !== String(name)) {
    const err = new Error('删除数据库需要二次确认：请输入完整库名')
    err.status = 400
    throw err
  }
  const pool = await getPool(conn, null)
  const sql = `DROP DATABASE ${quoteId(name)}`
  await pool.query(sql)
  clearCaches()
  return { sql }
}

/** 触发器 */
export async function listTriggers(conn, database) {
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT trigger_name, event_manipulation, event_object_table, action_timing, action_statement
       FROM information_schema.triggers
      WHERE trigger_schema = ?
      ORDER BY event_object_table, trigger_name`,
    [database]
  )
  return rows.map(([name, event, tableName, timing, statement]) => ({
    schema: database,
    name: String(name),
    table: String(tableName),
    timing: timing ? String(timing) : undefined,
    event: event ? String(event) : undefined,
    statement: statement ? String(statement) : undefined,
  }))
}

export async function listColumns(conn, database, schema, table) {
  const pool = await getPool(conn, database)
  const [rows] = await pool.query(
    `SELECT column_name, column_type, is_nullable, column_default, column_key,
            extra, column_comment, character_maximum_length
       FROM information_schema.columns
      WHERE table_schema = ? AND table_name = ?
      ORDER BY ordinal_position`,
    [schema || database, table]
  )
  return rows.map(([name, dataType, nullable, defaultValue, key, extra, comment, maxLength]) => ({
    name: String(name),
    dataType: String(dataType || ''),
    nullable: String(nullable).toUpperCase() === 'YES',
    default: defaultValue == null ? null : String(defaultValue),
    key: key ? String(key) : undefined,
    extra: extra ? String(extra) : undefined,
    comment: comment ? String(comment) : undefined,
    maxLength: maxLength == null ? undefined : Number(maxLength),
  }))
}

/**
 * 取一个池连接跑一段逻辑，结束后归还（必要时先恢复默认库）。
 * fn 收到第二个参数 session，把 session.discard 设为 true 表示「这个会话有毒，
 * 直接断开而不是归还到池里」——例如脚本结束时事务还开着。
 */
export async function withClient(conn, database, fn) {
  const pool = await getPool(conn, database)
  const client = await pool.getConnection()
  const session = { discard: false }
  try {
    return await fn(client, session)
  } finally {
    if (session.discard || client.__dbshellDead) {
      try { client.destroy() } catch { /* 忽略 */ }
    } else {
      if (database) {
        const safe = String(database).replace(/`/g, '``')
        try { await client.query(`USE \`${safe}\``) } catch { /* 会话可能已失效 */ }
      }
      try { client.release() } catch { /* 连接已被销毁 */ }
    }
  }
}

/**
 * 协议只告诉我们「这是字符串/二进制」，看不出 varchar(64) 还是 text。
 * 对于直接来自真实表的列（field.table / field.orgName 都有值），回查一次
 * information_schema 拿到 COLUMN_TYPE；表达式、聚合、别名列则保持协议类型。
 */
const typeCache = new Map()
const TYPE_TTL_MS = 5 * 60 * 1000

/**
 * 解析「真实列类型」。queryable 可以是当前连接，也可以是另一个池连接
 * （流式读数时原连接会被主动断开，只能用别的连接查 information_schema）。
 * 传 null 表示只查缓存。
 */
async function resolveColumnMeta(queryable, fields, database) {
  const wanted = []
  for (const field of fields) {
    if (!field.table || !field.orgName) return null // 有表达式列，不做精确化
    wanted.push({ schema: field.db || database, table: field.table, column: field.orgName })
  }
  if (!wanted.length || !database) return null

  const resolved = new Map()
  const missing = []
  for (const item of wanted) {
    const key = `${item.schema}.${item.table}.${item.column}`
    const cached = typeCache.get(key)
    if (cached && Date.now() - cached.at < TYPE_TTL_MS) resolved.set(key, cached.value)
    else missing.push(item)
  }
  if (!missing.length || !queryable) return resolved

  const bySchema = new Map()
  for (const item of missing) {
    const set = bySchema.get(item.schema) ?? new Set()
    set.add(item.table)
    bySchema.set(item.schema, set)
  }

  for (const [schema, tables] of bySchema) {
    const list = [...tables]
    const placeholders = list.map(() => '?').join(', ')
    const [rows] = await queryable.query(
      `SELECT table_name, column_name, column_type, column_comment
         FROM information_schema.columns
        WHERE table_schema = ? AND table_name IN (${placeholders})`,
      [schema, ...list],
    )
    for (const [tableName, columnName, columnType, columnComment] of rows) {
      const key = `${schema}.${tableName}.${columnName}`
      const value = { type: columnType, comment: String(columnComment || '').trim() }
      typeCache.set(key, { value, at: Date.now() })
      resolved.set(key, value)
    }
  }
  return resolved
}

/**
 * 判断这个结果集能不能「回到表里去改」：
 * 所有列都来自同一张基表（SELECT *、或只查列），才给出 edit 上下文。
 * 带 join、聚合、别名表达式的查询不可编辑——这是正确的保守行为。
 */
async function resolveEditContext(client, fields, database) {
  if (!fields?.length) return null
  const first = fields[0]
  if (!first.orgTable || !first.orgName) return null

  const schema = first.db || database
  const table = first.orgTable
  if (!schema || !table) return null

  for (const field of fields) {
    if (!field.orgTable || !field.orgName) return null
    if (field.orgTable !== table) return null
    if ((field.db || database) !== schema) return null
  }

  // 视图不当作可编辑对象（MySQL 允许更新简单视图，但那会改到基表，容易被误认为安全）
  const tableType = await tableKind(client, schema, table)
  if (tableType !== 'base') return null

  const primaryKey = await primaryKeyColumns(client, schema, table)
  // 列的元信息给前端用：空值判断用 nullable，时间列用 dataType 决定要不要弹时间控件
  const [columnRows] = await client.query(
    `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION`,
    [schema, table],
  )
  const columnMeta = columnRows.map((row) => ({
    name: String(row[0] ?? ''),
    dataType: String(row[1] ?? '').toLowerCase(),
    nullable: String(row[2] ?? '').toUpperCase() === 'YES',
    default: row[3] === null || row[3] === undefined ? null : String(row[3]),
    extra: String(row[4] ?? ''),
  }))

  return {
    schema,
    table,
    primaryKey,
    columns: fields.map((field) => field.orgName),
    columnMeta,
  }
}

const pkCache = new Map()
const PK_TTL_MS = 60 * 1000

const kindCache = new Map()

/** 'base' | 'view' | 'unknown' */
async function tableKind(client, schema, table) {
  const key = `${schema}.${table}`
  const cached = kindCache.get(key)
  if (cached && Date.now() - cached.at < PK_TTL_MS) return cached.value
  const [rows] = await client.query(
    `SELECT table_type FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`,
    [schema, table],
  )
  const raw = rows?.[0] ? String(Array.isArray(rows[0]) ? rows[0][0] : rows[0].table_type) : ''
  const value = !raw ? 'unknown' : raw.toUpperCase().includes('VIEW') ? 'view' : 'base'
  kindCache.set(key, { value, at: Date.now() })
  return value
}

async function primaryKeyColumns(client, schema, table) {
  const key = `${schema}.${table}`
  const cached = pkCache.get(key)
  if (cached && Date.now() - cached.at < PK_TTL_MS) return cached.value

  const [rows] = await client.query(
    `SELECT column_name
       FROM information_schema.statistics
      WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
      ORDER BY seq_in_index`,
    [schema, table],
  )
  const value = rows.map((row) => String(Array.isArray(row) ? row[0] : row.column_name))
  pkCache.set(key, { value, at: Date.now() })
  return value
}

const ROW_QUERY_KEYWORDS = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'TABLE', 'VALUES'])

function leadingKeyword(sql) {
  const match = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*([A-Za-z]+)/.exec(String(sql))
  return match ? match[1].toUpperCase() : ''
}

/**
 * 流式读取：只保留前 rowLimit 行，读满就把连接断掉（而不是把整表拉进内存）。
 * 断掉的连接不归还池子，由 withClient 丢弃，下次查询自动新建。
 */
async function runStreaming(client, sql, { rowLimit, database, conn }) {
  const raw = client.connection
  if (!raw || typeof raw.query !== 'function') return null

  const query = raw.query(sql)
  let fields = null
  query.once('fields', (value) => { fields = value })

  const rows = []
  let truncated = false

  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }

    const stream = query.stream({ highWaterMark: 32 })

    stream.on('data', (row) => {
      if (settled) return
      if (rows.length < rowLimit) {
        rows.push(row)
        return
      }
      // 多读了一行 → 说明还有数据，停掉整条连接
      truncated = true
      client.__dbshellDead = true
      try { stream.pause() } catch {}
      try { query.destroy() } catch {}
      try { client.destroy() } catch {}
      finish()
    })
    stream.on('error', finish)
    stream.on('end', finish)
    query.on('error', finish)
  })

  // 连接被主动断开时，有时不会走 end，这里再兜一次
  const columnDefs = fields || []
  if (!columnDefs.length) return null

  let columns = columnDefs.map((f) => ({
    name: f.name,
    type: TYPE_NAMES[f.columnType ?? f.type] || 'UNKNOWN',
  }))

  try {
    // 原连接已断开，精确类型改走池里的另一条连接
    const helper = conn ? await getPool(conn, database) : null
    const exact = await resolveColumnMeta(helper, columnDefs, database)
    if (exact) {
      columns = columns.map((column, index) => {
        const field = columnDefs[index]
        if (!field) return column
        const precise = exact.get(`${field.db || database}.${field.table}.${field.orgName}`)
        if (!precise) return column
        return {
          ...column,
          type: precise.type || column.type,
          ...(precise.comment ? { comment: precise.comment } : {}),
        }
      })
    }
  } catch {
    /* 类型精确化失败不影响数据 */
  }

  const outRows = rows.slice(0, rowLimit).map((row) => (Array.isArray(row) ? row.map(toJsonValue) : row))

  // 可编辑上下文：原连接已断开，用池里另一条连接查主键
  let edit = null
  try {
    const helper = conn ? await getPool(conn, database) : null
    if (helper) edit = await resolveEditContext(helper, columnDefs, database)
  } catch {
    /* 拿不到就当作不可编辑 */
  }

  return {
    kind: 'rows',
    command: 'SELECT',
    columns,
    rows: outRows,
    rowCount: outRows.length,
    truncated,
    streamed: true,
    edit,
  }
}

export async function runStatement(client, sql, { timeoutMs = 60000, database, rowLimit = 0, conn = null } = {}) {
  // 大结果集：先试流式（读满即停，不把整表读进内存）
  if (rowLimit > 0 && ROW_QUERY_KEYWORDS.has(leadingKeyword(sql))) {
    const streamed = await runStreaming(client, sql, { rowLimit, database, conn })
    if (streamed) return streamed
  }

  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      client.__dbshellDead = true
      try { client.destroy() } catch {}
      const err = new Error(`执行超时：超过 ${formatSeconds(timeoutMs)}未返回`)
      err.code = 'QUERY_TIMEOUT'
      reject(err)
    }, timeoutMs)
  })

  const pending = client.query(sql)
  pending.catch(() => {}) // 与 guard 竞速时避免未处理的 rejection

  try {
    const [result, fields] = await Promise.race([pending, guard])

    if (Array.isArray(result)) {
      let columns = (fields || []).map((f) => ({
        name: f.name,
        type: TYPE_NAMES[f.columnType ?? f.type] || 'UNKNOWN',
      }))

      try {
        const exact = await resolveColumnMeta(client, fields || [], database)
        if (exact) {
          columns = columns.map((column, index) => {
            const field = (fields || [])[index]
            if (!field) return column
            const key = `${field.db || database}.${field.table}.${field.orgName}`
            const precise = exact.get(key)
            if (!precise) return column
            return {
              ...column,
              type: precise.type || column.type,
              ...(precise.comment ? { comment: precise.comment } : {}),
            }
          })
        }
      } catch {
        /* 拿不到精确类型就退回协议类型，不影响查询结果 */
      }

      const rows = result.map((row) =>
        Array.isArray(row) ? row.map(toJsonValue) : columns.map((c) => toJsonValue(row[c.name])),
      )

      let edit = null
      try {
        edit = await resolveEditContext(client, fields || [], database)
      } catch {
        /* 拿不到主键信息就当作不可编辑 */
      }

      return { kind: 'rows', command: 'SELECT', columns, rows, rowCount: rows.length, edit }
    }

    const header = result || {}
    return {
      kind: 'command',
      command: 'OK',
      affectedRows: typeof header.affectedRows === 'number' ? header.affectedRows : undefined,
      changedRows: typeof header.changedRows === 'number' ? header.changedRows : undefined,
      insertId: header.insertId != null && String(header.insertId) !== '0' ? String(header.insertId) : undefined,
      warnings: header.warningStatus || undefined,
      info: header.info || undefined,
      rowCount: 0,
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/* ---------------- 行级读写（更新 / 删除 / 插入） ---------------- */

/**
 * 统一校验：目标必须是基础表，且所有涉及的列都真实存在。
 * 返回列名白名单，供后续拼 SQL 时确认。
 */
async function validateTarget(pool, schema, table, items) {
  if (!schema) throw badRequest('缺少库名')
  if (!table) throw badRequest('缺少表名')

  const allowed = await tableColumnNames(pool, schema, table)
  const columnSet = new Set(allowed)

  if ((await tableKind(pool, schema, table)) !== 'base') {
    throw badRequest(`「${schema}.${table}」不是基础表，不支持在表格里直接改`)
  }

  for (const item of items) {
    if (!item || typeof item.column !== 'string' || !columnSet.has(item.column)) {
      throw badRequest(`表 ${schema}.${table} 里没有列「${item?.column}」`)
    }
  }
  return { columnSet }
}

/** 无主键就不给按行定位，避免误伤整表 */
function requireKey(key, action) {
  if (!Array.isArray(key) || key.length === 0) {
    throw badRequest(`该表没有主键，无法定位要${action}的行（可以写 SQL 语句）`)
  }
}

/** expected 用 NULL 安全比较：MySQL 的 <=> 让 NULL 也能匹配 */
function buildWhere(key, expected = []) {
  const parts = []
  const params = []
  for (const item of [...key, ...expected]) {
    parts.push(`${quoteIdent(item.column)} <=> ?`)
    params.push(item.value ?? null)
  }
  return { clause: parts.join(' AND '), params }
}

function sameValue(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined || b === 'NULL'
  if (b === null || b === undefined) return a === null || a === undefined
  return String(a) === String(b)
}

/**
 * 改一行里的若干列。
 * expected 里是要保持不变的旧值（乐观锁）：只有旧值仍然匹配才会更新。
 */
export async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  const targetSchema = schema || database
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  const pool = await getPool(conn, targetSchema)
  await validateTarget(pool, targetSchema, table, [...key, ...changes, ...expected])

  const setClause = changes.map((item) => `${quoteIdent(item.column)} = ?`).join(', ')
  const { clause, params: whereParams } = buildWhere(key, expected)
  const sql = `UPDATE ${quoteIdent(targetSchema)}.${quoteIdent(table)} SET ${setClause} WHERE ${clause} LIMIT 1`
  const params = [...changes.map((item) => item.value ?? null), ...whereParams]

  const [result] = await pool.query(sql, params)
  const affectedRows = typeof result?.affectedRows === 'number' ? result.affectedRows : 0
  if (affectedRows > 0) return { affectedRows, changedRows: result?.changedRows }

  // 0 行：可能是「值没变」也可能是「被别人改/删了」，查一下再定性
  return { affectedRows: 0, ...(await diagnoseMiss(pool, targetSchema, table, key, expected)) }
}

/** 0 行受影响时，区分 unchanged / changed / missing */
async function diagnoseMiss(pool, schema, table, key, expected) {
  if (!expected.length) {
    const [rows] = await pool.query(
      `SELECT 1 AS ok FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${buildWhere(key).clause} LIMIT 1`,
      buildWhere(key).params,
    )
    return { reason: rows.length ? 'unchanged' : 'missing' }
  }

  const selectColumns = expected.map((item) => quoteIdent(item.column)).join(', ')
  const [rows] = await pool.query(
    `SELECT ${selectColumns} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${buildWhere(key).clause} LIMIT 1`,
    buildWhere(key).params,
  )
  if (!rows.length) return { reason: 'missing' }

  const current = Array.isArray(rows[0]) ? rows[0] : expected.map((item) => rows[0][item.column])
  const stillMatches = expected.every((item, index) => sameValue(item.value, current[index]))
  return { reason: stillMatches ? 'unchanged' : 'changed' }
}

/** 删行：keys 是「主键组」的数组，支持一次删多行 */
export async function deleteRows(conn, database, { schema, table, keys }) {
  const targetSchema = schema || database
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  const pool = await getPool(conn, targetSchema)
  await validateTarget(pool, targetSchema, table, keys.flat())

  let deletedRows = 0
  for (const key of keys) {
    const { clause, params } = buildWhere(key)
    const [result] = await pool.query(
      `DELETE FROM ${quoteIdent(targetSchema)}.${quoteIdent(table)} WHERE ${clause} LIMIT 1`,
      params,
    )
    if (typeof result?.affectedRows === 'number') deletedRows += result.affectedRows
  }
  return { deletedRows }
}

/** 插行：values 是 [{column, value}]，返回自增 ID（如果有） */
export async function insertRow(conn, database, { schema, table, values }) {
  const targetSchema = schema || database
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  const pool = await getPool(conn, targetSchema)
  await validateTarget(pool, targetSchema, table, values)

  const columnList = values.map((item) => quoteIdent(item.column)).join(', ')
  const placeholders = values.map(() => '?').join(', ')
  const [result] = await pool.query(
    `INSERT INTO ${quoteIdent(targetSchema)}.${quoteIdent(table)} (${columnList}) VALUES (${placeholders})`,
    values.map((item) => item.value ?? null),
  )
  return {
    affectedRows: typeof result?.affectedRows === 'number' ? result.affectedRows : 0,
    insertId: result?.insertId != null && String(result.insertId) !== '0' ? String(result.insertId) : undefined,
  }
}

function quoteIdent(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

function badRequest(message) {
  const err = new Error(message)
  err.status = 400
  return err
}

const columnCache = new Map()

async function tableColumnNames(pool, schema, table) {
  const key = `${schema}.${table}`
  const cached = columnCache.get(key)
  if (cached && Date.now() - cached.at < PK_TTL_MS) return cached.value
  const [rows] = await pool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = ? AND table_name = ?`,
    [schema, table],
  )
  const value = rows.map((row) => String(Array.isArray(row) ? row[0] : row.column_name))
  if (value.length === 0) throw badRequest(`表 ${schema}.${table} 不存在或没有字段`)
  columnCache.set(key, { value, at: Date.now() })
  return value
}
