import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'
import { HttpError } from '../errors.js'
import { toJsonValue } from '../sql/value.js'
import { runStatementsInTransaction } from '../sql/transaction.js'
import { badRequest, buildInsertColumns, buildWhere, PLACEHOLDERS, requireKey, sameValue } from '../sql/row-edit.js'
import { alterTableSql, copyTableSql, createTableSql } from '../ddl.js'
import { BUILTIN_INSTALL, CAPABILITY, fileForm } from './meta.js'

/**
 * SQLite 驱动（sql.js，WASM，纯 JS，不需要编译原生模块）。
 *
 * 读写：
 *   - 打开后整份文件读进内存数据库，所有 SQL 都在内存里跑；
 *   - **写语句执行成功后**用 db.export() 覆盖原文件，写前把原文件备份成 `<file>.bak`；
 *   - 写入前检查文件 mtime，被别的程序改过就拒绝写入，避免覆盖别人的改动。
 *
 * 自增 / 主键 / 列类型都从 PRAGMA 读，不另建缓存。
 */
export const meta = {
  id: 'sqlite',
  label: 'SQLite',
  defaultPort: 0,
  defaultUser: '',
  quote: '"',
  form: fileForm({ label: '数据库文件', placeholder: '选择或填写 .db / .sqlite 文件路径' }),
  capabilities: [CAPABILITY.QUERY, CAPABILITY.BROWSE, CAPABILITY.EDIT, CAPABILITY.DDL, CAPABILITY.INDEX, CAPABILITY.ROLLBACK, CAPABILITY.EXPORT],
  install: BUILTIN_INSTALL,
}

const require = createRequire(import.meta.url)
const wasmFile = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')

let sqlPromise = null
function loadSql() {
  if (!sqlPromise) sqlPromise = initSqlJs({ locateFile: () => wasmFile })
  return sqlPromise
}

/** conn.id → { db, file, mtimeMs } */
const databases = new Map()

function fileOf(conn) {
  const file = String(conn.file || '').trim()
  if (!file) throw new HttpError(400, '数据库文件不能为空')
  return path.resolve(file)
}

async function openDatabase(conn) {
  const file = fileOf(conn)
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    throw new HttpError(400, `数据库文件不存在：${file}`)
  }
  if (!stat.isFile()) throw new HttpError(400, `不是文件：${file}`)

  const key = String(conn.id)
  const cached = databases.get(key)
  if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs) return cached

  if (cached) {
    try {
      cached.db.close()
    } catch {
      /* 忽略 */
    }
  }

  const SQL = await loadSql()
  const db = new SQL.Database(fs.readFileSync(file))
  const entry = { db, file, mtimeMs: stat.mtimeMs, backupDone: false }
  databases.set(key, entry)
  return entry
}

/**
 * 把内存库写回文件。
 *
 * 顺序：先确认文件没被外部改过 → 首次写入前备份 `.bak` → 写临时文件再改名，避免写一半损坏。
 * 任何一步失败都抛错，调用方（写语句）不会假装成功。
 */
async function persistEntry(entry) {
  const file = entry.file
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    throw new HttpError(400, `数据库文件不存在，无法写回：${file}`)
  }
  if (Math.abs(stat.mtimeMs - entry.mtimeMs) > 1) {
    throw new HttpError(
      409,
      `数据库文件已被其他程序修改，为避免覆盖已取消写入：${path.basename(file)}（请刷新后重试）`,
    )
  }

  if (!entry.backupDone) {
    try {
      fs.copyFileSync(file, `${file}.bak`)
      entry.backupDone = true
    } catch (err) {
      throw new HttpError(400, `写入前备份失败，已取消写入：${err?.message || err}`)
    }
  }

  const data = Buffer.from(entry.db.export())
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tmp, data)
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 临时文件可能都没创建成功 */
    }
    throw new HttpError(400, `写回数据库文件失败：${err?.message || err}`)
  }
  try {
    entry.mtimeMs = fs.statSync(file).mtimeMs
  } catch {
    /* 拿不到新 mtime 时下次会重新读文件，不影响数据 */
  }
}

export function clearCaches() {
  for (const entry of databases.values()) {
    try {
      entry.db.close()
    } catch {
      /* 忽略 */
    }
  }
  databases.clear()
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function query(db, sql, params = []) {
  const stmt = db.prepare(sql)
  try {
    if (params.length) stmt.bind(params)
    const rows = []
    while (stmt.step()) rows.push(stmt.get())
    return rows
  } finally {
    stmt.free()
  }
}

function scalar(db, sql) {
  const rows = db.exec(sql)
  return rows?.[0]?.values?.[0]?.[0]
}

function leadingKeyword(sql) {
  const text = String(sql || '')
  const match = /^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/)|\s)*([A-Za-z]+)/.exec(text)
  return match ? match[1].toUpperCase() : 'SQL'
}

const READONLY_KEYWORDS = new Set(['SELECT', 'WITH', 'PRAGMA', 'EXPLAIN', 'VALUES'])

/* ---------------- 连接 ---------------- */

export async function test(conn) {
  const started = performance.now()
  const entry = await openDatabase(conn)
  const version = scalar(entry.db, 'select sqlite_version()')
  return {
    ok: true,
    elapsedMs: Math.round(performance.now() - started),
    serverVersion: `SQLite ${version ?? ''}`.trim(),
    currentUser: undefined,
    extra: { file: entry.file },
  }
}

export async function serverVersion(conn) {
  const entry = await openDatabase(conn)
  const version = scalar(entry.db, 'select sqlite_version()')
  return version == null ? null : String(version)
}

export async function listDatabases(conn) {
  const entry = await openDatabase(conn)
  const rows = dbRows(entry.db, 'PRAGMA database_list')
  return rows
    .filter((row) => String(row[1]) !== 'temp')
    .map((row) => ({
      name: String(row[1]),
      system: false,
    }))
}

function dbRows(db, sql) {
  return db.exec(sql)?.[0]?.values ?? []
}

/* ---------------- 表 / 列 ---------------- */

export async function listTables(conn, database) {
  const entry = await openDatabase(conn)
  const rows = query(
    entry.db,
    `SELECT m.name,
            m.type,
            (SELECT COUNT(*) FROM pragma_table_info(m.name)) AS column_count
       FROM sqlite_master m
      WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%'
      ORDER BY m.name`,
  )
  return rows.map((row) => ({
    schema: String(database || 'main'),
    name: String(row[0]),
    type: String(row[1]) === 'view' ? 'view' : 'table',
    columns: Number(row[2]),
    engine: 'SQLite',
  }))
}

export async function listColumns(conn, database, schema, table) {
  const entry = await openDatabase(conn)
  const rows = dbRows(entry.db, `PRAGMA table_info(${quoteIdent(table)})`)
  const pkCount = rows.filter((row) => Number(row[5]) > 0).length
  return rows.map((row) => {
    // PRAGMA table_info: cid, name, type, notnull, dflt_value, pk
    const primaryKey = Number(row[5]) > 0
    const dataType = row[2] ? String(row[2]) : 'ANY'
    // 单列 INTEGER PRIMARY KEY 是 SQLite 的 rowid 别名，插入时省略会自动生成
    const integerPrimaryKey = primaryKey && pkCount === 1 && dataType.trim().toLowerCase() === 'integer'
    return {
      name: String(row[1]),
      dataType,
      // SQLite 的 PRIMARY KEY 列在 PRAGMA 里 notnull=0，但实际不允许 NULL
      nullable: !Number(row[3]) && !primaryKey,
      default: row[4] == null ? null : String(row[4]),
      key: primaryKey ? 'PRI' : undefined,
      extra: integerPrimaryKey ? 'auto_increment' : undefined,
      maxLength: undefined,
    }
  })
}

function listIndexes(db, table) {
  const indexes = []
  for (const row of dbRows(db, `PRAGMA index_list(${quoteIdent(table)})`)) {
    // seq, name, unique, origin, partial
    const name = String(row[1])
    const columns = dbRows(db, `PRAGMA index_info(${quoteIdent(name)})`).map((column) => String(column[2]))
    indexes.push({
      name,
      unique: Boolean(row[2]),
      primary: String(row[3]) === 'pk',
      type: 'BTREE',
      columns,
    })
  }
  return indexes
}

export async function tableChildren(conn, database, schema, table) {
  const entry = await openDatabase(conn)
  const columns = await listColumns(conn, database, schema, table)
  const indexes = listIndexes(entry.db, table)

  const fkRows = dbRows(entry.db, `PRAGMA foreign_key_list(${quoteIdent(table)})`)
  // id, seq, table, from, to, on_update, on_delete, match
  const fkMap = new Map()
  for (const row of fkRows) {
    const id = String(row[0])
    if (!fkMap.has(id)) {
      fkMap.set(id, {
        name: `fk_${table}_${id}`,
        columns: [],
        referencedTable: String(row[2]),
        referencedColumns: [],
      })
    }
    fkMap.get(id).columns.push(String(row[3]))
    if (row[4] != null) fkMap.get(id).referencedColumns.push(String(row[4]))
  }
  const foreignKeys = [...fkMap.values()]
  const constraints = indexes
    .filter((index) => index.primary || index.unique)
    .map((index) => ({
      name: index.name,
      type: index.primary ? '主键' : '唯一',
      columns: index.columns,
    }))

  const triggers = query(
    entry.db,
    `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`,
    [String(table)],
  ).map((row) => ({ name: String(row[0]), timing: 'AFTER', event: 'UNKNOWN' }))

  return {
    columns: columns.map((column) => ({
      name: column.name,
      type: column.dataType,
      nullable: column.nullable,
      key: column.key || '',
      comment: '',
      default: column.default,
    })),
    indexes: indexes.map((index) => ({ name: index.name, unique: index.unique, columns: index.columns })),
    foreignKeys,
    constraints,
    triggers,
  }
}

export async function describeTable(conn, database, schema, table) {
  const entry = await openDatabase(conn)
  const master = query(
    entry.db,
    `SELECT type, sql FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')`,
    [String(table)],
  )[0]
  if (!master) {
    const err = new Error(`表 ${table} 不存在`)
    err.status = 404
    throw err
  }

  const columns = await listColumns(conn, database, schema, table)
  const indexes = listIndexes(entry.db, table)

  return {
    schema: String(database || 'main'),
    name: String(table),
    type: String(master[0]) === 'view' ? 'view' : 'table',
    info: {
      engine: 'SQLite',
    },
    columns,
    indexes,
    ddl: master[1] ? String(master[1]) : null,
  }
}

/* ---------------- 搜索 / 其它对象 ---------------- */

export async function searchObjects(conn, database, keyword, limit = 200) {
  const entry = await openDatabase(conn)
  const like = `%${keyword}%`
  const tables = query(
    entry.db,
    `SELECT 'table' AS kind, name, NULL AS column_name, type AS sub
       FROM sqlite_master
      WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' AND name LIKE ?`,
    [like],
  )
  const columns = query(
    entry.db,
    `SELECT 'column' AS kind, m.name AS table_name, p.name AS column_name, p.type AS sub
       FROM sqlite_master m
       JOIN pragma_table_info(m.name) p
      WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND p.name LIKE ?`,
    [like],
  )
  return [...tables, ...columns]
    .slice(0, Math.min(Math.max(Number(limit) || 200, 1), 500))
    .map((row) => ({
      kind: String(row[0]),
      schema: String(database || 'main'),
      table: String(row[1]),
      column: row[2] == null ? undefined : String(row[2]),
      sub: row[3] == null ? undefined : String(row[3]),
    }))
}

export async function listRoutines() {
  return []
}

export async function listTriggers(conn, database) {
  const entry = await openDatabase(conn)
  const rows = query(
    entry.db,
    `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name`,
  )
  return rows.map((row) => ({
    schema: String(database || 'main'),
    name: String(row[0]),
    table: String(row[1]),
    statement: row[2] == null ? undefined : String(row[2]),
  }))
}

/* ---------------- 查询 ---------------- */

export async function withClient(conn, database, fn) {
  const entry = await openDatabase(conn)
  const client = {
    database: entry.db,
    entry,
    inTransaction: false,
    async query(sql) {
      const command = leadingKeyword(sql)
      if (command === 'BEGIN' || command === 'START') {
        entry.db.run('BEGIN')
        client.inTransaction = true
        return
      }
      if (command === 'COMMIT' || command === 'END') {
        if (client.inTransaction) {
          entry.db.run('COMMIT')
          client.inTransaction = false
          await persistEntry(entry)
        }
        return
      }
      if (command === 'ROLLBACK') {
        if (client.inTransaction) entry.db.run('ROLLBACK')
        client.inTransaction = false
        return
      }
      const before = client.inTransaction
      const result = entry.db.exec(String(sql))
      if (!READONLY_KEYWORDS.has(command) && !before && !client.inTransaction) {
        await persistEntry(entry)
      }
      return result
    },
  }
  const session = { discard: false }
  try {
    return await fn(client, session)
  } finally {
    if (client.inTransaction) {
      try {
        entry.db.run('ROLLBACK')
      } catch {
        /* 忽略 */
      }
      client.inTransaction = false
    }
  }
}

function inferType(values, columnIndex) {
  for (const row of values) {
    const value = row[columnIndex]
    if (value == null) continue
    if (typeof value === 'number') return Number.isInteger(value) ? 'INTEGER' : 'REAL'
    if (typeof value === 'string') return 'TEXT'
    if (value instanceof Uint8Array) return 'BLOB'
    return typeof value === 'boolean' ? 'INTEGER' : 'TEXT'
  }
  return 'UNKNOWN'
}

export async function runStatement(client, sql, { rowLimit = 0, target, database } = {}) {
  const command = leadingKeyword(sql)
  const db = client.database
  const beforeInTransaction = Boolean(client.inTransaction)
  let sets
  try {
    sets = db.exec(String(sql))
  } catch (err) {
    const wrapped = err instanceof Error ? err : new Error(String(err))
    wrapped.message = `SQLite: ${wrapped.message}`
    throw wrapped
  }

  // 事务状态跟踪：BEGIN 打开，COMMIT / ROLLBACK 关闭
  if (command === 'BEGIN' || command === 'START') client.inTransaction = true
  if (command === 'COMMIT' || command === 'END') client.inTransaction = false
  if (command === 'ROLLBACK') client.inTransaction = false

  // 写语句成功后写回文件：事务中的语句等 COMMIT 再落盘
  const isCommit = command === 'COMMIT' || command === 'END'
  if (client.entry && !READONLY_KEYWORDS.has(command)) {
    const outsideTransaction = !beforeInTransaction && !client.inTransaction
    if (isCommit || outsideTransaction) await persistEntry(client.entry)
  }

  const set = sets?.[0]
  if (!set) {
    /*
     * sql.js 的 db.exec 在查询返回 0 行时不会给出 sets，空表预览会被当成普通 command，
     * 连表头都没有。表标签页带 target 时用 PRAGMA table_info 补列头（声明类型），返回 0 行结果集。
     */
    if (target?.table && client.entry && ['SELECT', 'WITH', 'PRAGMA', 'EXPLAIN'].includes(command)) {
      let columns = []
      try {
        columns = tableInfoRows(client.entry.db, String(target.table)).map((column) => ({
          name: column.name,
          type: column.dataType,
        }))
      } catch {
        columns = []
      }
      if (columns.length) {
        return {
          kind: 'rows',
          command,
          columns,
          rows: [],
          rowCount: 0,
          edit: resolveEditContext(client.entry.db, database, target),
        }
      }
    }
    return { kind: 'command', command, affectedRows: undefined, rowCount: 0 }
  }
  // 表 / 视图数据页带 target 时用声明的列类型；否则空表 / 全 NULL 会被推断成 UNKNOWN
  let declaredColumns = null
  if (target?.table && client.entry) {
    try {
      declaredColumns = tableInfoRows(client.entry.db, String(target.table))
    } catch {
      declaredColumns = null
    }
  }
  const declaredByName = new Map((declaredColumns || []).map((column) => [column.name.toLowerCase(), column]))
  const columns = set.columns.map((name, index) => ({
    name: String(name),
    type: declaredByName.get(String(name).toLowerCase())?.dataType || inferType(set.values, index),
  }))
  const allRows = set.values.map((row) => row.map(toJsonValue))
  const rows = rowLimit > 0 ? allRows.slice(0, rowLimit) : allRows
  return {
    kind: 'rows',
    command,
    columns,
    rows,
    rowCount: rows.length,
    edit: target && client.entry ? resolveEditContext(client.entry.db, database, target) : null,
  }
}

/**
 * 在一个事务里顺序执行一组回滚语句；任何一条失败就整体回滚。
 * COMMIT 时 withClient 会自动把内存库写回文件。
 */
export async function runTransaction(conn, database, statements) {
  return withClient(conn, database, (client) => runStatementsInTransaction(client, statements, { label: '回滚' }))
}

export async function streamRows(conn, database, sql, { onFields, onBatch, limit = 0 } = {}) {
  const statement = await withClient(conn, database, (client) => runStatement(client, sql))
  if (statement.kind !== 'rows') {
    return { columns: [], rowCount: statement.affectedRows ?? 0 }
  }
  const rows = limit > 0 ? statement.rows.slice(0, limit) : statement.rows
  onFields?.(statement.columns)
  if (rows.length) onBatch?.(rows)
  return { columns: statement.columns, rowCount: rows.length }
}

/* ---------------- 行级读写（更新 / 删除 / 插入） ---------------- */

/** PRAGMA table_info 的原始行 → 列元数据 */
function tableInfoRows(db, table) {
  return dbRows(db, `PRAGMA table_info(${quoteIdent(table)})`).map((row) => {
    const pkOrder = Number(row[5]) || 0
    return {
      name: String(row[1]),
      dataType: row[2] ? String(row[2]) : 'ANY',
      // 主键列在 PRAGMA 里 notnull=0，但实际不允许 NULL
      nullable: !Number(row[3]) && pkOrder === 0,
      default: row[4] == null ? null : String(row[4]),
      pkOrder,
    }
  })
}

function tableKindOf(db, table) {
  const row = dbRows(db, `SELECT type FROM sqlite_master WHERE name = ${quoteIdent(table)} AND type IN ('table','view')`)[0]
  return row ? String(row[0]) : null
}

/** 写操作前的目标校验：必须是基础表，且涉及的列都真实存在 */
function validateTarget(db, table, items) {
  if (!table) throw badRequest('缺少表名')
  if (tableKindOf(db, table) !== 'table') throw badRequest(`只能修改基础表：${table} 是视图或不存在`)
  const allowed = new Set(tableInfoRows(db, table).map((column) => column.name.toLowerCase()))
  for (const item of items) {
    if (!item || !allowed.has(String(item.column || '').toLowerCase())) {
      throw badRequest(`列不存在：${item?.column || ''}`)
    }
  }
}

/** 写回失败时把缓存丢掉：保证内存与文件不被悄悄分叉 */
async function persistOrDrop(conn, entry) {
  try {
    await persistEntry(entry)
  } catch (err) {
    databases.delete(String(conn.id))
    throw err
  }
}

/**
 * 结果集的编辑上下文：表标签页预览 SELECT 时调用。
 * 只对基础表返回——视图不当作可编辑对象。
 */
function resolveEditContext(db, database, target) {
  if (!target?.table) return null
  const table = String(target.table)
  if (tableKindOf(db, table) !== 'table') return null
  const columns = tableInfoRows(db, table)
  const primaryKey = columns
    .filter((column) => column.pkOrder > 0)
    .sort((a, b) => a.pkOrder - b.pkOrder)
    .map((column) => column.name)
  return {
    schema: String(database || 'main'),
    table,
    primaryKey,
    columns: columns.map((column) => column.name),
    columnMeta: columns.map((column) => ({
      name: column.name,
      dataType: column.dataType.toLowerCase(),
      nullable: column.nullable,
      default: column.default,
      extra: column.pkOrder > 0 ? 'primary key' : '',
    })),
  }
}

/** 0 行受影响时，区分 unchanged / changed / missing */
function diagnoseMiss(db, table, key, expected) {
  const { clause, params } = buildWhere(key, [], {
    quote: quoteIdent,
    placeholder: PLACEHOLDERS.question,
  })
  const selectColumns = expected.length
    ? expected.map((item) => quoteIdent(item.column)).join(', ')
    : '1 AS ok'
  const stmt = db.prepare(`SELECT ${selectColumns} FROM ${quoteIdent(table)} WHERE ${clause} LIMIT 1`)
  try {
    if (params.length) stmt.bind(params)
    if (!stmt.step()) return { reason: 'missing' }
    const row = stmt.get()
    if (!expected.length) return { reason: 'unchanged' }
    const stillMatches = expected.every((item, index) => {
      const value = Array.isArray(row) ? row[index] : row[item.column]
      return sameValue(item.value, value)
    })
    return { reason: stillMatches ? 'unchanged' : 'changed' }
  } finally {
    stmt.free()
  }
}

/**
 * 改一行里的若干列。
 * expected 里是要保持不变的旧值（乐观锁）：只有旧值仍然匹配才会更新。
 */
export async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  const entry = await openDatabase(conn)
  validateTarget(entry.db, table, [...key, ...changes, ...expected])

  const { clause, params } = buildWhere(key, expected, {
    quote: quoteIdent,
    placeholder: PLACEHOLDERS.question,
  })
  const sql =
    `UPDATE ${quoteIdent(table)} SET ${changes.map((item) => `${quoteIdent(item.column)} = ?`).join(', ')} ` +
    `WHERE ${clause}`
  const stmt = entry.db.prepare(sql)
  try {
    stmt.bind([...changes.map((item) => (item.value === undefined ? null : item.value)), ...params])
    stmt.step()
  } finally {
    stmt.free()
  }
  const affectedRows = entry.db.getRowsModified()
  await persistOrDrop(conn, entry)

  if (affectedRows > 0) return { affectedRows }
  return { affectedRows: 0, ...diagnoseMiss(entry.db, table, key, expected) }
}

/** 删行：keys 是「主键组」的数组，支持一次删多行 */
export async function deleteRows(conn, database, { schema, table, keys }) {
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  const entry = await openDatabase(conn)
  validateTarget(entry.db, table, keys.flat())

  let deletedRows = 0
  for (const key of keys) {
    const { clause, params } = buildWhere(key, [], {
      quote: quoteIdent,
      placeholder: PLACEHOLDERS.question,
    })
    const stmt = entry.db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE ${clause}`)
    try {
      if (params.length) stmt.bind(params)
      stmt.step()
    } finally {
      stmt.free()
    }
    deletedRows += entry.db.getRowsModified()
  }
  await persistOrDrop(conn, entry)
  return { deletedRows }
}

/** 插行：values 是 [{column, value}]，返回自增 ID（如果有） */
export async function insertRow(conn, database, { schema, table, values }) {
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  const entry = await openDatabase(conn)
  validateTarget(entry.db, table, values)
  const { columns, marks, params } = buildInsertColumns(values, {
    quote: quoteIdent,
    placeholder: PLACEHOLDERS.question,
  })

  const stmt = entry.db.prepare(`INSERT INTO ${quoteIdent(table)} (${columns}) VALUES (${marks})`)
  try {
    stmt.bind(params)
    stmt.step()
  } finally {
    stmt.free()
  }
  const affectedRows = entry.db.getRowsModified()
  const insertId = scalar(entry.db, 'SELECT last_insert_rowid()')
  await persistOrDrop(conn, entry)
  return {
    affectedRows,
    insertId: insertId != null && String(insertId) !== '0' ? String(insertId) : undefined,
  }
}

/* ---------------- 建表 / 改表 / 复制 / 清空 / 对象定义 ---------------- */

export async function buildDdl(conn, database, spec) {
  const schema = String(spec.schema || database || 'main')
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema }, 'sqlite')
  }
  const current = await listColumns(conn, database, schema, spec.table)
  // SQLite 没有表/列注释，currentComment 固定为空
  return alterTableSql({ ...spec, schema, currentComment: '' }, current, 'sqlite')
}

export async function executeDdl(conn, database, statements) {
  return withClient(conn, database, async (client) => {
    for (const sql of statements) await client.query(String(sql))
  })
}

export async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: String(spec.schema || database || 'main') }, 'sqlite')
  await executeDdl(conn, database, statements)
  return { statements }
}

/** 清空表：SQLite 没有 TRUNCATE，用 DELETE 并顺手归零自增序列 */
export async function truncateTable(conn, database, { schema, table }) {
  const entry = await openDatabase(conn)
  if (tableKindOf(entry.db, table) !== 'table') throw badRequest(`只能清空基础表：${table} 是视图或不存在`)
  const sql = `DELETE FROM ${quoteIdent(table)}`
  entry.db.run(sql)
  const hasSequence = query(entry.db, `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
  if (hasSequence.length) {
    try {
      entry.db.run(`DELETE FROM sqlite_sequence WHERE name = ?`, [String(table)])
    } catch {
      /* 没有 AUTOINCREMENT 的表没有对应行 */
    }
  }
  await persistOrDrop(conn, entry)
  return { sql }
}

/** 视图 / 触发器的定义语句（SQLite 存在 sqlite_master.sql 里） */
export async function describeObject(conn, database, { type, name }) {
  const entry = await openDatabase(conn)
  const masterType = type === 'view' ? 'view' : type === 'trigger' ? 'trigger' : null
  if (!masterType) throw badRequest(`SQLite 不支持查看该类型对象的定义：${type}`)
  const rows = query(entry.db, `SELECT sql FROM sqlite_master WHERE type = ? AND name = ?`, [
    masterType,
    String(name),
  ])
  return { sql: rows[0]?.[0] ? String(rows[0][0]) : null }
}

export async function dropObject(conn, database, { type, name }) {
  let keyword
  if (type === 'table') keyword = 'TABLE'
  else if (type === 'view') keyword = 'VIEW'
  else if (type === 'trigger') keyword = 'TRIGGER'
  else throw badRequest(`SQLite 不支持删除该类型对象：${type}`)
  const sql = `DROP ${keyword} IF EXISTS ${quoteIdent(name)}`
  await withClient(conn, database, async (client) => {
    await client.query(sql)
  })
  return { sql }
}

/* ---------------- 索引设计 ---------------- */

const INDEX_NAME = /^[A-Za-z0-9_$\u4e00-\u9fa5]{1,128}$/

/** 读一张表的全部索引（含列顺序 / 升降序 / 是否主键），供索引设计器用 */
export async function tableIndexes(conn, database, schema, table) {
  const entry = await openDatabase(conn)
  if (tableKindOf(entry.db, table) !== 'table') throw badRequest(`只能查看基础表的索引：${table}`)
  const indexes = []
  for (const row of dbRows(entry.db, `PRAGMA index_list(${quoteIdent(table)})`)) {
    const name = String(row[1])
    const columns = dbRows(entry.db, `PRAGMA index_xinfo(${quoteIdent(name)})`)
      .filter((column) => Number(column[5]) === 1)
      .map((column) => ({ name: String(column[2]), desc: Number(column[3]) === 1, prefix: null }))
    indexes.push({
      name,
      unique: Boolean(Number(row[2])),
      primary: String(row[3]) === 'pk',
      type: 'BTREE',
      comment: '',
      columns,
    })
  }
  return indexes
}

/**
 * 应用索引变更。
 * changes: [{ op: 'add' | 'drop' | 'modify', name, originalName, columns: [{name, desc}], unique }]
 * 主键索引与 SQLite 自动索引（sqlite_autoindex_*）不在这里改。
 */
export async function applyIndexChanges(conn, database, schema, table, changes, { dryRun = false } = {}) {
  const statements = []

  const checkName = (name) => {
    const value = String(name || '').trim()
    if (!INDEX_NAME.test(value)) throw badRequest(`索引名不合法：${value}`)
    if (value.toUpperCase() === 'PRIMARY' || value.toLowerCase().startsWith('sqlite_')) {
      throw badRequest('主键 / SQLite 自动索引不支持在索引设计器里修改，请用改表语句处理')
    }
    return value
  }
  const columnSql = (columns) => {
    for (const column of columns) {
      const value = String(column.name || '').trim()
      if (!INDEX_NAME.test(value)) throw badRequest(`列名不合法：${value}`)
    }
    return columns
      .map((column) => `${quoteIdent(column.name)}${column.desc ? ' DESC' : ' ASC'}`)
      .join(', ')
  }
  const parseColumns = (columns) =>
    (columns || [])
      .map((column) => (typeof column === 'string' ? { name: column } : column))
      .filter((column) => column && String(column.name || '').trim())

  for (const change of changes || []) {
    const op = String(change.op || '').toLowerCase()
    const name = checkName(change.name)

    if (op === 'drop') {
      statements.push(`DROP INDEX ${quoteIdent(name)}`)
      continue
    }

    const columns = parseColumns(change.columns)
    if (!columns.length) throw badRequest(`索引 ${name} 至少要有一列`)

    if (op === 'modify') {
      const original = checkName(change.originalName || name)
      statements.push(`DROP INDEX ${quoteIdent(original)}`)
    }

    statements.push(
      `CREATE ${change.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(name)} ON ${quoteIdent(table)} (${columnSql(columns)})`,
    )
  }

  if (dryRun || !statements.length) return { statements, executed: false }

  await withClient(conn, database, async (client) => {
    for (const sql of statements) await client.query(sql)
  })
  return { statements, executed: true }
}

/* ---------------- 自动回滚：.bak 整库恢复 ---------------- */

/** 当前文件与 .bak 的 stat（拿不到返回 null） */
function statOrNull(file) {
  try {
    const stat = fs.statSync(file)
    return { path: file, size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  }
}

/**
 * SQLite 没有服务端事务日志，也没有可回放的 WAL 行镜像。
 * 能做的是：利用本驱动「首次写入前自动备份」的 <file>.bak 整库恢复。
 * 这是整库回退，不是按时间窗/按表的行级回滚，所以文案要说清楚。
 */
export async function rollbackInfo(conn) {
  const file = fileOf(conn)
  const backupPath = `${file}.bak`
  const current = statOrNull(file)
  const backup = statOrNull(backupPath)
  if (!backup) {
    return {
      available: false,
      source: 'backup',
      label: 'SQLite .bak 备份',
      reason: '还没有可用的 .bak 备份',
      hint:
        'DBShell 会在本应用首次写入该文件之前自动生成 <文件>.bak；' +
        '也可以手动复制一份 .db 到同目录并命名为 <文件>.bak。',
      backupPath,
      config: { file, backupPath },
      notes: ['SQLite 没有行级日志，当前只能做整库恢复。'],
    }
  }
  return {
    available: true,
    source: 'backup',
    label: 'SQLite .bak 备份',
    canRestoreBackup: true,
    backup: { path: backupPath, size: backup.size, mtimeMs: backup.mtimeMs },
    current: current || null,
    config: { file, backupPath },
    notes: [
      'SQLite 没有服务端变更日志：这里的回滚是「整库恢复到 .bak 备份点」，不是按时间窗的行级回滚。',
      '恢复前会把当前文件再备份成 <文件>.before-restore-<时间戳>，可以反悔。',
      '如果 .bak 不是本应用生成的（例如手工复制），确认它确实是想要的版本再恢复。',
    ],
  }
}

/** SQLite 不能生成行级回滚语句，这里只返回说明，前端据此显示「整库恢复」按钮 */
export async function rollbackPreview(conn) {
  const info = await rollbackInfo(conn)
  return {
    ...info,
    statements: [],
    summary: { events: 0, statements: 0 },
    restoreOnly: true,
    message: info.available ? 'SQLite 使用 .bak 整库恢复，不生成行级 SQL。' : info.reason,
  }
}

/**
 * 从 <file>.bak 恢复整库。
 *
 * 顺序：先把当前文件另存为 .before-restore-*（可反悔）→ 关掉内存缓存 →
 * 拷贝 .bak 到临时文件再改名，避免写一半损坏。恢复后下次查询会重新打开文件。
 */
export async function restoreBackup(conn) {
  const file = fileOf(conn)
  const backupPath = `${file}.bak`
  const backup = statOrNull(backupPath)
  if (!backup) throw new HttpError(400, `没有可恢复的备份：${backupPath}`)
  if (backup.size <= 0) throw new HttpError(400, `备份文件为空：${backupPath}`)

  // 关掉内存库，避免恢复后还拿着旧数据
  const cached = databases.get(String(conn.id))
  if (cached) {
    try {
      cached.db.close()
    } catch {
      /* 忽略 */
    }
    databases.delete(String(conn.id))
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  let safetyPath = `${file}.before-restore-${stamp}`
  let suffix = 1
  while (fs.existsSync(safetyPath)) {
    safetyPath = `${file}.before-restore-${stamp}-${suffix}`
    suffix += 1
  }

  if (fs.existsSync(file)) fs.copyFileSync(file, safetyPath)

  const tmp = `${file}.restore-tmp-${process.pid}-${Date.now()}`
  try {
    fs.copyFileSync(backupPath, tmp)
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 临时文件可能没创建成功 */
    }
    throw new HttpError(400, `恢复备份失败：${err?.message || err}`)
  }

  const current = statOrNull(file)
  return {
    restored: true,
    source: 'backup',
    backupPath,
    safetyPath: fs.existsSync(safetyPath) ? safetyPath : null,
    bytes: current?.size ?? backup.size,
    mtimeMs: current?.mtimeMs ?? null,
    message: '已从 .bak 恢复；恢复前的当前文件已另存为 .before-restore-*。',
  }
}
