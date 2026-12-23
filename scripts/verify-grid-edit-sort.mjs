/**
 * 排序后双击编辑单元格的回归测试（无头 Chrome + 临时 SQLite 连接）。
 *
 * 用户反馈：SQL 导入的数据有值，但排序后双击修改，输入框会变成另一行的值（例如 0）。
 * 原因：排序后「显示行位置」和「原始行下标」不同，beginEdit 用原始下标去取排序后的 rows。
 *
 * 脚本自己起一个临时服务（独立数据目录 + 一个 SQLite 连接），不读写真实连接配置。
 * 用法：npm run build 后 node scripts/verify-grid-edit-sort.mjs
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
const PORT = Number(process.env.PORT || 3142)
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
  db.run(`CREATE TABLE tgt (
    id INTEGER PRIMARY KEY,
    state INTEGER NOT NULL,
    inputcode TEXT NOT NULL,
    tgt_sort_no INTEGER NOT NULL,
    ctime TEXT NOT NULL
  )`)
  // 原始顺序按 id 升序；按 ctime 降序后顺序会完全反过来。
  // 旧实现双击第 1 行（id=3）时会拿 rows[sourceRow=2] → 第 3 行 id=1 的 inputcode "0"。
  db.run(`INSERT INTO tgt (id, state, inputcode, tgt_sort_no, ctime) VALUES
    (1, 1, '0', 0, '2026-12-15 13:18:41'),
    (2, 1, 'code-2', 0, '2026-12-16 10:34:32'),
    (3, 1, 'code-3', 0, '2026-12-18 10:44:20')`)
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

async function readDb(file, sql) {
  const SQL = await initSqlJs({ locateFile: () => wasmFile })
  const db = new SQL.Database(fs.readFileSync(file))
  const result = db.exec(sql)
  db.close()
  return result
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-grid-edit-sort-'))
  const dbFile = path.join(dataDir, 'sort.db')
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
      body: JSON.stringify({ name: '排序编辑测试', driver: 'sqlite', file: dbFile }),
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
    await page.waitForSelector('.tree-row[data-node="table"][data-name="tgt"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="table"][data-name="tgt"]')
    await page.waitForFunction(() => document.body.innerText.includes('code-3'), { timeout: 20000 })

    console.log('1. 按 ctime 降序排序')
    await page.evaluate(() => {
      const th = [...document.querySelectorAll('th.sortable-th')].find((el) =>
        (el.textContent || '').includes('ctime'),
      )
      th?.click()
    })
    await page.waitForSelector('.menu', { timeout: 5000 })
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('.menu-item')].find((el) =>
        (el.textContent || '').includes('降序排序'),
      )
      item?.click()
    })
    await sleep(300)
    const firstRow = await page.$eval('.grid tbody tr', (tr) =>
      [...tr.querySelectorAll('td')].map((td) => (td.textContent || '').trim()),
    )
    check(firstRow.includes('code-3'), `排序后第 1 行是 id=3 的 code-3（实际：${firstRow.join(' | ')}）`)
    check(firstRow[1] === '3', '排序后第 1 行是 id=3（按 id 升序原本在第 3 行）')

    console.log('2. 双击排序后第 1 行的 inputcode，输入框应保留该行原值')
    const cellClicked = await page.evaluate(() => {
      const tr = document.querySelector('.grid tbody tr')
      if (!tr) return false
      // 第 0 列是行号；id=1/state=2/inputcode=3
      const td = tr.querySelectorAll('td')[3]
      td?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return Boolean(td)
    })
    check(cellClicked, '找到第 1 行的 inputcode 单元格')
    await sleep(300)
    const editorValue = await page.$eval('table.grid input.cell-input', (el) => el.value).catch(() => null)
    check(editorValue === 'code-3', `双击后的输入框是原值 code-3（实际：${editorValue ?? '没有编辑器'}）`)
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-grid-edit-sort.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )

    console.log('3. 改成新值并保存，写回应落到 id=3')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.type('code-3b')
    await page.keyboard.press('Enter')
    await sleep(250)
    const saveButton = await page.evaluateHandle(() =>
      [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes('保存')),
    )
    const saveEl = saveButton.asElement()
    check(Boolean(saveEl), '出现「保存」按钮')
    if (saveEl) {
      await saveEl.click()
      await sleep(1200)
    }
    const result = await readDb(dbFile, 'SELECT id, inputcode FROM tgt ORDER BY id')
    const values = result[0]?.values || []
    check(
      values.length === 3 && values[2][0] === 3 && values[2][1] === 'code-3b',
      `id=3 的 inputcode 改成 code-3b（实际：${JSON.stringify(values)}）`,
    )
    check(values[0]?.[1] === '0' && values[1]?.[1] === 'code-2', '其它行的值没被误改')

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
    console.log('✅ 排序后双击编辑单元格取到的是本行原值')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
