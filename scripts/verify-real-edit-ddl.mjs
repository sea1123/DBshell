/**
 * 真实库「数据编辑 + DDL」端到端（SQL Server / Oracle / 达梦）：
 * API 建临时连接 → 建临时表 → 插行 → 改行（含乐观锁）→ 删行 → 加列（DDL）
 * → 导出 CSV → DROP 表 → 删连接。
 *
 * 表名带随机后缀，脚本跑完（无论成败）都会删表；只在指定库/schema 里建这一张临时表。
 *
 * 用法：
 *   MSSQL_PASSWORD=... node scripts/verify-real-edit-ddl.mjs mssql
 *   ORA_PASSWORD=...   node scripts/verify-real-edit-ddl.mjs oracle
 *   DM_PASSWORD=...    node scripts/verify-real-edit-ddl.mjs dameng
 *
 * 也可以把密码写进本机文件（不进仓库、不经过聊天）：
 *   .secrets/db-passwords.json  { "mssql": "...", "oracle": "...", "dameng": "..." }
 *   或设置 DBSHELL_SECRETS_FILE 指向另一个 JSON 文件。环境变量优先。
 *
 * 可选环境变量：
 *   MSSQL_HOST / MSSQL_PORT / MSSQL_USER / MSSQL_DATABASE（默认 master）
 *   ORA_HOST / ORA_PORT / ORA_USER / ORA_DATABASE（默认按登录用户同名 schema）
 *   DM_HOST / DM_PORT / DM_USER / DM_DATABASE
 *   BASE_URL（默认 http://127.0.0.1:3001）
 */
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const driver = String(process.argv[2] || '').toLowerCase()
if (!['mssql', 'oracle', 'dameng'].includes(driver)) {
  console.error('用法：node scripts/verify-real-edit-ddl.mjs <mssql|oracle|dameng>')
  process.exit(1)
}

/**
 * 取连接配置：环境变量优先；否则读本机 JSON（默认 .secrets/db-passwords.json）。
 * 文件里每项可以是字符串（只给密码），也可以是对象（password / user / host / port / database）。
 * 文件内容只在脚本内部用于连接，不会打印出来。
 */
function configOf(envKey) {
  if (process.env[envKey]) return { password: process.env[envKey] }
  const candidates = [
    process.env.DBSHELL_SECRETS_FILE,
    path.resolve('.secrets', 'db-passwords.json'),
  ].filter(Boolean)
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      // Windows PowerShell 的 Set-Content -Encoding UTF8 会写 BOM，去掉再解析
      const text = String(fs.readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')
      const data = JSON.parse(text)
      const value = data?.[driver]
      if (!value) continue
      if (typeof value === 'string') return { password: value }
      if (typeof value === 'object') return value
    } catch {
      /* 文件格式不对时继续找下一个 */
    }
  }
  return null
}

const failures = []
function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

async function api(path, method = 'GET', body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  if (!response.ok) {
    const message = typeof data === 'object' ? data?.error?.message || JSON.stringify(data) : String(data)
    throw new Error(`${method} ${path} → ${response.status}: ${message}`)
  }
  return data
}

function config() {
  if (driver === 'mssql') {
    const extra = configOf('MSSQL_PASSWORD')
    if (!extra?.password) throw new Error('需要 MSSQL_PASSWORD（或写进 .secrets/db-passwords.json 的 mssql 字段）')
    return {
      name: '__Edit DDL mssql__',
      driver,
      host: process.env.MSSQL_HOST || extra.host || '127.0.0.1',
      port: Number(process.env.MSSQL_PORT || extra.port || 1433),
      user: process.env.MSSQL_USER || extra.user || 'sa',
      password: extra.password,
      database: process.env.MSSQL_DATABASE || extra.database || 'master',
      ssl: false,
      ssh: { enabled: false },
    }
  }
  if (driver === 'oracle') {
    const extra = configOf('ORA_PASSWORD')
    if (!extra?.password) throw new Error('需要 ORA_PASSWORD（或写进 .secrets/db-passwords.json 的 oracle 字段）')
    return {
      name: '__Edit DDL oracle__',
      driver,
      host: process.env.ORA_HOST || extra.host || '127.0.0.1',
      port: Number(process.env.ORA_PORT || extra.port || 1521),
      user: process.env.ORA_USER || extra.user || 'system',
      password: extra.password,
      database: process.env.ORA_DATABASE || extra.database || 'FREEPDB1',
      ssl: false,
      ssh: { enabled: false },
    }
  }
  const extra = configOf('DM_PASSWORD')
  if (!extra?.password) throw new Error('需要 DM_PASSWORD（或写进 .secrets/db-passwords.json 的 dameng 字段）')
  return {
    name: '__Edit DDL dameng__',
    driver,
    host: process.env.DM_HOST || extra.host || '127.0.0.1',
    port: Number(process.env.DM_PORT || extra.port || 5236),
    user: process.env.DM_USER || extra.user || 'SYSDBA',
    password: extra.password,
    database: process.env.DM_DATABASE || extra.database || '',
    ssl: false,
    ssh: { enabled: false },
  }
}

/** 各方言建临时表 / 新增列的 SQL */
function createTableSql(table, schema) {
  if (driver === 'mssql') {
    // 不用 IDENTITY：脚本要显式给 id 值，IDENTITY 列不允许显式插入
    return `CREATE TABLE [${schema}].[${table}] (id int NOT NULL PRIMARY KEY, name nvarchar(50) NULL, amount decimal(10,2) NULL)`
  }
  if (driver === 'oracle') {
    return `CREATE TABLE "${schema}"."${table}" ("ID" NUMBER(10) PRIMARY KEY, "NAME" VARCHAR2(50), "AMOUNT" NUMBER(10,2))`
  }
  return `CREATE TABLE "${schema}"."${table}" ("ID" INT PRIMARY KEY, "NAME" VARCHAR(50), "AMOUNT" DECIMAL(10,2))`
}

function insertValues(id, name, amount) {
  if (driver === 'mssql') {
    return [
      { column: 'id', value: id },
      { column: 'name', value: name },
      { column: 'amount', value: amount },
    ]
  }
  return [
    { column: 'ID', value: id },
    { column: 'NAME', value: name },
    { column: 'AMOUNT', value: amount },
  ]
}

function columnsOf(name) {
  return driver === 'mssql' ? { id: 'id', name: 'name', amount: 'amount' } : { id: 'ID', name: 'NAME', amount: 'AMOUNT' }
}

async function main() {
  const conn = config()
  // SQL Server 的 schema 固定 dbo；Oracle / 达梦把「模式」当库，API 的 database 参数要传模式名
  const schema =
    driver === 'mssql'
      ? 'dbo'
      : String(
          (driver === 'oracle'
            ? process.env.ORA_SCHEMA
            : process.env.DM_SCHEMA) || conn.user,
        ).toUpperCase()
  const apiDatabase = driver === 'mssql' ? conn.database : schema
  const table = `DBSHELL_EDIT_${Date.now().toString(36).toUpperCase()}`
  const cols = columnsOf()
  let connectionId = null
  let created = false

  const run = (sql) => api('/api/query', 'POST', { connectionId, database: apiDatabase, sql, stopOnError: true })
  const cleanup = async () => {
    if (!connectionId) return
    try {
      if (created) await run(`DROP TABLE ${driver === 'mssql' ? `[${schema}].[${table}]` : `"${schema}"."${table}"`}`)
    } catch (err) {
      console.log(`   ! 清理临时表失败：${err.message}`)
    }
    await fetch(`${BASE}/api/connections/${connectionId}`, { method: 'DELETE' }).catch(() => {})
  }

  try {
    console.log(`1. 建临时连接（${driver} ${conn.host}:${conn.port} / 连接库 ${conn.database || '(默认)'}）`)
    const createdConn = await api('/api/connections', 'POST', conn)
    connectionId = createdConn.connection?.id || createdConn.id
    check(Boolean(connectionId), '连接已保存')

    console.log('2. 建临时表')
    await run(createTableSql(table, schema))
    created = true
    const tables = await api(
      `/api/connections/${connectionId}/tables?database=${encodeURIComponent(apiDatabase)}`,
    )
    check(tables.tables.some((item) => item.name.toUpperCase() === table.toUpperCase()), `表 ${table} 已出现`)

    console.log('3. 插入两行')
    await api('/api/rows/insert', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      table,
      values: insertValues(1, 'alpha', 1.5),
    })
    await api('/api/rows/insert', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      table,
      values: insertValues(2, 'beta', 2.5),
    })
    const rows = await run(`SELECT * FROM ${driver === 'mssql' ? `[${schema}].[${table}]` : `"${schema}"."${table}"`}`)
    check(rows.statements?.[0]?.rowCount === 2, '插入后 2 行')

    console.log('4. 改一行（乐观锁）')
    const updated = await api('/api/rows/update', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      table,
      key: [{ column: cols.id, value: 1 }],
      changes: [{ column: cols.name, value: 'alpha2' }],
      expected: [{ column: cols.name, value: 'alpha' }],
    })
    check(updated.affectedRows === 1, '更新 1 行')
    const missed = await api('/api/rows/update', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      table,
      key: [{ column: cols.id, value: 1 }],
      changes: [{ column: cols.name, value: 'nope' }],
      expected: [{ column: cols.name, value: 'alpha' }],
    })
    check(missed.affectedRows === 0 && missed.reason === 'changed', `旧值不匹配时 reason=changed（${missed.reason}）`)

    console.log('5. 删除一行')
    const deleted = await api('/api/rows/delete', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      table,
      keys: [[{ column: cols.id, value: 2 }]],
    })
    check(deleted.deletedRows === 1, '删除 1 行')

    console.log('6. DDL：加一列')
    const currentColumns = await api(
      `/api/connections/${connectionId}/columns?database=${encodeURIComponent(apiDatabase)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(table)}`,
    )
    const newColumn = { name: driver === 'mssql' ? 'remark' : 'REMARK', type: driver === 'mssql' ? 'nvarchar(100)' : 'VARCHAR(100)', nullable: true }
    const ddl = await api('/api/tables/ddl', 'POST', {
      connectionId,
      database: apiDatabase,
      schema,
      spec: {
        mode: 'alter',
        schema,
        table,
        columns: [
          ...currentColumns.columns.map((column) => ({
            name: column.name,
            originalName: column.name,
            type: column.dataType,
            nullable: column.nullable,
            default: column.default,
            comment: column.comment || '',
            primaryKey: column.key === 'PRI',
            autoIncrement: false,
          })),
          newColumn,
        ],
      },
      dryRun: false,
    })
    check(ddl.executed === true, '加列已执行')
    const after = await api(
      `/api/connections/${connectionId}/columns?database=${encodeURIComponent(apiDatabase)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(table)}`,
    )
    check(after.columns.some((column) => column.name.toUpperCase() === newColumn.name.toUpperCase()), '新列已出现')

    console.log('7. 导出 CSV')
    const csv = await fetch(
      `${BASE}/api/export?connectionId=${connectionId}&database=${encodeURIComponent(apiDatabase)}` +
        `&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(table)}&format=csv&limit=10`,
    )
    const text = await csv.text()
    check(csv.status === 200 && text.includes('alpha2'), '导出结果包含修改后的值')

    console.log('8. 清理')
    await run(`DROP TABLE ${driver === 'mssql' ? `[${schema}].[${table}]` : `"${schema}"."${table}"`}`)
    created = false
    check(true, '临时表已删除')
  } finally {
    await cleanup()
  }

  console.log('')
  if (failures.length) {
    console.log(`❌ ${failures.length} 项未通过`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ 真实库编辑 + DDL 全部通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
