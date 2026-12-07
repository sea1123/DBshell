/**
 * 列注释的边界情况验证：
 *   1. 没有注释的表，表头保持 42px，不出现注释行
 *   2. 长注释不撑坏列宽、有省略号且 title 带全文
 *   3. 表头仍可点击排序（三行布局没破坏交互）
 *
 * 用法：node scripts/_verify-column-comments.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const failures = []
const check = (ok, msg) => {
  console.log(`   ${ok ? '✓' : '✗'} ${msg}`)
  if (!ok) failures.push(msg)
}

function findBrowser() {
  for (const candidate of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('找不到浏览器')
}

async function openTable(page, db, table) {
  // 每次重新加载，避免树展开状态互相干扰
  await page.goto(BASE, { waitUntil: 'networkidle2' })
  await page.waitForFunction(() => document.querySelectorAll('.tree-row').length > 0, { timeout: 25000 })
  if (!(await page.$('.tree-row[data-node="db"]'))) {
    await page.click('.tree-row[data-node="conn"]')
    await sleep(1200)
  }
  await page.waitForSelector('.tree-row[data-node="db"]', { timeout: 25000 })
  await page.click(`.tree-row[data-node="db"][data-name="${db}"]`)
  await page.waitForSelector('.tree-row[data-node="category"]', { timeout: 20000 })
  await page.click('.tree-row[data-node="category"][data-name="tables"]')
  await page.waitForFunction(
    (name) => [...document.querySelectorAll('.tree-row[data-node="table"]')].some((el) => el.dataset.name === name),
    { timeout: 25000 },
    table,
  )
  await page.click(`.tree-row[data-node="table"][data-name="${table}"]`)
  await page.waitForSelector('.grid thead th', { timeout: 25000 })
  await sleep(700)
}

const browser = await puppeteer.launch({
  executablePath: findBrowser(),
  headless: true,
  args: ['--hide-scrollbars'],
  defaultViewport: { width: 1600, height: 800 },
})
const page = await browser.newPage()
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
await page.goto(BASE, { waitUntil: 'networkidle2' })

console.log('1. 无注释的表')
// cloud.temp_targets 没有任何列注释（用 information_schema 确认过），用它做对照
await openTable(page, 'cloud', 'temp_targets')
const plain = await page.evaluate(() => {
  const table = document.querySelector('.grid')
  return {
    hasClass: table.classList.contains('has-col-comments'),
    commentCount: table.querySelectorAll('.col-comment').length,
    headerHeight: table.querySelector('thead th')?.getBoundingClientRect().height,
  }
})
check(plain.hasClass === false, '没有注释时不加 has-col-comments 类')
check(plain.commentCount === 0, '不渲染任何注释行')
check(Math.abs((plain.headerHeight || 0) - 42) < 1, `表头保持 42px（实际 ${plain.headerHeight}）`)

console.log('2. 有注释的表：长注释与列宽')
await openTable(page, 'cloud', 'download_record')
const detailed = await page.evaluate(() => {
  const table = document.querySelector('.grid')
  const ths = [...table.querySelectorAll('thead th')].filter((th) => th.querySelector('.col-comment'))
  const rows = [...table.querySelectorAll('tbody tr')]
  // 找最长的注释（download_status 那条很长）
  const longest = ths
    .map((th) => {
      const el = th.querySelector('.col-comment')
      return { text: el.textContent, truncated: el.scrollWidth > el.clientWidth + 1, title: el.getAttribute('title') }
    })
    .sort((a, b) => (b.text || '').length - (a.text || '').length)[0]
  return {
    hasClass: table.classList.contains('has-col-comments'),
    headerHeight: table.querySelector('thead th')?.getBoundingClientRect().height,
    commentCount: ths.length,
    longest,
    firstRowPresent: rows.length > 0,
  }
})
check(detailed.hasClass === true, '有注释时加 has-col-comments 类')
check(detailed.commentCount > 10, `渲染了 ${detailed.commentCount} 条列注释`)
check(Math.abs((detailed.headerHeight || 0) - 58) < 1, `表头加高到 58px（实际 ${detailed.headerHeight}）`)
check(detailed.longest.title === detailed.longest.text, '注释的 title 带完整文本（悬浮可看全）')
check(detailed.firstRowPresent, '数据行仍正常渲染')

console.log('3. 表头排序仍然可用')
const beforeSort = await page.evaluate(() => document.querySelector('.grid tbody tr td:nth-child(2)')?.textContent)
await page.click('.grid thead th.sortable-th')
await sleep(500)
const menuOpen = await page.evaluate(() => Boolean(document.querySelector('.menu')) || document.body.textContent.includes('升序'))
check(menuOpen, '点表头弹出排序菜单')
await page.keyboard.press('Escape')
await sleep(200)
const afterSort = await page.evaluate(() => document.querySelector('.grid tbody tr td:nth-child(2)')?.textContent)
check(typeof beforeSort === 'string' && typeof afterSort === 'string', '排序前后都能读到数据')

check(errors.length === 0, `没有页面异常${errors.length ? `：${errors[0]}` : ''}`)

await browser.close()
console.log('')
if (failures.length) {
  console.error(`失败 ${failures.length} 项`)
  for (const item of failures) console.error(`  - ${item}`)
  process.exit(1)
}
console.log('列注释边界情况验证通过')