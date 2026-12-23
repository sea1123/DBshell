/**
 * 能力门控（capabilities）：数据库不支持时，前端入口应禁用而不是等后端报 501。
 *
 * 做法：用请求拦截把 mysql 驱动的 capabilities 改成只剩 query / browse，
 * 其余接口走真实服务；用本机真实 MySQL 连接打开一张表，检查：
 *   - 数据页没有「添加行 / 保存」等编辑按钮，显示「只读」
 *   - 结构页列/索引不能双击修改
 *   - 顶栏用户管理 / 诊断禁用；侧栏按能力不显示的菜单项（新建数据库 / 用户管理 / 删除数据库）
 *     直接不出现，仍显示的能力项（新建表 / 导出 / 设计表 / 清空 / 删除等）保持禁用
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口，且有一个能连通的 MySQL 连接。
 * 用法：node scripts/verify-capability-gating.mjs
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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })

  const meta = await fetch(`${BASE}/api/meta`).then((response) => response.json())
  const patched = {
    drivers: meta.drivers.map((driver) =>
      driver.id === 'mysql' ? { ...driver, capabilities: ['query', 'browse'] } : driver,
    ),
  }

  const { connections } = await fetch(`${BASE}/api/connections`).then((response) => response.json())
  const conn = connections.find((item) => item.driver === 'mysql')
  if (!conn) throw new Error('没有可用的 MySQL 连接')
  const { databases } = await fetch(`${BASE}/api/connections/${conn.id}/databases`).then((response) => response.json())
  const database = databases.find((item) => item.name === 'cloud') || databases.find((item) => !item.system)
  if (!database) throw new Error('没有可用的数据库')
  const { tables } = await fetch(
    `${BASE}/api/connections/${conn.id}/tables?database=${encodeURIComponent(database.name)}`,
  ).then((response) => response.json())
  const table = tables.find((item) => item.type !== 'view') || tables[0]
  if (!table) throw new Error(`数据库 ${database.name} 里没有表`)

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

    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.method() === 'GET' && request.url().endsWith('/api/meta')) {
        request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(patched) })
        return
      }
      request.continue()
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')
    await sleep(300)

    // 激活真实连接
    const connRow = await page.evaluateHandle((name) => {
      return [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name)) ?? null
    }, conn.name)
    await connRow.asElement().click()

    console.log('1. 顶栏入口')
    await page.waitForFunction(() => document.querySelector('[data-action="open-user-manager"]')?.disabled === true)
    check(true, '用户管理按钮被禁用')
    check(await page.$eval('[data-action="open-diagnose"]', (el) => el.disabled), '诊断按钮被禁用')

    // 展开数据库 → 展开「表」分类，打开一张真实表
    await page.waitForSelector(`[data-node="db"][data-name="${database.name}"]`, { timeout: 20000 })
    await page.click(`[data-node="db"][data-name="${database.name}"]`)
    await page.waitForSelector('[data-node="category"][data-name="tables"]', { timeout: 20000 })
    await page.click('[data-node="category"][data-name="tables"]')
    await page.waitForSelector(`[data-node="table"][data-name="${table.name}"]`, { timeout: 20000 })
    await page.click(`[data-node="table"][data-name="${table.name}"]`)
    await page.waitForSelector('.view-tab', { timeout: 20000 })
    await page.waitForFunction(() => document.body.textContent?.includes('只读'), { timeout: 20000 })
    await sleep(300)

    console.log('2. 数据页：只读')
    check((await page.$('[data-action="add-row"]')) === null, '没有「添加行」按钮')
    check((await page.$('[data-action="save-edits"]')) === null, '没有「保存」按钮')
    check((await page.$('[data-action="delete-row"]')) === null, '没有「删除行」按钮')
    const readonly = await page.$$eval('.result-info', (els) =>
      els.map((el) => ({ text: el.textContent || '', title: el.title || '' })),
    )
    const readonlyBadge = readonly.find((item) => item.text.includes('只读'))
    check(Boolean(readonlyBadge), '显示「只读」标记')
    check(readonlyBadge?.title === '当前数据库类型暂不支持编辑数据', '只读原因写明是不支持编辑数据')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-34-capability-data.png') })

    console.log('3. 结构页：只读')
    const structureTab = await page.evaluateHandle(() =>
      [...document.querySelectorAll('.view-tab')].find((el) => (el.textContent || '').includes('结构')) ?? null,
    )
    await structureTab.asElement().click()
    await page.waitForSelector('.struct-col-row', { timeout: 20000 })
    await sleep(300)
    const columnTitle = await page.$eval('.struct-col-row', (el) => el.getAttribute('title') || '')
    check(columnTitle.includes('暂不支持修改结构'), '列行提示暂不支持修改结构')
    const indexTitles = await page.$$eval('[data-struct-index]', (els) => els.map((el) => el.getAttribute('title') || ''))
    check(indexTitles.length === 0 || indexTitles.every((title) => title.includes('暂不支持修改索引')), '索引行提示暂不支持修改索引')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-35-capability-structure.png') })

    console.log('4. 侧栏菜单')
    const connMore = await page.evaluateHandle((name) => {
      const row = [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(name))
      return row?.querySelector('button[title="更多操作"]') ?? null
    }, conn.name)
    await connMore.asElement().click()
    await page.waitForSelector('.menu')
    const menuDisabled = async (text) =>
      page.evaluate((label) => {
        const item = [...document.querySelectorAll('.menu-item')].find((el) => (el.textContent || '').includes(label))
        return item ? item.disabled : null
      }, text)
    const menuHas = async (text) =>
      page.evaluate((label) => {
        return [...document.querySelectorAll('.menu-item')].some((el) => (el.textContent || '').includes(label))
      }, text)
    check(!(await menuHas('新建数据库')), '连接菜单不显示「新建数据库」（能力被裁掉时隐藏）')
    check(!(await menuHas('用户管理')), '连接菜单不显示「用户管理」（能力被裁掉时隐藏）')
    check(await menuDisabled('刷新库列表') === false, '连接菜单仍保留并启用「刷新库列表」')
    await page.keyboard.press('Escape')

    await page.click(`[data-node="db"][data-name="${database.name}"]`, { button: 'right' })
    await page.waitForSelector('.menu')
    check(await menuDisabled('新建表'), '数据库菜单「新建表」禁用')
    check(!(await menuHas('新建数据库')), '数据库菜单不显示「新建数据库」')
    check(!(await menuHas('删除数据库')), '数据库菜单不显示「删除数据库」')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-36-capability-menus.png') })
    await page.keyboard.press('Escape')

    await page.click(`[data-node="table"][data-name="${table.name}"]`, { button: 'right' })
    await page.waitForSelector('.menu')
    check(await menuDisabled('设计表'), '表菜单「设计表」禁用')
    check(await menuDisabled('清空表'), '表菜单「清空表」禁用')
    check(await menuDisabled('删除表'), '表菜单「删除表」禁用')
    check(await menuDisabled('导出数据'), '表菜单「导出数据」禁用')
    const disabledTip = await page.evaluate(() => {
      const item = [...document.querySelectorAll('.menu-item')].find((el) => (el.textContent || '').includes('设计表'))
      return item?.title || ''
    })
    check(disabledTip.includes('暂不支持'), `禁用的菜单项有悬停说明（${disabledTip}）`)
    await page.keyboard.press('Escape')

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
    console.log('✅ 能力门控全部通过，截图在 shots/verify-34 ~ 36')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
