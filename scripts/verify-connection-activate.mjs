/**
 * 侧栏点连接 = 把该连接设为当前连接（回归测试）。
 *
 * 场景（用户反馈）：已经开着一个 SQL Server 的查询标签，
 * 再点侧栏的达梦连接，高亮/状态栏/之后的新建查询仍然停在 SQL Server。
 *
 * 期望：点连接行后
 *   1. 该连接行高亮；
 *   2. 状态栏显示该连接；
 *   3. 之前选中的「别的连接的库」被清掉（搜索框回到未选中状态）；
 *   4. 新建查询用这个连接；
 *   5. 再点回原来的标签，高亮跟回标签所属连接。
 *
 * 脚本自己起一个临时服务（独立数据目录 + 两个 SQLite 连接），
 * 不读写用户的真实连接配置。用法：
 *   npm run build
 *   node scripts/verify-connection-activate.mjs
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
const PORT = Number(process.env.PORT || 3129)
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

async function makeSqliteDb(file, table) {
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, name TEXT)`)
  fs.writeFileSync(file, Buffer.from(db.export()))
  db.close()
}

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`${BASE}/api/meta`)
      if (response.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(250)
  }
  throw new Error('临时服务没有在 20 秒内启动')
}

async function addConnection(name, file) {
  const response = await fetch(`${BASE}/api/connections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, driver: 'sqlite', file }),
  })
  if (!response.ok) throw new Error(`创建连接失败：${response.status} ${await response.text()}`)
  return (await response.json()).connection
}

async function clickConn(page, name) {
  const clicked = await page.evaluate((connName) => {
    const row = document.querySelector(`.conn-row[data-name="${connName}"]`)
    row?.click()
    return Boolean(row)
  }, name)
  if (!clicked) throw new Error(`找不到连接行：${name}`)
  await sleep(250)
}

async function clickDbRow(page, connName) {
  const started = Date.now()
  while (Date.now() - started < 15000) {
    const name = await page.evaluate((connName) => {
      const row = document.querySelector(`.conn-row[data-name="${connName}"]`)
      const section = row?.closest('.tree-section')
      const db = section?.querySelector('.tree-row[data-node="db"]')
      if (!db) return null
      db.click()
      return db.getAttribute('data-name')
    }, connName)
    if (name) return name
    await sleep(200)
  }
  throw new Error(`连接「${connName}」没有列出数据库`)
}

async function clickTopbarNewQuery(page) {
  const clicked = await page.evaluate(() => {
    const button = [...document.querySelectorAll('.topbar button')].find((el) =>
      (el.textContent || '').includes('新建查询'),
    )
    button?.click()
    return Boolean(button)
  })
  if (!clicked) throw new Error('找不到顶栏的「新建查询」')
  await page.waitForSelector('.editor-toolbar select')
  await sleep(250)
}

async function activeConnRow(page) {
  return page.evaluate(() => document.querySelector('.conn-row.active .conn-name')?.textContent?.trim() || '')
}

async function statusConn(page) {
  return page.evaluate(() => document.querySelector('.statusbar strong')?.textContent?.trim() || '')
}

async function currentQueryConn(page) {
  return page.evaluate(() => {
    const select = document.querySelector('.editor-toolbar select')
    return select ? (select.selectedOptions?.[0]?.textContent || '').trim() : ''
  })
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-activate-'))
  const dbA = path.join(dataDir, 'a.db')
  const dbB = path.join(dataDir, 'b.db')
  await makeSqliteDb(dbA, 'demo_a')
  await makeSqliteDb(dbB, 'demo_b')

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
    await addConnection('测试连接 A', dbA)
    await addConnection('测试连接 B', dbB)

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars'],
      defaultViewport: { width: 1440, height: 900 },
    })
    const page = await browser.newPage()
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')

    console.log('0. 准备：选中 A 的库，开一个 A 的查询标签')
    await clickConn(page, '测试连接 A')
    const dbName = await clickDbRow(page, '测试连接 A')
    check(Boolean(dbName), `选中的库：${dbName || '没找到'}`)
    await clickTopbarNewQuery(page)
    check((await currentQueryConn(page)).includes('测试连接 A'), `第一个标签用 A（实际：${await currentQueryConn(page)}）`)

    console.log('1. 点 B 连接 → 高亮/状态栏跟着走')
    await clickConn(page, '测试连接 B')
    check((await activeConnRow(page)) === '测试连接 B', `连接行高亮是 B（实际：${await activeConnRow(page) || '无'}）`)
    check((await statusConn(page)) === '测试连接 B', `状态栏是 B（实际：${await statusConn(page) || '无'}）`)
    // 留一张「前台还是 A 的标签、但当前连接已经是 B」的截图
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-connection-activate-b.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )

    console.log('2. 之前选中的 A 库要被清掉')
    const searchState = await page.evaluate(() => {
      const input = document.querySelector('.sidebar-search input')
      return { disabled: Boolean(input?.disabled), placeholder: input?.placeholder || '' }
    })
    check(searchState.disabled, `搜索框回到未选中数据库（实际：${searchState.disabled ? '已禁用' : '仍可搜索'}）`)

    console.log('3. 新建查询用 B')
    await clickTopbarNewQuery(page)
    check((await currentQueryConn(page)).includes('测试连接 B'), `新标签用 B（实际：${await currentQueryConn(page)}）`)

    console.log('4. 点回 A 的标签 → 高亮回到 A')
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.tab')].find((el) => (el.textContent || '').includes('查询 1'))
      tab?.click()
    })
    await sleep(300)
    check((await activeConnRow(page)) === '测试连接 A', `点标签后高亮回到 A（实际：${await activeConnRow(page) || '无'}）`)

    console.log('5. 不点连接、只选 B 的库 → 新建查询仍然用 B（0.5.0 的行为）')
    await clickDbRow(page, '测试连接 B')
    check((await activeConnRow(page)) === '测试连接 A', `只选库不抢当前连接（实际：${await activeConnRow(page) || '无'}）`)
    await clickTopbarNewQuery(page)
    check((await currentQueryConn(page)).includes('测试连接 B'), `选 B 的库后新查询用 B（实际：${await currentQueryConn(page)}）`)

    console.log('6. 已经选中 B 的库、当前连接还是 A：点 A 连接也要把 B 的搜索范围清掉')
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.tab')].find((el) => (el.textContent || '').includes('查询 1'))
      tab?.click()
    })
    await sleep(250)
    await clickDbRow(page, '测试连接 B')
    await clickConn(page, '测试连接 A')
    const searchAfterSelfClick = await page.evaluate(() => {
      const input = document.querySelector('.sidebar-search input')
      return { disabled: Boolean(input?.disabled), value: input?.value || '' }
    })
    check(searchAfterSelfClick.disabled, `点当前连接也会清掉旧库的搜索范围（实际：${searchAfterSelfClick.disabled ? '已禁用' : '仍可搜索'}）`)

    // 收尾：点回 A 的标签，截图里当前连接和标签一致
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.tab')].find((el) => (el.textContent || '').includes('查询 1'))
      tab?.click()
    })
    await sleep(250)

    const shot = await page.screenshot({ encoding: 'base64' })
    fs.writeFileSync(path.join(SHOT_DIR, 'verify-connection-activate.png'), Buffer.from(shot, 'base64'))
    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? '：' + consoleErrors[0] : ''}`)
  } finally {
    if (browser) await browser.close()
    server.kill()
    await sleep(300)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 临时目录清不掉不影响结果 */
    }
  }

  console.log('')
  if (failures.length) {
    console.log(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 点侧栏连接会切换为当前连接，截图 shots/verify-connection-activate.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
