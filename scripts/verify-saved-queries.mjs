/**
 * 查询页「保存查询 / 已保存查询」端到端验证（无头 Chrome + 临时 SQLite 连接）。
 *
 * 覆盖：
 *   1. 查询页工具栏有「保存查询」「已保存查询」按钮，空 SQL 时保存按钮禁用
 *   2. 保存查询弹窗填名称后保存到数据目录 saved-queries.json，标签标题跟着改名
 *   3. 同名再次保存会提示并显示「覆盖保存」，覆盖后不产生重复记录
 *   4. 「已保存查询」里能查看/搜索已保存的 SQL，点「载入」写回当前查询编辑器
 *   5. 删除已保存查询（确认后）
 *   6. 刷新页面后已保存查询仍在（数据在服务端数据目录，不依赖随机端口 localStorage）
 *
 * 脚本自己起一个临时服务（独立数据目录 + 一个 SQLite 连接），不读写真实数据目录。
 * 用法：npm run build 后 node scripts/verify-saved-queries.mjs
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
const PORT = Number(process.env.PORT || 3143)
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
  db.run('CREATE TABLE demo (id INTEGER PRIMARY KEY, name TEXT)')
  db.run("INSERT INTO demo (name) VALUES ('alpha')")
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

async function apiQueries() {
  const response = await fetch(`${BASE}/api/saved-queries`)
  const json = await response.json()
  return json.queries || []
}

async function editorText(page) {
  return page.$eval('.cm-content', (el) => el.innerText)
}

async function setEditor(page, text) {
  await page.click('.cm-content')
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyA')
  await page.keyboard.up('Control')
  if (text) await page.keyboard.type(text)
  else await page.keyboard.press('Backspace')
  await sleep(150)
}

async function waitModalGone(page) {
  await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 10000 })
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-saved-queries-'))
  const dbFile = path.join(dataDir, 'demo.db')
  await makeDatabase(dbFile)
  const savedFile = path.join(dataDir, 'saved-queries.json')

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
      body: JSON.stringify({ name: '保存查询测试', driver: 'sqlite', file: dbFile }),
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
    page.on('dialog', (dialog) => void dialog.accept())

    const openFreshQuery = async () => {
      await page.waitForSelector('.conn-row', { timeout: 15000 })
      await page.click('.conn-row')
      await page.waitForFunction(
        () =>
          Boolean(
            document.querySelector('.conn-row')?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]'),
          ),
        { timeout: 15000 },
      )
      const newQueryButton = await page.evaluateHandle(() =>
        [...document.querySelectorAll('.topbar button')].find((el) => (el.textContent || '').includes('新建查询')),
      )
      const button = newQueryButton.asElement()
      if (!button) throw new Error('找不到顶栏「新建查询」按钮')
      await button.click()
      await page.waitForSelector('.cm-content', { timeout: 15000 })
      await sleep(300)
    }

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await openFreshQuery()

    console.log('1. 工具栏按钮与空 SQL 禁用状态')
    const branch = await page.evaluate(() => ({
      save: Boolean(document.querySelector('[data-action="save-query"]')),
      open: Boolean(document.querySelector('[data-action="open-saved-queries"]')),
      saveDisabled: Boolean(document.querySelector('[data-action="save-query"]')?.disabled),
      saveText: document.querySelector('[data-action="save-query"]')?.textContent?.trim() || '',
      openText: document.querySelector('[data-action="open-saved-queries"]')?.textContent?.trim() || '',
    }))
    check(branch.save && branch.open, '查询页工具栏有「保存查询」和「已保存查询」按钮')
    check(branch.saveText.includes('保存查询') && branch.openText.includes('已保存查询'), '按钮文字正确')
    check(branch.saveDisabled, 'SQL 为空时「保存查询」禁用')

    console.log('2. 保存一条查询')
    await setEditor(page, 'SELECT 1 AS a;')
    check(!(await page.$eval('[data-action="save-query"]', (el) => el.disabled)), '写了 SQL 后「保存查询」可点')
    await page.click('[data-action="save-query"]')
    await page.waitForSelector('[data-action="save-query-name"]', { timeout: 10000 })
    await page.type('[data-action="save-query-name"]', '测试查询 A')
    await page.click('[data-action="save-query-confirm"]')
    await waitModalGone(page)
    await sleep(200)
    let queries = await apiQueries()
    check(queries.length === 1 && queries[0].name === '测试查询 A', `API 里有 1 条已保存查询（${queries.length} 条）`)
    check(queries[0]?.sql === 'SELECT 1 AS a;', `保存的 SQL 正确（实际：${queries[0]?.sql}）`)
    check(fs.existsSync(savedFile), '数据目录里生成了 saved-queries.json')
    check(
      (await page.$eval('.tab.active .tab-title', (el) => el.textContent?.trim() || '')) === '测试查询 A',
      '保存后查询标签标题变成查询名',
    )

    console.log('3. 同名保存提示「覆盖保存」')
    await setEditor(page, 'SELECT 2 AS b;')
    await page.click('[data-action="save-query"]')
    await page.waitForSelector('[data-action="save-query-name"]', { timeout: 10000 })
    await page.type('[data-action="save-query-name"]', '测试查询 A')
    await sleep(100)
    const overwrite = await page.evaluate(() => ({
      warned: Boolean(document.querySelector('[data-saved-query-overwrite]')),
      text: document.querySelector('[data-action="save-query-confirm"]')?.textContent?.trim() || '',
    }))
    check(overwrite.warned, '输入同名时出现覆盖提示')
    check(overwrite.text.includes('覆盖保存'), `按钮文字变成「覆盖保存」（实际：${overwrite.text}）`)
    await page.click('[data-action="save-query-confirm"]')
    await waitModalGone(page)
    await sleep(200)
    queries = await apiQueries()
    check(queries.length === 1, `覆盖保存没有生成重复记录（${queries.length} 条）`)
    check(queries[0]?.sql === 'SELECT 2 AS b;', `覆盖后 SQL 已更新（实际：${queries[0]?.sql}）`)

    console.log('4. 查看 / 搜索 / 载入已保存查询')
    await setEditor(page, 'SELECT 999;')
    await page.click('[data-action="open-saved-queries"]')
    await page.waitForSelector('.saved-query-item', { timeout: 10000 })
    const listInfo = await page.evaluate(() => ({
      count: document.querySelectorAll('.saved-query-item').length,
      name: document.querySelector('.saved-query-name')?.textContent?.trim() || '',
      preview: document.querySelector('.saved-query-preview')?.textContent || '',
    }))
    check(listInfo.count === 1, `弹窗里列出 1 条已保存查询（实际：${listInfo.count}）`)
    check(listInfo.name === '测试查询 A', `列表显示查询名（实际：${listInfo.name}）`)
    check(listInfo.preview.includes('SELECT 2 AS b;'), '列表里能看到 SQL 内容')
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-saved-queries-list.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )
    await page.type('[data-action="saved-query-search"]', '不存在的关键字')
    await sleep(150)
    check(
      (await page.evaluate(() => document.querySelector('.saved-queries-empty')?.textContent || '')).includes('没有匹配'),
      '搜索无结果时显示空状态',
    )
    await page.click('[data-action="saved-query-search"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    await page.waitForSelector('.saved-query-item', { timeout: 5000 })
    await page.click('[data-action="load-saved-query"]')
    await waitModalGone(page)
    await sleep(300)
    const loadedText = await editorText(page)
    check(loadedText.includes('SELECT 2 AS b;'), `点「载入」后编辑器内容变成已保存 SQL（实际：${loadedText.trim()}）`)
    check(
      (await page.$eval('.tab.active .tab-title', (el) => el.textContent?.trim() || '')) === '测试查询 A',
      '载入后查询标签标题是查询名',
    )

    console.log('5. 删除已保存查询')
    await setEditor(page, 'SELECT 3 AS c;')
    await page.click('[data-action="save-query"]')
    await page.waitForSelector('[data-action="save-query-name"]', { timeout: 10000 })
    await page.type('[data-action="save-query-name"]', '测试查询 B')
    await page.click('[data-action="save-query-confirm"]')
    await waitModalGone(page)
    await sleep(200)
    queries = await apiQueries()
    check(queries.length === 2, `现在有 2 条已保存查询（实际：${queries.length}）`)
    await page.click('[data-action="open-saved-queries"]')
    await page.waitForSelector('.saved-query-item', { timeout: 10000 })
    const deleted = await page.evaluate(() => {
      const item = [...document.querySelectorAll('.saved-query-item')].find((el) =>
        (el.querySelector('.saved-query-name')?.textContent || '').includes('测试查询 A'),
      )
      item?.querySelector('[data-action="delete-saved-query"]')?.click()
      return Boolean(item)
    })
    check(deleted, '找到「测试查询 A」的删除按钮')
    await sleep(400)
    queries = await apiQueries()
    check(queries.length === 1 && queries[0].name === '测试查询 B', `删除后只剩测试查询 B（实际：${queries.map((q) => q.name).join('、')}）`)
    // 弹窗还开着（删除不关弹窗），关闭它
    if (await page.$('.modal')) await page.click('.modal-foot .btn')

    console.log('6. 刷新后已保存查询仍在')
    await page.reload({ waitUntil: 'networkidle0' })
    await openFreshQuery()
    await page.click('[data-action="open-saved-queries"]')
    await page.waitForSelector('.saved-query-item', { timeout: 10000 })
    const afterReload = await page.evaluate(() =>
      [...document.querySelectorAll('.saved-query-name')].map((el) => (el.textContent || '').trim()),
    )
    check(afterReload.includes('测试查询 B'), `刷新页面后仍能看到已保存查询（实际：${afterReload.join('、')}）`)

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
    console.log('✅ 保存查询 / 已保存查询功能验证通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
