/**
 * 0.5.7 交互四项的端到端验证（无头 Chrome + 临时 SQLite 服务，不读写真实连接配置）：
 *   1. 成功消息（消息 N）默认只显示摘要，点击展开详情
 *   2. 失败汇总页隐藏重复的顶部页签栏，成功语句和失败项一样逐条摘要/展开
 *   3. 鼠标点进 SQL 编辑器里的一条语句会自动选中整条，运行 / Ctrl+Enter 只执行这条
 *   4. 表过滤栏输入字段开头时弹出当前表字段候选（如 fi → file_id、file_name）
 *
 * 用法：npm run build 后 node scripts/verify-sql-ux.mjs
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
const PORT = Number(process.env.PORT || 3146)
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

async function makeSqliteDb(file) {
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run(
    'CREATE TABLE files (id INTEGER PRIMARY KEY, file_id TEXT, file_name TEXT, file_path TEXT, status TEXT)',
  )
  db.run(
    "INSERT INTO files (file_id, file_name, file_path, status) VALUES " +
      "('f1', 'alpha.txt', '/data/alpha.txt', 'active'), " +
      "('f2', 'beta.txt', '/data/beta.txt', 'active'), " +
      "('f3', 'gamma.txt', '/data/gamma.txt', 'deleted')",
  )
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sql-ux-'))
  const dbFile = path.join(dataDir, 'files.db')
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
      body: JSON.stringify({ name: 'SQL交互测试', driver: 'sqlite', file: dbFile }),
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
    const querySqls = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/query') || request.method() !== 'POST') return
      try {
        const body = JSON.parse(request.postData() || '{}')
        if (typeof body.sql === 'string' && !body.skipHistory) querySqls.push(body.sql)
      } catch {
        /* 忽略 */
      }
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    const topbarButtons = await page.$$eval('.topbar button', (els) =>
      els.map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()),
    )
    const diagnoseAt = topbarButtons.findIndex((text) => text === '诊断')
    check(
      diagnoseAt >= 0 && topbarButtons[diagnoseAt + 1] === '新建查询',
      `顶栏「新建查询」在「诊断」后面（实际：${topbarButtons.join(' / ')}）`,
    )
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
    await page.waitForSelector('.tree-row[data-node="category"][data-name="tables"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="category"][data-name="tables"]')
    await page.waitForSelector('.tree-row[data-node="table"][data-name="files"]', { timeout: 15000 })
    await page.click('.tree-row[data-node="table"][data-name="files"]')
    await page.waitForSelector('.grid thead th', { timeout: 20000 })
    await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length === 3, { timeout: 15000 })

    /* ---------- 4. 表过滤栏字段联想 ---------- */
    console.log('1. 表过滤栏字段联想')
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.type('fi')
    await page.waitForSelector('[data-action="table-filter-suggestions"]', { timeout: 5000 })
    const suggestionColumns = await page.$$eval('[data-action="table-filter-suggestion"]', (els) =>
      els.map((el) => el.getAttribute('data-column') || ''),
    )
    check(
      ['file_id', 'file_name', 'file_path'].every((name) => suggestionColumns.includes(name)),
      `输入 fi 联想出 file_id / file_name / file_path（实际：${suggestionColumns.join('、') || '无'}）`,
    )
    check(!suggestionColumns.includes('status'), '不匹配的 status 不出现')
    check(
      (await page.$$eval('[data-action="table-filter-suggestion"] .filter-suggest-type', (els) => els.length)) > 0,
      '候选里带字段类型',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sql-ux-filter-suggest.png') })

    // 键盘选中第一个候选
    await page.keyboard.press('Enter')
    await sleep(150)
    const acceptedValue = await page.$eval('[data-action="table-filter-input"]', (el) => el.value)
    check(acceptedValue === 'file_id', `Enter 选中当前候选（实际：${acceptedValue}）`)
    check((await page.$$('[data-action="table-filter-suggestions"]')).length === 0, '选中后候选菜单关闭')

    // 鼠标点候选
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('fi')
    await page.waitForSelector('[data-action="table-filter-suggestion"][data-column="file_name"]', { timeout: 5000 })
    await page.click('[data-action="table-filter-suggestion"][data-column="file_name"]')
    await sleep(150)
    check(
      (await page.$eval('[data-action="table-filter-input"]', (el) => el.value)) === 'file_name',
      '点击候选字段会填入输入框',
    )

    // 继续输入完整条件，字符串里的内容不弹候选，Enter 仍执行过滤
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.type("file_id like 'f1%'")
    check((await page.$$('[data-action="table-filter-suggestions"]')).length === 0, '字符串字面量里不再弹出字段候选')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length === 1, { timeout: 15000 })
    const filteredRow = await page.$$eval('.grid tbody tr:first-child td', (cells) =>
      cells.map((td) => (td.textContent || '').trim()),
    )
    check(filteredRow.includes('f1'), `回车执行过滤后只剩 f1（实际：${filteredRow.join(' | ')}）`)

    /* ---------- 3. 编辑器：点进语句自动选中整条并只执行它 ---------- */
    console.log('2. SQL 编辑器点进语句自动选中并只执行这条')
    const newQuery = await page.evaluateHandle(() =>
      [...document.querySelectorAll('.topbar button')].find((el) => (el.textContent || '').includes('新建查询')),
    )
    await newQuery.asElement().click()
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await sleep(250)

    const typeSql = async (sql) => {
      await page.click('.cm-content')
      await page.keyboard.down('Control')
      await page.keyboard.press('KeyA')
      await page.keyboard.up('Control')
      await page.keyboard.type(sql)
      await sleep(250)
    }

    const clickLine = async (index) => {
      const line = (await page.$$('.cm-line'))[index]
      if (!line) throw new Error(`找不到第 ${index + 1} 行`)
      const box = await line.boundingBox()
      await page.mouse.click(box.x + Math.min(60, box.width - 4), box.y + box.height / 2)
      await sleep(150)
    }

    const editorSelection = () =>
      page.$eval('.editor-host', (el) => ({
        from: Number(el.dataset.selectionFrom || 0),
        to: Number(el.dataset.selectionTo || 0),
        empty: el.dataset.selectionEmpty === 'true',
        text: el.dataset.selectionText || '',
      }))

    const sqlThree = "SELECT 'one' AS label;\nSELECT 'two' AS label;\nSELECT 'three' AS label;"
    await typeSql(sqlThree)
    const statementTwo = "SELECT 'two' AS label;"
    const statementThree = "SELECT 'three' AS label;"
    await clickLine(1)
    let selection = await editorSelection()
    check(!selection.empty, '鼠标点进第 2 条语句后出现选区')
    check(selection.text === statementTwo, `选中的是第 2 条完整语句（实际：${JSON.stringify(selection.text)}）`)

    // 运行按钮只执行选中的这一条
    await page.click('.editor-toolbar .btn.primary')
    await page.waitForSelector('.grid thead th', { timeout: 15000 })
    await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length === 1, { timeout: 15000 })
    const secondCells = await page.$$eval('.grid tbody tr:first-child td', (cells) =>
      cells.map((td) => (td.textContent || '').trim()),
    )
    check(secondCells.includes('two'), `点运行只执行第 2 条语句（结果：${secondCells.join(' | ')}）`)
    check(
      (querySqls[querySqls.length - 1] || '').trim() === statementTwo,
      `请求里的 SQL 只有第 2 条（实际：${JSON.stringify(querySqls[querySqls.length - 1])}）`,
    )
    check((await page.$$('.result-tab')).length === 1, '只返回 1 个结果页签')

    // 点第 3 条语句，Ctrl+Enter 只执行第 3 条
    await clickLine(2)
    selection = await editorSelection()
    check(selection.text === statementThree, `点第 3 条语句会选中第 3 条（实际：${JSON.stringify(selection.text)}）`)
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await page.waitForFunction(
      () => {
        const cells = [...document.querySelectorAll('.grid tbody tr:first-child td')].map((td) => (td.textContent || '').trim())
        return cells.includes('three')
      },
      { timeout: 15000 },
    )
    check(
      (querySqls[querySqls.length - 1] || '').trim() === statementThree,
      `Ctrl+Enter 只执行第 3 条（实际：${JSON.stringify(querySqls[querySqls.length - 1])}）`,
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sql-ux-statement-selected.png') })

    // 再点一次同一条语句：回到普通光标（方便编辑）
    await clickLine(1)
    await clickLine(1)
    selection = await editorSelection()
    check(selection.empty, '同一语句再点一次回到普通光标（可编辑）')

    // 字符串里的分号不能把语句切断
    await typeSql("SELECT 'a;b' AS label;\nSELECT 'second' AS label;")
    await clickLine(0)
    selection = await editorSelection()
    check(
      selection.text === "SELECT 'a;b' AS label;",
      `字符串里的分号不影响语句边界（实际：${JSON.stringify(selection.text)}）`,
    )

    /* ---------- 1. 多条成功消息：默认摘要，点击展开 ---------- */
    console.log('3. 成功消息默认摘要、点击展开')
    const newQuery2 = await page.evaluateHandle(() =>
      [...document.querySelectorAll('.topbar button')].find((el) => (el.textContent || '').includes('新建查询')),
    )
    await newQuery2.asElement().click()
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await sleep(200)
    await typeSql(
      'CREATE TABLE t_msg (id INTEGER PRIMARY KEY);\nINSERT INTO t_msg (id) VALUES (1);\nINSERT INTO t_msg (id) VALUES (2);',
    )
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await page.waitForSelector('.result-tab', { timeout: 15000 })
    await sleep(400)
    const messageUi = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('.result-tab')].map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()),
      split: document.querySelectorAll('.exec-split').length,
      failureItems: document.querySelectorAll('.failure-item').length,
      successItems: document.querySelectorAll('.success-item').length,
      successDetails: document.querySelectorAll('.success-detail').length,
      summary: document.querySelector('.success-summary')?.innerText.replace(/\s+/g, ' ').trim() || '',
    }))
    check(
      messageUi.tabs.filter((text) => text.startsWith('消息')).length === 3,
      `3 条成功命令显示为 3 个消息页签（实际：${messageUi.tabs.join(' / ')}）`,
    )
    check(messageUi.successItems === 1, '消息页只显示当前一条消息卡片')
    check(messageUi.split === 0 && messageUi.failureItems === 0, '只有成功时不显示失败栏')
    check(messageUi.successDetails === 0, '成功消息默认收起，只显示摘要')
    check(
      messageUi.summary.includes('执行成功') && messageUi.summary.includes('影响'),
      `摘要里显示执行成功与影响行数（实际：${messageUi.summary}）`,
    )
    await page.click('.success-item .success-summary')
    await page.waitForSelector('.success-detail', { timeout: 5000 })
    const messageDetail = await page.$eval('.success-detail', (el) => (el.textContent || '').replace(/\s+/g, ' '))
    check(messageDetail.includes('CREATE TABLE t_msg'), `点击后展开 SQL 详情（实际：${messageDetail.slice(0, 60)}）`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sql-ux-message-expanded.png') })

    /* ---------- 2. 失败汇总：去顶部栏 + 成功项同样摘要/展开 ---------- */
    console.log('4. 失败汇总页去掉顶部栏，成功项也逐条摘要/展开')
    await typeSql(
      'CREATE TABLE t_ok1 (id INTEGER);\nINSERT INTO missing_table_xyz (id) VALUES (1);\nCREATE TABLE t_ok2 (id INTEGER);',
    )
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await page.waitForSelector('.exec-split', { timeout: 15000 })
    await sleep(300)
    const splitUi = await page.evaluate(() => ({
      resultHead: document.querySelectorAll('.result-head').length,
      failureTabs: document.querySelectorAll('.failure-tab').length,
      successItems: document.querySelectorAll('.success-item').length,
      successDetails: document.querySelectorAll('.success-detail').length,
      failureItems: document.querySelectorAll('.failure-item').length,
      sideMeta: document.querySelector('.exec-side-meta')?.textContent || '',
    }))
    check(splitUi.resultHead === 0 && splitUi.failureTabs === 0, '没有数据结果时顶部页签栏整行移除')
    check(splitUi.successItems === 2, `左栏逐条列出 2 条成功语句（实际 ${splitUi.successItems}）`)
    check(splitUi.successDetails === 0, '成功语句默认只显示摘要')
    check(splitUi.failureItems === 1, `右栏列出 1 条失败语句（实际 ${splitUi.failureItems}）`)
    check(splitUi.sideMeta.includes('共 3 条语句') && splitUi.sideMeta.includes('ms'), '分栏头部保留语句总数与查询时间')

    await page.click('.success-item .success-summary')
    await page.waitForSelector('.success-detail', { timeout: 5000 })
    const splitDetail = await page.$eval('.success-detail', (el) => (el.textContent || '').replace(/\s+/g, ' '))
    check(splitDetail.includes('CREATE TABLE t_ok1'), '点击成功项展开 SQL 详情')
    await page.click('.failure-item .failure-summary')
    await page.waitForSelector('.failure-detail', { timeout: 5000 })
    check(Boolean(await page.$('.failure-detail')), '失败项仍可点击展开')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sql-ux-failure-split.png') })

    // 只有失败（0 条成功）：整个窗口只显示失败栏，不再留空的成功列
    await typeSql('SELECT * FROM missing_only_one;')
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await page.waitForSelector('.exec-split', { timeout: 15000 })
    await sleep(300)
    const onlyFailUi = await page.evaluate(() => ({
      split: document.querySelectorAll('.exec-split').length,
      single: document.querySelectorAll('.exec-split.single').length,
      sides: document.querySelectorAll('.exec-side').length,
      successSides: document.querySelectorAll('.success-head').length,
      failureItems: document.querySelectorAll('.failure-item').length,
      failHead: document.querySelector('.fail-head')?.innerText || '',
      width: document.querySelector('.exec-side')?.getBoundingClientRect().width ?? 0,
      bodyWidth: document.querySelector('.result-body')?.getBoundingClientRect().width ?? 0,
    }))
    check(onlyFailUi.split === 1 && onlyFailUi.single === 1, '只有失败时汇总区为单栏')
    check(onlyFailUi.sides === 1 && onlyFailUi.successSides === 0, '只有失败时不再渲染空的成功栏')
    check(onlyFailUi.failureItems === 1, `失败栏列出失败语句（实际 ${onlyFailUi.failureItems}）`)
    check(
      onlyFailUi.failHead.includes('查询时间') && Math.abs(onlyFailUi.width - onlyFailUi.bodyWidth) <= 2,
      `失败栏占满整个窗口（${Math.round(onlyFailUi.width)} / ${Math.round(onlyFailUi.bodyWidth)}）`,
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-sql-ux-only-failure.png') })

    check(consoleErrors.length === 0, `没有控制台错误${consoleErrors.length ? `：${consoleErrors.slice(0, 2).join(' | ')}` : ''}`)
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
    console.error(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 消息折叠 / 失败汇总 / 语句选中执行 / 过滤栏字段联想 全部通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
