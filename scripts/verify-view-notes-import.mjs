/**
 * 视图私有注释「批量导入」端到端验证（无头 Chrome + 临时 SQLite 连接 + 自带临时服务）。
 *
 * 覆盖：
 *   1. 视图结构页出现「批量导入注释」，粘贴两列（列名 + 注释）自动匹配，未匹配列名会提示；
 *   2. 粘贴整张带表头的数据字典，自动认出「列名所在列 / 注释所在列」，已有注释提示「覆盖」；
 *   3. 只粘一列注释时按视图列顺序依次填入；
 *   4. 多列内容可勾「按视图列顺序依次填入」；
 *   5. 选择 CSV 文本文件读取并写入；
 *   6. 选择多工作表 xlsx：切换工作表、勾「只填空的列」保留已有注释；
 *   7. 基础表结构页没有这个入口。
 *
 * 用法：npm run build 后 node scripts/verify-view-notes-import.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'
import puppeteer from 'puppeteer-core'
import * as XLSX from 'xlsx'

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

async function setImportText(page, text) {
  await page.$eval(
    '[data-action="view-notes-import-text"]',
    (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    },
    text,
  )
  await sleep(120)
}

async function openImportDialog(page) {
  await page.click('[data-action="open-view-notes-import"]')
  await page.waitForSelector('[data-action="view-notes-import-text"]', { timeout: 5000 })
}

async function closeImportDialog(page) {
  await page.click('.modal .modal-head button[aria-label="关闭"]')
  await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })
}

async function planSummary(page) {
  return page.$eval('[data-action="view-notes-plan-summary"]', (el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
}

async function previewRows(page) {
  return page.$$eval('[data-view-notes-preview] [data-notes-column]', (els) =>
    els.map((el) => {
      const column = el.getAttribute('data-notes-column')
      const note = el.querySelector('.view-notes-import-note')?.textContent?.trim() || ''
      const overwrite = Boolean(el.querySelector('.view-notes-import-old'))
      return { column, note, overwrite }
    }),
  )
}

async function readLocalColumns(page) {
  return page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('dbshell.view-annotations.v1') || '{}')
    const entry = Object.values(all).find((value) => value && typeof value === 'object' && value.columns)
    return entry?.columns || {}
  })
}

async function readDomNotes(page) {
  return page.evaluate(() => {
    const values = {}
    document.querySelectorAll('[data-view-column-note]').forEach((el) => {
      values[el.getAttribute('data-view-column-note')] = el.value
    })
    return values
  })
}

async function applyImport(page) {
  await page.click('[data-action="view-notes-import-apply"]')
  await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })
  await sleep(150)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-view-notes-'))
  const dbFile = path.join(dataDir, 'view-notes.db')
  await makeSqliteDb(
    dbFile,
    `CREATE TABLE src_dict (
       id INTEGER PRIMARY KEY,
       tyshxydm TEXT,
       yljgdm TEXT,
       yljgmc TEXT,
       yqdm TEXT,
       yqmc TEXT,
       tjjbh TEXT
     );
     INSERT INTO src_dict (id, tyshxydm) VALUES (1, '91330000X');
     CREATE VIEW v_dict AS SELECT * FROM src_dict;`,
  )

  const csvFile = path.join(dataDir, 'column-notes.csv')
  fs.writeFileSync(
    csvFile,
    '\uFEFF列名,注释\nyqdm,院区代码\nyqmc,院区名称\ntjjbh,体检编号\n',
    'utf8',
  )
  const xlsxFile = path.join(dataDir, '数据元字典.xlsx')
  {
    const workbook = XLSX.utils.book_new()
    const intro = XLSX.utils.aoa_to_sheet([['说明页'], ['这一页不参与导入']])
    const data = XLSX.utils.aoa_to_sheet([
      ['序号', '数据元标识', '数据元名称'],
      [1, 'yqdm', '院区代码（XLSX）'],
      [2, 'id', '主键（XLSX）'],
      [3, 'tjjbh', '体检编号（XLSX）'],
    ])
    XLSX.utils.book_append_sheet(workbook, intro, '说明')
    XLSX.utils.book_append_sheet(workbook, data, '数据元')
    fs.writeFileSync(xlsxFile, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }))
  }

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
    await addConnection('视图连接', dbFile)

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
    await page.waitForSelector('.conn-row[data-name="视图连接"]', { timeout: 10000 })
    await page.click('.conn-row[data-name="视图连接"]')
    await page.waitForSelector('.tree-row[data-node="db"][data-name="main"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="db"][data-name="main"]')
    await page.waitForSelector('.tree-row[data-node="category"][data-name="views"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="category"][data-name="views"]')
    await page.waitForSelector('.tree-row[data-node="table"][data-name="v_dict"][data-type="view"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="table"][data-name="v_dict"]')
    await page.waitForSelector('.view-tab', { timeout: 10000 })
    await page.$$eval('.view-tab', (tabs) => tabs.find((tab) => tab.textContent?.includes('结构'))?.click())
    await page.waitForSelector('[data-action="open-view-notes-import"]', { timeout: 10000 })

    console.log('1. 视图结构页出现批量导入入口，粘贴两列自动匹配并写入')
    const openLabel = await page.$eval('[data-action="open-view-notes-import"]', (el) => (el.textContent || '').trim())
    check(openLabel.includes('批量导入注释'), `视图结构页有「批量导入注释」按钮（${openLabel}）`)
    await openImportDialog(page)
    const dialogTitle = await page.$eval('.modal .modal-title', (el) => (el.textContent || '').trim())
    check(dialogTitle === '批量导入私有注释', `弹窗标题正确（${dialogTitle}）`)
    await setImportText(page, 'tyshxydm\t统一社会信用代码\nyljgdm\t旧机构代码\nnope\t不存在的列\n')
    const summary1 = await planSummary(page)
    check(
      summary1.includes('写入 2 列') && summary1.includes('未匹配 1 行'),
      `两列文本自动匹配 2 列、未匹配 1 行（实际：${summary1}）`,
    )
    const rows1 = await previewRows(page)
    check(
      rows1.length === 2 &&
        rows1[0].column === 'tyshxydm' &&
        rows1[0].note === '统一社会信用代码' &&
        rows1[1].column === 'yljgdm',
      `预览显示匹配结果（${JSON.stringify(rows1)}）`,
    )
    await applyImport(page)
    const columns1 = await readLocalColumns(page)
    check(
      columns1.tyshxydm === '统一社会信用代码' &&
        columns1.yljgdm === '旧机构代码' &&
        Object.keys(columns1).length === 2,
      `私有注释写入本地存储（${JSON.stringify(columns1)}）`,
    )
    const dom1 = await readDomNotes(page)
    check(
      dom1.tyshxydm === '统一社会信用代码' && dom1.yljgdm === '旧机构代码',
      `结构页列输入框同步显示私有注释（${JSON.stringify({ tyshxydm: dom1.tyshxydm, yljgdm: dom1.yljgdm })}）`,
    )

    console.log('2. 粘贴整张带表头的数据字典：自动认列、覆盖已有注释')
    await openImportDialog(page)
    await setImportText(
      page,
      [
        '序号\t数据元标识\t数据元名称\t约束\t数据类型\t定义',
        '1\ttyshxydm\t统一社会信用代码\tM\tS1\t18 位统一社会信用代码',
        '2\tyljgdm\t医疗机构代码\tC\tS1\t22 位代码',
        '3\tyljgmc\t医疗机构名称\tM\tS1\t机构名称',
      ].join('\n'),
    )
    const picks2 = await page.evaluate(() => ({
      name: document.querySelector('[data-action="view-notes-name-column"]')?.value,
      note: document.querySelector('[data-action="view-notes-note-column"]')?.value,
    }))
    check(
      picks2.name === '1' && picks2.note === '2',
      `自动选中列名在第 2 列、注释在第 3 列（实际：${JSON.stringify(picks2)}）`,
    )
    const summary2 = await planSummary(page)
    check(
      summary2.includes('写入 2 列') && summary2.includes('未变化 1 列'),
      `表头被跳过、相同注释计入未变化（实际：${summary2}）`,
    )
    const rows2 = await previewRows(page)
    const yljgdmRow = rows2.find((row) => row.column === 'yljgdm')
    const yljgmcRow = rows2.find((row) => row.column === 'yljgmc')
    check(
      yljgdmRow?.note === '医疗机构代码' && yljgdmRow?.overwrite === true && yljgmcRow?.note === '医疗机构名称',
      `已有注释提示「覆盖」、新列正常预览（${JSON.stringify(rows2)}）`,
    )
    fs.writeFileSync(
      path.join(SHOT_DIR, 'verify-view-notes-import.png'),
      Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
    )
    await applyImport(page)
    const columns2 = await readLocalColumns(page)
    check(
      columns2.tyshxydm === '统一社会信用代码' &&
        columns2.yljgdm === '医疗机构代码' &&
        columns2.yljgmc === '医疗机构名称',
      `覆盖写入成功（${JSON.stringify(columns2)}）`,
    )

    console.log('3. 只粘一列注释时，按视图列顺序依次填入')
    await openImportDialog(page)
    await setImportText(page, '院区代码\n院区名称')
    const singleMode = await page.evaluate(() => ({
      single: document.querySelector('.view-notes-import-single')?.textContent || '',
      nameSelect: Boolean(document.querySelector('[data-action="view-notes-name-column"]')),
      noteSelect: Boolean(document.querySelector('[data-action="view-notes-note-column"]')),
    }))
    check(
      singleMode.single.includes('按视图的列顺序') && !singleMode.nameSelect && !singleMode.noteSelect,
      `单列内容自动走顺序模式（${JSON.stringify(singleMode)}）`,
    )
    const rows3 = await previewRows(page)
    check(
      rows3.length === 2 && rows3[0].column === 'id' && rows3[0].note === '院区代码' && rows3[1].column === 'tyshxydm',
      `按视图列顺序预览（${JSON.stringify(rows3)}）`,
    )
    await page.click('[data-action="view-notes-clear"]')
    await page.waitForFunction(
      () => document.querySelector('[data-action="view-notes-import-text"]')?.value === '',
      { timeout: 5000 },
    )
    const cleared = await page.$eval('.view-notes-import-empty', (el) => (el.textContent || '').trim())
    check(cleared.includes('粘贴内容或选择文件后'), `清空后恢复空状态提示（${cleared}）`)
    await setImportText(page, '院区代码,18位\n院区名称,20位')
    const commaNoteRows = await previewRows(page)
    check(
      commaNoteRows.length === 2 && commaNoteRows[0].note === '院区代码,18位',
      `含英文逗号的单列注释不会被误当 CSV 拆列（${JSON.stringify(commaNoteRows[0])}）`,
    )

    console.log('4. 多列内容可切换「按视图列顺序依次填入」')
    await setImportText(page, '1\t院区代码\n2\t院区名称')
    const namedSummary = await planSummary(page)
    check(
      namedSummary.includes('写入 0 列') && namedSummary.includes('未匹配 2 行'),
      `按列名匹配失败时提示未匹配（实际：${namedSummary}）`,
    )
    await page.click('[data-action="view-notes-order-mode"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-view-notes-preview] [data-notes-column]').length === 2,
      { timeout: 5000 },
    )
    const rows4 = await previewRows(page)
    check(
      rows4[0].column === 'id' && rows4[0].note === '院区代码' && rows4[1].column === 'tyshxydm' && rows4[1].note === '院区名称',
      `勾选后按视图列顺序预览（${JSON.stringify(rows4)}）`,
    )
    const orderSummary = await planSummary(page)
    check(orderSummary.includes('写入 2 列'), `顺序模式统计正确（${orderSummary}）`)
    await page.click('[data-action="view-notes-order-mode"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-view-notes-preview] [data-notes-column]').length === 0,
      { timeout: 5000 },
    )
    check(true, '取消顺序模式后回到按列名匹配')
    await closeImportDialog(page)

    console.log('5. 选择 CSV 文件导入')
    await openImportDialog(page)
    const fileInput = await page.$('[data-action="view-notes-import-file"]')
    await fileInput.uploadFile(csvFile)
    await page.waitForFunction(
      () => (document.querySelector('[data-action="view-notes-import-text"]')?.value || '').includes('yqdm'),
      { timeout: 10000 },
    )
    const picksCsv = await page.evaluate(() => ({
      name: document.querySelector('[data-action="view-notes-name-column"]')?.value,
      note: document.querySelector('[data-action="view-notes-note-column"]')?.value,
      source: document.querySelector('.view-notes-import-source')?.textContent || '',
    }))
    check(
      picksCsv.name === '0' && picksCsv.note === '1' && picksCsv.source.includes('column-notes.csv'),
      `CSV 表头「列名 / 注释」被识别，显示来源文件（${JSON.stringify(picksCsv)}）`,
    )
    const csvSummary = await planSummary(page)
    check(csvSummary.includes('写入 3 列'), `CSV 读取到 3 列注释（实际：${csvSummary}）`)
    await applyImport(page)
    const columns3 = await readLocalColumns(page)
    check(
      columns3.yqdm === '院区代码' && columns3.yqmc === '院区名称' && columns3.tjjbh === '体检编号',
      `CSV 注释写入成功（${JSON.stringify(columns3)}）`,
    )

    console.log('6. 选择多工作表 xlsx：切换工作表 + 只填空的列')
    await openImportDialog(page)
    const xlsxInput = await page.$('[data-action="view-notes-import-file"]')
    await xlsxInput.uploadFile(xlsxFile)
    await page.waitForFunction(
      () => (document.querySelector('[data-action="view-notes-import-text"]')?.value || '').includes('说明页'),
      { timeout: 15000 },
    )
    const sheetOptions = await page.$$eval('[data-action="view-notes-sheet"] option', (els) =>
      els.map((el) => el.value),
    )
    check(
      sheetOptions.includes('说明') && sheetOptions.includes('数据元'),
      `xlsx 识别出多个工作表（${JSON.stringify(sheetOptions)}）`,
    )
    await page.select('[data-action="view-notes-sheet"]', '数据元')
    await page.waitForFunction(
      () => (document.querySelector('[data-action="view-notes-import-text"]')?.value || '').includes('yqdm'),
      { timeout: 10000 },
    )
    const picksXlsx = await page.evaluate(() => ({
      name: document.querySelector('[data-action="view-notes-name-column"]')?.value,
      note: document.querySelector('[data-action="view-notes-note-column"]')?.value,
      source: document.querySelector('.view-notes-import-source')?.textContent || '',
    }))
    check(
      picksXlsx.name === '1' && picksXlsx.note === '2' && picksXlsx.source.includes('数据元'),
      `切换工作表后自动选列正确（${JSON.stringify(picksXlsx)}）`,
    )
    await page.click('[data-action="view-notes-fill-empty"]')
    const fillSummary = await planSummary(page)
    check(
      fillSummary.includes('写入 1 列') && fillSummary.includes('保留已有 2 列'),
      `只填空的列时保留已有注释（实际：${fillSummary}）`,
    )
    await applyImport(page)
    const columns4 = await readLocalColumns(page)
    check(
      columns4.yqdm === '院区代码' &&
        columns4.tjjbh === '体检编号' &&
        columns4.id === '主键（XLSX）' &&
        columns4.yljgmc === '医疗机构名称',
      `xlsx 导入只补空列并覆盖不同注释（${JSON.stringify(columns4)}）`,
    )
    const dom4 = await readDomNotes(page)
    check(dom4.id === '主键（XLSX）', `结构页输入框同步为 xlsx 注释（${dom4.id}）`)

    console.log('7. 基础表结构页没有批量导入入口')
    await page.evaluate(() => {
      const row = document.querySelector('.conn-row[data-name="视图连接"]')
      const section = row?.closest('.tree-section')
      section?.querySelector('.tree-row[data-node="category"][data-name="tables"]')?.click()
    })
    await page.waitForSelector('.tree-row[data-node="table"][data-name="src_dict"]', { timeout: 10000 })
    await page.click('.tree-row[data-node="table"][data-name="src_dict"]')
    await page.waitForSelector('.view-tab', { timeout: 10000 })
    await page.$$eval('.view-tab', (tabs) => tabs.find((tab) => tab.textContent?.includes('结构'))?.click())
    await page.waitForSelector('.struct-col-row', { timeout: 10000 })
    const tableImportButton = await page.$('[data-action="open-view-notes-import"]')
    check(!tableImportButton, '基础表结构页不显示私有注释导入入口')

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
    console.log('✅ 视图私有注释批量导入（粘贴 / 顺序 / CSV / xlsx / 只填空）全部通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
