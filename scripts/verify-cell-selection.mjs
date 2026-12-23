/**
 * 表格单元格拖选 + 复制的端到端验证（无头 Chrome + 临时 SQLite 连接）。
 *
 * 需求：
 *   1. 在数据格上按住鼠标拖动，可以框选多个方格（不是选择文字）
 *   2. Ctrl+C 复制选中区域的内容（TSV，不带列名）
 *   3. 点右上角「复制」按钮复制选中区域，带所选列的列名
 *   4. 单击选一格、Shift+点击扩大选区、点行号切回整行选
 *
 * 脚本自己起一个临时服务（独立数据目录 + 一个 SQLite 连接），不读写真实数据目录。
 * 用法：npm run build 后 node scripts/verify-cell-selection.mjs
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
const PORT = Number(process.env.PORT || 3145)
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
  db.run('CREATE TABLE sel (id INTEGER PRIMARY KEY, name TEXT, score INTEGER, note TEXT)')
  db.run(`INSERT INTO sel (id, name, score, note) VALUES
    (1, 'alpha', 10, 'a'),
    (2, 'beta', 20, 'b'),
    (3, 'gamma', 30, 'c'),
    (4, 'delta', 40, 'd')`)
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

async function cellCenter(page, row, col) {
  const box = await page.evaluate(
    (r, c) => {
      const td = document.querySelector(`.grid tbody td[data-row-index="${r}"][data-col-index="${c}"]`)
      if (!td) return null
      const rect = td.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    },
    row,
    col,
  )
  if (!box) throw new Error(`找不到单元格 row=${row} col=${col}`)
  return box
}

async function selectedCells(page) {
  return page.$$eval('.grid tbody td.cell-selected', (cells) =>
    cells.map((td) => ({
      row: Number(td.getAttribute('data-row-index')),
      col: Number(td.getAttribute('data-col-index')),
      text: (td.textContent || '').trim(),
    })),
  )
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-cell-selection-'))
  const dbFile = path.join(dataDir, 'sel.db')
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
      body: JSON.stringify({ name: '单元格选择测试', driver: 'sqlite', file: dbFile }),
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
    // 无头环境没有系统剪贴板权限：截获 writeText 看复制内容
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.__copiedText = text
            window.__copyCount = (window.__copyCount || 0) + 1
          },
        },
      })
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
    await page.waitForSelector('.tree-row[data-node="table"][data-name="sel"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="table"][data-name="sel"]')
    await page.waitForFunction(() => document.body.innerText.includes('delta'), { timeout: 20000 })

    console.log('1. 拖动框选多个单元格（不选文字）')
    const start = await cellCenter(page, 1, 1) // beta / name
    const end = await cellCenter(page, 3, 2) // delta / score
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 12 })
    await page.mouse.up()
    await sleep(250)
    let selected = await selectedCells(page)
    check(selected.length === 6, `选中 3 行 × 2 列 = 6 个方格（实际 ${selected.length} 个）`)
    check(
      selected.every((cell) => cell.row >= 1 && cell.row <= 3 && cell.col >= 1 && cell.col <= 2),
      '选区是 row 1-3、col 1-2 的矩形',
    )
    const noTextSelection = await page.evaluate(() => (window.getSelection()?.toString() || '') === '')
    check(noTextSelection, '拖动后没有选中网页文字')
    const selectedBg = await page.$eval('.grid tbody td.cell-selected', (td) => getComputedStyle(td).backgroundColor)
    check(selectedBg !== 'rgba(0, 0, 0, 0)' && selectedBg !== 'rgb(255, 255, 255)', `选中格有蓝色底色（${selectedBg}）`)
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-cell-selection.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )

    console.log('2. Ctrl+C 复制选区（不带列名）')
    const activeClass = await page.evaluate(() => document.activeElement?.className || '')
    check(activeClass.includes('grid-wrap'), `拖动后焦点仍在表格（实际：${activeClass || '无'}）`)
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyC')
    await page.keyboard.up('Control')
    await sleep(150)
    const ctrlCopy = await page.evaluate(() => window.__copiedText ?? null)
    const expectedCtrl = 'beta\t20\ngamma\t30\ndelta\t40'
    check(ctrlCopy === expectedCtrl, `Ctrl+C 内容为选中区域 TSV（实际：${JSON.stringify(ctrlCopy)}）`)

    console.log('3. 右上角「复制」按钮复制带列名的选区')
    await page.click('[data-action="copy-result"]')
    await sleep(150)
    const buttonCopy = await page.evaluate(() => window.__copiedText ?? null)
    const expectedButton = 'name\tscore\nbeta\t20\ngamma\t30\ndelta\t40'
    check(buttonCopy === expectedButton, `「复制」按钮内容带列名（实际：${JSON.stringify(buttonCopy)}）`)

    console.log('4. 单击选一格 / Shift+点击扩大选区 / 点行号切回整行选')
    const single = await cellCenter(page, 0, 0)
    await page.mouse.click(single.x, single.y)
    await sleep(150)
    selected = await selectedCells(page)
    check(selected.length === 1 && selected[0].row === 0 && selected[0].col === 0, '单击只选中 1 个方格')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyC')
    await page.keyboard.up('Control')
    await sleep(120)
    const singleCopy = await page.evaluate(() => window.__copiedText ?? null)
    check(singleCopy === '1', `单击一格 Ctrl+C 复制单个值（实际：${JSON.stringify(singleCopy)}）`)

    const extend = await cellCenter(page, 1, 2)
    await page.keyboard.down('Shift')
    await page.mouse.click(extend.x, extend.y)
    await page.keyboard.up('Shift')
    await sleep(150)
    selected = await selectedCells(page)
    check(selected.length === 6, `Shift+点击从 1 格扩成 2×3 = 6 格（实际 ${selected.length} 格）`)

    const rownum = await page.evaluate(() => {
      const td = document.querySelectorAll('.grid tbody tr')[0]?.querySelector('td.rownum')
      if (!td) return null
      const rect = td.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    if (rownum) await page.mouse.click(rownum.x, rownum.y)
    await sleep(150)
    const rowSelected = await page.evaluate(() => ({
      rows: document.querySelectorAll('.grid tbody tr.row-selected').length,
      cells: document.querySelectorAll('.grid tbody td.cell-selected').length,
    }))
    check(rowSelected.rows === 1, `点行号仍能选中 1 行（实际 ${rowSelected.rows} 行）`)
    check(rowSelected.cells === 0, `点行号后单元格选区清空（实际 ${rowSelected.cells} 格）`)

    console.log('5. 排序后拖动选区仍按显示行复制')
    await page.evaluate(() => {
      const th = [...document.querySelectorAll('th.sortable-th')].find((el) =>
        (el.textContent || '').includes('score'),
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
    await sleep(250)
    const s1 = await cellCenter(page, 0, 1)
    const e2 = await cellCenter(page, 1, 2)
    await page.mouse.move(s1.x, s1.y)
    await page.mouse.down()
    await page.mouse.move(e2.x, e2.y, { steps: 8 })
    await page.mouse.up()
    await sleep(150)
    selected = await selectedCells(page)
    check(selected.length === 4, `排序后拖选 2×2 格（实际 ${selected.length} 格）`)
    await page.click('[data-action="copy-result"]')
    await sleep(150)
    const sortedCopy = await page.evaluate(() => window.__copiedText ?? null)
    const expectedSorted = 'name\tscore\ndelta\t40\ngamma\t30'
    check(sortedCopy === expectedSorted, `排序后复制的内容按显示行（实际：${JSON.stringify(sortedCopy)}）`)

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
    console.log('✅ 单元格拖选 / Ctrl+C / 带列名复制验证通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
