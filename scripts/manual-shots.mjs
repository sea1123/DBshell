/** 为操作手册抓一组当前界面截图 */
import puppeteer from 'puppeteer-core'

const BASE = 'http://127.0.0.1:3001'
const OUT = 'shots/manual'
const fs = await import('node:fs')
fs.mkdirSync(OUT, { recursive: true })

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1.5 },
})
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))

const shot = async (name) => {
  await new Promise((r) => setTimeout(r, 450))
  await page.screenshot({ path: `${OUT}/${name}.png` })
  console.log('  ✓', name)
}

await page.goto(BASE, { waitUntil: 'networkidle2' })
await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="db"]').length > 0, { timeout: 25000 })
await shot('01-主界面')

/* 展开演示库 */
await page.click('.tree-row[data-node="db"][data-name="shop_demo"]')
await page.waitForFunction(
  () => document.querySelectorAll('.tree-row[data-node="category"]').length >= 4,
  { timeout: 20000 },
)
await shot('02-对象树')

/* 表数据视图 */
await page.click('.tree-row[data-node="category"][data-name="tables"]')
await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="table"]').length > 0, { timeout: 20000 })
await page.click('.tree-row[data-node="table"][data-name="products"]')
await page.waitForSelector('.grid tbody tr', { timeout: 20000 })
await shot('03-表数据')

/* 结构视图 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.view-switch button')].find((el) => (el.textContent || '').includes('结构'))
  btn?.click()
})
await new Promise((r) => setTimeout(r, 900))
await shot('04-表结构')

/* 回到数据 + 编辑模式 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.view-switch button')].find((el) => (el.textContent || '').includes('数据'))
  btn?.click()
})
await page.waitForSelector('.grid tbody tr', { timeout: 15000 })
await new Promise((r) => setTimeout(r, 600))
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.result-tools .btn')].find((el) => (el.textContent || '').trim() === '编辑')
  btn?.click()
})
await new Promise((r) => setTimeout(r, 700))
await shot('05-编辑模式')

/* 列排序菜单 */
const headers = await page.$$('.grid thead th.sortable-th')
if (headers.length > 3) {
  await headers[4].click() // price
  await new Promise((r) => setTimeout(r, 400))
  await shot('06-列排序菜单')
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 300))
}

/* 表右键菜单 */
await page.click('.tree-row[data-node="table"][data-name="products"]', { button: 'right' })
await page.waitForSelector('.menu', { timeout: 6000 })
await shot('07-表右键菜单')
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 300))

/* 数据库右键菜单 */
await page.click('.tree-row[data-node="db"][data-name="shop_demo"]', { button: 'right' })
await page.waitForSelector('.menu', { timeout: 6000 })
await shot('08-数据库右键菜单')
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 300))

/* 新建查询 + 跑一个查询 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes('新建查询'))
  btn?.click()
})
await page.waitForSelector('.cm-content', { timeout: 15000 })
await page.select('.editor-toolbar select:nth-of-type(2)', 'shop_demo').catch(() => {})
await page.click('.cm-content')
await page.keyboard.type(
  "SELECT p.code, p.name, p.price, p.stock\nFROM products p\nWHERE p.stock > 10\nORDER BY p.price DESC;",
)
await new Promise((r) => setTimeout(r, 400))
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.editor-toolbar .btn.primary')].find((el) => (el.textContent || '').includes('运行'))
  btn?.click()
})
await page.waitForSelector('.grid tbody tr', { timeout: 25000 })
await shot('09-查询结果')

/* 多语句 + 失败汇总 */
await page.click('.cm-content')
await page.keyboard.down('Control')
await page.keyboard.press('a')
await page.keyboard.up('Control')
await page.keyboard.type(
  [
    'SELECT 1 AS ok_first;',
    'ALTER TABLE not_exists_table MODIFY COLUMN x VARCHAR(80);',
    'SELECT 2 AS ok_second;',
  ].join('\n'),
)
await new Promise((r) => setTimeout(r, 300))
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.editor-toolbar .btn.primary')].find((el) => (el.textContent || '').includes('运行'))
  btn?.click()
})
await page.waitForSelector('.result-tab.failure-tab', { timeout: 25000 })
await page.click('.result-tab.failure-tab')
await new Promise((r) => setTimeout(r, 600))
await shot('10-失败汇总')

/* 用户管理：列表 + 各页签 */
await page.evaluate(() => {
  const btn = document.querySelector('[data-action="open-user-manager"]')
  btn?.click()
})
await page.waitForSelector('.user-table', { timeout: 20000 })
await shot('11-用户管理列表')

await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.modal-foot .btn')].find((el) => (el.textContent || '').includes('新建用户'))
  btn?.click()
})
await page.waitForSelector('.user-tabs', { timeout: 10000 })
await page.type('.user-form .input', 'report_user', { delay: 5 })
await shot('12-用户管理-常规')

for (const [key, name] of [
  ['server', '13-用户管理-服务器权限'],
  ['schema', '14-用户管理-库级权限'],
  ['sql', '15-用户管理-SQL预览'],
]) {
  const tab = await page.$(`.user-tab[data-tab="${key}"]`)
  await tab.click()
  await new Promise((r) => setTimeout(r, 500))
  await shot(name)
}

await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 400))
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 500))

/* 导入导出向导（选表后从菜单打开） */
await page.click('.tree-row[data-node="table"][data-name="products"]', { button: 'right' })
await page.waitForSelector('.menu', { timeout: 6000 })
for (const item of await page.$$('.menu .menu-item')) {
  const text = await item.evaluate((el) => el.textContent || '')
  if (text.includes('导出')) {
    await item.click()
    break
  }
}
await page.waitForSelector('.modal', { timeout: 10000 })
await shot('16-导出向导')
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 500))

/* ==================== 新增功能截图 ==================== */
/* 表的三级结构：展开表 → 分组 → 点「列」 */
await page.click('.tree-row[data-node="table"][data-name="products"]', { button: 'right' }).catch(() => {})
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 300))
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.tree-row[data-node="table"]')].find(
    (el) => el.getAttribute('data-name') === 'products',
  )
  row?.querySelector('.caret')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
})
await page.waitForSelector('[data-node="table-group"]', { timeout: 20000 })
await new Promise((r) => setTimeout(r, 800))
await page.evaluate(() => {
  for (const group of ['columns', 'indexes']) {
    const el = [...document.querySelectorAll('[data-node="table-group"]')].find(
      (g) => g.getAttribute('data-group') === group,
    )
    if (group === 'columns' && !document.querySelector('[data-node="column"]')) {
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
  }
})
await new Promise((r) => setTimeout(r, 900))
await shot('17-表三级结构')

/* 索引设计器：双击索引 */
await page.evaluate(() => {
  const group = [...document.querySelectorAll('[data-node="table-group"]')].find(
    (g) => g.getAttribute('data-group') === 'indexes',
  )
  if (!document.querySelector('[data-node="tree-index"]')) {
    group?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }
})
await new Promise((r) => setTimeout(r, 800))
const indexNode = await page.$('[data-node="tree-index"][data-name="idx_stock_name"]')
if (indexNode) {
  const box = await indexNode.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await page.waitForSelector('.idx-cols-editor', { timeout: 20000 })
  await new Promise((r) => setTimeout(r, 900))
  await shot('18-索引设计器')
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 500))
}

/* 结构页就地改列 */
await page.click('.tree-row[data-node="table"][data-name="products"]')
await page.waitForSelector('.grid tbody tr', { timeout: 20000 })
await page.waitForSelector('.view-switch button', { timeout: 15000 })
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.view-switch button')].find((el) => (el.textContent || '').includes('结构'))
  btn?.click()
})
await page.waitForSelector('[data-struct-column]', { timeout: 20000 })
await new Promise((r) => setTimeout(r, 700))
const priceRow = await page.$('[data-struct-column="price"]')
if (priceRow) {
  const pb = await priceRow.boundingBox()
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await page.waitForSelector('[data-column-name]', { timeout: 15000 })
  await new Promise((r) => setTimeout(r, 800))
  await shot('19-结构页改列')
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 500))
}

/* 编辑模式：时间控件 + 待删除红行 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.view-switch button')].find((el) => (el.textContent || '').includes('数据'))
  btn?.click()
})
await page.waitForSelector('.grid tbody tr', { timeout: 15000 })
await new Promise((r) => setTimeout(r, 600))
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.result-tools .btn')].find((el) => (el.textContent || '').trim() === '编辑')
  btn?.click()
})
await new Promise((r) => setTimeout(r, 700))
/* 双击 created 时间列，弹出日期时间控件 */
const createdCells = await page.$$('.grid tbody tr:first-child td')
if (createdCells.length > 7) {
  const cell = createdCells[7]
  const cb = await cell.boundingBox()
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await new Promise((r) => setTimeout(r, 800))
  await shot('20-时间列控件')
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 400))
}
/* 标记删除一行看红色 */
await page.click('.grid tbody tr:nth-child(2) .rownum')
await new Promise((r) => setTimeout(r, 300))
await page.evaluate(() => {
  const btn = document.querySelector('[data-action="delete-row"]')
  btn?.click()
})
await new Promise((r) => setTimeout(r, 700))
await shot('21-待删除红行')
await page.evaluate(() => {
  const btn = document.querySelector('[data-action="delete-row"]')
  btn?.click()
})
await new Promise((r) => setTimeout(r, 500))

/* 搜索：表与字段区分 + 展开 */
const searchBox = await page.$('.search-input')
if (searchBox) {
  await searchBox.click()
  await page.keyboard.type('price')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('[data-node="search-result"]').length > 0, { timeout: 20000 })
  await new Promise((r) => setTimeout(r, 800))
  await shot('22-搜索结果')
  await page.evaluate(() => {
    document.querySelector('.search-clear')?.click()
  })
  await new Promise((r) => setTimeout(r, 800))
}

/* SQL 历史 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.topbar .btn')].find((el) => (el.textContent || '').includes('SQL 历史'))
  btn?.click()
})
await new Promise((r) => setTimeout(r, 2200))
await shot('23-SQL历史')

/* 操作审计 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.topbar .btn')].find((el) => (el.textContent || '').includes('操作审计'))
  btn?.click()
})
await new Promise((r) => setTimeout(r, 2200))
await shot('24-操作审计')

/* 诊断：慢 SQL / 锁与事务 / binlog / 自动回滚 */
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.topbar .btn')].find((el) => (el.textContent || '').includes('诊断'))
  btn?.click()
})
await new Promise((r) => setTimeout(r, 2600))
await shot('25-诊断-慢SQL')
await page.click('[data-diag-tab="locks"]')
await new Promise((r) => setTimeout(r, 1500))
await shot('26-诊断-锁与事务')
await page.click('[data-diag-tab="binlog"]')
await new Promise((r) => setTimeout(r, 1500))
await shot('27-诊断-binlog')
await page.click('[data-diag-tab="rollback"]')
await new Promise((r) => setTimeout(r, 1500))
await shot('28-自动回滚')

/* 设置 */
await page.evaluate(() => {
  window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' }))
})
await page.waitForSelector('[data-settings-nav]', { timeout: 15000 }).catch(() => {})
await new Promise((r) => setTimeout(r, 1200))
await shot('29-设置')
await page.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 600))
console.log('页面错误:', errors.length ? errors.join(' | ') : '无')
await browser.close()