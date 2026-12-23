/**
 * 表视图过滤栏的端到端验证（无头 Chrome + 本机 MySQL）：
 *   1. 「数据 / 结构」这一行下面有 WHERE 输入栏
 *   2. 只填 WHERE 后面的条件，回车后直接显示过滤后的数据
 *   3. 条件写错时不动当前数据，右下角浮层显示错误原因
 *   4. 「清除」恢复全量数据
 *   5. 过滤查询不写 SQL 历史
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口，且有一个能连通的 MySQL 连接。
 * 用法：node scripts/verify-table-filter.mjs
 * 只临时建/删 cloud.zz_ui_verify_tmp，结束后必然清理。
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const TABLE = 'zz_ui_verify_tmp'

const failures = []
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(condition, message) {
  if (condition) {
    console.log(`   ✓ ${message}`)
  } else {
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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })

  const connRes = await fetch(`${BASE}/api/connections`)
  const connJson = await connRes.json()
  const connection = connJson.connections?.find((item) => item.driver === 'mysql') || connJson.connections?.[0]
  if (!connection) throw new Error('没有可用的数据库连接')

  const runSql = async (sql, database = 'cloud') => {
    const res = await fetch(`${BASE}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionId: connection.id, database, sql, skipHistory: true }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(`SQL 执行失败：${json?.error?.message || res.status}`)
    const failed = (json.statements || []).find((statement) => statement.status === 'error')
    if (failed) throw new Error(`SQL 执行失败：${failed.error?.message}`)
    return json
  }

  const historySnapshot = async () => {
    const res = await fetch(`${BASE}/api/history?limit=30`)
    return res.json()
  }

  const dropTmp = async () => {
    try {
      await runSql(`DROP TABLE IF EXISTS cloud.${TABLE}`)
    } catch {
      /* 清理失败不覆盖主结论 */
    }
  }

  await dropTmp()
  await runSql(
    `CREATE TABLE cloud.${TABLE} (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, note VARCHAR(50) NULL)`,
  )
  await runSql(
    `INSERT INTO cloud.${TABLE} (name, note) VALUES ('alpha', 'n1'), ('beta', 'n2'), ('gamma', 'n3')`,
  )

  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
  })

  const gridRows = () =>
    page.$$eval('.grid tbody tr', (rows) =>
      rows.map((row) => [...row.querySelectorAll('td')].map((cell) => (cell.textContent || '').trim())),
    )

  const waitRowCount = (count) =>
    page.waitForFunction(
      (expected) => document.querySelectorAll('.grid tbody tr').length === expected,
      { timeout: 20000 },
      count,
    )

  const setFilter = async (text) => {
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    if (text) await page.keyboard.type(text)
    else await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
  }

  try {
    const historyBefore = await historySnapshot()

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })

    /* ---------- 打开表 ---------- */
    await page.waitForSelector('.conn-row', { timeout: 25000 })
    if (!(await page.$('.tree-row[data-node="db"]'))) {
      const connRow = await page.$('.conn-row')
      if (connRow) await connRow.click()
    }
    await page.waitForSelector('.tree-row[data-node="db"]', { timeout: 25000 })
    await page.click('.tree-row[data-node="db"][data-name="cloud"]')
    await page.waitForSelector('.tree-row[data-node="category"]', { timeout: 20000 })
    await page.click('.tree-row[data-node="category"][data-name="tables"]')
    await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="table"]').length > 0, {
      timeout: 25000,
    })
    await page.click(`.tree-row[data-node="table"][data-name="${TABLE}"]`)
    await page.waitForSelector('.grid thead th', { timeout: 30000 })
    await waitRowCount(3)
    console.log('1. 表格已打开（3 行）')

    /* ---------- 过滤栏位置 ---------- */
    const geometry = await page.evaluate(() => {
      const head = document.querySelector('.result-head.compact-head')
      const bar = document.querySelector('.table-filter-bar')
      const label = document.querySelector('.table-filter-label')
      const input = document.querySelector('[data-action="table-filter-input"]')
      if (!head || !bar || !label || !input) return null
      return {
        headBottom: Math.round(head.getBoundingClientRect().bottom),
        barTop: Math.round(bar.getBoundingClientRect().top),
        viewTabs: head.querySelectorAll('.view-tab').length,
        label: (label.textContent || '').trim(),
        inputType: input.tagName,
      }
    })
    check(Boolean(geometry), '表视图存在过滤栏')
    check(Boolean(geometry && geometry.viewTabs === 2), '「数据 / 结构」切换仍在同一行')
    check(Boolean(geometry && Math.abs(geometry.barTop - geometry.headBottom) <= 2), '过滤栏紧跟在「数据 / 结构」这一行下面')
    check(Boolean(geometry && geometry.label === 'WHERE'), '过滤栏带 WHERE 前缀')
    check(Boolean(geometry && geometry.inputType === 'INPUT'), '过滤条件用输入框填写')
    await page.screenshot({ path: path.join(SHOT_DIR, 'table-filter-01-bar.png') })

    /* ---------- 过滤栏字段联想 ---------- */
    console.log('1b. 输入字段开头时弹出当前表字段候选')
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.type('na')
    await page.waitForSelector('[data-action="table-filter-suggestions"]', { timeout: 5000 })
    const suggestions = await page.$$eval('[data-action="table-filter-suggestion"]', (els) =>
      els.map((el) => el.getAttribute('data-column') || ''),
    )
    check(suggestions.includes('name'), `输入 na 联想出 name（实际：${suggestions.join('、') || '无'}）`)
    check(!suggestions.includes('note'), '不匹配的 note 不出现')
    await page.keyboard.press('Enter')
    await sleep(150)
    check(
      (await page.$eval('[data-action="table-filter-input"]', (el) => el.value)) === 'name',
      '按 Enter 选中候选字段',
    )
    await page.focus('[data-action="table-filter-input"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    await sleep(150)
    check((await page.$$('[data-action="table-filter-suggestion"]')).length === 0, '输入框清空后候选关闭')

    /* ---------- 正常过滤 ---------- */
    console.log('2. 只填 WHERE 后面的条件，回车直接出结果')
    await setFilter('id >= 2')
    await waitRowCount(2)
    const filtered = await gridRows()
    const filteredIds = filtered.map((row) => row[1])
    check(filtered.length === 2, `过滤后只剩 2 行（实际 ${filtered.length} 行）`)
    check(filteredIds[0] === '2' && filteredIds[1] === '3', `过滤结果 id 是 2、3（实际 ${filteredIds.join('、')}）`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'table-filter-02-applied.png') })

    /* ---------- 错误过滤 ---------- */
    console.log('3. 条件写错：保留数据，右下角浮层显示原因')
    await setFilter('id =')
    await page.waitForSelector('.filter-error-dock', { timeout: 20000 })
    const errorText = await page.$eval('.filter-error-body', (el) => (el.textContent || '').trim())
    check(Boolean(errorText), '浮层里显示了错误内容')
    check(errorText.length > 8, `错误内容不是空的（${errorText.split('\n')[0].slice(0, 60)}）`)
    const stillFiltered = await gridRows()
    check(stillFiltered.length === 2, `报错后保留原来的 2 行数据（实际 ${stillFiltered.length} 行）`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'table-filter-03-error.png') })

    /* ---------- 清除 ---------- */
    console.log('4. 清除过滤，恢复全量')
    await page.click('[data-action="table-filter-clear"]')
    await waitRowCount(3)
    check((await page.$('.filter-error-dock')) === null, '清除后错误浮层消失')
    check((await page.$eval('[data-action="table-filter-input"]', (el) => el.value)) === '', '清除后输入框为空')
    await page.screenshot({ path: path.join(SHOT_DIR, 'table-filter-04-cleared.png') })

    /* ---------- 历史 ---------- */
    const historyAfter = await historySnapshot()
    check(
      (historyAfter.total ?? 0) - (historyBefore.total ?? 0) === 0,
      `过滤查询不写 SQL 历史（${historyBefore.total} → ${historyAfter.total}）`,
    )

    check(consoleErrors.length === 0, `没有控制台错误${consoleErrors.length ? `：${consoleErrors.slice(0, 2).join(' | ')}` : ''}`)
  } finally {
    await browser.close()
    await dropTmp()
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('表视图过滤栏验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
