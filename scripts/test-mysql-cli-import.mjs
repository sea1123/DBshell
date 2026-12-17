/**
 * 超大 SQL 脚本（>100MB）自动改用本机 mysql 命令行客户端 / 手动选择命令行的测试：
 *
 *   1. 纯单元：驱动判断、mysql 参数、密码选项文件转义；
 *   2. 接口集成（有可连通的本地 MySQL 时）：/api/import/database/cli 的 NDJSON 进度流、
 *      成功结果、失败结果、非 MySQL 驱动拒绝、缺失文件拒绝。
 *
 * 前置：本机有可执行的 mysql 客户端；本地 MySQL（cloud 库）可连。
 * 连接来源二选一：
 *   - DBSHELL_TEST_DATA=<DBShell 数据目录>：脚本只复制其中的 connections.json / key.bin
 *     到临时目录再起临时服务，不修改原目录；
 *   - 或环境变量 MYSQL_PASSWORD=...（可选 MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_DATABASE）。
 * 没有可用的 MySQL 时只跑纯单元部分并打印跳过，不算失败。
 *
 * 只用临时表 cloud.zz_ui_verify_tmp，结束时必然 DROP。
 * 用法：node scripts/test-mysql-cli-import.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import {
  buildMysqlCliArgs,
  mysqlCliCandidates,
  mysqlDefaultsFileContent,
  mysqlStderrErrorCount,
  supportsMysqlCliDriver,
} from '../server/mysql-cli.js'

const ROOT = path.resolve('.')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []

function check(ok, message) {
  console.log(`   ${ok ? '✓' : '✗'} ${message}`)
  if (!ok) failures.push(message)
}

function testPure() {
  console.log('1. 纯单元：参数与密码选项文件')
  check(
    ['mysql', 'mariadb', 'tidb'].every((driver) => supportsMysqlCliDriver(driver)) &&
      !supportsMysqlCliDriver('postgres') &&
      !supportsMysqlCliDriver('sqlite') &&
      !supportsMysqlCliDriver(''),
    '只有 MySQL / MariaDB / TiDB 允许走 mysql 命令行导入',
  )

  const content = mysqlDefaultsFileContent('p"a\\ss\nword')
  check(
    content === '[client]\npassword="p\\"a\\\\ss\\nword"\n',
    '密码选项文件会转义引号 / 反斜杠 / 换行',
  )

  const args = buildMysqlCliArgs({
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    database: 'cloud',
    stopOnError: false,
    defaultsFile: 'C:\\tmp\\client.cnf',
  })
  check(args[0] === '--defaults-extra-file=C:\\tmp\\client.cnf', '--defaults-extra-file 放在第一个参数')
  check(
    args.includes('--host=127.0.0.1') &&
      args.includes('--port=3306') &&
      args.includes('--user=root') &&
      args.includes('--database=cloud'),
    '主机 / 端口 / 用户 / 目标库参数正确',
  )
  check(
    args.includes('--protocol=TCP') && args.includes('--default-character-set=utf8mb4'),
    '强制 TCP 并使用 utf8mb4',
  )
  check(args.includes('--force'), '默认「遇错继续」加 --force')
  const stopArgs = buildMysqlCliArgs({
    host: 'h', port: 3306, user: 'u', database: 'db', stopOnError: true,
  })
  check(!stopArgs.includes('--force'), 'stopOnError 时不加 --force（mysql 默认遇错即停）')
  const txArgs = buildMysqlCliArgs({
    host: 'h', port: 3306, user: 'u', database: 'db', stopOnError: false, transaction: true,
  })
  check(
    txArgs.includes('--init-command=SET autocommit=0') && !txArgs.includes('--force'),
    '整体事务加 --init-command 且不加 --force',
  )
  check(!args.some((arg) => arg.includes('password')), '命令行参数里不出现密码')
  const noDb = buildMysqlCliArgs({ host: 'h', port: 3306, user: 'u', database: '' })
  check(!noDb.some((arg) => arg.startsWith('--database=')), '不选库时不传 --database')
  check(
    !noDb.some((arg) => arg.startsWith('--defaults-extra-file=')),
    '空密码时不传选项文件参数',
  )
  check(
    mysqlStderrErrorCount('ERROR 1064 (42000) at line 4: syntax error\nERROR 1146 (42S02) at line 9: no table') === 2 &&
      mysqlStderrErrorCount('mysql: [Warning] deprecated option') === 0,
    '能从 stderr 识别 mysql 的 ERROR 行（--force 退出码为 0 时也不能当成功）',
  )
}

function hasMysqlCli() {
  for (const candidate of mysqlCliCandidates()) {
    const result = spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true })
    if (!result.error && result.status === 0) return true
  }
  return false
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function readNdjson(res) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  let result = null
  let error = null
  const consume = (line) => {
    const text = line.trim()
    if (!text) return
    const event = JSON.parse(text)
    events.push(event)
    if (event.type === 'result') result = event.result
    if (event.type === 'error') error = event.error
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      consume(buffer.slice(0, index))
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) consume(buffer)
  return { events, result, error }
}

async function main() {
  testPure()

  const sourceDataDir = process.env.DBSHELL_TEST_DATA
  const useEnvCredentials = process.env.MYSQL_PASSWORD !== undefined
  if (!sourceDataDir && !useEnvCredentials) {
    console.log('2. 接口集成：跳过（没有 DBSHELL_TEST_DATA，也没有 MYSQL_PASSWORD）')
    return
  }
  if (!hasMysqlCli()) {
    console.log('2. 接口集成：跳过（没有找到可执行的 mysql 命令行客户端，可用 DBSHELL_MYSQL_CLI 指定）')
    return
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-cli-test-'))
  const dataDir = path.join(tempRoot, 'data')
  const workDir = path.join(tempRoot, 'work')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(workDir, { recursive: true })

  if (sourceDataDir) {
    const sourceFile = path.join(sourceDataDir, 'connections.json')
    if (!fs.existsSync(sourceFile)) {
      throw new Error(`DBSHELL_TEST_DATA 里没有 connections.json：${sourceDataDir}`)
    }
    fs.copyFileSync(sourceFile, path.join(dataDir, 'connections.json'))
    const keyFile = path.join(sourceDataDir, 'key.bin')
    if (fs.existsSync(keyFile)) fs.copyFileSync(keyFile, path.join(dataDir, 'key.bin'))
  }

  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const env = {
    ...process.env,
    DBSHELL_DATA: dataDir,
    PORT: String(port),
    DBSHELL_NO_OPEN: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  const request = async (pathname, method = 'GET', body) => {
    const res = await fetch(`${base}${pathname}`, {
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
    return { status: res.status, json, text, res }
  }

  let mysqlConn = null
  let sqliteConnId = null
  try {
    let ready = false
    for (let i = 0; i < 100; i += 1) {
      try {
        const res = await fetch(`${base}/api/meta`)
        if (res.ok) {
          ready = true
          break
        }
      } catch {
        /* 还没起来 */
      }
      await sleep(150)
    }
    if (!ready) throw new Error('临时服务没有在 15 秒内启动')

    const database = process.env.MYSQL_DATABASE || 'cloud'
    if (sourceDataDir) {
      const list = await request('/api/connections')
      const candidates = (list.json?.connections || []).filter(
        (item) =>
          ['mysql', 'mariadb', 'tidb'].includes(item.driver) &&
          ['127.0.0.1', 'localhost'].includes(item.host),
      )
      for (const candidate of candidates) {
        try {
          const dbs = await request(`/api/connections/${candidate.id}/databases`)
          if (dbs.json?.databases?.some((item) => item.name === database)) {
            mysqlConn = candidate
            break
          }
        } catch {
          /* 连不上就换下一个 */
        }
      }
    } else {
      const created = await request('/api/connections', 'POST', {
        name: '__mysql_cli_test__',
        driver: 'mysql',
        host: process.env.MYSQL_HOST || '127.0.0.1',
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER || 'root',
        password: process.env.MYSQL_PASSWORD || '',
        database,
        file: '',
      })
      if (created.status === 200) mysqlConn = created.json?.connection
    }

    if (!mysqlConn) {
      console.log(`2. 接口集成：跳过（没有找到能连上 ${database} 库的本机 MySQL 连接）`)
      return
    }

    console.log('2. 接口集成：/api/import/database/cli')
    const sqlFile = path.join(workDir, 'cli-import.sql')
    fs.writeFileSync(
      sqlFile,
      [
        'DROP TABLE IF EXISTS zz_ui_verify_tmp;',
        'CREATE TABLE zz_ui_verify_tmp (id INT PRIMARY KEY, name VARCHAR(50));',
        "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (1, 'cli-一'), (2, 'cli-二');",
        '',
      ].join('\n'),
      'utf8',
    )

    const runSql = async (sql) =>
      request('/api/query', 'POST', {
        connectionId: mysqlConn.id,
        database,
        sql,
        skipHistory: true,
      })
    await runSql(`DROP TABLE IF EXISTS ${database}.zz_ui_verify_tmp`)

    const imported = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: sqlFile,
      }),
    })
    check(imported.status === 200, '接口返回 200（NDJSON 进度流）')
    const parsed = await readNdjson(imported)
    check(parsed.events.some((event) => event.type === 'phase' && event.phase === 'cli'), '有 cli phase 事件')
    check(parsed.events.some((event) => event.type === 'start' && event.phase === 'cli'), '有 cli start 事件')
    check(
      parsed.events.some(
        (event) =>
          event.type === 'progress' &&
          event.phase === 'cli' &&
          typeof event.percent === 'number' &&
          event.totalBytes === fs.statSync(sqlFile).size,
      ),
      '有带总字节数的 cli 进度事件',
    )
    check(
      parsed.result?.ok === true &&
        parsed.result?.mode === 'cli' &&
        parsed.result?.exitCode === 0 &&
        parsed.result?.bytes === fs.statSync(sqlFile).size &&
        typeof parsed.result?.durationMs === 'number',
      '最终结果：ok / mode=cli / exitCode=0 / 字节数 / 用时',
    )
    check(!parsed.error, '成功导入没有 error 事件')

    const counted = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(counted.json?.statements?.[0]?.rows?.[0]?.[0]) === '2',
      'mysql 客户端确实把 2 行写进了表',
    )

    const badFile = path.join(workDir, 'bad.sql')
    fs.writeFileSync(badFile, 'THIS IS NOT VALID SQL;\n', 'utf8')
    const failed = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: badFile,
        stopOnError: true,
      }),
    })
    check(failed.status === 200, '失败的 SQL 也返回 200 进度流（错误放在 NDJSON 的 error 事件里）')
    const failedParsed = await readNdjson(failed)
    check(!failedParsed.result && Boolean(failedParsed.error?.message), '错误语句返回 error 事件')
    check(
      String(failedParsed.error?.message || '').includes('mysql 命令行导入失败'),
      '错误信息标明是 mysql 命令行导入失败',
    )
    check(
      String(failedParsed.error?.message || '').includes('ERROR'),
      '错误信息带上了 mysql 客户端的 stderr',
    )

    console.log('3. --force（遇错继续）时通过 stderr 识别错误')
    const mixedFile = path.join(workDir, 'mixed.sql')
    fs.writeFileSync(
      mixedFile,
      [
        'DROP TABLE IF EXISTS zz_ui_verify_tmp;',
        'CREATE TABLE zz_ui_verify_tmp (id INT PRIMARY KEY, name VARCHAR(50));',
        "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (1, 'before');",
        'THIS IS NOT VALID SQL;',
        "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (2, 'after');",
        '',
      ].join('\n'),
      'utf8',
    )
    const mixed = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: mixedFile,
        stopOnError: false,
      }),
    })
    const mixedParsed = await readNdjson(mixed)
    check(!mixedParsed.result && Boolean(mixedParsed.error?.message), '--force 下有报错仍返回 error 事件')
    check(
      String(mixedParsed.error?.message || '').includes('已按「遇错继续」执行后续语句'),
      '错误提示说明已按「遇错继续」执行后续语句',
    )
    const mixedCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(mixedCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '2',
      '--force 下出错语句之后的语句确实执行了',
    )

    console.log('4. 内容筛选与整体事务')
    const contentFile = path.join(workDir, 'content.sql')
    fs.writeFileSync(
      contentFile,
      [
        'DROP TABLE IF EXISTS zz_ui_verify_tmp;',
        'CREATE TABLE zz_ui_verify_tmp (id INT PRIMARY KEY, name VARCHAR(50));',
        "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (10, 'ten'), (11, 'eleven');",
        '',
      ].join('\n'),
      'utf8',
    )
    const schemaOnly = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: contentFile,
        contentMode: 'schema',
      }),
    })
    const schemaParsed = await readNdjson(schemaOnly)
    check(
      schemaParsed.result?.ok === true && schemaParsed.result?.contentMode === 'schema',
      '只表结构导入成功',
    )
    const schemaCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(schemaCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '0',
      '只表结构导入不会写入数据',
    )

    const dataOnly = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: contentFile,
        contentMode: 'data',
      }),
    })
    const dataParsed = await readNdjson(dataOnly)
    check(
      dataParsed.result?.ok === true && dataParsed.result?.contentMode === 'data',
      '只数据导入成功（已存在的表不会被 CREATE 打扰）',
    )
    const dataCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(dataCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '2',
      '只数据导入写入了 2 行',
    )

    const txBadFile = path.join(workDir, 'tx-bad.sql')
    fs.writeFileSync(
      txBadFile,
      "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (20, 'twenty');\nTHIS IS NOT VALID SQL;\n",
      'utf8',
    )
    const txBad = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: txBadFile,
        transaction: true,
      }),
    })
    const txBadParsed = await readNdjson(txBad)
    check(
      !txBadParsed.result && String(txBadParsed.error?.message || '').includes('整体事务'),
      '整体事务失败返回带事务说明的错误',
    )
    const txBadCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(txBadCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '2',
      '整体事务失败后前面插入的行已回滚',
    )

    const txOkFile = path.join(workDir, 'tx-ok.sql')
    fs.writeFileSync(
      txOkFile,
      "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (21, 'twenty-one');\n",
      'utf8',
    )
    const txOk = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: txOkFile,
        contentMode: 'data',
        transaction: true,
      }),
    })
    const txOkParsed = await readNdjson(txOk)
    check(
      txOkParsed.result?.ok === true && txOkParsed.result?.transaction?.committed === true,
      '整体事务成功时提交',
    )
    const txOkCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(txOkCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '3',
      '整体事务提交后数据落库',
    )

    const bomFile = path.join(workDir, 'bom.sql')
    fs.writeFileSync(
      bomFile,
      `\uFEFFINSERT INTO zz_ui_verify_tmp (id, name) VALUES (30, 'bom');\n`,
      'utf8',
    )
    const bomImported = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: bomFile,
        contentMode: 'data',
      }),
    })
    const bomParsed = await readNdjson(bomImported)
    check(bomParsed.result?.ok === true, '带 UTF-8 BOM 的 SQL 文件也能导入')
    const bomCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(bomCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '4',
      'BOM 文件里的 INSERT 生效',
    )

    const txDdlFile = path.join(workDir, 'tx-ddl.sql')
    fs.writeFileSync(
      txDdlFile,
      [
        'DROP TABLE IF EXISTS zz_ui_verify_tmp;',
        'CREATE TABLE zz_ui_verify_tmp (id INT PRIMARY KEY, name VARCHAR(50));',
        "INSERT INTO zz_ui_verify_tmp (id, name) VALUES (40, 'tx-ddl');",
        'THIS IS NOT VALID SQL;',
        '',
      ].join('\n'),
      'utf8',
    )
    const txDdl = await fetch(`${base}/api/import/database/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionId: mysqlConn.id,
        database,
        filePath: txDdlFile,
        transaction: true,
      }),
    })
    const txDdlParsed = await readNdjson(txDdl)
    check(!txDdlParsed.result && Boolean(txDdlParsed.error?.message), '含 DDL 的整体事务失败也返回 error')
    const txDdlCount = await runSql(`SELECT COUNT(*) FROM ${database}.zz_ui_verify_tmp`)
    check(
      String(txDdlCount.json?.statements?.[0]?.rows?.[0]?.[0]) === '0',
      '整体事务里 DDL 之后的 INSERT 会回滚（DDL 本身隐式提交）',
    )

    const missing = await request('/api/import/database/cli', 'POST', {
      connectionId: mysqlConn.id,
      database,
      filePath: path.join(workDir, 'not-exist.sql'),
    })
    check(
      missing.status === 400 && String(missing.json?.error?.message || '').includes('找不到 SQL 文件'),
      '缺少 SQL 文件返回 400 中文提示',
    )

    const relative = await request('/api/import/database/cli', 'POST', {
      connectionId: mysqlConn.id,
      database,
      filePath: 'relative.sql',
    })
    check(
      relative.status === 400 && String(relative.json?.error?.message || '').includes('绝对路径'),
      '相对路径被拒绝',
    )

    const sqlitePath = path.join(workDir, 'not-mysql.db')
    fs.writeFileSync(sqlitePath, '')
    const sqliteCreated = await request('/api/connections', 'POST', {
      name: '__mysql_cli_test_sqlite__',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file: sqlitePath,
    })
    sqliteConnId = sqliteCreated.json?.connection?.id || null
    const unsupported = await request('/api/import/database/cli', 'POST', {
      connectionId: sqliteConnId,
      filePath: sqlFile,
    })
    check(
      unsupported.status === 400 &&
        String(unsupported.json?.error?.message || '').includes('只有 MySQL / MariaDB / TiDB'),
      '非 MySQL 连接返回 400 中文提示',
    )
  } finally {
    try {
      if (mysqlConn) {
        const database = process.env.MYSQL_DATABASE || 'cloud'
        await fetch(`${base}/api/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionId: mysqlConn.id,
            database,
            sql: `DROP TABLE IF EXISTS ${database}.zz_ui_verify_tmp`,
            skipHistory: true,
          }),
        })
      }
    } catch {
      /* 清理失败不覆盖主结论 */
    }
    try {
      if (sqliteConnId) {
        await fetch(`${base}/api/connections/${sqliteConnId}`, { method: 'DELETE' })
      }
    } catch {
      /* 忽略 */
    }
    try {
      server.kill()
    } catch {
      /* 已退出 */
    }
    await sleep(300)
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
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
