/**
 * 针对本次 5 项 UI 改动的验证脚本（无头 Chrome）：
 *   1. 顶栏不再有 DBShell 品牌块，按钮从最左侧开始
 *   2. 点表后右侧只显示数据，不出现 SQL 编辑器；该预览不写 SQL 历史
 *   3. 「编辑」开关消失，添加行/删除行/保存/撤销常驻；双击改值、失焦即暂存
 *   4. 标签栏与表视图工具栏都有刷新按钮，点后重新取数
 *   5. 失败汇总页左右分栏：左成功汇总、右失败概述，点概述展开完整描述
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口，且有一个能连通的 MySQL 连接。
 * 用法：node scripts/verify-ui-changes.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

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
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
  page.on('dialog', async (dialog) => {
    await dialog.accept()
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
  })

  const shot = async (name) => {
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) })
    console.log(`   截图 → shots/${name}.png`)
  }

  const doubleClickAt = async (handle) => {
    const box = await handle.boundingBox()
    if (!box) throw new Error('元素不可见，无法双击')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
  }

  const runQuery = async () => {
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
  }

  const clickByText = async (selector, text) => {
    const handle = await page.evaluateHandle(
      (sel, txt) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(txt)) ?? null,
      selector,
      text,
    )
    const element = handle.asElement()
    if (!element) throw new Error(`找不到文本包含「${text}」的 ${selector}`)
    await element.click()
  }

  const historySnapshot = async () => {
    const res = await fetch(`${BASE}/api/history?limit=30`)
    const json = await res.json()
    return json
  }

  const connRes = await fetch(`${BASE}/api/connections`)
  const connJson = await connRes.json()
  const CONN_ID = connJson.connections?.[0]?.id
  if (!CONN_ID) throw new Error('没有可用的连接')

  const runSql = async (sql, database = 'cloud') => {
    const res = await fetch(`${BASE}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionId: CONN_ID, database, sql, skipHistory: true }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(`SQL 执行失败：${json?.error?.message || res.status}`)
    const failed = (json.statements || []).find((statement) => statement.status === 'error')
    if (failed) throw new Error(`SQL 执行失败：${failed.error?.message}`)
    return json
  }

  const queryScalar = async (sql) => {
    const json = await runSql(sql)
    return json.statements?.[0]?.rows?.[0]?.[0]
  }

  const TMP_TABLE = 'zz_ui_verify_tmp'
  const dropTmp = async () => {
    try {
      await runSql(`DROP TABLE IF EXISTS cloud.${TMP_TABLE}`)
    } catch {
      /* 清理失败不覆盖主结论 */
    }
  }

  try {
    await dropTmp()
    await runSql(
      `CREATE TABLE cloud.${TMP_TABLE} (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, note VARCHAR(50) NULL)`,
    )
    await runSql(`INSERT INTO cloud.${TMP_TABLE} (name, note) VALUES ('alpha', 'n1'), ('beta', 'n2')`)

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    console.log('1. 应用已加载')

    /* ---------- 1. 顶栏 ---------- */
    const topbar = await page.$('.topbar')
    await topbar.screenshot({ path: path.join(SHOT_DIR, 'verify-01-topbar.png') })
    const topbarInfo = await page.evaluate(() => {
      const bar = document.querySelector('.topbar')
      const first = bar?.firstElementChild
      return {
        brandCount: bar?.querySelectorAll('.brand').length ?? 0,
        firstTag: first?.tagName ?? '',
        firstText: (first?.textContent ?? '').trim(),
        hasHint: Boolean(bar?.querySelector('.topbar-hint')),
        buttons: [...(bar?.querySelectorAll('button') ?? [])].map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()),
      }
    })
    check(topbarInfo.brandCount === 0, '顶栏没有 DBShell 品牌块')
    check(topbarInfo.firstTag === 'BUTTON' && topbarInfo.firstText.includes('新建连接'), '顶栏第一个元素是「新建连接」按钮')
    const diagnoseIndex = topbarInfo.buttons.findIndex((text) => text === '诊断')
    const newQueryIndex = topbarInfo.buttons.findIndex((text) => text === '新建查询')
    check(
      diagnoseIndex >= 0 && newQueryIndex === diagnoseIndex + 1,
      `「新建查询」在「诊断」后面（顶栏按钮：${topbarInfo.buttons.join(' / ')}）`,
    )

    /* ---------- 欢迎页图标 & 空状态居中 ---------- */
    const welcome = await page.evaluate(() => {
      const mark = document.querySelector('.placeholder-mark')
      const placeholder = document.querySelector('.placeholder')
      return {
        hasMark: Boolean(mark),
        blueBrand: document.querySelectorAll('.brand-mark').length,
        justifyItems: placeholder ? getComputedStyle(placeholder).justifyItems : '',
        markWidth: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
        hasLineIcon: Boolean(mark && mark.querySelector('svg')),
      }
    })
    check(welcome.hasMark, '欢迎页显示黑白线条的软件图标')
    check(welcome.hasLineIcon, '欢迎页图标是线条 SVG')
    check(welcome.blueBrand === 0, '欢迎页不再使用蓝色块图标')
    check(welcome.markWidth >= 56, `欢迎页图标尺寸合适（${welcome.markWidth}px）`)
    check(welcome.justifyItems === 'center', '空状态里的图标与文字居中对齐')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-00-welcome.png') })
    console.log('   截图 → shots/verify-00-welcome.png')

    /* ---------- 连接 / 打开表 ---------- */
    console.log('2. 展开侧栏并打开一张表')
    await page.waitForSelector('.conn-row', { timeout: 25000 })
    if (!(await page.$('.tree-row[data-node="db"]'))) {
      const connRow = await page.$('.conn-row')
      if (connRow) await connRow.click()
    }
    await page.waitForSelector('.tree-row[data-node="db"]', { timeout: 25000 })

    const dbNames = await page.$$eval('.tree-row[data-node="db"]', (els) => els.map((el) => el.dataset.name))
    const targetDb = ['cloud', 'dbshell_smoke_test', 'studywords'].find((name) => dbNames.includes(name)) || dbNames[0]
    await page.click(`.tree-row[data-node="db"][data-name="${targetDb}"]`)
    await page.waitForSelector('.tree-row[data-node="category"]', { timeout: 20000 })
    await page.click('.tree-row[data-node="category"][data-name="tables"]')
    await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="table"]').length > 0, { timeout: 25000 })
    const tableNames = await page.$$eval('.tree-row[data-node="table"]', (els) => els.map((el) => el.dataset.name))
    console.log(`   库 ${targetDb} 共 ${tableNames.length} 张表`)

    const before = await historySnapshot()
    const beforeTotal = before.total

    const targetTable = tableNames.includes('download_record') ? 'download_record' : tableNames[0]
    await page.click(`.tree-row[data-node="table"][data-name="${targetTable}"]`)
    await page.waitForSelector('.grid thead th', { timeout: 30000 })
    await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 30000 })
    console.log(`   已打开表 ${targetTable}`)

    /* ---------- 2. 只显示数据、不写历史 ---------- */
    const tableView = await page.evaluate(() => ({
      editorPanes: document.querySelectorAll('.editor-pane').length,
      cmEditors: document.querySelectorAll('.cm-editor').length,
      sqlTextVisible: document.body.innerText.includes('SELECT *'),
      compactHead: Boolean(document.querySelector('.result-head.compact-head')),
      headViewTabs: document.querySelectorAll('.result-head.compact-head .view-tab').length,
      headTools: document.querySelectorAll('.result-head.compact-head .head-tools .btn').length,
      resultTabs: document.querySelectorAll('.result-head .result-tab').length,
      refreshInTabbar: Boolean(document.querySelector('[data-action="refresh-active"]')),
      refreshInTable: Boolean(document.querySelector('[data-action="refresh-table"]')),
      infoBanner: document.querySelectorAll('.notice-bar.info').length,
    }))
    check(tableView.editorPanes === 0, '表标签页不显示 SQL 编辑器面板')
    check(tableView.cmEditors === 0, '表标签页没有代码编辑器实例')
    check(!tableView.sqlTextVisible, '表标签页不显示预览 SQL 文本')
    check(tableView.compactHead, '表视图把 数据/结构 并进结果头（紧凑表头）')
    check(tableView.headViewTabs === 2, '紧凑表头里有 数据/结构 两个切换')
    check(tableView.headTools >= 6, `表编辑/复制按钮在 数据/结构 同一行（${tableView.headTools} 个按钮）`)
    check(tableView.resultTabs === 0, '表视图不再显示「结果 1」页签行')
    check(tableView.refreshInTabbar, '标签栏右侧保留刷新按钮')
    check(!tableView.refreshInTable, '表视图里不再有单独的刷新按钮')
    check(tableView.infoBanner === 0, '不再显示蓝色编辑提示条')

    const headGeom = await page.evaluate(() => {
      const head = document.querySelector('.result-head.compact-head')
      const tools = document.querySelector('.head-tools')
      const tabs = document.querySelectorAll('.result-head.compact-head .view-tab')
      if (!head || !tools) return null
      const headRect = head.getBoundingClientRect()
      const toolsRect = tools.getBoundingClientRect()
      const lastTab = tabs[tabs.length - 1]
      return {
        gapRight: Math.round(headRect.right - toolsRect.right),
        toolsLeft: Math.round(toolsRect.left),
        lastTabRight: lastTab ? Math.round(lastTab.getBoundingClientRect().right) : 0,
      }
    })
    check(Boolean(headGeom), '紧凑表头里有编辑按钮组')
    check(Boolean(headGeom && headGeom.gapRight <= 24), `表编辑按钮右对齐到工具栏末端（距右边 ${headGeom?.gapRight}px）`)
    check(Boolean(headGeom && headGeom.toolsLeft > headGeom.lastTabRight + 80), '按钮组整体位于 数据/结构 的右侧')
    await shot('verify-02-table-data')

    const after = await historySnapshot()
    const previewRows = (after.items || []).filter((item) => /LIMIT 200/.test(item.sql || ''))
    check(after.total === beforeTotal, `打开表没有新增 SQL 历史（${beforeTotal} → ${after.total}）`)
    check(previewRows.length === (before.items || []).filter((item) => /LIMIT 200/.test(item.sql || '')).length, 'SQL 历史里没有表预览查询')
    if (after.total !== beforeTotal) {
      console.log('  最近历史:', (after.items || []).slice(0, 3).map((item) => item.sql?.slice(0, 80)))
    }

    /* ---------- 4. 刷新按钮可用 ---------- */
    await page.click('[data-action="refresh-active"]')
    await new Promise((r) => setTimeout(r, 1500))
    const afterRefresh = await page.evaluate(() => ({
      grid: document.querySelectorAll('.grid tbody tr').length,
      running: Boolean(document.querySelector('.placeholder')),
      danger: document.querySelectorAll('.notice-bar.danger').length,
    }))
    check(afterRefresh.grid > 0, '点刷新后表格仍有数据')
    check(!afterRefresh.running, '刷新已结束，没有卡在「正在执行」')
    check(afterRefresh.danger === 0, '刷新没有报错提示')

    /* ---------- 3. 编辑：没有开关，双击改、失焦暂存 ---------- */
    const toolLabels = await page.$$eval('.head-tools .btn', (els) => els.map((el) => (el.textContent || '').trim()))
    check(!toolLabels.some((text) => text.includes('编辑')), '结果工具栏不再有「编辑 / 编辑中」开关')
    check(toolLabels.some((text) => text.includes('添加行')), '「添加行」按钮常驻')
    check(toolLabels.some((text) => text.includes('删除行')), '「删除行」按钮常驻')
    check(toolLabels.some((text) => text.includes('保存')), '「保存」按钮常驻')
    check(toolLabels.some((text) => text.includes('撤销')), '「撤销」按钮常驻')

    const firstRowCells = await page.$$('.grid tbody tr:first-child td')
    // 第 0 格是行号，取第 4 列（普通文本列）双击
    const editTarget = firstRowCells[4] ?? firstRowCells[1]
    await doubleClickAt(editTarget)
    await page.waitForSelector('.cell-input', { timeout: 8000 })
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.type('__verify__')
    // 点同行的另一格：失焦即暂存，不按回车
    const otherCell = firstRowCells[6] ?? firstRowCells[2]
    await otherCell.click()
    await new Promise((r) => setTimeout(r, 400))
    const staged = await page.evaluate(() => ({
      pendingCells: document.querySelectorAll('.grid td.pending-cell').length,
      inputs: document.querySelectorAll('.cell-input').length,
      saveLabel: [...document.querySelectorAll('.head-tools .btn')].map((el) => el.textContent?.trim()).find((t) => t?.includes('保存')),
    }))
    check(staged.pendingCells >= 1, '失焦后修改已暂存（暂存单元格高亮）')
    check(staged.inputs === 0, '失焦后编辑框已关闭')
    check(Boolean(staged.saveLabel && /\(\d+\)/.test(staged.saveLabel)), `保存按钮显示待保存数量（${staged.saveLabel}）`)
    await shot('verify-03-edit-staged')

    await page.click('[data-action="discard-edits"]')
    await new Promise((r) => setTimeout(r, 300))
    check((await page.$$('.grid td.pending-cell')).length === 0, '点「撤销」后暂存修改被清空')

    // 删除暂存
    const rowNum = await page.$('.grid tbody tr:first-child td.rownum')
    await rowNum.click()
    await page.click('[data-action="delete-row"]')
    await new Promise((r) => setTimeout(r, 300))
    check((await page.$$('.grid tr.row-pending-delete')).length >= 1, '选中行后「删除行」把行标记为待删除')
    await page.click('[data-action="discard-edits"]')
    await new Promise((r) => setTimeout(r, 300))
    check((await page.$$('.grid tr.row-pending-delete')).length === 0, '点「撤销」后待删除标记被清空')

    /* ---------- 5. 失败汇总分栏 ---------- */
    console.log('3. 执行一段带失败的脚本')
    await page.click('.tab-plus')
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await page.click('.cm-content')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    const sql = [
      'SELECT 1 AS ok_one;',
      'SELECT 2 AS ok_two;',
      'SELECT * FROM zz_missing_table_a;',
      'ALTER TABLE zz_missing_table_b ADD COLUMN x INT;',
      'SELECT 3 AS ok_three;',
    ].join('\n')
    await page.keyboard.type(sql)
    await runQuery()
    await page.waitForSelector('.result-tab.failure-tab', { timeout: 30000 })
    await page.click('.result-tab.failure-tab')
    await page.waitForSelector('.exec-split', { timeout: 15000 })
    const splitInfo = await page.evaluate(() => ({
      successHead: document.querySelector('.success-head')?.innerText ?? '',
      successItems: document.querySelectorAll('.success-item').length,
      successDetails: document.querySelectorAll('.success-detail').length,
      failureItems: document.querySelectorAll('.failure-item').length,
      detailsOpen: document.querySelectorAll('.failure-detail').length,
      leftX: document.querySelector('.exec-side')?.getBoundingClientRect().left ?? 0,
      rightX: document.querySelectorAll('.exec-side')[1]?.getBoundingClientRect().left ?? 0,
    }))
    check(splitInfo.successHead.includes('成功') && splitInfo.successHead.includes('查询时间'), '左栏成功头带条数与查询时间')
    check(splitInfo.successItems === 3, `左栏列出 3 条成功概述（实际 ${splitInfo.successItems}）`)
    check(splitInfo.successDetails === 0, '成功项默认只显示摘要，不展开详情')
    check(splitInfo.failureItems === 2, `右栏列出两条失败概述（实际 ${splitInfo.failureItems}）`)
    check(splitInfo.detailsOpen === 0, '失败项默认只显示概述，不展开详情')
    check(splitInfo.rightX > splitInfo.leftX, '左右分栏：成功在左、失败在右')
    await shot('verify-04-failure-split')

    const firstSuccess = await page.$('.success-item .success-summary')
    await firstSuccess.click()
    await page.waitForSelector('.success-detail', { timeout: 8000 })
    const successDetail = await page.$eval('.success-detail', (el) => el.innerText)
    check(successDetail.includes('SELECT 1 AS ok_one'), '点成功概述后向下展开详情（含 SQL）')

    const firstFailure = await page.$('.failure-item .failure-summary')
    await firstFailure.click()
    await page.waitForSelector('.failure-detail', { timeout: 8000 })
    const detail = await page.$eval('.failure-detail', (el) => el.innerText)
    check(detail.includes('zz_missing_table_a'), '点失败概述后向下展开完整描述（含 SQL）')
    await shot('verify-05-failure-expanded')

    /* ---------- 结构页回归 ---------- */
    console.log('4. 表结构页回归')
    const tableTab = await page.evaluateHandle(() =>
      [...document.querySelectorAll('.tab')].find((el) => el.textContent?.includes('download_record')),
    )
    const tableTabEl = tableTab.asElement()
    check(Boolean(tableTabEl), '能切回表标签')
    if (tableTabEl) {
      await tableTabEl.click()
      await page.waitForSelector('.grid thead th', { timeout: 15000 })
      await clickByText('.view-tab', '结构')
      await page.waitForSelector('.structure-panel', { timeout: 15000 })
      const structure = await page.evaluate(() => ({
        panel: document.querySelectorAll('.structure-panel').length,
        grids: document.querySelectorAll('.grid').length,
      }))
      check(structure.panel === 1, '切到「结构」页能正常显示表结构')
      check(structure.grids === 0, '结构页不残留数据表格')
      await clickByText('.view-tab', '数据')
      await page.waitForSelector('.grid thead th', { timeout: 20000 })
      check((await page.$$('.grid tbody tr')).length > 0, '切回「数据」页表格正常')
    }

    /* ---------- 全部失败时自动进入分栏 ---------- */
    console.log('5. 全部失败的脚本自动进入分栏')
    await page.click('.tab-plus')
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await page.click('.cm-content')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.type('SELECT * FROM zz_missing_c;\nSELECT * FROM zz_missing_d;')
    await runQuery()
    // 没有成功的数据结果时，失败页应自动展开，不需要点「失败」页签
    await page.waitForSelector('.exec-split', { timeout: 30000 })
    const autoSplit = await page.evaluate(() => ({
      split: document.querySelectorAll('.exec-split').length,
      single: document.querySelectorAll('.exec-split.single').length,
      sides: document.querySelectorAll('.exec-side').length,
      resultHead: document.querySelectorAll('.result-head').length,
      successHead: document.querySelectorAll('.success-head').length,
      failHead: document.querySelector('.fail-head')?.innerText ?? '',
      failureItems: document.querySelectorAll('.failure-item').length,
    }))
    check(autoSplit.split === 1, '全部失败时自动进入失败汇总')
    check(autoSplit.resultHead === 0, '失败汇总页不再显示顶部页签栏（只留分栏内容）')
    check(autoSplit.single === 1 && autoSplit.sides === 1, '只有失败时占满整个窗口，不显示空的成功栏')
    check(autoSplit.successHead === 0, '没有成功语句时不渲染成功栏')
    check(autoSplit.failHead.includes('共 2 条语句') && autoSplit.failHead.includes('查询时间'), '失败栏头部显示语句数与查询时间')
    check(autoSplit.failureItems === 2, `失败列表两条概述（实际 ${autoSplit.failureItems}）`)
    await shot('verify-06-all-failed')

    /* ---------- 保存流程（临时表，结束后删除） ---------- */
    console.log('6. 保存流程：改单元格直接点保存 / 删除行后保存')
    await page.click('.tab-plus')
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await page.click('.cm-content')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.type(`SELECT * FROM cloud.${TMP_TABLE};`)
    await runQuery()
    await page.waitForSelector('.grid thead th', { timeout: 20000 })
    await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length >= 2, { timeout: 20000 })

    const saveCells = await page.$$('.grid tbody tr:first-child td')
    await doubleClickAt(saveCells[2])
    await page.waitForSelector('.cell-input', { timeout: 8000 })
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.type('alpha2')
    // 不先点别处，直接点「保存」：失焦要先暂存，再一起落库
    await clickByText('.result-tools .btn', '保存')
    await new Promise((r) => setTimeout(r, 2000))
    const savedName = await queryScalar(`SELECT name FROM cloud.${TMP_TABLE} WHERE id = 1`)
    check(savedName === 'alpha2', `改单元格后直接点保存能落库（当前值 ${savedName}）`)

    const rowNumHandles = await page.$$('.grid tbody tr td.rownum')
    await rowNumHandles[1].click()
    await page.click('[data-action="delete-row"]')
    await clickByText('.result-tools .btn', '保存')
    await new Promise((r) => setTimeout(r, 2500))
    const remaining = await queryScalar(`SELECT COUNT(*) AS n FROM cloud.${TMP_TABLE}`)
    check(String(remaining) === '1', `删除行后点保存能落库（剩余 ${remaining} 行）`)
    await shot('verify-07-save-flow')

    /* ---------- 自动回滚：全量 binlog 下拉 ---------- */
    console.log('7. 自动回滚：binlog 文件下拉')
    await page.click('[data-action="open-diagnose"]')
    await page.waitForSelector('[data-diag-tab="rollback"]', { timeout: 25000 })
    await page.click('[data-diag-tab="rollback"]')
    await page.waitForSelector('[data-rb-file]', { timeout: 25000 })
    const rbInfo = await page.evaluate(() => {
      const select = document.querySelector('[data-rb-file]')
      const options = select
        ? [...select.querySelectorAll('option')].map((option) => option.value).filter(Boolean)
        : []
      const text = document.querySelector('.rollback-box')?.textContent ?? ''
      const declared = Number((text.match(/共\s*(\d+)\s*个/) || [])[1] || 0)
      return { options, declared }
    })
    check(rbInfo.options.length > 6, `下拉列出全部 binlog 文件（${rbInfo.options.length} 个，不再是固定 6 个）`)
    check(rbInfo.declared === rbInfo.options.length, `下拉文件数与「共 N 个」一致（${rbInfo.options.length} / ${rbInfo.declared}）`)
    await shot('verify-08-rollback-files')

    if (consoleErrors.length) {
      console.log('\n浏览器控制台错误:')
      for (const line of consoleErrors.slice(0, 10)) console.log(`   · ${line}`)
    }

    console.log('')
    if (failures.length) {
      console.log(`结论：${failures.length} 项未通过`)
      for (const line of failures) console.log(`   ✗ ${line}`)
      process.exitCode = 1
    } else {
      console.log('结论：全部检查通过')
    }
  } finally {
    await dropTmp()
    await browser.close()
  }
}

main().catch((err) => {
  console.error('验证脚本失败：', err)
  process.exit(1)
})
