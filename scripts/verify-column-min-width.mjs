/**
 * 数据表列宽拖动范围的端到端验证（无头 Chrome + 临时 SQLite 连接）。
 *
 * 需求：列的格子允许缩得更小（24px），同时保留继续拉宽的空间（上限 900px）。
 * 脚本自己起一个临时服务（独立数据目录 + 一个 SQLite 连接），不读写真实数据目录。
 * 用法：npm run build 后 node scripts/verify-column-min-width.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve('.')
const PORT = Number(process.env.PORT || 3144)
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

const require = createRequire(import.meta.url)
const wasmFile = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')

async function makeDatabase(file) {
  const SQL = await initSqlJs({ locateFile: () => wasmFile })
  const db = new SQL.Database()
  db.run('CREATE TABLE demo (id INTEGER PRIMARY KEY, name TEXT, note TEXT)')
  db.run("INSERT INTO demo (name, note) VALUES ('alpha', '第一行'), ('beta', '第二行')")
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

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-col-width-'))
  const dbFile = path.join(dataDir, 'demo.db')
  await makeDatabase(dbFile)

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
    const created = await fetch(`${BASE}/api/connections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '列宽测试', driver: 'sqlite', file: dbFile }),
    })
    if (!created.ok) throw new Error(`创建连接失败：${created.status}`)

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
    await page.waitForSelector('.conn-row', { timeout: 15000 })
    await page.click('.conn-row')
    await page.waitForFunction(
      () => Boolean(document.querySelector('.conn-row')?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]')),
      { timeout: 15000 },
    )
    await page.evaluate(() => {
      const section = document.querySelector('.conn-row')?.closest('.tree-section')
      section?.querySelector('.tree-row[data-node="db"]')?.click()
    })
    await page.waitForFunction(
      () => Boolean(document.querySelector('.tree-row[data-node="category"][data-name="tables"]')),
      { timeout: 15000 },
    )
    await page.click('.tree-row[data-node="category"][data-name="tables"]')
    await page.waitForSelector('.tree-row[data-node="table"][data-name="demo"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="table"][data-name="demo"]')
    await page.waitForFunction(() => document.body.innerText.includes('alpha'), { timeout: 20000 })

    const colWidth = () =>
      page.evaluate(() => {
        const col = document.querySelectorAll('.grid colgroup col')[1]
        return Math.round(Number.parseFloat(col?.style.width || '0'))
      })

    const dragResizer = async (colIndex, deltaX) => {
      const box = await page.evaluate((index) => {
        const resizer = document.querySelector(`[data-col-resizer="${index}"]`)
        if (!resizer) return null
        const rect = resizer.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }, colIndex)
      if (!box) throw new Error(`找不到第 ${colIndex} 列的拖动条`)
      await page.mouse.move(box.x, box.y)
      await page.mouse.down()
      await page.mouse.move(box.x + deltaX, box.y, { steps: 8 })
      await page.mouse.up()
      await sleep(150)
    }

    console.log('1. 往左拖可以把列缩到很窄（24px）')
    await dragResizer(0, -1200)
    let width = await colWidth()
    check(width === 24, `第一列缩到最小 24px（实际：${width}px）`)
    // 变窄后列头 / 单元格仍在，只是文字被裁剪，不撑破布局
    const layout = await page.evaluate(() => {
      const th = document.querySelectorAll('.grid thead th')[1]
      const td = document.querySelectorAll('.grid tbody tr')[0]?.querySelectorAll('td')[1]
      const wrap = document.querySelector('.grid-wrap')
      return {
        thWidth: Math.round(th?.getBoundingClientRect().width || 0),
        tdWidth: Math.round(td?.getBoundingClientRect().width || 0),
        overflowX: wrap ? wrap.scrollWidth <= wrap.clientWidth + 4 : false,
      }
    })
    check(layout.thWidth <= 25 && layout.thWidth > 0, `表头宽度跟着变成 ${layout.thWidth}px`)
    check(layout.tdWidth <= 25 && layout.tdWidth > 0, `单元格宽度跟着变成 ${layout.tdWidth}px`)
    check(layout.overflowX, '缩窄后没有额外横向溢出')

    console.log('2. 再往右拖仍可拉宽，上限保留')
    await dragResizer(0, 2000)
    width = await colWidth()
    check(width === 900, `第一列拉宽到上限 900px（实际：${width}px）`)

    console.log('3. 双击拖动条恢复自动宽度')
    const doubleClicked = await page.evaluate(() => {
      const resizer = document.querySelector('[data-col-resizer="0"]')
      if (!resizer) return null
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return true
    })
    check(Boolean(doubleClicked), '找到拖动条并触发双击')
    await sleep(150)
    width = await colWidth()
    check(width > 24 && width < 900, `双击后恢复自动宽度（实际：${width}px）`)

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
    console.log('✅ 列宽最小 24px、仍可拉宽到 900px')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
