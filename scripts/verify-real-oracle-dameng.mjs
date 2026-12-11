/**
 * 真实 Oracle / 达梦端到端（本机已安装实例）：
 * 通过 API 建临时连接（密码从环境变量读，不写进仓库），UI 里展开 schema/表、打开数据、结构页，
 * 验证完删掉临时连接。
 *
 * 前置：
 *   - Oracle 有 SYSTEM.DBSHELL_ORACLE_TEST（ID/NAME/CREATED_AT/REMARK，至少 alpha/beta 两行）
 *   - 达梦有 SYSDBA.DBSHELL_DM_TEST（同结构）
 *   脚本不建表/删表，避免在用户库执行 DDL；本机验证用的临时表已手工清理。
 *
 * 用法：
 *   ORA_PASSWORD=... DM_PASSWORD=... node scripts/verify-real-oracle-dameng.mjs
 * 前置：npm run build + 3001 服务 + 已安装 dmdb（或 DBSHELL_DMDB_PATH）。
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const failures = []
const consoleErrors = []

const ORA_PASSWORD = process.env.ORA_PASSWORD
const DM_PASSWORD = process.env.DM_PASSWORD
if (!ORA_PASSWORD || !DM_PASSWORD) throw new Error('需要设置 ORA_PASSWORD / DM_PASSWORD 环境变量')

const CONNECTIONS = [
  {
    name: '__Oracle Live__',
    driver: 'oracle',
    host: '127.0.0.1',
    port: 1521,
    user: 'system',
    password: ORA_PASSWORD,
    database: 'FREEPDB1',
    schema: 'SYSTEM',
    table: 'DBSHELL_ORACLE_TEST',
    shot: 'verify-40-oracle-live.png',
  },
  {
    name: '__Dameng Live__',
    driver: 'dameng',
    host: '127.0.0.1',
    port: 5236,
    user: 'SYSDBA',
    password: DM_PASSWORD,
    database: 'SYSDBA',
    schema: 'SYSDBA',
    table: 'DBSHELL_DM_TEST',
    shot: 'verify-41-dameng-live.png',
  },
]

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

async function cleanup() {
  const { connections } = await fetch(`${BASE}/api/connections`).then((response) => response.json())
  for (const conn of connections) {
    if (conn.name === '__Oracle Live__' || conn.name === '__Dameng Live__') {
      await fetch(`${BASE}/api/connections/${conn.id}`, { method: 'DELETE' })
    }
  }
}

async function createConnections() {
  for (const item of CONNECTIONS) {
    const response = await fetch(`${BASE}/api/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: item.name,
        driver: item.driver,
        host: item.host,
        port: item.port,
        user: item.user,
        password: item.password,
        database: item.database,
      }),
    })
    if (!response.ok) throw new Error(`创建 ${item.name} 失败：HTTP ${response.status}`)
  }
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

async function openTable(page, item) {
  console.log(`== ${item.driver} 真实库`)
  const connRow = await page.evaluateHandle((name) => {
    return [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name)) ?? null
  }, item.name)
  check(Boolean(connRow.asElement()), `${item.name} 出现在侧栏`)
  await connRow.asElement().click()

  await page.waitForSelector(`[data-node="db"][data-name="${item.schema}"]`, { timeout: 30000 })
  await page.click(`[data-node="db"][data-name="${item.schema}"]`)
  // 多个连接可能都展开了，按库节点找到它自己的「表」分类，别点到别的连接
  await page.waitForFunction(
    (dbName) => {
      const db = [...document.querySelectorAll('[data-node="db"]')].find((el) => el.getAttribute('data-name') === dbName)
      return Boolean(db?.parentElement?.querySelector('[data-node="category"][data-name="tables"]'))
    },
    { timeout: 30000 },
    item.schema,
  )
  await page.evaluate((dbName) => {
    const db = [...document.querySelectorAll('[data-node="db"]')].find((el) => el.getAttribute('data-name') === dbName)
    const category = db?.parentElement?.querySelector('[data-node="category"][data-name="tables"]')
    category?.click()
  }, item.schema)
  await page.waitForSelector(`[data-node="table"][data-name="${item.table}"]`, { timeout: 30000 })
  await page.click(`[data-node="table"][data-name="${item.table}"]`)

  await page.waitForSelector('.view-tab', { timeout: 30000 })
  await page.waitForFunction(() => document.body.innerText.includes('alpha'), { timeout: 30000 })
  const body = await page.evaluate(() => document.body.innerText)
  check(body.includes('alpha') && body.includes('beta'), `${item.driver} 数据页读到 alpha / beta`)
  check(body.includes('只读'), `${item.driver} 数据页显示只读`)
  check((await page.$('[data-action="add-row"]')) === null, `${item.driver} 不显示添加行`)
  await page.screenshot({ path: path.join(SHOT_DIR, item.shot) })

  const structureTab = await page.evaluateHandle(() =>
    [...document.querySelectorAll('.view-tab')].find((el) => (el.textContent || '').includes('结构')) ?? null,
  )
  await structureTab.asElement().click()
  await page.waitForSelector('.struct-col-row', { timeout: 30000 })
  const title = await page.$eval('.struct-col-row', (el) => el.getAttribute('title') || '')
  check(title.includes('暂不支持修改结构'), `${item.driver} 结构页只读`)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await cleanup()
  await createConnections()

  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })

  try {
    const page = await browser.newPage()
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')
    await sleep(500)

    for (const item of CONNECTIONS) await openTable(page, item)

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    await browser.close()
    await cleanup()
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过：`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ Oracle / 达梦真实库端到端通过，截图 shots/verify-40 / 41')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
