/**
 * 侧栏右键菜单按驱动能力显示的端到端验证（无头 Chrome + 自带临时服务 + 请求拦截假连接）。
 *
 * 用请求拦截把 /api/connections 与 /api/connections/:id/databases 换成 8 种驱动的假连接，
 * 不连任何真实数据库；逐个右键连接行和库/模式节点，断言菜单项与「数据库 / 模式」文案：
 *   - Oracle：没有新建 / 删除模式（Oracle 模式=用户）；「刷新模式列表」「复制模式名」；侧栏文案是「模式」；
 *   - 达梦：可以单独新建 / 删除模式（CREATE SCHEMA），菜单显示「新建模式…」「删除模式…」；
 *   - TiDB：保留新建 / 删除数据库，没有「用户管理…」；
 *   - MySQL / MariaDB / PostgreSQL：菜单保持原样；
 *   - SQL Server / SQLite：没有新建 / 删除数据库；SQLite 也没有用户管理。
 *
 * 用法：npm run build 后 node scripts/verify-driver-menus.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve('.')
const SHOT_DIR = path.join(ROOT, 'shots')
const PORT = Number(process.env.PORT || 3147)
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

const DRIVERS = [
  { driver: 'mysql', name: '菜单-MySQL' },
  { driver: 'mariadb', name: '菜单-MariaDB' },
  { driver: 'tidb', name: '菜单-TiDB' },
  { driver: 'postgres', name: '菜单-PG' },
  { driver: 'mssql', name: '菜单-MSSQL' },
  { driver: 'oracle', name: '菜单-Oracle' },
  { driver: 'dameng', name: '菜单-达梦' },
  { driver: 'sqlite', name: '菜单-SQLite' },
]

const MYSQL_CONN = ['新建数据库…', '用户管理…', '刷新库列表', '编辑连接', '测试连接', '删除连接']
const MYSQL_DB = ['刷新', '新建表…', '新建数据库…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制库名', '删除数据库…']
const EXPECT = {
  mysql: { conn: MYSQL_CONN, db: MYSQL_DB },
  mariadb: { conn: MYSQL_CONN, db: MYSQL_DB },
  tidb: {
    conn: ['新建数据库…', '刷新库列表', '编辑连接', '测试连接', '删除连接'],
    db: MYSQL_DB,
  },
  postgres: { conn: MYSQL_CONN, db: MYSQL_DB },
  mssql: {
    conn: ['用户管理…', '刷新库列表', '编辑连接', '测试连接', '删除连接'],
    db: ['刷新', '新建表…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制库名'],
  },
  oracle: {
    conn: ['用户管理…', '刷新模式列表', '编辑连接', '测试连接', '删除连接'],
    db: ['刷新', '新建表…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制模式名'],
  },
  dameng: {
    conn: ['新建模式…', '用户管理…', '刷新模式列表', '编辑连接', '测试连接', '删除连接'],
    db: ['刷新', '新建表…', '新建模式…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制模式名', '删除模式…'],
  },
  sqlite: {
    conn: ['刷新库列表', '编辑连接', '测试连接', '删除连接'],
    db: ['刷新', '新建表…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制库名'],
  },
}

function makeConnection(row) {
  return {
    id: `fake-${row.driver}`,
    name: row.name,
    driver: row.driver,
    host: '127.0.0.1',
    port: 4000,
    user: 'tester',
    database: '',
    ...(row.driver === 'sqlite' ? { file: 'C:\\fake\\menu.db' } : {}),
    ssl: false,
    hasPassword: false,
  }
}

function sameLabels(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected)
}

async function readMenu(page) {
  await page.waitForSelector('.menu', { timeout: 5000 })
  return page.$$eval('.menu .menu-item', (els) => els.map((el) => (el.textContent || '').trim()))
}

async function closeMenu(page) {
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.menu'), { timeout: 5000 })
}

async function sectionText(page, name) {
  return page.evaluate((connName) => {
    const row = document.querySelector(`.conn-row[data-name="${connName}"]`)
    return row?.closest('.tree-section')?.textContent || ''
  }, name)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-driver-menus-'))
  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  const fakeConnections = DRIVERS.map(makeConnection)
  fakeConnections.push({
    id: 'fake-oracle-empty',
    name: '菜单-Oracle空',
    driver: 'oracle',
    host: '127.0.0.1',
    port: 1521,
    user: 'tester',
    database: '',
    ssl: false,
    hasPassword: false,
  })

  let browser
  try {
    await waitForServer()
    const metaPayload = await fetch(`${BASE}/api/meta`).then((response) => response.json())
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

    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (request.method() === 'GET' && url.pathname === '/api/connections') {
        void request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ connections: fakeConnections }),
          })
          .catch(() => {})
        return
      }
      const match = url.pathname.match(/^\/api\/connections\/([^/]+)\/databases$/)
      if (request.method() === 'GET' && match) {
        const id = decodeURIComponent(match[1])
        const schemaDriver = id === 'fake-oracle' || id === 'fake-dameng' || id === 'fake-oracle-empty'
        const databases = id === 'fake-oracle-empty' ? [] : [{ name: schemaDriver ? 'APP' : 'app', system: false }]
        const body = JSON.stringify({ databases, serverVersion: 'fake 1.0' })
        const respond = () =>
          void request.respond({ status: 200, contentType: 'application/json', body }).catch(() => {})
        if (id === 'fake-dameng') setTimeout(respond, 500)
        else respond()
        return
      }
      void request.continue().catch(() => {})
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForFunction(
      (count) => document.querySelectorAll('.conn-row').length === count,
      { timeout: 10000 },
      fakeConnections.length,
    )

    for (const row of DRIVERS) {
      const expected = EXPECT[row.driver]
      const label = row.name
      console.log(`【${row.driver}】${label}`)

      // 1. 连接右键菜单
      await page.click(`.conn-row[data-name="${label}"] button[title="更多操作"]`)
      const connMenu = await readMenu(page)
      check(
        sameLabels(connMenu, expected.conn),
        `连接菜单：${JSON.stringify(connMenu)}`,
      )
      if (row.driver === 'dameng') {
        fs.writeFileSync(
          path.join(SHOT_DIR, 'verify-driver-menus-dameng.png'),
          Buffer.from(await page.screenshot({ encoding: 'base64' }), 'base64'),
        )
      }
      await closeMenu(page)

      // 2. 点连接展开（会自动读库/模式列表）
      await page.click(`.conn-row[data-name="${label}"]`)
      if (row.driver === 'dameng') {
        await page.waitForFunction(
          (name) => {
            const row = document.querySelector(`.conn-row[data-name="${name}"]`)
            return (row?.closest('.tree-section')?.textContent || '').includes('正在读取模式列表…')
          },
          { timeout: 3000 },
          label,
        )
        check(true, '展开达梦连接时文案是「正在读取模式列表…」')
      }
      await page.waitForFunction(
        (name) => {
          const row = document.querySelector(`.conn-row[data-name="${name}"]`)
          return Boolean(row?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]'))
        },
        { timeout: 10000 },
        label,
      )
      const isSchema = row.driver === 'oracle' || row.driver === 'dameng'
      const noun = isSchema ? '模式' : '数据库'
      const title = await page.$eval(`.conn-row[data-name="${label}"]`, (el) => el.getAttribute('title') || '')
      check(title.includes(`1 个${noun}`), `连接 tooltip 显示「1 个${noun}」（${title.replace(/\n/g, ' / ')}）`)
      const placeholder = await page.$eval('.sidebar-search input', (el) => el.getAttribute('placeholder') || '')
      check(
        placeholder === `先在下面选中一个${noun}再搜索`,
        `搜索占位用「${noun}」（${placeholder}）`,
      )
      if (row.driver === 'tidb') {
        const tidbUserDisabled = await page.$eval('[data-action="open-user-manager"]', (el) => el.disabled)
        check(tidbUserDisabled, 'TiDB 激活后顶栏「用户管理」按钮禁用')
      }

      // 3. 库 / 模式节点右键菜单
      await page.evaluate((name) => {
        const sectionRow = document.querySelector(`.conn-row[data-name="${name}"]`)
        const dbRow = sectionRow?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]')
        if (!dbRow) throw new Error('找不到数据库 / 模式节点')
        dbRow.scrollIntoView({ block: 'center' })
        const rect = dbRow.getBoundingClientRect()
        dbRow.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: Math.round(rect.left + 20),
            clientY: Math.round(rect.top + 8),
          }),
        )
      }, label)
      const dbMenu = await readMenu(page)
      check(sameLabels(dbMenu, expected.db), `节点菜单：${JSON.stringify(dbMenu)}`)
      await closeMenu(page)
    }

    console.log('【空列表文案】菜单-Oracle空')
    await page.click('.conn-row[data-name="菜单-Oracle空"]')
    await page.waitForFunction(
      () => {
        const row = document.querySelector('.conn-row[data-name="菜单-Oracle空"]')
        return (row?.closest('.tree-section')?.textContent || '').includes('没有可见的模式')
      },
      { timeout: 5000 },
    )
    check(true, '模式列表为空时显示「没有可见的模式」')
    const emptyText = await sectionText(page, '菜单-Oracle空')
    check(!emptyText.includes('数据库'), '空状态文案不再出现「数据库」')

    console.log('【能力裁剪】MySQL 只保留 query / browse')
    const limitedMeta = {
      drivers: metaPayload.drivers.map((driver) =>
        driver.id === 'mysql' ? { ...driver, capabilities: ['query', 'browse'] } : driver,
      ),
    }
    const limitedPage = await browser.newPage()
    const limitedErrors = []
    limitedPage.on('pageerror', (err) => limitedErrors.push(`pageerror: ${err.message}`))
    await limitedPage.setRequestInterception(true)
    limitedPage.on('request', (request) => {
      const url = new URL(request.url())
      if (request.method() === 'GET' && url.pathname === '/api/meta') {
        void request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(limitedMeta),
          })
          .catch(() => {})
        return
      }
      if (request.method() === 'GET' && url.pathname === '/api/connections') {
        void request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              connections: [
                {
                  id: 'fake-mysql-limited',
                  name: '裁剪-MySQL',
                  driver: 'mysql',
                  host: '127.0.0.1',
                  port: 3306,
                  user: 'tester',
                  database: '',
                  ssl: false,
                  hasPassword: false,
                },
              ],
            }),
          })
          .catch(() => {})
        return
      }
      const match = url.pathname.match(/^\/api\/connections\/([^/]+)\/databases$/)
      if (request.method() === 'GET' && match) {
        void request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ databases: [{ name: 'app', system: false }], serverVersion: 'limited 1.0' }),
          })
          .catch(() => {})
        return
      }
      void request.continue().catch(() => {})
    })

    await limitedPage.goto(BASE, { waitUntil: 'networkidle0' })
    await limitedPage.waitForSelector('.conn-row[data-name="裁剪-MySQL"]', { timeout: 10000 })
    await limitedPage.click('.conn-row[data-name="裁剪-MySQL"] button[title="更多操作"]')
    const limitedConnMenu = await readMenu(limitedPage)
    check(
      sameLabels(limitedConnMenu, ['刷新库列表', '编辑连接', '测试连接', '删除连接']),
      `连接菜单不出现「新建数据库 / 用户管理」（${JSON.stringify(limitedConnMenu)}）`,
    )
    await closeMenu(limitedPage)
    await limitedPage.click('.conn-row[data-name="裁剪-MySQL"]')
    await limitedPage.waitForSelector('.tree-row[data-node="db"]', { timeout: 10000 })
    await limitedPage.evaluate(() => {
      const dbRow = document.querySelector('.tree-row[data-node="db"]')
      if (!dbRow) throw new Error('找不到数据库节点')
      const rect = dbRow.getBoundingClientRect()
      dbRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: Math.round(rect.left + 20),
          clientY: Math.round(rect.top + 8),
        }),
      )
    })
    await limitedPage.waitForSelector('.menu', { timeout: 5000 })
    const limitedDbMenu = await limitedPage.$$eval('.menu .menu-item', (els) =>
      els.map((el) => ({ label: (el.textContent || '').trim(), disabled: el.disabled })),
    )
    check(
      sameLabels(
        limitedDbMenu.map((item) => item.label),
        ['刷新', '新建表…', '导出为 SQL 脚本…', '导入 SQL 脚本…', '复制库名'],
      ),
      `节点菜单不出现「新建数据库 / 删除数据库」（${JSON.stringify(limitedDbMenu.map((item) => item.label))}）`,
    )
    check(
      limitedDbMenu.find((item) => item.label === '新建表…')?.disabled === true &&
        limitedDbMenu.find((item) => item.label === '导出为 SQL 脚本…')?.disabled === true,
      '仍显示的「新建表 / 导出」保持禁用',
    )
    await closeMenu(limitedPage)
    check(limitedErrors.length === 0, `裁剪能力的页面没有报错${limitedErrors.length ? '：' + limitedErrors[0] : ''}`)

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
    console.log('✅ 侧栏右键菜单按驱动显示（达梦 / Oracle / TiDB / MySQL / PG / SQL Server / SQLite）全部通过')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
