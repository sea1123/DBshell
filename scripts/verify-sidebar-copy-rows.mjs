/**
 * 侧栏启动不自动打开连接 / 自动加载 / 右键菜单 / 搜索结果刷新 / 「复制到表中」的端到端验证
 * （无头 Chrome + 临时 SQLite 连接，自带临时服务，不碰真实连接与数据）。
 *
 * 覆盖四条用户反馈：
 *   0. 软件启动时不自动选中/展开第一条连接，也不自动读库；
 *   1. 点连接/展开非当前连接时自动读库列表，不用手动点「刷新库列表」；展开库后自动出表；
 *   2. 右击连接行弹出和「…」按钮相同的菜单（SQLite：刷新库列表 / 编辑连接 /
 *      测试连接 / 删除连接，不显示新建数据库、用户管理）；
 *   3. 搜索状态下执行 DDL（新建表）或右键删除表后，左侧搜索结果跟着刷新；
 *   4. 表格工具行新增「复制到表中」：选中行 → 选目标表 → 按列名写入；CSV 按钮已移除。
 *   5. 「复制到表中」的目标库可切换：默认当前库，也能选同一个连接里的其它库
 *      （SQLite 没有多库，这里把 /databases 的响应补一个假库 other，验证切换库后
 *      读表、读列、写行都带着目标库参数；insert 仍写进临时 SQLite 文件）。
 *
 * 用法：npm run build 后 node scripts/verify-sidebar-copy-rows.mjs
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
const PORT = Number(process.env.PORT || 3137)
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

async function makeSqliteDb(file, seedSql) {
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run(seedSql)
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

async function queryRows(connectionId, sql) {
  const response = await fetch(`${BASE}/api/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId, database: 'main', sql }),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(`查询失败：${JSON.stringify(data)}`)
  const statement = data.statements?.find((item) => item.kind === 'rows')
  return statement?.rows ?? []
}

async function connSectionReady(page, name) {
  const started = Date.now()
  while (Date.now() - started < 15000) {
    const ready = await page.evaluate((connName) => {
      const row = document.querySelector(`.conn-row[data-name="${connName}"]`)
      const section = row?.closest('.tree-section')
      return Boolean(section?.querySelector('.tree-row[data-node="db"]'))
    }, name)
    if (ready) return true
    await sleep(200)
  }
  return false
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sidebar-'))
  const dbA = path.join(dataDir, 'a.db')
  const dbB = path.join(dataDir, 'b.db')
  await makeSqliteDb(
    dbA,
    `CREATE TABLE src_a (id INTEGER PRIMARY KEY, name TEXT, memo TEXT);
     INSERT INTO src_a (id, name, memo) VALUES (1, 'alpha', 'm1'), (2, 'beta', 'm2'), (3, 'gamma', 'm3');
     CREATE TABLE dst_a (id INTEGER PRIMARY KEY, name TEXT);
     INSERT INTO dst_a (id, name) VALUES (9, 'existing');
     CREATE VIEW v_a AS SELECT * FROM src_a;`,
  )
  await makeSqliteDb(dbB, `CREATE TABLE demo_b (id INTEGER PRIMARY KEY, name TEXT);`)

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
    const connA = await addConnection('连接 A', dbA)
    await addConnection('连接 B', dbB)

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

    console.log('0. 启动时不自动打开第一条连接')
    await page.waitForFunction(() => document.querySelectorAll('.conn-row').length === 2, { timeout: 10000 })
    const startupState = await page.evaluate(() => ({
      active: document.querySelector('.conn-row.active .conn-name')?.textContent?.trim() || '',
      dbRows: document.querySelectorAll('.tree-row[data-node="db"]').length,
    }))
    check(!startupState.active, `启动时没有默认选中第一条连接（实际：${startupState.active || '无'}）`)
    check(startupState.dbRows === 0, `启动时没有自动展开连接/读库（实际库节点：${startupState.dbRows}）`)

    console.log('1. 点连接 A → 自动加载库；展开非当前连接不抢当前')
    await page.click('.conn-row[data-name="连接 A"]')
    check(await connSectionReady(page, '连接 A'), '点连接 A 后自动加载出数据库')
    const bBefore = await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="连接 B"]')
      return Boolean(row?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]'))
    })
    check(!bBefore, '未展开的连接 B 此时还没有读库')
    await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="连接 B"]')
      row?.querySelector('.caret')?.click()
    })
    check(await connSectionReady(page, '连接 B'), '只点开 B 的箭头（不点行）也自动出现数据库')
    const activeAfterExpand = await page.evaluate(
      () => document.querySelector('.conn-row.active .conn-name')?.textContent?.trim() || '',
    )
    check(activeAfterExpand === '连接 A', `展开 B 不会改变当前连接（实际：${activeAfterExpand || '无'}）`)
    const bTables = await page.evaluate(async () => {
      const row = document.querySelector('.conn-row[data-name="连接 B"]')
      const section = row?.closest('.tree-section')
      const db = section?.querySelector('.tree-row[data-node="db"]')
      db?.click()
      await new Promise((resolve) => setTimeout(resolve, 300))
      const category = section?.querySelector('.tree-row[data-node="category"][data-name="tables"]')
      category?.click()
      for (let i = 0; i < 80; i += 1) {
        const table = section?.querySelector('.tree-row[data-node="table"]')
        if (table) return table.getAttribute('data-name')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return null
    })
    check(bTables === 'demo_b', `展开 B 的库后自动出表（实际：${bTables || '没等到'}`)

    console.log('2. 右击连接行 → 同一份连接菜单')
    await page.click('.conn-row[data-name="连接 B"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 5000 })
    const menuItems = await page.$$eval('.menu-item', (els) =>
      els.map((el) => el.textContent?.trim() || '').filter(Boolean),
    )
    for (const label of ['刷新库列表', '编辑连接', '测试连接', '删除连接']) {
      check(menuItems.some((item) => item.includes(label)), `右键菜单包含「${label}」`)
    }
    check(!menuItems.some((item) => item.includes('新建数据库')), 'SQLite 连接菜单不显示「新建数据库」')
    check(!menuItems.some((item) => item.includes('用户管理')), 'SQLite 连接菜单不显示「用户管理」')
    await page.keyboard.press('Escape')
    await sleep(200)

    console.log('3. 搜索状态下新建 / 删除表 → 左侧搜索结果刷新')
    await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="连接 A"]')
      const section = row?.closest('.tree-section')
      section?.querySelector('.tree-row[data-node="db"]')?.click()
      setTimeout(() => {
        section?.querySelector('.tree-row[data-node="category"][data-name="tables"]')?.click()
      }, 300)
    })
    await page.waitForSelector('.tree-row[data-node="table"][data-name="src_a"]', { timeout: 10000 })
    await page.click('.sidebar-search input')
    await page.keyboard.type('zz')
    await page.waitForFunction(
      () => Boolean(document.querySelector('.search-results')),
      { timeout: 5000 },
    )
    await sleep(400)
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.topbar button')].find((el) =>
        (el.textContent || '').includes('新建查询'),
      )
      button?.click()
    })
    await page.waitForSelector('.cm-content', { timeout: 10000 })
    await sleep(300)
    await page.click('.cm-content')
    await page.keyboard.type('CREATE TABLE zz_new (id INTEGER PRIMARY KEY, name TEXT);')
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    let created = false
    try {
      await page.waitForSelector('.search-row[data-table="zz_new"]', { timeout: 10000 })
      created = true
    } catch {
      /* 没刷新出来 */
    }
    check(created, '执行 CREATE TABLE 后搜索结果里出现新表 zz_new')

    if (created) {
      await page.click('.search-row[data-table="zz_new"]', { button: 'right' })
      await page.waitForSelector('.menu', { timeout: 5000 })
      await page.evaluate(() => {
        const item = [...document.querySelectorAll('.menu-item')].find((el) =>
          (el.textContent || '').includes('删除表'),
        )
        item?.click()
      })
      await page.waitForSelector('.modal', { timeout: 5000 })
      await page.evaluate(() => {
        const button = [...document.querySelectorAll('.modal-foot button')].find((el) =>
          (el.textContent || '').includes('确认删除'),
        )
        button?.click()
      })
      let dropped = false
      try {
        await page.waitForFunction(
          () => !document.querySelector('.search-row[data-table="zz_new"]'),
          { timeout: 10000 },
        )
        dropped = true
      } catch {
        /* 没有移除 */
      }
      check(dropped, '右键删除表后搜索结果里不再显示 zz_new')
    } else {
      failures.push('跳过删除表验证（zz_new 没出现在搜索结果里）')
    }

    console.log('4. 表格工具行：移除 CSV、增加「复制到表中」')
    await page.evaluate(() => {
      const clear = document.querySelector('.sidebar-search .search-clear')
      clear?.click()
    })
    await sleep(300)
    await page.waitForSelector('.tree-row[data-node="table"][data-name="dst_a"]', { timeout: 10000 })
    // 先把目标表 dst_a 的数据标签开着，复制完要自动刷新
    await page.click('.tree-row[data-node="table"][data-name="dst_a"]')
    await page.waitForFunction(
      () => (document.querySelectorAll('.grid tbody tr').length || 0) > 0,
      { timeout: 15000 },
    )
    await page.click('.tree-row[data-node="table"][data-name="src_a"]')
    await page.waitForFunction(
      () => (document.querySelectorAll('.grid tbody tr').length || 0) >= 3,
      { timeout: 15000 },
    )
    const hasCsv = await page.evaluate(() =>
      [...document.querySelectorAll('.head-tools .btn, .result-tools .btn')].some((el) =>
        (el.textContent || '').trim() === 'CSV',
      ),
    )
    check(!hasCsv, '结果工具行里已经没有 CSV 下载按钮')
    const hasCopyButton = await page.evaluate(() => Boolean(document.querySelector('[data-action="copy-to-table"]')))
    check(hasCopyButton, '结果工具行里有「复制到表中」按钮')

    // 选中第 1、3 行（Ctrl 多选）
    const rowNums = await page.$$('.grid tbody tr .rownum')
    if (rowNums.length >= 3) {
      await rowNums[0].click()
      await page.keyboard.down('Control')
      await rowNums[2].click()
      await page.keyboard.up('Control')
    }
    await sleep(200)
    const selectedCount = await page.evaluate(() => document.querySelectorAll('.grid tbody tr.row-selected').length)
    check(selectedCount === 2, `选中了 2 行（实际：${selectedCount}）`)

    await page.click('[data-action="copy-to-table"]')
    await page.waitForSelector('.modal', { timeout: 5000 })
    await page.waitForSelector('[data-action="copy-target"]', { timeout: 10000 })
    const targetNames = await page.$$eval('[data-action="copy-target"]', (els) =>
      els.map((el) => el.getAttribute('data-name')),
    )
    check(targetNames.includes('dst_a'), '目标表列表里有 dst_a')
    check(!targetNames.includes('v_a'), '视图不出现在目标表列表里')
    await page.click('[data-action="copy-target"][data-name="dst_a"]')
    await page.waitForFunction(
      () => Boolean(document.querySelector('.copy-map')?.textContent?.includes('id')),
      { timeout: 5000 },
    )
    const mapText = await page.$eval('.copy-map', (el) => el.textContent || '')
    check(mapText.includes('id') && mapText.includes('name'), '列映射按列名匹配 id / name')
    check(mapText.includes('memo'), '目标表没有的 memo 列会被忽略并提示')
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-sidebar-copy-rows-dialog.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )
    await page.click('[data-action="copy-confirm"]')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 10000 })
    await sleep(500)

    const rows = await queryRows(connA.id, 'SELECT id, name FROM dst_a ORDER BY id')
    check(
      rows.length === 3 && rows[0]?.[0] === 1 && rows[0]?.[1] === 'alpha' && rows[1]?.[0] === 3 && rows[1]?.[1] === 'gamma',
      `只把选中的 2 行写进 dst_a（实际：${JSON.stringify(rows)}）`,
    )

    // 之前开着的 dst_a 标签应该已经自动刷新出 3 行
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.tab')].find((el) => (el.textContent || '').trim().startsWith('dst_a'))
      tab?.click()
    })
    await sleep(600)
    const dstRows = await page.evaluate(() => document.querySelectorAll('.grid tbody tr').length)
    check(dstRows === 3, `已打开的目标表标签自动刷新为 3 行（实际：${dstRows}）`)

    console.log('5. 「复制到表中」可切换目标库')
    await page.click('.tree-row[data-node="table"][data-name="src_a"]')
    await page.waitForFunction(
      () => (document.querySelectorAll('.grid tbody tr').length || 0) >= 3,
      { timeout: 15000 },
    )
    const rowTwo = (await page.$$('.grid tbody tr .rownum'))[1]
    if (rowTwo) await rowTwo.click()

    // SQLite 连接只有一个 main 库；拦截 /databases 的响应，补一个假库 other
    const tableRequests = []
    const insertBodies = []
    page.on('request', (request) => {
      if (request.method() === 'GET' && /\/api\/connections\/[^/]+\/tables\?/.test(request.url())) {
        tableRequests.push(request.url())
      }
      if (request.method() === 'POST' && request.url().endsWith('/api/rows/insert-many')) {
        try {
          insertBodies.push(JSON.parse(request.postData() || '{}'))
        } catch {
          /* 记不下来不影响后面的断言 */
        }
      }
    })
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.method() === 'GET' && /\/api\/connections\/[^/]+\/databases$/.test(request.url())) {
        fetch(request.url())
          .then((response) => response.json())
          .then((data) => {
            if (!data.databases.some((item) => item.name === 'other')) {
              data.databases.push({ name: 'other', system: false })
            }
            return request.respond({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(data),
            })
          })
          .catch(() => request.abort())
      } else {
        void request.continue()
      }
    })

    await page.click('[data-action="copy-to-table"]')
    await page.waitForSelector('.modal', { timeout: 5000 })
    await page.waitForSelector('[data-action="copy-target-database"]', { timeout: 10000 })
    await page.waitForFunction(
      () => {
        const select = document.querySelector('[data-action="copy-target-database"]')
        return [...(select?.options || [])].some((option) => option.value === 'other')
      },
      { timeout: 10000 },
    )
    const dbOptions = await page.$$eval('[data-action="copy-target-database"] option', (els) =>
      els.map((el) => el.value),
    )
    check(
      dbOptions.includes('main') && dbOptions.includes('other'),
      `目标库下拉包含当前库 main 和同连接的其它库 other（实际：${dbOptions.join(', ')}）`,
    )
    const defaultDb = await page.$eval('[data-action="copy-target-database"]', (el) => el.value)
    check(defaultDb === 'main', `目标库默认是当前库 main（实际：${defaultDb}）`)

    const beforeSwitch = tableRequests.length
    await page.select('[data-action="copy-target-database"]', 'other')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-action="copy-target-database"]')?.value === 'other' &&
        Boolean(document.querySelector('[data-action="copy-target"][data-name="dst_a"]')),
      { timeout: 10000 },
    )
    check(
      tableRequests.slice(beforeSwitch).some((url) => url.includes('database=other')),
      '切到 other 后按目标库重新读取表列表',
    )
    await page.click('[data-action="copy-target"][data-name="dst_a"]')
    await page.waitForFunction(
      () => Boolean(document.querySelector('.copy-map')?.textContent?.includes('id')),
      { timeout: 5000 },
    )
    await page.click('[data-action="copy-confirm"]')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 10000 })
    await sleep(400)

    const crossBody = insertBodies[insertBodies.length - 1]
    check(
      crossBody?.database === 'other' && crossBody?.table === 'dst_a',
      `写入请求带着目标库 other（实际：${JSON.stringify({ database: crossBody?.database, table: crossBody?.table })}）`,
    )
    const afterCross = await queryRows(connA.id, 'SELECT id, name FROM dst_a ORDER BY id')
    check(
      afterCross.length === 4 && afterCross.some((row) => row[0] === 2 && row[1] === 'beta'),
      `切库后仍按列名把第 2 行写进目标表（实际：${JSON.stringify(afterCross)}）`,
    )

    console.log('6. 结构页列区可调整，视图私有注释持久化并显示在侧栏')
    await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="连接 A"]')
      const section = row?.closest('.tree-section')
      section?.querySelector('.tree-row[data-node="category"][data-name="views"]')?.click()
    })
    await page.waitForSelector('.tree-row[data-node="table"][data-name="v_a"][data-type="view"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="table"][data-name="v_a"]')
    await page.waitForSelector('.view-tab', { timeout: 10000 })
    await page.$$eval('.view-tab', (tabs) => tabs.find((tab) => tab.textContent?.includes('结构'))?.click())
    await page.waitForSelector('[data-action="view-private-alias"]', { timeout: 10000 })
    await page.waitForSelector('[data-action="resize-structure-columns"]', { timeout: 10000 })
    const heightBefore = await page.evaluate(() => {
      const wrap = document.querySelector('.struct-columns-wrap')
      const handle = document.querySelector('[data-action="resize-structure-columns"]')
      if (!wrap || !handle) return null
      const r = handle.getBoundingClientRect()
      const before = wrap.getBoundingClientRect().height
      const init = { bubbles: true, pointerId: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
      handle.dispatchEvent(new PointerEvent('pointerdown', init))
      window.dispatchEvent(new PointerEvent('pointermove', { ...init, clientY: init.clientY + 65 }))
      window.dispatchEvent(new PointerEvent('pointerup', { ...init, clientY: init.clientY + 65 }))
      return before
    })
    await sleep(150)
    const heightAfter = await page.$eval('.struct-columns-wrap', (el) => el.getBoundingClientRect().height)
    check(
      heightBefore != null && heightAfter > heightBefore + 40,
      `列区域可拖动增加高度（${Math.round(heightBefore || 0)} → ${Math.round(heightAfter)}）`,
    )

    await page.click('[data-action="view-private-alias"]')
    await page.keyboard.type('个人视图备注')
    const noteInput = await page.$('[data-view-column-note]')
    if (noteInput) {
      await noteInput.click()
      await page.keyboard.type('仅我可见字段注释')
    }
    await page.waitForFunction(
      () => [...document.querySelectorAll('.tree-private-alias')].some((el) => el.textContent?.includes('个人视图备注')),
      { timeout: 5000 },
    )
    const annotationValue = await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('dbshell.view-annotations.v1') || '{}')
      const entry = Object.values(data).find((value) => value.alias === '个人视图备注')
      return { alias: entry?.alias, columnNote: Object.values(entry?.columns || {})[0] }
    })
    check(
      annotationValue.alias === '个人视图备注' && annotationValue.columnNote === '仅我可见字段注释',
      `私有别名/字段备注写入本地存储（实际：${JSON.stringify(annotationValue)}）`,
    )
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-view-private-annotation.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )

    console.log('7. 标签栏溢出时左右浏览、全部标签菜单和激活标签可见')
    await page.setViewport({ width: 900, height: 700 })
    for (let i = 0; i < 5; i += 1) await page.click('.tab-plus')
    await page.waitForSelector('[data-action="scroll-tabs-left"]', { timeout: 5000 })
    const navAvailable = Boolean(
      (await page.$('[data-action="scroll-tabs-left"]')) &&
        (await page.$('[data-action="scroll-tabs-right"]')) &&
        (await page.$('[data-action="tab-overflow-picker"]')),
    )
    check(navAvailable, '标签溢出时出现左右浏览和全部标签按钮')
    const plusState = await page.evaluate(() => {
      const button = document.querySelector('.tab-plus')
      if (!button) return { fixed: false, visible: false, hit: false }
      const rect = button.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        fixed: Boolean(button.closest('.tabbar-actions')),
        visible:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= 0 &&
          rect.right <= window.innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= window.innerHeight,
        hit: Boolean(hit?.closest('.tab-plus')),
      }
    })
    check(
      plusState.fixed && plusState.visible && plusState.hit,
      `标签溢出时「新建查询 +」仍在固定操作区可见（实际：${JSON.stringify(plusState)}）`,
    )
    await page.waitForFunction(
      () => {
        const strip = document.querySelector('.tabbar-scroll')
        const active = document.querySelector('.tab.active')
        if (!strip || !active) return false
        const s = strip.getBoundingClientRect()
        const t = active.getBoundingClientRect()
        return t.left >= s.left - 1 && t.right <= s.right + 1
      },
      { timeout: 5000 },
    )
    check(true, '当前激活标签自动滚入可视区域')
    await page.click('[data-action="tab-overflow-picker"]')
    await page.waitForSelector('.menu', { timeout: 5000 })
    const menuTitles = await page.$$eval('.menu-item', (els) => els.map((el) => (el.textContent || '').trim()))
    const tabCount = await page.$$eval('.tab', (els) => els.length)
    check(menuTitles.length === tabCount, `全部标签菜单列出全部 ${tabCount} 个标签`)
    await page.click('.menu-item')
    let activeVisibleAfterJump = true
    try {
      await page.waitForFunction(
        () => {
          const strip = document.querySelector('.tabbar-scroll')
          const active = document.querySelector('.tab.active')
          if (!strip || !active) return false
          const s = strip.getBoundingClientRect()
          const t = active.getBoundingClientRect()
          return t.left >= s.left - 1 && t.right <= s.right + 1
        },
        { timeout: 5000 },
      )
    } catch {
      activeVisibleAfterJump = false
    }
    check(activeVisibleAfterJump, '从全部标签菜单跳转后目标标签可见')
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-tab-overflow.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )

    await page.setViewport({ width: 1440, height: 900 })
    await page.reload({ waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row[data-name="连接 A"]')
    await page.click('.conn-row[data-name="连接 A"]')
    await page.waitForSelector('.tree-row[data-node="db"][data-name="main"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="db"][data-name="main"]')
    await page.waitForSelector('.tree-row[data-node="category"][data-name="views"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="category"][data-name="views"]')
    await page.waitForSelector('.tree-row[data-node="table"][data-name="v_a"]', { timeout: 10000 })
    const aliasAfterReload = await page.$eval(
      '.tree-row[data-node="table"][data-name="v_a"] .tree-private-alias',
      (el) => (el.textContent || '').trim(),
    )
    check(aliasAfterReload.includes('个人视图备注'), `刷新后侧栏仍显示私有视图注释名（${aliasAfterReload}）`)

    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-sidebar-copy-rows.png'),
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
    console.log('✅ 侧栏自动加载 / 右键菜单 / 搜索刷新 / 复制到表中 全部通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
