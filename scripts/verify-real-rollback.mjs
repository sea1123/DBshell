/**
 * 真库回滚演练（按可用性跳过）：
 *   - MySQL：用已保存的连接，在 cloud 里建临时表，UPDATE/DELETE 后走 /api/rollback/* 回滚并校验
 *   - SQLite：临时文件，写入触发 .bak，恢复后校验
 *   - Oracle：需要 ORA_PASSWORD（可选 ORA_USER / ORA_HOST / ORA_PORT / ORA_DATABASE）
 *   - 达梦：需要 DM_PASSWORD（可选 DM_USER / DM_HOST / DM_PORT）
 *   - SQL Server：需要 MSSQL_PASSWORD（可选 MSSQL_USER / MSSQL_HOST / MSSQL_PORT）
 * 没给密码的库只打印「跳过」，不影响其它库的结论。
 *
 * 前置：npm run build + node server/index.js（3001）；脚本会临时建/删连接与表，结束时清理。
 * 用法：
 *   node scripts/verify-real-rollback.mjs
 *   ORA_PASSWORD=... DM_PASSWORD=... MSSQL_PASSWORD=... node scripts/verify-real-rollback.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const require = createRequire(import.meta.url)

const results = []
function note(status, label, detail = '') {
  results.push({ status, label, detail })
  console.log(`${status === 'pass' ? '✓' : status === 'fail' ? '✗' : '·'} ${label}${detail ? ` — ${detail}` : ''}`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function api(pathname, init) {
  const response = await fetch(`${BASE}${pathname}`, {
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    ...init,
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(json?.error?.message || `${pathname} HTTP ${response.status}`)
  return json
}

async function createConnection(payload) {
  const json = await api('/api/connections', { method: 'POST', body: JSON.stringify(payload) })
  const id = json.connection?.id || json.id
  if (!id) throw new Error('创建临时连接失败')
  return id
}

async function deleteConnection(id) {
  if (!id) return
  try {
    await fetch(`${BASE}/api/connections/${id}`, { method: 'DELETE' })
  } catch {
    /* 清理失败不覆盖主结论 */
  }
}

async function runSql(connectionId, database, sql) {
  const json = await api('/api/query', {
    method: 'POST',
    body: JSON.stringify({ connectionId, database, sql, skipHistory: true }),
  })
  const failed = (json.statements || []).find((statement) => statement.status === 'error')
  if (failed) throw new Error(failed.error?.message || 'SQL 执行失败')
  return json
}

async function firstSql(connectionId, database, sql) {
  const json = await runSql(connectionId, database, sql)
  return json.statements?.[0]?.rows?.[0]?.[0]
}

/** 等到下一个整秒之后，让 binlog/日志时间戳落在窗口内 */
async function startBoundary() {
  const start = new Date(Math.ceil((Date.now() + 200) / 1000) * 1000)
  await sleep(Math.max(0, start.getTime() - Date.now()) + 300)
  return start
}

async function runRollbackCase({ connectionId, database, table, dml, verify, label, waitMs = 0 }) {
  try {
    await sleep(waitMs)
    const start = await startBoundary()
    await dml()
    await sleep(600)
    const stop = new Date(Date.now() + 500)

    const info = await api('/api/rollback/info', {
      method: 'POST',
      body: JSON.stringify({ connectionId, database }),
    })
    console.log(`\n[${label}] 来源 ${info.source}，可用 ${info.available}`)
    if (!info.available) {
      note('skip', `${label} 回滚不可用`, info.reason || '')
      return
    }

    const preview = await api('/api/rollback/preview', {
      method: 'POST',
      body: JSON.stringify({
        connectionId,
        database,
        startTime: start.toISOString(),
        stopTime: stop.toISOString(),
        tables: table ? [table] : [],
      }),
    })
    if (!preview.available) {
      const detail = [preview.reason, ...(preview.warnings || [])].filter(Boolean).join('；')
      note('fail', `${label} 生成回滚 SQL 失败`, detail)
      return
    }
    if (!preview.statements?.length) {
      note('fail', `${label} 没有生成回滚语句`, preview.message || '')
      return
    }
    console.log(`  生成 ${preview.statements.length} 条：${preview.statements.map((s) => s.sql).join(' | ')}`)

    await api('/api/rollback/execute', {
      method: 'POST',
      body: JSON.stringify({
        connectionId,
        database,
        confirm: true,
        statements: preview.statements.map((item) => ({ sql: item.sql, op: item.op, table: item.table })),
      }),
    })
    const ok = await verify()
    note(ok ? 'pass' : 'fail', `${label} 回滚并校验`, ok ? '' : '数据没有回到预期状态')
  } catch (err) {
    note('fail', `${label} 回滚演练`, String(err?.message || err))
  }
}

/* ---------------- MySQL ---------------- */

async function testMysql() {
  const { connections } = await api('/api/connections')
  const conn = connections.find((item) => ['mysql', 'mariadb'].includes(item.driver))
  if (!conn) {
    note('skip', 'MySQL 回滚', '没有已保存的 MySQL 连接')
    return
  }
  const TABLE = 'zz_ui_verify_tmp'
  const database = 'cloud'
  try {
    await runSql(conn.id, database, `DROP TABLE IF EXISTS ${database}.${TABLE}`)
    await runSql(conn.id, database, `CREATE TABLE ${database}.${TABLE} (id INT PRIMARY KEY, name VARCHAR(50))`)
    await runSql(conn.id, database, `INSERT INTO ${database}.${TABLE} VALUES (1, 'alpha'), (2, 'gamma')`)
    await runRollbackCase({
      connectionId: conn.id,
      database,
      table: TABLE,
      label: 'MySQL',
      dml: async () => {
        await runSql(conn.id, database, `UPDATE ${database}.${TABLE} SET name='beta' WHERE id=1`)
        await runSql(conn.id, database, `DELETE FROM ${database}.${TABLE} WHERE id=2`)
      },
      verify: async () => {
        const json = await runSql(conn.id, database, `SELECT id, name FROM ${database}.${TABLE} ORDER BY id`)
        const rows = json.statements?.[0]?.rows || []
        return rows.length === 2 && rows[0][1] === 'alpha' && rows[1][1] === 'gamma'
      },
    })
  } finally {
    try {
      await runSql(conn.id, database, `DROP TABLE IF EXISTS ${database}.${TABLE}`)
    } catch {
      /* 忽略清理失败 */
    }
  }
}

/* ---------------- SQLite ---------------- */

async function testSqlite() {
  const initSqlJs = require('sql.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-rollback-live-'))
  const file = path.join(dir, 'live.db')
  let id = null
  try {
    const SQL = await initSqlJs({
      locateFile: () => path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm'),
    })
    const seed = new SQL.Database()
    seed.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)')
    seed.run("INSERT INTO t VALUES (1, 'a')")
    fs.writeFileSync(file, Buffer.from(seed.export()))
    seed.close()

    id = await createConnection({
      name: '__Rollback live SQLite__',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file,
    })
    await runSql(id, '', "INSERT INTO t VALUES (2, 'b')")
    const info = await api('/api/rollback/info', { method: 'POST', body: JSON.stringify({ connectionId: id }) })
    if (!info.available) {
      note('skip', 'SQLite .bak 回滚', info.reason || '')
      return
    }
    const restored = await api('/api/rollback/restore', {
      method: 'POST',
      body: JSON.stringify({ connectionId: id, confirm: true }),
    })
    const count = Number(await firstSql(id, '', 'SELECT COUNT(*) AS n FROM t'))
    note(
      restored.restored && count === 1 ? 'pass' : 'fail',
      'SQLite .bak 整库恢复',
      `恢复后 ${count} 行${restored.safetyPath ? '，已留 .before-restore 副本' : ''}`,
    )
  } catch (err) {
    note('fail', 'SQLite .bak 回滚', String(err?.message || err))
  } finally {
    await deleteConnection(id)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/* ---------------- Oracle ---------------- */

async function testOracle() {
  const password = process.env.ORA_PASSWORD
  if (!password) {
    note('skip', 'Oracle LogMiner 回滚', '未设置 ORA_PASSWORD')
    return
  }
  const TABLE = 'DBSHELL_ROLLBACK_VERIFY'
  const schema = process.env.ORA_SCHEMA || 'SYSTEM'
  let id = null
  try {
    id = await createConnection({
      name: '__Rollback live Oracle__',
      driver: 'oracle',
      host: process.env.ORA_HOST || '127.0.0.1',
      port: Number(process.env.ORA_PORT || 1521),
      user: process.env.ORA_USER || 'system',
      password,
      database: process.env.ORA_DATABASE || 'FREEPDB1',
      schema,
    })
    try {
      await runSql(id, schema, `DROP TABLE ${schema}.${TABLE} PURGE`)
    } catch {
      /* 不存在 */
    }
    await runSql(
      id,
      schema,
      `CREATE TABLE ${schema}.${TABLE} (ID NUMBER PRIMARY KEY, NAME VARCHAR2(50))`,
    )
    await runSql(id, schema, `INSERT INTO ${schema}.${TABLE} VALUES (1, 'alpha')`)
    await runSql(id, schema, `INSERT INTO ${schema}.${TABLE} VALUES (2, 'gamma')`)
    await runRollbackCase({
      connectionId: id,
      database: schema,
      table: TABLE,
      label: 'Oracle',
      dml: async () => {
        await runSql(id, schema, `UPDATE ${schema}.${TABLE} SET NAME='beta' WHERE ID=1`)
        await runSql(id, schema, `DELETE FROM ${schema}.${TABLE} WHERE ID=2`)
      },
      verify: async () => {
        const json = await runSql(id, schema, `SELECT ID, NAME FROM ${schema}.${TABLE} ORDER BY ID`)
        const rows = json.statements?.[0]?.rows || []
        return rows.length === 2 && rows[0][1] === 'alpha' && rows[1][1] === 'gamma'
      },
    })
  } catch (err) {
    note('fail', 'Oracle LogMiner 回滚', String(err?.message || err))
  } finally {
    try {
      if (id) await runSql(id, schema, `DROP TABLE ${schema}.${TABLE} PURGE`)
    } catch {
      /* 忽略清理失败 */
    }
    await deleteConnection(id)
  }
}

/* ---------------- 达梦 ---------------- */

async function testDameng() {
  const password = process.env.DM_PASSWORD
  if (!password) {
    note('skip', '达梦回滚', '未设置 DM_PASSWORD')
    return
  }
  const TABLE = 'DBSHELL_ROLLBACK_VERIFY'
  const schema = process.env.DM_SCHEMA || 'SYSDBA'
  let id = null
  try {
    id = await createConnection({
      name: '__Rollback live DM__',
      driver: 'dameng',
      host: process.env.DM_HOST || '127.0.0.1',
      port: Number(process.env.DM_PORT || 5236),
      user: process.env.DM_USER || 'SYSDBA',
      password,
      database: schema,
      schema,
    })
    try {
      await runSql(id, schema, `DROP TABLE ${schema}.${TABLE}`)
    } catch {
      /* 不存在 */
    }
    await runSql(id, schema, `CREATE TABLE ${schema}.${TABLE} (ID INT PRIMARY KEY, NAME VARCHAR(50))`)
    await runSql(id, schema, `INSERT INTO ${schema}.${TABLE} VALUES (1, 'alpha')`)
    await runSql(id, schema, `INSERT INTO ${schema}.${TABLE} VALUES (2, 'gamma')`)
    await runRollbackCase({
      connectionId: id,
      database: schema,
      table: TABLE,
      label: '达梦',
      dml: async () => {
        await runSql(id, schema, `UPDATE ${schema}.${TABLE} SET NAME='beta' WHERE ID=1`)
        await runSql(id, schema, `DELETE FROM ${schema}.${TABLE} WHERE ID=2`)
      },
      verify: async () => {
        const json = await runSql(id, schema, `SELECT ID, NAME FROM ${schema}.${TABLE} ORDER BY ID`)
        const rows = json.statements?.[0]?.rows || []
        return rows.length === 2 && rows[0][1] === 'alpha' && rows[1][1] === 'gamma'
      },
    })
  } catch (err) {
    note('fail', '达梦回滚', String(err?.message || err))
  } finally {
    try {
      if (id) await runSql(id, schema, `DROP TABLE ${schema}.${TABLE}`)
    } catch {
      /* 忽略清理失败 */
    }
    await deleteConnection(id)
  }
}

/* ---------------- SQL Server ---------------- */

async function testMssql() {
  const password = process.env.MSSQL_PASSWORD
  if (!password) {
    note('skip', 'SQL Server CDC 回滚', '未设置 MSSQL_PASSWORD')
    return
  }
  const DB = 'DBSHELL_ROLLBACK_VERIFY'
  const TABLE = 'DBSHELL_ROLLBACK_VERIFY'
  const user = process.env.MSSQL_USER || 'dbshell_verify'
  const host = process.env.MSSQL_HOST || '127.0.0.1'
  const port = Number(process.env.MSSQL_PORT || 1433)
  let id = null
  try {
    id = await createConnection({
      name: '__Rollback live MSSQL__',
      driver: 'mssql',
      host,
      port,
      user,
      password,
      database: 'master',
    })
    try {
      await runSql(
        id,
        'master',
        `IF DB_ID(N'${DB}') IS NOT NULL ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`,
      )
      await runSql(id, 'master', `DROP DATABASE IF EXISTS [${DB}]`)
    } catch {
      /* 没权限时后面会失败 */
    }
    await runSql(id, 'master', `CREATE DATABASE [${DB}]`)
    await runSql(id, DB, `CREATE TABLE [dbo].[${TABLE}] (id INT PRIMARY KEY, name NVARCHAR(50))`)
    try {
      await runSql(id, DB, 'EXEC sys.sp_cdc_enable_db')
      await runSql(
        id,
        DB,
        `EXEC sys.sp_cdc_enable_table @source_schema = N'dbo', @source_name = N'${TABLE}', @role_name = NULL`,
      )
    } catch (err) {
      note('skip', 'SQL Server CDC 回滚', `CDC 开启失败（Express/权限）：${err?.message || err}`)
      // Express 没有 CDC，但仍可验证新加的「整体事务执行」：故意第二条失败，确认第一条被回滚
      const TX_TABLE = 'DBSHELL_TX_VERIFY'
      try {
        await runSql(id, DB, `CREATE TABLE [dbo].[${TX_TABLE}] (id INT PRIMARY KEY, name NVARCHAR(50))`)
        let failed = false
        try {
          await api('/api/rollback/execute', {
            method: 'POST',
            body: JSON.stringify({
              connectionId: id,
              database: DB,
              confirm: true,
              statements: [
                { sql: `INSERT INTO [dbo].[${TX_TABLE}] VALUES (1, N'a')` },
                { sql: `INSERT INTO [dbo].[${TX_TABLE}] VALUES (1, N'b')` },
              ],
            }),
          })
        } catch {
          failed = true
        }
        const count = Number(await firstSql(id, DB, `SELECT COUNT(*) FROM [dbo].[${TX_TABLE}]`))
        note(
          failed && count === 0 ? 'pass' : 'fail',
          'SQL Server 整体事务回滚',
          `第二条主键冲突后表里 ${count} 行（应为 0）`,
        )
      } catch (txError) {
        note('fail', 'SQL Server 整体事务回滚', String(txError?.message || txError))
      } finally {
        try {
          await runSql(id, DB, `DROP TABLE [dbo].[${TX_TABLE}]`)
        } catch {
          /* 忽略 */
        }
      }
      return
    }
    // 等 CDC capture 把变更写进变更表
    await sleep(6000)
    await runRollbackCase({
      connectionId: id,
      database: DB,
      table: TABLE,
      label: 'SQL Server CDC',
      waitMs: 1500,
      dml: async () => {
        await runSql(id, DB, `INSERT INTO [dbo].[${TABLE}] VALUES (1, 'alpha'), (2, 'gamma')`)
        await runSql(id, DB, `UPDATE [dbo].[${TABLE}] SET name='beta' WHERE id=1`)
        await runSql(id, DB, `DELETE FROM [dbo].[${TABLE}] WHERE id=2`)
      },
      verify: async () => {
        const json = await runSql(id, DB, `SELECT id, name FROM [dbo].[${TABLE}] ORDER BY id`)
        const rows = json.statements?.[0]?.rows || []
        return rows.length === 2 && rows[0][1] === 'alpha' && rows[1][1] === 'gamma'
      },
    })
  } catch (err) {
    note('fail', 'SQL Server CDC 回滚', String(err?.message || err))
  } finally {
    try {
      if (id) {
        await runSql(
          id,
          'master',
          `IF DB_ID(N'${DB}') IS NOT NULL ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`,
        )
        await runSql(id, 'master', `DROP DATABASE IF EXISTS [${DB}]`)
      }
    } catch {
      /* 忽略清理失败 */
    }
    await deleteConnection(id)
  }
}

async function main() {
  try {
    await fetch(`${BASE}/api/connections`)
  } catch {
    throw new Error(`后端未启动：${BASE}`)
  }
  await testMysql()
  await testSqlite()
  await testOracle()
  await testDameng()
  await testMssql()

  const pass = results.filter((item) => item.status === 'pass').length
  const fail = results.filter((item) => item.status === 'fail').length
  const skip = results.filter((item) => item.status === 'skip').length
  console.log(`\n通过 ${pass} / 失败 ${fail} / 跳过 ${skip}`)
  if (fail) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
