/**
 * 导入文件转换页面自检（自带临时服务；不碰真实数据库）：
 *   1. 无连接时顶栏入口可用；SQL 有 3 种处理方式、其他格式 2 种；无连接时「直接导入」不可选；
 *   2. xlsx / xls 上传、工作表切换、表头自动识别、无表头列默认不勾选、前导零预览；
 *   3. 有连接后：直接导入已有表（临时 SQLite）、复制插入语句、生成文件（模拟保存框）；
 *   4. 保存框取消不生成文件、不报错。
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

async function selectByText(page, selector, includesText) {
  const value = await page.evaluate(
    (sel, text) => {
      const select = document.querySelector(sel)
      if (!select) return null
      const options = [...select.options]
      const match = options.find((option) => (option.textContent || '').includes(text) && !option.disabled)
      return match ? match.value : null
    },
    selector,
    includesText,
  )
  if (value == null) throw new Error(`找不到包含「${includesText}」的选项：${selector}`)
  await page.select(selector, value)
  return value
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
  seed.run('CREATE TABLE exam_body_part (EXAM_BODYS_CODE TEXT, EXAM_BODYS_NAME TEXT)')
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

    console.log('1. 无连接时入口、格式与处理方式')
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
      sheetOptions: [...document.querySelectorAll('[data-action="convert-sheet"] option')].map((option) => ({
        text: option.textContent || '',
        disabled: option.disabled,
      })),
      headerValue: document.querySelector('[data-action="convert-header-row"]')?.value || '',
      headerText:
        document.querySelector('[data-action="convert-header-row"]')?.selectedOptions?.[0]?.textContent || '',
      include0: document.querySelector('[data-action="convert-column-include-0"]')?.checked,
      include1: document.querySelector('[data-action="convert-column-include-1"]')?.checked,
      include2: document.querySelector('[data-action="convert-column-include-2"]')?.checked,
      names: [...document.querySelectorAll('[data-action^="convert-column-name-"]')].map(
        (element) => element.value,
      ),
      previewText: document.querySelector('.convert-preview')?.textContent || '',
      previewNote: document.querySelector('.convert-preview-note')?.textContent || '',
      modes: [...document.querySelectorAll('input[name="convert-mode"]')].map((input) => ({
        value: input.value,
        disabled: input.disabled,
        checked: input.checked,
      })),
    }))
    check(initial.fileText.includes('病理部位.xlsx'), '选择文件后显示文件名')
    check(
      initial.sheetOptions.length === 3 &&
        initial.sheetOptions.some((option) => option.text.includes('Sheet2') && option.disabled),
      '工作表列表有 3 个表，空表 Sheet2 不可选',
    )
    check(initial.headerValue === 'auto' && initial.headerText.includes('第 1 行'), '默认自动识别到第 1 行表头')
    check(
      initial.include0 === false && initial.include1 === true && initial.include2 === true,
      '无表头的首列默认不勾选，其余表头列默认勾选',
    )
    check(
      initial.names[0] === 'col_1' && initial.names[1] === 'EXAM_BODYS_CODE' && initial.names[2] === 'EXAM_BODYS_NAME',
      '列名默认为 col_1 / EXAM_BODYS_CODE / EXAM_BODYS_NAME',
    )
    check(initial.previewText.includes('048'), '预览保留 048 前导零')
    check(initial.previewNote.includes('100'), '预览显示共 100 行数据')
    check(
      initial.modes.map((item) => item.value).join(',') === 'import,file,copy',
      'SQL 目标显示三种处理方式',
    )
    check(initial.modes.find((item) => item.value === 'copy')?.checked === false, '默认处理方式是生成文件')
    check(initial.modes.find((item) => item.value === 'import')?.disabled === true, '无连接时「直接导入数据库」不可选')

    await page.click('[data-action="convert-format-csv"]')
    await page.waitForFunction(() => document.querySelectorAll('input[name="convert-mode"]').length === 2)
    const csvModes = await page.evaluate(() =>
      [...document.querySelectorAll('input[name="convert-mode"]')].map((input) => ({
        value: input.value,
        disabled: input.disabled,
      })),
    )
    check(
      csvModes.map((item) => item.value).join(',') === 'import,file' &&
        csvModes.find((item) => item.value === 'import')?.disabled === true,
      'CSV 目标只显示直接导入和生成文件，且无连接时直接导入不可用',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-dialog.png') })

    await page.click('[data-action="convert-format-sql"]')
    await page.waitForFunction(() => document.querySelectorAll('input[name="convert-mode"]').length === 3)
    await selectByText(page, '[data-action="convert-sheet"]', '标题行')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-action="convert-header-row"]')?.value === 'auto' &&
        document.querySelector('[data-action="convert-header-row"]')?.selectedOptions?.[0]?.textContent?.includes('第 2 行') &&
        document.querySelector('[data-action="convert-column-name-0"]')?.value === '序号',
      { timeout: 15000 },
    )
    check(true, '切换工作表后自动识别到第 2 行表头')

    const xlsInput = await page.$('[data-action="convert-file-input"]')
    await xlsInput.uploadFile(xlsFile)
    await page.waitForFunction(
      () =>
        (document.querySelector('.convert-source .file-name')?.textContent || '').includes('病理部位.xls') &&
        document.querySelector('[data-action="convert-column-name-1"]')?.value === 'EXAM_BODYS_CODE',
      { timeout: 20000 },
    )
    const xlsInfo = await page.evaluate(() => ({
      sheetOptions: [...document.querySelectorAll('[data-action="convert-sheet"] option')].map((option) => option.textContent || ''),
      preview: document.querySelector('.convert-preview')?.textContent || '',
    }))
    check(xlsInfo.sheetOptions.length === 3 && xlsInfo.preview.includes('048'), 'xls 文件可上传、识别工作表并预览（保留 048）')

    console.log('2. 有连接后：直接导入已有表')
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
    await page.click('[data-action="convert-format-sql"]')
    await page.click('[data-action="convert-mode-import"]')
    await page.waitForFunction(
      () => (document.querySelector('[data-action="convert-target-table"]')?.options?.length || 0) > 1,
      { timeout: 20000 },
    )
    const targetModeInfo = await page.evaluate(() => ({
      connOptions: [...document.querySelectorAll('[data-action="convert-target-connection"] option')].map(
        (option) => option.textContent || '',
      ),
      dbValue: document.querySelector('[data-action="convert-target-database"]')?.value || '',
    }))
    check(targetModeInfo.connOptions.includes('转换测试连接'), '目标连接下拉自动带出已保存的连接')
    check(targetModeInfo.dbValue === 'main', '目标数据库自动选到 SQLite 的 main')
    await selectByText(page, '[data-action="convert-target-table"]', 'exam_body_part')
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.convert-target-info .import-col.ok').length === 2 &&
        !document.querySelector('[data-action="convert-start"]')?.disabled,
      { timeout: 15000 },
    )
    check(true, '目标表列匹配后「导入数据库」按钮可用')
    await page.click('[data-action="convert-start"]')
    await page.waitForSelector('[data-action="convert-imported"]', { timeout: 30000 })
    const importedText = await page.$eval('[data-action="convert-imported"]', (element) => element.textContent || '')
    check(importedText.includes('100'), '导入完成后提示已导入 100 行')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-import-done.png') })
    const count = await api('/api/query', 'POST', {
      connectionId,
      database: 'main',
      sql: "SELECT COUNT(*), SUM(CASE WHEN EXAM_BODYS_CODE = '048' THEN 1 ELSE 0 END) FROM exam_body_part",
      skipHistory: true,
    })
    const counts = count.json?.statements?.[0]?.rows?.[0]
    check(counts?.[0] === 100 || counts?.[0] === '100', '目标表里确实有 100 行')
    check(counts?.[1] === 2 || counts?.[1] === '2', '目标表里的 048 保留了前导零')

    console.log('3. 生成可复制插入语句')
    await page.click('[data-action="convert-mode-copy"]')
    await page.select('[data-action="convert-dialect"]', 'postgres')
    await setInputValue(page, '[data-action="convert-table-name"]', 'exam_body_part')
    await page.waitForFunction(
      () => !document.querySelector('[data-action="convert-start"]')?.disabled,
      { timeout: 10000 },
    )
    await page.click('[data-action="convert-start"]')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.modal-title')].some((element) =>
        (element.textContent || '').includes('数据库插入语句'),
      ),
    )
    const sqlText = await page.$eval('[data-action="convert-sql-text"]', (element) => element.textContent || '')
    check(
      sqlText.startsWith('INSERT INTO "exam_body_part" ("EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES '),
      '生成 PostgreSQL 方言的插入语句',
    )
    check(sqlText.includes("('048', '部位1')") || sqlText.includes('"048"'), '生成的插入语句包含 048 数据')
    await sleep(400)
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-file-convert-sql-modal.png') })
    await page.click('[data-action="convert-copy-sql"]')
    await page.waitForFunction(() => (window.__copiedText || '').includes('INSERT INTO "exam_body_part"'))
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

    console.log('4. 生成文件（模拟保存框）与取消')
    await page.click('[data-action="convert-mode-file"]')
    await page.select('[data-action="convert-dialect"]', 'mysql')
    await setInputValue(page, '[data-action="convert-table-name"]', 'exam_body_part')
    await page.click('[data-action="convert-start"]')
    await page.waitForSelector('[data-action="convert-saved"]', { timeout: 30000 })
    const savedSql = await page.evaluate(() => ({
      fileName: window.__savedFileName,
      text: window.__savedText,
      type: window.__savedType,
    }))
    check(savedSql.fileName === '病理部位_Sheet1.sql', '保存框默认文件名是 病理部位_Sheet1.sql')
    check(savedSql.text.startsWith('INSERT INTO `exam_body_part` (`EXAM_BODYS_CODE`, `EXAM_BODYS_NAME`) VALUES '), '保存的 SQL 文件内容正确')
    check(savedSql.text.includes("('048', '部位1')"), '保存的 SQL 保留前导零')
    const savedBanner = await page.$eval('[data-action="convert-saved"]', (element) => element.textContent || '')
    check(savedBanner.includes('已保存'), '保存后提示保存位置')

    await page.click('[data-action="convert-format-csv"]')
    await page.click('[data-action="convert-start"]')
    await page.waitForFunction(() => window.__savedFileName === '病理部位_Sheet1.csv', { timeout: 30000 })
    const savedCsv = await page.evaluate(() => ({ text: window.__savedText, type: window.__savedType }))
    check(savedCsv.type.includes('text/csv'), 'CSV 文件以 text/csv 类型写入')
    check(savedCsv.text.charCodeAt(0) === 0xfeff && savedCsv.text.includes('EXAM_BODYS_CODE,EXAM_BODYS_NAME'), '保存的 CSV 带 BOM 与表头')
    check(savedCsv.text.includes('048,部位1'), '保存的 CSV 保留前导零')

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
