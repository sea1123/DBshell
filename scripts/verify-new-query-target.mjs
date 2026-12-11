/**
 * 新建查询跟随侧栏选中连接（0.5.0 修复）。
 * 场景：当前激活标签是 A 连接，侧栏选中 B 连接的库 → 点「新建查询」应创建 B 的标签。
 *
 * 用法：先 build + 起服务，再 BASE_URL=http://127.0.0.1:3011 node scripts/verify-new-query-target.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3011'
const SHOT_DIR = path.resolve('shots')
const failures = []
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

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

async function clickConn(page, keyword) {
  await page.evaluate((kw) => {
    const row = [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(kw))
    row?.click()
  }, keyword)
}

async function waitDbRow(page, keyword, timeout = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const ready = await page.evaluate((kw) => {
      const row = [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(kw))
      return Boolean(row?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]'))
    }, keyword)
    if (ready) return true
    await sleep(250)
  }
  return false
}

async function clickFirstDb(page, keyword) {
  return page.evaluate((kw) => {
    const row = [...document.querySelectorAll('.conn-row')].find((el) => (el.textContent || '').includes(kw))
    const db = row?.closest('.tree-section')?.querySelector('.tree-row[data-node="db"]')
    if (!db) return null
    const name = db.getAttribute('data-name')
    db.click()
    return name
  }, keyword)
}

async function clickNewQuery(page) {
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((el) =>
      (el.textContent || '').includes('新建查询'),
    )
    button?.click()
  })
}

async function currentConn(page) {
  return page.evaluate(() => {
    const select = document.querySelector('.editor-toolbar select')
    return select ? (select.selectedOptions?.[0]?.textContent || '').trim() : ''
  })
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  const consoleErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  try {
    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')

    console.log('1. 选 MySQL 的库 → 新建查询')
    await clickConn(page, 'MySQL')
    await waitDbRow(page, 'MySQL')
    const mysqlDb = await clickFirstDb(page, 'MySQL')
    check(Boolean(mysqlDb), `选中 MySQL 的库（${mysqlDb || '没找到'}）`)
    await sleep(300)
    await clickNewQuery(page)
    await page.waitForSelector('.editor-toolbar select')
    const conn1 = await currentConn(page)
    check(conn1.includes('MySQL'), `新建查询用 MySQL（实际：${conn1 || '空'}）`)

    console.log('2. 选达梦的库 → 新建查询（之前的 bug 点）')
    await clickConn(page, '5236')
    await waitDbRow(page, '5236')
    const dmDb = await clickFirstDb(page, '5236')
    check(Boolean(dmDb), `选中达梦的库（${dmDb || '没找到'}）`)
    await sleep(300)
    await clickNewQuery(page)
    await sleep(400)
    const conn2 = await currentConn(page)
    check(conn2.includes('DM'), `新建查询改用达梦（实际：${conn2 || '空'}）`)

    const shot = await page.screenshot({ encoding: 'base64' })
    fs.writeFileSync(path.join(SHOT_DIR, 'verify-39-new-query-target.png'), Buffer.from(shot, 'base64'))
    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? '：' + consoleErrors[0] : ''}`)
  } finally {
    await browser.close()
  }

  console.log('')
  if (failures.length) {
    console.log(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 新建查询会跟随侧栏选中的连接，截图 shots/verify-39-new-query-target.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
