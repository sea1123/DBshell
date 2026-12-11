/**
 * 新建连接：先选数据库类型（0.4.5 改动）自检。
 *
 * 检查点：
 *   1. 点「新建连接」先出现类型选择页（两张驱动卡片 + 图标 + 默认端口）
 *   2. 选 MySQL 进表单，端口/用户名默认 3306 / root；「上一步」能回到类型页
 *   3. 选 PostgreSQL 进表单，端口/用户名默认 5432 / postgres
 *   4. 表单里切回 MySQL，端口自动跟着变回 3306
 *   5. 编辑已有连接不经过类型页（直接进表单）
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口。
 * 编辑态用临时连接（脚本开始/结束时都会清掉），不会动用户的真实连接。
 * 用法：node scripts/verify-connection-picker.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const TEMP_NAME = '__类型选择自检__'

const failures = []
const consoleErrors = []
const DAMENG_INSTALLED = await fetch(`${BASE}/api/meta`)
  .then((response) => response.json())
  .then((meta) => Boolean(meta.drivers.find((driver) => driver.id === 'dameng')?.installed))
  .catch(() => false)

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

/** 按 label 文本找表单字段里的 input/select 值 */
async function fieldValue(page, labelText) {
  return page.evaluate((txt) => {
    const field = [...document.querySelectorAll('.form-grid .field')].find(
      (el) => el.querySelector('label')?.textContent?.trim() === txt,
    )
    const input = field?.querySelector('input, select')
    return input ? input.value : null
  }, labelText)
}

async function modalTitle(page) {
  return page.$eval('.modal-title', (el) => el.textContent?.trim() ?? '')
}

async function modalSubtitle(page) {
  return page.$eval('.modal-head', (el) => el.textContent ?? '')
}

/** 等弹层动画结束再截图，避免截到半透明的过渡帧 */
async function shot(page, name) {
  await sleep(250)
  await page.screenshot({ path: path.join(SHOT_DIR, name) })
}

async function apiList() {
  const response = await fetch(`${BASE}/api/connections`)
  const body = await response.json()
  return body.connections ?? []
}

async function cleanupTemp() {
  for (const conn of await apiList()) {
    if (conn.name === TEMP_NAME) {
      await fetch(`${BASE}/api/connections/${conn.id}`, { method: 'DELETE' })
    }
  }
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await cleanupTemp()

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

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')

    // ---- 1. 新建连接先出类型选择页 ----
    await clickByText(page, 'button', '新建连接')
    await page.waitForSelector('.driver-grid')

    check((await modalTitle(page)) === '新建连接', '标题是「新建连接」')
    check((await modalSubtitle(page)).includes('选择要连接的数据库类型'), '副标题提示选择数据库类型')

    const cards = await page.$$eval('.driver-card', (els) =>
      els.map((el) => ({
        text: el.textContent ?? '',
        icons: el.querySelectorAll('svg').length,
        label: el.getAttribute('aria-label') ?? '',
        disabled: el.disabled,
        badge: el.querySelector('.driver-card-badge')?.textContent ?? '',
      })),
    )
    check(cards.length === 8, `类型卡片数量为 8（实际 ${cards.length}）`)
    check(cards.some((card) => card.text.includes('MariaDB')), '有 MariaDB 卡片')
    check(cards.some((card) => card.text.includes('TiDB')), '有 TiDB 卡片')
    check(cards.some((card) => card.text.includes('SQL Server')), '有 SQL Server 卡片')
    check(cards.some((card) => card.text.includes('Oracle')), '有 Oracle 卡片')
    check(cards.some((card) => card.text.includes('SQLite')), '有 SQLite 卡片')
    const damengCard = cards.find((card) => card.text.includes('达梦'))
    check(Boolean(damengCard), '有达梦卡片')
    check(
      damengCard?.disabled === false,
      '达梦卡片可点（未装时点开手动安装提醒，已装时直接进表单）',
    )
    check(
      DAMENG_INSTALLED || damengCard?.badge.includes('需安装驱动'),
      DAMENG_INSTALLED ? '已装 dmdb 时不再显示「需安装驱动」' : '达梦卡片显示「需安装驱动」',
    )
    if (!DAMENG_INSTALLED) {
      // 版权原因：软件不代下载，点开的是「手动下载」提醒面板
      await clickByText(page, '.driver-card', '达梦')
      await page.waitForSelector('.driver-install')
      const hint = await page.$eval('.driver-install', (el) => el.textContent || '')
      check(hint.includes('因版权限制'), '安装提醒写明「因版权限制」')
      check(hint.includes('安装驱动'), '提供「安装驱动」入口')
      check(hint.includes('npm install dmdb'), '给出 npm 安装命令')
      const panelButtons = await page.$$eval('.driver-install-download', (els) =>
        els.map((el) => el.textContent || ''),
      )
      check(panelButtons.some((text) => text.includes('安装驱动')), '提供一键「安装驱动」按钮')
      check(panelButtons.some((text) => text.includes('选择驱动文件')), '提供「选择驱动文件」按钮')
      await shot(page, 'verify-25-dameng-install-hint.png')

      await clickByText(page, '.driver-install-actions button', '重新检测')
      await sleep(1000)
      const afterCheck = await page.$eval('.driver-install', (el) => el.textContent || '')
      check(afterCheck.includes('还没检测到驱动'), '未装时「重新检测」提示还没检测到')

      await clickByText(page, '.driver-install-actions button', '返回')
      await page.waitForSelector('.driver-grid')
      check(true, '「返回」回到类型页')
    }
    check(cards.some((card) => card.text.includes('MySQL')), '有 MySQL 卡片')
    check(cards.some((card) => card.text.includes('PostgreSQL')), '有 PostgreSQL 卡片')
    check(cards.every((card) => card.icons === 1), '每张卡片都有驱动图标')
    check(cards.some((card) => card.text.includes('3306')), 'MySQL 卡片标注默认端口 3306')
    check(cards.some((card) => card.text.includes('5432')), 'PostgreSQL 卡片标注默认端口 5432')
    check(cards.some((card) => card.text.includes('4000')), 'TiDB 卡片标注默认端口 4000')
    check(cards.some((card) => card.text.includes('1433')), 'SQL Server 卡片标注默认端口 1433')
    check(cards.some((card) => card.text.includes('1521')), 'Oracle 卡片标注默认端口 1521')
    await shot(page, 'verify-20-connection-picker.png')

    // ---- 2. 选 MySQL：进表单，默认值正确 ----
    await clickByText(page, '.driver-card', 'MySQL')
    await page.waitForSelector('.form-grid')

    check((await modalSubtitle(page)).includes('第 2 步'), '进入第 2 步（填写连接信息）')
    check((await modalSubtitle(page)).includes('MySQL'), '表单标题带上已选类型 MySQL')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'mysql', '数据库类型下拉是 mysql')
    check((await fieldValue(page, '端口')) === '3306', 'MySQL 默认端口 3306')
    check((await fieldValue(page, '用户名')) === 'root', 'MySQL 默认用户名 root')
    await shot(page, 'verify-21-connection-form-mysql.png')

    // ---- 3. 上一步回类型页，改选 PostgreSQL ----
    await clickByText(page, '.modal-foot button', '上一步')
    await page.waitForSelector('.driver-grid')
    check(true, '「上一步」回到数据库类型选择页')

    await clickByText(page, '.driver-card', 'PostgreSQL')
    await page.waitForSelector('.form-grid')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'postgres', '数据库类型下拉是 postgres')
    check((await fieldValue(page, '端口')) === '5432', 'PostgreSQL 默认端口 5432')
    check((await fieldValue(page, '用户名')) === 'postgres', 'PostgreSQL 默认用户名 postgres')
    await shot(page, 'verify-22-connection-form-postgres.png')

    // ---- 4. 表单里切换类型，端口跟着变 ----
    await page.select('.form-grid select', 'mysql')
    await sleep(120)
    check((await fieldValue(page, '端口')) === '3306', '表单内切回 MySQL 时端口自动变回 3306')

    // ---- 4.1 SQL Server：默认 1433 / sa ----
    await clickByText(page, '.modal-foot button', '上一步')
    await page.waitForSelector('.driver-grid')
    await clickByText(page, '.driver-card', 'SQL Server')
    await page.waitForSelector('.form-grid')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'mssql', '数据库类型下拉是 mssql')
    check((await fieldValue(page, '端口')) === '1433', 'SQL Server 默认端口 1433')
    check((await fieldValue(page, '用户名')) === 'sa', 'SQL Server 默认用户名 sa')
    check((await modalSubtitle(page)).includes('SQL Server'), '表单标题带上 SQL Server')
    await shot(page, 'verify-24-connection-form-mssql.png')

    // ---- 4.2 Oracle：默认 1521 / system，服务名字段 ----
    await clickByText(page, '.modal-foot button', '上一步')
    await page.waitForSelector('.driver-grid')
    await clickByText(page, '.driver-card', 'Oracle')
    await page.waitForSelector('.form-grid')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'oracle', '数据库类型下拉是 oracle')
    check((await fieldValue(page, '端口')) === '1521', 'Oracle 默认端口 1521')
    check((await fieldValue(page, '用户名')) === 'system', 'Oracle 默认用户名 system')
    check((await fieldValue(page, '服务名 / SID')) === '', 'Oracle 显示服务名 / SID 字段')
    await shot(page, 'verify-25-connection-form-oracle.png')

    await clickByText(page, '.modal-foot button', '取消')
    await page.waitForFunction(() => !document.querySelector('.modal'))

    // ---- 5. 编辑已有连接：不经过类型页 ----
    // 临时连接等前面截图拍完再建，截图里不出现测试数据
    const created = await fetch(`${BASE}/api/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: TEMP_NAME,
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5599,
        user: 'verify',
        password: '',
        database: '',
        ssl: false,
      }),
    })
    if (!created.ok) throw new Error(`创建临时连接失败：HTTP ${created.status}`)
    await page.reload({ waitUntil: 'networkidle0' })
    await page.waitForFunction(
      (name) => [...document.querySelectorAll('.conn-row')].some((el) => (el.textContent || '').includes(name)),
      {},
      TEMP_NAME,
    )

    const moreButton = await page.evaluateHandle((name) => {
      const row = [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name))
      return row?.querySelector('button[title="更多操作"]') ?? null
    }, TEMP_NAME)
    const more = moreButton.asElement()
    if (!more) throw new Error('找不到临时连接的「更多操作」按钮')
    await more.click()
    await page.waitForSelector('.menu')
    await clickByText(page, '.menu-item', '编辑连接')
    await page.waitForSelector('.form-grid')

    check((await modalTitle(page)) === '编辑连接', '编辑连接标题是「编辑连接」')
    check((await page.$('.driver-grid')) === null, '编辑连接不显示类型选择页')
    check((await page.$eval('.form-grid select', (el) => el.value)) === 'postgres', '编辑态沿用连接原本的类型')
    check((await fieldValue(page, '端口')) === '5599', '编辑态沿用连接原本的端口')
    check((await page.$('.modal-foot')) !== null, '编辑态仍有底部按钮')
    check((await page.$$('.modal-foot button')).length >= 2, '编辑态底部按钮齐全')
    const backButtons = await page.$$eval('.modal-foot button', (els) =>
      els.filter((el) => (el.textContent || '').includes('上一步')).length,
    )
    check(backButtons === 0, '编辑态没有「上一步」按钮')
    await shot(page, 'verify-23-connection-edit.png')

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    await browser.close()
    await cleanupTemp()
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过：`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ 新建连接类型选择全部通过，截图在 shots/verify-20 ~ 25')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
