/**
 * 超大 SQL 脚本（>100MB）自动切换本机 mysql 命令行导入的页面自检
 * （自带临时服务 + 假 MySQL 连接 + 临时 SQLite，不碰真实连接 / 数据库）：
 *   1. MySQL 连接选一个 101MB 的 .sql：弹窗不再读内容，显示 mysql 命令行导入入口；
 *      浏览器模式拿不到本地路径，手工填写后按本机路径提交（接口用假响应替代）；
 *   2. SQLite 连接选同一个大文件：明确提示当前连接类型不支持本机 mysql 命令导入。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-cli-import-ui.mjs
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
const PORT = Number(process.env.PORT || 3141)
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-cli-ui-'))

  // 101MB 的稀疏文件：只测“选文件后不读内容、自动切到 mysql 命令行”这条 UI 路径
  const bigFile = path.join(dataDir, 'huge.sql')
  const fd = fs.openSync(bigFile, 'w')
  fs.ftruncateSync(fd, 101 * 1024 * 1024)
  fs.closeSync(fd)
  const smallSql = path.join(dataDir, 'small.sql')
  fs.writeFileSync(smallSql, 'SELECT 1;\n', 'utf8')

  const sqliteFile = path.join(dataDir, 'ui.db')
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const seed = new SQL.Database()
  seed.run('CREATE TABLE t_one (id INTEGER PRIMARY KEY, name TEXT)')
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
    const mysqlCreated = await api('/api/connections', 'POST', {
      name: '命令行导入',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: 'fake-password',
      database: 'cloud',
      file: '',
    })
    const mysqlId = mysqlCreated.json?.connection?.id
    check(Boolean(mysqlId), '临时 MySQL 连接创建成功')
    const sqliteCreated = await api('/api/connections', 'POST', {
      name: 'SQLite 测试',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file: sqliteFile,
    })
    check(Boolean(sqliteCreated.json?.connection?.id), '临时 SQLite 连接创建成功')

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1500, height: 900 },
    })
    const page = await browser.newPage()
    const consoleErrors = []
    const cliRequests = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.setRequestInterception(true)
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (mysqlId && url.pathname === `/api/connections/${mysqlId}/databases` && req.method() === 'GET') {
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            databases: [{ name: 'cloud', charset: 'utf8mb4' }],
            serverVersion: '8.0.0-fake',
          }),
        })
        return
      }
      if (url.pathname === '/api/import/database/cli' && req.method() === 'POST') {
        let payload = {}
        try {
          payload = JSON.parse(req.postData() || '{}')
        } catch {
          payload = {}
        }
        cliRequests.push({ body: req.postData(), headers: req.headers() })
        const lines = [
          { type: 'phase', phase: 'cli', message: '正在启动本机 mysql 客户端…' },
          { type: 'start', phase: 'cli', totalBytes: 100, message: '正在通过 mysql 客户端导入…' },
          { type: 'progress', phase: 'cli', bytes: 50, totalBytes: 100, percent: 50, elapsedMs: 100 },
          { type: 'progress', phase: 'cli', bytes: 100, totalBytes: 100, percent: 99, elapsedMs: 200 },
          {
            type: 'result',
            result: {
              ok: true,
              mode: 'cli',
              exitCode: 0,
              bytes: 100,
              durationMs: 1234,
              database: 'cloud',
              message: 'mysql 命令行导入完成',
              contentMode: payload.contentMode,
              transaction: payload.transaction
                ? { wrapped: true, rolledBack: false, committed: true }
                : undefined,
            },
          },
        ]
        const body = lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
        // 延迟一下，让页面先进入「导入中」状态，顺便验证进度条
        setTimeout(() => {
          req
            .respond({ status: 200, contentType: 'application/x-ndjson; charset=utf-8', body })
            .catch(() => {})
        }, 500)
        return
      }
      req.continue()
    })

    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    await page.waitForSelector('.conn-row[data-name="命令行导入"]', { timeout: 15000 })

    console.log('1. MySQL 连接：超过 100MB 的 .sql 自动切到 mysql 命令行')
    await page.click('.conn-row[data-name="命令行导入"]')
    await page.waitForSelector('[data-node="db"][data-name="cloud"]', { timeout: 15000 })
    await page.click('[data-node="db"][data-name="cloud"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导入 SQL 脚本')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导入数据库'), {
      timeout: 10000,
    })

    const initialModal = await page.evaluate(() => document.querySelector('.modal')?.textContent || '')
    check(initialModal.includes('100MB'), '弹窗显示 100MB 上限')
    check(
      initialModal.includes('超过 100MB 的 .sql 会自动改用本机 mysql 客户端导入'),
      '弹窗说明超过上限会改用本机 mysql 客户端',
    )
    check(
      initialModal.includes('表结构 + 数据') &&
        initialModal.includes('只表结构') &&
        initialModal.includes('只数据'),
      '导入弹窗有表结构 / 数据 / 两者选择',
    )

    const fileInput = await page.$('.modal input[type="file"]')
    await fileInput.uploadFile(bigFile)
    await page.waitForSelector('.modal .cli-import-path', { timeout: 15000 })
    const cliModal = await page.evaluate(() => ({
      text: document.querySelector('.modal')?.textContent || '',
      file: document.querySelector('.modal input[readonly]')?.value || '',
      path: document.querySelector('.modal .cli-import-path')?.value || '',
      cliChecked: document.querySelector('.modal .cli-import-toggle')?.checked,
      cliDisabled: document.querySelector('.modal .cli-import-toggle')?.disabled,
    }))
    check(cliModal.file.includes('huge.sql'), '文件名显示为 huge.sql')
    check(cliModal.text.includes('将用本机 mysql 命令行客户端导入'), '弹窗提示将用 mysql 命令导入')
    check(cliModal.text.includes('浏览器模式拿不到本地路径'), '浏览器模式提示手工填写绝对路径')
    check(cliModal.path === '', '浏览器模式路径框为空（等待用户填写）')
    check(cliModal.cliChecked && cliModal.cliDisabled, '超过上限自动勾选并锁定 mysql 客户端选项')
    check(!cliRequests.length, '选完文件还没发请求（等用户点开始导入）')

    await page.click('.modal input[name="import-db-content-mode"][value="data"]')
    await page.click('.modal .import-transaction-toggle')

    await page.$eval(
      '.modal .cli-import-path',
      (el, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      },
      smallSql,
    )
    await clickByText(page, '.modal-foot button', '开始导入')
    await page.waitForSelector('.modal [data-transfer-state="running"]', { timeout: 5000 })
    check(true, '命令行导入时显示运行中的进度条')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-cli-import-progress.png') })
    await page.waitForFunction(
      () => (document.querySelector('.modal .notice-bar.ok')?.textContent || '').includes('mysql 命令行导入完成'),
      { timeout: 15000 },
    )
    const doneModal = await page.evaluate(() => document.querySelector('.modal')?.textContent || '')
    check(doneModal.includes('用时 1.2 秒'), '完成后显示用时')
    check(doneModal.includes('文件 100 B'), '完成后显示文件大小')
    check(doneModal.includes('内容：只数据'), '完成后显示所选内容模式')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-cli-import-done.png') })

    const sent = cliRequests[0] ? JSON.parse(cliRequests[0].body) : null
    check(sent?.connectionId === mysqlId, '请求带上了 connectionId')
    check(sent?.database === 'cloud', '请求带上了目标库 cloud')
    check(sent?.filePath === smallSql, '请求带上本机文件路径')
    check(sent?.contentMode === 'data', '请求带上了只数据筛选')
    check(sent?.transaction === true && sent?.stopOnError === true, '请求带上了整体事务（遇错即停）')
    check(
      String(cliRequests[0]?.headers?.['content-type'] || '').includes('application/json'),
      '命令行导入走 JSON 请求（不是把文件内容再上传一遍）',
    )
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    console.log('2. MySQL 连接：上限以内的 .sql 可手动勾选 mysql 客户端')
    await page.click('[data-node="db"][data-name="cloud"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导入 SQL 脚本')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导入数据库'), {
      timeout: 10000,
    })
    const smallFileInput = await page.$('.modal input[type="file"]')
    await smallFileInput.uploadFile(smallSql)
    await page.waitForFunction(
      () => (document.querySelector('.modal input[readonly]')?.value || '').includes('small.sql'),
      { timeout: 15000 },
    )
    await page.waitForSelector('.modal .cli-import-toggle', { timeout: 10000 })
    const smallBefore = await page.evaluate(() => ({
      checked: document.querySelector('.modal .cli-import-toggle')?.checked,
      disabled: document.querySelector('.modal .cli-import-toggle')?.disabled,
      hasPath: Boolean(document.querySelector('.modal .cli-import-path')),
    }))
    check(smallBefore.checked === false && smallBefore.disabled === false, '上限以内默认页面内导入，可手动勾选 mysql 客户端')
    check(!smallBefore.hasPath, '未勾选 mysql 客户端时不显示路径框')
    await page.click('.modal .cli-import-toggle')
    await page.waitForSelector('.modal .cli-import-path', { timeout: 5000 })
    const requestCountBefore = cliRequests.length
    await page.$eval(
      '.modal .cli-import-path',
      (el, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      },
      smallSql,
    )
    await clickByText(page, '.modal-foot button', '开始导入')
    await page.waitForSelector('.modal [data-transfer-state="running"]', { timeout: 5000 })
    await page.waitForFunction(
      () => (document.querySelector('.modal .notice-bar.ok')?.textContent || '').includes('mysql 命令行导入完成'),
      { timeout: 15000 },
    )
    check(cliRequests.length === requestCountBefore + 1, '勾选 mysql 客户端后走命令行接口')
    const smallSent = JSON.parse(cliRequests[cliRequests.length - 1].body)
    check(
      smallSent?.contentMode === 'all' && smallSent?.transaction === false && smallSent?.stopOnError === false,
      '小文件默认内容全部、非事务、遇错继续',
    )
    await clickByText(page, '.modal-foot button', '关闭')
    await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })

    console.log('3. SQLite 连接：大文件明确提示不支持')
    await page.click('.conn-row[data-name="SQLite 测试"]')
    await page.waitForSelector('[data-node="db"][data-name="main"]', { timeout: 15000 })
    await page.click('[data-node="db"][data-name="main"]', { button: 'right' })
    await page.waitForSelector('.menu', { timeout: 10000 })
    await clickByText(page, '.menu-item', '导入 SQL 脚本')
    await page.waitForFunction(() => document.querySelector('.modal-title')?.textContent?.includes('导入数据库'), {
      timeout: 10000,
    })
    const sqliteFileInput = await page.$('.modal input[type="file"]')
    await sqliteFileInput.uploadFile(bigFile)
    await page.waitForFunction(
      () => (document.querySelector('.modal .test-result.err')?.textContent || '').includes('不支持用本机 mysql 命令导入'),
      { timeout: 15000 },
    )
    const sqliteModal = await page.evaluate(() => ({
      text: document.querySelector('.modal')?.textContent || '',
      hasCliPath: Boolean(document.querySelector('.modal .cli-import-path')),
    }))
    check(sqliteModal.text.includes('请拆分后再导入'), 'SQLite 大文件提示拆分后再导入')
    check(!sqliteModal.hasCliPath, '不支持的命令行入口没有出现路径输入框')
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
    console.log('✓ 全部通过，截图在 shots/verify-cli-import-*.png')
  })
  .catch((err) => {
    console.error('验证脚本失败：', err)
    process.exit(1)
  })
