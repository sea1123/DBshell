import oracledb from 'oracledb'
import { resolveTarget } from '../tunnel.js'
import { toJsonValue } from '../sql/value.js'
import { runStatementsInTransaction } from '../sql/transaction.js'
import { badRequest, buildInsertColumns, buildWhere, PLACEHOLDERS, requireKey, sameValue } from '../sql/row-edit.js'
import { alterTableSql, copyTableSql, createTableSql } from '../ddl.js'
import { BUILTIN_INSTALL, CAPABILITY, networkForm } from './meta.js'

/**
 * Oracle 驱动（node-oracledb 6 的 thin 模式，不依赖 Oracle Client）。
 *
 * 已支持：连接、SQL、schema 表列浏览、数据编辑（改/增/删）、建表改表、导出。
 * Oracle 没有 MySQL 那种「库」的概念，这里把 schema 当成库：
 *   - listDatabases 返回 ALL_USERS
 *   - 选中 schema 后，会话执行 ALTER SESSION SET CURRENT_SCHEMA
 * 用户管理 / 诊断暂不实现（能力标记 + 后端 501）。
 */
export const meta = {
  id: 'oracle',
  label: 'Oracle',
  defaultPort: 1521,
  defaultUser: 'system',
  quote: '"',
  /** Oracle 没有 MySQL 那种「数据库」层级，listDatabases 返回的是用户 / 模式 */
  databaseNoun: '模式',
  form: networkForm({
    databaseLabel: '服务名 / SID',
    databasePlaceholder: '例如 ORCLPDB1，留空按 ORCL',
  }),
  capabilities: [CAPABILITY.QUERY, CAPABILITY.BROWSE, CAPABILITY.EDIT, CAPABILITY.DDL, CAPABILITY.INDEX, CAPABILITY.DIAGNOSE, CAPABILITY.ROLLBACK, CAPABILITY.USERS, CAPABILITY.EXPORT],
  install: BUILTIN_INSTALL,
}

/** 一个连接一个池（schema 通过 ALTER SESSION 切，不按 schema 建池） */
const pools = new Map()

function connectString(conn, target) {
  const service = String(conn.database || 'ORCL').replace(/^\/+/, '').trim() || 'ORCL'
  return `${target.host}:${target.port}/${service}`
}

async function getPool(conn) {
  const key = String(conn.id)
  const existing = pools.get(key)
  if (existing) return existing
  const target = await resolveTarget(conn)
  const pool = await oracledb.createPool({
    user: conn.user,
    password: conn.password || '',
    connectString: connectString(conn, target),
    poolMin: 0,
    poolMax: 5,
    poolTimeout: 60,
    queueTimeout: 10000,
  })
  pools.set(key, pool)
  return pool
}

export function clearCaches() {
  const entries = [...pools.values()]
  pools.clear()
  for (const pool of entries) {
    try {
      void pool.close(0).catch(() => {})
    } catch {
      /* 已关闭 */
    }
  }
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

/** Oracle 的用户密码不是字符串字面量，必须按 quoted identifier 语法写在双引号中。 */
function quotePassword(password) {
  return quoteIdent(password)
}

export function ownerOf(conn, database) {
  const name = String(database || '').trim()
  const service = String(conn?.database || '').trim()
  /*
   * 旧前端/部分接口会把「连接的 database」原样传下来，而 Oracle 的这个字段是
   * 服务名 / SID（FREEPDB1、ORCL），不是 schema。直接当 CURRENT_SCHEMA 用会
   * ORA-01435（用户不存在）。这里统一回退到登录用户的同名 schema。
   */
  if (!name || (service && name.toUpperCase() === service.toUpperCase())) {
    return String(conn?.user || '').trim().toUpperCase()
  }
  return name.toUpperCase()
}

function leadingKeyword(sql) {
  const text = String(sql || '')
  const match = /^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/)|\s)*([A-Za-z]+)/.exec(text)
  return match ? match[1].toUpperCase() : 'SQL'
}

function oracleMessage(err) {
  const message = String(err?.message || err || 'Oracle 操作失败')
  if (/ORA-01017/.test(message)) {
    return `用户名或密码错误（ORA-01017）：${message}`
  }
  if (/ORA-12541|ORA-12514|ORA-12505/.test(message)) {
    return `无法连接到 Oracle（检查主机 / 端口 / 服务名）：${message}`
  }
  if (/NJS-503|NJS-500|NJS-510/.test(message)) {
    return `无法连接到 Oracle（thin 模式）：${message}`
  }
  return message
}

function asError(err) {
  const wrapped = err instanceof Error ? err : new Error(String(err))
  wrapped.message = oracleMessage(err)
  return wrapped
}

/* ---------------- 连接 ---------------- */

export async function test(conn) {
  const started = performance.now()
  const target = await resolveTarget(conn)
  let connection = null
  try {
    connection = await oracledb.getConnection({
      user: conn.user,
      password: conn.password || '',
      connectString: connectString(conn, target),
    })
    const who = await connection.execute(
      `SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS schema_name, USER AS user_name FROM dual`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT },
    )
    const row = who.rows?.[0] || {}
    let version = ''
    try {
      const result = await connection.execute(
        'SELECT version_full FROM v$instance',
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      )
      version = String(result.rows?.[0]?.VERSION_FULL || '')
    } catch {
      try {
        const result = await connection.execute(
          'SELECT banner FROM v$version WHERE ROWNUM = 1',
          {},
          { outFormat: oracledb.OUT_FORMAT_OBJECT },
        )
        version = String(result.rows?.[0]?.BANNER || '').split('\n')[0]
      } catch {
        /* 权限不足时拿不到版本，不影响连接结论 */
      }
    }
    return {
      ok: true,
      elapsedMs: Math.round(performance.now() - started),
      serverVersion: version ? `Oracle ${version}` : 'Oracle',
      currentUser: row.USER_NAME ? String(row.USER_NAME) : undefined,
      extra: { schema: row.SCHEMA_NAME ? String(row.SCHEMA_NAME) : undefined },
    }
  } catch (err) {
    throw asError(err)
  } finally {
    if (connection) {
      try {
        await connection.close()
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
}

export async function serverVersion(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    try {
      const result = await connection.execute(
        'SELECT version_full FROM v$instance',
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      )
      if (result.rows?.[0]?.VERSION_FULL) return String(result.rows[0].VERSION_FULL)
    } catch {
      /* 权限不足时退回 v$version */
    }
    try {
      const result = await connection.execute(
        'SELECT banner FROM v$version WHERE ROWNUM = 1',
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      )
      return result.rows?.[0]?.BANNER ? String(result.rows[0].BANNER).split('\n')[0] : null
    } catch {
      return null
    }
  } finally {
    await connection.close()
  }
}

export async function listDatabases(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    let result
    try {
      result = await connection.execute(
        `SELECT username, oracle_maintained FROM all_users ORDER BY username`,
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      )
    } catch {
      result = await connection.execute(
        `SELECT username, 'N' AS oracle_maintained FROM all_users ORDER BY username`,
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      )
    }
    const system = new Set([
      'SYS', 'SYSTEM', 'OUTLN', 'XDB', 'WMSYS', 'ORDSYS', 'ORDDATA', 'CTXSYS',
      'MDSYS', 'OLAPSYS', 'DBSNMP', 'APPQOSSYS', 'GSMADMIN_INTERNAL', 'AUDSYS',
    ])
    return (result.rows || []).map((row) => ({
      name: String(row.USERNAME),
      system: String(row.ORACLE_MAINTAINED || '').toUpperCase() === 'Y' || system.has(String(row.USERNAME)),
    }))
  } finally {
    await connection.close()
  }
}

/* ---------------- 表 / 列 ---------------- */

async function query(connection, sql, binds = {}) {
  const result = await connection.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT })
  return result.rows || []
}

export async function listTables(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await query(
      connection,
      `SELECT t.owner, t.table_name, 'table' AS object_type, t.num_rows, t.blocks,
              (SELECT COUNT(*) FROM all_tab_columns c
                WHERE c.owner = t.owner AND c.table_name = t.table_name) AS column_count,
              tc.comments
         FROM all_tables t
         LEFT JOIN all_tab_comments tc
           ON tc.owner = t.owner AND tc.table_name = t.table_name AND tc.table_type = 'TABLE'
        WHERE t.owner = :p_owner
        UNION ALL
       SELECT v.owner, v.view_name, 'view', NULL, NULL,
              (SELECT COUNT(*) FROM all_tab_columns c
                WHERE c.owner = v.owner AND c.table_name = v.view_name) AS column_count,
              vc.comments
         FROM all_views v
         LEFT JOIN all_tab_comments vc
           ON vc.owner = v.owner AND vc.table_name = v.view_name AND vc.table_type = 'VIEW'
        WHERE v.owner = :p_owner
        ORDER BY 2`,
      { p_owner: owner },
    )
    return rows.map((row) => ({
      schema: String(row.OWNER),
      name: String(row.TABLE_NAME),
      type: String(row.OBJECT_TYPE) === 'view' ? 'view' : 'table',
      rows: row.NUM_ROWS == null ? undefined : Number(row.NUM_ROWS),
      bytes: row.BLOCKS == null ? undefined : Number(row.BLOCKS) * 8192,
      columns: row.COLUMN_COUNT == null ? undefined : Number(row.COLUMN_COUNT),
      comment: row.COMMENTS ? String(row.COMMENTS) : undefined,
      engine: 'Oracle',
    }))
  } finally {
    await connection.close()
  }
}

function formatOracleType(row) {
  const type = String(row.DATA_TYPE || '')
  const length = Number(row.DATA_LENGTH || 0)
  if (['VARCHAR2', 'NVARCHAR2', 'CHAR', 'NCHAR', 'RAW'].includes(type)) {
    return length > 0 ? `${type}(${length})` : type
  }
  if (type === 'NUMBER' && row.DATA_PRECISION != null) {
    const scale = row.DATA_SCALE == null ? 0 : Number(row.DATA_SCALE)
    return scale > 0 ? `${type}(${Number(row.DATA_PRECISION)},${scale})` : `${type}(${Number(row.DATA_PRECISION)})`
  }
  return type
}

export async function listColumns(conn, database, schema, table) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, schema || database)
  try {
    return await fetchColumns(connection, owner, table)
  } finally {
    await connection.close()
  }
}

/** 列信息（listColumns 与 edit 上下文共用，直接收会话） */
async function fetchColumns(connection, owner, table) {
  const rows = await query(
    connection,
    `SELECT c.column_name, c.data_type, c.data_length, c.data_precision, c.data_scale,
            c.nullable, c.data_default, c.identity_column, vc.virtual_column, cc.comments,
            CASE WHEN EXISTS (
              SELECT 1
                FROM all_constraints cons
                JOIN all_cons_columns cols
                  ON cols.owner = cons.owner AND cols.constraint_name = cons.constraint_name
               WHERE cons.constraint_type = 'P'
                 AND cons.owner = c.owner
                 AND cons.table_name = c.table_name
                 AND cols.column_name = c.column_name
            ) THEN 'PRI' ELSE '' END AS column_key
       FROM all_tab_columns c
       LEFT JOIN all_tab_cols vc
         ON vc.owner = c.owner AND vc.table_name = c.table_name AND vc.column_name = c.column_name
        AND vc.hidden_column = 'NO'
       LEFT JOIN all_col_comments cc
         ON cc.owner = c.owner AND cc.table_name = c.table_name AND cc.column_name = c.column_name
      WHERE c.owner = :p_owner AND c.table_name = :p_table
      ORDER BY c.column_id`,
    { p_owner: owner, p_table: String(table) },
  )
  return rows.map((row) => {
    const extra =
      String(row.IDENTITY_COLUMN || '').toUpperCase() === 'YES'
        ? 'identity'
        : String(row.VIRTUAL_COLUMN || '').toUpperCase() === 'YES'
          ? 'generated'
          : undefined
    return {
      name: String(row.COLUMN_NAME),
      dataType: formatOracleType(row),
      nullable: String(row.NULLABLE) === 'Y',
      default: row.DATA_DEFAULT == null ? null : String(row.DATA_DEFAULT).trim(),
      key: row.COLUMN_KEY ? String(row.COLUMN_KEY) : undefined,
      extra,
      comment: row.COMMENTS ? String(row.COMMENTS) : undefined,
      maxLength: undefined,
    }
  })
}

async function listIndexes(connection, owner, table) {
  const rows = await query(
    connection,
    `SELECT i.index_name, i.uniqueness, i.index_type,
            c.column_name, ic.column_position,
            CASE WHEN EXISTS (
              SELECT 1 FROM all_constraints cons
               WHERE cons.owner = i.table_owner AND cons.table_name = i.table_name
                 AND cons.constraint_type = 'P' AND cons.index_name = i.index_name
            ) THEN 1 ELSE 0 END AS is_primary
       FROM all_indexes i
       JOIN all_ind_columns ic
         ON ic.index_owner = i.owner AND ic.index_name = i.index_name
       JOIN all_tab_columns c
         ON c.owner = ic.table_owner AND c.table_name = ic.table_name AND c.column_name = ic.column_name
      WHERE i.table_owner = :p_owner AND i.table_name = :p_table
      ORDER BY i.index_name, ic.column_position`,
    { p_owner: owner, p_table: String(table) },
  )
  const map = new Map()
  for (const row of rows) {
    const name = String(row.INDEX_NAME)
    if (!map.has(name)) {
      map.set(name, {
        name,
        unique: String(row.UNIQUENESS) === 'UNIQUE',
        primary: Number(row.IS_PRIMARY) === 1,
        type: row.INDEX_TYPE ? String(row.INDEX_TYPE) : undefined,
        columns: [],
      })
    }
    if (row.COLUMN_NAME) map.get(name).columns.push(String(row.COLUMN_NAME))
  }
  return [...map.values()]
}

export async function tableChildren(conn, database, schema, table) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, schema || database)
  try {
    const columns = await listColumns(conn, database, owner, table)
    const indexes = await listIndexes(connection, owner, table)
    const fkRows = await query(
      connection,
      `SELECT fk.constraint_name, fk_cols.column_name,
              pk.table_name AS referenced_table, pk_cols.column_name AS referenced_column
         FROM all_constraints fk
         JOIN all_cons_columns fk_cols
           ON fk_cols.owner = fk.owner AND fk_cols.constraint_name = fk.constraint_name
         JOIN all_constraints pk
           ON pk.owner = fk.r_owner AND pk.constraint_name = fk.r_constraint_name
         JOIN all_cons_columns pk_cols
           ON pk_cols.owner = pk.owner AND pk_cols.constraint_name = pk.constraint_name
          AND pk_cols.position = fk_cols.position
        WHERE fk.constraint_type = 'R' AND fk.owner = :p_owner AND fk.table_name = :p_table
        ORDER BY fk.constraint_name, fk_cols.position`,
      { p_owner: owner, p_table: String(table) },
    )
    const fkMap = new Map()
    for (const row of fkRows) {
      const name = String(row.CONSTRAINT_NAME)
      if (!fkMap.has(name)) {
        fkMap.set(name, {
          name,
          columns: [],
          referencedTable: String(row.REFERENCED_TABLE),
          referencedColumns: [],
        })
      }
      if (row.COLUMN_NAME) fkMap.get(name).columns.push(String(row.COLUMN_NAME))
      if (row.REFERENCED_COLUMN) fkMap.get(name).referencedColumns.push(String(row.REFERENCED_COLUMN))
    }
    const foreignKeys = [...fkMap.values()]
    const constraints = []
    for (const index of indexes) {
      if (index.primary) constraints.push({ name: index.name, type: '主键', columns: index.columns })
      else if (index.unique) constraints.push({ name: index.name, type: '唯一', columns: index.columns })
    }
    for (const fk of foreignKeys) constraints.push({ name: fk.name, type: '外键', columns: fk.columns })

    return {
      columns: columns.map((column) => ({
        name: column.name,
        type: column.dataType,
        nullable: column.nullable,
        key: column.key || '',
        comment: column.comment || '',
        default: column.default,
      })),
      indexes: indexes.map((index) => ({ name: index.name, unique: index.unique, columns: index.columns })),
      foreignKeys,
      constraints,
      triggers: [],
    }
  } finally {
    await connection.close()
  }
}

export async function describeTable(conn, database, schema, table) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, schema || database)
  try {
    const infoRows = await query(
      connection,
      `SELECT o.object_type, o.created, o.last_ddl_time,
              t.num_rows, t.blocks, tc.comments
         FROM all_objects o
         LEFT JOIN all_tables t ON t.owner = o.owner AND t.table_name = o.object_name
         LEFT JOIN all_tab_comments tc
           ON tc.owner = o.owner AND tc.table_name = o.object_name
        WHERE o.owner = :p_owner AND o.object_name = :p_table
          AND o.object_type IN ('TABLE', 'VIEW')
        ORDER BY CASE o.object_type WHEN 'TABLE' THEN 0 ELSE 1 END`,
      { p_owner: owner, p_table: String(table) },
    )
    const info = infoRows[0]
    if (!info) {
      const err = new Error(`表 ${owner}.${table} 不存在`)
      err.status = 404
      throw err
    }
    const columns = await listColumns(conn, database, owner, table)
    const indexes = await listIndexes(connection, owner, table)
    return {
      schema: owner,
      name: String(table),
      type: String(info.OBJECT_TYPE) === 'VIEW' ? 'view' : 'table',
      info: {
        engine: 'Oracle',
        comment: info.COMMENTS ? String(info.COMMENTS) : undefined,
        rows: info.NUM_ROWS == null ? undefined : Number(info.NUM_ROWS),
        dataLength: info.BLOCKS == null ? undefined : Number(info.BLOCKS) * 8192,
        createdAt: info.CREATED ? new Date(info.CREATED).toISOString() : undefined,
        updatedAt: info.LAST_DDL_TIME ? new Date(info.LAST_DDL_TIME).toISOString() : undefined,
      },
      columns,
      indexes,
      ddl: null,
    }
  } finally {
    await connection.close()
  }
}

/* ---------------- 搜索 / 其它对象 ---------------- */

export async function searchObjects(conn, database, keyword, limit = 200) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const like = `%${keyword}%`
    const rows = await query(
      connection,
      `SELECT 'table' AS kind, t.owner, t.table_name, NULL AS column_name, tc.comments AS sub
         FROM all_tables t
         LEFT JOIN all_tab_comments tc
           ON tc.owner = t.owner AND tc.table_name = t.table_name
        WHERE t.owner = :p_owner AND (t.table_name LIKE :p_like OR tc.comments LIKE :p_like)
        UNION ALL
       SELECT 'column', c.owner, c.table_name, c.column_name, c.data_type
         FROM all_tab_columns c
        WHERE c.owner = :p_owner AND c.column_name LIKE :p_like`,
      { p_owner: owner, p_like: like },
    )
    return rows.slice(0, Math.min(Math.max(Number(limit) || 200, 1), 500)).map((row) => ({
      kind: String(row.KIND),
      schema: String(row.OWNER),
      table: String(row.TABLE_NAME),
      column: row.COLUMN_NAME == null ? undefined : String(row.COLUMN_NAME),
      sub: row.SUB == null ? undefined : String(row.SUB),
    }))
  } finally {
    await connection.close()
  }
}

export async function listRoutines(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await query(
      connection,
      `SELECT owner, object_name, object_type
         FROM all_objects
        WHERE owner = :p_owner AND object_type IN ('PROCEDURE', 'FUNCTION') AND status = 'VALID'
        ORDER BY object_type, object_name`,
      { p_owner: owner },
    )
    return rows.map((row) => ({
      schema: String(row.OWNER),
      name: String(row.OBJECT_NAME),
      type: String(row.OBJECT_TYPE) === 'PROCEDURE' ? 'procedure' : 'function',
    }))
  } finally {
    await connection.close()
  }
}

export async function listTriggers(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await query(
      connection,
      `SELECT owner, trigger_name, table_name, trigger_type, triggering_event
         FROM all_triggers
        WHERE owner = :p_owner
        ORDER BY table_name, trigger_name`,
      { p_owner: owner },
    )
    return rows.map((row) => ({
      schema: String(row.OWNER),
      name: String(row.TRIGGER_NAME),
      table: String(row.TABLE_NAME),
      timing: String(row.TRIGGER_TYPE || '').replace(' EACH ROW', ''),
      event: row.TRIGGERING_EVENT ? String(row.TRIGGERING_EVENT) : undefined,
    }))
  } finally {
    await connection.close()
  }
}

/* ---------------- 查询 ---------------- */

export async function withClient(conn, database, fn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const session = { discard: false }
  const client = {
    connection,
    inTransaction: false,
    async query(sql) {
      const command = leadingKeyword(sql)
      if (command === 'BEGIN' || command === 'START') {
        connection.autoCommit = false
        client.inTransaction = true
        return
      }
      if (command === 'COMMIT' || command === 'END') {
        if (client.inTransaction) await connection.commit()
        connection.autoCommit = true
        client.inTransaction = false
        return
      }
      if (command === 'ROLLBACK') {
        if (client.inTransaction) await connection.rollback()
        connection.autoCommit = true
        client.inTransaction = false
        return
      }
      return connection.execute(String(sql), [], { outFormat: oracledb.OUT_FORMAT_OBJECT })
    },
    async execute(sql, binds = {}, options = {}) {
      return connection.execute(String(sql), binds, {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        ...options,
        // 事务外的写语句必须显式提交：execute 的 autoCommit 默认 false，
        // 不会自动继承 connection.autoCommit（node-oracledb 6 的行为）
        autoCommit: options.autoCommit ?? !client.inTransaction,
        fetchArraySize: options.fetchArraySize || 500,
        maxRows: options.maxRows || 0,
      })
    },
  }

  try {
    const schema = ownerOf(conn, database)
    if (schema) {
      await connection.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${quoteIdent(schema)}`)
    }
    connection.autoCommit = true
    return await fn(client, session)
  } catch (err) {
    throw asError(err)
  } finally {
    if (client.inTransaction) {
      try {
        await connection.rollback()
      } catch {
        session.discard = true
      }
      connection.autoCommit = true
    }
    if (session.discard) {
      pools.delete(String(conn.id))
      try {
        await pool.close(0)
      } catch {
        /* 忽略 */
      }
    } else {
      try {
        await connection.close()
      } catch {
        /* 忽略 */
      }
    }
  }
}

export async function runStatement(client, sql, { rowLimit = 0, target, database, conn } = {}) {
  try {
    const result = await client.execute(sql, {}, { maxRows: rowLimit > 0 ? rowLimit : 0 })
    const metaData = result.metaData || []
    if (metaData.length > 0) {
      const columns = metaData.map((meta) => ({
        name: String(meta.name),
        type: String(meta.dbTypeName || meta.dbType || 'UNKNOWN'),
      }))
      const rows = (result.rows || []).map((row) =>
        columns.map((column) => toJsonValue(row?.[column.name])),
      )
      return {
        kind: 'rows',
        command: leadingKeyword(sql),
        columns,
        rows,
        rowCount: rows.length,
        edit: await safeEditContext(client, ownerOf(conn, target?.schema || database), target),
      }
    }
    return {
      kind: 'command',
      command: leadingKeyword(sql),
      affectedRows: typeof result.rowsAffected === 'number' ? result.rowsAffected : undefined,
      rowCount: 0,
    }
  } catch (err) {
    throw asError(err)
  }
}

/**
 * 在一个事务里顺序执行一组回滚语句；任何一条失败就整体回滚。
 * withClient 里的 BEGIN / COMMIT / ROLLBACK 会映射到 oracledb 的 autoCommit。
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

function tableRef(owner, table) {
  return `${quoteIdent(owner)}.${quoteIdent(table)}`
}

async function tableKind(connection, owner, table) {
  const rows = await query(
    connection,
    `SELECT 'table' AS kind FROM all_tables WHERE owner = :p_owner AND table_name = :p_table
     UNION ALL
     SELECT 'view' AS kind FROM all_views WHERE owner = :p_owner AND view_name = :p_table`,
    { p_owner: owner, p_table: String(table) },
  )
  const kinds = rows.map((row) => String(row.KIND))
  if (kinds.includes('table')) return 'table'
  if (kinds.includes('view')) return 'view'
  return null
}

/** 主键列（按约束里的位置顺序） */
async function primaryKeyColumns(connection, owner, table) {
  const rows = await query(
    connection,
    `SELECT cols.column_name
       FROM all_constraints cons
       JOIN all_cons_columns cols
         ON cols.owner = cons.owner
        AND cols.constraint_name = cons.constraint_name
        AND cols.table_name = cons.table_name
      WHERE cons.constraint_type = 'P'
        AND cons.owner = :p_owner AND cons.table_name = :p_table
      ORDER BY cols.position`,
    { p_owner: owner, p_table: String(table) },
  )
  return rows.map((row) => String(row.COLUMN_NAME))
}

/**
 * 结果集的编辑上下文：表标签页预览 SELECT 时调用。
 * 只对基础表返回——视图不当作可编辑对象。
 */
async function resolveEditContext(connection, owner, table) {
  if ((await tableKind(connection, owner, table)) !== 'table') return null
  const primaryKey = await primaryKeyColumns(connection, owner, table)
  const columns = await fetchColumns(connection, owner, table)
  return {
    schema: owner,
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
async function safeEditContext(client, owner, target) {
  if (!target || !target.table || !client?.connection) return null
  try {
    const name = String(owner || '').trim().toUpperCase()
    if (!name) return null
    return await resolveEditContext(client.connection, name, target.table)
  } catch {
    return null
  }
}

/** 写操作前的目标校验：必须是基础表，且涉及的列都真实存在 */
async function validateTarget(connection, owner, table, items) {
  if (!owner) throw badRequest('缺少 schema')
  if (!table) throw badRequest('缺少表名')
  if ((await tableKind(connection, owner, table)) !== 'table') {
    throw badRequest(`只能修改基础表：${owner}.${table} 是视图或不存在`)
  }
  const columns = await fetchColumns(connection, owner, table)
  const allowed = new Set(columns.map((column) => column.name.toUpperCase()))
  for (const item of items) {
    if (!item || !allowed.has(String(item.column || '').toUpperCase())) {
      throw badRequest(`列不存在：${item?.column || ''}`)
    }
  }
}

/** 绑定数组：只把非空值按顺序塞进去（:1 起） */
function bindValues(values) {
  return values.map((value) => (value === undefined ? null : value))
}

/**
 * 改一行里的若干列。
 * expected 里是要保持不变的旧值（乐观锁）：只有旧值仍然匹配才会更新。
 */
export async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, [...key, ...changes, ...expected])

    const setParts = changes.map((item, index) => `${quoteIdent(item.column)} = :${index + 1}`)
    const { clause, params } = buildWhere(key, expected, {
      quote: quoteIdent,
      placeholder: PLACEHOLDERS.colon,
      start: changes.length + 1,
    })
    const ref = tableRef(owner, table)
    // Oracle 没有 UPDATE ... LIMIT：用 ROWID 子查询限定最多一行
    const sql =
      `UPDATE ${ref} SET ${setParts.join(', ')} ` +
      `WHERE ROWID IN (SELECT ROWID FROM ${ref} WHERE ${clause} AND ROWNUM = 1)`
    const binds = bindValues([...changes.map((item) => item.value), ...params])

    const result = await client.execute(sql, binds)
    const affectedRows = Number(result.rowsAffected || 0)
    if (affectedRows > 0) return { affectedRows }

    return { affectedRows: 0, ...(await diagnoseMiss(client.connection, owner, table, key, expected)) }
  })
}

/** 0 行受影响时，区分 unchanged / changed / missing */
async function diagnoseMiss(connection, owner, table, key, expected) {
  const { clause, params } = buildWhere(key, [], {
    quote: quoteIdent,
    placeholder: PLACEHOLDERS.colon,
  })
  const selectColumns = expected.length
    ? expected.map((item) => quoteIdent(item.column)).join(', ')
    : '1 AS ok'
  const rows = await query(
    connection,
    `SELECT ${selectColumns} FROM ${tableRef(owner, table)} WHERE ${clause} AND ROWNUM = 1`,
    bindValues(params),
  )
  const row = rows[0]
  if (!row) return { reason: 'missing' }
  if (!expected.length) return { reason: 'unchanged' }
  const stillMatches = expected.every((item) => sameValue(item.value, row[item.column]))
  return { reason: stillMatches ? 'unchanged' : 'changed' }
}

/** 删行：keys 是「主键组」的数组，支持一次删多行 */
export async function deleteRows(conn, database, { schema, table, keys }) {
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, keys.flat())

    let deletedRows = 0
    for (const key of keys) {
      const { clause, params } = buildWhere(key, [], {
        quote: quoteIdent,
        placeholder: PLACEHOLDERS.colon,
      })
      const ref = tableRef(owner, table)
      const result = await client.execute(
        `DELETE FROM ${ref} WHERE ROWID IN (SELECT ROWID FROM ${ref} WHERE ${clause} AND ROWNUM = 1)`,
        bindValues(params),
      )
      deletedRows += Number(result.rowsAffected || 0)
    }
    return { deletedRows }
  })
}

/** 插行：values 是 [{column, value}] */
export async function insertRow(conn, database, { schema, table, values }) {
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, values)
    const { columns, marks, params } = buildInsertColumns(values, {
      quote: quoteIdent,
      placeholder: PLACEHOLDERS.colon,
    })
    const result = await client.execute(
      `INSERT INTO ${tableRef(owner, table)} (${columns}) VALUES (${marks})`,
      bindValues(params),
    )
    return { affectedRows: Number(result.rowsAffected || 1) }
  })
}

/* ---------------- 建表 / 改表 / 复制 / 清空 / 对象定义 ---------------- */

export async function buildDdl(conn, database, spec) {
  const owner = ownerOf(conn, spec.schema || database)
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema: owner }, 'oracle')
  }
  const columns = await listColumns(conn, database, owner, spec.table)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const rows = await query(
      connection,
      `SELECT comments FROM all_tab_comments
        WHERE owner = :p_owner AND table_name = :p_table AND table_type = 'TABLE'`,
      { p_owner: owner, p_table: String(spec.table) },
    )
    const currentComment = rows?.[0]?.COMMENTS || ''
    return alterTableSql({ ...spec, schema: owner, currentComment }, columns, 'oracle')
  } finally {
    await connection.close()
  }
}

export async function executeDdl(conn, database, statements) {
  return withClient(conn, database, async (client) => {
    for (const sql of statements) await client.execute(String(sql), {})
  })
}

export async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: ownerOf(conn, spec.schema || database) }, 'oracle')
  await executeDdl(conn, database, statements)
  return { statements }
}

export async function truncateTable(conn, database, { schema, table }) {
  const owner = ownerOf(conn, schema || database)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const sql = `TRUNCATE TABLE ${tableRef(owner, table)}`
    await connection.execute(sql)
    return { sql }
  } finally {
    await connection.close()
  }
}

/** 视图 / 函数 / 存储过程 / 触发器的定义语句（ALL_SOURCE / ALL_VIEWS 拼回） */
export async function describeObject(conn, database, { type, schema, name }) {
  const owner = ownerOf(conn, schema || database)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    if (type === 'view') {
      const rows = await query(
        connection,
        `SELECT text FROM all_views WHERE owner = :p_owner AND view_name = :p_name`,
        { p_owner: owner, p_name: String(name) },
      )
      const text = rows?.[0]?.TEXT ? String(rows[0].TEXT) : null
      return {
        sql: text ? `CREATE OR REPLACE VIEW ${tableRef(owner, name)} AS\n${text}` : null,
      }
    }

    if (type === 'routine' || type === 'trigger') {
      const rows = await query(
        connection,
        `SELECT text FROM all_source WHERE owner = :p_owner AND name = :p_name ORDER BY line`,
        { p_owner: owner, p_name: String(name) },
      )
      const rawSql = rows.length ? rows.map((row) => String(row.TEXT || '')).join('') : null
      // ALL_SOURCE 里存的是「PROCEDURE p AS ...」/「TRIGGER t ...」，导出时要补 CREATE OR REPLACE
      const sql = rawSql && !/^\s*CREATE\b/i.test(rawSql) ? `CREATE OR REPLACE ${rawSql}` : rawSql
      let routineType
      if (type === 'routine') {
        const kinds = await query(
          connection,
          `SELECT object_type FROM all_objects
            WHERE owner = :p_owner AND object_name = :p_name
              AND object_type IN ('PROCEDURE', 'FUNCTION')
            ORDER BY object_type`,
          { p_owner: owner, p_name: String(name) },
        )
        routineType = String(kinds?.[0]?.OBJECT_TYPE || 'FUNCTION').toLowerCase()
      }
      return { sql, routineType }
    }

    throw badRequest(`不支持查看该类型对象的定义：${type}`)
  } finally {
    await connection.close()
  }
}

export async function dropObject(conn, database, { type, schema, name, routineType }) {
  const owner = ownerOf(conn, schema || database)
  const ref = tableRef(owner, name)
  let sql
  if (type === 'table') sql = `DROP TABLE ${ref}`
  else if (type === 'view') sql = `DROP VIEW ${ref}`
  else if (type === 'routine') {
    sql = `DROP ${String(routineType || 'function').toUpperCase() === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'} ${ref}`
  } else if (type === 'trigger') sql = `DROP TRIGGER ${ref}`
  else throw badRequest(`不支持删除该类型对象：${type}`)

  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    await connection.execute(sql)
    return { sql }
  } finally {
    await connection.close()
  }
}

/* ---------------- 索引设计 ---------------- */

const INDEX_NAME = /^[A-Za-z0-9_$#\u4e00-\u9fa5]{1,128}$/

/** 读一张表的全部索引（含列顺序 / 升降序 / 是否主键），供索引设计器用 */
export async function tableIndexes(conn, database, schema, table) {
  const owner = ownerOf(conn, schema || database)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const rows = await query(
      connection,
      `SELECT i.index_name, i.uniqueness, i.index_type,
              c.column_name, c.column_position, c.descend,
              CASE WHEN EXISTS (
                SELECT 1 FROM all_constraints cons
                 WHERE cons.owner = i.table_owner AND cons.table_name = i.table_name
                   AND cons.constraint_type = 'P' AND cons.index_name = i.index_name
              ) THEN 1 ELSE 0 END AS is_primary
         FROM all_indexes i
         JOIN all_ind_columns c
           ON c.index_owner = i.owner AND c.index_name = i.index_name
        WHERE i.table_owner = :p_owner AND i.table_name = :p_table
        ORDER BY i.index_name, c.column_position`,
      { p_owner: owner, p_table: String(table) },
    )
    const map = new Map()
    for (const row of rows) {
      const name = String(row.INDEX_NAME)
      if (!map.has(name)) {
        map.set(name, {
          name,
          unique: String(row.UNIQUENESS) === 'UNIQUE',
          primary: Number(row.IS_PRIMARY) === 1,
          type: row.INDEX_TYPE ? String(row.INDEX_TYPE) : 'NORMAL',
          comment: '',
          columns: [],
        })
      }
      if (row.COLUMN_NAME) {
        map.get(name).columns.push({
          name: String(row.COLUMN_NAME),
          desc: String(row.DESCEND || '').toUpperCase() === 'DESC',
          prefix: null,
        })
      }
    }
    return [...map.values()]
  } finally {
    await connection.close()
  }
}

/**
 * 应用索引变更。
 * changes: [{ op: 'add' | 'drop' | 'modify', name, originalName, columns: [{name, desc}], unique }]
 * 主键索引由约束维护，不在这里改。
 */
export async function applyIndexChanges(conn, database, schema, table, changes, { dryRun = false } = {}) {
  const owner = ownerOf(conn, schema || database)
  const ref = tableRef(owner, table)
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
      statements.push(`DROP INDEX ${quoteIdent(owner)}.${quoteIdent(name)}`)
      continue
    }

    const columns = parseColumns(change.columns)
    if (!columns.length) throw badRequest(`索引 ${name} 至少要有一列`)

    if (op === 'modify') {
      const original = checkName(change.originalName || name)
      statements.push(`DROP INDEX ${quoteIdent(owner)}.${quoteIdent(original)}`)
    }

    statements.push(
      `CREATE ${change.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(name)} ON ${ref} (${columnSql(columns)})`,
    )
  }

  if (dryRun || !statements.length) return { statements, executed: false }

  return withClient(conn, database, async (client) => {
    for (const sql of statements) await client.execute(String(sql), {})
    return { statements, executed: true }
  })
}

/* ---------------- 诊断：执行计划 ---------------- */

/**
 * 执行计划：EXPLAIN PLAN FOR + DBMS_XPLAN.DISPLAY（只做解释，不执行语句）。
 * SYSTEM 等 schema 若没有 PLAN_TABLE，第一次会尝试建一张会话级临时表（Oracle 标准做法）。
 */
export async function explain(conn, database, sql) {
  const text = String(sql).trim().replace(/;\s*$/, '')
  return withClient(conn, database, async (client) => {
    const runExplain = () => client.execute(`EXPLAIN PLAN FOR ${text}`, {})
    try {
      await runExplain()
    } catch (err) {
      const message = String(err?.message || err)
      if (!/ORA-00942/.test(message)) throw asError(err)
      await client.execute(
        `CREATE GLOBAL TEMPORARY TABLE PLAN_TABLE (
           statement_id VARCHAR2(30), plan_id NUMBER, id NUMBER, parent_id NUMBER, depth NUMBER,
           position NUMBER, operation VARCHAR2(30), options VARCHAR2(255), object_name VARCHAR2(128),
           object_owner VARCHAR2(128), object_alias VARCHAR2(261), object_type VARCHAR2(30),
           cost NUMBER, cardinality NUMBER, bytes NUMBER, cpu_cost NUMBER, io_cost NUMBER,
           temp_space NUMBER, access_predicates VARCHAR2(4000), filter_predicates VARCHAR2(4000),
           projection VARCHAR2(4000), time NUMBER, qblock_name VARCHAR2(30)
         ) ON COMMIT PRESERVE ROWS`,
        {},
      )
      await runExplain()
    }

    try {
      const result = await client.execute(
        `SELECT plan_table_output FROM TABLE(DBMS_XPLAN.DISPLAY('PLAN_TABLE', NULL, 'BASIC +COST'))`,
        {},
      )
      const lines = (result.rows || []).map((row) => String(row.PLAN_TABLE_OUTPUT ?? Object.values(row)[0] ?? ''))
      const scan = []
      const warnings = []
      for (const line of lines) {
        const full = line.match(/TABLE ACCESS FULL\s+(\S+)/)
        if (full) {
          scan.push({ table: full[1], accessType: 'FULL', key: null })
          warnings.push(`表 ${full[1]} 走的是全表扫描（TABLE ACCESS FULL）`)
        }
        const index = line.match(/INDEX (?:RANGE |UNIQUE |FULL )?SCAN\s+(\S+)/)
        if (index) scan.push({ table: '', accessType: 'INDEX SCAN', key: index[1] })
      }
      if (!lines.length) return { available: false, reason: '没有拿到执行计划（可能没有 PLAN_TABLE 权限）' }
      return { available: true, format: 'text', text: lines, scan, warnings: [...new Set(warnings)] }
    } finally {
      try {
        await client.execute('DELETE FROM PLAN_TABLE', {})
      } catch {
        /* 清理失败不影响结果 */
      }
    }
  })
}

/* ---------------- 诊断：慢 SQL / 锁与事务 / 会话 ---------------- */

/** 慢 SQL：v$sql 里按平均执行时间排（需要 SELECT ANY DICTIONARY 或相应视图权限） */
export async function slowQueries(conn, database) {
  return withClient(conn, database, async (client) => {
    try {
      const raw = String(database || '').trim()
      const schema = raw ? ownerOf(conn, raw) : ''
      const binds = {}
      const schemaFilter = schema ? ' AND parsing_schema_name = :p_schema' : ''
      if (schema) binds.p_schema = schema
      const result = await client.execute(
        `SELECT * FROM (
           SELECT sql_text, elapsed_time / NULLIF(executions, 0) / 1000 AS avg_ms,
                  elapsed_time / 1000 AS total_ms, executions,
                  TO_CHAR(last_active_time, 'YYYY-MM-DD HH24:MI:SS') AS last_active,
                  parsing_schema_name
             FROM v$sql
            WHERE executions > 0${schemaFilter}
            ORDER BY avg_ms DESC
         ) WHERE ROWNUM <= 200`,
        binds,
      )
      const items = (result.rows || []).map((row) => ({
        startTime: row.LAST_ACTIVE ? String(row.LAST_ACTIVE) : null,
        queryTime: Number(row.AVG_MS || 0) / 1000,
        lockTime: 0,
        rowsSent: 0,
        rowsExamined: 0,
        database: row.PARSING_SCHEMA_NAME ? String(row.PARSING_SCHEMA_NAME) : '',
        sql: String(row.SQL_TEXT || '').trim(),
        executions: Number(row.EXECUTIONS || 0),
        totalTime: Number(row.TOTAL_MS || 0) / 1000,
      }))
      return { available: true, items, config: { source: 'v$sql', note: '按平均执行时间排序，来自共享池' } }
    } catch (err) {
      return {
        available: false,
        reason: `读取 v$sql 失败：${err?.message || err}`,
        hint: '需要 SELECT ANY DICTIONARY 或 SELECT ON V_$SQL 权限',
      }
    }
  })
}

/** 锁与事务：v$transaction / v$session / 等锁 */
export async function locks(conn, database) {
  return withClient(conn, database, async (client) => {
    const notes = []
    let transactions = []
    let sessions = []
    let waits = []

    try {
      const result = await client.execute(
        `SELECT t.status, t.start_date,
                ROUND((SYSDATE - t.start_date) * 86400) AS seconds,
                s.sid, s.username, s.status AS sess_status,
                (SELECT sql_text FROM v$sql WHERE sql_id = s.sql_id AND ROWNUM = 1) AS sql_text
           FROM v$transaction t
           JOIN v$session s ON s.saddr = t.ses_addr
          ORDER BY seconds DESC`,
        {},
      )
      transactions = (result.rows || []).map((row) => ({
        trxId: `${row.SID ?? ''}:${row.SESS_STATUS ?? ''}`,
        state: String(row.STATUS || ''),
        started: row.START_DATE ? new Date(row.START_DATE).toISOString() : null,
        seconds: Number(row.SECONDS) || 0,
        sessionId: Number(row.SID) || 0,
        rowsLocked: 0,
        rowsModified: 0,
        sql: String(row.SQL_TEXT || '').trim(),
        isolation: '',
      }))
    } catch (err) {
      notes.push(`读不到活动事务（${err.message}）`)
    }

    try {
      const result = await client.execute(
        `SELECT sid, serial#, username, status, machine, program, sql_id,
                ROUND((SYSDATE - logon_time) * 86400) AS seconds
           FROM v$session
          WHERE type = 'USER'
          ORDER BY seconds DESC`,
        {},
      )
      sessions = (result.rows || []).map((row) => ({
        id: Number(row.SID) || 0,
        user: String(row.USERNAME || ''),
        host: String(row.MACHINE || ''),
        database: '',
        command: String(row.STATUS || ''),
        seconds: Number(row.SECONDS) || 0,
        state: String(row.STATUS || ''),
        sql: row.SQL_ID ? String(row.SQL_ID) : '',
        serial: Number(row['SERIAL#']) || 0,
      }))
    } catch (err) {
      notes.push(`读不到会话列表（${err.message}）`)
    }

    try {
      const result = await client.execute(
        `SELECT sid, blocking_session, event, wait_class,
                ROUND(seconds_in_wait) AS seconds
           FROM v$session
          WHERE blocking_session IS NOT NULL`,
        {},
      )
      waits = (result.rows || []).map((row) => ({
        waitingTrx: String(row.SID ?? ''),
        blockingTrx: row.BLOCKING_SESSION == null ? '' : String(row.BLOCKING_SESSION),
        threadId: Number(row.SID) || 0,
        database: '',
        table: '',
        index: '',
        lockType: String(row.WAIT_CLASS || ''),
        lockMode: String(row.EVENT || ''),
      }))
    } catch (err) {
      notes.push(`读不到锁等待（${err.message}）`)
    }

    const raw = String(database || '').trim()
    const wanted = raw ? ownerOf(conn, raw) : ''
    if (wanted) {
      const visible = new Set(
        sessions.filter((session) => String(session.user || '').toUpperCase() === wanted).map((session) => session.id),
      )
      transactions = transactions.filter((trx) => visible.has(trx.sessionId))
      sessions = sessions.filter((session) => visible.has(session.id))
      waits = waits.filter((wait) => visible.has(wait.threadId))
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
  })
}

/** 结束会话：先查 serial#，再 ALTER SYSTEM KILL SESSION */
export async function killSession(conn, database, sessionId) {
  const id = Number(sessionId)
  if (!Number.isInteger(id) || id <= 0) throw badRequest('会话号不合法')
  return withClient(conn, database, async (client) => {
    const result = await client.execute(
      `SELECT serial# FROM v$session WHERE sid = :p_sid AND ROWNUM = 1`,
      { p_sid: id },
    )
    const row = (result.rows || [])[0]
    if (!row) throw badRequest(`会话 ${id} 不存在`)
    const serial = Number(row['SERIAL#'])
    await client.execute(`ALTER SYSTEM KILL SESSION '${id},${serial}' IMMEDIATE`, {})
    return { ok: true, sessionId: id }
  })
}

/* ---------------- 用户与权限 ---------------- */

const USER_NAME = /^[A-Za-z0-9_$#\u4e00-\u9fa5]{1,128}$/

/**
 * 可以在这个界面勾选授予的系统角色 / 系统权限。
 * SYSDBA 需要以 SYSDBA 身份连接才能授予（普通 DBA 角色不行），不放进列表；
 * 目标用户如果已经有 SYSDBA，仍会出现在 serverPrivileges 里，只是不能再勾。
 */
const AVAILABLE_SERVER_PRIVILEGES = [
  'CONNECT',
  'RESOURCE',
  'DBA',
  'CREATE SESSION',
  'CREATE TABLE',
  'CREATE VIEW',
  'CREATE PROCEDURE',
  'CREATE SEQUENCE',
  'CREATE TRIGGER',
]

/** SESSION_PRIVS / SESSION_ROLES 只反映当前会话，不需要额外授权，用来判断能做什么 */
async function sessionCapabilities(connection) {
  const privileges = new Set()
  const roles = new Set()
  try {
    const rows = await query(connection, 'SELECT privilege FROM session_privs')
    for (const row of rows) privileges.add(String(row.PRIVILEGE || '').toUpperCase())
  } catch {
    /* 读不到就按「没有」处理 */
  }
  try {
    const rows = await query(connection, 'SELECT role FROM session_roles')
    for (const row of rows) roles.add(String(row.ROLE || '').toUpperCase())
  } catch {
    /* 同上 */
  }
  const isDba = roles.has('DBA') || roles.has('PDB_DBA')
  return {
    isDba,
    roles,
    privileges,
    canCreateUser: isDba || privileges.has('CREATE USER'),
    canGrant: isDba || privileges.has('GRANT ANY ROLE') || privileges.has('GRANT ANY PRIVILEGE'),
  }
}

async function currentUser(connection) {
  try {
    const rows = await query(connection, 'SELECT USER AS user_name FROM dual')
    return String(rows[0]?.USER_NAME || '').trim().toUpperCase()
  } catch {
    return ''
  }
}

/**
 * 列出用户：DBA_USERS 需要 DBA / SELECT ANY DICTIONARY，普通账号会 ORA-01031。
 * 回退到 ALL_USERS（所有登录用户都能读），此时拿不到账号状态，标记 permissionLimited。
 */
export async function loadUsers(connection) {
  const attempts = [
    {
      sql: `SELECT username, account_status, default_tablespace, created
              FROM dba_users
             WHERE oracle_maintained = 'N'
             ORDER BY username`,
      limited: false,
    },
    {
      sql: `SELECT username, account_status, default_tablespace, created
              FROM dba_users
             ORDER BY username`,
      limited: false,
    },
    {
      sql: `SELECT username, NULL AS account_status, NULL AS default_tablespace, NULL AS created
              FROM all_users
             ORDER BY username`,
      limited: true,
    },
  ]
  let lastError = null
  for (const attempt of attempts) {
    try {
      return { rows: await query(connection, attempt.sql), limited: attempt.limited }
    } catch (err) {
      lastError = err
    }
  }
  throw asError(lastError || new Error('读取用户列表失败'))
}

/** 列出数据库用户 */
export async function listUsers(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const { rows, limited } = await loadUsers(connection)
    return {
      users: rows.map((row) => {
        const status = String(row.ACCOUNT_STATUS || '')
        const name = String(row.USERNAME || '')
        return {
          name,
          host: '',
          plugin: row.DEFAULT_TABLESPACE ? String(row.DEFAULT_TABLESPACE) : '',
          locked: /LOCKED/i.test(status),
          expired: /EXPIRED/i.test(status),
          hasPassword: true,
          superUser: ['SYS', 'SYSTEM'].includes(name),
          sslType: '',
          limits: {},
          globalPrivs: {},
        }
      }),
      permissionLimited: limited,
      limitedReason: limited
        ? '当前账号没有读取 DBA_USERS 的权限，只能列出用户名；账号状态与权限编辑不可用（需要 DBA 或 SELECT ANY DICTIONARY）。'
        : '',
    }
  } catch (err) {
    throw asError(err)
  } finally {
    await connection.close()
  }
}

/**
 * 读取用户的系统权限 / 角色 / 对象权限。
 * DBA_* 读不到时不再抛 ORA-01031：
 *  - 查的是自己 → 退回 USER_*（普通账号可读）；
 *  - 查的是别人 → 返回 permissionLimited，前端禁用权限编辑并给出原因。
 */
export async function loadGrants(connection, name) {
  const target = String(name || '').trim().toUpperCase()
  const bind = { p_name: target }
  const capabilities = await sessionCapabilities(connection)

  let sysPrivs = []
  let roles = []
  let limited = false
  let limitedReason = ''

  try {
    sysPrivs = await query(
      connection,
      `SELECT privilege FROM dba_sys_privs WHERE grantee = :p_name ORDER BY privilege`,
      bind,
    )
    roles = await query(
      connection,
      `SELECT granted_role FROM dba_role_privs WHERE grantee = :p_name ORDER BY granted_role`,
      bind,
    )
  } catch (err) {
    const me = await currentUser(connection)
    if (me && me === target) {
      try {
        sysPrivs = await query(connection, 'SELECT privilege FROM user_sys_privs ORDER BY privilege')
        roles = await query(connection, 'SELECT granted_role FROM user_role_privs ORDER BY granted_role')
      } catch {
        limited = true
        limitedReason = `读取权限失败：${oracleMessage(err)}`
      }
    } else {
      limited = true
      limitedReason = `当前账号没有读取 DBA_SYS_PRIVS / DBA_ROLE_PRIVS 的权限（${oracleMessage(err)}），无法查看其他用户的权限。`
    }
  }

  let objects = []
  try {
    objects = await query(
      connection,
      `SELECT owner, table_name, privilege FROM dba_tab_privs WHERE grantee = :p_name
        ORDER BY owner, table_name, privilege`,
      bind,
    )
  } catch {
    objects = []
  }

  const serverPrivileges = [...sysPrivs.map((row) => String(row.PRIVILEGE)), ...roles.map((row) => String(row.GRANTED_ROLE))]
  const byOwner = new Map()
  for (const row of objects) {
    const key = `${row.OWNER}`
    if (!byOwner.has(key)) byOwner.set(key, { database: key, table: '', privileges: [] })
    byOwner.get(key).privileges.push(`${row.TABLE_NAME}:${row.PRIVILEGE}`)
  }

  return {
    name: String(name),
    host: '',
    serverPrivileges,
    schemaPrivileges: [...byOwner.values()],
    available: {
      server: !limited && capabilities.canGrant ? AVAILABLE_SERVER_PRIVILEGES : [],
      schema: [],
    },
    permissionLimited: limited,
    limitedReason,
    canCreateUser: capabilities.canCreateUser,
    canGrant: capabilities.canGrant,
    grants: serverPrivileges.map((item) => `-- ${item}`),
  }
}

export async function getUserGrants(conn, { name }) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    return await loadGrants(connection, name)
  } catch (err) {
    throw asError(err)
  } finally {
    await connection.close()
  }
}

/** 生成用户 SQL（预览与执行共用） */
export function buildUserSql(payload) {
  const { mode = 'update', name, originalName, password, locked = false, serverPrivileges = [] } = payload
  const target = String(name || '').trim()
  if (!USER_NAME.test(target)) {
    throw badRequest('用户名只能包含字母、数字、下划线、美元符号、井号、中文，且不超过 128 个字符')
  }
  const ref = quoteIdent(target)
  const statements = []

  if (mode === 'create') {
    if (!password) throw badRequest('新建用户必须设置密码')
    statements.push(`CREATE USER ${ref} IDENTIFIED BY ${quotePassword(password)}`)
  } else {
    const source = String(originalName || target).trim()
    if (source && source !== target) {
      throw badRequest('Oracle 不支持重命名用户，请删除后重建')
    }
    if (password) statements.push(`ALTER USER ${ref} IDENTIFIED BY ${quotePassword(password)}`)
    statements.push(`ALTER USER ${ref} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`)
  }

  for (const item of serverPrivileges || []) {
    const value = String(item || '').trim().toUpperCase()
    if (!USER_NAME.test(value.replace(/\s+/g, '_'))) continue
    statements.push(`GRANT ${value} TO ${ref}`)
  }
  return statements
}

/**
 * 顺序执行用户管理语句。Oracle DDL 会隐式提交：
 * CREATE USER 成功、后面的 GRANT 失败时用户其实已经建好了，
 * 所以失败信息里要带上「已执行了哪几条」，别让界面只显示一句权限不足。
 */
export async function executeUserStatements(client, statements) {
  const executed = []
  for (const sql of statements) {
    try {
      await client.execute(String(sql), {})
      executed.push(String(sql))
    } catch (err) {
      const wrapped = asError(err)
      wrapped.executed = executed
      wrapped.failedSql = String(sql)
      wrapped.message = executed.length
        ? `前 ${executed.length} 条语句已执行（用户可能已创建 / 部分权限已授予），第 ${executed.length + 1} 条失败：${wrapped.message}`
        : wrapped.message
      throw wrapped
    }
  }
  return { statements: statements.map(String), executed }
}

async function executeUserSql(conn, statements) {
  return withClient(conn, null, (client) => executeUserStatements(client, statements))
}

export async function createUser(conn, payload) {
  return executeUserSql(conn, buildUserSql({ ...payload, mode: 'create' }))
}

export async function updateUser(conn, payload) {
  return executeUserSql(conn, buildUserSql({ ...payload, mode: 'update' }))
}

export async function dropUser(conn, { name, confirmName }) {
  const target = String(name || '').trim()
  if (!USER_NAME.test(target)) throw badRequest('用户名不合法')
  if (confirmName != null && String(confirmName) !== target) {
    throw badRequest(`确认名不一致：请输入 ${target}`)
  }
  return withClient(conn, null, async (client) => {
    await client.execute(`DROP USER ${quoteIdent(target)}`, {})
    return { ok: true, name: target }
  })
}

/* ---------------- 自动回滚：LogMiner ---------------- */

/**
 * 收集 LogMiner 环境信息。
 *
 * 关键点（Oracle 23ai）：
 *  - NOARCHIVELOG 也能挖联机日志，只是日志一循环就没了；
 *  - DICT_FROM_ONLINE_CATALOG 不需要额外建字典文件，但需要 LOGMINING / DBA 权限；
 *  - V$LOGMNR_CONTENTS 在没有 START_LOGMNR 时会报 ORA-01306，这恰好说明视图可读。
 */
export async function collectLogminerInfo(client, conn) {
  const config = {}
  const warnings = []
  let available = true
  let reason = ''
  let hint = ''
  let setupSql = ''

  try {
    const result = await client.execute(
      `SELECT DBID, NAME, LOG_MODE, DATABASE_ROLE, SUPPLEMENTAL_LOG_DATA_MIN, FORCE_LOGGING
         FROM V$DATABASE`,
      {},
    )
    const row = result.rows?.[0] || {}
    config.dbid = row.DBID == null ? '' : String(row.DBID)
    config.name = row.NAME ? String(row.NAME) : ''
    config.logMode = row.LOG_MODE ? String(row.LOG_MODE) : ''
    config.role = row.DATABASE_ROLE ? String(row.DATABASE_ROLE) : ''
    config.supplementalLog = row.SUPPLEMENTAL_LOG_DATA_MIN ? String(row.SUPPLEMENTAL_LOG_DATA_MIN) : ''
    config.forceLogging = row.FORCE_LOGGING ? String(row.FORCE_LOGGING) : ''
  } catch (err) {
    available = false
    reason = `读取 V$DATABASE 失败：${oracleMessage(err)}`
    hint = '需要 SELECT ON V_$DATABASE 或 DBA / SELECT ANY DICTIONARY 权限。'
  }

  try {
    const result = await client.execute(
      `SELECT SYS_CONTEXT('USERENV','CON_NAME') AS CON_NAME,
              SYS_CONTEXT('USERENV','CDB_NAME') AS CDB_NAME,
              SYS_CONTEXT('USERENV','ISDBA') AS ISDBA
         FROM dual`,
      {},
    )
    const row = result.rows?.[0] || {}
    config.container = row.CON_NAME ? String(row.CON_NAME) : ''
    config.cdbName = row.CDB_NAME ? String(row.CDB_NAME) : ''
    config.isDba = row.ISDBA ? String(row.ISDBA) : ''
  } catch {
    /* 取不到容器信息不影响主流程 */
  }

  // 权限探针：没开始 LogMiner 时 ORA-01306 是正常现象，说明视图可读
  try {
    await client.execute('SELECT COUNT(*) AS n FROM V$LOGMNR_CONTENTS WHERE ROWNUM = 1', {})
  } catch (err) {
    const message = String(err?.message || err)
    if (!/ORA-01306/.test(message)) {
      available = false
      reason = `当前账号不能读取 V$LOGMNR_CONTENTS：${oracleMessage(err)}`
      hint = '需要 LOGMINING 角色（或 DBA / SELECT ANY TRANSACTION + SELECT ANY DICTIONARY）。'
    }
  }

  // 联机日志：同一 GROUP 只取一个 member（多路复用加重复成员会 ORA-01289）
  let onlineLogs = []
  try {
    const result = await client.execute(
      `SELECT l.GROUP# AS LOG_GROUP, l.SEQUENCE# AS LOG_SEQUENCE, l.STATUS, f.MEMBER
         FROM V$LOG l
         JOIN V$LOGFILE f ON f.GROUP# = l.GROUP#
        WHERE f.TYPE = 'ONLINE'
        ORDER BY l.SEQUENCE#, f.MEMBER`,
      {},
    )
    const seen = new Set()
    for (const row of result.rows || []) {
      const group = String(row.LOG_GROUP ?? '')
      if (!group || seen.has(group)) continue
      seen.add(group)
      onlineLogs.push({
        group: Number(row.LOG_GROUP) || 0,
        sequence: Number(row.LOG_SEQUENCE) || 0,
        status: String(row.STATUS || ''),
        name: String(row.MEMBER || ''),
      })
    }
    config.onlineLogs = onlineLogs.length
  } catch (err) {
    available = false
    reason = reason || `读取 V$LOG / V$LOGFILE 失败：${oracleMessage(err)}`
    hint = hint || '需要 SELECT ON V_$LOG / V_$LOGFILE 或 DBA 权限。'
  }

  // 归档日志（NOARCHIVELOG 时为空，不影响挖联机日志）
  let archivedLogs = []
  try {
    const result = await client.execute(
      `SELECT SEQUENCE# AS LOG_SEQUENCE, NAME,
              TO_CHAR(FIRST_TIME, 'YYYY-MM-DD HH24:MI:SS') AS FIRST_TS,
              TO_CHAR(NEXT_TIME, 'YYYY-MM-DD HH24:MI:SS') AS NEXT_TS, STATUS
         FROM V$ARCHIVED_LOG
        WHERE NAME IS NOT NULL
        ORDER BY SEQUENCE#`,
      {},
    )
    archivedLogs = (result.rows || []).map((row) => ({
      sequence: Number(row.LOG_SEQUENCE) || 0,
      name: String(row.NAME || ''),
      firstTime: row.FIRST_TS ? String(row.FIRST_TS) : '',
      nextTime: row.NEXT_TS ? String(row.NEXT_TS) : '',
      status: row.STATUS ? String(row.STATUS) : '',
    }))
    config.archivedLogs = archivedLogs.length
  } catch {
    // 归档视图读不到不影响联机日志回滚，静默降级
    config.archivedLogs = 0
  }

  // PDB 连接：开启补充日志要在 CDB$ROOT，挖日志/回滚要留在 PDB 里，两边别搞混
  const pdbName = config.container && config.container !== 'CDB$ROOT' ? config.container : ''
  const cdbName = config.cdbName || config.name || ''

  if (config.logMode === 'NOARCHIVELOG') {
    warnings.push(
      '当前实例是 NOARCHIVELOG：只能挖联机日志，日志切换/覆盖后就回滚不了；' +
        '要更长的时间窗请让 DBA 开启归档模式。',
    )
  }
  const supplementalOk = ['YES', 'IMPLICIT'].includes(
    String(config.supplementalLog || '').toUpperCase(),
  )
  if (!supplementalOk) {
    available = false
    reason = reason || `没有开启最小补充日志（SUPPLEMENTAL_LOG_DATA_MIN=${config.supplementalLog || 'NO'}）`
    if (pdbName) {
      hint =
        'LogMiner 至少需要最小补充日志，否则用户表的 DML 不会出现在 V$LOGMNR_CONTENTS 里。' +
        '在 DBShell 里点顶栏「新建查询」，把下面整段执行一次，再回本页点「刷新」。' +
        '需要 SYSDBA 或 DBA 公共用户（如 SYSTEM）。' +
        '如果提示权限不足（ORA-01031 等），改用 CDB 根服务另建一条连接' +
        `（服务名通常就是 CDB 名${cdbName ? `「${cdbName}」` : '，19c 一般是 ORCL'}），只执行第 2 步，或让 DBA 代跑。`
      setupSql = [
        '-- 在 DBShell 里：顶栏「新建查询」→ 粘贴整段 → Ctrl+Enter 执行',
        '-- 需要 SYSDBA / DBA 公共用户（SYSTEM 即可）；开启一次即可，CDB 级设置，会略微增加 redo',
        '',
        '-- 1) 当前会话临时切到 CDB 根容器（只影响这次执行，不改连接配置）',
        'ALTER SESSION SET CONTAINER = CDB$ROOT;',
        '',
        '-- 2) 开启最小补充日志',
        'ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;',
        '',
        `-- 3) 切回当前 PDB（LogMiner 回滚要在 ${pdbName} 里挖，别留在根容器）`,
        `ALTER SESSION SET CONTAINER = ${quoteIdent(pdbName)};`,
        '',
        '-- 可选（在 PDB 里执行）：只为个别表打开 ALL 列补充日志',
        '-- ALTER TABLE "SYSTEM"."你的表" ADD SUPPLEMENTAL LOG DATA (ALL) COLUMNS;',
      ].join('\n')
    } else {
      hint =
        'LogMiner 至少需要最小补充日志，否则用户表的 DML 不会出现在 V$LOGMNR_CONTENTS 里。' +
        '在 DBShell 里点顶栏「新建查询」执行下面这句（一次即可），再回本页点「刷新」。' +
        '需要 SYSDBA 或 DBA 权限（如 SYSTEM）。'
      setupSql = [
        '-- 在 DBShell 里：顶栏「新建查询」→ 执行（一次即可，CDB 级设置，会略微增加 redo）',
        'ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;',
        '',
        '-- 可选：只为个别表打开 ALL 列补充日志（在对应 PDB 里执行）',
        '-- ALTER TABLE "SYSTEM"."你的表" ADD SUPPLEMENTAL LOG DATA (ALL) COLUMNS;',
      ].join('\n')
    }
    warnings.push('SUPPLEMENTAL_LOG_DATA_MIN=' + (config.supplementalLog || 'NO'))
  }
  if (config.container && config.container !== 'CDB$ROOT' && config.cdbName) {
    warnings.push(
      `当前连接在 PDB ${config.container}：挖日志/回滚保持在这个 PDB 里（Per-PDB LogMiner，19c RU10+），` +
        'START_LOGMNR 会自动加日志，不需要 ADD_LOGFILE；' +
        '只有「开启补充日志」这一步需要在 CDB$ROOT 执行（如未开启，按下方提示切过去执行再切回来）。',
    )
  }

  return {
    available,
    source: 'logminer',
    label: 'Oracle LogMiner',
    reason: available ? '' : reason,
    hint: available ? '' : hint,
    setupSql: available ? '' : setupSql,
    config,
    onlineLogs,
    archivedLogs,
    warnings,
    logMode: config.logMode,
    container: config.container,
    defaults: { minutes: 10 },
    notes: [
      'LogMiner 读的是 redo，不是 UNDO；已提交的 INSERT / UPDATE / DELETE 都能生成 SQL_UNDO。',
      '需要最小补充日志（ALTER DATABASE ADD SUPPLEMENTAL LOG DATA，CDB$ROOT 执行一次），否则用户表 DML 挖不到。',
      'PDB 连接走 Per-PDB LogMiner（Oracle 19c RU10+），不需要 ADD_LOGFILE；CDB$ROOT 走传统方式加联机/归档日志。',
      'DDL、LOB/CLOB 内容、链式行等场景可能没有 SQL_UNDO，会单独提示。',
      'SQL_UNDO 的 WHERE 里可能带变更时的 ROWID；执行前请先核对。',
      '回滚窗口受联机日志（NOARCHIVELOG）或归档保留策略限制。',
    ],
  }
}

/** 自动回滚信息 */
export async function rollbackInfo(conn, database) {
  return withClient(conn, database, async (client) => {
    const info = await collectLogminerInfo(client, conn)
    // 日志文件数组只在 preview 内部用；info 接口只回数量，避免上千条归档日志把响应撑大
    return { ...info, onlineLogs: undefined, archivedLogs: undefined }
  })
}

/** 把 V$LOGMNR_CONTENTS 的行整理成可执行的逆向语句 */
export function planLogminerStatements(rows, { owner, tables }) {
  const wanted = new Set((tables || []).map((item) => String(item).trim().toUpperCase()).filter(Boolean))
  const warnings = []
  let unsupported = 0
  let binaryRows = 0
  const assembled = []
  let current = null

  for (const row of rows) {
    const csf = Number(row.CSF) === 1
    const redo = row.SQL_REDO == null ? '' : String(row.SQL_REDO)
    const undo = row.SQL_UNDO == null ? '' : String(row.SQL_UNDO)
    if (csf) {
      if (current) {
        current.redo += redo
        current.undo += undo
      } else {
        binaryRows += 1
      }
      continue
    }
    current = {
      scn: Number(row.SCN) || 0,
      when: row.TS ? String(row.TS) : '',
      op: String(row.OPERATION || '').toUpperCase(),
      owner: String(row.SEG_OWNER || ''),
      table: String(row.TABLE_NAME || row.SEG_NAME || ''),
      rowId: row.ROW_ID ? String(row.ROW_ID) : '',
      rsId: row.RS_ID ? String(row.RS_ID) : '',
      ssn: row.SSN == null ? '' : String(row.SSN),
      status: row.STATUS == null ? 0 : Number(row.STATUS),
      redo,
      undo,
    }
    assembled.push(current)
  }

  const statements = []
  for (let index = assembled.length - 1; index >= 0; index -= 1) {
    const event = assembled[index]
    if (event.status !== 0) continue
    if (wanted.size && !wanted.has(event.table.toUpperCase())) continue
    if (owner && event.owner && event.owner.toUpperCase() !== owner.toUpperCase()) continue
    const sql = event.undo.trim().replace(/;\s*$/, '').trim()
    if (!sql || /^Unsupported\b/i.test(sql) || /No SQL_UNDO/i.test(sql)) {
      unsupported += 1
      continue
    }
    const op = event.op === 'INSERT' ? 'delete' : event.op === 'DELETE' ? 'insert' : 'update'
    if (!['delete', 'insert', 'update'].includes(op)) continue
    statements.push({
      op,
      sql,
      table: event.table,
      database: event.owner,
      when: event.when || null,
      scn: event.scn,
      rowId: event.rowId || undefined,
    })
  }

  if (unsupported) {
    warnings.push(
      `${unsupported} 条变更没有可用的 SQL_UNDO（LOB / DDL / 不支持的数据类型或长标识符），已跳过。`,
    )
  }
  if (binaryRows) {
    warnings.push(`${binaryRows} 条 SQL 片段没有前导行（CSF 续行），已跳过。`)
  }
  return { statements, warnings }
}

/**
 * 自动回滚预览：在时间窗内挖掘 SQL_UNDO。
 *
 * 注意：LogMiner 是会话级的，同一个会话同时只能有一个 LogMiner 会话；
 * 结束时必须 END_LOGMNR，否则下一次 ADD_LOGFILE 会报错。
 */
export async function rollbackPreview(conn, database, { startTime, stopTime, tables = [] } = {}) {
  const start = startTime ? new Date(startTime) : new Date(Date.now() - 10 * 60 * 1000)
  const stop = stopTime ? new Date(stopTime) : new Date()
  if (Number.isNaN(start.getTime()) || Number.isNaN(stop.getTime())) {
    throw badRequest('回滚时间窗不合法')
  }
  if (start >= stop) throw badRequest('开始时间必须早于结束时间')

  return withClient(conn, database, async (client) => {
    const info = await collectLogminerInfo(client, conn)
    if (!info.available) return info
    const warnings = [...(info.warnings || [])]
    /**
     * PDB 连接走 Per-PDB LogMiner（19c RU10+）：不 ADD_LOGFILE、不切 CDB$ROOT，
     * START_LOGMNR 会按 STARTTIME/ENDTIME 自动加日志。
     * 非 PDB（CDB$ROOT 或普通单实例）才需要手动加联机/归档日志。
     */
    const isPdb = Boolean(info.container && info.container !== 'CDB$ROOT' && info.config?.cdbName)
    if (isPdb) {
      warnings.push(`使用 Per-PDB LogMiner（${info.container}），不需要 ADD_LOGFILE`)
    }

    const owner = ownerOf(conn, database)
    // 选日志：所有联机日志 + 时间范围覆盖到的归档日志（仅非 PDB 路径）
    const logs = []
    if (!isPdb) {
      logs.push(...info.onlineLogs)
      if (String(info.logMode).toUpperCase() === 'ARCHIVELOG') {
        const rangeLogs = info.archivedLogs
          .filter((log) => log.name)
          .filter((log) => !log.status || log.status === 'A')
          .filter((log) => {
            if (!log.firstTime && !log.nextTime) return true
            const first = log.firstTime ? new Date(log.firstTime.replace(' ', 'T')) : null
            const next = log.nextTime ? new Date(log.nextTime.replace(' ', 'T')) : null
            if (first && next) return next >= start && first <= stop
            if (first) return first <= stop
            if (next) return next >= start
            return true
          })
          .sort((a, b) => a.sequence - b.sequence)
          .map((log) => ({ sequence: log.sequence, name: log.name, group: 0, status: 'ARCHIVED' }))
        logs.push(...rangeLogs)
      }
    }

    const unique = []
    const seen = new Set()
    for (const log of logs) {
      if (!log.name || seen.has(log.name)) continue
      seen.add(log.name)
      unique.push(log)
    }
    if (!isPdb && !unique.length) {
      return {
        ...info,
        available: false,
        reason: '没有可挖的 redo 日志',
        hint: '需要可读的联机日志；开启归档后可以回溯更长的时间窗。',
        warnings,
      }
    }

    let added = 0
    try {
      if (!isPdb) {
        // 清掉可能残留的 LogMiner 会话（失败说明本来就没有）
        try {
          await client.execute(
            'BEGIN DBMS_LOGMNR.END_LOGMNR; EXCEPTION WHEN OTHERS THEN NULL; END;',
            {},
          )
        } catch {
          /* 忽略 */
        }

        for (const log of unique) {
          const options = added === 0 ? 'DBMS_LOGMNR.NEW' : 'DBMS_LOGMNR.ADDFILE'
          try {
            await client.execute(
              `BEGIN DBMS_LOGMNR.ADD_LOGFILE(LOGFILENAME => :p_path, OPTIONS => ${options}); END;`,
              { p_path: log.name },
            )
            added += 1
          } catch (err) {
            warnings.push(`添加日志 ${log.name} 失败：${oracleMessage(err)}`)
          }
        }
      }
      if (!isPdb && !added) {
        return {
          ...info,
          available: false,
          reason: '没有成功添加任何 redo 日志',
          hint: '确认数据库进程能读到日志路径，并且当前账号有 LOGMINING 权限。',
          warnings,
        }
      }

      try {
        await client.execute(
          `BEGIN
             DBMS_LOGMNR.START_LOGMNR(
               STARTTIME => :p_start,
               ENDTIME   => :p_stop,
               OPTIONS   => DBMS_LOGMNR.DICT_FROM_ONLINE_CATALOG
                          + DBMS_LOGMNR.COMMITTED_DATA_ONLY
                          + DBMS_LOGMNR.SKIP_CORRUPTION
             );
           END;`,
          { p_start: start, p_stop: stop },
        )
      } catch (err) {
        const message = String(err?.message || err)
        return {
          ...info,
          available: false,
          reason: `启动 LogMiner 失败：${oracleMessage(err)}`,
          hint: /ORA-01291/.test(message)
            ? '时间窗没有被已添加的 redo 日志覆盖：把更早的归档日志加进来，或者缩短时间窗。'
            : isPdb
              ? '确认已开启最小补充日志，PDB 版本支持 Per-PDB LogMiner（19c RU10+），并且时间窗在 redo 覆盖范围内。'
              : '确认账号有 LOGMINING 权限，并且联机/归档日志覆盖了时间窗。',
          warnings,
        }
      }

      let rows = []
      try {
        const result = await client.execute(
          `SELECT *
             FROM (
               SELECT SCN, TO_CHAR(TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS') AS TS,
                      XID, OPERATION, SEG_OWNER, SEG_NAME, TABLE_NAME, ROW_ID,
                      RS_ID, SSN, CSF, STATUS, SQL_REDO, SQL_UNDO
                 FROM V$LOGMNR_CONTENTS
                WHERE OPERATION IN ('INSERT', 'UPDATE', 'DELETE')
                  AND SEG_OWNER = :p_owner
                ORDER BY SCN, RS_ID, SSN
             )
            WHERE ROWNUM <= 5001`,
          { p_owner: owner },
          {
            fetchInfo: {
              SQL_REDO: { type: oracledb.STRING },
              SQL_UNDO: { type: oracledb.STRING },
            },
          },
        )
        rows = result.rows || []
      } catch (err) {
        return {
          ...info,
          available: false,
          reason: `读取 V$LOGMNR_CONTENTS 失败：${oracleMessage(err)}`,
          hint: '确认账号有 LOGMINING 权限，并且时间窗内有可读的 redo。',
          warnings,
        }
      }

      if (rows.length > 5000) {
        rows = rows.slice(0, 5000)
        warnings.push('时间窗内的行变更超过 5000 条，只生成前 5000 条；请缩小时间窗或指定表。')
      }

      const planned = planLogminerStatements(rows, { owner, tables })
      warnings.push(...planned.warnings)
      return {
        ...info,
        available: true,
        statements: planned.statements,
        summary: { events: rows.length, statements: planned.statements.length },
        range: { start: start.toISOString(), stop: stop.toISOString() },
        warnings: [...new Set(warnings)],
        message: planned.statements.length ? undefined : '该时间范围内没有可回滚的行变更',
      }
    } finally {
      try {
        await client.execute('BEGIN DBMS_LOGMNR.END_LOGMNR; END;', {})
      } catch {
        /* 没有活动的 LogMiner 会话时会报错，忽略 */
      }
    }
  })
}
