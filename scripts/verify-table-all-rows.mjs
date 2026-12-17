/**
 * 表「数据」页不限制行数的端到端验证（无头 Chrome + 临时 SQLite 连接）。
 *
 * 用户反馈：表数据页固定 `LIMIT 200`，导入的 246 行新数据（id 很大）在 200 行之后看不到。
 * 期望：打开表直接取整张表（预览 SQL 不再带 LIMIT），350 行全部回来；过滤栏仍可用。
 *
 * 脚本自己起一个临时服务（独立数据目录 + 一个 SQLite 连接），不读写真实连接配置。
 * 用法：npm run build 后 node scripts/verify-table-all-rows.mjs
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
const PORT = Number(process.env.PORT || 3141)
const BASE = `http://127.0.0.1:${PORT}`
const BEST_COUNT = 350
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

async function makeSqliteDb(file) {
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run('CREATE TABLE big_table (id INTEGER PRIMARY KEY, name TEXT, note TEXT)')
  const insert = db.prepare('INSERT INTO big_table (id, name, note) VALUES (?, ?, ?)')
  for (let i = 1; i <= BEST_COUNT; i += 1) {
    insert.run([i, `item-${String(i).padStart(4, '0')}`, i <= 3 ? `note-${i}` : null])
  }
  insert.free()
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
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-allrows-'))
  const dbFile = path.join(dataDir, 'big.db')
  await makeSqliteDb(dbFile)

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
      body: JSON.stringify({ name: '大表连接', driver: 'sqlite', file: dbFile }),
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
    /** 收集 /api/query 的请求体，检查表预览 SQL 里有没有 LIMIT */
    const previewSqls = []
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/query') || request.method() !== 'POST') return
      try {
        const body = JSON.parse(request.postData() || '{}')
        if (typeof body.sql === 'string' && body.sql.includes('big_table')) previewSqls.push(body.sql)
      } catch {
        /* 忽略非 JSON 请求 */
      }
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row', { timeout: 15000 })
    // 启动不再自动选中第一条连接，先点一下连接才会展开并读取库
    await page.click('.conn-row')
    // 展开库 → 展开「表」分类 → 点开 big_table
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
    await page.waitForSelector('.tree-row[data-node="table"][data-name="big_table"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="table"][data-name="big_table"]')

    // 等状态栏出现 350 行
    let statusText = ''
    try {
      await page.waitForFunction(
        (count) => (document.querySelector('.statusbar')?.textContent || '').includes(`${count} 行`),
        { timeout: 20000 },
        BEST_COUNT,
      )
      statusText = await page.$eval('.statusbar', (el) => el.textContent || '')
    } catch {
      statusText = await page.$eval('.statusbar', (el) => el.textContent || '').catch(() => '')
    }
    console.log('1. 打开表数据页')
    check(statusText.includes(`${BEST_COUNT} 行`), `状态栏显示整表 ${BEST_COUNT} 行（实际：${statusText.trim() || '无'}）`)

    const preview = previewSqls.find((sql) => sql.includes('big_table'))
    check(Boolean(preview), '抓到了表预览查询')
    check(preview && !/\bLIMIT\b/i.test(preview), `预览 SQL 没有 LIMIT（实际：${(preview || '').replace(/\s+/g, ' ')}）`)

    // 滚到表格底部，确认最后一行也在（虚拟滚动渲染，直接检查行号文本）
    await page.evaluate(() => {
      const wrap = document.querySelector('.grid-wrap')
      if (wrap) wrap.scrollTop = wrap.scrollHeight
    })
    await sleep(400)
    const bottom = await page.evaluate(() => {
      const nums = [...document.querySelectorAll('.grid tbody td.rownum')].map((td) => (td.textContent || '').trim())
      return nums.filter((n) => n !== '+').map(Number)
    })
    check(bottom.includes(BEST_COUNT), `滚到底部能看到第 ${BEST_COUNT} 行（实际最大行号：${Math.max(...bottom) || '无'}）`)

    // 过滤栏仍可用
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.type('id <= 10')
    await page.keyboard.press('Enter')
    let filtered = ''
    try {
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent || '').includes('10 行'),
        { timeout: 20000 },
      )
      filtered = await page.$eval('.statusbar', (el) => el.textContent || '')
    } catch {
      filtered = await page.$eval('.statusbar', (el) => el.textContent || '').catch(() => '')
    }
    check(filtered.includes('10 行'), `过滤后状态栏 10 行（实际：${filtered.trim() || '无'}）`)

    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-table-all-rows.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )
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
    console.log(`✅ 表数据页不再限制 200 行，${BEST_COUNT} 行全部显示`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
