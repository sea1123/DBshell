/**
 * SQLite 端到端：用 UI 新建一个文件型连接 → 展开表 → 打开数据。
 * 临时数据库建在系统临时目录，脚本结束（无论成败）都会删连接和文件。
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口。
 * 用法：node scripts/verify-sqlite-ui.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const failures = []
const consoleErrors = []

function check(condition, message) {
  if (condition) {
    console.log(`   ✓ ${message}`)
  } else {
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

const require = createRequire(import.meta.url)
const wasmFile = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')

function makeDatabase(file) {
  return initSqlJs({ locateFile: () => wasmFile }).then((SQL) => {
    const db = new SQL.Database()
    db.run(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER);
      CREATE VIEW adult_users AS SELECT id, name FROM users WHERE age >= 18;
    `)
    db.run(`INSERT INTO users(name, age) VALUES ('tom', 20), ('jerry', 17);`)
    fs.writeFileSync(file, Buffer.from(db.export()))
    db.close()
  })
}

async function cleanupConnections(file) {
  try {
    const { connections } = await fetch(`${BASE}/api/connections`).then((response) => response.json())
    for (const conn of connections) {
      if (conn.file === file) {
        await fetch(`${BASE}/api/connections/${conn.id}`, { method: 'DELETE' })
      }
    }
  } catch {
    /* 清理失败不覆盖测试结论 */
  }
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sqlite-ui-'))
  const file = path.join(dir, 'ui-demo.db')
  await makeDatabase(file)
  await cleanupConnections(file)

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

    console.log('1. 新建 SQLite 连接')
    await clickByText(page, 'button', '新建连接')
    await page.waitForSelector('.driver-grid')
    await clickByText(page, '.driver-card', 'SQLite')
    await page.waitForSelector('.file-field')
    await page.type('.file-field input.input', file)
    await page.click('.modal-foot .btn.primary')
    await page.waitForFunction(() => !document.querySelector('.modal'))
    await sleep(500)

    check((await page.$$('.conn-row')).length >= 1, '连接已保存到侧栏')
    const connRow = await page.evaluateHandle((name) => {
      return [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name)) ?? null
    }, path.basename(file))
    check(Boolean(connRow.asElement()), `侧栏出现「${path.basename(file)}」连接`)

    console.log('2. 展开库与表')
    await page.waitForSelector('[data-node="db"][data-name="main"]', { timeout: 20000 })
    await page.click('[data-node="db"][data-name="main"]')
    await page.waitForSelector('[data-node="category"][data-name="tables"]', { timeout: 20000 })
    await page.click('[data-node="category"][data-name="tables"]')
    await page.waitForSelector('[data-node="table"][data-name="users"]', { timeout: 20000 })
    check(true, '表 users 出现在侧栏')

    console.log('3. 打开数据')
    await page.click('[data-node="table"][data-name="users"]')
    await page.waitForSelector('.view-tab', { timeout: 20000 })
    await page.waitForFunction(() => document.body.textContent?.includes('tom'), { timeout: 20000 })
    const body = await page.evaluate(() => document.body.innerText)
    check(body.includes('tom'), '数据里能看到 tom')
    check(body.includes('jerry'), '数据里能看到 jerry')
    check(body.includes('添加行'), '可编辑：出现「添加行」按钮')
    check(!body.includes('只读'), '不再显示只读标记')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-27-sqlite-data.png') })

    console.log('4. 双击改单元格并保存（写回 .db + 备份）')
    const cellHandle = await page.evaluateHandle(() => {
      return [...document.querySelectorAll('table.grid tbody td')].find((td) => (td.textContent || '').trim() === '20') ?? null
    })
    const cell = cellHandle.asElement()
    check(Boolean(cell), '找到年龄为 20 的单元格')
    if (cell) {
      // 直接派发 dblclick：比鼠标连点更稳（无头环境里点击时序偶尔会被 React 批处理吃掉）
      await cell.evaluate((el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
      await sleep(500)
      const hasEditor = await page.evaluate(() => Boolean(document.querySelector('table.grid input.cell-input')))
      check(hasEditor, '双击后出现单元格编辑器')
      if (hasEditor) {
        await page.keyboard.down('Control')
        await page.keyboard.press('KeyA')
        await page.keyboard.up('Control')
        await page.keyboard.type('21')
        await page.keyboard.press('Enter')
        await sleep(300)
        await clickByText(page, 'button', '保存')
        await sleep(1500)
        const after = await page.evaluate(() => document.body.innerText)
        check(after.includes('21'), '保存后表格里显示 21')
      }
    }

    const SQL = await initSqlJs({ locateFile: () => wasmFile })
    const disk = new SQL.Database(fs.readFileSync(file))
    const value = disk.exec("SELECT age FROM users WHERE name = 'tom'")?.[0]?.values?.[0]?.[0]
    disk.close()
    check(value === 21, '修改已写回 .db 文件')
    check(fs.existsSync(`${file}.bak`), '写前自动备份 .bak 存在')

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    await browser.close()
    await cleanupConnections(file)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过：`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ SQLite 端到端通过，截图在 shots/verify-27-sqlite-data.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
