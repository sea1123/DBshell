import pg from 'pg'
import { getPool } from '../pools.js'
import { resolveTarget } from '../tunnel.js'
import { toJsonValue } from '../sql/value.js'
import { runStatementsInTransaction } from '../sql/transaction.js'
import { alterTableSql, copyTableSql, createTableSql, quoteString } from '../ddl.js'
import { BUILTIN_INSTALL, CAPABILITY, NETWORK_CAPABILITIES, networkForm } from './meta.js'

export const meta = {
  id: 'postgres',
  label: 'PostgreSQL',
  defaultPort: 5432,
  defaultUser: 'postgres',
  quote: '"',
  form: networkForm({ databasePlaceholder: '例如 postgres，可留空' }),
  capabilities: [...NETWORK_CAPABILITIES, CAPABILITY.CREATE_DATABASE, CAPABILITY.DROP_DATABASE],
  install: BUILTIN_INSTALL,
}

const SYSTEM_SCHEMAS = new Set(['pg_catalog', 'information_schema'])

/** 常见 OID → 类型名 */
const OID_NAMES = {
  16: 'bool', 17: 'bytea', 18: 'char', 19: 'name', 20: 'int8', 21: 'int2', 23: 'int4',
  25: 'text', 26: 'oid', 114: 'json', 142: 'xml', 700: 'float4', 701: 'float8',
  790: 'money', 869: 'inet', 1042: 'char', 1043: 'varchar', 1082: 'date', 1083: 'time',
  1114: 'timestamp', 1184: 'timestamptz', 1186: 'interval', 1266: 'timetz', 1700: 'numeric',
  2950: 'uuid', 3802: 'jsonb', 1000: 'bool[]', 1007: 'int4[]', 1009: 'text[]', 1015: 'varchar[]',
}

// 时间类型保留服务器原始文本，避免时区/毫秒信息在驱动层被改写
for (const oid of [1082, 1083, 1114, 1184, 1266, 1186]) {
  pg.types.setTypeParser(oid, (v) => v)
}

function baseOptions(conn, database, target) {
  const t = target || { host: conn.host, port: conn.port }
  return {
    host: t.host,
    port: t.port,
    user: conn.user,
    password: conn.password || undefined,
    database: database || 'postgres',
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    application_name: 'dbshell',
    connectionTimeoutMillis: 10000,
  }
}

export async function test(conn) {
  const started = performance.now()
  const target = await resolveTarget(conn)
  const client = new pg.Client(baseOptions(conn, conn.database, target))
  client.on('error', () => {})
  await client.connect()
  try {
    const { rows } = await client.query(
      'SELECT version() AS version, current_user AS "currentUser", current_database() AS database, current_schema() AS schema'
    )
    const row = rows[0] || {}
    return {
      ok: true,
      elapsedMs: Math.round(performance.now() - started),
      serverVersion: row.version,
      currentUser: row.currentUser,
      viaSsh: target.viaSsh || undefined,
      extra: { database: row.database, schema: row.schema },
    }
  } finally {
    try { await client.end() } catch {}
  }
}

export async function listDatabases(conn) {
  const pool = await getPool(conn, '')
  const { rows } = await pool.query(
    `SELECT d.datname AS name,
            CASE WHEN has_database_privilege(d.datname, 'CONNECT')
                 THEN pg_database_size(d.datname) END AS bytes,
            pg_encoding_to_char(d.encoding) AS encoding
       FROM pg_database d
      WHERE d.datallowconn AND NOT d.datistemplate
      ORDER BY d.datname`
  )
  return rows.map((r) => ({
    name: r.name,
    bytes: r.bytes == null ? undefined : Number(r.bytes),
    charset: r.encoding || undefined,
    system: false,
  }))
}

/** 服务端版本，用于在侧栏展示 */
export async function serverVersion(conn) {
  const pool = await getPool(conn, '')
  const { rows } = await pool.query("SELECT current_setting('server_version') AS version")
  return rows?.[0]?.version ? String(rows[0].version) : null
}

export async function listTables(conn, database) {
  const pool = await getPool(conn, database)
  const { rows } = await pool.query(
    `SELECT n.nspname AS schema, c.relname AS name,
            CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view' ELSE 'table' END AS type,
            c.reltuples::bigint AS rows_estimate,
            obj_description(c.oid, 'pg_class') AS comment,
            COUNT(a.attnum) AS column_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp%'
      GROUP BY n.nspname, c.relname, c.relkind, c.reltuples, c.oid
      ORDER BY n.nspname, c.relname`
  )
  return rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    type: r.type,
    rows: r.rows_estimate == null || Number(r.rows_estimate) < 0 ? undefined : Number(r.rows_estimate),
    comment: r.comment || undefined,
    columns: r.column_count == null ? undefined : Number(r.column_count),
  }))
}

/** 函数 / 存储过程（排除 pg_catalog 里的上千个内置函数） */
export async function listRoutines(conn, database) {
  const pool = await getPool(conn, database)
  const { rows } = await pool.query(
    `SELECT n.nspname AS schema, p.proname AS name,
            CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS type,
            obj_description(p.oid, 'pg_proc') AS comment
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prokind IN ('f', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY n.nspname, p.proname`
  )
  return rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    type: r.type,
    comment: r.comment || undefined,
  }))
}

/** 表属性 + 列 + 索引（PG 没有 SHOW CREATE TABLE，DDL 留空） */
export async function describeTable(conn, database, schema, table) {
  const targetSchema = schema || 'public'
  const pool = await getPool(conn, database)

  const [infoResult, columns, indexResult] = await Promise.all([
    pool.query(
      `SELECT c.relname AS table_name,
              CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view' ELSE 'table' END AS type,
              c.reltuples::bigint AS rows_estimate,
              pg_total_relation_size(c.oid) AS total_bytes,
              pg_relation_size(c.oid) AS data_bytes,
              pg_indexes_size(c.oid) AS index_bytes,
              obj_description(c.oid, 'pg_class') AS comment,
              pg_size_pretty(pg_total_relation_size(c.oid)) AS size_pretty
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [targetSchema, table],
    ),
    listColumns(conn, database, targetSchema, table),
    pool.query(
      `SELECT i.relname AS index_name, ix.indisunique AS is_unique,
              ix.indisprimary AS is_primary, am.amname AS index_type,
              pg_get_indexdef(ix.indexrelid) AS definition
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_am am ON am.oid = i.relam
        WHERE n.nspname = $1 AND t.relname = $2
        ORDER BY ix.indisprimary DESC, i.relname`,
      [targetSchema, table],
    ),
  ])

  if (!infoResult.rowCount) {
    const err = new Error(`表 ${targetSchema}.${table} 不存在`)
    err.status = 404
    throw err
  }

  const info = infoResult.rows[0]
  const indexes = indexResult.rows.map((row) => ({
    name: row.index_name,
    unique: Boolean(row.is_unique),
    primary: Boolean(row.is_primary),
    type: row.index_type || undefined,
    // 从 pg_get_indexdef 里抠出列名列表，够展示用
    columns: (row.definition || '').match(/\(([^)]+)\)/)?.[1]?.split(',').map((s) => s.trim().replace(/"/g, '')) ?? [],
  }))

  return {
    schema: targetSchema,
    name: table,
    type: info.type,
    info: {
      rows: info.rows_estimate == null || Number(info.rows_estimate) < 0 ? undefined : Number(info.rows_estimate),
      dataLength: info.data_bytes == null ? undefined : Number(info.data_bytes),
      indexLength: info.index_bytes == null ? undefined : Number(info.index_bytes),
      totalLength: info.total_bytes == null ? undefined : Number(info.total_bytes),
      comment: info.comment || undefined,
      sizePretty: info.size_pretty || undefined,
      charset: undefined,
      engine: undefined,
    },
    columns,
    indexes,
    ddl: null,
  }
}

/** 在当前库里搜表名 / 列名 / 注释（跨 schema，排除系统 schema） */
export async function searchObjects(conn, database, keyword, limit = 200) {
  const pool = await getPool(conn, database)
  const like = `%${keyword}%`
  const { rows } = await pool.query(
    `SELECT 'table' AS kind, n.nspname AS schema, c.relname AS object_name, NULL AS column_name,
            obj_description(c.oid, 'pg_class') AS comment,
            CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view' ELSE 'table' END AS sub
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND (c.relname ILIKE $1 OR COALESCE(obj_description(c.oid, 'pg_class'), '') ILIKE $1)
      UNION ALL
     SELECT 'column' AS kind, n.nspname AS schema, c.relname AS object_name, a.attname AS column_name,
            col_description(a.attrelid, a.attnum) AS comment,
            format_type(a.atttypid, a.atttypmod) AS sub
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE a.attnum > 0 AND NOT a.attisdropped
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND (a.attname ILIKE $1 OR COALESCE(col_description(a.attrelid, a.attnum), '') ILIKE $1)
      LIMIT ${Number(limit)}`,
    [like],
  )

  return rows.map((row) => ({
    kind: row.kind,
    schema: row.schema,
    table: row.object_name,
    column: row.column_name || undefined,
    comment: row.comment || undefined,
    sub: row.sub || undefined,
  }))
}

/* ---------------- 导出 / 导入 / 建表 ---------------- */

/** 游标流式读取：只 FETCH 一批批，内存占用固定 */
export async function streamRows(conn, database, sql, { onFields, onBatch, batchSize = 1000, limit = 0 } = {}) {
  const pool = await getPool(conn, database)
  const client = await pool.connect()
  const name = `dbshell_export_${++cursorSeq}`

  try {
    await client.query('BEGIN')
    await client.query(`DECLARE ${name} NO SCROLL CURSOR FOR ${sql}`)

    let total = 0
    let fieldsSent = false
    for (;;) {
      const take = limit ? Math.min(batchSize, limit - total) : batchSize
      if (take <= 0) break
      const result = await client.query({ text: `FETCH FORWARD ${take} FROM ${name}`, rowMode: 'array' })
      if (!fieldsSent && result.fields?.length) {
        fieldsSent = true
        if (onFields) onFields(result.fields)
      }
      if (!result.rows.length) break
      total += result.rows.length
      if (onBatch) await onBatch(result.rows.map((row) => row.map((cell) => cell)))
      if (limit && total >= limit) break
    }

    if (!fieldsSent && onFields) onFields([])
    await client.query(`CLOSE ${name}`)
  } finally {
    try { await client.query('ROLLBACK') } catch {}
    client.release()
  }
}

/** 批量插入：一个事务，多行 VALUES + $n 占位符 */
export async function bulkInsert(conn, database, { schema, table, columns, rows, batchSize = 500, onProgress }) {
  const pool = await getPool(conn, database)
  const client = await pool.connect()
  const target = `${quoteId(schema || 'public')}.${quoteId(table)}`
  const columnSql = columns.map((name) => quoteId(name)).join(', ')
  let inserted = 0

  try {
    await client.query('BEGIN')
    for (let i = 0; i < rows.length; i += batchSize) {
      const chunk = rows.slice(i, i + batchSize)
      const params = []
      const groups = chunk.map((row) => {
        const placeholders = columns.map((_, index) => {
          params.push(row[index] ?? null)
          return `$${params.length}`
        })
        return `(${placeholders.join(', ')})`
      })
      const result = await client.query(
        `INSERT INTO ${target} (${columnSql}) VALUES ${groups.join(', ')}`,
        params,
      )
      inserted += result.rowCount ?? chunk.length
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
  return `"${String(name).replace(/"/g, '""')}"`
}

export async function buildDdl(conn, database, spec) {
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema: spec.schema || 'public' }, 'postgres')
  }
  const pool = await getPool(conn, database)
  const current = await listColumns(conn, database, spec.schema || 'public', spec.table)
  const { rows } = await pool.query(
    `SELECT obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2`,
    [spec.schema || 'public', spec.table],
  )
  const currentComment = rows?.[0]?.comment ?? ''
  return alterTableSql({ ...spec, schema: spec.schema || 'public', currentComment }, current, 'postgres')
}

export async function executeDdl(conn, database, statements) {
  const pool = await getPool(conn, database)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (const sql of statements) await client.query(sql)
    await client.query('COMMIT')
  } catch (err) {
    try { await client.query('ROLLBACK') } catch {}
    throw err
  } finally {
    client.release()
  }
}

export async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: spec.schema || 'public' }, 'postgres')
  await executeDdl(conn, database, statements)
  return { statements }
}

/** PG 侧没有元数据缓存，占位保持接口一致 */
export function clearCaches() {}

/**
 * 清空表。PostgreSQL 的 TRUNCATE 有两个常见附加需求：
 *  - RESTART IDENTITY：把自增序列也归位
 *  - CASCADE：连带清空引用它的表（否则有外键时直接报错）
 */
export async function truncateTable(conn, database, { schema, table, restartIdentity = false, cascade = false }) {
  const pool = await getPool(conn, database)
  const ref = `${quoteId(schema || 'public')}.${quoteId(table)}`
  const tail = [restartIdentity ? 'RESTART IDENTITY' : null, cascade ? 'CASCADE' : null].filter(Boolean).join(' ')
  const sql = `TRUNCATE TABLE ${ref}${tail ? ` ${tail}` : ''}`
  await pool.query(sql)
  // reltuples 是统计估算值，清空后不刷新会继续显示旧行数
  try {
    await pool.query(`ANALYZE ${ref}`)
  } catch {
    /* 没权限就算了，只是显示上的估算值 */
  }
  return { sql }
}

/** 视图 / 函数 / 触发器的定义语句 */
export async function describeObject(conn, database, { type, schema, name, table }) {
  const pool = await getPool(conn, database)
  const targetSchema = schema || 'public'

  if (type === 'view') {
    const { rows } = await pool.query(
      `SELECT 'CREATE OR REPLACE VIEW ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname)
              || ' AS ' || pg_get_viewdef(c.oid, true) AS ddl
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [targetSchema, name],
    )
    return { sql: rows?.[0]?.ddl ? String(rows[0].ddl) : null }
  }

  if (type === 'routine') {
    const { rows } = await pool.query(
      `SELECT pg_get_functiondef(p.oid) AS ddl,
              CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS kind
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = $2
        ORDER BY p.oid
        LIMIT 1`,
      [targetSchema, name],
    )
    return { sql: rows?.[0]?.ddl ? String(rows[0].ddl) : null, routineType: rows?.[0]?.kind }
  }

  if (type === 'trigger') {
    const { rows } = await pool.query(
      `SELECT pg_get_triggerdef(t.oid) AS ddl
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND t.tgname = $2 AND NOT t.tgisinternal
        LIMIT 1`,
      [targetSchema, name],
    )
    return { sql: rows?.[0]?.ddl ? String(rows[0].ddl) : null, table }
  }

  const err = new Error(`不支持查看该类型对象的定义：${type}`)
  err.status = 400
  throw err
}

export async function dropObject(conn, database, { type, schema, name, routineType }) {
  const pool = await getPool(conn, database)
  const targetSchema = schema || 'public'
  const ref = `${quoteId(targetSchema)}.${quoteId(name)}`
  let sql
  if (type === 'table') sql = `DROP TABLE ${ref}`
  else if (type === 'view') sql = `DROP VIEW ${ref}`
  else if (type === 'routine') sql = `DROP ${String(routineType || 'function').toUpperCase() === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'} ${ref}`
  else if (type === 'trigger') {
    const err = new Error('PostgreSQL 的触发器绑定在表上，请用 DROP TRIGGER ... ON 表名 删除')
    err.status = 400
    throw err
  } else {
    const err = new Error(`不支持删除该类型对象：${type}`)
    err.status = 400
    throw err
  }
  await pool.query(sql)
  return { sql }
}

/* ---------------- 诊断：执行计划 / 慢 SQL / 锁 ---------------- */

/** 执行计划：EXPLAIN (FORMAT JSON) */
export async function explain(conn, database, sql) {
  const pool = await getPool(conn, database)
  const text = String(sql).trim().replace(/;\s*$/, '')

  let plan = null
  try {
    const { rows } = await pool.query(`EXPLAIN (FORMAT JSON) ${text}`)
    plan = rows?.[0]?.['QUERY PLAN'] ?? null
    if (Array.isArray(plan)) plan = plan[0]
  } catch {
    plan = null
  }

  let text_plan = []
  const warnings = []
  const scan = []
  try {
    const { rows } = await pool.query(`EXPLAIN ${text}`)
    text_plan = rows.map((row) => String(row['QUERY PLAN'] ?? ''))
    for (const line of text_plan) {
      if (/Seq Scan on (\w+)/.test(line)) {
        const table = line.match(/Seq Scan on (\w+)/)[1]
        scan.push({ table, accessType: 'Seq Scan', key: null })
        warnings.push(`表 ${table} 走的是顺序扫描（Seq Scan），大表上会慢`)
      }
      if (/Hash Join|Nested Loop/.test(line)) {
        const m = line.match(/(\d+) rows/)
        if (m) scan.push({ join: line.trim().slice(0, 60), estimatedRows: Number(m[1]) })
      }
      if (/Sort Method:\s*external|disk:/.test(line)) {
        warnings.push('排序回退到磁盘（内存不足），考虑调整 work_mem')
      }
    }
  } catch {
    text_plan = []
  }

  if (!plan && !text_plan.length) {
    return { available: false, reason: '无法获取执行计划' }
  }

  return {
    available: true,
    format: plan ? 'json' : 'text',
    plan,
    text: text_plan,
    scan,
    warnings: [...new Set(warnings)],
  }
}

/** 慢 SQL：优先读 pg_stat_statements；扩展没装就给说明 */
export async function slowQueries(conn, database, { limit = 200, minSeconds = 0 } = {}) {
  const pool = await getPool(conn, null)
  const wanted = String(database || '').trim()
  try {
    const { rows } = await pool.query(
      `SELECT s.query, s.calls, s.total_exec_time, s.mean_exec_time, s.max_exec_time,
              s.rows, s.shared_blks_read, d.datname AS database
         FROM pg_stat_statements s
         LEFT JOIN pg_database d ON d.oid = s.dbid
        WHERE s.mean_exec_time >= $1
          AND ($3 = '' OR d.datname = $3)
        ORDER BY s.mean_exec_time DESC
        LIMIT $2`,
      [Number(minSeconds) * 1000 || 0, Math.min(Math.max(limit, 1), 1000), wanted],
    )
    return {
      available: true,
      items: rows.map((row) => ({
        sql: String(row.query ?? ''),
        calls: Number(row.calls) || 0,
        queryTime: Number(row.mean_exec_time) / 1000 || 0,
        totalTime: Number(row.total_exec_time) / 1000 || 0,
        maxTime: Number(row.max_exec_time) / 1000 || 0,
        rowsExamined: Number(row.rows) || 0,
        rowsSent: Number(row.rows) || 0,
        database: row.database ? String(row.database) : '',
        startTime: null,
        lockTime: 0,
        fromStatements: true,
      })),
      config: { source: 'pg_stat_statements', note: '数值是累计统计的平均值，不是单条日志' },
    }
  } catch {
    return {
      available: false,
      reason: '没有安装 pg_stat_statements 扩展',
      hint: "开启方式：在 postgresql.conf 的 shared_preload_libraries 里加 pg_stat_statements 并重启；"
        + "然后在库内执行 CREATE EXTENSION pg_stat_statements;",
      config: {},
    }
  }
}

/** 锁与活动会话 */
export async function locks(conn, database) {
  const pool = await getPool(conn, null)
  const wanted = String(database || '').trim()

  const { rows: sessions } = await pool.query(
    `SELECT pid, usename, client_addr::text AS client, datname,
            EXTRACT(EPOCH FROM (now() - query_start))::int AS seconds,
            state, wait_event_type, wait_event, LEFT(query, 500) AS query
       FROM pg_stat_activity
      WHERE pid <> pg_backend_pid()
        AND ($1 = '' OR datname = $1)
      ORDER BY query_start NULLS LAST
      LIMIT 200`,
    [wanted],
  )

  const { rows: lockRows } = await pool.query(
    `SELECT l.pid, l.locktype, l.mode, l.granted,
            n.nspname AS schema, c.relname AS relation,
            d.datname AS database_name,
            EXTRACT(EPOCH FROM (now() - a.query_start))::int AS seconds,
            LEFT(a.query, 300) AS query
       FROM pg_locks l
       LEFT JOIN pg_class c ON c.oid = l.relation
       LEFT JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_stat_activity a ON a.pid = l.pid
       LEFT JOIN pg_database d ON d.oid = l.database
      WHERE (NOT l.granted OR l.mode <> 'AccessShareLock')
        AND ($1 = '' OR d.datname = $1)
      ORDER BY l.granted, seconds DESC NULLS LAST
      LIMIT 300`,
    [wanted],
  )

  const transactions = sessions
    .filter((row) => row.state && String(row.state).includes('transaction'))
    .map((row) => ({
      trxId: String(row.pid),
      state: String(row.state ?? ''),
      started: null,
      seconds: Number(row.seconds) || 0,
      sessionId: Number(row.pid) || 0,
      rowsLocked: 0,
      rowsModified: 0,
      sql: String(row.query ?? ''),
      isolation: '',
    }))

  const waits = lockRows
    .filter((row) => !row.granted)
    .map((row) => ({
      waitingTrx: String(row.pid ?? ''),
      blockingTrx: '',
      threadId: Number(row.pid) || 0,
      database: row.database_name ? String(row.database_name) : String(row.schema ?? ''),
      table: String(row.relation ?? ''),
      index: '',
      lockType: String(row.locktype ?? ''),
      lockMode: String(row.mode ?? ''),
    }))

  return {
    available: true,
    transactions,
    sessions: sessions.map((row) => ({
      id: Number(row.pid) || 0,
      user: String(row.usename ?? ''),
      host: String(row.client ?? ''),
      database: String(row.datname ?? ''),
      command: String(row.state ?? ''),
      seconds: Number(row.seconds) || 0,
      state: [row.wait_event_type, row.wait_event].filter(Boolean).join('/'),
      sql: String(row.query ?? ''),
    })),
    waits,
    summary: { transactions: transactions.length, sessions: sessions.length, waits: waits.length },
  }
}

/** 终止会话：pg_terminate_backend */
export async function killSession(conn, database, sessionId) {
  const pool = await getPool(conn, null)
  const pid = Number(sessionId)
  if (!Number.isInteger(pid) || pid <= 0) {
    const err = new Error('进程 ID 不合法')
    err.status = 400
    throw err
  }
  const { rows } = await pool.query('SELECT pg_terminate_backend($1) AS ok', [pid])
  return { sql: `SELECT pg_terminate_backend(${pid})`, sessionId: pid, ok: Boolean(rows?.[0]?.ok) }
}

/** PG 没有 binlog */
export async function binlogInfo() {
  return {
    available: false,
    reason: 'PostgreSQL 没有 binlog 机制',
    hint: 'PG 的等价物是 WAL + PITR（时间点恢复），需要用 pg_basebackup 和 WAL 归档配合完成，'
      + '不能在连接里直接回滚已提交事务。建议用逻辑备份（pg_dump）或第三方工具。',
    config: {},
  }
}

/* ---------------- 用户管理（PG 里就是角色） ---------------- */

/** PG 没有「服务器权限位」，这里给出角色属性 + 数据库级权限 */
const PG_ROLE_ATTRS = [
  { key: 'LOGIN', label: '可登录 LOGIN' },
  { key: 'SUPERUSER', label: '超级用户 SUPERUSER' },
  { key: 'CREATEDB', label: '可建库 CREATEDB' },
  { key: 'CREATEROLE', label: '可建角色 CREATEROLE' },
  { key: 'REPLICATION', label: '复制 REPLICATION' },
  { key: 'BYPASSRLS', label: '绕过行安全 BYPASSRLS' },
]

const PG_DB_PRIVILEGES = ['CONNECT', 'CREATE', 'TEMPORARY']

/** 列出角色 */
export async function listUsers(conn) {
  const pool = await getPool(conn, null)
  const { rows } = await pool.query(
    `SELECT r.rolname, r.rolsuper, r.rolcanlogin, r.rolcreatedb, r.rolcreaterole,
            r.rolreplication, r.rolbypassrls, r.rolconnlimit,
            (r.rolpassword IS NOT NULL) AS has_password
       FROM pg_roles r
      WHERE r.rolname NOT LIKE 'pg\\_%'
      ORDER BY r.rolname`,
  )
  return rows.map((row) => ({
    name: String(row.rolname),
    // PG 没有主机维度，统一给 '%'，方便前端复用同一套表格
    host: '%',
    plugin: null,
    locked: !row.rolcanlogin,
    hasPassword: Boolean(row.has_password),
    superUser: Boolean(row.rolsuper),
    sslType: '',
    limits: {
      maxConnections: Number(row.rolconnlimit ?? -1),
    },
    roleAttrs: {
      LOGIN: Boolean(row.rolcanlogin),
      SUPERUSER: Boolean(row.rolsuper),
      CREATEDB: Boolean(row.rolcreatedb),
      CREATEROLE: Boolean(row.rolcreaterole),
      REPLICATION: Boolean(row.rolreplication),
      BYPASSRLS: Boolean(row.rolbypassrls),
    },
    globalPrivs: {
      select: Boolean(row.rolcanlogin),
      create: Boolean(row.rolcreatedb),
      grant: Boolean(row.rolcreaterole),
    },
  }))
}

/** 读取角色属性 + 数据库级权限 */
export async function getUserGrants(conn, { name }) {
  const pool = await getPool(conn, null)
  const { rows } = await pool.query(
    `SELECT rolname, rolsuper, rolcanlogin, rolcreatedb, rolcreaterole,
            rolreplication, rolbypassrls, rolconnlimit
       FROM pg_roles WHERE rolname = $1`,
    [name],
  )
  const role = rows[0]
  if (!role) {
    const err = new Error(`角色 ${name} 不存在`)
    err.status = 404
    throw err
  }

  const { rows: dbRows } = await pool.query(
    `SELECT d.datname,
            has_database_privilege($1, d.datname, 'CONNECT') AS can_connect,
            has_database_privilege($1, d.datname, 'CREATE') AS can_create,
            has_database_privilege($1, d.datname, 'TEMPORARY') AS can_temp
       FROM pg_database d
      WHERE d.datallowconn AND NOT d.datistemplate
      ORDER BY d.datname`,
    [name],
  )
  const schemaPrivileges = dbRows.map((row) => {
    const privileges = []
    if (row.can_connect) privileges.push('CONNECT')
    if (row.can_create) privileges.push('CREATE')
    if (row.can_temp) privileges.push('TEMPORARY')
    return { database: String(row.datname), table: '', privileges }
  })

  const attrs = []
  if (role.rolcanlogin) attrs.push('LOGIN')
  if (role.rolsuper) attrs.push('SUPERUSER')
  if (role.rolcreatedb) attrs.push('CREATEDB')
  if (role.rolcreaterole) attrs.push('CREATEROLE')
  if (role.rolreplication) attrs.push('REPLICATION')
  if (role.rolbypassrls) attrs.push('BYPASSRLS')

  return {
    name: String(name),
    host: '%',
    serverPrivileges: attrs,
    schemaPrivileges,
    grants: [`-- 角色属性：${attrs.join(', ') || '（无）'}`],
    available: { server: PG_ROLE_ATTRS.map((item) => item.key), schema: PG_DB_PRIVILEGES },
    roleAttrs: {
      LOGIN: Boolean(role.rolcanlogin),
      SUPERUSER: Boolean(role.rolsuper),
      CREATEDB: Boolean(role.rolcreatedb),
      CREATEROLE: Boolean(role.rolcreaterole),
      REPLICATION: Boolean(role.rolreplication),
      BYPASSRLS: Boolean(role.rolbypassrls),
    },
    limits: { maxConnections: Number(role.rolconnlimit ?? -1) },
  }
}

/** 把角色表单翻译成 SQL（预览与执行共用） */
export function buildUserSql(payload) {
  const {
    mode = 'update', name, originalName, password,
    serverPrivileges = [], schemaPrivileges = [], limits = {},
  } = payload

  const statements = []
  const role = quoteIdent(name)
  const wanted = serverPrivileges.map((item) => String(item).toUpperCase())

  if (mode === 'create') {
    statements.push(`CREATE ROLE ${role}`)
  } else if (originalName && originalName !== name) {
    statements.push(`ALTER ROLE ${quoteIdent(originalName)} RENAME TO ${role}`)
  }

  if (password) statements.push(`ALTER ROLE ${role} WITH PASSWORD ${quoteString(password)}`)

  // 角色属性：勾选 → WITH，取消 → WITH NO...
  const attrMap = ['LOGIN', 'SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS']
  const on = attrMap.filter((item) => wanted.includes(item))
  const off = attrMap.filter((item) => !wanted.includes(item))
  if (on.length) statements.push(`ALTER ROLE ${role} WITH ${on.join(' ')}`)
  if (off.length) statements.push(`ALTER ROLE ${role} WITH ${off.map((item) => `NO${item}`).join(' ')}`)

  if (limits.maxConnections != null) {
    statements.push(`ALTER ROLE ${role} CONNECTION LIMIT ${Number(limits.maxConnections) || -1}`)
  }

  // 数据库级权限
  for (const entry of schemaPrivileges) {
    const database = String(entry.database || '').trim()
    if (!database) continue
    const items = (entry.privileges || []).map((item) => String(item).toUpperCase())
    const allowed = items.filter((item) => PG_DB_PRIVILEGES.includes(item))
    for (const privilege of PG_DB_PRIVILEGES) {
      if (allowed.includes(privilege)) statements.push(`GRANT ${privilege} ON DATABASE ${quoteId(database)} TO ${role}`)
      else statements.push(`REVOKE ${privilege} ON DATABASE ${quoteId(database)} FROM ${role}`)
    }
  }

  return statements
}

/** 新建角色 */
export async function createUser(conn, payload) {
  const name = String(payload.name || '')
  if (!/^[\w.-]{1,63}$/.test(name)) {
    const err = new Error('角色名只能包含字母、数字、下划线、点、中划线，且不超过 63 个字符')
    err.status = 400
    throw err
  }
  const statements = buildUserSql({ ...payload, mode: 'create' })
  const pool = await getPool(conn, null)
  for (const sql of statements) await pool.query(sql)
  return { statements }
}

/** 修改角色 */
export async function updateUser(conn, payload) {
  const statements = buildUserSql({ ...payload, mode: 'update' })
  const pool = await getPool(conn, null)
  for (const sql of statements) await pool.query(sql)
  return { statements }
}

/** 删除角色 */
export async function dropUser(conn, { name, confirmName }) {
  if (String(confirmName ?? '') !== String(name)) {
    const err = new Error('删除角色需要二次确认：请输入完整角色名')
    err.status = 400
    throw err
  }
  const pool = await getPool(conn, null)
  const sql = `DROP ROLE ${quoteIdent(name)}`
  await pool.query(sql)
  return { sql }
}

/** 新建数据库（连到 postgres 维护库执行，编码/排序规则可选） */
export async function createDatabase(conn, { name, charset, collation, ifNotExists = false }) {
  const pool = await getPool(conn, null)
  const parts = [`CREATE DATABASE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${quoteId(name)}`]
  // PG 的 charset 对应 ENCODING，collation 对应 LC_COLLATE
  if (charset) parts.push(`ENCODING ${quoteString(charset)}`)
  if (collation) parts.push(`LC_COLLATE ${quoteString(collation)}`)
  const sql = parts.join(' ')
  await pool.query(sql)
  return { sql }
}

/** 删除数据库（不能删当前连接所在的库） */
export async function dropDatabase(conn, { name, confirmName }) {
  if (String(confirmName ?? '') !== String(name)) {
    const err = new Error('删除数据库需要二次确认：请输入完整库名')
    err.status = 400
    throw err
  }
  const pool = await getPool(conn, null)
  const sql = `DROP DATABASE ${quoteId(name)}`
  await pool.query(sql)
  return { sql }
}

/** 触发器（排除外键内部触发器） */
export async function listTriggers(conn, database) {
  const pool = await getPool(conn, database)
  const { rows } = await pool.query(
    `SELECT n.nspname AS schema, t.tgname AS name, c.relname AS table_name,
            CASE WHEN (t.tgtype & 2) = 2 THEN 'BEFORE'
                 WHEN (t.tgtype & 64) = 64 THEN 'INSTEAD OF'
                 ELSE 'AFTER' END AS timing,
            CASE WHEN (t.tgtype & 4) = 4 THEN 'INSERT'
                 WHEN (t.tgtype & 8) = 8 THEN 'DELETE'
                 WHEN (t.tgtype & 16) = 16 THEN 'UPDATE'
                 ELSE 'OTHER' END AS event,
            pg_get_triggerdef(t.oid) AS definition
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY n.nspname, c.relname, t.tgname`
  )
  return rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    table: r.table_name,
    timing: r.timing,
    event: r.event,
    statement: r.definition || undefined,
  }))
}

export async function listColumns(conn, database, schema, table) {
  const pool = await getPool(conn, database)
  const target = schema || 'public'

  const [columnsResult, pkResult] = await Promise.all([
    pool.query(
      `SELECT a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS data_type,
              NOT a.attnotnull AS nullable,
              pg_get_expr(ad.adbin, ad.adrelid) AS default_value,
              col_description(a.attrelid, a.attnum) AS comment,
              a.attidentity AS identity_kind,
              a.attgenerated AS generated_kind
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [target, table]
    ),
    pool.query(
      `SELECT a.attname AS name
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
        WHERE i.indisprimary AND n.nspname = $1 AND c.relname = $2`,
      [target, table]
    ).catch(() => ({ rows: [] })),
  ])

  const primaryKeys = new Set(pkResult.rows.map((r) => r.name))
  return columnsResult.rows.map((r) => {
    // 生成列不能显式写值；GENERATED ALWAYS AS IDENTITY 也不能，BY DEFAULT 可以
    const extra = r.generated_kind
      ? 'generated'
      : r.identity_kind === 'a'
        ? 'identity_always'
        : r.identity_kind === 'd'
          ? 'identity'
          : undefined
    return {
      name: r.name,
      dataType: r.data_type,
      nullable: Boolean(r.nullable),
      default: r.default_value ?? null,
      key: primaryKeys.has(r.name) ? 'PRI' : undefined,
      extra,
      comment: r.comment || undefined,
    }
  })
}

/**
 * PostgreSQL 的 FieldDef 带 tableID(OID) 与 columnID(attnum)，
 * 所有列来自同一张基表时才允许在表格里编辑。
 */
/**
 * 给结果列补上注释（只在列来自真实表时有效）。
 * 返回 Map<列下标, 注释>；没有可解析的列就返回 null。
 */
async function resolveColumnComments(client, fields) {
  const wanted = []
  fields.forEach((field, index) => {
    if (field?.tableID && field.columnID) wanted.push({ index, tableID: Number(field.tableID), attnum: Number(field.columnID) })
  })
  if (!wanted.length) return null

  const tableIds = [...new Set(wanted.map((item) => item.tableID))]
  const attnums = [...new Set(wanted.map((item) => item.attnum))]
  const { rows } = await client.query({
    text: `SELECT a.attrelid, a.attnum, col_description(a.attrelid, a.attnum) AS comment
             FROM pg_attribute a
            WHERE a.attrelid = ANY($1::oid[]) AND a.attnum = ANY($2::int2[])`,
    values: [tableIds, attnums],
    rowMode: 'array',
  })

  const byKey = new Map()
  for (const [attrelid, attnum, comment] of rows) {
    const text = String(comment || '').trim()
    if (text) byKey.set(`${Number(attrelid)}.${Number(attnum)}`, text)
  }
  if (!byKey.size) return null

  const result = new Map()
  for (const item of wanted) {
    const comment = byKey.get(`${item.tableID}.${item.attnum}`)
    if (comment) result.set(item.index, comment)
  }
  return result.size ? result : null
}

/** 把注释并进列定义 */
function applyColumnComments(columns, comments) {
  if (!comments) return columns
  return columns.map((column, index) => {
    const comment = comments.get(index)
    return comment ? { ...column, comment } : column
  })
}

async function resolveEditContext(client, fields) {
  const tableId = fields[0]?.tableID
  if (!tableId) return null
  for (const field of fields) {
    if (field.tableID !== tableId || !field.columnID) return null
  }

  const { rows } = await client.query({
    text: `SELECT n.nspname AS schema, c.relname AS table_name,
                  a.attnum, a.attname
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            WHERE c.oid = $1 AND a.attnum = ANY($2::int2[])`,
    values: [tableId, fields.map((field) => field.columnID)],
    rowMode: 'array',
  })

  if (!rows.length) return null
  const schema = rows[0][0]
  const table = rows[0][1]
  const byAttnum = new Map(rows.map((row) => [Number(row[2]), String(row[3])]))

  // 视图/物化视图不做可编辑对象
  const { rows: kindRows } = await client.query({
    text: `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relname = $2`,
    values: [schema, table],
  })
  const relkind = String(kindRows[0]?.relkind || '')
  if (!['r', 'p', 'f'].includes(relkind)) return null

  const columns = []
  for (const field of fields) {
    const name = byAttnum.get(Number(field.columnID))
    if (!name) return null
    columns.push(name)
  }

  const { rows: pkRows } = await client.query({
    text: `SELECT a.attname
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
            WHERE i.indisprimary AND n.nspname = $1 AND c.relname = $2`,
    values: [schema, table],
  })

  // 列的元信息（前端用来判断空值与时间列）
  let columnMeta = []
  try {
    const { rows: metaRows } = await client.query({
      text: `SELECT a.attname,
                    t.typname,
                    NOT a.attnotnull AS nullable,
                    pg_get_expr(d.adbin, d.adrelid) AS col_default
               FROM pg_attribute a
               JOIN pg_class c ON c.oid = a.attrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
               JOIN pg_type t ON t.oid = a.atttypid
               LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
              ORDER BY a.attnum`,
      values: [schema, table],
    })
    columnMeta = metaRows.map((row) => ({
      name: String(row.attname ?? ''),
      dataType: String(row.typname ?? '').toLowerCase(),
      nullable: Boolean(row.nullable),
      default: row.col_default === null || row.col_default === undefined ? null : String(row.col_default),
      extra: '',
    }))
  } catch {
    columnMeta = []
  }

  return { schema, table, primaryKey: pkRows.map((row) => row.attname), columns, columnMeta }
}

/* ---------------- 行级读写（更新 / 删除 / 插入） ---------------- */

async function validateTarget(pool, schema, table, items) {
  if (!schema) throw badRequest('缺少 schema')
  if (!table) throw badRequest('缺少表名')

  const allowed = await tableColumnNames(pool, schema, table)
  const columnSet = new Set(allowed)

  const { rows: kindRows } = await pool.query(
    `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, table],
  )
  if (!['r', 'p', 'f'].includes(String(kindRows[0]?.relkind || ''))) {
    throw badRequest(`「${schema}.${table}」不是基础表，不支持在表格里直接改`)
  }

  for (const item of items) {
    if (!item || typeof item.column !== 'string' || !columnSet.has(item.column)) {
      throw badRequest(`表 ${schema}.${table} 里没有列「${item?.column}」`)
    }
  }
  return { columnSet }
}

function requireKey(key, action) {
  if (!Array.isArray(key) || key.length === 0) {
    throw badRequest(`该表没有主键，无法定位要${action}的行（可以写 SQL 语句）`)
  }
}

/** PostgreSQL 用 IS NOT DISTINCT FROM 做 NULL 安全比较 */
function buildWhere(key, expected, offset) {
  const items = [...key, ...expected]
  const parts = items.map((item, index) => `${quoteIdent(item.column)} IS NOT DISTINCT FROM $${offset + index + 1}`)
  return { clause: parts.join(' AND '), params: items.map((item) => item.value ?? null) }
}

function sameValue(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined
  if (b === null || b === undefined) return a === null || a === undefined
  return String(a) === String(b)
}

/**
 * 改一行里的若干列；expected 是要保持不变的旧值（乐观锁）。
 */
export async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  const targetSchema = schema || 'public'
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  const pool = await getPool(conn, database)
  await validateTarget(pool, targetSchema, table, [...key, ...changes, ...expected])

  const setClause = changes.map((item, index) => `${quoteIdent(item.column)} = $${index + 1}`).join(', ')
  const where = buildWhere(key, expected, changes.length)
  const sql = `UPDATE ${quoteIdent(targetSchema)}.${quoteIdent(table)} SET ${setClause} WHERE ${where.clause}`
  const values = [...changes.map((item) => item.value ?? null), ...where.params]

  const result = await pool.query(sql, values)
  const affectedRows = typeof result.rowCount === 'number' ? result.rowCount : 0
  if (affectedRows > 0) return { affectedRows }

  return { affectedRows: 0, ...(await diagnoseMiss(pool, targetSchema, table, key, expected)) }
}

async function diagnoseMiss(pool, schema, table, key, expected) {
  if (!expected.length) {
    const where = buildWhere(key, [], 0)
    const res = await pool.query(
      `SELECT 1 FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${where.clause} LIMIT 1`,
      where.params,
    )
    return { reason: res.rowCount ? 'unchanged' : 'missing' }
  }

  const selectColumns = expected.map((item) => quoteIdent(item.column)).join(', ')
  const where = buildWhere(key, [], 0)
  const res = await pool.query(
    `SELECT ${selectColumns} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${where.clause} LIMIT 1`,
    where.params,
  )
  if (!res.rowCount) return { reason: 'missing' }

  const row = res.rows[0]
  const stillMatches = expected.every((item) => sameValue(item.value, row[item.column]))
  return { reason: stillMatches ? 'unchanged' : 'changed' }
}

/** 删行：keys 是主键组数组 */
export async function deleteRows(conn, database, { schema, table, keys }) {
  const targetSchema = schema || 'public'
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  const pool = await getPool(conn, database)
  await validateTarget(pool, targetSchema, table, keys.flat())

  let deletedRows = 0
  for (const key of keys) {
    const where = buildWhere(key, [], 0)
    const res = await pool.query(
      `DELETE FROM ${quoteIdent(targetSchema)}.${quoteIdent(table)} WHERE ${where.clause}`,
      where.params,
    )
    if (typeof res.rowCount === 'number') deletedRows += res.rowCount
  }
  return { deletedRows }
}

/** 插行 */
export async function insertRow(conn, database, { schema, table, values }) {
  const targetSchema = schema || 'public'
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  const pool = await getPool(conn, database)
  await validateTarget(pool, targetSchema, table, values)

  const columnList = values.map((item) => quoteIdent(item.column)).join(', ')
  const placeholders = values.map((item, index) => `$${index + 1}`).join(', ')
  const res = await pool.query(
    `INSERT INTO ${quoteIdent(targetSchema)}.${quoteIdent(table)} (${columnList}) VALUES (${placeholders})`,
    values.map((item) => item.value ?? null),
  )
  return { affectedRows: typeof res.rowCount === 'number' ? res.rowCount : 0 }
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function badRequest(message) {
  const err = new Error(message)
  err.status = 400
  return err
}

const columnCache = new Map()
const COLUMN_TTL_MS = 60 * 1000

async function tableColumnNames(pool, schema, table) {
  const key = `${schema}.${table}`
  const cached = columnCache.get(key)
  if (cached && Date.now() - cached.at < COLUMN_TTL_MS) return cached.value
  const { rows } = await pool.query(
    `SELECT a.attname
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped`,
    [schema, table],
  )
  const value = rows.map((row) => String(row.attname))
  if (value.length === 0) throw badRequest(`表 ${schema}.${table} 不存在或没有字段`)
  columnCache.set(key, { value, at: Date.now() })
  return value
}

export async function withClient(conn, database, fn) {
  const pool = await getPool(conn, database)
  const client = await pool.connect()
  const session = { discard: false }
  try {
    return await fn(client, session)
  } finally {
    // destroy=true 让 pg 直接销毁连接（服务端会回滚未提交事务），而不是放回池里
    const discard = session.discard || client.__dbshellDead
    try {
      client.release(discard ? true : undefined)
    } catch {
      try { client.release(true) } catch {}
    }
  }
}

const ROW_QUERY_KEYWORDS = new Set(['SELECT', 'WITH', 'SHOW', 'EXPLAIN', 'VALUES', 'TABLE'])

function leadingKeyword(sql) {
  const match = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*([A-Za-z]+)/.exec(String(sql))
  return match ? match[1].toUpperCase() : ''
}

let cursorSeq = 0

/**
 * 游标分批读：只 FETCH rowLimit+1 行就 CLOSE，服务端不会把整表算完再传。
 * 用 SAVEPOINT 包住，脚本里已经开了事务时也不会破坏用户的事务。
 */
async function runCursor(client, sql, { rowLimit, inTransaction }) {
  const name = `dbshell_cursor_${++cursorSeq}`
  const savepoint = `dbshell_sp_${cursorSeq}`

  if (inTransaction) {
    await client.query(`SAVEPOINT ${savepoint}`)
  } else {
    await client.query('BEGIN')
  }

  try {
    await client.query(`DECLARE ${name} NO SCROLL CURSOR FOR ${sql}`)
    const fetched = await client.query({
      text: `FETCH FORWARD ${rowLimit + 1} FROM ${name}`,
      rowMode: 'array',
    })
    await client.query(`CLOSE ${name}`)

    const columnDefs = fetched.fields || []
    if (!columnDefs.length) return null

    const truncated = fetched.rows.length > rowLimit
    const kept = fetched.rows.slice(0, rowLimit)
    let columns = columnDefs.map((f) => ({ name: f.name, type: OID_NAMES[f.dataTypeID] || `oid:${f.dataTypeID}` }))

    try {
      columns = applyColumnComments(columns, await resolveColumnComments(client, columnDefs))
    } catch {
      /* 拿不到注释不影响查询结果 */
    }

    let edit = null
    try {
      edit = await resolveEditContext(client, columnDefs)
    } catch {
      /* 取不到就当作不可编辑 */
    }

    return {
      kind: 'rows',
      command: 'SELECT',
      columns,
      rows: kept.map((row) => (Array.isArray(row) ? row.map(toJsonValue) : row)),
      rowCount: kept.length,
      truncated,
      streamed: true,
      edit,
    }
  } finally {
    try {
      if (inTransaction) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
        await client.query(`RELEASE SAVEPOINT ${savepoint}`)
      } else {
        await client.query('ROLLBACK')
      }
    } catch {
      /* 事务可能已经被错误中止，忽略 */
    }
  }
}

export async function runStatement(client, sql, { rowLimit = 0, inTransaction = false } = {}) {
  if (rowLimit > 0 && ROW_QUERY_KEYWORDS.has(leadingKeyword(sql))) {
    try {
      const cursorResult = await runCursor(client, sql, { rowLimit, inTransaction })
      if (cursorResult) return cursorResult
    } catch {
      // 游标不支持这条语句（比如 SELECT ... FOR UPDATE）时退回普通查询
      try {
        if (inTransaction) {
          await client.query(`ROLLBACK TO SAVEPOINT dbshell_sp_${cursorSeq}`)
          await client.query(`RELEASE SAVEPOINT dbshell_sp_${cursorSeq}`)
        } else {
          await client.query('ROLLBACK')
        }
      } catch {}
    }
  }

  const result = await client.query({ text: sql, rowMode: 'array' })

  if (Array.isArray(result.fields) && result.fields.length > 0) {
    let columns = result.fields.map((f) => ({ name: f.name, type: OID_NAMES[f.dataTypeID] || `oid:${f.dataTypeID}` }))

    try {
      columns = applyColumnComments(columns, await resolveColumnComments(client, result.fields))
    } catch {
      /* 拿不到注释不影响查询结果 */
    }

    const rows = (result.rows || []).map((row) => (Array.isArray(row) ? row.map(toJsonValue) : columns.map((c) => toJsonValue(row[c.name]))))

    let edit = null
    try {
      edit = await resolveEditContext(client, result.fields)
    } catch {
      /* 拿不到表/主键信息就当作不可编辑 */
    }

    return { kind: 'rows', command: result.command || 'SELECT', columns, rows, rowCount: rows.length, edit }
  }

  return {
    kind: 'command',
    command: result.command || 'OK',
    affectedRows: typeof result.rowCount === 'number' ? result.rowCount : undefined,
    rowCount: 0,
  }
}

/**
 * 在一个事务里顺序执行一组回滚语句；任何一条失败就整体回滚。
 * PG 客户端原生支持 BEGIN / COMMIT / ROLLBACK。
 */
export async function runTransaction(conn, database, statements) {
  return withClient(conn, database, (client) => runStatementsInTransaction(client, statements, { label: '回滚' }))
}

/* ---------------- 自动回滚：PG 没有行级回溯接口 ---------------- */

/**
 * PostgreSQL 没有 MySQL binlog / Oracle LogMiner 那种「事后读日志生成逆向 SQL」的接口。
 * 逻辑解码槽只能从创建之后开始解码，读不到建槽之前的已提交事务；
 * PITR 需要基础备份 + 连续归档，是整库恢复，不是连接里能做的单表回滚。
 * 所以这里只做能力说明，把原因和替代方案讲清楚。
 */
export async function rollbackInfo(conn, database) {
  const config = { walLevel: '', logicalSlots: '0', archiveMode: '' }
  try {
    await withClient(conn, database, async (client) => {
      try {
        const result = await client.query('SHOW wal_level')
        config.walLevel = String(result.rows?.[0]?.wal_level ?? '')
      } catch {
        /* 权限不足时留空 */
      }
      try {
        const result = await client.query("SELECT COUNT(*)::int AS n FROM pg_replication_slots WHERE slot_type = 'logical'")
        config.logicalSlots = String(result.rows?.[0]?.n ?? 0)
      } catch {
        /* 忽略 */
      }
      try {
        const result = await client.query('SHOW archive_mode')
        config.archiveMode = String(result.rows?.[0]?.archive_mode ?? '')
      } catch {
        /* 忽略 */
      }
    })
  } catch (err) {
    return {
      available: false,
      source: 'none',
      label: 'PostgreSQL',
      reason: `连接 PostgreSQL 读取回滚能力失败：${err?.message || err}`,
    }
  }

  const slots = Number(config.logicalSlots) || 0
  return {
    available: false,
    source: 'none',
    label: 'PostgreSQL',
    reason: 'PostgreSQL 没有可回溯的行级变更日志，无法对已提交的 DML 生成逆向 SQL',
    hint:
      (config.walLevel && config.walLevel !== 'logical'
        ? `当前 wal_level=${config.walLevel}；即使改成 logical 并建复制槽，也只能解码建槽之后的变更。`
        : slots
          ? `已有 ${slots} 个逻辑复制槽，但槽只能解码创建之后的 WAL，补不回历史变更。`
          : '逻辑解码槽只能读建槽之后的变更；PITR 需要基础备份 + 连续归档，属于整库恢复。') +
      ' 如需“改错了立刻找回”，建议用审计触发器/逻辑备份，或从备份恢复到新库后对比。',
    setupSql: [
      '-- 能力检测',
      'SHOW wal_level;',
      'SHOW archive_mode;',
      "SELECT slot_name, plugin, active FROM pg_replication_slots WHERE slot_type = 'logical';",
      '',
      '-- 可选的审计触发器思路（示例，需按表调整）',
      '-- CREATE TABLE dbshell_undo (id bigserial primary key, at timestamptz default now(), tbl text, op text, old_row jsonb, new_row jsonb);',
      '-- 在业务表上建 BEFORE INSERT/UPDATE/DELETE 触发器写 dbshell_undo，再按时间窗生成逆向 SQL。',
    ].join('\n'),
    config,
    notes: [
      'PG 的 WAL 是物理日志，pg_walinspect / pg_waldump 只能看到记录和页，不解码列值。',
      '逻辑解码（test_decoding / wal2json）只能从复制槽创建之后开始读；UPDATE 的旧值还需要 REPLICA IDENTITY FULL。',
      'PITR 是整库恢复到新实例，不能在当前连接里做单表行级回滚。',
    ],
  }
}
