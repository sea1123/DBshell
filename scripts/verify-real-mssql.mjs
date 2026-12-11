/**
 * 真实 SQL Server 端到端（本机 SQLEXPRESS，TCP 1433，SQL 账号）：
 *   MSSQL_PASSWORD=... node scripts/verify-real-mssql.mjs
 * 需要测试库 DBSHELL_SQL_TEST 和 dbo.DBSHELL_MSSQL_TEST（alpha/beta），脚本不建表；
 * 只建/删临时连接，不动数据库数据。
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const PASSWORD = process.env.MSSQL_PASSWORD
const HOST = process.env.MSSQL_HOST || '127.0.0.1'
const PORT = Number(process.env.MSSQL_PORT || 1433)
const USER = process.env.MSSQL_USER || 'dbshell_verify'
const DATABASE = process.env.MSSQL_DATABASE || 'DBSHELL_SQL_TEST'
const TABLE = process.env.MSSQL_TABLE || 'DBSHELL_MSSQL_TEST'
const NAME = '__MSSQL Live__'
if (!PASSWORD) throw new Error('需要设置 MSSQL_PASSWORD 环境变量')

const failures = []
const consoleErrors = []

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
    if (conn.name === NAME) await fetch(`${BASE}/api/connections/${conn.id}`, { method: 'DELETE' })
  }
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await cleanup()
  const created = await fetch(`${BASE}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: NAME,
      driver: 'mssql',
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
      database: DATABASE,
    }),
  })
  if (!created.ok) throw new Error(`创建连接失败：HTTP ${created.status}`)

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

    const row = await page.evaluateHandle((name) => {
      return [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name)) ?? null
    }, NAME)
    check(Boolean(row.asElement()), '临时 SQL Server 连接出现在侧栏')
    await row.asElement().click()

    await page.waitForSelector(`[data-node="db"][data-name="${DATABASE}"]`, { timeout: 30000 })
    await page.click(`[data-node="db"][data-name="${DATABASE}"]`)
    await page.waitForFunction(
      (dbName) => {
        const db = [...document.querySelectorAll('[data-node="db"]')].find((el) => el.getAttribute('data-name') === dbName)
        return Boolean(db?.parentElement?.querySelector('[data-node="category"][data-name="tables"]'))
      },
      { timeout: 30000 },
      DATABASE,
    )
    await page.evaluate((dbName) => {
      const db = [...document.querySelectorAll('[data-node="db"]')].find((el) => el.getAttribute('data-name') === dbName)
      db?.parentElement?.querySelector('[data-node="category"][data-name="tables"]')?.click()
    }, DATABASE)
    await page.waitForSelector(`[data-node="table"][data-name="${TABLE}"]`, { timeout: 30000 })
    await page.click(`[data-node="table"][data-name="${TABLE}"]`)

    await page.waitForSelector('.view-tab', { timeout: 30000 })
    await page.waitForFunction(() => document.body.innerText.includes('alpha'), { timeout: 30000 })
    const body = await page.evaluate(() => document.body.innerText)
    check(body.includes('alpha') && body.includes('beta'), '数据页读到 alpha / beta')
    check(body.includes('只读'), '数据页显示只读')
    check((await page.$('[data-action="add-row"]')) === null, '不显示添加行')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-42-mssql-live.png') })

    const structureTab = await page.evaluateHandle(() =>
      [...document.querySelectorAll('.view-tab')].find((el) => (el.textContent || '').includes('结构')) ?? null,
    )
    await structureTab.asElement().click()
    await page.waitForSelector('.struct-col-row', { timeout: 30000 })
    const title = await page.$eval('.struct-col-row', (el) => el.getAttribute('title') || '')
    check(title.includes('暂不支持修改结构'), '结构页只读')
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
    console.log('✅ SQL Server 真实库端到端通过，截图 shots/verify-42-mssql-live.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
