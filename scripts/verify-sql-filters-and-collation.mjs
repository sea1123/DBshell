/**
 * 本轮三项用户反馈的端到端自检（自带临时服务 + 临时数据目录，不碰真实连接）：
 *
 *   1. 大 SQL 脚本导入：超过旧 4MB JSON 上限（约 5MB 注释 + 两条语句）能正常导入 SQLite。
 *   2. SQL 历史 / 操作审计：按当前连接过滤，工具栏右上角显示红色当前连接；
 *      诊断页去掉数据库下拉，慢 SQL / 锁按连接（不限定数据库）请求，同样显示当前连接。
 *   3. 新建数据库：MySQL 系连接的「排序规则」是下拉框（不是输入框），选项来自服务端；
 *      切换字符集后排序规则跟着换，SQL 预览带上选中的 COLLATE。
 *
 * 历史/审计数据直接写临时数据目录；模拟 MySQL 连接的接口用请求拦截返回假数据，
 * 这样脚本不需要本机真有 MySQL，也不要求 3001 端口有服务。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-sql-filters-and-collation.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve('.')
const SHOT_DIR = path.join(ROOT, 'shots')
const PORT = Number(process.env.PORT || 3138)
const BASE = `http://127.0.0.1:${PORT}`
const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

function findBrowser() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('找不到浏览器，可设置 CHROME_PATH 环境变量')
}

async function waitForServer() {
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

async function waitUntil(fn, message, timeoutMs = 12000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`等待超时：${message}`)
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

async function clickByText(page, selector, text) {
  const handle = await page.evaluateHandle(
    (sel, txt) => [...document.querySelectorAll(sel)].find((el) => (el.textContent || '').includes(txt)) ?? null,
    selector,
    text,
  )
  const element = handle.asElement()
  if (!element) throw new Error(`找不到文本包含「${text}」的 ${selector}`)
  await element.click()
}

const ALL_SLOW = [
  {
    startTime: '2026-12-14 20:00:00',
    queryTime: 1.2,
    lockTime: 0,
    rowsExamined: 10,
    rowsSent: 1,
    database: 'db_one',
    sql: 'SELECT * FROM t1',
  },
  {
    startTime: '2026-12-14 20:01:00',
    queryTime: 2.4,
    lockTime: 0.1,
    rowsExamined: 20,
    rowsSent: 2,
    database: 'db_two',
    sql: 'SELECT * FROM t2',
  },
]

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sqlfilters-'))
  const sqliteFile = path.join(dataDir, 'import-target.db')

  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const seed = new SQL.Database()
  seed.run('CREATE TABLE seed_keep (id INTEGER PRIMARY KEY)')
  fs.writeFileSync(sqliteFile, Buffer.from(seed.export()))
  seed.close()

  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  let browser
  try {
    await waitForServer()

    const sqliteConn = (
      await api('/api/connections', 'POST', {
        name: '导入测试',
        driver: 'sqlite',
        host: '',
        port: 0,
        user: '',
        password: '',
        database: '',
        file: sqliteFile,
      })
    ).json.connection
    const fakeConn = (
      await api('/api/connections', 'POST', {
        name: '模拟 MySQL',
        driver: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        user: 'root',
        password: 'fake',
        database: 'db_one',
        ssl: false,
      })
    ).json.connection

    // 历史 / 审计记录：当前连接两条，另有一条属于别的连接（不应该出现）
    const now = Date.now()
    fs.writeFileSync(
      path.join(dataDir, 'sql-history.json'),
      JSON.stringify([
        {
          id: 'h1',
          at: now - 3000,
          kind: 'select',
          sql: 'SELECT 1 FROM t_alpha',
          database: 'db_one',
          connectionId: fakeConn.id,
          connectionName: '模拟 MySQL',
          driver: 'mysql',
          durationMs: 5,
          status: 'ok',
        },
        {
          id: 'h2',
          at: now - 2000,
          kind: 'ddl',
          sql: 'CREATE TABLE t_beta (id INT)',
          database: 'db_two',
          connectionId: fakeConn.id,
          connectionName: '模拟 MySQL',
          driver: 'mysql',
          durationMs: 8,
          status: 'ok',
        },
        {
          id: 'h3',
          at: now - 1500,
          kind: 'select',
          sql: 'SELECT 99 FROM other_conn',
          database: 'other_db',
          connectionId: 'other-connection',
          connectionName: '别的连接',
          driver: 'mysql',
          durationMs: 3,
          status: 'ok',
        },
      ]),
    )
    fs.writeFileSync(
      path.join(dataDir, 'audit-log.json'),
      JSON.stringify([
        {
          id: 'a1',
          at: now - 1000,
          op: 'update',
          connectionId: fakeConn.id,
          connectionName: '模拟 MySQL',
          database: 'db_one',
          schema: 'db_one',
          table: 't_alpha',
          summary: '修改 t_alpha',
          detail: { key: { id: 1 } },
          affected: 1,
        },
        {
          id: 'a2',
          at: now - 900,
          op: 'delete',
          connectionId: fakeConn.id,
          connectionName: '模拟 MySQL',
          database: 'db_two',
          schema: 'db_two',
          table: 't_beta',
          summary: '删除 t_beta',
          detail: { key: { id: 2 } },
          affected: 2,
        },
        {
          id: 'a3',
          at: now - 800,
          op: 'update',
          connectionId: 'other-connection',
          connectionName: '别的连接',
          database: 'other_db',
          schema: 'other_db',
          table: 't_other',
          summary: '修改 t_other',
          detail: { key: { id: 9 } },
          affected: 1,
        },
      ]),
    )

    console.log('1. 大 SQL 脚本导入（超过旧的 4MB JSON 上限）')
    const content =
      `-- ${'x'.repeat(5 * 1024 * 1024)}\n` +
      "CREATE TABLE big_import (id INTEGER PRIMARY KEY, name TEXT);\n" +
      "INSERT INTO big_import (id, name) VALUES (1, 'ok');"
    const imported = await api('/api/import/database', 'POST', {
      connectionId: sqliteConn.id,
      content,
      stopOnError: true,
    })
    check(imported.status === 200 && imported.json?.ok === true, `5MB SQL 脚本导入成功（HTTP ${imported.status}）`)
    check(
      imported.json?.succeeded === 2 && imported.json?.failed === 0,
      `2 条语句全部执行（成功 ${imported.json?.succeeded} / 失败 ${imported.json?.failed}）`,
    )
    const checked = await api('/api/query', 'POST', {
      connectionId: sqliteConn.id,
      sql: 'SELECT COUNT(*) AS n FROM big_import',
      skipHistory: true,
    })
    const count = checked.json?.statements?.[0]?.rows?.[0]?.[0]
    check(String(count) === '1', `导入的数据确实落库（COUNT=${count}）`)

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1500, height: 900 },
    })
    const page = await browser.newPage()
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    const slowRequests = []
    const lockRequests = []
    let collationRequests = 0

    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      const method = request.method()
      const pathname = url.pathname
      const respond = (body) =>
        request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

      if (method === 'GET' && pathname === `/api/connections/${fakeConn.id}/databases`) {
        respond({
          databases: [
            { name: 'db_one', charset: 'utf8mb4', system: false },
            { name: 'db_two', charset: 'utf8mb4', system: false },
          ],
          serverVersion: '8.0.40',
        })
        return
      }
      if (method === 'GET' && pathname === `/api/connections/${fakeConn.id}/collations`) {
        collationRequests += 1
        respond({
          charsets: [
            { name: 'utf8mb4', defaultCollation: 'utf8mb4_0900_ai_ci' },
            { name: 'gbk', defaultCollation: 'gbk_chinese_ci' },
          ],
          collations: [
            { name: 'utf8mb4_0900_ai_ci', charset: 'utf8mb4', default: true },
            { name: 'utf8mb4_general_ci', charset: 'utf8mb4', default: false },
            { name: 'gbk_chinese_ci', charset: 'gbk', default: true },
            { name: 'gbk_bin', charset: 'gbk', default: false },
          ],
        })
        return
      }
      if (method === 'POST' && pathname === '/api/slow-queries') {
        const body = JSON.parse(request.postData() || '{}')
        slowRequests.push(body)
        const wanted = String(body.database || '')
        respond({
          ok: true,
          available: true,
          items: ALL_SLOW.filter((item) => !wanted || item.database === wanted),
          config: { source: 'fake.slow_log', slowQueryLog: 'ON', logOutput: 'FILE,TABLE' },
        })
        return
      }
      if (method === 'POST' && pathname === '/api/locks') {
        lockRequests.push(JSON.parse(request.postData() || '{}'))
        respond({
          ok: true,
          available: true,
          transactions: [],
          sessions: [],
          waits: [],
          notes: [],
          toggles: {},
          summary: { transactions: 0, sessions: 0, waits: 0 },
        })
        return
      }
      if (method === 'POST' && pathname === '/api/binlog') {
        respond({ ok: true, available: false, reason: '模拟未开启', hint: '', config: {} })
        return
      }
      if (method === 'POST' && pathname === '/api/rollback/info') {
        respond({ ok: true, available: false, source: 'binlog', label: 'MySQL binlog', reason: '模拟不可用' })
        return
      }
      void request.continue()
    })

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    await page.waitForSelector('.conn-row', { timeout: 15000 })

    // 切到模拟 MySQL 连接，等它的库列表（拦截的假数据）出来
    await page.click('.conn-row[data-name="模拟 MySQL"]')
    await page.waitForSelector('[data-node="db"][data-name="db_one"]', { timeout: 15000 })

    console.log('2. SQL 历史：跟随当前连接，右上角显示红色连接')
    await page.click('[data-action="open-history"]')
    await page.waitForSelector('.tool-host [data-tool-connection]', { timeout: 10000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-history-row]').length === 2, { timeout: 10000 })
    const historyUi = await page.evaluate(() => {
      const badge = document.querySelector('.tool-host [data-tool-connection]')
      return {
        hasDatabaseFilter: Boolean(document.querySelector('[data-history-database]')),
        label: badge?.textContent?.trim() || '',
        color: badge ? getComputedStyle(badge).color : '',
        text: [...document.querySelectorAll('[data-history-row]')].map((row) => row.textContent || '').join('\n'),
      }
    })
    check(!historyUi.hasDatabaseFilter, '历史页没有数据库筛选下拉')
    check(historyUi.label.includes('当前连接：模拟 MySQL'), `历史右上角显示当前连接（${historyUi.label}）`)
    check(historyUi.color === 'rgb(217, 45, 32)', `当前连接文字是红色（${historyUi.color}）`)
    check(
      historyUi.text.includes('SELECT 1 FROM t_alpha') &&
        historyUi.text.includes('CREATE TABLE t_beta') &&
        !historyUi.text.includes('other_conn'),
      '历史只显示当前连接的记录',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sqlfilters-01-history.png') })

    console.log('3. 操作审计：跟随当前连接，右上角显示红色连接')
    await page.click('[data-action="open-audit"]')
    await page.waitForSelector('.tool-host [data-tool-connection]', { timeout: 10000 })
    await page.waitForFunction(() => document.querySelectorAll('.tool-table tbody tr').length === 2, { timeout: 10000 })
    const auditTable = await page.evaluate(() => ({
      headers: [...document.querySelectorAll('.tool-table thead th')].map((el) => el.textContent?.trim() || ''),
      hasDatabaseFilter: Boolean(document.querySelector('[data-audit-database]')),
      label: document.querySelector('.tool-host [data-tool-connection]')?.textContent?.trim() || '',
      color: getComputedStyle(document.querySelector('.tool-host [data-tool-connection]')).color,
      text: [...document.querySelectorAll('.tool-table tbody tr')].map((row) => row.textContent || '').join('\n'),
    }))
    check(!auditTable.hasDatabaseFilter, '审计页没有数据库筛选下拉')
    check(auditTable.label.includes('当前连接：模拟 MySQL'), `审计右上角显示当前连接（${auditTable.label}）`)
    check(auditTable.color === 'rgb(217, 45, 32)', `审计当前连接文字是红色（${auditTable.color}）`)
    check(auditTable.headers.includes('数据库'), '审计表格增加「数据库」列')
    check(
      auditTable.text.includes('删除 t_beta') && !auditTable.text.includes('t_other'),
      '审计只显示当前连接的记录',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sqlfilters-02-audit.png') })

    console.log('4. 诊断：去掉数据库筛选，慢 SQL / 锁按连接查询，右上角显示红色连接')
    await page.click('[data-action="open-diagnose"]')
    await page.waitForSelector('.tool-host [data-tool-connection]', { timeout: 15000 })
    await waitUntil(
      () => slowRequests.some((body) => body.connectionId === fakeConn.id && body.database === ''),
      '慢 SQL 请求不再限定数据库（database 为空字符串）',
    )
    const diagnoseUi = await page.evaluate(() => {
      const badge = document.querySelector('.tool-host [data-tool-connection]')
      return {
        hasDatabaseFilter: Boolean(document.querySelector('[data-diag-database]')),
        label: badge?.textContent?.trim() || '',
        color: badge ? getComputedStyle(badge).color : '',
      }
    })
    check(!diagnoseUi.hasDatabaseFilter, '诊断页没有数据库筛选下拉')
    check(diagnoseUi.label.includes('当前连接：模拟 MySQL'), `诊断右上角显示当前连接（${diagnoseUi.label}）`)
    check(diagnoseUi.color === 'rgb(217, 45, 32)', `诊断当前连接文字是红色（${diagnoseUi.color}）`)
    check(
      lockRequests.some((body) => body.connectionId === fakeConn.id && body.database === ''),
      '锁与事务请求也不再限定数据库',
    )
    await page.waitForFunction(
      () => document.querySelectorAll('.tool-table tbody tr').length === 2,
      { timeout: 10000 },
    )
    check(true, '慢 SQL 显示连接下所有库的记录')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sqlfilters-03-diagnose.png') })

    console.log('5. 新建数据库：排序规则下拉框')
    const openedMenu = await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="模拟 MySQL"]')
      const button = row?.querySelector('button[title="更多操作"]')
      button?.click()
      return Boolean(button)
    })
    check(openedMenu, '打开模拟 MySQL 连接菜单')
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '新建数据库')
    await page.waitForSelector('[data-collation-select]', { timeout: 10000 })
    await waitUntil(() => collationRequests > 0, '应请求 /collations 拿真实列表')
    await page.waitForFunction(
      () => (document.querySelector('[data-collation-select]')?.options[0]?.textContent || '').includes('utf8mb4_0900_ai_ci'),
      { timeout: 10000 },
    )
    const collationInfo = await page.evaluate(() => {
      const charset = document.querySelector('[data-charset-select]')
      const collation = document.querySelector('[data-collation-select]')
      return {
        charsetTag: charset?.tagName,
        collationTag: collation?.tagName,
        charsetOptions: [...charset.options].map((option) => option.value),
        collationOptions: [...collation.options].map((option) => option.value),
        defaultLabel: collation.options[0]?.textContent || '',
      }
    })
    check(collationInfo.collationTag === 'SELECT', '排序规则是下拉框（select）而不是输入框')
    check(collationInfo.charsetOptions.includes('utf8mb4') && collationInfo.charsetOptions.includes('gbk'),
      `字符集下拉来自服务端列表（${collationInfo.charsetOptions.join(' / ')}）`)
    check(collationInfo.defaultLabel.includes('utf8mb4_0900_ai_ci'), '默认项显示当前字符集的默认排序规则')
    check(collationInfo.collationOptions.includes('utf8mb4_general_ci'), '排序规则选项包含服务端返回的 utf8mb4_general_ci')

    await page.select('[data-charset-select]', 'gbk')
    await page.waitForFunction(
      () => {
        const collation = document.querySelector('[data-collation-select]')
        return [...collation.options].some((option) => option.value === 'gbk_chinese_ci') &&
          ![...collation.options].some((option) => option.value === 'utf8mb4_general_ci') &&
          (collation.options[0]?.textContent || '').includes('gbk_chinese_ci')
      },
      { timeout: 10000 },
    )
    await page.select('[data-collation-select]', 'gbk_chinese_ci')
    await page.waitForFunction(
      () => (document.querySelector('.modal .designer-hint')?.textContent || '').includes('COLLATE gbk_chinese_ci'),
      { timeout: 10000 },
    )
    check(true, '切换字符集排序规则跟着换，SQL 预览带上 COLLATE')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sqlfilters-04-collation.png') })

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.kill()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }

  console.log('')
  if (failures.length) {
    console.log(`✗ ${failures.length} 项未通过：`)
    for (const item of failures) console.log(`   - ${item}`)
    process.exit(1)
  }
  console.log('✓ 全部通过，截图在 shots/verify-sqlfilters-0*.png')
}

main().catch((err) => {
  console.error('验证脚本失败：', err)
  process.exit(1)
})
