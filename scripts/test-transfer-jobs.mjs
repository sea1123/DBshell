/**
 * 导出任务 / 导入进度流的集成测试（自带临时服务 + 临时 SQLite，不碰真实连接）：
 *   1. 整库导出任务：进度、完成标记、完成后才下载；
 *   2. 单表导出任务：行数、CSV 内容；不存在的表返回失败；
 *   3. 整库 / 单表导入进度流：NDJSON 事件和最终结果；
 *   4. 前后端导入上限都是 100MB。
 *
 * 用法：node scripts/test-transfer-jobs.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'

const ROOT = path.resolve('.')
const PORT = Number(process.env.PORT || 3139)
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []

function check(ok, message) {
  console.log(`   ${ok ? '✓' : '✗'} ${message}`)
  if (!ok) failures.push(message)
}

async function waitServer() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/meta`)
      if (res.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(150)
  }
  throw new Error('临时服务没有在 15 秒内启动')
}

async function api(pathname, method = 'GET', body) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

async function postNdjson(pathname, content) {
  const res = await fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: content,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  let result = null
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) {
        const event = JSON.parse(line)
        events.push(event)
        if (event.type === 'result') result = event.result
      }
      index = buffer.indexOf('\n')
    }
  }
  return { events, result }
}

async function waitJob(job) {
  let current = job
  for (let i = 0; i < 100 && current?.status === 'running'; i += 1) {
    await sleep(50)
    current = (await api(`/api/export/jobs/${current.id}`)).json
  }
  return current
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-transfer-'))
  const sqliteFile = path.join(dataDir, 'probe.db')
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run('CREATE TABLE t_one (id INTEGER PRIMARY KEY, name TEXT)')
  db.run("INSERT INTO t_one VALUES (1, 'a'), (2, 'b'), (3, 'c')")
  db.run('CREATE TABLE t_two (id INTEGER PRIMARY KEY, v TEXT)')
  db.run("INSERT INTO t_two VALUES (1, 'x')")
  fs.writeFileSync(sqliteFile, Buffer.from(db.export()))
  db.close()

  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  try {
    await waitServer()
    const conn = (
      await api('/api/connections', 'POST', {
        name: '导出测试',
        driver: 'sqlite',
        host: '',
        port: 0,
        user: '',
        password: '',
        database: '',
        file: sqliteFile,
      })
    ).json.connection

    console.log('1. 整库导出任务')
    let job = (
      await api('/api/export/jobs', 'POST', { kind: 'database', connectionId: conn.id, database: 'main' })
    ).json
    check(Boolean(job?.id) && job?.status === 'running', '创建任务后状态是 running')
    for (let i = 0; i < 100 && job.status === 'running'; i += 1) {
      await sleep(50)
      job = (await api(`/api/export/jobs/${job.id}`)).json
    }
    check(job?.status === 'done' && job?.bytes > 0 && job?.percent === 100, '任务完成、有字节数、进度 100%')
    const dump = await (await fetch(`${BASE}/api/export/jobs/${job.id}/download`)).text()
    check(dump.includes('-- 导出完成：'), '下载文件包含「导出完成」标记')
    check(dump.includes('CREATE TABLE "t_one"') && dump.includes('CREATE TABLE "t_two"'), '整库导出包含全部表')

    console.log('2. 单表导出任务')
    let tableJob = (
      await api('/api/export/jobs', 'POST', {
        kind: 'table',
        connectionId: conn.id,
        database: 'main',
        table: 't_one',
        format: 'csv',
        estimatedRows: 3,
      })
    ).json
    for (let i = 0; i < 100 && tableJob.status === 'running'; i += 1) {
      await sleep(50)
      tableJob = (await api(`/api/export/jobs/${tableJob.id}`)).json
    }
    check(tableJob?.status === 'done' && tableJob?.rows === 3, '单表导出任务完成且行数正确')
    const csv = await (await fetch(`${BASE}/api/export/jobs/${tableJob.id}/download`)).text()
    check(csv.includes('id,name') && csv.includes('1,a'), '下载的 CSV 内容正确')

    // 指定导出列：只导出所选列
    const columnJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'table',
          connectionId: conn.id,
          database: 'main',
          table: 't_one',
          format: 'csv',
          columns: ['name'],
          estimatedRows: 3,
        })
      ).json,
    )
    const columnCsv = await (await fetch(`${BASE}/api/export/jobs/${columnJob.id}/download`)).text()
    check(
      columnJob?.status === 'done' &&
        columnJob?.rows === 3 &&
        columnCsv.trim().split(/\r?\n/).join('|') === 'name|a|b|c',
      '单表导出可指定列：CSV 只包含所选列',
    )

    const columnSqlJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'table',
          connectionId: conn.id,
          database: 'main',
          schema: 'main',
          table: 't_one',
          format: 'sql',
          contentMode: 'all',
          columns: ['name'],
        })
      ).json,
    )
    const columnSql = await (await fetch(`${BASE}/api/export/jobs/${columnSqlJob.id}/download`)).text()
    check(
      columnSqlJob?.status === 'done' &&
        columnSql.includes('CREATE TABLE "t_one"') &&
        columnSql.includes('INSERT INTO "t_one" ("name") VALUES') &&
        !/INSERT INTO "t_one" \("id"/.test(columnSql),
      '单表 SQL 导出指定列：表结构仍完整，INSERT 只包含所选列',
    )

    const invalidColumns = await api('/api/export/jobs', 'POST', {
      kind: 'table',
      connectionId: conn.id,
      database: 'main',
      table: 't_one',
      format: 'csv',
      columns: ['no_such_column'],
    })
    check(
      invalidColumns.status === 400 && /没有这些列/.test(invalidColumns.json?.error?.message || ''),
      '指定不存在的导出列返回 400',
    )
    const emptyColumns = await api('/api/export/jobs', 'POST', {
      kind: 'table',
      connectionId: conn.id,
      database: 'main',
      table: 't_one',
      format: 'csv',
      columns: [],
    })
    check(
      emptyColumns.status === 400 && /至少选择一列/.test(emptyColumns.json?.error?.message || ''),
      '清空导出列返回 400',
    )
    const directCsv = await fetch(
      `${BASE}/api/export?connectionId=${conn.id}&database=main&schema=main&table=t_one&format=csv&columns=${encodeURIComponent(
        JSON.stringify(['name']),
      )}`,
    )
    const directCsvText = await directCsv.text()
    check(
      directCsv.status === 200 && directCsvText.trim().split(/\r?\n/).join('|') === 'name|a|b|c',
      '旧的单表导出接口也支持指定列',
    )

    let badJob = (
      await api('/api/export/jobs', 'POST', {
        kind: 'table',
        connectionId: conn.id,
        database: 'main',
        table: 'not_exist',
        format: 'csv',
      })
    ).json
    for (let i = 0; i < 100 && badJob.status === 'running'; i += 1) {
      await sleep(50)
      badJob = (await api(`/api/export/jobs/${badJob.id}`)).json
    }
    check(badJob?.status === 'error' && Boolean(badJob?.error?.message), '不存在的表导出任务返回 error')

    console.log('3. 导入进度流')
    const imported = await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main`,
      "CREATE TABLE t_three (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO t_three VALUES (1, 'n1');\nINSERT INTO t_three VALUES (2, 'n2');",
    )
    check(imported.result?.ok === true && imported.result?.succeeded === 3, '整库导入流最终结果正确')
    check(
      imported.events.some((event) => event.type === 'start' && event.phase === 'execute'),
      '整库导入流有 start 阶段事件',
    )
    check(
      imported.events.some((event) => event.type === 'progress' && event.percent === 100),
      '整库导入流进度到 100%',
    )
    const tableImported = await postNdjson(
      `/api/import/stream?connectionId=${conn.id}&database=main&schema=main&table=t_one&format=sql`,
      "INSERT INTO t_one VALUES (4, 'd');\nINSERT INTO t_one VALUES (5, 'e');",
    )
    check(tableImported.result?.ok === true && tableImported.result?.statements === 2, '单表 SQL 导入流结果正确')
    const count = await api('/api/query', 'POST', {
      connectionId: conn.id,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_one',
      skipHistory: true,
    })
    check(String(count.json?.statements?.[0]?.rows?.[0]?.[0]) === '5', '导入后的行数正确')

    console.log('4. 导出内容：只表结构 / 只数据')
    const schemaJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'database',
          connectionId: conn.id,
          database: 'main',
          contentMode: 'schema',
        })
      ).json,
    )
    check(schemaJob?.status === 'done', '只表结构导出任务完成')
    const schemaSql = await (await fetch(`${BASE}/api/export/jobs/${schemaJob.id}/download`)).text()
    check(
      schemaSql.includes('CREATE TABLE "t_one"') && !schemaSql.includes('INSERT INTO'),
      '只表结构整库导出包含建表、不包含 INSERT',
    )

    const dataJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'database',
          connectionId: conn.id,
          database: 'main',
          contentMode: 'data',
        })
      ).json,
    )
    const dataSql = await (await fetch(`${BASE}/api/export/jobs/${dataJob.id}/download`)).text()
    check(
      dataJob?.status === 'done' &&
        dataSql.includes('INSERT INTO "t_one"') &&
        !dataSql.includes('CREATE TABLE') &&
        !dataSql.includes('DROP TABLE'),
      '只数据整库导出包含 INSERT、不包含建表 / DROP',
    )

    const singleSchemaJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'table',
          connectionId: conn.id,
          database: 'main',
          schema: 'main',
          table: 't_one',
          format: 'sql',
          contentMode: 'schema',
        })
      ).json,
    )
    const singleSchema = await (await fetch(`${BASE}/api/export/jobs/${singleSchemaJob.id}/download`)).text()
    check(
      singleSchemaJob?.status === 'done' &&
        singleSchema.includes('CREATE TABLE "t_one"') &&
        !singleSchema.includes('INSERT INTO'),
      '单表 SQL 只表结构导出正确',
    )

    const singleAllJob = await waitJob(
      (
        await api('/api/export/jobs', 'POST', {
          kind: 'table',
          connectionId: conn.id,
          database: 'main',
          schema: 'main',
          table: 't_one',
          format: 'sql',
          contentMode: 'all',
        })
      ).json,
    )
    const singleAll = await (await fetch(`${BASE}/api/export/jobs/${singleAllJob.id}/download`)).text()
    check(
      singleAllJob?.status === 'done' &&
        singleAll.includes('CREATE TABLE "t_one"') &&
        singleAll.includes('INSERT INTO "t_one"'),
      '单表 SQL 表结构+数据导出同时包含两者',
    )

    console.log('5. 导入内容筛选与整体事务')
    const schemaImport = await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main&contentMode=schema`,
      'CREATE TABLE t_four (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO t_four (id, name) VALUES (1, \'a\');\n',
    )
    check(schemaImport.result?.ok === true && schemaImport.result?.succeeded === 1, '只表结构导入只执行 CREATE')
    const emptyCount = await api('/api/query', 'POST', {
      connectionId: conn.id,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_four',
      skipHistory: true,
    })
    check(String(emptyCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '0', '只表结构导入没有写入数据')

    const dataImport = await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main&contentMode=data`,
      'CREATE TABLE t_four (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO t_four (id, name) VALUES (1, \'a\');\n',
    )
    check(dataImport.result?.ok === true && dataImport.result?.succeeded === 1, '只数据导入跳过 CREATE、只执行 INSERT')
    const oneCount = await api('/api/query', 'POST', {
      connectionId: conn.id,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_four',
      skipHistory: true,
    })
    check(String(oneCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '1', '只数据导入后行数正确')

    const tableSql = await postNdjson(
      `/api/import/stream?connectionId=${conn.id}&database=main&schema=main&table=t_four&format=sql&contentMode=data&transaction=1`,
      'INSERT INTO t_four (id, name) VALUES (2, \'b\');\n',
    )
    check(
      tableSql.result?.ok === true && tableSql.result?.statements === 1,
      '单表 SQL 导入支持内容筛选 + 整体事务',
    )

    await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main&contentMode=schema`,
      'CREATE TABLE t_tx (id INTEGER PRIMARY KEY, name TEXT);',
    )
    const failedTx = await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main&contentMode=all&transaction=1`,
      'INSERT INTO t_tx (id, name) VALUES (1, \'x\');\nNOT VALID SQL;\n',
    )
    check(
      failedTx.result?.ok === false && failedTx.result?.rolledBack === true && failedTx.result?.failed === 1,
      '整体事务失败时回滚',
    )
    const txEmpty = await api('/api/query', 'POST', {
      connectionId: conn.id,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_tx',
      skipHistory: true,
    })
    check(String(txEmpty.json?.statements?.[0]?.rows?.[0]?.[0]) === '0', '整体事务回滚后表里没有写入')

    const committedTx = await postNdjson(
      `/api/import/database/stream?connectionId=${conn.id}&database=main&contentMode=data&transaction=1`,
      'INSERT INTO t_tx (id, name) VALUES (2, \'y\');\n',
    )
    check(committedTx.result?.ok === true && committedTx.result?.committed === true, '整体事务成功时提交')
    const txCount = await api('/api/query', 'POST', {
      connectionId: conn.id,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_tx',
      skipHistory: true,
    })
    check(String(txCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '1', '整体事务提交后数据落盘')

    console.log('6. 导入上限前后端一致')
    const serverConfig = fs.readFileSync(path.join(ROOT, 'server', 'config.js'), 'utf8')
    const webLimits = fs.readFileSync(path.join(ROOT, 'web', 'src', 'limits.ts'), 'utf8')
    check(
      /MAX_IMPORT_MB\s*=\s*100/.test(serverConfig) && /MAX_IMPORT_MB\s*=\s*100/.test(webLimits),
      '后端 server/config.js 与前端 web/src/limits.ts 都是 100MB',
    )
  } finally {
    try {
      server.kill()
    } catch {
      /* 已退出 */
    }
    await sleep(300)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }
}

main()
  .then(() => {
    console.log('')
    if (failures.length) {
      console.log(`✗ ${failures.length} 项未通过`)
      for (const item of failures) console.log(`   - ${item}`)
      process.exit(1)
    }
    console.log('✓ 全部通过')
    process.exit(0)
  })
  .catch((err) => {
    console.error('测试失败：', err)
    process.exit(1)
  })
