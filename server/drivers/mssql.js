import mssql from 'mssql'
import { QUERY_TIMEOUT_MS } from '../config.js'
import { resolveTarget } from '../tunnel.js'
import { toJsonValue } from '../sql/value.js'
import { runStatementsInTransaction } from '../sql/transaction.js'
import { badRequest, buildInsertColumns, buildWhere, PLACEHOLDERS, requireKey, sameValue } from '../sql/row-edit.js'
import { alterTableSql, copyTableSql, createTableSql, quoteString } from '../ddl.js'
import { BUILTIN_INSTALL, CAPABILITY, networkForm } from './meta.js'

/**
 * Microsoft SQL Server 驱动（mssql / tedious，纯 JS，不依赖客户端库）。
 *
 * 已支持：连接、SQL、库表列浏览、数据编辑（改/增/删）、建表改表、导出。
 * 用户管理（users）、诊断（diagnose）、binlog 不实现，
 * 由能力标记让前端隐藏入口，后端调用时统一返回 501。
 */
export const meta = {
  id: 'mssql',
  label: 'SQL Server',
  defaultPort: 1433,
  defaultUser: 'sa',
  quote: '[',
  form: networkForm({ databasePlaceholder: '例如 master，可留空' }),
  capabilities: [CAPABILITY.QUERY, CAPABILITY.BROWSE, CAPABILITY.EDIT, CAPABILITY.DDL, CAPABILITY.INDEX, CAPABILITY.DIAGNOSE, CAPABILITY.ROLLBACK, CAPABILITY.USERS, CAPABILITY.EXPORT],
  install: BUILTIN_INSTALL,
}

/** 每 连接 :: 数据库 一个连接池（切库要换 database，SQL Server 不能像 MySQL 那样 USE 任意库） */
const pools = new Map()

function poolKey(conn, database) {
  return `${conn.id}::${database || ''}`
}

function baseConfig(conn, target, database) {
  return {
    server: target.host,
    port: Number(target.port),
    user: conn.user,
    password: conn.password || '',
    database: database || conn.database || 'master',
    connectionTimeout: 10000,
    requestTimeout: QUERY_TIMEOUT_MS,
    options: {
      encrypt: Boolean(conn.ssl),
      trustServerCertificate: true,
      enableArithAbort: true,
      appName: 'DBShell',
    },
    pool: { max: 5, min: 0, idleTimeoutMillis: 60000 },
  }
}

async function connectPool(conn, database) {
  const target = await resolveTarget(conn)
  const pool = new mssql.ConnectionPool(baseConfig(conn, target, database))
  pool.on('error', () => {})
  await pool.connect()
  return pool
}

async function getPool(conn, database) {
  const key = poolKey(conn, database)
  const existing = pools.get(key)
  if (existing && existing.connected) return existing
  if (existing) pools.delete(key)
  const pool = await connectPool(conn, database)
  pools.set(key, pool)
  return pool
}

export function clearCaches() {
  const entries = [...pools.entries()]
  pools.clear()
  for (const [, pool] of entries) {
    try {
      void pool.close().catch(() => {})
    } catch {
      /* 已断开 */
    }
  }
}

function errorFromSqlServer(err) {
  const e = err instanceof Error ? err : new Error(String(err || 'SQL Server 错误'))
  if (err?.code === 'ELOGIN') e.message = '登录失败：用户名或密码不正确，或该账号不允许远程连接'
  if (err?.code === 'ESOCKET') e.message = '无法连接到 SQL Server（检查主机/端口/防火墙，以及是否启用了 TCP/IP）'
  return e
}

/* ---------------- 连接 ---------------- */

export async function test(conn) {
  const started = performance.now()
  const target = await resolveTarget(conn)
  const pool = new mssql.ConnectionPool(baseConfig(conn, target, conn.database || 'master'))
  pool.on('error', () => {})
  try {
    await pool.connect()
    const result = await pool.request().query(
      `SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version,
              @@VERSION AS full_version,
              SUSER_SNAME() AS [user],
              DB_NAME() AS [database]`,
    )
    const row = result.recordset?.[0] || {}
    return {
      ok: true,
      elapsedMs: Math.round(performance.now() - started),
      serverVersion: `Microsoft SQL Server ${row.version ?? ''}`.trim(),
      currentUser: row.user ? String(row.user) : undefined,
      extra: { database: row.database ? String(row.database) : undefined },
    }
  } catch (err) {
    throw errorFromSqlServer(err)
  } finally {
    await pool.close().catch(() => {})
  }
}

export async function serverVersion(conn) {
  const pool = await getPool(conn, conn.database || 'master')
  const result = await pool
    .request()
    .query("SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version")
  return result.recordset?.[0]?.version ? String(result.recordset[0].version) : null
}

export async function listDatabases(conn) {
  const pool = await getPool(conn, 'master')
  const result = await pool.request().query(
    `SELECT name, collation_name
       FROM sys.databases
      WHERE state = 0
      ORDER BY database_id`,
  )
  const system = new Set(['master', 'tempdb', 'model', 'msdb'])
  return (result.recordset || []).map((row) => ({
    name: String(row.name),
    charset: row.collation_name ? String(row.collation_name) : undefined,
    system: system.has(String(row.name).toLowerCase()),
  }))
}

/* ---------------- 表 / 列 ---------------- */

export async function listTables(conn, database) {
  const pool = await getPool(conn, database)
  const result = await pool.request().query(
    `SELECT s.name AS schema_name,
            o.name AS table_name,
            o.type AS object_type,
            (SELECT SUM(p.rows) FROM sys.partitions p
              WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)) AS row_estimate,
            (SELECT COUNT(*) FROM sys.columns c WHERE c.object_id = o.object_id) AS column_count,
            (SELECT CAST(ep.value AS nvarchar(4000))
               FROM sys.extended_properties ep
              WHERE ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description') AS table_comment
       FROM sys.objects o
       JOIN sys.schemas s ON s.schema_id = o.schema_id
      WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
      ORDER BY s.name, o.name`,
  )
  return (result.recordset || []).map((row) => ({
    schema: String(row.schema_name),
    name: String(row.table_name),
    type: String(row.object_type).trim().toUpperCase() === 'V' ? 'view' : 'table',
    rows: row.row_estimate == null ? undefined : Number(row.row_estimate),
    columns: row.column_count == null ? undefined : Number(row.column_count),
    comment: row.table_comment ? String(row.table_comment) : undefined,
    engine: 'SQL Server',
  }))
}

function formatColumnType(row) {
  const type = String(row.DATA_TYPE || '').toLowerCase()
  const length = row.CHARACTER_MAXIMUM_LENGTH
  const precision = row.NUMERIC_PRECISION
  const scale = row.NUMERIC_SCALE
  if (length != null) {
    const n = Number(length)
    return `${type}(${n === -1 ? 'max' : n})`
  }
  if (precision != null && scale != null && ['decimal', 'numeric'].includes(type)) {
    return `${type}(${Number(precision)},${Number(scale)})`
  }
  return type
}

export async function listColumns(conn, database, schema, table) {
  const pool = await getPool(conn, database)
  return fetchColumns(pool, schema, table)
}

/** 列信息（给 listColumns 与 edit 上下文共用，直接收 pool） */
async function fetchColumns(pool, schema, table) {
  const request = pool.request()
  request.input('schema', mssql.NVarChar, String(schema || 'dbo'))
  request.input('table', mssql.NVarChar, String(table))
  request.input('full_name', mssql.NVarChar, `[${String(schema || 'dbo').replace(/]/g, ']]')}].[${String(table).replace(/]/g, ']]')}]`)
  const result = await request.query(
    `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, c.COLUMN_DEFAULT,
            c.CHARACTER_MAXIMUM_LENGTH, c.NUMERIC_PRECISION, c.NUMERIC_SCALE,
            COLUMNPROPERTY(OBJECT_ID(@full_name), c.COLUMN_NAME, 'IsIdentity') AS IS_IDENTITY,
            COLUMNPROPERTY(OBJECT_ID(@full_name), c.COLUMN_NAME, 'IsComputed') AS IS_COMPUTED,
            (SELECT CAST(ep.value AS nvarchar(4000))
               FROM sys.extended_properties ep
               JOIN sys.columns sc ON sc.object_id = ep.major_id AND sc.column_id = ep.minor_id
              WHERE sc.object_id = OBJECT_ID(@full_name)
                AND sc.name = c.COLUMN_NAME AND ep.name = 'MS_Description') AS COLUMN_COMMENT,
            CASE WHEN EXISTS (
              SELECT 1
                FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
                JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
                  ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
                 AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
                 AND kcu.TABLE_NAME = tc.TABLE_NAME
               WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
                 AND tc.TABLE_SCHEMA = c.TABLE_SCHEMA
                 AND tc.TABLE_NAME = c.TABLE_NAME
                 AND kcu.COLUMN_NAME = c.COLUMN_NAME
            ) THEN 'PRI' ELSE '' END AS COLUMN_KEY
       FROM INFORMATION_SCHEMA.COLUMNS c
      WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
      ORDER BY c.ORDINAL_POSITION`,
  )
  return (result.recordset || []).map((row) => {
    const extra = [row.IS_IDENTITY ? 'identity' : '', row.IS_COMPUTED ? 'generated' : '']
      .filter(Boolean)
      .join(' ')
    return {
      name: String(row.COLUMN_NAME),
      dataType: formatColumnType(row),
      nullable: String(row.IS_NULLABLE).toUpperCase() === 'YES',
      default: row.COLUMN_DEFAULT == null ? null : String(row.COLUMN_DEFAULT),
      key: row.COLUMN_KEY ? String(row.COLUMN_KEY) : undefined,
      extra: extra || undefined,
      comment: row.COLUMN_COMMENT ? String(row.COLUMN_COMMENT) : undefined,
      maxLength: row.CHARACTER_MAXIMUM_LENGTH == null ? undefined : Number(row.CHARACTER_MAXIMUM_LENGTH),
    }
  })
}

async function listIndexes(conn, database, schema, table) {
  const pool = await getPool(conn, database)
  const request = pool.request()
  request.input('full_name', mssql.NVarChar, `[${String(schema).replace(/]/g, ']]')}].[${String(table).replace(/]/g, ']]')}]`)
  const result = await request.query(
    `SELECT i.name, i.is_unique, i.is_primary_key, i.type_desc,
            c.name AS column_name, ic.key_ordinal
       FROM sys.indexes i
       JOIN sys.index_columns ic
         ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(@full_name) AND i.name IS NOT NULL
      ORDER BY i.name, ic.key_ordinal`,
  )
  const map = new Map()
  for (const row of result.recordset || []) {
    const name = String(row.name)
    if (!map.has(name)) {
      map.set(name, {
        name,
        unique: Boolean(row.is_unique),
        primary: Boolean(row.is_primary_key),
        type: row.type_desc ? String(row.type_desc) : undefined,
        columns: [],
      })
    }
    if (row.column_name) map.get(name).columns.push(String(row.column_name))
  }
  return [...map.values()]
}

export async function tableChildren(conn, database, schema, table) {
  const targetSchema = schema || 'dbo'
  const [columns, indexes] = await Promise.all([
    listColumns(conn, database, targetSchema, table).catch(() => []),
    listIndexes(conn, database, targetSchema, table).catch(() => []),
  ])

  const constraints = indexes
    .filter((index) => index.primary || index.unique)
    .map((index) => ({
      name: index.name,
      type: index.primary ? '主键' : '唯一',
      columns: index.columns,
    }))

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
    foreignKeys: [],
    constraints,
    triggers: [],
  }
}

export async function describeTable(conn, database, schema, table) {
  const targetSchema = schema || 'dbo'
  const pool = await getPool(conn, database)
  const request = pool.request()
  request.input('full_name', mssql.NVarChar, `[${String(targetSchema).replace(/]/g, ']]')}].[${String(table).replace(/]/g, ']]')}]`)
  const objectResult = await request.query(
    `SELECT o.type, o.create_date, o.modify_date,
            (SELECT CAST(ep.value AS nvarchar(4000))
               FROM sys.extended_properties ep
              WHERE ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description') AS comment
       FROM sys.objects o
      WHERE o.object_id = OBJECT_ID(@full_name)`,
  )
  const object = objectResult.recordset?.[0]
  if (!object) {
    const err = new Error(`表 ${targetSchema}.${table} 不存在`)
    err.status = 404
    throw err
  }

  const columns = await listColumns(conn, database, targetSchema, table)
  const indexes = await listIndexes(conn, database, targetSchema, table)

  return {
    schema: targetSchema,
    name: String(table),
    type: String(object.type || '').trim().toUpperCase() === 'V' ? 'view' : 'table',
    info: {
      engine: 'SQL Server',
      comment: object.comment ? String(object.comment) : undefined,
      rows: undefined,
      createdAt: object.create_date ? new Date(object.create_date).toISOString() : undefined,
      updatedAt: object.modify_date ? new Date(object.modify_date).toISOString() : undefined,
    },
    columns,
    indexes,
    ddl: null,
  }
}

/* ---------------- 搜索 / 其它对象 ---------------- */

export async function searchObjects(conn, database, keyword, limit = 200) {
  const pool = await getPool(conn, database)
  const request = pool.request()
  request.input('like', mssql.NVarChar, `%${keyword}%`)
  request.input('limit', mssql.Int, Math.min(Math.max(Number(limit) || 200, 1), 500))
  const result = await request.query(
    `SELECT TOP (@limit) 'table' AS kind, TABLE_SCHEMA, TABLE_NAME, NULL AS COLUMN_NAME,
            TABLE_TYPE AS sub
       FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_NAME LIKE @like
      UNION ALL
     SELECT TOP (@limit) 'column' AS kind, TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME,
            DATA_TYPE AS sub
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE COLUMN_NAME LIKE @like`,
  )
  return (result.recordset || []).map((row) => ({
    kind: String(row.kind),
    schema: String(row.TABLE_SCHEMA),
    table: String(row.TABLE_NAME),
    column: row.COLUMN_NAME == null ? undefined : String(row.COLUMN_NAME),
    sub: row.sub == null ? undefined : String(row.sub),
  }))
}

export async function listRoutines(conn, database) {
  const pool = await getPool(conn, database)
  const result = await pool.request().query(
    `SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE
       FROM INFORMATION_SCHEMA.ROUTINES
      ORDER BY ROUTINE_TYPE, ROUTINE_NAME`,
  )
  return (result.recordset || []).map((row) => ({
    schema: String(row.ROUTINE_SCHEMA),
    name: String(row.ROUTINE_NAME),
    type: String(row.ROUTINE_TYPE).toUpperCase().includes('PROCEDURE') ? 'procedure' : 'function',
  }))
}

export async function listTriggers(conn, database) {
  const pool = await getPool(conn, database)
  const result = await pool.request().query(
    `SELECT s.name AS schema_name, tr.name AS trigger_name, o.name AS table_name,
            tr.is_instead_of_trigger
       FROM sys.triggers tr
       JOIN sys.objects o ON o.object_id = tr.parent_id
       JOIN sys.schemas s ON s.schema_id = o.schema_id
      WHERE tr.is_ms_shipped = 0
      ORDER BY s.name, o.name, tr.name`,
  )
  return (result.recordset || []).map((row) => ({
    schema: String(row.schema_name),
    name: String(row.trigger_name),
    table: String(row.table_name),
    timing: row.is_instead_of_trigger ? 'INSTEAD OF' : 'AFTER',
  }))
}

/* ---------------- 查询 ---------------- */

function leadingKeyword(sql) {
  const text = String(sql || '')
  const match = /^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/)|\s)*([A-Za-z]+)/.exec(text)
  return match ? match[1].toUpperCase() : 'SQL'
}

export async function withClient(conn, database, fn) {
  const key = poolKey(conn, database)
  const pool = await getPool(conn, database)
  const session = { discard: false }

  /** 一个轻量 client：支持 query()，并把 BEGIN/COMMIT/ROLLBACK 映射到 mssql.Transaction */
  const client = {
    pool,
    transaction: null,
    request() {
      return client.transaction ? new mssql.Request(client.transaction) : pool.request()
    },
    async query(sql) {
      const command = leadingKeyword(sql)
      if (command === 'BEGIN' || command === 'START') {
        if (!client.transaction) {
          client.transaction = new mssql.Transaction(pool)
          await client.transaction.begin()
        }
        return
      }
      if (command === 'COMMIT' || command === 'END') {
        if (client.transaction) {
          const transaction = client.transaction
          client.transaction = null
          await transaction.commit()
        }
        return
      }
      if (command === 'ROLLBACK') {
        if (client.transaction) {
          const transaction = client.transaction
          client.transaction = null
          await transaction.rollback()
        }
        return
      }
      return client.request().query(String(sql))
    },
  }

  try {
    return await fn(client, session)
  } finally {
    if (client.transaction) {
      try {
        await client.transaction.rollback()
      } catch {
        session.discard = true
      }
      client.transaction = null
    }
    if (session.discard) {
      pools.delete(key)
      try {
        await pool.close()
      } catch {
        /* 已断开 */
      }
    }
  }
}

export async function runStatement(client, sql, { database, target } = {}) {
  try {
    if (!client || typeof client.request !== 'function') throw new Error('SQL Server 会话未就绪')
    const request = client.request()
    const result = await request.query(String(sql))
    const recordset = (result.recordsets || [])[0]
    if (recordset && recordset.length > 0) {
      const columnMeta = Object.values(recordset.columns || {}).sort(
        (a, b) => Number(a.index ?? 0) - Number(b.index ?? 0),
      )
      const names = columnMeta.length ? columnMeta.map((column) => column.name) : Object.keys(recordset[0] || {})
      const columns = names.map((name) => {
        const meta = columnMeta.find((column) => column.name === name)
        const typeName = meta?.type?.name || meta?.type?.declaration || 'UNKNOWN'
        return { name: String(name), type: String(typeName).toUpperCase() }
      })
      const rows = recordset.map((row) => names.map((name) => toJsonValue(row?.[name])))
      return {
        kind: 'rows',
        command: leadingKeyword(sql),
        columns,
        rows,
        rowCount: rows.length,
        edit: await safeEditContext(client, target, database),
      }
    }

    // SELECT 可能 0 行：recordsets 里有一条空 recordset，字段信息在 recordset.columns
    if (recordset && recordset.columns) {
      const columnMeta = Object.values(recordset.columns).sort(
        (a, b) => Number(a.index ?? 0) - Number(b.index ?? 0),
      )
      return {
        kind: 'rows',
        command: leadingKeyword(sql),
        columns: columnMeta.map((column) => ({
          name: String(column.name),
          type: String(column.type?.name || column.type?.declaration || 'UNKNOWN').toUpperCase(),
        })),
        rows: [],
        rowCount: 0,
        edit: await safeEditContext(client, target, database),
      }
    }

    const affectedRows = Array.isArray(result.rowsAffected)
      ? result.rowsAffected.reduce((sum, value) => sum + Number(value || 0), 0)
      : undefined
    return {
      kind: 'command',
      command: leadingKeyword(sql),
      affectedRows,
      rowCount: 0,
    }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/**
 * 在一个事务里顺序执行一组回滚语句；任何一条失败就整体回滚。
 * 只应放 DML（SQL Server 的 DDL 可以进事务，但回滚 SQL 不该包含 DDL）。
 */
export async function runTransaction(conn, database, statements) {
  return withClient(conn, database, (client) => runStatementsInTransaction(client, statements, { label: '回滚' }))
}

export async function streamRows(conn, database, sql, { onFields, onBatch, limit = 0 } = {}) {
  const statement = await withClient(conn, database, (pool) => runStatement(pool, sql, { database }))
  if (statement.kind !== 'rows') {
    return { columns: [], rowCount: statement.affectedRows ?? 0 }
  }
  const rows = limit > 0 ? statement.rows.slice(0, limit) : statement.rows
  onFields?.(statement.columns)
  if (rows.length) onBatch?.(rows)
  return { columns: statement.columns, rowCount: rows.length }
}

/** 元数据查询失败时不要拖垮整页 */
export function wrapMeta(promise, fallback) {
  return promise.catch(() => fallback)
}

/* ---------------- 行级读写（更新 / 删除 / 插入） ---------------- */

function quoteId(name) {
  return `[${String(name).replace(/]/g, ']]')}]`
}

function needSchema(schema) {
  return schema && schema !== 'null' ? schema : 'dbo'
}

/** 主键列（按约束里的顺序） */
async function primaryKeyColumns(pool, schema, table) {
  const request = pool.request()
  request.input('schema', mssql.NVarChar, String(schema))
  request.input('table', mssql.NVarChar, String(table))
  const result = await request.query(
    `SELECT kcu.COLUMN_NAME
       FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
       JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
         ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
        AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
        AND kcu.TABLE_NAME = tc.TABLE_NAME
      WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
        AND tc.TABLE_SCHEMA = @schema AND tc.TABLE_NAME = @table
      ORDER BY kcu.ORDINAL_POSITION`,
  )
  return (result.recordset || []).map((row) => String(row.COLUMN_NAME))
}

async function tableKind(pool, schema, table) {
  const request = pool.request()
  request.input('schema', mssql.NVarChar, String(schema))
  request.input('table', mssql.NVarChar, String(table))
  const result = await request.query(
    `SELECT TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table`,
  )
  const type = String(result.recordset?.[0]?.TABLE_TYPE || '').toUpperCase()
  if (type === 'BASE TABLE') return 'table'
  if (type === 'VIEW') return 'view'
  return null
}

/**
 * 结果集的编辑上下文：表标签页预览 SELECT 时调用。
 * 只对基础表返回——视图不当作可编辑对象。
 */
async function resolveEditContext(pool, schema, table) {
  const targetSchema = needSchema(schema)
  if ((await tableKind(pool, targetSchema, table)) !== 'table') return null
  const primaryKey = await primaryKeyColumns(pool, targetSchema, table)
  const columns = await fetchColumns(pool, targetSchema, table)
  return {
    schema: targetSchema,
    table,
    primaryKey,
    columns: columns.map((column) => column.name),
    columnMeta: columns.map((column) => ({
      name: column.name,
      dataType: String(column.dataType || '').toLowerCase(),
      nullable: Boolean(column.nullable),
      default: column.default ?? null,
      extra: '',
    })),
  }
}

/** 给 runStatement 用：拿不到（或不是基础表）就当作不可编辑，别拖垮查询 */
async function safeEditContext(client, target, database) {
  if (!target || !target.table || !client?.pool) return null
  try {
    return await resolveEditContext(client.pool, target.schema || 'dbo', target.table)
  } catch {
    return null
  }
}

/** 写操作前的目标校验：必须是基础表，且涉及的列都真实存在 */
async function validateTarget(pool, schema, table, items) {
  if (!schema) throw badRequest('缺少 schema')
  if (!table) throw badRequest('缺少表名')
  if ((await tableKind(pool, schema, table)) !== 'table') {
    throw badRequest(`只能修改基础表：${schema}.${table} 是视图或不存在`)
  }
  const columns = await fetchColumns(pool, schema, table)
  const allowed = new Set(columns.map((column) => column.name.toLowerCase()))
  for (const item of items) {
    if (!item || !allowed.has(String(item.column || '').toLowerCase())) {
      throw badRequest(`列不存在：${item?.column || ''}`)
    }
  }
  return columns
}

/**
 * 改一行里的若干列。
 * expected 里是要保持不变的旧值（乐观锁）：只有旧值仍然匹配才会更新。
 */
export async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  const targetSchema = needSchema(schema)
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  const pool = await getPool(conn, database)
  try {
    await validateTarget(pool, targetSchema, table, [...key, ...changes, ...expected])

    const request = pool.request()
    let index = 1
    const setParts = []
    for (const item of changes) {
      request.input(`p${index}`, item.value === undefined ? null : item.value)
      setParts.push(`${quoteId(item.column)} = @p${index}`)
      index += 1
    }
    const { clause, params } = buildWhere(key, expected, {
      quote: quoteId,
      placeholder: PLACEHOLDERS.at,
      start: index,
    })
    for (const value of params) {
      request.input(`p${index}`, value === undefined ? null : value)
      index += 1
    }

    // SQL Server 没有 UPDATE ... LIMIT 1，用 TOP (1)
    const sql = `UPDATE TOP (1) ${quoteId(targetSchema)}.${quoteId(table)} SET ${setParts.join(', ')} WHERE ${clause}`
    const result = await request.query(sql)
    const affectedRows = Array.isArray(result.rowsAffected)
      ? result.rowsAffected.reduce((sum, value) => sum + Number(value || 0), 0)
      : 0
    if (affectedRows > 0) return { affectedRows }

    // 0 行：可能是「值没变」也可能是「被别人改/删了」，查一下再定性
    return { affectedRows: 0, ...(await diagnoseMiss(pool, targetSchema, table, key, expected)) }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/** 0 行受影响时，区分 unchanged / changed / missing */
async function diagnoseMiss(pool, schema, table, key, expected) {
  const request = pool.request()
  const { clause, params } = buildWhere(key, [], {
    quote: quoteId,
    placeholder: PLACEHOLDERS.at,
  })
  let index = 1
  for (const value of params) {
    request.input(`p${index}`, value === undefined ? null : value)
    index += 1
  }
  const selectColumns = expected.length
    ? expected.map((item) => quoteId(item.column)).join(', ')
    : '1 AS ok'
  const result = await request.query(
    `SELECT TOP (1) ${selectColumns} FROM ${quoteId(schema)}.${quoteId(table)} WHERE ${clause}`,
  )
  const row = result.recordset?.[0]
  if (!row) return { reason: 'missing' }
  if (!expected.length) return { reason: 'unchanged' }
  const stillMatches = expected.every((item) => sameValue(item.value, row[item.column]))
  return { reason: stillMatches ? 'unchanged' : 'changed' }
}

/** 删行：keys 是「主键组」的数组，支持一次删多行 */
export async function deleteRows(conn, database, { schema, table, keys }) {
  const targetSchema = needSchema(schema)
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  const pool = await getPool(conn, database)
  try {
    await validateTarget(pool, targetSchema, table, keys.flat())

    let deletedRows = 0
    for (const key of keys) {
      const request = pool.request()
      const { clause, params } = buildWhere(key, [], {
        quote: quoteId,
        placeholder: PLACEHOLDERS.at,
      })
      let index = 1
      for (const value of params) {
        request.input(`p${index}`, value === undefined ? null : value)
        index += 1
      }
      const result = await request.query(
        `DELETE TOP (1) FROM ${quoteId(targetSchema)}.${quoteId(table)} WHERE ${clause}`,
      )
      if (Array.isArray(result.rowsAffected)) {
        deletedRows += result.rowsAffected.reduce((sum, value) => sum + Number(value || 0), 0)
      }
    }
    return { deletedRows }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/** 插行：values 是 [{column, value}]，返回自增 ID（如果有） */
export async function insertRow(conn, database, { schema, table, values }) {
  const targetSchema = needSchema(schema)
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  const pool = await getPool(conn, database)
  try {
    await validateTarget(pool, targetSchema, table, values)
    const { columns, marks, params } = buildInsertColumns(values, {
      quote: quoteId,
      placeholder: PLACEHOLDERS.at,
    })

    const request = pool.request()
    let index = 1
    for (const value of params) {
      request.input(`p${index}`, value === undefined ? null : value)
      index += 1
    }
    const sql =
      `SET NOCOUNT ON; ` +
      `INSERT INTO ${quoteId(targetSchema)}.${quoteId(table)} (${columns}) VALUES (${marks}); ` +
      `SELECT CAST(SCOPE_IDENTITY() AS nvarchar(40)) AS insert_id`
    const result = await request.query(sql)
    const raw = result.recordset?.[0]?.insert_id
    const insertId = raw != null && String(raw) !== '0' ? String(raw) : undefined
    return { affectedRows: 1, insertId }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/* ---------------- 建表 / 改表 / 复制 / 清空 / 对象定义 ---------------- */

/** SQL Server 的 COLUMN_DEFAULT 带外层括号（如 ((0))），比较前先剥掉 */
function normalizeDefault(value) {
  let text = String(value ?? '').trim()
  while (text.startsWith('(') && text.endsWith(')') && text.length > 1) {
    text = text.slice(1, -1).trim()
  }
  return text
}

export async function buildDdl(conn, database, spec) {
  const targetSchema = needSchema(spec.schema)
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema: targetSchema }, 'mssql')
  }
  const pool = await getPool(conn, database)
  const current = (await fetchColumns(pool, targetSchema, spec.table)).map((column) => ({
    ...column,
    default: normalizeDefault(column.default),
  }))
  const commentRequest = pool.request()
  commentRequest.input(
    'full_name',
    mssql.NVarChar,
    `[${targetSchema.replace(/]/g, ']]')}].[${String(spec.table).replace(/]/g, ']]')}]`,
  )
  const commentResult = await commentRequest.query(
    `SELECT CAST(ep.value AS nvarchar(4000)) AS comment
       FROM sys.extended_properties ep
      WHERE ep.major_id = OBJECT_ID(@full_name) AND ep.minor_id = 0 AND ep.name = 'MS_Description'`,
  )
  const currentComment = commentResult.recordset?.[0]?.comment ?? ''
  return alterTableSql({ ...spec, schema: targetSchema, currentComment }, current, 'mssql')
}

export async function executeDdl(conn, database, statements) {
  const pool = await getPool(conn, database)
  const transaction = new mssql.Transaction(pool)
  try {
    await transaction.begin()
    for (const sql of statements) {
      await new mssql.Request(transaction).query(String(sql))
    }
    await transaction.commit()
  } catch (err) {
    try {
      await transaction.rollback()
    } catch {
      /* 事务已经断开 */
    }
    throw errorFromSqlServer(err)
  }
}

export async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: needSchema(spec.schema) }, 'mssql')
  await executeDdl(conn, database, statements)
  return { statements }
}

export async function truncateTable(conn, database, { schema, table }) {
  const targetSchema = needSchema(schema)
  const pool = await getPool(conn, database)
  const sql = `TRUNCATE TABLE ${quoteId(targetSchema)}.${quoteId(table)}`
  await pool.request().query(sql)
  return { sql }
}

/** 视图 / 函数 / 存储过程 / 触发器的定义语句（OBJECT_DEFINITION 取原始 CREATE 语句） */
export async function describeObject(conn, database, { type, schema, name }) {
  const targetSchema = needSchema(schema)
  const pool = await getPool(conn, database)
  const request = pool.request()
  request.input(
    'full_name',
    mssql.NVarChar,
    `[${targetSchema.replace(/]/g, ']]')}].[${String(name).replace(/]/g, ']]')}]`,
  )
  const result = await request.query(`SELECT OBJECT_DEFINITION(OBJECT_ID(@full_name)) AS ddl`)
  const ddl = result.recordset?.[0]?.ddl
  if (type === 'routine') {
    const kindRequest = pool.request()
    kindRequest.input(
      'full_name',
      mssql.NVarChar,
      `[${targetSchema.replace(/]/g, ']]')}].[${String(name).replace(/]/g, ']]')}]`,
    )
    const kindResult = await kindRequest.query(`SELECT type FROM sys.objects WHERE object_id = OBJECT_ID(@full_name)`)
    const kind = String(kindResult.recordset?.[0]?.type || '').toUpperCase()
    return { sql: ddl ? String(ddl) : null, routineType: kind === 'P' ? 'procedure' : 'function' }
  }
  return { sql: ddl ? String(ddl) : null }
}

export async function dropObject(conn, database, { type, schema, name, routineType }) {
  const targetSchema = needSchema(schema)
  const pool = await getPool(conn, database)
  const ref = `${quoteId(targetSchema)}.${quoteId(name)}`
  let sql
  if (type === 'table') sql = `DROP TABLE ${ref}`
  else if (type === 'view') sql = `DROP VIEW ${ref}`
  else if (type === 'routine') {
    sql = `DROP ${String(routineType || 'function').toUpperCase() === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'} ${ref}`
  } else if (type === 'trigger') sql = `DROP TRIGGER ${ref}`
  else throw badRequest(`不支持删除该类型对象：${type}`)
  await pool.request().query(sql)
  return { sql }
}

/* ---------------- 索引设计 ---------------- */

const INDEX_NAME = /^[A-Za-z0-9_$#@\u4e00-\u9fa5]{1,128}$/

/** 读一张表的全部索引（含列顺序 / 升降序 / 是否主键），供索引设计器用 */
export async function tableIndexes(conn, database, schema, table) {
  const targetSchema = needSchema(schema)
  const pool = await getPool(conn, database)
  const request = pool.request()
  request.input(
    'full_name',
    mssql.NVarChar,
    `[${targetSchema.replace(/]/g, ']]')}].[${String(table).replace(/]/g, ']]')}]`,
  )
  const result = await request.query(
    `SELECT i.name AS index_name, i.is_unique, i.is_primary_key, i.type_desc,
            c.name AS column_name, ic.key_ordinal, ic.is_descending_key
       FROM sys.indexes i
       JOIN sys.index_columns ic
         ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(@full_name) AND i.name IS NOT NULL
      ORDER BY i.name, ic.key_ordinal`,
  )
  const map = new Map()
  for (const row of result.recordset || []) {
    const name = String(row.index_name)
    if (!map.has(name)) {
      map.set(name, {
        name,
        unique: Boolean(row.is_unique),
        primary: Boolean(row.is_primary_key),
        type: row.type_desc ? String(row.type_desc).replace(/_/g, ' ') : 'NONCLUSTERED',
        comment: '',
        columns: [],
      })
    }
    if (row.column_name) {
      map.get(name).columns.push({
        name: String(row.column_name),
        desc: Boolean(row.is_descending_key),
        prefix: null,
      })
    }
  }
  return [...map.values()]
}

/**
 * 应用索引变更。
 * changes: [{ op: 'add' | 'drop' | 'modify', name, originalName, columns: [{name, desc}], unique, type, comment }]
 * 主键索引不在这里改（SQL Server 的主键是约束，必须走 ALTER TABLE ... DROP CONSTRAINT）。
 */
export async function applyIndexChanges(conn, database, schema, table, changes, { dryRun = false } = {}) {
  const targetSchema = needSchema(schema)
  const ref = `${quoteId(targetSchema)}.${quoteId(table)}`
  const statements = []

  const checkName = (name) => {
    const value = String(name || '').trim()
    if (!INDEX_NAME.test(value)) throw badRequest(`索引名不合法：${value}`)
    if (value.toUpperCase() === 'PRIMARY') {
      throw badRequest('主键索引不支持在索引设计器里修改，请用改表语句处理')
    }
    return value
  }
  const columnSql = (columns) => {
    for (const column of columns) {
      const value = String(column.name || '').trim()
      if (!INDEX_NAME.test(value)) throw badRequest(`列名不合法：${value}`)
    }
    return columns
      .map((column) => `${quoteId(column.name)}${column.desc ? ' DESC' : ' ASC'}`)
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
      statements.push(`DROP INDEX ${quoteId(name)} ON ${ref}`)
      continue
    }

    const columns = parseColumns(change.columns)
    if (!columns.length) throw badRequest(`索引 ${name} 至少要有一列`)

    if (op === 'modify') {
      const original = checkName(change.originalName || name)
      statements.push(`DROP INDEX ${quoteId(original)} ON ${ref}`)
    }

    const kind = String(change.type || '').toUpperCase() === 'CLUSTERED' ? 'CLUSTERED ' : ''
    statements.push(
      `CREATE ${change.unique ? 'UNIQUE ' : ''}${kind}INDEX ${quoteId(name)} ON ${ref} (${columnSql(columns)})`,
    )
  }

  if (dryRun || !statements.length) return { statements, executed: false }

  const pool = await getPool(conn, database)
  try {
    for (const sql of statements) await pool.request().query(sql)
  } catch (err) {
    throw errorFromSqlServer(err)
  }
  return { statements, executed: true }
}

/* ---------------- 诊断：执行计划 ---------------- */

/**
 * 执行计划（SET SHOWPLAN_ALL ON，只编译不执行）。
 *
 * 两个坑：
 *   1. SHOWPLAN 的 SET 必须是 batch 里的唯一语句；
 *   2. 必须用 request.batch()（execSqlBatch），mssql 默认的 query() 走 sp_executesql(RPC)，
 *      SET 在 RPC 里不生效，查询会真的执行。
 * 所以这里开一个 max=1 的临时连接池，保证「开 → 查 → 关」在同一条连接上。
 */
export async function explain(conn, database, sql) {
  const text = String(sql).trim().replace(/;\s*$/, '')
  const target = await resolveTarget(conn)
  const pool = new mssql.ConnectionPool({
    ...baseConfig(conn, target, database),
    pool: { max: 1, min: 0, idleTimeoutMillis: 5000 },
  })
  pool.on('error', () => {})
  let rows = []
  try {
    await pool.connect()
    await pool.request().batch('SET SHOWPLAN_ALL ON')
    try {
      const result = await pool.request().batch(text)
      rows = (result.recordsets || []).find((set) => set.length > 0 && 'StmtText' in set[0]) || []
    } finally {
      try {
        await pool.request().batch('SET SHOWPLAN_ALL OFF')
      } catch {
        /* 连接已经断开时忽略 */
      }
    }
  } catch (err) {
    throw errorFromSqlServer(err)
  } finally {
    await pool.close().catch(() => {})
  }

  if (!rows.length) {
    return { available: false, reason: '没有拿到执行计划（可能是权限不足或语句不是可优化的查询）' }
  }

  const { scan, warnings } = parseShowplanRows(rows)

  return {
    available: true,
    format: 'text',
    text: rows.map((row) => String(row.StmtText || '')).filter(Boolean),
    scan,
    warnings,
  }
}

/** SHOWPLAN_ALL 行 → 页面用的 scan / warnings（纯函数，便于单测） */
export function parseShowplanRows(rows) {
  const scan = []
  const warnings = []
  for (const row of rows) {
    const op = String(row.PhysicalOp || '').trim()
    if (!op) continue
    const argument = String(row.Argument || '')
    // OBJECT:([db].[schema].[table].[index]) —— 取第 3/4 段
    const objectMatch = argument.match(/OBJECT:\(\[[^\]]*\]\.\[[^\]]*\]\.\[([^\]]+)\](?:\.\[([^\]]+)\])?\)/)
    const table = objectMatch ? objectMatch[1] : undefined
    const key = objectMatch && objectMatch[2] ? objectMatch[2] : undefined
    scan.push({
      table,
      accessType: op,
      key,
      rowsExamined: row.EstimateRows == null ? undefined : Number(row.EstimateRows),
      rowsProduced: undefined,
    })
    if (/Table Scan/i.test(op)) warnings.push(`表 ${table || '?'} 走的是全表扫描（Table Scan）`)
    else if (/Clustered Index Scan/i.test(op)) warnings.push(`表 ${table || '?'} 走的是聚集索引扫描（Clustered Index Scan），大表上会慢`)
    else if (/Index Scan/i.test(op)) warnings.push(`索引 ${key || '?'} 走的是索引扫描（不是 seek），确认过滤条件是否用得上索引`)
  }
  return { scan, warnings: [...new Set(warnings)] }
}

/* ---------------- 诊断：慢 SQL / 锁与事务 / 会话 ---------------- */

/** 慢 SQL：从 sys.dm_exec_query_stats 按平均执行时间排 */
export async function slowQueries(conn, database) {
  const pool = await getPool(conn, database)
  const wanted = String(database || '').trim()
  try {
    const request = pool.request()
    request.input('limit', mssql.Int, 200)
    request.input('minMs', mssql.Float, 0)
    request.input('dbName', mssql.NVarChar, wanted)
    const result = await request.query(
      `SELECT TOP (@limit)
              qs.total_elapsed_time / NULLIF(qs.execution_count, 0) / 1000.0 AS avg_ms,
              qs.total_elapsed_time / 1000.0 AS total_ms,
              qs.execution_count, qs.last_execution_time,
              DB_NAME(st.dbid) AS db_name,
              SUBSTRING(st.text, qs.statement_start_offset / 2 + 1,
                        CASE WHEN qs.statement_end_offset = -1 THEN DATALENGTH(st.text)
                             ELSE qs.statement_end_offset END - qs.statement_start_offset / 2) AS sql_text
         FROM sys.dm_exec_query_stats qs
         CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) st
        WHERE qs.total_elapsed_time / NULLIF(qs.execution_count, 0) >= @minMs
          AND (@dbName = '' OR DB_NAME(st.dbid) = @dbName)
        ORDER BY avg_ms DESC`,
    )
    const items = (result.recordset || []).map((row) => ({
      startTime: row.last_execution_time ? new Date(row.last_execution_time).toISOString() : null,
      queryTime: Number(row.avg_ms || 0) / 1000,
      lockTime: 0,
      rowsSent: 0,
      rowsExamined: 0,
      database: row.db_name ? String(row.db_name) : '',
      sql: String(row.sql_text || '').trim(),
      executions: Number(row.execution_count || 0),
      totalTime: Number(row.total_ms || 0) / 1000,
    }))
    return {
      available: true,
      items,
      config: { source: 'sys.dm_exec_query_stats', note: '按平均执行时间排序，来自执行统计缓存' },
    }
  } catch (err) {
    return {
      available: false,
      reason: `读取执行统计失败：${err?.message || err}`,
      hint: '需要 VIEW SERVER STATE 权限（或 sysadmin）',
    }
  }
}

/** 锁与事务：DMV 里的活动事务 / 会话 / 锁等待 */
export async function locks(conn, database) {
  const pool = await getPool(conn, database)
  const notes = []
  let transactions = []
  let sessions = []
  let waits = []
  const wanted = String(database || '').trim()

  try {
    const result = await pool.request().query(
      `SELECT t.transaction_id, t.name AS trx_name, t.transaction_begin_time,
              DATEDIFF(SECOND, t.transaction_begin_time, GETDATE()) AS seconds,
              x.session_id,
              LEFT(REPLACE(REPLACE(CONVERT(nvarchar(max), st.text), CHAR(13), ' '), CHAR(10), ' '), 300) AS sql_text
         FROM sys.dm_tran_active_transactions t
         LEFT JOIN sys.dm_tran_session_transactions x ON x.transaction_id = t.transaction_id
         LEFT JOIN sys.dm_exec_requests r ON r.session_id = x.session_id
         OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) st
        ORDER BY seconds DESC`,
    )
    transactions = (result.recordset || []).map((row) => ({
      trxId: String(row.transaction_id ?? ''),
      state: row.trx_name ? String(row.trx_name) : 'ACTIVE',
      started: row.transaction_begin_time ? new Date(row.transaction_begin_time).toISOString() : null,
      seconds: Number(row.seconds) || 0,
      sessionId: Number(row.session_id) || 0,
      rowsLocked: 0,
      rowsModified: 0,
      sql: String(row.sql_text || '').trim(),
      isolation: '',
    }))
  } catch (err) {
    notes.push(`读不到活动事务（${err.message}），可能需要 VIEW SERVER STATE 权限`)
  }

  try {
    const result = await pool.request().query(
      `SELECT s.session_id, s.login_name, s.host_name, s.status,
              COALESCE(DB_NAME(r.database_id), DB_NAME(s.database_id)) AS database_name,
              COALESCE(r.command, s.status) AS command,
              COALESCE(r.total_elapsed_time, 0) / 1000 AS seconds,
              LEFT(REPLACE(REPLACE(CONVERT(nvarchar(max), st.text), CHAR(13), ' '), CHAR(10), ' '), 300) AS sql_text
         FROM sys.dm_exec_sessions s
         LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
         OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) st
        WHERE s.is_user_process = 1
        ORDER BY seconds DESC`,
    )
    sessions = (result.recordset || []).map((row) => ({
      id: Number(row.session_id) || 0,
      user: String(row.login_name || ''),
      host: String(row.host_name || ''),
      database: row.database_name ? String(row.database_name) : '',
      command: String(row.command || ''),
      seconds: Number(row.seconds) || 0,
      state: String(row.status || ''),
      sql: String(row.sql_text || '').trim(),
    }))
  } catch (err) {
    notes.push(`读不到会话列表（${err.message}）`)
  }

  try {
    const result = await pool.request().query(
      `SELECT l.request_session_id, l.resource_type, l.resource_description, l.request_mode, l.request_status,
              DB_NAME(l.resource_database_id) AS database_name
         FROM sys.dm_tran_locks l
        WHERE l.request_status = 'WAIT'
        ORDER BY l.request_session_id`,
    )
    waits = (result.recordset || []).map((row) => ({
      waitingTrx: String(row.request_session_id ?? ''),
      blockingTrx: '',
      threadId: Number(row.request_session_id) || 0,
      database: row.database_name ? String(row.database_name) : '',
      table: `${row.resource_type || ''} ${row.resource_description || ''}`.trim(),
      index: '',
      lockType: String(row.resource_type || ''),
      lockMode: String(row.request_mode || ''),
    }))
  } catch (err) {
    notes.push(`读不到锁等待（${err.message}）`)
  }

  if (wanted) {
    const sessionDatabase = new Map(sessions.map((session) => [session.id, session.database]))
    transactions = transactions.filter((trx) => (sessionDatabase.get(trx.sessionId) || '') === wanted)
    sessions = sessions.filter((session) => session.database === wanted)
    waits = waits.filter((wait) => wait.database === wanted)
  }

  return {
    available: true,
    notes,
    summary: { transactions: transactions.length, sessions: sessions.length, waits: waits.length },
    toggles: {},
    transactions,
    sessions,
    waits,
  }
}

/** 结束会话（KILL）。只接受数字会话号。 */
export async function killSession(conn, database, sessionId) {
  const id = Number(sessionId)
  if (!Number.isInteger(id) || id <= 0) throw badRequest('会话号不合法')
  const pool = await getPool(conn, database)
  try {
    await pool.request().query(`KILL ${id}`)
    return { ok: true, sessionId: id }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/* ---------------- 用户与权限 ---------------- */

const USER_NAME = /^[A-Za-z0-9_$#\u4e00-\u9fa5]{1,128}$/

/** 列出登录（SQL Server 的「用户」在这里指服务器级登录） */
export async function listUsers(conn) {
  const pool = await getPool(conn, conn.database || 'master')
  let rows = []
  let limited = false
  try {
    const result = await pool.request().query(
      `SELECT sp.name, sp.type_desc, sp.is_disabled,
              CAST(sl.password_hash AS varchar(1)) AS has_password,
              sl.is_policy_checked, sl.is_expiration_checked,
              CAST(IS_SRVROLEMEMBER('sysadmin', sp.name) AS int) AS is_sysadmin
         FROM sys.server_principals sp
         LEFT JOIN sys.sql_logins sl ON sl.principal_id = sp.principal_id
        WHERE sp.type IN ('S', 'U', 'G') AND sp.name NOT LIKE '##%'
          AND sp.principal_id > 4
        ORDER BY sp.name`,
    )
    rows = result.recordset || []
  } catch {
    // sys.sql_logins 需要 VIEW ANY DEFINITION；读不到就退回只列登录名
    limited = true
    const result = await pool.request().query(
      `SELECT sp.name, sp.type_desc, sp.is_disabled,
              CAST(NULL AS varchar(1)) AS has_password,
              NULL AS is_policy_checked, NULL AS is_expiration_checked,
              CAST(IS_SRVROLEMEMBER('sysadmin', sp.name) AS int) AS is_sysadmin
         FROM sys.server_principals sp
        WHERE sp.type IN ('S', 'U', 'G') AND sp.name NOT LIKE '##%'
          AND sp.principal_id > 4
        ORDER BY sp.name`,
    )
    rows = result.recordset || []
  }
  return {
    users: rows.map((row) => ({
      name: String(row.name),
      host: '',
      plugin: row.type_desc ? String(row.type_desc) : '',
      locked: Boolean(row.is_disabled),
      expired: Boolean(row.is_expiration_checked),
      hasPassword: row.has_password != null,
      superUser: Number(row.is_sysadmin) === 1,
      sslType: '',
      limits: {},
      globalPrivs: {},
    })),
    permissionLimited: limited,
    limitedReason: limited
      ? '当前账号没有查看登录名的完整权限（需要 VIEW ANY DEFINITION），已退回只读列表；账号状态与权限编辑不可用。'
      : '',
  }
}

/** 读取登录的服务器角色与权限摘要 */
export async function getUserGrants(conn, { name }) {
  const pool = await getPool(conn, conn.database || 'master')
  const request = pool.request()
  request.input('name', mssql.NVarChar, String(name))

  let roles = []
  let limited = false
  try {
    const result = await request.query(
      `SELECT r.name AS role_name
         FROM sys.server_role_members m
         JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
         JOIN sys.server_principals p ON p.principal_id = m.member_principal_id
        WHERE p.name = @name
        ORDER BY r.name`,
    )
    roles = (result.recordset || []).map((row) => String(row.role_name))
  } catch {
    roles = []
    limited = true
  }

  let serverPrivileges = []
  try {
    const privRequest = pool.request()
    privRequest.input('name', mssql.NVarChar, String(name))
    const result = await privRequest.query(
      `SELECT pr.permission_name, pr.state_desc
         FROM sys.server_permissions pr
         JOIN sys.server_principals p ON p.principal_id = pr.grantee_principal_id
        WHERE p.name = @name`,
    )
    serverPrivileges = (result.recordset || []).map((row) => `${row.permission_name} (${row.state_desc})`)
  } catch {
    serverPrivileges = []
    limited = true
  }

  const AVAILABLE = [
    'sysadmin', 'serveradmin', 'securityadmin', 'processadmin', 'setupadmin',
    'bulkadmin', 'diskadmin', 'dbcreator', 'public',
  ]
  return {
    name: String(name),
    host: '',
    serverPrivileges: [...roles, ...serverPrivileges],
    schemaPrivileges: [],
    available: { server: limited ? [] : AVAILABLE, schema: [] },
    permissionLimited: limited,
    limitedReason: limited
      ? '当前账号没有读取服务器角色 / 权限的完整权限，无法查看或修改该登录的权限。'
      : '',
    grants: roles.map((role) => `-- 服务器角色：${role}`),
  }
}

/** 生成用户 SQL（预览与执行共用） */
export function buildUserSql(payload) {
  const { mode = 'update', name, originalName, password, locked = false, serverPrivileges = [] } = payload
  const target = String(name || '').trim()
  if (!USER_NAME.test(target)) {
    throw Object.assign(new Error('用户名只能包含字母、数字、下划线、美元符号、井号、中文，且不超过 128 个字符'), {
      status: 400,
    })
  }
  const statements = []

  if (mode === 'create') {
    statements.push(
      `CREATE LOGIN ${quoteId(target)} WITH PASSWORD = ${quoteString(password || '')}, CHECK_POLICY = OFF`,
    )
  } else {
    const source = String(originalName || target).trim()
    if (source && source !== target) {
      throw Object.assign(new Error('SQL Server 不支持重命名登录，请删除后重建'), { status: 400 })
    }
    if (password) {
      statements.push(`ALTER LOGIN ${quoteId(target)} WITH PASSWORD = ${quoteString(password)}`)
    }
    statements.push(`ALTER LOGIN ${quoteId(target)} ${locked ? 'DISABLE' : 'ENABLE'}`)
  }

  const roles = (serverPrivileges || [])
    .map((item) => String(item || '').trim())
    .filter((item) => USER_NAME.test(item))
  for (const role of roles) {
    statements.push(`ALTER SERVER ROLE ${quoteId(role)} ADD MEMBER ${quoteId(target)}`)
  }
  return statements
}

/** 执行用户 SQL 语句（逐条，DDL 自动提交） */
async function executeUserSql(conn, statements) {
  const pool = await getPool(conn, conn.database || 'master')
  try {
    for (const sql of statements) await pool.request().query(sql)
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

export async function createUser(conn, payload) {
  const statements = buildUserSql({ ...payload, mode: 'create' })
  await executeUserSql(conn, statements)
  return { statements }
}

export async function updateUser(conn, payload) {
  const statements = buildUserSql({ ...payload, mode: 'update' })
  await executeUserSql(conn, statements)
  return { statements }
}

export async function dropUser(conn, { name, confirmName }) {
  const target = String(name || '').trim()
  if (!USER_NAME.test(target)) throw badRequest('用户名不合法')
  if (confirmName != null && String(confirmName) !== target) {
    throw badRequest(`确认名不一致：请输入 ${target}`)
  }
  const pool = await getPool(conn, conn.database || 'master')
  try {
    await pool.request().query(`DROP LOGIN ${quoteId(target)}`)
    return { ok: true, name: target }
  } catch (err) {
    throw errorFromSqlServer(err)
  }
}

/* ---------------- 自动回滚：CDC ---------------- */

/** 把 JS 值转成 SQL Server 字面量（只用于生成回滚脚本，不接用户输入） */
function cdcLiteral(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (value instanceof Date) {
    const iso = value.toISOString().replace('T', ' ').replace('Z', '')
    return `CONVERT(datetime2, '${iso}')`
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`
  }
  if (typeof value === 'object') {
    return `N'${JSON.stringify(value).replace(/'/g, "''")}'`
  }
  return `N'${String(value).replace(/'/g, "''")}'`
}

/** 统一的 CDC 行取值（列名可能有大写差异） */
function cdcValue(row, name) {
  if (!row) return undefined
  if (row[name] !== undefined) return row[name]
  const key = Object.keys(row).find((item) => item.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : row[key]
}

/** 主键条件；没有主键时退化成「所有业务列都相等」 */
function cdcWhere(columns, primaryKeys, row) {
  const keys = primaryKeys.length ? primaryKeys : columns
  const parts = []
  for (const column of keys) {
    const value = cdcValue(row, column)
    if (value === null || value === undefined) {
      parts.push(`${quoteId(column)} IS NULL`)
    } else {
      parts.push(`${quoteId(column)} = ${cdcLiteral(value)}`)
    }
  }
  return parts.join(' AND ')
}

/**
 * 把 CDC 变更表行整理成逆向语句。
 *
 * CDC 的 __$operation：1=删除、2=插入、3=更新前像、4=更新后像。
 * 逆向：
 *   插入 → DELETE（用插入后的主键定位）
 *   删除 → INSERT（把删除前的整行插回）
 *   更新 → UPDATE（用更新后的行定位，写回更新前的值）
 *
 * 行按 LSN/seqval 升序传入，输出按时间倒序（后发生的先撤销）。
 */
export function planCdcStatements(rows, {
  schema,
  table,
  columns,
  primaryKeys = [],
  identityColumns = [],
  computedColumns = [],
} = {}) {
  const warnings = []
  const captured = (columns || []).filter(Boolean)
  const identity = new Set(identityColumns.map(String))
  const computed = new Set(computedColumns.map(String))
  const insertable = captured.filter((column) => !computed.has(column) && !identity.has(column))
  const settable = captured.filter((column) => !computed.has(column) && !identity.has(column))
  const target = `${quoteId(schema || 'dbo')}.${quoteId(table)}`
  for (const column of identity) {
    if (!captured.includes(column)) continue
    warnings.push(`表 ${table} 的自增列 ${column} 在「找回删除」时会由 SQL Server 重新生成，不恢复原值。`)
  }

  const events = []
  const updateBefore = new Map()
  const pendingBefore = []
  let skippedUpdates = 0

  for (const row of rows || []) {
    const operation = Number(cdcValue(row, '__$operation'))
    if (operation === 1) {
      const cols = insertable.filter((column) => cdcValue(row, column) !== undefined)
      if (!cols.length) continue
      events.push({
        op: 'insert',
        sql:
          `INSERT INTO ${target} (${cols.map(quoteId).join(', ')}) VALUES ` +
          `(${cols.map((column) => cdcLiteral(cdcValue(row, column))).join(', ')})`,
        table,
        database: schema,
      })
    } else if (operation === 2) {
      const where = cdcWhere(captured, primaryKeys, row)
      if (!where) continue
      events.push({
        op: 'delete',
        sql: `DELETE FROM ${target} WHERE ${where}`,
        table,
        database: schema,
      })
    } else if (operation === 3) {
      const seqval = cdcValue(row, '__$seqval')
      const key = Buffer.isBuffer(seqval) ? seqval.toString('hex') : String(seqval ?? '')
      if (key) updateBefore.set(key, row)
      pendingBefore.push({ key, row })
    } else if (operation === 4) {
      const seqval = cdcValue(row, '__$seqval')
      const key = Buffer.isBuffer(seqval) ? seqval.toString('hex') : String(seqval ?? '')
      let before = key ? updateBefore.get(key) : null
      if (!before && pendingBefore.length) {
        // 没有 seqval（或版本差异）时按相邻的 3/4 配对
        before = pendingBefore.shift()?.row || null
      } else if (before) {
        const index = pendingBefore.findIndex((item) => item.row === before)
        if (index >= 0) pendingBefore.splice(index, 1)
        updateBefore.delete(key)
      }
      if (!before) {
        skippedUpdates += 1
        continue
      }
      const sets = settable
        .filter((column) => cdcValue(before, column) !== undefined)
        .map((column) => `${quoteId(column)} = ${cdcLiteral(cdcValue(before, column))}`)
      const where = cdcWhere(captured, primaryKeys, row)
      if (!sets.length || !where) {
        skippedUpdates += 1
        continue
      }
      events.push({
        op: 'update',
        sql: `UPDATE ${target} SET ${sets.join(', ')} WHERE ${where}`,
        table,
        database: schema,
      })
    }
  }

  if (skippedUpdates) warnings.push(`${skippedUpdates} 条更新缺少前像/主键，未能生成回滚语句。`)
  if (!primaryKeys.length) warnings.push(`表 ${table} 没有主键，回滚语句用「所有列都相等」定位，可能匹配多行。`)
  return { statements: events.reverse(), warnings: [...new Set(warnings)] }
}

/** CDC 是否可用于当前库 */
export async function collectCdcInfo(client, database) {
  {
    const request = client.request()
    let server = {}
    try {
      const result = await request.query(
        `SELECT CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
                CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version,
                IS_SRVROLEMEMBER('sysadmin') AS is_sa,
                IS_ROLEMEMBER('db_owner') AS is_dbo`,
      )
      server = result.recordset?.[0] || result.recordsets?.[0]?.[0] || {}
    } catch (err) {
      return {
        available: false,
        source: 'cdc',
        label: 'SQL Server CDC',
        reason: `读取服务器信息失败：${err?.message || err}`,
      }
    }

    const edition = String(server.edition || '')
    const isExpress = /express/i.test(edition)
    let cdcEnabled = false
    try {
      const result = await client
        .request()
        .query('SELECT is_cdc_enabled FROM sys.databases WHERE database_id = DB_ID()')
      const row = result.recordset?.[0] || result.recordsets?.[0]?.[0] || {}
      cdcEnabled = Boolean(row.is_cdc_enabled)
    } catch {
      cdcEnabled = false
    }

    if (!cdcEnabled) {
      return {
        available: false,
        source: 'cdc',
        label: 'SQL Server CDC',
        reason: isExpress
          ? 'SQL Server Express 不支持 CDC（变更数据捕获）'
          : `当前数据库 ${database || ''} 没有开启 CDC`,
        hint: isExpress
          ? 'Express 版没有内置的行级回滚来源；可改用 Standard / Enterprise 的 CDC，或使用数据库快照 / 备份恢复。'
          : '先用 sysadmin 执行 EXEC sys.sp_cdc_enable_db，再对要回滚的表执行 sp_cdc_enable_table。',
        setupSql: isExpress
          ? '-- SQL Server Express 不支持 CDC\n-- 可选方案：数据库快照（只读、整库）或还原备份'
          : [
              '-- 需要 sysadmin / db_owner',
              'EXEC sys.sp_cdc_enable_db;',
              "EXEC sys.sp_cdc_enable_table @source_schema = N'dbo', @source_name = N'表名', @role_name = NULL;",
            ].join('\n'),
        config: { edition, version: String(server.version || ''), cdcEnabled: '0' },
      }
    }

    let tables = []
    try {
      const result = await client.request().query(
        `SELECT s.name AS schema_name, t.name AS table_name, ct.capture_instance
           FROM cdc.change_tables ct
           JOIN sys.tables t ON t.object_id = ct.source_object_id
           JOIN sys.schemas s ON s.schema_id = t.schema_id
          ORDER BY s.name, t.name`,
      )
      tables = (result.recordset || result.recordsets?.[0] || []).map((row) => ({
        schema: String(row.schema_name || ''),
        table: String(row.table_name || ''),
        captureInstance: String(row.capture_instance || ''),
      }))
    } catch (err) {
      return {
        available: false,
        source: 'cdc',
        label: 'SQL Server CDC',
        reason: `读取 CDC 捕获实例失败：${err?.message || err}`,
        hint: '确认当前账号有 db_owner 或 CDC 访问角色。',
      }
    }

    if (!tables.length) {
      return {
        available: false,
        source: 'cdc',
        label: 'SQL Server CDC',
        reason: 'CDC 已开启，但还没有为任何表启用捕获',
        hint: '对需要回滚的表执行 sp_cdc_enable_table；CDC 默认保留 3 天变更。',
        setupSql: "EXEC sys.sp_cdc_enable_table @source_schema = N'dbo', @source_name = N'表名', @role_name = NULL;",
        config: { edition, version: String(server.version || ''), cdcEnabled: '1' },
      }
    }

    return {
      available: true,
      source: 'cdc',
      label: 'SQL Server CDC',
      tables,
      config: {
        edition,
        version: String(server.version || ''),
        cdcEnabled: '1',
        isSysadmin: server.is_sa ? '1' : '0',
        isDbOwner: server.is_dbo ? '1' : '0',
      },
      warnings: server.is_dbo || server.is_sa ? [] : ['当前账号不是 db_owner/sysadmin，可能读不到 CDC 变更表。'],
      defaults: { minutes: 10 },
      notes: [
        'CDC 变更表保留的是变更前后的整行镜像（更新会存前像 + 后像两行）。',
        '回滚按 CDC 保留期限制（默认 3 天）；超出保留期的时间窗会查不到。',
        '自增列在「找回删除」时由 SQL Server 重新生成，不恢复原值。',
      ],
    }
  }
}

export async function rollbackInfo(conn, database) {
  return withClient(conn, database, (client) => collectCdcInfo(client, database))
}

/** 读取一张表的 CDC 元数据：捕获列、主键、自增/计算列 */
async function readCdcTableMeta(client, schema, table) {
  const objectName = `${quoteId(schema || 'dbo')}.${quoteId(table)}`
  const columnsResult = await client.request().query(
    `SELECT cc.column_ordinal, c.name AS column_name, c.is_identity, c.is_computed
       FROM cdc.captured_columns cc
       JOIN sys.columns c ON c.object_id = cc.object_id AND c.column_id = cc.column_id
      WHERE cc.object_id = OBJECT_ID(N'${objectName.replace(/'/g, "''")}')
      ORDER BY cc.column_ordinal`,
  )
  const columns = columnsResult.recordset || columnsResult.recordsets?.[0] || []
  const pkResult = await client.request().query(
    `SELECT c.name AS column_name
       FROM sys.indexes i
       JOIN sys.index_columns ic
         ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN sys.columns c
         ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(N'${objectName.replace(/'/g, "''")}')
        AND i.is_primary_key = 1 AND ic.is_included_column = 0
      ORDER BY ic.key_ordinal`,
  )
  const pkRows = pkResult.recordset || pkResult.recordsets?.[0] || []
  return {
    columns: columns.map((row) => String(row.column_name)),
    identityColumns: columns.filter((row) => row.is_identity).map((row) => String(row.column_name)),
    computedColumns: columns.filter((row) => row.is_computed).map((row) => String(row.column_name)),
    primaryKeys: pkRows.map((row) => String(row.column_name)),
  }
}

/** 自动回滚预览（CDC） */
export async function rollbackPreview(conn, database, { startTime, stopTime, tables = [] } = {}) {
  const start = startTime ? new Date(startTime) : new Date(Date.now() - 10 * 60 * 1000)
  const stop = stopTime ? new Date(stopTime) : new Date()
  if (Number.isNaN(start.getTime()) || Number.isNaN(stop.getTime())) {
    throw badRequest('回滚时间窗不合法')
  }
  if (start >= stop) throw badRequest('开始时间必须早于结束时间')

  return withClient(conn, database, async (client) => {
    const info = await rollbackInfo(conn, database)
    if (!info.available) return info

    const wanted = new Set(
      (tables || [])
        .map((item) => String(item).trim().toLowerCase())
        .filter(Boolean),
    )
    let instances = info.tables || []
    if (wanted.size) {
      instances = instances.filter((item) => {
        const full = `${item.schema}.${item.table}`.toLowerCase()
        return wanted.has(item.table.toLowerCase()) || wanted.has(full)
      })
    }
    if (!instances.length) {
      return {
        ...info,
        available: true,
        statements: [],
        summary: { events: 0, statements: 0 },
        message: '没有匹配的 CDC 捕获实例；请先用 sp_cdc_enable_table 开启表的捕获。',
      }
    }

    let lsn
    try {
      const result = await client
        .request()
        .input('from_time', mssql.DateTime2, start)
        .input('to_time', mssql.DateTime2, stop)
        .query(
          `SELECT sys.fn_cdc_map_time_to_lsn('smallest greater than or equal', @from_time) AS from_lsn,
                  sys.fn_cdc_map_time_to_lsn('largest less than or equal', @to_time) AS to_lsn`,
        )
      lsn = result.recordset?.[0] || result.recordsets?.[0]?.[0] || {}
    } catch (err) {
      return {
        ...info,
        available: false,
        reason: `映射 CDC 时间窗失败：${err?.message || err}`,
        hint: '确认 CDC 已开启，并且当前账号有 db_owner 或 sysadmin 权限。',
      }
    }
    if (!lsn.from_lsn || !lsn.to_lsn) {
      return {
        ...info,
        available: false,
        reason: '时间窗超出 CDC 保留期，或 CDC 捕获尚未开始',
        hint: '缩小时间窗；CDC 默认只保留 3 天，可在 cdc.change_tables 里查看 retention。',
      }
    }

    const warnings = [...(info.warnings || [])]
    const statements = []
    let totalEvents = 0
    for (const instance of instances) {
      if (!/^[A-Za-z0-9_]+$/.test(instance.captureInstance)) {
        warnings.push(`捕获实例名 ${instance.captureInstance} 不合法，已跳过。`)
        continue
      }
      const meta = await readCdcTableMeta(client, instance.schema, instance.table)
      let rows = []
      try {
        const request = client.request()
        request.input('from_lsn', mssql.VarBinary(10), lsn.from_lsn)
        request.input('to_lsn', mssql.VarBinary(10), lsn.to_lsn)
        const result = await request.query(
          `SELECT * FROM [cdc].${quoteId(`${instance.captureInstance}_CT`)}
            WHERE [__$start_lsn] >= @from_lsn AND [__$start_lsn] <= @to_lsn
            ORDER BY [__$start_lsn], [__$seqval], [__$operation]`,
        )
        rows = result.recordset || result.recordsets?.[0] || []
      } catch (err) {
        warnings.push(`读取 ${instance.schema}.${instance.table} 的 CDC 变更失败：${err?.message || err}`)
        continue
      }
      if (rows.length > 5000) {
        warnings.push(`${instance.schema}.${instance.table} 的变更超过 5000 条，只生成前 5000 条。`)
        rows = rows.slice(0, 5000)
      }
      totalEvents += rows.length
      const planned = planCdcStatements(rows, {
        schema: instance.schema,
        table: instance.table,
        columns: meta.columns,
        primaryKeys: meta.primaryKeys,
        identityColumns: meta.identityColumns,
        computedColumns: meta.computedColumns,
      })
      statements.push(...planned.statements)
      warnings.push(...planned.warnings)
    }

    return {
      ...info,
      available: true,
      statements,
      summary: { events: totalEvents, statements: statements.length },
      range: { start: start.toISOString(), stop: stop.toISOString() },
      warnings: [...new Set(warnings)],
      message: statements.length ? undefined : '该时间范围内没有可回滚的行变更',
    }
  })
}
