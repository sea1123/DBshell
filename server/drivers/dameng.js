import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DATA_DIR } from '../config.js'
import { resolveTarget } from '../tunnel.js'
import { toJsonValue } from '../sql/value.js'
import { runStatementsInTransaction } from '../sql/transaction.js'
import { badRequest, buildInsertColumns, buildWhere, requireKey, sameValue } from '../sql/row-edit.js'
import { alterTableSql, copyTableSql, createTableSql } from '../ddl.js'
import { CAPABILITY, moduleInstall, networkForm } from './meta.js'

/**
 * 达梦 DM8 驱动。
 *
 * 达梦官方 Node 驱动 `dmdb` 是纯 JS（协议实现），API 与 oracledb 基本一致；
 * 但它的 LICENSE **禁止随安装包二次分发**，所以这里只做「加载器」：
 *   - 驱动由用户自己放进 %DBSHELL_DATA%\drivers\dmdb
 *   - 或设置 DBSHELL_DMDB_PATH 指向 dmdb 的目录 / index.js
 * 没装驱动时类型选择页显示「需安装驱动」，不会把 dmdb 打进安装包。
 */
export const DRIVERS_DIR = path.join(DATA_DIR, 'drivers')
export const DMDB_DIR = path.join(DRIVERS_DIR, 'dmdb')
try {
  fs.mkdirSync(DRIVERS_DIR, { recursive: true })
} catch {
  /* 数据目录不可写时仍然可以启动，只是驱动管理里打不开目录 */
}

export const meta = {
  id: 'dameng',
  label: '达梦 DM8',
  defaultPort: 5236,
  defaultUser: 'SYSDBA',
  quote: '"',
  /** 达梦没有「数据库」层级，listDatabases 返回的是用户 / 模式 */
  databaseNoun: '模式',
  form: networkForm({
    databaseLabel: '模式（可选）',
    databasePlaceholder: '留空则用登录用户同名模式',
  }),
  capabilities: [
    CAPABILITY.QUERY, CAPABILITY.BROWSE, CAPABILITY.EDIT, CAPABILITY.DDL, CAPABILITY.INDEX,
    CAPABILITY.DIAGNOSE, CAPABILITY.ROLLBACK, CAPABILITY.USERS, CAPABILITY.EXPORT,
    // 达梦的模式可以单独 CREATE SCHEMA / DROP SCHEMA（不需要先建同名用户）
    CAPABILITY.CREATE_DATABASE, CAPABILITY.DROP_DATABASE,
  ],
  install: {
    ...moduleInstall(
      'dmdb',
      `把达梦官方 Node 驱动 dmdb 放到 ${DMDB_DIR}（或设置 DBSHELL_DMDB_PATH 指向它）后重启 DBShell`,
    ),
    path: DRIVERS_DIR,
  },
}

const require = createRequire(import.meta.url)
let dmdbModule = null
let dmdbPath = null
let resolved = false

/** 找 dmdb：环境变量 > 数据目录 drivers/dmdb > 数据目录 drivers/node_modules/dmdb > 本地 node_modules */
export function resolveDmdbPath() {
  if (resolved) return dmdbPath
  resolved = true
  const candidates = [
    process.env.DBSHELL_DMDB_PATH,
    DMDB_DIR,
    path.join(DATA_DIR, 'drivers', 'node_modules', 'dmdb'),
    'dmdb',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      const full = String(candidate)
      if (fs.existsSync(full)) {
        const stat = fs.statSync(full)
        if (stat.isDirectory()) {
          dmdbPath = require.resolve(full)
        } else {
          dmdbPath = require.resolve(full)
        }
      } else {
        dmdbPath = require.resolve(full)
      }
      if (dmdbPath) return dmdbPath
    } catch {
      /* 继续找下一个 */
    }
  }
  dmdbPath = null
  return dmdbPath
}

export function isAvailable() {
  return Boolean(resolveDmdbPath())
}

/**
 * 安装/卸载驱动后调用：清掉路径与模块引用，下次 isAvailable / getDmdb 重新查找。
 * 注意：createRequire 的 require 没有 cache 属性，这里不动 Node 的模块缓存；
 * 如果是在同一进程里「替换已加载过的 dmdb」，需要重启服务才能用上新代码。
 */
export function resetLoader() {
  dmdbModule = null
  dmdbPath = null
  resolved = false
}

function getDmdb() {
  if (dmdbModule) return dmdbModule
  const target = resolveDmdbPath()
  if (!target) {
    throw new Error(meta.install.hint)
  }
  const loaded = require(target)
  dmdbModule = loaded?.default || loaded
  if (!dmdbModule || typeof dmdbModule.getConnection !== 'function') {
    throw new Error('dmdb 驱动格式不正确（缺少 getConnection）')
  }
  return dmdbModule
}

const pools = new Map()
/** 同一个连接并发请求时只建一次池：dmdb 的池别名是全局的，重复 createPool 会报 [20006] */
const creating = new Map()
let poolSeq = 0

function connectString(conn, target) {
  return `${target.host}:${target.port}`
}

async function getPool(conn) {
  const key = String(conn.id)
  const existing = pools.get(key)
  if (existing) return existing
  if (creating.has(key)) return creating.get(key)

  const pending = (async () => {
    const dmdb = getDmdb()
    const target = await resolveTarget(conn)
    const pool = await dmdb.createPool({
      user: conn.user,
      password: conn.password || '',
      // createPool 只认完整 URL：dm://user:password@host:port
      connectString: `dm://${encodeURIComponent(conn.user)}:${encodeURIComponent(conn.password || '')}@${target.host}:${target.port}`,
      // 默认别名是全局的 'default'，多连接会互相冲突；用连接 id + 序号保证唯一
      // （clearCaches 是异步关池，序号递增可以避免旧池还没注销时重名）
      poolAlias: `dbshell_${key.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}_${(poolSeq += 1)}`,
      poolMin: 0,
      poolMax: 5,
      poolTimeout: 60,
      queueTimeout: 10000,
    })
    pools.set(key, pool)
    return pool
  })()

  creating.set(key, pending)
  try {
    return await pending
  } finally {
    creating.delete(key)
  }
}

function clearCaches() {
  const entries = [...pools.values()]
  pools.clear()
  for (const pool of entries) {
    try {
      void Promise.resolve(pool.close(0)).catch(() => {})
    } catch {
      /* 忽略 */
    }
  }
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

/** 达梦的用户密码和 Oracle 一样不是字符串字面量，必须按 quoted identifier 语法写在双引号中 */
function quotePassword(password) {
  return quoteIdent(password)
}

function ownerOf(conn, database) {
  const schema = String(database || '').trim()
  // 模式名保留大小写：达梦默认大小写敏感，test / TEST 可能是两个不同的模式
  if (schema) return schema
  return String(conn.user || '').trim().toUpperCase()
}

const SYSTEM_SCHEMAS = new Set(['SYS', 'SYSDBA', 'SYSSSO', 'SYSAUDITOR', 'SYSJOB', 'CTISYS', 'SYSTEM'])

function leadingKeyword(sql) {
  const text = String(sql || '')
  const match = /^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/)|\s)*([A-Za-z]+)/.exec(text)
  return match ? match[1].toUpperCase() : 'SQL'
}

function asError(err) {
  const wrapped = err instanceof Error ? err : new Error(String(err))
  return wrapped
}

async function objectQuery(connection, sql, binds = {}) {
  const dmdb = getDmdb()
  const result = await connection.execute(sql, binds, { outFormat: dmdb.OUT_FORMAT_OBJECT })
  return result.rows || []
}

/* ---------------- 连接 ---------------- */

async function test(conn) {
  const started = performance.now()
  const dmdb = getDmdb()
  const target = await resolveTarget(conn)
  let connection = null
  try {
    connection = await dmdb.getConnection({
      user: conn.user,
      password: conn.password || '',
      connectString: connectString(conn, target),
    })
    const result = await connection.execute(
      'SELECT USER AS user_name FROM dual',
      {},
      { outFormat: dmdb.OUT_FORMAT_OBJECT },
    )
    const row = result.rows?.[0] || {}
    let version = ''
    try {
      const versionResult = await connection.execute(
        'SELECT banner FROM v$version WHERE ROWNUM = 1',
        {},
        { outFormat: dmdb.OUT_FORMAT_OBJECT },
      )
      version = String(versionResult.rows?.[0]?.BANNER || '')
    } catch {
      /* 版本拿不到不影响连接 */
    }
    return {
      ok: true,
      elapsedMs: Math.round(performance.now() - started),
      serverVersion: version ? version.split('\n')[0] : '达梦 DM8',
      currentUser: row.USER_NAME ? String(row.USER_NAME) : undefined,
    }
  } catch (err) {
    throw asError(err)
  } finally {
    if (connection) {
      try {
        await connection.close()
      } catch {
        /* 忽略 */
      }
    }
  }
}

async function serverVersion(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    try {
      const result = await objectQuery(connection, 'SELECT banner FROM v$version WHERE ROWNUM = 1')
      return result[0]?.BANNER ? String(result[0].BANNER).split('\n')[0] : null
    } catch {
      return 'DM8'
    }
  } finally {
    await connection.close()
  }
}

async function listDatabases(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    // 达梦的「第二层」是模式（schema），不是用户：一个用户可以有多个模式，也有用户之外的模式
    // （例如 SYSDBA 下的 test / SALES / PERSON）。模式对象在 ALL_OBJECTS 里 OBJECT_TYPE='SCH'，
    // 名字按原始大小写返回，不能再 toUpperCase。
    let names = []
    try {
      const rows = await objectQuery(
        connection,
        `SELECT object_name FROM all_objects WHERE object_type = 'SCH' ORDER BY object_name`,
      )
      names = rows.map((row) => String(row.OBJECT_NAME || '')).filter(Boolean)
    } catch {
      names = []
    }
    if (!names.length) {
      // 权限不足时的兜底：至少列出用户（旧行为）
      const rows = await objectQuery(connection, 'SELECT username FROM all_users ORDER BY username')
      names = rows.map((row) => String(row.USERNAME || '')).filter(Boolean)
    }
    return names.map((name) => ({
      name,
      system: SYSTEM_SCHEMAS.has(name.toUpperCase()),
    }))
  } finally {
    await connection.close()
  }
}

/** 新建模式：CREATE SCHEMA ... AUTHORIZATION <已有用户>，默认所属用户是当前登录用户 */
async function createDatabase(conn, { name, owner } = {}) {
  const schema = String(name || '').trim()
  if (!schema) throw badRequest('模式名不能为空')
  if (schema.length > 128) throw badRequest('模式名不能超过 128 个字符')
  const schemaOwner = String(owner || conn.user || '').trim()
  if (!schemaOwner) throw badRequest('所属用户不能为空')
  const sql = `CREATE SCHEMA ${quoteIdent(schema)} AUTHORIZATION ${quoteIdent(schemaOwner)}`
  await withClient(conn, null, async (client) => {
    await client.execute(sql, {})
  })
  clearCaches()
  return { sql }
}

/** 删除模式：CASCADE 连同模式里的对象一起删；系统模式禁止删除，前端要求输入完整模式名确认 */
async function dropDatabase(conn, { name, confirmName } = {}) {
  const schema = String(name || '').trim()
  if (!schema) throw badRequest('模式名不能为空')
  if (SYSTEM_SCHEMAS.has(schema.toUpperCase())) throw badRequest(`不允许删除系统模式：${schema}`)
  if (String(confirmName ?? '') !== schema) throw badRequest('删除模式需要二次确认：请输入完整模式名')
  const sql = `DROP SCHEMA ${quoteIdent(schema)} CASCADE`
  await withClient(conn, null, async (client) => {
    await client.execute(sql, {})
  })
  clearCaches()
  return { sql }
}

/* ---------------- 表 / 列 ---------------- */

async function listTables(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await objectQuery(
      connection,
      `SELECT t.owner, t.table_name, 'table' AS object_type, t.num_rows, t.blocks,
              (SELECT COUNT(*) FROM all_tab_columns c
                WHERE c.owner = t.owner AND c.table_name = t.table_name) AS column_count,
              tc.comments
         FROM all_tables t
         LEFT JOIN all_tab_comments tc
           ON tc.owner = t.owner AND tc.table_name = t.table_name AND tc.table_type = 'TABLE'
        WHERE t.owner = :p_owner AND t.table_name NOT LIKE '##%'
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
      engine: 'DM8',
    }))
  } finally {
    await connection.close()
  }
}

function formatDmType(row) {
  const type = String(row.DATA_TYPE || '')
  const length = Number(row.DATA_LENGTH || 0)
  if (['VARCHAR', 'VARCHAR2', 'CHAR', 'NCHAR', 'NVARCHAR', 'RAW'].includes(type.toUpperCase())) {
    return length > 0 ? `${type}(${length})` : type
  }
  if (type.toUpperCase() === 'NUMBER' && row.DATA_PRECISION != null) {
    const scale = row.DATA_SCALE == null ? 0 : Number(row.DATA_SCALE)
    return scale > 0 ? `${type}(${Number(row.DATA_PRECISION)},${scale})` : `${type}(${Number(row.DATA_PRECISION)})`
  }
  return type
}

async function listColumns(conn, database, schema, table) {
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
  const binds = { p_owner: owner, p_table: String(table) }
  const columnSql = (commentView) => `SELECT c.column_name, c.data_type, c.data_length, c.data_precision, c.data_scale,
            c.nullable, c.data_default, cc.comments,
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
       LEFT JOIN ${commentView} cc
         ON cc.owner = c.owner AND cc.table_name = c.table_name AND cc.column_name = c.column_name
      WHERE c.owner = :p_owner AND c.table_name = :p_table
      ORDER BY c.column_id`
  /*
   * 达梦的 ALL_COL_COMMENTS 在 SYSDBA 连接下会把 OWNER 错记成 SYSDBA（真库已复现），
   * 按 owner 关联就查不到列注释；DBA_COL_COMMENTS 的 OWNER 是正确的，权限不足时再回退 ALL。
   */
  let rows
  try {
    rows = await objectQuery(connection, columnSql('dba_col_comments'), binds)
  } catch {
    rows = await objectQuery(connection, columnSql('all_col_comments'), binds)
  }
  return rows.map((row) => ({
    name: String(row.COLUMN_NAME),
    dataType: formatDmType(row),
    nullable: String(row.NULLABLE) === 'Y',
    default: row.DATA_DEFAULT == null ? null : String(row.DATA_DEFAULT).trim(),
    key: row.COLUMN_KEY ? String(row.COLUMN_KEY) : undefined,
    comment: row.COMMENTS ? String(row.COMMENTS) : undefined,
  }))
}

async function listIndexes(connection, owner, table) {
  const rows = await objectQuery(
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

async function tableChildren(conn, database, schema, table) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, schema || database)
  try {
    const columns = await listColumns(conn, database, owner, table)
    const indexes = await listIndexes(connection, owner, table)
    const foreignKeys = []
    const constraints = []
    for (const index of indexes) {
      if (index.primary) constraints.push({ name: index.name, type: '主键', columns: index.columns })
      else if (index.unique) constraints.push({ name: index.name, type: '唯一', columns: index.columns })
    }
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

async function describeTable(conn, database, schema, table) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, schema || database)
  try {
    const rows = await objectQuery(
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
    const info = rows[0]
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
        engine: 'DM8',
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

async function searchObjects(conn, database, keyword, limit = 200) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const like = `%${keyword}%`
    const bind = { p_owner: owner, p_like: like }
    // 列注释和表结构页一样：DBA_COL_COMMENTS 的 owner 才正确，权限不足再回退 ALL
    const searchSql = (commentView) => `SELECT 'table' AS kind, t.owner, t.table_name, NULL AS column_name,
              tc.comments AS comments, NULL AS data_type
         FROM all_tables t
         LEFT JOIN all_tab_comments tc
           ON tc.owner = t.owner AND tc.table_name = t.table_name
        WHERE t.owner = :p_owner AND (t.table_name LIKE :p_like OR tc.comments LIKE :p_like)
        UNION ALL
       SELECT 'column', c.owner, c.table_name, c.column_name, cc.comments, c.data_type
         FROM all_tab_columns c
         LEFT JOIN ${commentView} cc
           ON cc.owner = c.owner AND cc.table_name = c.table_name AND cc.column_name = c.column_name
        WHERE c.owner = :p_owner AND (c.column_name LIKE :p_like OR cc.comments LIKE :p_like)`
    let rows
    try {
      rows = await objectQuery(connection, searchSql('dba_col_comments'), bind)
    } catch {
      rows = await objectQuery(connection, searchSql('all_col_comments'), bind)
    }
    return rows.slice(0, Math.min(Math.max(Number(limit) || 200, 1), 500)).map((row) => ({
      kind: String(row.KIND),
      schema: String(row.OWNER),
      table: String(row.TABLE_NAME),
      column: row.COLUMN_NAME == null ? undefined : String(row.COLUMN_NAME),
      comment: row.COMMENTS ? String(row.COMMENTS) : undefined,
      sub: row.DATA_TYPE == null ? undefined : String(row.DATA_TYPE),
    }))
  } finally {
    await connection.close()
  }
}

async function listRoutines(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await objectQuery(
      connection,
      `SELECT owner, object_name, object_type
         FROM all_objects
        WHERE owner = :p_owner AND object_type IN ('PROCEDURE', 'FUNCTION')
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

async function listTriggers(conn, database) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const owner = ownerOf(conn, database)
  try {
    const rows = await objectQuery(
      connection,
      `SELECT owner, trigger_name, table_name, triggering_type, triggering_event
         FROM all_triggers
        WHERE owner = :p_owner
        ORDER BY table_name, trigger_name`,
      { p_owner: owner },
    )
    return rows.map((row) => ({
      schema: String(row.OWNER),
      name: String(row.TRIGGER_NAME),
      table: String(row.TABLE_NAME),
      timing: String(row.TRIGGERING_TYPE || '').replace(' EACH ROW', ''),
      event: row.TRIGGERING_EVENT ? String(row.TRIGGERING_EVENT) : undefined,
    }))
  } finally {
    await connection.close()
  }
}

/* ---------------- 查询 ---------------- */

async function withClient(conn, database, fn) {
  const dmdb = getDmdb()
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const session = { discard: false }
  const client = {
    connection,
    inTransaction: false,
    async query(sql) {
      const command = leadingKeyword(sql)
      if (command === 'BEGIN' || command === 'START') {
        client.inTransaction = true
        return
      }
      if (command === 'COMMIT' || command === 'END') {
        if (client.inTransaction) await connection.commit()
        client.inTransaction = false
        return
      }
      if (command === 'ROLLBACK') {
        if (client.inTransaction) await connection.rollback()
        client.inTransaction = false
        return
      }
      return connection.execute(String(sql), {}, {
        outFormat: dmdb.OUT_FORMAT_OBJECT,
        autoCommit: !client.inTransaction,
      })
    },
    async execute(sql, binds = {}, options = {}) {
      return connection.execute(String(sql), binds, {
        outFormat: dmdb.OUT_FORMAT_OBJECT,
        autoCommit: !client.inTransaction,
        ...options,
      })
    },
  }

  try {
    const schema = ownerOf(conn, database)
    if (schema) {
      try {
        await connection.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${quoteIdent(schema)}`)
      } catch {
        try {
          await connection.execute(`SET SCHEMA ${quoteIdent(schema)}`)
        } catch {
          /* 切模式失败不阻断查询，未带模式名的 SQL 仍按登录用户解析 */
        }
      }
    }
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

/** dmdb 的 metaData 有时只给列名（没有 dbTypeName），从值回退推断一个可读类型 */
function inferValueType(rows, name) {
  for (const row of rows) {
    const value = row?.[name]
    if (value == null) continue
    if (value instanceof Date) return 'DATE'
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return 'BLOB'
    if (typeof value === 'number') return Number.isInteger(value) ? 'INT' : 'NUMBER'
    if (typeof value === 'boolean') return 'BOOLEAN'
    if (typeof value === 'string') return 'VARCHAR'
  }
  return 'UNKNOWN'
}

async function runStatement(client, sql, { rowLimit = 0, target, database } = {}) {
  try {
    // 不传 extendedMetaData 时 dmdb 的 metaData 只有列名（没有 dbTypeName），
    // 空结果集没有行可推断类型，表头就会显示 UNKNOWN。
    const result = await client.execute(sql, {}, {
      maxRows: rowLimit > 0 ? rowLimit : 0,
      extendedMetaData: true,
    })
    const metaData = result.metaData || []
    if (metaData.length > 0) {
      const rawRows = result.rows || []
      /*
       * 表 / 视图数据页会带 target：用表结构元数据把结果列的类型（含长度 / 精度）和注释补全，
       * 空表、视图、无主键只读表也能在表头显示列类型和注释。任意 SQL 没有 target，退回到
       * extendedMetaData 的类型名。
       */
      let targetColumns = null
      const targetOwner = String(target?.schema || database || '').trim()
      if (target?.table && targetOwner && client.connection) {
        try {
          targetColumns = await fetchColumns(client.connection, targetOwner, target.table)
        } catch {
          targetColumns = null
        }
      }
      const preciseByName = new Map((targetColumns || []).map((column) => [column.name, column]))
      const columns = metaData.map((meta) => {
        const name = String(meta.name)
        const precise = preciseByName.get(name)
        const type = precise?.dataType
          ? String(precise.dataType).toUpperCase()
          : meta.dbTypeName
            ? String(meta.dbTypeName).toUpperCase()
            : inferValueType(rawRows, name)
        const column = { name, type }
        if (precise?.comment) column.comment = String(precise.comment)
        return column
      })
      const rows = rawRows.map((row) =>
        columns.map((column) => toJsonValue(row?.[column.name])),
      )
      return {
        kind: 'rows',
        command: leadingKeyword(sql),
        columns,
        rows,
        rowCount: rows.length,
        edit: await safeEditContext(client, database, target, targetColumns),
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
 * 达梦的 withClient 同样把 BEGIN / COMMIT / ROLLBACK 映射到 connection。
 */
async function runTransaction(conn, database, statements) {
  return withClient(conn, database, (client) => runStatementsInTransaction(client, statements, { label: '回滚' }))
}

async function streamRows(conn, database, sql, { onFields, onBatch, limit = 0 } = {}) {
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

/** 达梦用命名绑定 :p1 / :p2（dmdb 既有代码全用命名绑定） */
function dmPlaceholder(index) {
  return `:p${index}`
}

function bindObject(values, start = 1) {
  const binds = {}
  values.forEach((value, index) => {
    binds[`p${start + index}`] = value === undefined ? null : value
  })
  return binds
}

function tableRef(owner, table) {
  return `${quoteIdent(owner)}.${quoteIdent(table)}`
}

async function tableKind(connection, owner, table) {
  const rows = await objectQuery(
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
  const rows = await objectQuery(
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
async function resolveEditContext(connection, owner, table, preloadedColumns = null) {
  if ((await tableKind(connection, owner, table)) !== 'table') return null
  const primaryKey = await primaryKeyColumns(connection, owner, table)
  const columns = preloadedColumns || await fetchColumns(connection, owner, table)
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
async function safeEditContext(client, database, target, preloadedColumns = null) {
  if (!target || !target.table || !client?.connection) return null
  try {
    const owner = String(target.schema || database || '').trim()
    if (!owner) return null
    return await resolveEditContext(client.connection, owner, target.table, preloadedColumns)
  } catch {
    return null
  }
}

/** 写操作前的目标校验：必须是基础表，且涉及的列都真实存在 */
async function validateTarget(connection, owner, table, items) {
  if (!owner) throw badRequest('缺少模式名')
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

/**
 * 改一行里的若干列。
 * expected 里是要保持不变的旧值（乐观锁）：只有旧值仍然匹配才会更新。
 */
async function updateRow(conn, database, { schema, table, key, changes, expected = [] }) {
  requireKey(key, '修改')
  if (!Array.isArray(changes) || changes.length === 0) throw badRequest('没有要修改的列')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, [...key, ...changes, ...expected])

    const setParts = changes.map((item, index) => `${quoteIdent(item.column)} = ${dmPlaceholder(index + 1)}`)
    const { clause, params } = buildWhere(key, expected, {
      quote: quoteIdent,
      placeholder: dmPlaceholder,
      start: changes.length + 1,
    })
    const ref = tableRef(owner, table)
    // 达梦兼容 Oracle 的 ROWID，用子查询限定最多一行
    const sql =
      `UPDATE ${ref} SET ${setParts.join(', ')} ` +
      `WHERE ROWID IN (SELECT ROWID FROM ${ref} WHERE ${clause} AND ROWNUM = 1)`
    const binds = bindObject([...changes.map((item) => item.value), ...params])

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
    placeholder: dmPlaceholder,
  })
  const selectColumns = expected.length
    ? expected.map((item) => quoteIdent(item.column)).join(', ')
    : '1 AS ok'
  const rows = await objectQuery(
    connection,
    `SELECT ${selectColumns} FROM ${tableRef(owner, table)} WHERE ${clause} AND ROWNUM = 1`,
    bindObject(params),
  )
  const row = rows[0]
  if (!row) return { reason: 'missing' }
  if (!expected.length) return { reason: 'unchanged' }
  const stillMatches = expected.every((item) => sameValue(item.value, row[item.column]))
  return { reason: stillMatches ? 'unchanged' : 'changed' }
}

/** 删行：keys 是「主键组」的数组，支持一次删多行 */
async function deleteRows(conn, database, { schema, table, keys }) {
  if (!Array.isArray(keys) || keys.length === 0) throw badRequest('没有要删除的行')
  for (const key of keys) requireKey(key, '删除')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, keys.flat())

    let deletedRows = 0
    for (const key of keys) {
      const { clause, params } = buildWhere(key, [], {
        quote: quoteIdent,
        placeholder: dmPlaceholder,
      })
      const ref = tableRef(owner, table)
      const result = await client.execute(
        `DELETE FROM ${ref} WHERE ROWID IN (SELECT ROWID FROM ${ref} WHERE ${clause} AND ROWNUM = 1)`,
        bindObject(params),
      )
      deletedRows += Number(result.rowsAffected || 0)
    }
    return { deletedRows }
  })
}

/** 插行：values 是 [{column, value}] */
async function insertRow(conn, database, { schema, table, values }) {
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')

  return withClient(conn, database, async (client) => {
    const owner = ownerOf(conn, schema || database)
    await validateTarget(client.connection, owner, table, values)
    const { columns, marks, params } = buildInsertColumns(values, {
      quote: quoteIdent,
      placeholder: dmPlaceholder,
    })
    const result = await client.execute(
      `INSERT INTO ${tableRef(owner, table)} (${columns}) VALUES (${marks})`,
      bindObject(params),
    )
    return { affectedRows: Number(result.rowsAffected || 1) }
  })
}

/* ---------------- 建表 / 改表 / 复制 / 清空 / 对象定义 ---------------- */

async function buildDdl(conn, database, spec) {
  const owner = ownerOf(conn, spec.schema || database)
  if (spec.mode === 'create') {
    return createTableSql({ ...spec, schema: owner }, 'dameng')
  }
  const columns = await listColumns(conn, database, owner, spec.table)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const rows = await objectQuery(
      connection,
      `SELECT comments FROM all_tab_comments
        WHERE owner = :p_owner AND table_name = :p_table AND table_type = 'TABLE'`,
      { p_owner: owner, p_table: String(spec.table) },
    )
    return alterTableSql(
      { ...spec, schema: owner, currentComment: rows?.[0]?.COMMENTS || '' },
      columns,
      'dameng',
    )
  } finally {
    await connection.close()
  }
}

async function executeDdl(conn, database, statements) {
  return withClient(conn, database, async (client) => {
    for (const sql of statements) await client.execute(String(sql), {})
  })
}

async function copyTable(conn, database, spec) {
  const statements = copyTableSql({ ...spec, schema: ownerOf(conn, spec.schema || database) }, 'dameng')
  await executeDdl(conn, database, statements)
  return { statements }
}

async function truncateTable(conn, database, { schema, table }) {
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
async function describeObject(conn, database, { type, schema, name }) {
  const owner = ownerOf(conn, schema || database)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    if (type === 'view') {
      const rows = await objectQuery(
        connection,
        `SELECT text FROM all_views WHERE owner = :p_owner AND view_name = :p_name`,
        { p_owner: owner, p_name: String(name) },
      )
      const text = rows?.[0]?.TEXT ? String(rows[0].TEXT) : null
      return { sql: text ? `CREATE OR REPLACE VIEW ${tableRef(owner, name)} AS\n${text}` : null }
    }

    if (type === 'routine' || type === 'trigger') {
      const rows = await objectQuery(
        connection,
        `SELECT text FROM all_source WHERE owner = :p_owner AND name = :p_name ORDER BY line`,
        { p_owner: owner, p_name: String(name) },
      )
      const rawSql = rows.length ? rows.map((row) => String(row.TEXT || '')).join('') : null
      // ALL_SOURCE 里存的是「PROCEDURE p AS ...」/「TRIGGER t ...」，导出时要补 CREATE OR REPLACE
      const sql = rawSql && !/^\s*CREATE\b/i.test(rawSql) ? `CREATE OR REPLACE ${rawSql}` : rawSql
      let routineType
      if (type === 'routine') {
        const kinds = await objectQuery(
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

async function dropObject(conn, database, { type, schema, name, routineType }) {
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
async function tableIndexes(conn, database, schema, table) {
  const owner = ownerOf(conn, schema || database)
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    const rows = await objectQuery(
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
async function applyIndexChanges(conn, database, schema, table, changes, { dryRun = false } = {}) {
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

/** 交给 index.js 注册进外部驱动表；没装 dmdb 时不会被调用 */
export function createDriver() {
  return {
    meta,
    test,
    serverVersion,
    listDatabases,
    createDatabase,
    dropDatabase,
    listTables,
    listColumns,
    describeTable,
    tableChildren,
    searchObjects,
    listRoutines,
    listTriggers,
    withClient,
    runStatement,
    runTransaction,
    streamRows,
    clearCaches,
    updateRow,
    insertRow,
    deleteRows,
    buildDdl,
    executeDdl,
    copyTable,
    truncateTable,
    describeObject,
    dropObject,
    tableIndexes,
    applyIndexChanges,
    explain,
    slowQueries,
    locks,
    killSession,
    rollbackInfo,
    rollbackPreview,
    listUsers,
    getUserGrants,
    buildUserSql,
    createUser,
    updateUser,
    dropUser,
  }
}

/* ---------------- 诊断：执行计划 ---------------- */

/** 执行计划：达梦的语法是 EXPLAIN FOR <sql>（只解释不执行） */
async function explain(conn, database, sql) {
  const text = String(sql).trim().replace(/;\s*$/, '')
  return withClient(conn, database, async (client) => {
    let result
    try {
      // 不带 FOR 会报「执行未准备SQL语句」（-2002）
      result = await client.execute(`EXPLAIN FOR ${text}`, {})
    } catch (err) {
      return { available: false, reason: `无法获取执行计划：${err?.message || err}` }
    }
    const rows = result.rows || []
    // 达梦返回 PLAN_ID / PLAN_NAME / CREATE_TIME / LEVEL_ID ...，按行拼成可读文本
    const lines = rows.map((row) => {
      const values = Object.values(row || {})
      return String(values.length ? values.join(' ') : '')
    }).filter(Boolean)
    if (!lines.length) return { available: false, reason: '执行计划为空' }

    const scan = []
    const warnings = []
    for (const line of lines) {
      const full = line.match(/FULL (?:TABLE )?SCAN\s+(\S+)/i) || line.match(/TABLE SCAN\s+(\S+)/i)
      if (full) {
        scan.push({ table: full[1], accessType: 'FULL SCAN', key: null })
        warnings.push(`表 ${full[1]} 走的是全表扫描`)
      }
      const index = line.match(/INDEX SCAN\s+(\S+)/i)
      if (index) scan.push({ table: '', accessType: 'INDEX SCAN', key: index[1] })
    }
    return { available: true, format: 'text', text: lines, scan, warnings: [...new Set(warnings)] }
  })
}

/* ---------------- 诊断：慢 SQL / 锁与事务 / 会话 ---------------- */

/** 慢 SQL：达梦的 V$LONG_EXEC_SQLS（长执行 SQL，EXEC_TIME 单位毫秒） */
async function slowQueries(conn, database) {
  return withClient(conn, database, async (client) => {
    try {
      const raw = String(database || '').trim()
      const wanted = raw ? ownerOf(conn, raw).toUpperCase() : ''
      const schemaBySession = new Map()
      try {
        const sessionResult = await client.execute('SELECT SESS_ID, CURR_SCH FROM V$SESSIONS', {})
        for (const row of sessionResult.rows || []) {
          schemaBySession.set(String(row.SESS_ID), String(row.CURR_SCH || '').toUpperCase())
        }
      } catch {
        /* 读不到会话模式时仍可展示慢 SQL，只是没法按库筛选 */
      }
      const result = await client.execute(
        `SELECT * FROM (
           SELECT SESS_ID, SQL_ID, SQL_TEXT, EXEC_TIME, FINISH_TIME, N_RUNS
             FROM V$LONG_EXEC_SQLS
            ORDER BY EXEC_TIME DESC
         ) WHERE ROWNUM <= 200`,
        {},
      )
      const allItems = (result.rows || []).map((row) => ({
        startTime: row.FINISH_TIME ? String(row.FINISH_TIME) : null,
        queryTime: Number(row.EXEC_TIME || 0) / 1000,
        lockTime: 0,
        rowsSent: 0,
        rowsExamined: 0,
        database: schemaBySession.get(String(row.SESS_ID)) || '',
        sql: String(row.SQL_TEXT || '').trim(),
        executions: Number(row.N_RUNS || 0),
        sqlId: row.SQL_ID ? String(row.SQL_ID) : '',
      }))
      const items = wanted && schemaBySession.size
        ? allItems.filter((item) => item.database === wanted)
        : allItems
      return {
        available: true,
        items,
        config: { source: 'v$long_exec_sqls', note: '来自达梦长执行 SQL 视图，按耗时倒序' },
      }
    } catch (err) {
      return {
        available: false,
        reason: `读取 V$LONG_EXEC_SQLS 失败：${err?.message || err}`,
        hint: '需要查询动态性能视图的权限（SYSDBA 或 DBA 角色）',
      }
    }
  })
}

/** 锁与事务：V$SESSIONS / V$TRX / V$TRXWAIT（达梦的视图名与 Oracle 不同） */
async function locks(conn, database) {
  return withClient(conn, database, async (client) => {
    const notes = []
    let transactions = []
    let sessions = []
    let waits = []

    try {
      const result = await client.execute(
        `SELECT SESS_ID, USER_NAME, STATE, CURR_SCH, CLNT_HOST, APPNAME, SQL_ID, SQL_TEXT
           FROM V$SESSIONS
          ORDER BY SESS_ID`,
        {},
      )
      sessions = (result.rows || []).map((row) => ({
        id: Number(row.SESS_ID) || 0,
        user: String(row.USER_NAME || ''),
        host: String(row.CLNT_HOST || ''),
        database: String(row.CURR_SCH || ''),
        command: String(row.STATE || ''),
        seconds: 0,
        state: String(row.STATE || ''),
        sql: String(row.SQL_TEXT || '').slice(0, 300),
      }))
    } catch (err) {
      notes.push(`读不到会话列表（${err.message}）`)
    }

    try {
      const result = await client.execute(
        `SELECT ID, STATUS, SESS_ID, START_TIME, LOCK_CNT, INS_CNT, DEL_CNT, UPD_CNT
           FROM V$TRX
          ORDER BY ID`,
        {},
      )
      transactions = (result.rows || []).map((row) => ({
        trxId: String(row.ID ?? ''),
        state: String(row.STATUS || ''),
        started: row.START_TIME ? String(row.START_TIME) : null,
        seconds: 0,
        sessionId: Number(row.SESS_ID) || 0,
        rowsLocked: Number(row.LOCK_CNT) || 0,
        rowsModified: (Number(row.INS_CNT) || 0) + (Number(row.UPD_CNT) || 0) + (Number(row.DEL_CNT) || 0),
        sql: '',
        isolation: '',
      }))
    } catch (err) {
      notes.push(`读不到活动事务（${err.message}）`)
    }

    try {
      const result = await client.execute(
        `SELECT ID, WAIT_FOR_ID, WAIT_TIME, THRD_ID, LOCK FROM V$TRXWAIT`,
        {},
      )
      waits = (result.rows || []).map((row) => ({
        waitingTrx: String(row.ID ?? ''),
        blockingTrx: row.WAIT_FOR_ID == null ? '' : String(row.WAIT_FOR_ID),
        threadId: Number(row.THRD_ID) || 0,
        database: '',
        table: '',
        index: '',
        lockType: String(row.LOCK || ''),
        lockMode: row.WAIT_TIME == null ? '' : `${row.WAIT_TIME}ms`,
      }))
    } catch (err) {
      notes.push(`读不到锁等待（${err.message}）`)
    }

    const raw = String(database || '').trim()
    const wanted = raw ? ownerOf(conn, raw).toUpperCase() : ''
    if (wanted) {
      const visible = new Set(
        sessions.filter((session) => String(session.database || '').toUpperCase() === wanted).map((session) => session.id),
      )
      transactions = transactions.filter((trx) => visible.has(trx.sessionId))
      sessions = sessions.filter((session) => visible.has(session.id))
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

/** 结束会话：达梦用 SP_CLOSE_SESSION */
async function killSession(conn, database, sessionId) {
  const id = Number(sessionId)
  if (!Number.isInteger(id) || id <= 0) throw badRequest('会话号不合法')
  return withClient(conn, database, async (client) => {
    await client.execute(`SP_CLOSE_SESSION(${id})`, {})
    return { ok: true, sessionId: id }
  })
}

/* ---------------- 用户与权限 ---------------- */

const USER_NAME = /^[A-Za-z0-9_$#\u4e00-\u9fa5]{1,128}$/

/** 列出数据库用户 */
async function listUsers(conn) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  try {
    let rows
    let limited = false
    try {
      rows = await objectQuery(
        connection,
        `SELECT username, account_status, default_tablespace FROM dba_users ORDER BY username`,
      )
    } catch {
      limited = true
      rows = await objectQuery(connection, `SELECT username FROM all_users ORDER BY username`)
    }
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
          superUser: name === 'SYSDBA',
          sslType: '',
          limits: {},
          globalPrivs: {},
        }
      }),
      permissionLimited: limited,
      limitedReason: limited
        ? '当前账号没有读取 DBA_USERS 的权限，只能列出用户名；账号状态与权限编辑不可用。'
        : '',
    }
  } finally {
    await connection.close()
  }
}

/** 读取用户的系统权限 / 角色 / 对象权限 */
async function getUserGrants(conn, { name }) {
  const pool = await getPool(conn)
  const connection = await pool.getConnection()
  const bind = { p_name: String(name).toUpperCase() }
  try {
    let sysPrivs = []
    let roles = []
    let limited = false
    try {
      sysPrivs = await objectQuery(
        connection,
        `SELECT privilege FROM dba_sys_privs WHERE grantee = :p_name ORDER BY privilege`,
        bind,
      )
      roles = await objectQuery(
        connection,
        `SELECT granted_role FROM dba_role_privs WHERE grantee = :p_name ORDER BY granted_role`,
        bind,
      )
    } catch {
      sysPrivs = []
      roles = []
      limited = true
    }
    const serverPrivileges = [
      ...sysPrivs.map((row) => String(row.PRIVILEGE)),
      ...roles.map((row) => String(row.GRANTED_ROLE)),
    ]
    return {
      name: String(name),
      host: '',
      serverPrivileges,
      schemaPrivileges: [],
      available: {
        server: limited
          ? []
          : [
              'DBA', 'RESOURCE', 'PUBLIC', 'CREATE SESSION', 'CREATE TABLE', 'CREATE VIEW',
              'CREATE PROCEDURE', 'CREATE SEQUENCE', 'CREATE TRIGGER',
            ],
        schema: [],
      },
      permissionLimited: limited,
      limitedReason: limited
        ? '当前账号没有读取 DBA_SYS_PRIVS / DBA_ROLE_PRIVS 的权限，无法查看该用户的权限。'
        : '',
      grants: serverPrivileges.map((item) => `-- ${item}`),
    }
  } finally {
    await connection.close()
  }
}

/** 生成用户 SQL（预览与执行共用） */
function buildUserSql(payload) {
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
    if (source && source !== target) throw badRequest('达梦不支持重命名用户，请删除后重建')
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

async function executeUserSql(conn, statements) {
  return withClient(conn, null, async (client) => {
    for (const sql of statements) await client.execute(String(sql), {})
  })
}

async function createUser(conn, payload) {
  const statements = buildUserSql({ ...payload, mode: 'create' })
  await executeUserSql(conn, statements)
  return { statements }
}

async function updateUser(conn, payload) {
  const statements = buildUserSql({ ...payload, mode: 'update' })
  await executeUserSql(conn, statements)
  return { statements }
}

async function dropUser(conn, { name, confirmName }) {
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

/* ---------------- 自动回滚：闪回事务 / LogMiner ---------------- */

/** 从对象里按多个候选列名取值（DM 的视图列名大小写 / 版本略有差异） */
function pickColumn(row, names) {
  if (!row) return undefined
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) return row[name]
    const key = Object.keys(row).find((item) => item.toUpperCase() === name.toUpperCase())
    if (key !== undefined && row[key] !== null) return row[key]
  }
  return undefined
}

/** DM 的 OPERATION 可能是 I/U/D，也可能是 INSERT/UPDATE/DELETE */
function dmUndoOp(operation) {
  const value = String(operation || '').trim().toUpperCase()
  if (value === 'I' || value === 'INSERT' || value === '1') return 'delete'
  if (value === 'D' || value === 'DELETE' || value === '2') return 'insert'
  if (value === 'U' || value === 'UPDATE' || value === '3') return 'update'
  return ''
}

function toIsoLike(value) {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

async function readDmParams(client) {
  const params = {}
  try {
    const result = await client.execute(
      `SELECT PARA_NAME, PARA_VALUE
         FROM V$DM_INI
        WHERE PARA_NAME IN ('ENABLE_FLASHBACK','ARCH_INI','RLOG_APPEND_LOGIC','UNDO_RETENTION')`,
      {},
    )
    for (const row of result.rows || []) {
      const name = String(pickColumn(row, ['PARA_NAME', 'NAME']) || '').toUpperCase()
      if (name) params[name] = String(pickColumn(row, ['PARA_VALUE', 'VALUE']) ?? '')
    }
  } catch {
    /* 没有 V$DM_INI 权限 / 视图不存在时逐项兜底 */
  }
  for (const name of ['ENABLE_FLASHBACK', 'ARCH_INI', 'RLOG_APPEND_LOGIC', 'UNDO_RETENTION']) {
    if (params[name] !== undefined) continue
    try {
      const result = await client.execute(
        `SELECT SF_GET_PARA_VALUE(1, '${name}') AS V FROM DUAL`,
        {},
      )
      const value = pickColumn(result.rows?.[0], ['V'])
      if (value !== undefined) params[name] = String(value)
    } catch {
      /* 单个参数读不到就留空 */
    }
  }
  return params
}

/**
 * 收集达梦的回滚能力。
 *
 * 两条路：
 *  1. 闪回事务查询 V$FLASHBACK_TRX_INFO.UNDO_SQL（需要 ENABLE_FLASHBACK=1，零配置、依赖 UNDO 保留期）；
 *  2. 日志挖掘 DBMS_LOGMNR（需要归档 + RLOG_APPEND_LOGIC=2，窗口更长）。
 * 默认优先闪回，闪回不可用时才提示 LogMiner 的开通步骤。
 */
export async function collectDmRollbackInfo(client, conn) {
  const params = await readDmParams(client)
  const flashbackEnabled = String(params.ENABLE_FLASHBACK ?? '') === '1'
  const archiveEnabled = String(params.ARCH_INI ?? '') === '1'
  const appendLogic = String(params.RLOG_APPEND_LOGIC ?? '')
  const undoRetention = Number(params.UNDO_RETENTION) || 0

  let flashbackView = false
  let flashbackError = ''
  try {
    await client.execute('SELECT COUNT(*) AS N FROM V$FLASHBACK_TRX_INFO WHERE ROWNUM <= 1', {})
    flashbackView = true
  } catch (err) {
    flashbackError = String(err?.message || err)
  }

  const config = {
    enableFlashback: params.ENABLE_FLASHBACK ?? '',
    archive: params.ARCH_INI ?? '',
    appendingLogic: appendLogic,
    undoRetention: String(undoRetention),
    flashbackView,
  }
  const warnings = []
  if (undoRetention && undoRetention < 300) {
    warnings.push(`UNDO_RETENTION 只有 ${undoRetention} 秒，能回滚的时间窗很短；可在 dm.ini 调大后重启。`)
  }
  if (flashbackError && flashbackView === false) {
    warnings.push(`V$FLASHBACK_TRX_INFO 不可读：${flashbackError}`)
  }

  const setupSql = [
    '# 在 dm.ini 中修改后重启达梦实例',
    'ENABLE_FLASHBACK=1',
    'UNDO_RETENTION=900',
    '',
    '# 需要更长回滚窗口时（归档 + 逻辑追加）',
    'ARCH_INI=1',
    'RLOG_APPEND_LOGIC=2',
  ].join('\n')

  if (flashbackEnabled && flashbackView) {
    return {
      available: true,
      source: 'flashback',
      label: '达梦闪回事务',
      config,
      warnings,
      defaults: { minutes: Math.max(1, Math.min(10, Math.floor(undoRetention / 60) || 1)) },
      notes: [
        '读取 V$FLASHBACK_TRX_INFO 的 UNDO_SQL：每条记录对应一次已提交行变更。',
        `依赖 UNDO 保留时间（当前 ${undoRetention || '未知'} 秒）：太久之前的变更会被回收。`,
        'Mpp / 部分特殊表不支持闪回，会跳过并提示。',
      ],
      setupSql,
    }
  }

  if (archiveEnabled && appendLogic === '2') {
    return {
      available: true,
      source: 'logminer',
      label: '达梦 LogMiner',
      config,
      warnings,
      defaults: { minutes: 10 },
      notes: [
        '读取 V$LOGMNR_CONTENTS 的 SQL_UNDO；需要归档日志和 RLOG_APPEND_LOGIC=2。',
        '每条 SQL_UNDO 按 SCN 倒序执行，整体包在一个事务里。',
      ],
      setupSql,
    }
  }

  const missing = []
  if (!flashbackEnabled) missing.push('ENABLE_FLASHBACK=0（闪回未开启）')
  if (flashbackView === false) missing.push('V$FLASHBACK_TRX_INFO 不可读')
  if (!archiveEnabled) missing.push('ARCH_INI=0（未开归档）')
  if (appendLogic !== '2') missing.push(`RLOG_APPEND_LOGIC=${appendLogic || '未知'}（需要 2 才能生成完整 UNDO）`)
  return {
    available: false,
    source: 'none',
    label: '达梦',
    reason: `达梦实例当前没有可用的回滚来源：${missing.join('；')}`,
    hint:
      '优先在 dm.ini 设置 ENABLE_FLASHBACK=1 并重启（零配置、依赖 UNDO 保留期）；' +
      '需要更长窗口时再开归档并设置 RLOG_APPEND_LOGIC=2 用 LogMiner。',
    setupSql,
    config,
    warnings,
  }
}

export async function rollbackInfo(conn, database) {
  return withClient(conn, database, (client) => collectDmRollbackInfo(client, conn))
}

/** 把 V$FLASHBACK_TRX_INFO 的行整理成逆向语句 */
export function planDmFlashbackRows(rows, { owner, tables = [] } = {}) {
  const wanted = new Set(tables.map((item) => String(item).trim().toUpperCase()).filter(Boolean))
  const warnings = []
  const statements = []
  let skipped = 0
  for (const row of rows || []) {
    const table = String(pickColumn(row, ['TABLE_NAME']) || '')
    const rowOwner = String(pickColumn(row, ['TABLE_OWNER', 'OWNER', 'SCHEMA_NAME']) || '')
    if (owner && rowOwner && rowOwner.toUpperCase() !== owner.toUpperCase()) continue
    if (wanted.size && !wanted.has(table.toUpperCase())) continue
    const sql = String(pickColumn(row, ['UNDO_SQL']) || '').trim().replace(/;\s*$/, '')
    const op = dmUndoOp(pickColumn(row, ['OPERATION', 'OP']))
    const when = toIsoLike(pickColumn(row, ['COMMIT_TIMESTAMP', 'TIMESTAMP', 'COMMIT_TIME']))
    if (!sql || !op) {
      skipped += 1
      continue
    }
    statements.push({
      op,
      sql,
      table,
      database: rowOwner,
      when: when || null,
      transactionId: String(pickColumn(row, ['START_TRXID', 'XID', 'TRXID']) ?? ''),
    })
  }
  if (skipped) warnings.push(`${skipped} 条闪回记录没有 UNDO_SQL（或操作类型不受支持），已跳过。`)
  return { statements, warnings }
}

/** 把 V$LOGMNR_CONTENTS 的行整理成逆向语句（含 CSF 续行拼接） */
export function planDmLogminerRows(rows, { owner, tables = [] } = {}) {
  const wanted = new Set(tables.map((item) => String(item).trim().toUpperCase()).filter(Boolean))
  const warnings = []
  const assembled = []
  let current = null
  let binaryRows = 0

  for (const row of rows || []) {
    const csf = Number(pickColumn(row, ['CSF'])) === 1
    const redo = String(pickColumn(row, ['SQL_REDO']) || '')
    const undo = String(pickColumn(row, ['SQL_UNDO']) || '')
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
      scn: Number(pickColumn(row, ['SCN', 'COMMIT_SCN'])) || 0,
      when: toIsoLike(pickColumn(row, ['TIMESTAMP', 'COMMIT_TIMESTAMP'])),
      operation: pickColumn(row, ['OPERATION', 'OPERATION_CODE']),
      owner: String(pickColumn(row, ['SEG_OWNER', 'OWNER']) || ''),
      table: String(pickColumn(row, ['TABLE_NAME', 'SEG_NAME']) || ''),
      rowId: String(pickColumn(row, ['ROW_ID']) || ''),
      undo,
      redo,
    }
    assembled.push(current)
  }

  const statements = []
  let unsupported = 0
  for (let index = assembled.length - 1; index >= 0; index -= 1) {
    const event = assembled[index]
    if (wanted.size && !wanted.has(event.table.toUpperCase())) continue
    if (owner && event.owner && event.owner.toUpperCase() !== owner.toUpperCase()) continue
    const sql = String(event.undo || '').trim().replace(/;\s*$/, '')
    const op = dmUndoOp(event.operation)
    if (!sql || !op || /^Unsupported\b/i.test(sql) || /No SQL_UNDO/i.test(sql)) {
      unsupported += 1
      continue
    }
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
  if (unsupported) warnings.push(`${unsupported} 条日志变更没有可用的 SQL_UNDO，已跳过。`)
  if (binaryRows) warnings.push(`${binaryRows} 条 SQL 片段没有前导行（CSF 续行），已跳过。`)
  return { statements, warnings }
}

async function readDmArchivedLogs(client) {
  try {
    const result = await client.execute(
      `SELECT NAME, SEQUENCE#, FIRST_TIME, NEXT_TIME
         FROM V$ARCHIVED_LOG
        WHERE NAME IS NOT NULL
        ORDER BY SEQUENCE#`,
      {},
    )
    return (result.rows || []).map((row) => ({
      name: String(pickColumn(row, ['NAME']) || ''),
      sequence: Number(pickColumn(row, ['SEQUENCE#', 'SEQUENCE']) || 0),
      firstTime: toIsoLike(pickColumn(row, ['FIRST_TIME'])),
      nextTime: toIsoLike(pickColumn(row, ['NEXT_TIME'])),
    }))
  } catch {
    return []
  }
}

/** 自动回滚预览 */
export async function rollbackPreview(conn, database, { startTime, stopTime, tables = [] } = {}) {
  const start = startTime ? new Date(startTime) : new Date(Date.now() - 10 * 60 * 1000)
  const stop = stopTime ? new Date(stopTime) : new Date()
  if (Number.isNaN(start.getTime()) || Number.isNaN(stop.getTime())) {
    throw badRequest('回滚时间窗不合法')
  }
  if (start >= stop) throw badRequest('开始时间必须早于结束时间')
  const owner = ownerOf(conn, database)

  return withClient(conn, database, async (client) => {
    const info = await collectDmRollbackInfo(client, conn)
    if (!info.available) return info

    const warnings = [...(info.warnings || [])]
    if (info.source === 'flashback') {
      let result
      try {
        result = await client.execute(
          `SELECT * FROM V$FLASHBACK_TRX_INFO
            WHERE COMMIT_TIMESTAMP >= :p_start AND COMMIT_TIMESTAMP <= :p_stop
            ORDER BY COMMIT_TIMESTAMP DESC`,
          { p_start: start, p_stop: stop },
        )
      } catch {
        // 不同版本的列名/过滤条件可能不同：退回全量再在 JS 里过滤
        try {
          result = await client.execute('SELECT * FROM V$FLASHBACK_TRX_INFO WHERE ROWNUM <= 5001', {})
        } catch (err) {
          return {
            ...info,
            available: false,
            reason: `读取 V$FLASHBACK_TRX_INFO 失败：${err?.message || err}`,
            hint: '确认 ENABLE_FLASHBACK=1，并且当前账号能查询动态视图。',
            warnings,
          }
        }
      }
      let rows = result.rows || []
      // 兜底：数据库端没过滤条件时在本地按时间窗过滤
      rows = rows.filter((row) => {
        const when = toIsoLike(pickColumn(row, ['COMMIT_TIMESTAMP', 'TIMESTAMP', 'COMMIT_TIME']))
        if (!when) return true
        const time = new Date(when).getTime()
        if (Number.isNaN(time)) return true
        return time >= start.getTime() && time <= stop.getTime()
      })
      if (rows.length > 5000) {
        rows = rows.slice(0, 5000)
        warnings.push('时间窗内的闪回记录超过 5000 条，只生成前 5000 条。')
      }
      const planned = planDmFlashbackRows(rows, { owner, tables })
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
    }

    // LogMiner 路径
    const logs = (await readDmArchivedLogs(client)).filter((log) => log.name)
    if (!logs.length) {
      return {
        ...info,
        available: false,
        reason: '没有可挖的归档日志',
        hint: '在 dm.ini 开启 ARCH_INI=1 并配置 dmarch.ini，重启后再试。',
        warnings,
      }
    }
    try {
      for (const log of logs) {
        try {
          await client.execute(
            'BEGIN DBMS_LOGMNR.ADD_LOGFILE(LOGFILENAME => :p_path); END;',
            { p_path: log.name },
          )
        } catch (err) {
          warnings.push(`添加归档日志 ${log.name} 失败：${err?.message || err}`)
        }
      }
      try {
        await client.execute(
          `BEGIN
             DBMS_LOGMNR.START_LOGMNR(
               STARTTIME => TO_DATE(:p_start, 'YYYY-MM-DD HH24:MI:SS'),
               ENDTIME   => TO_DATE(:p_stop, 'YYYY-MM-DD HH24:MI:SS'),
               OPTIONS   => 2130
             );
           END;`,
          {
            p_start: start.toISOString().replace('T', ' ').slice(0, 19),
            p_stop: stop.toISOString().replace('T', ' ').slice(0, 19),
          },
        )
      } catch (err) {
        return {
          ...info,
          available: false,
          reason: `启动达梦 LogMiner 失败：${err?.message || err}`,
          hint: '确认已开归档、RLOG_APPEND_LOGIC=2，并且当前账号有 DBA 权限。',
          warnings,
        }
      }
      let rows = []
      try {
        const result = await client.execute(
          `SELECT * FROM (
             SELECT SCN, COMMIT_SCN, TIMESTAMP, XID, OPERATION, OPERATION_CODE,
                    SEG_OWNER, TABLE_NAME, ROW_ID, SQL_REDO, SQL_UNDO, SSN, CSF, ROLL_BACK
               FROM V$LOGMNR_CONTENTS
              WHERE OPERATION_CODE IN (1, 2, 3) AND ROLL_BACK = 0
              ORDER BY SCN, SSN
           ) WHERE ROWNUM <= 5001`,
          {},
        )
        rows = result.rows || []
      } catch (err) {
        return {
          ...info,
          available: false,
          reason: `读取 V$LOGMNR_CONTENTS 失败：${err?.message || err}`,
          hint: '确认 DBMS_LOGMNR 包存在、当前账号有 DBA 权限，并且归档日志覆盖了时间窗。',
          warnings,
        }
      }
      if (rows.length > 5000) {
        rows = rows.slice(0, 5000)
        warnings.push('时间窗内的日志变更超过 5000 条，只生成前 5000 条。')
      }
      const planned = planDmLogminerRows(rows, { owner, tables })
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
        /* 忽略：没有活动会话时会报错 */
      }
    }
  })
}
