/**
 * 导入文件转换页面自检（自带临时服务；不碰真实数据库）：
 *   1. 无连接时入口可用；只有 SQL 输出；三种处理方式；直接导入不可选；没有格式 / 方言 / 表名手填入口；
 *   2. xlsx / xls 上传、工作表切换、表头自动识别、文件列类型、前导零预览；
 *   3. 选择目标表后出现目标表列映射：必填列自动标出、同名列自动映射文件列、其它列可填固定值；
 *      必填列没给值不能开始；
 *   4. 有连接后：直接导入已有表（固定值 user_id=7、默认值列省略、自增 id 省略）、
 *      复制插入语句（直接执行能写进同一张表）、生成 .sql 文件（模拟保存框）、保存框取消不报错。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-file-convert-ui.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import * as XLSX from 'xlsx'
import initSqlJs from 'sql.js'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve('.')
const SHOT_DIR = path.join(ROOT, 'shots')
const PORT = Number(process.env.PORT || 3144)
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

async function openSelect(page, action) {
  await page.click(`[data-action="${action}"]`)
  await page.waitForSelector(`[data-action="${action}-menu"]`, { timeout: 5000 })
}

async function waitSelectClosed(page, action) {
  await page.waitForFunction(
    (name) => !document.querySelector(`[data-action="${name}-menu"]`),
    { timeout: 5000 },
    action,
  )
}

async function closeSelect(page, action) {
  const isOpen = await page.evaluate(
    (name) => Boolean(document.querySelector(`[data-action="${name}-menu"]`)),
    action,
  )
  if (!isOpen) return
  await page.keyboard.press('Escape')
  await waitSelectClosed(page, action)
}

async function optionTexts(page, action) {
  await openSelect(page, action)
  const items = await page.$$eval(`[data-action="${action}-menu"] [role="option"]`, (elements) =>
    elements.map((element) => ({
      text: element.textContent || '',
      disabled: element.disabled,
      value: element.getAttribute('data-value') || '',
    })),
  )
  await closeSelect(page, action)
  return items
}

async function pickOpenOption(page, action, includesText) {
  const picked = await page.evaluate(
    (name, text) => {
      const menu = document.querySelector(`[data-action="${name}-menu"]`)
      if (!menu) return null
      const match = [...menu.querySelectorAll('[role="option"]')].find(
        (option) => (option.textContent || '').includes(text) && !option.disabled,
      )
      if (!match) return null
      const value = match.getAttribute('data-value')
      match.click()
      return value
    },
    action,
    includesText,
  )
  if (picked == null) throw new Error(`找不到包含「${includesText}」的选项：${action}`)
  await waitSelectClosed(page, action)
  return picked
}

async function pickOption(page, action, includesText, searchText = '') {
  await openSelect(page, action)
  if (searchText) await page.type(`[data-action="${action}-search"]`, searchText)
  return pickOpenOption(page, action, includesText)
}

async function triggerValue(page, action) {
  return page.$eval(`[data-action="${action}"]`, (element) => element.getAttribute('data-value') || '')
}

async function triggerText(page, action) {
  return page.$eval(`[data-action="${action}"]`, (element) => element.textContent || '')
}

async function setInputValue(page, selector, value) {
  await page.$eval(
    selector,
    (element, next) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(element, next)
      element.dispatchEvent(new Event('input', { bubbles: true }))
    },
    value,
  )
}

function buildWorkbook() {
  const wb = XLSX.utils.book_new()
  const sheet1 = [['', 'EXAM_BODYS_CODE', 'EXAM_BODYS_NAME']]
  for (let i = 1; i <= 100; i += 1) {
    sheet1.push([i, String(i).padStart(3, '0'), `部位${i}`])
  }
  const ws1 = XLSX.utils.aoa_to_sheet(sheet1)
  ws1.B2 = { t: 'n', v: 48, z: '000' }
  XLSX.utils.book_append_sheet(wb, ws1, 'Sheet1')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet2')
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['体检套餐项目表（标题行）'],
      ['序号', '项目分类', '项目名称'],
      ['1', '体格检查', '一般检查'],
      ['2', '检验项目', '血常规'],
    ]),
    '标题行',
  )
  return wb
}

async function query(connectionId, sql) {
  const res = await api('/api/query', 'POST', { connectionId, database: 'main', sql, skipHistory: true })
  return res
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-convert-ui-'))
  const workbook = buildWorkbook()
  const xlsxFile = path.join(dataDir, '病理部位.xlsx')
  const xlsFile = path.join(dataDir, '病理部位.xls')
  fs.writeFileSync(xlsxFile, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }))
  fs.writeFileSync(xlsFile, XLSX.write(workbook, { type: 'buffer', bookType: 'biff8' }))
  const sqliteFile = path.join(dataDir, 'convert-ui.db')
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const seed = new SQL.Database()
  seed.run(`CREATE TABLE exam_body_part (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    EXAM_BODYS_CODE TEXT NOT NULL,
    EXAM_BODYS_NAME TEXT,
    created_at TEXT DEFAULT '2026-01-01',
    synced_at DATETIME NOT NULL
  )`)
  for (let index = 1; index <= 12; index += 1) {
    seed.run(`CREATE TABLE extra_table_${String(index).padStart(2, '0')} (id INTEGER PRIMARY KEY, name TEXT)`)
  }
  fs.writeFileSync(sqliteFile, Buffer.from(seed.export()))
  seed.close()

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
    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1500, height: 1000 },
    })
    const page = await browser.newPage()
    const client = await page.createCDPSession()
    await client.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {})
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })
    page.setDefaultTimeout(15000)

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app')
    await page.waitForFunction(() => !document.querySelector('.conn-row'), { timeout: 10000 })

    console.log('1. 无连接时入口、SQL 目标与处理方式')
    const entry = await page.$('[data-action="open-convert"]')
    check(Boolean(entry), '顶栏有「导入转换」入口')
    check(!(await entry.evaluate((element) => element.disabled)), '没有连接时入口也点得开')
    await entry.click()
    await page.waitForFunction(() => (document.querySelector('.modal-title')?.textContent || '').includes('导入文件转换'))
    const fileInput = await page.$('[data-action="convert-file-input"]')
    await fileInput.uploadFile(xlsxFile)
    await page.waitForSelector('[data-action="convert-columns"]', { timeout: 20000 })
    const initial = await page.evaluate(() => ({
      fileText: document.querySelector('.convert-source .file-name')?.textContent || '',
      headerValue: document.querySelector('[data-action="convert-header-row"]')?.getAttribute('data-value') || '',
      headerText:
        document.querySelector('[data-action="convert-header-row"]')?.textContent || '',
      columnNames: [...document.querySelectorAll('.convert-col-name')].map((element) => element.textContent || ''),
      typeValues: [...document.querySelectorAll('[data-action^="convert-column-type-"]')].map(
        (element) => element.getAttribute('data-value') || '',
      ),
      previewText: document.querySelector('.convert-preview')?.textContent || '',
      previewNote: document.querySelector('.convert-preview-note')?.textContent || '',
      modes: [...document.querySelectorAll('input[name="convert-mode"]')].map((input) => ({
        value: input.value,
        disabled: input.disabled,
        checked: input.checked,
      })),
      formatButtons: document.querySelectorAll('[data-action^="convert-format-"]').length,
      dialect: document.querySelector('[data-action="convert-dialect"]'),
      tableName: document.querySelector('[data-action="convert-table-name"]'),
      mapping: document.querySelector('[data-action="convert-mapping"]'),
      targetHint: document.querySelector('.convert-fieldset .wizard-section')?.textContent || '',
      dialogText: document.querySelector('.modal-body')?.textContent || document.querySelector('.modal')?.textContent || '',
    }))
    check(initial.fileText.includes('病理部位.xlsx'), '选择文件后显示文件名')
    check(initial.headerValue === 'auto' && initial.headerText.includes('第 1 行'), '默认自动识别到第 1 行表头')
    check(
      initial.columnNames.join(',') === 'col_1,EXAM_BODYS_CODE,EXAM_BODYS_NAME',
      '文件列名显示为 col_1 / EXAM_BODYS_CODE / EXAM_BODYS_NAME',
    )
    check(initial.typeValues.length === 3 && initial.typeValues.every((value) => value === 'auto'), '文件列类型默认自动')
    check(initial.previewText.includes('048'), '预览保留 048 前导零')
    check(initial.previewNote.includes('100'), '预览显示共 100 行数据')
    check(
      initial.modes.map((item) => item.value).join(',') === 'import,file,copy',
      '处理方式只有三种：直接导入、生成 SQL 文件、复制 SQL 语句',
    )
    check(initial.modes.find((item) => item.value === 'copy')?.checked === false, '默认处理方式是生成 SQL 文件')
    check(initial.modes.find((item) => item.value === 'import')?.disabled === true, '无连接时「直接导入数据库」不可选')
    check(initial.formatButtons === 0, '不再有 CSV / JSON / Excel 输出格式按钮')
    check(!initial.dialect && !initial.tableName, '不再能手填 SQL 方言和表名')
    check(!initial.mapping, '没选目标表前没有列映射')
    check(initial.dialogText.includes('还没有数据库连接'), '无连接时目标表区域提示先新建连接')
    const startDisabled = await page.$eval('[data-action="convert-start"]', (element) => element.disabled)
    check(startDisabled === true, '没有目标表时「转换」按钮不可用')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-dialog.png') })

    await openSelect(page, 'convert-sheet')
    const sheetMenu = await page.evaluate(() => ({
      searchPlaceholder: document.querySelector('[data-action="convert-sheet-search"]')?.placeholder || '',
      options: [...document.querySelectorAll('[data-action="convert-sheet-option"]')].map((option) => ({
        text: option.textContent || '',
        disabled: option.disabled,
      })),
    }))
    check(
      sheetMenu.options.length === 3 &&
        sheetMenu.options.some((option) => option.text.includes('Sheet2') && option.disabled),
      '工作表列表有 3 个表，空表 Sheet2 不可选',
    )
    check(sheetMenu.searchPlaceholder.includes('关键字'), '下拉框顶部有搜索栏')
    await page.type('[data-action="convert-sheet-search"]', '标题')
    const filteredSheets = await page.$$eval('[data-action="convert-sheet-option"]', (elements) =>
      elements.map((element) => element.textContent || ''),
    )
    check(
      filteredSheets.length === 1 && filteredSheets[0].includes('标题行'),
      '下拉框搜索栏可按关键字筛选（工作表）',
    )
    await pickOpenOption(page, 'convert-sheet', '标题行')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-action="convert-header-row"]')?.getAttribute('data-value') === 'auto' &&
        (document.querySelector('[data-action="convert-header-row"]')?.textContent || '').includes('第 2 行') &&
        document.querySelector('.convert-col-name')?.textContent === '序号',
      { timeout: 15000 },
    )
    check(true, '切换工作表后自动识别到第 2 行表头')

    const xlsInput = await page.$('[data-action="convert-file-input"]')
    await xlsInput.uploadFile(xlsFile)
    await page.waitForFunction(
      () =>
        (document.querySelector('.convert-source .file-name')?.textContent || '').includes('病理部位.xls') &&
        document.querySelector('.convert-col-name')?.textContent === 'col_1',
      { timeout: 20000 },
    )
    const xlsSheetOptions = await optionTexts(page, 'convert-sheet')
    const xlsPreview = await page.$eval('.convert-preview', (element) => element.textContent || '')
    const xlsInfo = { sheetOptions: xlsSheetOptions, preview: xlsPreview }
    check(xlsInfo.sheetOptions.length === 3 && xlsInfo.preview.includes('048'), 'xls 文件可上传、识别工作表并预览（保留 048）')

    console.log('2. 目标表列映射')
    const created = await api('/api/connections', 'POST', {
      name: '转换测试连接',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file: sqliteFile,
    })
    check(created.status === 201 && Boolean(created.json?.connection?.id), '创建临时 SQLite 连接')
    const connectionId = created.json.connection.id
    await page.reload({ waitUntil: 'networkidle2' })
    await page.waitForSelector('.app')
    await page.waitForSelector('.conn-row', { timeout: 15000 })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.__copiedText = text
          },
        },
      })
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async (options) => ({
          name: options?.suggestedName || 'saved',
          async createWritable() {
            return {
              async write(blob) {
                window.__savedFileName = options?.suggestedName || ''
                window.__savedType = blob.type
                window.__savedSize = blob.size
                const buffer = await blob.arrayBuffer()
                window.__savedText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer)
              },
              async close() {},
            }
          },
        }),
      })
    })
    await page.click('[data-action="open-convert"]')
    await page.waitForFunction(() => (document.querySelector('.modal-title')?.textContent || '').includes('导入文件转换'))
    const fileInput2 = await page.$('[data-action="convert-file-input"]')
    await fileInput2.uploadFile(xlsxFile)
    await page.waitForSelector('[data-action="convert-columns"]', { timeout: 20000 })
    await page.waitForFunction(
      () => {
        const table = document.querySelector('[data-action="convert-target-table"]')
        const database = document.querySelector('[data-action="convert-target-database"]')
        return Boolean(
          table &&
            !table.disabled &&
            database &&
            !database.disabled &&
            database.getAttribute('data-value'),
        )
      },
      { timeout: 20000 },
    )
    const connOptions = await optionTexts(page, 'convert-target-connection')
    check(connOptions.some((option) => option.text.includes('转换测试连接')), '目标连接下拉自动带出已保存的连接')
    check((await triggerValue(page, 'convert-target-database')) === 'main', '目标数据库自动选到 SQLite 的 main')

    // 表下拉框：数据多时可按关键字搜索
    await openSelect(page, 'convert-target-table')
    const tableMenu = await page.evaluate(() => ({
      searchPlaceholder: document.querySelector('[data-action="convert-target-table-search"]')?.placeholder || '',
      count: document.querySelectorAll('[data-action="convert-target-table-option"]').length,
    }))
    check(tableMenu.count > 12, '目标表下拉框列出全部表（含 12 张额外表）')
    check(tableMenu.searchPlaceholder.includes('关键字'), '目标表下拉框顶部有搜索栏')
    await page.type('[data-action="convert-target-table-search"]', 'exam')
    const filteredTables = await page.$$eval('[data-action="convert-target-table-option"]', (elements) =>
      elements.map((element) => element.textContent || ''),
    )
    check(
      filteredTables.length === 1 && filteredTables[0].includes('exam_body_part'),
      '目标表下拉框输入关键字后只剩匹配项',
    )
    await pickOpenOption(page, 'convert-target-table', 'exam_body_part')
    await page.waitForFunction(() => document.querySelectorAll('.convert-map-row').length === 6, { timeout: 15000 })
    const mapInfo = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('.convert-map-row')].map((row) => ({
        name: row.getAttribute('data-target-column'),
        select: row.querySelector('.searchable-select-trigger')?.getAttribute('data-value'),
        fixedDisabled: row.querySelector('input')?.disabled,
        fixedPlaceholder: row.querySelector('input')?.placeholder || '',
        required: Boolean(row.querySelector('.convert-flag.req')),
        timeFlag: Boolean(row.querySelector('.convert-flag.time')),
        missing: row.classList.contains('missing'),
      })),
      issue: document.querySelector('[data-action="convert-map-issue"]')?.textContent || '',
      startDisabled: document.querySelector('[data-action="convert-start"]')?.disabled,
    }))
    check(
      mapInfo.rows.map((row) => row.name).join(',') ===
        'id,user_id,EXAM_BODYS_CODE,EXAM_BODYS_NAME,created_at,synced_at',
      '映射行按目标表列顺序显示全部 6 列',
    )
    check(
      mapInfo.rows.find((row) => row.name === 'user_id')?.required === true &&
        mapInfo.rows.find((row) => row.name === 'EXAM_BODYS_CODE')?.required === true &&
        mapInfo.rows.find((row) => row.name === 'synced_at')?.required === true &&
        mapInfo.rows.find((row) => row.name === 'id')?.required === false &&
        mapInfo.rows.find((row) => row.name === 'created_at')?.required === false,
      '必填列标出（user_id / EXAM_BODYS_CODE / synced_at），自增列和有默认值的列不算必填',
    )
    check(
      mapInfo.rows.find((row) => row.name === 'EXAM_BODYS_CODE')?.select === 'source:1' &&
        mapInfo.rows.find((row) => row.name === 'EXAM_BODYS_NAME')?.select === 'source:2',
      '同名列自动映射到文件列',
    )
    check(
      mapInfo.rows.find((row) => row.name === 'id')?.select === 'omit' &&
        mapInfo.rows.find((row) => row.name === 'created_at')?.select === 'omit',
      '文件里没有的列默认不提供（使用默认值）',
    )
    check(
      mapInfo.issue.includes('user_id') &&
        mapInfo.rows.find((row) => row.name === 'user_id')?.missing === true &&
        !mapInfo.issue.includes('synced_at'),
      '必填列 user_id 没给值时提示并列黄；必填时间列留空不算缺失',
    )
    check(mapInfo.startDisabled === true, '必填列没提供值时不能开始转换')
    check(
      mapInfo.rows.find((row) => row.name === 'synced_at')?.timeFlag === true &&
        mapInfo.rows.find((row) => row.name === 'synced_at')?.missing === false &&
        mapInfo.rows.find((row) => row.name === 'synced_at')?.fixedPlaceholder.includes('当前时间'),
      '必填时间列留空默认使用当前时间（有提示）',
    )
    check(
      mapInfo.rows.find((row) => row.name === 'user_id')?.fixedDisabled === false,
      '必填列右侧输入框可直接填写',
    )

    // 所有下拉框都带搜索栏；Esc 只关下拉框不关弹窗
    const searchableActions = [
      'convert-target-connection',
      'convert-target-database',
      'convert-target-table',
      'convert-sheet',
      'convert-header-row',
      'convert-column-type-0',
      'convert-map-source-1',
    ]
    let allSearchable = true
    for (const action of searchableActions) {
      await openSelect(page, action)
      if (!(await page.$(`[data-action="${action}-search"]`))) allSearchable = false
      await page.keyboard.press('Escape')
      await waitSelectClosed(page, action)
    }
    check(allSearchable, '导入转换所有下拉框顶部都有搜索栏')
    const modalTitleAfterEsc = await page.$eval('.modal-title', (element) => element.textContent || '').catch(() => '')
    check(modalTitleAfterEsc.includes('导入文件转换'), '按 Esc 只关闭下拉框，不会关掉弹窗')

    // 列映射下拉框：去掉固定值选项，可按文件列筛选
    await openSelect(page, 'convert-map-source-1')
    const mapMenu = await page.evaluate(() => ({
      search: Boolean(document.querySelector('[data-action="convert-map-source-1-search"]')),
      options: [...document.querySelectorAll('[data-action="convert-map-source-1-option"]')].map(
        (option) => option.textContent || '',
      ),
    }))
    check(mapMenu.search, '列映射下拉框有搜索栏')
    check(
      mapMenu.options.every((text) => !text.trim().startsWith('固定值')),
      '列映射下拉框去掉了「固定值」选项',
    )
    check(
      mapMenu.options.some((text) => text.includes('文件列 #1')) &&
        mapMenu.options.some((text) => text.includes('EXAM_BODYS_CODE')),
      '列映射下拉框仍可选文件列',
    )
    await page.type('[data-action="convert-map-source-1-search"]', 'EXAM')
    const filteredMapOptions = await page.$$eval('[data-action="convert-map-source-1-option"]', (elements) =>
      elements.map((element) => element.textContent || ''),
    )
    check(
      filteredMapOptions.length === 2 && filteredMapOptions.every((text) => text.includes('EXAM')),
      '列映射下拉框可按关键字筛选文件列',
    )
    await page.keyboard.press('Escape')
    await waitSelectClosed(page, 'convert-map-source-1')

    // user_id：右侧输入框直接填写 7
    await setInputValue(page, '[data-action="convert-map-fixed-1"]', '7')
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-action="convert-start"]')?.disabled &&
        !document.querySelector('[data-action="convert-map-issue"]'),
      { timeout: 10000 },
    )
    check(true, '必填列直接填写固定值 7 后可以开始转换')

    // 必填项不能为空：清空后重新禁用
    await setInputValue(page, '[data-action="convert-map-fixed-1"]', '')
    await page.waitForFunction(
      () => {
        const start = document.querySelector('[data-action="convert-start"]')
        const row = document.querySelector('.convert-map-row[data-target-column="user_id"]')
        return Boolean(start?.disabled) && Boolean(row?.classList.contains('missing'))
      },
      { timeout: 10000 },
    )
    check(true, '必填列清空后重新标黄并禁用开始按钮')
    await setInputValue(page, '[data-action="convert-map-fixed-1"]', '7')
    await page.waitForFunction(() => !document.querySelector('[data-action="convert-start"]')?.disabled, { timeout: 10000 })

    console.log('3. 有连接后：直接导入已有表')
    await page.click('[data-action="convert-mode-import"]')
    await page.waitForFunction(() => !document.querySelector('[data-action="convert-start"]')?.disabled, { timeout: 10000 })
    await page.click('[data-action="convert-start"]')
    await page.waitForSelector('[data-action="convert-imported"]', { timeout: 30000 })
    const importedText = await page.$eval('[data-action="convert-imported"]', (element) => element.textContent || '')
    check(importedText.includes('100'), '导入完成后提示已导入 100 行')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-import-done.png') })
    const count = await query(
      connectionId,
      'SELECT COUNT(*), SUM(user_id), MIN(created_at), MIN(EXAM_BODYS_CODE), COUNT(synced_at), MIN(synced_at) FROM exam_body_part',
    )
    const counts = count.json?.statements?.[0]?.rows?.[0]
    check(Number(counts?.[0]) === 100, '目标表里确实有 100 行')
    check(Number(counts?.[1]) === 700, '每行 user_id 都是固定值 7')
    check(counts?.[2] === '2026-01-01', '省略的 created_at 用了数据库默认值')
    check(counts?.[3] === '002', '目标表里的 048 保留了前导零')
    check(
      Number(counts?.[4]) === 100 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(counts?.[5])),
      '必填时间列 synced_at 留空时写入当前时间',
    )

    console.log('4. 生成可复制插入语句并直接执行')
    await page.click('[data-action="convert-mode-copy"]')
    await page.waitForFunction(() => !document.querySelector('[data-action="convert-start"]')?.disabled, { timeout: 10000 })
    await page.click('[data-action="convert-start"]')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.modal-title')].some((element) =>
        (element.textContent || '').includes('数据库插入语句'),
      ),
    )
    const sqlText = await page.$eval('[data-action="convert-sql-text"]', (element) => element.textContent || '')
    check(
      /^INSERT INTO "main"\."exam_body_part" \("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME", "synced_at"\) VALUES \(7, '048', '部位1', '\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}'\)/.test(
        sqlText,
      ),
      '生成的 SQLite 插入语句按目标表列、含固定值 7、必填时间列用当前时间、跳过自增列',
    )
    check(
      /\(7, '100', '部位100', '\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}'\)/.test(sqlText),
      '生成的插入语句包含所有数据行',
    )
    await sleep(400)
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-sql-modal.png') })
    await page.click('[data-action="convert-copy-sql"]')
    await page.waitForFunction(() => (window.__copiedText || '').includes('INSERT INTO "main"."exam_body_part"'))
    check(true, '「复制全部」把 SQL 写入剪贴板')
    await page.evaluate(() => {
      const overlays = [...document.querySelectorAll('.overlay')]
      const top = overlays[overlays.length - 1]
      const button = [...top.querySelectorAll('.modal-foot button')].find((item) =>
        (item.textContent || '').includes('关闭'),
      )
      button?.click()
    })
    await page.waitForFunction(() => document.querySelectorAll('.overlay').length === 1)
    check(true, '关闭 SQL 结果窗口后回到转换弹窗')

    // 把表清空后用复制出来的 SQL 直接执行，验证一定能写回所选表
    await query(connectionId, 'DELETE FROM exam_body_part')
    const copiedSql = await page.evaluate(() => window.__copiedText || '')
    const executed = await query(connectionId, copiedSql)
    check(executed.status === 200 && executed.json?.statements?.every((item) => item.status === 'ok'), '复制出来的 SQL 直接执行成功')
    await sleep(120)
    const afterExecute = await query(
      connectionId,
      'SELECT COUNT(*), SUM(user_id), MIN(created_at), MIN(EXAM_BODYS_CODE), COUNT(synced_at) FROM exam_body_part',
    )
    const executedCounts = afterExecute.json?.statements?.[0]?.rows?.[0]
    check(
      Number(executedCounts?.[0]) === 100 &&
        Number(executedCounts?.[1]) === 700 &&
        executedCounts?.[2] === '2026-01-01' &&
        executedCounts?.[3] === '002' &&
        Number(executedCounts?.[4]) === 100,
      '执行复制出来的 SQL 后 100 行、固定值和默认值都正确',
    )

    console.log('5. 生成 SQL 文件（模拟保存框）与取消')
    await page.click('[data-action="convert-mode-file"]')
    await page.waitForFunction(() => !document.querySelector('[data-action="convert-start"]')?.disabled, { timeout: 10000 })
    await page.click('[data-action="convert-start"]')
    await page.waitForSelector('[data-action="convert-saved"]', { timeout: 30000 })
    const savedSql = await page.evaluate(() => ({
      fileName: window.__savedFileName,
      text: window.__savedText,
      type: window.__savedType,
    }))
    check(savedSql.fileName === '病理部位_Sheet1.sql', '保存框默认文件名是 病理部位_Sheet1.sql')
    check(String(savedSql.type).includes('application/sql'), 'SQL 文件以 application/sql 类型写入')
    check(
      /^INSERT INTO "main"\."exam_body_part" \("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME", "synced_at"\) VALUES \(7, '048', '部位1', '\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}'\)/.test(
        savedSql.text,
      ),
      '保存的 SQL 文件内容与复制的语句一致',
    )
    const savedBanner = await page.$eval('[data-action="convert-saved"]', (element) => element.textContent || '')
    check(savedBanner.includes('已保存'), '保存后提示保存位置')

    await page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async () => {
          const err = new Error('用户取消')
          err.name = 'AbortError'
          throw err
        },
      })
    })
    await page.click('[data-action="convert-start"]')
    await sleep(600)
    const afterCancel = await page.evaluate(() => ({
      saved: Boolean(document.querySelector('[data-action="convert-saved"]')),
      error: Boolean(document.querySelector('[data-action="convert-error"]')),
      startDisabled: Boolean(document.querySelector('[data-action="convert-start"]')?.disabled),
    }))
    check(!afterCancel.saved && !afterCancel.error, '保存框取消：不生成文件、不报错')
    check(!afterCancel.startDisabled, '取消保存后还可以再次点转换')

    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-file-mode.png') })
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
    console.log('✓ 全部通过，截图在 shots/verify-file-convert-*.png')
  })
  .catch((err) => {
    console.error('验证脚本失败：', err)
    process.exit(1)
  })
