/**
 * 连接对话框：按驱动 meta 渲染字段 / 未安装驱动置灰（0.5 多库框架）。
 *
 * 用请求拦截伪造 /api/meta，不依赖真实的新驱动：
 *   - mysql：主机型，字段齐全
 *   - sqlite：文件型，只有数据库文件字段
 *   - dameng：install.type=module 且 installed=false，应置灰并显示「需安装驱动」
 * 同时拦截 POST /api/connections，检查文件型连接提交的 payload。
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口。
 * 用法：node scripts/verify-driver-form.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')

const NETWORK_FIELDS = [
  { key: 'host', label: '主机', placeholder: '127.0.0.1', required: true, span: 1 },
  { key: 'port', label: '端口', kind: 'number', required: true, span: 1 },
  { key: 'user', label: '用户名', required: true, span: 1 },
  { key: 'password', label: '密码', kind: 'password', span: 1 },
  { key: 'database', label: '默认数据库（可选）', placeholder: '留空则连接后再选库', span: 2 },
]

const FAKE_DRIVERS = [
  {
    id: 'mysql',
    label: 'MySQL / MariaDB',
    defaultPort: 3306,
    defaultUser: 'root',
    quote: '`',
    form: { kind: 'network', fields: NETWORK_FIELDS },
    capabilities: ['query', 'browse', 'edit', 'ddl', 'users', 'routines', 'diagnose', 'binlog'],
    install: { type: 'builtin' },
    installed: true,
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    defaultPort: 0,
    quote: '"',
    form: {
      kind: 'file',
      fields: [{ key: 'file', label: '数据库文件', kind: 'file', required: true, span: 2, placeholder: '选择或填写数据库文件路径' }],
    },
    capabilities: ['query', 'browse'],
    install: { type: 'builtin' },
    installed: true,
  },
  {
    id: 'dameng',
    label: '达梦 DM8',
    defaultPort: 5236,
    defaultUser: 'SYSDBA',
    quote: '"',
    form: { kind: 'network', fields: NETWORK_FIELDS },
    capabilities: ['query', 'browse'],
    install: {
      type: 'module',
      package: 'dmdb',
      dir: 'drivers',
      hint: '把 dmdb 驱动放进数据目录的 drivers/ 后重启',
      path: 'C:\\fake-data\\drivers',
    },
    installed: false,
  },
]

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

/** 表单里各字段的 label 文本 */
async function fieldLabels(page) {
  return page.$$eval('.form-grid > .field > label', (els) => els.map((el) => el.textContent?.trim() || ''))
}

async function fieldValue(page, labelText) {
  return page.evaluate((txt) => {
    const field = [...document.querySelectorAll('.form-grid > .field')].find(
      (el) => el.querySelector(':scope > label')?.textContent?.trim() === txt,
    )
    const input = field?.querySelector('input, select')
    return input ? input.value : null
  }, labelText)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })

  try {
    const page = await browser.newPage()
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    let savedBody = null
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = request.url()
      if (request.method() === 'GET' && url.endsWith('/api/meta')) {
        request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ drivers: FAKE_DRIVERS }),
        })
        return
      }
      if (request.method() === 'POST' && url.endsWith('/api/connections')) {
        savedBody = JSON.parse(request.postData() || '{}')
        request.respond({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            connection: {
              id: 'fake-conn-1',
              name: savedBody.name,
              driver: savedBody.driver,
              host: savedBody.host,
              port: savedBody.port,
              user: savedBody.user,
              database: savedBody.database,
              file: savedBody.file,
              ssl: Boolean(savedBody.ssl),
              hasPassword: false,
              ssh: { enabled: false, host: '', port: 22, user: '', keyPath: '', hasPassword: false, hasPassphrase: false },
            },
          }),
        })
        return
      }
      // 保存后 App 会立刻加载这个假连接的库列表，给个空列表即可
      if (request.method() === 'GET' && url.includes('/api/connections/fake-conn-1/databases')) {
        request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ databases: [], serverVersion: null }),
        })
        return
      }
      request.continue()
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')

    console.log('1. 类型选择页：可用 / 需安装驱动')
    await clickByText(page, 'button', '新建连接')
    await page.waitForSelector('.driver-grid')
    await sleep(250)

    const cards = await page.$$eval('.driver-card', (els) =>
      els.map((el) => ({
        text: el.textContent || '',
        disabled: el.disabled,
        badge: el.querySelector('.driver-card-badge')?.textContent || '',
        icon: el.querySelectorAll('svg').length,
      })),
    )
    check(cards.length === 3, `类型卡片 3 张（实际 ${cards.length}）`)
    check(cards.every((card) => card.icon === 1), '每张卡片都有图标（含 SQLite / 达梦）')
    check(cards.some((card) => card.text.includes('SQLite')), '有 SQLite 卡片')
    check(cards.some((card) => card.text.includes('达梦')), '有达梦卡片')
    const dameng = cards.find((card) => card.text.includes('达梦'))
    check(dameng?.disabled === false, '未安装驱动的达梦卡片可点（打开手动安装提醒）')
    check(dameng?.badge.includes('需安装驱动'), '达梦卡片显示「需安装驱动」')
    check(dameng?.text.includes('因版权限制'), '达梦卡片带「因版权限制」提示')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-31-driver-picker.png') })

    // 点未安装的卡片 → 驱动安装面板；返回后仍在类型页
    await page.$eval('.driver-card.unavailable', (el) => el.click())
    await page.waitForSelector('.driver-install')
    const installHint = await page.$eval('.driver-install', (el) => el.textContent || '')
    check(installHint.includes('因版权限制'), '提醒面板写明因版权限制')
    // 现在支持一键安装（从 npm 官方源下载），不再是「手动下载」老文案
    check(installHint.includes('安装驱动'), '提醒面板提供「安装驱动」按钮')
    check(installHint.includes('选择驱动文件'), '提醒面板提供导入本地压缩包入口')
    check(installHint.includes('npm install dmdb'), '提醒面板给出 npm 安装命令')
    await clickByText(page, '.driver-install-actions button', '返回')
    await page.waitForSelector('.driver-grid')
    check(true, '返回后回到类型页')

    console.log('2. SQLite：文件型表单')
    await clickByText(page, '.driver-card', 'SQLite')
    await page.waitForSelector('.file-field')
    await sleep(250)

    const fileLabels = await fieldLabels(page)
    check(fileLabels.includes('数据库文件'), '显示「数据库文件」字段')
    check(!fileLabels.includes('主机') && !fileLabels.includes('端口'), '文件型不显示主机 / 端口')
    check(!fileLabels.includes('用户名') && !fileLabels.includes('密码'), '文件型不显示用户名 / 密码')
    check((await page.$('.ssh-section')) === null, '文件型不显示 SSH 隧道')
    const fileCheckboxText = await page.$$eval('.span-full label.checkbox', (els) =>
      els.map((el) => el.textContent || '').join('|'),
    )
    check(!fileCheckboxText.includes('SSL'), '文件型不显示 SSL 选项')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'sqlite', '数据库类型下拉是 sqlite')
    check((await page.$eval('.form-grid > .field:first-child input', (el) => el.getAttribute('placeholder') || '')) === '例如 demo.db', '连接名称占位提示换成文件名示例')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-32-driver-form-file.png') })

    // 填文件路径并保存，检查 payload
    await page.type('.file-field input.input', 'C:\\data\\demo.db')
    await page.click('.modal-foot .btn.primary')
    await page.waitForFunction(() => !document.querySelector('.modal'))
    check(savedBody !== null, '保存请求已发出')
    check(savedBody?.file === 'C:\\data\\demo.db', 'payload.file 正确')
    check(savedBody?.host === '' && savedBody?.port === 0 && savedBody?.user === '', '文件型连接不上传 host/port/user')
    check(savedBody?.name === 'demo.db', '连接名默认用文件名')

    console.log('3. MySQL：主机型表单不受影响')
    await clickByText(page, 'button', '新建连接')
    await page.waitForSelector('.driver-grid')
    await clickByText(page, '.driver-card', 'MySQL')
    await page.waitForSelector('.ssh-section')
    await sleep(250)

    const networkLabels = await fieldLabels(page)
    check(networkLabels.includes('主机') && networkLabels.includes('端口'), '主机型显示主机 / 端口')
    check(networkLabels.includes('用户名') && networkLabels.includes('密码'), '主机型显示用户名 / 密码')
    check(networkLabels.includes('默认数据库（可选）'), '主机型显示默认数据库')
    check(!networkLabels.includes('数据库文件'), '主机型不显示数据库文件')
    check((await page.$('.ssh-section')) !== null, '主机型显示 SSH 隧道')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'mysql', '数据库类型下拉是 mysql')
    check((await fieldValue(page, '用户名')) === 'root', 'MySQL 默认用户名仍为 root')
    check((await fieldValue(page, '端口')) === '3306', 'MySQL 默认端口仍为 3306')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-33-driver-form-network.png') })

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    await browser.close()
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过：`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ 驱动表单渲染全部通过，截图在 shots/verify-31 ~ 33')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
