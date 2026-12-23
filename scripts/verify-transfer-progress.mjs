/**
 * 导入 / 导出进度 UI 自检（自带临时服务 + 临时 SQLite，不碰真实连接）：
 *   1. 整库导出弹窗：先跑任务、显示进度，完成后才请求下载；
 *   2. 单表导出向导：显示进度并到达完成；
 *   3. 整库 SQL 导入：进度条可见、结束后显示成功、100MB 上限提示。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-transfer-progress.mjs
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
const PORT = Number(process.env.PORT || 3140)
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
    if (candidate && fs.existsSync(candidate)) return candidate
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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-transfer-ui-'))
  const sqliteFile = path.join(dataDir, 'ui.db')
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const seed = new SQL.Database()
  seed.run('CREATE TABLE t_one (id INTEGER PRIMARY KEY, name TEXT)')
  const insert = seed.prepare('INSERT INTO t_one VALUES (?, ?)')
  for (let i = 1; i <= 50; i += 1) insert.run([i, `n${i}`])
  insert.free()
  fs.writeFileSync(sqliteFile, Buffer.from(seed.export()))
  seed.close()

  const sqlFile = path.join(dataDir, 'import.sql')
  const lines = []
  for (let i = 1000; i < 6000; i += 1) lines.push(`INSERT INTO t_one (id, name) VALUES (${i}, 'v${i}');`)
  fs.writeFileSync(sqlFile, lines.join('\n'), 'utf8')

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
    const created = await api('/api/connections', 'POST', {
      name: '导出测试',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file: sqliteFile,
    })
    const connectionId = created.json.connection.id
    check(Boolean(connectionId), 'SQLite 连接创建成功')

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1500, height: 900 },
    })
    const page = await browser.newPage()
    const client = await page.createCDPSession()
    await client.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {})
    const consoleErrors = []
    const requests = []
    const exportJobBodies = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.pathname.startsWith('/api/export/jobs')) requests.push(`${req.method()} ${url.pathname}`)
      if (req.method() === 'POST' && url.pathname === '/api/export/jobs') {
        try {
          exportJobBodies.push(JSON.parse(req.postData() || '{}'))
        } catch {
          /* 忽略无法解析的请求体 */
        }
      }
    })

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    await page.waitForSelector('.conn-row[data-name="导出测试"]', { timeout: 15000 })
    await page.click('.conn-row[data-name="导出测试"]')
    await page.waitForSelector('[data-node="db"][data-name="main"]', { timeout: 15000 })

    console.log('1. 整库导出进度（完成后才下载）')
    await page.click('[data-node="db"][data-name="main"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导出为 SQL 脚本')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导出数据库'), {
      timeout: 10000,
    })
    const exportInit = await page.evaluate(() => ({
      text: document.querySelector('.modal')?.textContent || '',
      checked: document.querySelector('.modal input[name="export-db-content-mode"]:checked')?.value || '',
      hasStart: [...document.querySelectorAll('.modal-foot button')].some((button) =>
        (button.textContent || '').includes('开始导出'),
      ),
    }))
    check(
      exportInit.text.includes('表结构 + 数据') &&
        exportInit.text.includes('只表结构') &&
        exportInit.text.includes('只数据'),
      '整库导出弹窗有内容选择按钮',
    )
    check(exportInit.checked === 'all', '整库导出默认选择表结构+数据')
    check(exportInit.hasStart, '整库导出不再自动开始，需点「开始导出」')
    await clickByText(page, '.modal-foot button', '开始导出')
    await page.waitForSelector('.modal [data-transfer-state="done"]', { timeout: 30000 })
    const exportModal = await page.evaluate(() => ({
      title: document.querySelector('.modal [data-transfer-state="done"] .transfer-progress-title')?.textContent || '',
      detail: document.querySelector('.modal .transfer-progress-detail')?.textContent || '',
      hasSave: [...document.querySelectorAll('.modal-foot button')].some((b) =>
        (b.textContent || '').includes('保存文件'),
      ),
    }))
    check(exportModal.title.includes('导出完成'), '整库导出弹窗显示完成状态')
    check(exportModal.detail.includes('.sql'), '完成后显示生成的 SQL 文件名')
    check(exportModal.hasSave, '完成后有「保存文件」按钮')
    check(
      requests.some((item) => item.includes('/api/export/jobs/') && !item.endsWith('/download')),
      '前端轮询了导出任务进度',
    )
    check(requests.some((item) => item.endsWith('/download')), '任务完成后才请求下载地址')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-transfer-export-done.png') })
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    console.log('2. 单表导出向导进度')
    await page.click('[data-node="db"][data-name="main"]')
    await page.waitForSelector('[data-node="category"][data-name="tables"]', { timeout: 10000 })
    await page.click('[data-node="category"][data-name="tables"]')
    await page.waitForSelector('[data-node="table"][data-name="t_one"]', { timeout: 10000 })
    await page.click('[data-node="table"][data-name="t_one"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导出数据')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导出向导'), {
      timeout: 10000,
    })
    await page.waitForSelector('.modal [data-action="export-columns"]', { timeout: 10000 })
    const columnsInit = await page.evaluate(() => ({
      value: document.querySelector('.modal [data-action="export-columns"]')?.getAttribute('data-value') || '',
      chips: [
        ...document.querySelectorAll('.modal [data-action="export-columns"] .searchable-multi-chip-label'),
      ].map((element) => element.textContent || ''),
      count: document.querySelector('.modal [data-action="export-columns-count"]')?.textContent || '',
    }))
    check(
      columnsInit.value === 'id,name' &&
        columnsInit.chips.join(',') === 'id,name' &&
        columnsInit.count.includes('2 / 2'),
      '导出列多选框默认全选，并显示已选列标签',
    )
    await page.click('.modal [data-action="export-columns"]')
    await page.waitForSelector('[data-action="export-columns-menu"]', { timeout: 5000 })
    const columnMenu = await page.evaluate(() => ({
      searchPlaceholder: document.querySelector('[data-action="export-columns-search"]')?.placeholder || '',
      options: [...document.querySelectorAll('[data-action="export-columns-option"]')].map((option) => ({
        value: option.getAttribute('data-value') || '',
        selected: option.getAttribute('aria-selected') === 'true',
      })),
    }))
    check(
      columnMenu.searchPlaceholder.includes('关键字') &&
        columnMenu.options.length === 2 &&
        columnMenu.options.every((option) => option.selected),
      '导出列下拉框顶部有搜索栏，默认全部勾选',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-export-columns-menu.png') })
    await page.type('[data-action="export-columns-search"]', 'na')
    const filteredColumnNames = await page.$$eval('[data-action="export-columns-option"]', (items) =>
      items.map((item) => item.getAttribute('data-value') || ''),
    )
    check(filteredColumnNames.join(',') === 'name', '导出列下拉框可按关键字筛选')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.click('[data-action="export-columns-option"][data-value="id"]')
    const afterToggle = await page.evaluate(() => ({
      stillOpen: Boolean(document.querySelector('[data-action="export-columns-menu"]')),
      idSelected: document
        .querySelector('[data-action="export-columns-option"][data-value="id"]')
        ?.getAttribute('aria-selected'),
      triggerValue: document.querySelector('.modal [data-action="export-columns"]')?.getAttribute('data-value') || '',
    }))
    check(
      afterToggle.stillOpen && afterToggle.idSelected === 'false' && afterToggle.triggerValue === 'name',
      '多选下拉点击选项可切换勾选且不收起',
    )
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-action="export-columns-menu"]'), { timeout: 5000 })
    const chipValueAfterToggle = await page.$eval(
      '.modal [data-action="export-columns"]',
      (element) => element.getAttribute('data-value') || '',
    )
    check(chipValueAfterToggle === 'name', '取消勾选后标签只显示已选列')

    await page.click('.modal [data-action="export-columns-none"]')
    await page.waitForSelector('.modal [data-action="export-columns-issue"]', { timeout: 5000 })
    const emptyColumnState = await page.evaluate(() => ({
      issue: document.querySelector('.modal [data-action="export-columns-issue"]')?.textContent || '',
      startDisabled: document.querySelector('.modal .modal-foot .btn.primary')?.disabled === true,
    }))
    check(
      emptyColumnState.issue.includes('至少选择一列') && emptyColumnState.startDisabled,
      '清空导出列后提示并禁用开始导出',
    )
    await page.click('.modal [data-action="export-columns-all"]')
    const afterAll = await page.evaluate(() => ({
      count: document.querySelector('.modal [data-action="export-columns-count"]')?.textContent || '',
      chips: [
        ...document.querySelectorAll('.modal [data-action="export-columns"] .searchable-multi-chip-label'),
      ].map((element) => element.textContent || ''),
      removeButtons: document.querySelectorAll(
        '.modal [data-action="export-columns"] .searchable-multi-chip-remove',
      ).length,
    }))
    check(
      afterAll.count.includes('2 / 2') &&
        afterAll.chips.join(',') === 'id,name' &&
        afterAll.removeButtons === 2,
      '全选后标签显示全部列并带移除按钮',
    )
    await page.click('.modal [data-action="export-columns"] .searchable-multi-chip-remove')
    const afterChipRemove = await page.$eval(
      '.modal [data-action="export-columns"]',
      (element) => element.getAttribute('data-value') || '',
    )
    check(afterChipRemove === 'name', '点击标签上的 × 可移除该列')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-export-columns.png') })

    await page.click('.modal input[name="export-format"][value="sql"]')
    await page.waitForSelector('.modal [data-content-mode-picker]', { timeout: 10000 })
    const singleExportText = await page.evaluate(() => document.querySelector('.modal')?.textContent || '')
    check(
      singleExportText.includes('表结构 + 数据') &&
        singleExportText.includes('只表结构') &&
        singleExportText.includes('只数据'),
      '单表 SQL 导出有内容选择按钮',
    )
    await page.click('.modal input[name="export-table-content-mode"][value="schema"]')
    const schemaColumnHint = await page.$eval(
      '.modal [data-action="export-columns-section"]',
      (element) => element.textContent || '',
    )
    check(
      schemaColumnHint.includes('只表结构') && schemaColumnHint.includes('列选择不生效'),
      '「只表结构」模式下说明列选择不生效',
    )
    await page.click('.modal input[name="export-table-content-mode"][value="data"]')
    await page.click('.modal input[name="export-format"][value="csv"]')
    await page.waitForFunction(() => !document.querySelector('.modal [data-content-mode-picker]'), {
      timeout: 5000,
    })
    await clickByText(page, '.modal-foot button', '开始导出')
    await page.waitForSelector('.modal [data-transfer-state="done"]', { timeout: 30000 })
    check(true, '单表导出向导显示进度并到达完成')
    const tableBodies = exportJobBodies.filter((body) => body.kind === 'table')
    const lastTableBody = tableBodies[tableBodies.length - 1] || {}
    check(
      Array.isArray(lastTableBody.columns) && lastTableBody.columns.join(',') === 'name',
      '单表导出请求带上所选列（只导出 name）',
    )
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    console.log('3. 单表 SQL 导入向导的内容选择')
    await page.click('[data-node="table"][data-name="t_one"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导入数据')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导入向导'), {
      timeout: 10000,
    })
    await page.click('.modal input[name="import-format"][value="sql"]')
    await page.waitForSelector('.modal [data-content-mode-picker]', { timeout: 10000 })
    const tableImportText = await page.evaluate(() => document.querySelector('.modal')?.textContent || '')
    check(
      tableImportText.includes('表结构 + 数据') &&
        tableImportText.includes('只表结构') &&
        tableImportText.includes('只数据'),
      '单表 SQL 导入有内容选择按钮',
    )
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    console.log('4. 整库 SQL 导入进度（含 100MB 上限提示）')
    await page.click('[data-node="db"][data-name="main"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导入 SQL 脚本')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导入数据库'), {
      timeout: 10000,
    })
    const modalText = await page.evaluate(() => document.querySelector('.modal')?.textContent || '')
    check(modalText.includes('100MB'), '导入数据库弹窗显示 100MB 上限')
    check(
      modalText.includes('表结构 + 数据') && modalText.includes('只表结构') && modalText.includes('只数据'),
      '导入数据库弹窗有内容选择按钮',
    )
    await page.click('.modal input[name="import-db-content-mode"][value="data"]')
    const fileInput = await page.$('.modal input[type="file"]')
    await fileInput.uploadFile(sqlFile)
    await page.waitForFunction(() => (document.querySelector('.modal input[readonly]')?.value || '').includes('import.sql'), {
      timeout: 15000,
    })
    await clickByText(page, '.modal-foot button', '开始导入')
    await page.waitForSelector('.modal [data-transfer-state="running"]', { timeout: 15000 })
    check(true, '导入时显示运行中的进度条')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-transfer-import-progress.png') })
    await page.waitForFunction(
      () => (document.querySelector('.modal .notice-bar.ok')?.textContent || '').includes('成功 5000'),
      { timeout: 120000 },
    )
    check(true, '导入完成后显示 5000 条全部成功')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-transfer-import-done.png') })
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    const count = await api('/api/query', 'POST', {
      connectionId,
      database: 'main',
      sql: 'SELECT COUNT(*) FROM t_one',
      skipHistory: true,
    })
    check(String(count.json?.statements?.[0]?.rows?.[0]?.[0]) === '5050', '导入后表里是 5050 行')
    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    try {
      server.kill()
    } catch {
      /* 已退出 */
    }
    await sleep(300)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }
}

main()
  .then(() => {
    console.log('')
    if (failures.length) {
      console.log(`✗ ${failures.length} 项未通过：`)
      for (const item of failures) console.log(`   - ${item}`)
      process.exit(1)
    }
    console.log('✓ 全部通过，截图在 shots/verify-transfer-*.png')
  })
  .catch((err) => {
    console.error('验证脚本失败：', err)
    process.exit(1)
  })
