/**
 * 界面冒烟测试：用本机 Chrome/Edge 无头跑一遍主要操作，并截图到 shots/。
 *   node scripts/ui-smoke.mjs
 * 前置：npm run build 后，node server/index.js 运行在 3001 端口；
 *       配置里最好有一个能连通的连接（没有则只验证空状态与弹窗）。
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')

function findBrowser() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('找不到浏览器，可设置 CHROME_PATH 环境变量')
}

const failures = []
const consoleErrors = []
/** 脚本里被自动确认的 confirm 文案，仅用于日志 */
const dialogs = []

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })
  const page = await browser.newPage()

  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
  // 危险操作有 window.confirm，脚本里一律确认，否则会卡住点击
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message())
    await dialog.accept()
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
  })

  const shot = async (name) => {
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) })
    console.log(`  截图 → shots/${name}.png`)
  }

  const selectAllInEditor = async () => {
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
  }

  const runQuery = async () => {
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
  }

  /**
   * 真实双击。Puppeteer 的 mouse.click({clickCount: 2}) 只发一次 down/up，
   * Chrome 不会合成 dblclick，所以要发两轮点击（第二轮带 clickCount: 2）。
   */
  const waitCellInput = async (timeout = 8000) => {
    await page.waitForFunction(() => document.querySelectorAll('.cell-input').length > 0, { timeout })
  }

  /**
   * 真实双击。Puppeteer 的 mouse.click({clickCount: 2}) 只发一次 down/up，
   * Chrome 不会合成 dblclick，所以要发两轮点击（第二轮带 clickCount: 2）。
   */
  const doubleClickAt = async (handle) => {
    const box = await handle.boundingBox()
    if (!box) throw new Error('元素不可见，无法双击')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
  }

  const clickByText = async (selector, text) => {
    const handle = await page.evaluateHandle(
      (sel, txt) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(txt)) ?? null,
      selector,
      text,
    )
    const element = handle.asElement()
    if (!element) throw new Error(`找不到文本包含「${text}」的 ${selector}`)
    await element.click()
  }

  try {
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    console.log('1. 应用已加载')
    await shot('01-启动')

    // 侧栏拖拽：改宽度必须真的生效
    const widthBefore = await page.$eval('.sidebar', (el) => el.clientWidth)
    const splitterBox = await (await page.$('.splitter')).boundingBox()
    if (splitterBox) {
      const midY = splitterBox.y + 200
      await page.mouse.move(splitterBox.x + splitterBox.width / 2, midY)
      await page.mouse.down()
      await page.mouse.move(splitterBox.x + splitterBox.width / 2 + 60, midY, { steps: 6 })
      await page.mouse.up()
      const widthAfter = await page.$eval('.sidebar', (el) => el.clientWidth)
      console.log(`1b. 侧栏拖拽: ${widthBefore}px → ${widthAfter}px`)
      if (widthAfter < widthBefore + 40) throw new Error('侧栏拖拽没有生效')
      await page.mouse.move(splitterBox.x + splitterBox.width / 2 + 60, midY)
      await page.mouse.down()
      await page.mouse.move(splitterBox.x + splitterBox.width / 2, midY, { steps: 6 })
      await page.mouse.up()
    }

    const hasConnection = await page.$('.conn-row')
    if (!hasConnection) {
      console.log('   （没有配置连接，只验证空状态）')
      await clickByText('.btn', '新建连接')
      await page.waitForSelector('.modal', { timeout: 5000 })
      await shot('02-新建连接弹窗')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })
      console.log('2. 连接弹窗可打开/关闭')
    } else {
      await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="db"]').length > 0, { timeout: 20000 })
      console.log('2. 库列表已加载:', await page.$$eval('.tree-row[data-node="db"]', (els) => els.slice(0, 6).map((e) => e.dataset.name)))

      const targetDb = await page.$$eval('.tree-row[data-node="db"]', (els) => {
        const names = els.map((e) => e.dataset.name || '')
        const system = ['information_schema', 'performance_schema', 'mysql', 'sys', 'postgres']
        return names.includes('dbshell_smoke_test') ? 'dbshell_smoke_test' : names.find((n) => !system.includes(n)) || ''
      })
      if (!targetDb) throw new Error('没有可展开的用户数据库')
      await page.click(`.tree-row[data-node="db"][data-name="${targetDb}"]`)
      await page.waitForSelector('.tree-row[data-node="category"]', { timeout: 20000 })
      const categories = await page.$$eval('.tree-row[data-node="category"]', (els) =>
        els.map((el) => `${el.dataset.name}:${el.querySelector('.tree-badge')?.textContent ?? '?'}`),
      )
      console.log(`3. 已展开数据库 ${targetDb}，分类: ${categories.join(' / ')}`)

      await page.click('.tree-row[data-node="category"][data-name="tables"]')
      await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="table"]').length > 0, { timeout: 20000 })
      console.log('   表数量:', await page.$$eval('.tree-row[data-node="table"]', (els) => els.length))

      // 展开视图、函数、触发器分类，确认四类对象都能列出来
      for (const kind of ['views', 'routines', 'triggers']) {
        await page.click(`.tree-row[data-node="category"][data-name="${kind}"]`)
        await new Promise((r) => setTimeout(r, 700))
      }
      const routineCount = await page.$$eval('.tree-row[data-node="routine"]', (els) => els.length)
      const triggerRows = await page.$$eval('.tree-row[data-node="trigger"]', (els) =>
        els.map((el) => `${el.dataset.name}[${(el.querySelector('.tree-meta')?.textContent ?? '').trim()}]`),
      )
      const treeText = await page.$$eval('.tree-row', (els) =>
        els.slice(0, 24).map((el) => `${'·'.repeat(0)}${el.dataset.node}:${el.dataset.name ?? ''}=${(el.querySelector('.tree-meta')?.textContent ?? '').trim()}`),
      )
      console.log('   函数/存储过程节点:', routineCount)
      console.log('   触发器节点:', triggerRows.join(' / ') || '（无）')
      console.log('   树内容抽样:', treeText.slice(0, 12).join(' | '))
      await shot('02-库与表')

      const tableNames = await page.$$eval('.tree-row[data-node="table"]', (els) => els.map((el) => el.dataset.name || ''))
      const firstTable = tableNames.includes('products') ? 'products' : tableNames[0]
      await page.click(`.tree-row[data-node="table"][data-name="${firstTable}"]`)
      console.log(`4. 点击表 ${firstTable}`)
      await page.waitForSelector('.grid thead th', { timeout: 25000 })
      const gridBox = await page.$eval('.grid-wrap', (el) => ({ w: el.clientWidth, h: el.clientHeight }))
      const renderedRows = await page.$$eval('.grid tbody tr', (rows) => rows.length)
      const headerNames = await page.$$eval('.grid thead th .th-inner > span:first-child', (els) => els.map((e) => e.textContent))
      const headerTypes = await page.$$eval('.grid thead th .col-type', (els) => els.map((e) => e.textContent))
      console.log(`   结果区尺寸: ${gridBox.w}x${gridBox.h}，可见行节点: ${renderedRows}`)
      console.log(`   表头: ${headerNames.map((n, i) => `${n}(${headerTypes[i]})`).join(' | ')}`)
      if (gridBox.h < 50) throw new Error('结果区高度异常（表格没撑开）')
      await shot('03-表数据')

      // ---- 结构页（表属性 + 列 + 索引）----
      const viewTabs = await page.$$eval('.view-tab', (els) => els.map((el) => el.textContent?.trim()))
      console.log(`4a. 表视图切换: ${viewTabs.join(' / ')}`)
      await clickByText('.view-tab', '结构')
      await page.waitForSelector('.structure-panel .struct-table', { timeout: 20000 })
      const structInfo = await page.evaluate(() => ({
        kv: document.querySelectorAll('.structure-panel .kv').length,
        tables: document.querySelectorAll('.structure-panel .struct-table').length,
        columns: document.querySelectorAll('.structure-panel .struct-table tbody tr').length,
      }))
      console.log(`    结构页: 属性 ${structInfo.kv} 条, 表格 ${structInfo.tables} 个, 行 ${structInfo.columns}`)
      if (structInfo.tables < 2) throw new Error('结构页没有渲染列/索引表')
      await shot('03c-表结构')
      await clickByText('.view-tab', '数据')
      await page.waitForSelector('.grid', { timeout: 20000 })

      // 展开字段，确认类型与 PK 标记
      const caret = await page.$(`.tree-row[data-node="table"][data-name="${firstTable}"] .caret`)
      if (caret) {
        await caret.click()
        // 表展开后先是分组（列/索引/…），要再点「列」才看到字段
        await page.waitForSelector('[data-node="table-group"]', { timeout: 20000 })
        await new Promise((r) => setTimeout(r, 600))
        const groupsShown = await page.$$eval('[data-node="table-group"]', (els) =>
          els.map((el) => el.getAttribute('data-group')),
        )
        console.log(`   表的分组: ${groupsShown.join(', ')}`)
        await page.evaluate(() => {
          const group = [...document.querySelectorAll('[data-node="table-group"]')].find(
            (el) => el.getAttribute('data-group') === 'columns',
          )
          group?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        })
        await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-node="column"]').length > 0, { timeout: 15000 })
        const columnRows = await page.$$eval('.tree-row[data-node="column"]', (els) =>
          els.map((el) => `${el.dataset.name}:${(el.querySelector('.tree-meta')?.textContent ?? '').trim()}${el.querySelector('.tree-badge') ? '[' + el.querySelector('.tree-badge').textContent + ']' : ''}`),
        )
        console.log(`   字段(${columnRows.length}): ${columnRows.join(' / ')}`)
        await shot('03b-字段列表')

        // 列注释也要显示，且不能把列名挤到截断
        const commentCheck = await page.$$eval('.tree-row[data-node="column"]', (els) => ({
          total: els.length,
          withComment: els.filter((el) => el.querySelector('.tree-comment')).length,
          truncated: els
            .map((el) => el.querySelector('.tree-label'))
            .filter((label) => label && label.scrollWidth > label.clientWidth + 1)
            .map((label) => label.textContent),
        }))
        console.log(
          `   列注释: ${commentCheck.withComment}/${commentCheck.total} 条有注释；` +
            `列名被截断: ${commentCheck.truncated.length ? commentCheck.truncated.join(', ') : '无'}`,
        )
        if (commentCheck.withComment === 0) throw new Error('列注释没有显示')
        if (commentCheck.truncated.length) throw new Error(`列名被注释挤断了：${commentCheck.truncated.join(', ')}`)
      }

      // ---- 单元格编辑（仅当打开的是带主键的 products 表）----
      if (firstTable === 'products') {
        const editButton = await page.$$eval('.result-tools .btn', (els) =>
          els.map((el) => el.textContent?.trim() || ''),
        )
        console.log(`4b. 结果工具栏: ${editButton.join(' / ')}`)
        if (!editButton.some((text) => text.startsWith('编辑'))) {
          throw new Error('可编辑结果没有出现「编辑」按钮')
        }
        await clickByText('.result-tools .btn', '编辑')
        await page.waitForSelector('.notice-bar.info', { timeout: 5000 })

        const readCell = async (rowIndex, tdIndex) => {
          const rows = await page.$$('.grid tbody tr')
          const tds = await rows[rowIndex].$$('td')
          return (await tds[tdIndex].evaluate((el) => el.textContent || '')).trim()
        }

        const before = await readCell(0, 4)
        // 每次换一个不同的值，避免「写了个一样的值」也算通过
        const nextPrice = before === '321.00' ? '123.45' : '321.00'
        // 双击 price 列（0 是行号列，1=id 2=code 3=name 4=price）
        const rowHandles = await page.$$('.grid tbody tr')
        const tds = await rowHandles[0].$$('td')
        await doubleClickAt(tds[4])
        await waitCellInput()
        await page.click('.cell-input')
        await page.keyboard.down('Control')
        await page.keyboard.press('a')
        await page.keyboard.up('Control')
        await page.keyboard.type(nextPrice)
        const typed = await page.$eval('.cell-input', (el) => el.value)
        console.log(`   输入框内容: ${typed}`)
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
        const after = await readCell(0, 4)
        console.log(`5. 单元格编辑: price ${before} → ${after}`)
        if (after !== nextPrice) throw new Error(`单元格没更新：期望 ${nextPrice}，实际 ${after}`)

        // ---- 空值规则：可空列留空 → NULL ----
        {
          const tds2 = await (await page.$$('.grid tbody tr'))[0].$$('td')
          await doubleClickAt(tds2[6]) // note 列（可空）
          await waitCellInput()
          await page.click('.cell-input')
          await page.keyboard.down('Control')
          await page.keyboard.press('a')
          await page.keyboard.up('Control')
          await page.keyboard.press('Backspace')
          await page.keyboard.press('Enter')
          await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
          const nullCell = await readCell(0, 6)
          console.log(`5b. 可空列清空: "${nullCell}"`)
          if (nullCell !== 'NULL') throw new Error(`可空列清空后应是 NULL，实际 "${nullCell}"`)
        }

        // ---- 复制：只复制选中的行 ----
        {
          await page.click('.grid tbody tr:nth-child(2) .rownum')
          await new Promise((r) => setTimeout(r, 300))
          const picked = await page.$$eval('.row-selected', (els) => els.length)
          if (picked !== 1) throw new Error('行选择失败')
          const toolButtons = await page.$$('.result-tools .btn')
          for (const button of toolButtons) {
            const text = await button.evaluate((el) => el.textContent || '')
            if (text.includes('复制')) {
              await button.click()
              break
            }
          }
          await new Promise((r) => setTimeout(r, 600))
          const toastText = await page
            .$eval('.toast, .toast-item', (el) => el.textContent || '')
            .catch(() => '')
          console.log(`5c. 复制选中行提示: ${toastText.trim()}`)
          if (!toastText.includes('选中的 1 行')) throw new Error('复制没有只复制选中行')
          // 取消选择，避免影响后续
          await page.click('.grid tbody tr:nth-child(2) .rownum')
          await new Promise((r) => setTimeout(r, 200))
        }

        // ---- 新增行可选中并移除 ----
        {
          const addButton = await page.$('[data-action="add-row"]')
          await addButton.click()
          await new Promise((r) => setTimeout(r, 400))
          await addButton.click()
          await new Promise((r) => setTimeout(r, 500))

          // 新增行的时间列要自动填当前时间（products 没有时间列，这里只断言不崩）
          const insertValues = await page.$$eval('.row-pending-insert td', (els) =>
            els.map((el) => (el.textContent || '').trim()),
          )
          const prefilledDates = insertValues.filter((text) => /\d{4}-\d{2}-\d{2}/.test(text)).length
          console.log(`     新增行里的时间值: ${prefilledDates} 个`)

          const inserted = await page.$$eval('.row-pending-insert', (els) => els.length)
          const rowCount = await page.$$eval('.grid tbody tr', (els) => els.length)
          const lastRownum = await page.$(`.grid tbody tr:nth-child(${rowCount}) .rownum`)
          await lastRownum.click()
          await new Promise((r) => setTimeout(r, 300))
          const delText = await page.$eval('[data-action="delete-row"]', (el) => el.textContent.trim())
          console.log(`5d. 新增 ${inserted} 行，选中后按钮: ${delText}`)
          if (!delText.includes('移除')) throw new Error('新增行选中后应显示「移除」')
          await page.click('[data-action="delete-row"]')
          await new Promise((r) => setTimeout(r, 700))
          const left = await page.$$eval('.row-pending-insert', (els) => els.length)
          console.log(`    移除后剩余新增行: ${left}`)
          if (left !== inserted - 1) throw new Error('新增行没有按预期移除')
          // 清掉剩下那一行
          const remainCount = await page.$$eval('.grid tbody tr', (els) => els.length)
          await (await page.$(`.grid tbody tr:nth-child(${remainCount}) .rownum`)).click()
          await new Promise((r) => setTimeout(r, 300))
          await page.click('[data-action="delete-row"]')
          await new Promise((r) => setTimeout(r, 600))
          if ((await page.$$eval('.row-pending-insert', (els) => els.length)) !== 0) {
            throw new Error('还有新增行没清掉')
          }
        }

        // ---- 待删除行：半透明红 + 保存后真删 ----
        {
          const countBefore = Number(
            await page.evaluate(() => document.querySelectorAll('.grid tbody tr').length),
          )
          await page.click('.grid tbody tr:nth-child(2) .rownum')
          await new Promise((r) => setTimeout(r, 300))
          await page.click('[data-action="delete-row"]')
          await new Promise((r) => setTimeout(r, 600))
          const style = await page.evaluate(() => {
            const td = document.querySelector('.row-pending-delete td')
            if (!td) return null
            const computed = getComputedStyle(td)
            return { bg: computed.backgroundColor, strike: computed.textDecorationLine }
          })
          console.log(`5e. 待删除行样式: ${JSON.stringify(style)}`)
          if (!style) throw new Error('没有待删除标记')
          if (!style.bg.includes('214, 69, 69')) throw new Error(`待删除行不是半透明红：${style.bg}`)
          if (style.strike !== 'line-through') throw new Error('待删除行没有删除线')
          await shot('05e-待删除半透明红')
          // 撤销标记，别影响后面的用例
          await page.click('[data-action="delete-row"]')
          await new Promise((r) => setTimeout(r, 500))
          const cleared = await page.$$eval('.row-pending-delete', (els) => els.length)
          console.log(`    取消标记后: ${cleared}`)
          if (cleared !== 0) throw new Error('取消删除标记没生效')
          void countBefore
        }

        // 前面的用例留下了暂存修改，这里撤销掉，让后续断言从干净状态开始
        {
          const discard = await page.$('.result-tools .btn[data-action="discard-edits"]')
          if (discard) {
            await discard.click()
            await new Promise((r) => setTimeout(r, 600))
          }
          const leftPending = await page.$$eval('.pending-cell', (els) => els.length)
          console.log(`5f. 撤销后残留暂存: ${leftPending}`)
        }

        // 重新改一次 price，让后续用例拿到「恰好 1 处暂存」的状态
        {
          const tds3 = await (await page.$$('.grid tbody tr'))[0].$$('td')
          await doubleClickAt(tds3[4])
          await waitCellInput()
          await page.click('.cell-input')
          await page.keyboard.down('Control')
          await page.keyboard.press('a')
          await page.keyboard.up('Control')
          await page.keyboard.type(nextPrice)
          await page.keyboard.press('Enter')
          await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
          const staged = await page.$$eval('.pending-cell', (els) => els.length)
          console.log(`5g. 重新暂存 price 后高亮: ${staged}`)
        }

        // 关键：改完还没保存，数据库里必须仍是旧值
        const readDbPrice = async () => {
          const res = await fetch(`${BASE}/api/query`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id,
              database: targetDb,
              sql: 'SELECT price FROM products ORDER BY id LIMIT 1;',
            }),
          })
          const json = await res.json()
          return String(json.statements[0].rows[0][0])
        }
        const dbBefore = await readDbPrice()
        console.log(`   未点保存时数据库里的 price: ${dbBefore}`)
        if (dbBefore === nextPrice) throw new Error('还没点保存就落库了')

        // 暂存的高亮与计数
        const pendingCells = await page.$$eval('.pending-cell', (els) => els.length)
        const saveLabel = await page.$eval('.result-tools .btn[data-action="save-edits"]', (el) =>
          (el.textContent || '').trim(),
        )
        console.log(`   暂存: 高亮 ${pendingCells} 格，按钮「${saveLabel}」`)
        if (!pendingCells) throw new Error('暂存修改没有高亮')
        if (!saveLabel.includes('(1)')) throw new Error(`保存按钮没有显示待保存数量：${saveLabel}`)
        await shot('04a-未保存的修改')

        // 点保存 → 才真正落库
        await page.click('.result-tools .btn[data-action="save-edits"]')
        await page.waitForFunction(
          () => [...document.querySelectorAll('.toast-body')].some((el) => (el.textContent || '').includes('已保存')),
          { timeout: 20000 },
        )
        await new Promise((r) => setTimeout(r, 400))
        const dbAfter = await readDbPrice()
        console.log(`   保存后数据库里的 price: ${dbAfter}`)
        if (dbAfter !== nextPrice) throw new Error(`保存后数据库没更新：${dbAfter}`)
        const leftPending = await page.$$eval('.pending-cell', (els) => els.length)
        if (leftPending) throw new Error('保存后还有未清除的高亮')

        // 写回后不该退出编辑模式（否则第二次双击会变成「查看值」）
        const toolLabel = await page.$$eval('.result-tools .btn', (els) => els.map((el) => el.textContent?.trim() || ''))
        if (!toolLabel.some((text) => text.startsWith('编辑中'))) {
          throw new Error(`写回后编辑模式被重置了：${toolLabel.join('/')}`)
        }
        await shot('04-编辑单元格')

        // 置 NULL：note 列（同样是暂存，和 price 一起保存）
        const rowHandles2 = await page.$$('.grid tbody tr')
        const tds2 = await rowHandles2[0].$$('td')
        await doubleClickAt(tds2[6])
        await waitCellInput()
        await page.click('.cell-null-btn')
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
        const noteCell = await readCell(0, 6)
        console.log(`   置 NULL: note = ${noteCell}`)
        if (noteCell !== 'NULL') throw new Error(`NULL 没暂存进去：${noteCell}`)

        // 两处修改一起保存（price 已在上一步存过，这里只剩 NULL 这一处）
        await page.click('.result-tools .btn[data-action="save-edits"]')
        await page.waitForFunction(
          () => [...document.querySelectorAll('.toast-body')].some((el) => (el.textContent || '').includes('已保存')),
          { timeout: 20000 },
        )
        await new Promise((r) => setTimeout(r, 400))

        // ---- 添加行（内联，暂存）+ 标记删除 + 一次保存 ----
        const rowsBefore = await page.$$eval('.grid tbody tr', (rows) => rows.length)
        const dbCount = async () => {
          const res = await fetch(`${BASE}/api/query`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id,
              database: targetDb,
              sql: 'SELECT COUNT(*) FROM products;',
            }),
          })
          const json = await res.json()
          return Number(json.statements[0].rows[0][0])
        }
        const dbRowCountBefore = await dbCount()

        await page.click('.result-tools .btn[data-action="add-row"]')
        await page.waitForSelector('.row-pending-insert', { timeout: 8000 })
        const rowsAfterAdd = await page.$$eval('.grid tbody tr', (rows) => rows.length)
        console.log(`5a. 添加行: 界面 ${rowsBefore} → ${rowsAfterAdd} 行，数据库仍是 ${await dbCount()} 行`)

        // 填新增行的 code / name
        const headers = await page.$$eval('.grid thead th .th-inner > span:first-child', (els) =>
          els.map((el) => el.textContent?.trim() || ''),
        )
        const colIndex = (name) => headers.indexOf(name)
        const insertCode = `P-${Date.now().toString().slice(-6)}`
        const newRowCells = await (await page.$$('.grid tbody tr'))[rowsAfterAdd - 1].$$('td')
        const fillCell = async (tdIndex, text) => {
          await doubleClickAt(newRowCells[tdIndex])
          await waitCellInput()
          await page.click('.cell-input')
          await page.keyboard.down('Control')
          await page.keyboard.press('a')
          await page.keyboard.up('Control')
          await page.keyboard.type(text)
          await page.keyboard.press('Enter')
          await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
          await new Promise((r) => setTimeout(r, 120))
        }
        // +1 跳过行号列
        await fillCell(colIndex('code') + 1, insertCode)
        await fillCell(colIndex('name') + 1, '测试插入')
        await shot('05-添加行')

        // 标记删除第 2 行
        const secondRowCells = await (await page.$$('.grid tbody tr'))[1].$$('td')
        await secondRowCells[1].click()
        await page.click('.result-tools .btn[data-action="delete-row"]')
        await page.waitForSelector('.row-pending-delete', { timeout: 8000 })
        const saveLabelRows = await page.$eval('.result-tools .btn[data-action="save-edits"]', (el) =>
          (el.textContent || '').trim(),
        )
        console.log(`5b. 标记删除 1 行，保存按钮「${saveLabelRows}」`)
        if (!saveLabelRows.includes('(2)')) throw new Error(`保存计数不对：${saveLabelRows}`)
        await shot('05b-增删暂存')

        // 保存
        await page.click('.result-tools .btn[data-action="save-edits"]')
        await page.waitForFunction(
          () => [...document.querySelectorAll('.toast-body')].some((el) => (el.textContent || '').includes('已保存')),
          { timeout: 25000 },
        )
        await new Promise((r) => setTimeout(r, 1500))
        const dbRowCountAfter = await dbCount()
        const inserted = await fetch(`${BASE}/api/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionId: (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id,
            database: targetDb,
            sql: `SELECT COUNT(*) FROM products WHERE code = '${insertCode}';`,
          }),
        }).then((r) => r.json())
        console.log(
          `5c. 保存后: 数据库 ${dbRowCountBefore} → ${dbRowCountAfter} 行，新行存在=${Number(inserted.statements[0].rows[0][0]) > 0}`,
        )
        if (dbRowCountAfter !== dbRowCountBefore) {
          throw new Error(`增删各 1 行后总数应该不变，实际 ${dbRowCountBefore} → ${dbRowCountAfter}`)
        }
        if (Number(inserted.statements[0].rows[0][0]) === 0) throw new Error('新增的行没有落库')

        // 撤销：再加一行不保存，撤销后应消失
        await page.click('.result-tools .btn[data-action="add-row"]')
        await page.waitForSelector('.row-pending-insert', { timeout: 8000 })
        await page.click('.result-tools .btn[data-action="discard-edits"]')
        await page.waitForFunction(() => !document.querySelector('.row-pending-insert'), { timeout: 8000 })
        console.log('5d. 撤销后待插入行已消失')

        // ---- 清空表：确认框 → 取消什么都不做 → 再确认清空 ----
        await page.click('.tree-row[data-node="table"][data-name="products"]', { button: 'right' })
        await page.waitForSelector('.menu', { timeout: 5000 })
        const tableMenu = await page.$$eval('.menu-item', (els) =>
          els.map((el) => el.textContent?.trim()).filter(Boolean),
        )
        if (!tableMenu.some((text) => text.includes('清空表'))) throw new Error('表菜单里没有「清空表…」')
        await page.evaluate(() => {
          const item = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent?.includes('清空表'))
          item?.click()
        })
        await page.waitForSelector('.modal', { timeout: 8000 })
        const truncateText = await page.$eval('.modal', (el) => el.textContent || '')
        if (!truncateText.includes('TRUNCATE TABLE')) throw new Error('清空确认框没说明将执行的语句')
        await shot('05e-清空表确认')
        // 先取消
        await page.evaluate(() => {
          const btn = [...document.querySelectorAll('.modal-foot .btn')].find((el) => el.textContent?.includes('取消'))
          btn?.click()
        })
        await new Promise((r) => setTimeout(r, 600))
        const countAfterCancel = await dbCount()
        console.log(`5e. 取消清空后行数: ${countAfterCancel}`)
        if (countAfterCancel === 0) throw new Error('点了取消却把表清空了')

        // ---- 点行号选中整行（单选 / Ctrl 多选 / Shift 连选）----
        const rowHandle = async (index) => (await (await page.$$('.grid tbody tr'))[index].$$('td'))[0]
        await (await rowHandle(0)).click()
        const selectedOne = await page.$$eval('.row-selected', (els) => els.length)
        const deleteBtnLabel = async () =>
          page.$eval('.result-tools .btn[data-action="delete-row"]', (el) => (el.textContent || '').trim())
        console.log(`5f. 点行号单选: 高亮 ${selectedOne} 行，按钮「${await deleteBtnLabel()}」`)
        if (selectedOne !== 1) throw new Error(`点行号没有选中整行：${selectedOne}`)

        await page.keyboard.down('Shift')
        await (await rowHandle(2)).click()
        await page.keyboard.up('Shift')
        const selectedRange = await page.$$eval('.row-selected', (els) => els.length)
        console.log(`    Shift 连选 1→3: 高亮 ${selectedRange} 行，按钮「${await deleteBtnLabel()}」`)
        if (selectedRange !== 3) throw new Error(`Shift 连选不对：${selectedRange}`)

        // 整行着色（不止行号列）
        const rowPaint = await page.$$eval('.grid tbody tr', (rows) => {
          const row = rows.find((tr) => tr.classList.contains('row-selected'))
          if (!row) return null
          const tds = [...row.children]
          return {
            total: tds.length,
            colored: tds.filter((td) => {
              const bg = getComputedStyle(td).backgroundColor
              return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent'
            }).length,
          }
        })
        console.log(`    整行着色: ${rowPaint?.colored}/${rowPaint?.total} 个单元格`)
        if (!rowPaint || rowPaint.colored !== rowPaint.total) throw new Error('行高亮没有覆盖整行')
        await shot('05f-行多选')

        // ---- 鼠标拖动连选 ----
        const rowCenter = async (index) => {
          const rows = await page.$$('.grid tbody tr')
          const safe = Math.min(index, rows.length - 1)
          const cell = (await rows[safe].$$('td'))[0]
          const box = await cell.boundingBox()
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        }
        const visibleRows = await page.$$eval('.grid tbody tr', (els) => els.length)
        const dragFrom = await rowCenter(0)
        const dragTo = await rowCenter(Math.min(2, visibleRows - 1))
        const expectDrag = Math.min(3, visibleRows)
        await page.mouse.move(dragFrom.x, dragFrom.y)
        await page.mouse.down()
        await page.mouse.move(dragTo.x, dragTo.y, { steps: 8 })
        await new Promise((r) => setTimeout(r, 80))
        const duringDrag = await page.$$eval('.row-selected', (els) => els.length)
        await page.mouse.up()
        await new Promise((r) => setTimeout(r, 150))
        const afterDrag = await page.$$eval('.row-selected', (els) => els.length)
        const dragText = await page.evaluate(() => (window.getSelection() ? window.getSelection().toString().length : 0))
        console.log(`5g. 拖动连选: 拖动中 ${duringDrag} 行 → 松手 ${afterDrag} 行（期望 ${expectDrag}），误选文字 ${dragText} 字`)
        if (afterDrag !== expectDrag) throw new Error(`拖动连选行数不对：期望 ${expectDrag}，实际 ${afterDrag}`)
        if (dragText > 0) throw new Error('拖动时选中了文字')
        await shot('05g-拖动连选')

        // ---- 乐观锁：脚本从「另一个连接」改掉这行，界面还停在旧值 ----
        const conns = await (await fetch(`${BASE}/api/connections`)).json()
        const connId = conns.connections[0].id
        const outOfBand = await fetch(`${BASE}/api/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionId: connId,
            database: targetDb,
            sql: 'UPDATE products SET price = 777.00 WHERE id = 1;',
          }),
        })
        if (!outOfBand.ok) throw new Error('模拟并发修改失败')

        const staleCells = await (await page.$$('.grid tbody tr'))[0].$$('td')
        const modeState = await page.$$eval('.result-tools .btn', (els) => els.map((el) => el.textContent?.trim()))
        console.log(`   冲突前状态: 按钮=${modeState.join('/')} 行数=${(await page.$$('.grid tbody tr')).length}`)
        await shot('99-冲突前')
        const box = await staleCells[4].boundingBox()
        const hit = await page.evaluate(
          ({ x, y }) => {
            const el = document.elementFromPoint(x, y)
            return el ? `${el.tagName}.${String(el.className || '').split(' ')[0]}` : 'null'
          },
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        )
        console.log(`   双击目标框: ${JSON.stringify(box)} 命中元素: ${hit}`)
        await doubleClickAt(staleCells[4])
        await new Promise((r) => setTimeout(r, 80))
        const probe1 = await page.evaluate(() => document.querySelectorAll('.cell-input').length)
        await new Promise((r) => setTimeout(r, 600))
        const probe2 = await page.evaluate(() => document.querySelectorAll('.cell-input').length)
        console.log(`   双击后采样: 80ms=${probe1} 680ms=${probe2}`)
        await waitCellInput()
        await page.click('.cell-input')
        await page.keyboard.down('Control')
        await page.keyboard.press('a')
        await page.keyboard.up('Control')
        await page.keyboard.type('888.00')
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => !document.querySelector('.cell-input'), { timeout: 8000 })
        // 现在改值只是暂存，冲突要到「保存」时才会暴露
        await page.click('.result-tools .btn[data-action="save-edits"]')
        await page.waitForFunction(
          () => [...document.querySelectorAll('.toast-body')].some((el) => (el.textContent || '').includes('已被其他人修改')),
          { timeout: 15000 },
        )
        const conflictToasts = await page.$$eval('.toast .toast-body', (els) => els.map((el) => el.textContent || ''))
        const gotConflict = conflictToasts.some((text) => text.includes('已被其他人修改'))
        console.log(`5c. 乐观锁冲突提示: ${gotConflict ? '有' : '没有'}（${conflictToasts.join(' / ')}）`)
        if (!gotConflict) throw new Error('乐观锁没有检测到并发修改')
        // 冲突的修改应该留在暂存里，方便重试
        const stillPending = await page.$$eval('.pending-cell', (els) => els.length)
        console.log(`   冲突后保留的待保存修改: ${stillPending} 处`)
        await shot('05c-乐观锁冲突')

        // 回查数据库，确认真的是 777（冲突那次没写进去）
        await page.click('.cm-content')
        await selectAllInEditor()
        await page.keyboard.type('SELECT price, note FROM products WHERE id = 1;')
        await runQuery()
        await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 20000 })
        const dbRow = await page.$$eval('.grid tbody tr:first-child td', (cells) =>
          cells.map((td) => (td.textContent || '').trim()),
        )
        console.log(`   回查数据库: ${dbRow.join(' | ')}`)
        if (!dbRow.includes('777.00')) throw new Error('数据库里的 price 不是 777.00')
        if (!dbRow.includes('NULL')) throw new Error('note 没被置成 NULL')
        await shot('04b-编辑后回查')

        // 无主键表：编辑按钮必须是禁用的
        if (tableNames.includes('no_pk')) {
          await page.click('.tree-row[data-node="table"][data-name="no_pk"]')
          await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 20000 })
          const editState = await page.$$eval('.result-tools .btn', (els) =>
            els
              .filter((el) => el.textContent?.includes('编辑'))
              .map((el) => ({ disabled: el.disabled, title: el.getAttribute('title') || '' })),
          )
          console.log(`   无主键表编辑按钮: ${JSON.stringify(editState)}`)
          if (!editState.length || !editState[0].disabled) throw new Error('无主键表的编辑按钮没有被禁用')
        }

        // ---- 设计表：预览 DDL ----
        const openTableMenu = async (table, label) => {
          await page.click(`.tree-row[data-node="table"][data-name="${table}"]`, { button: 'right' })
          await page.waitForSelector('.menu', { timeout: 5000 })
          await page.evaluate((text) => {
            const item = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent?.includes(text))
            item?.click()
          }, label)
        }

        /** 确保树里某张表的「列」分组是展开的（结构是 表 → 分组 → 列 三级） */
        const ensureColumnsOpen = async (tableName) => {
          if (await page.evaluate(() => document.querySelectorAll('.tree-row[data-node="column"]').length > 0)) {
            return
          }
          await page.evaluate((name) => {
            const row = [...document.querySelectorAll('.tree-row[data-node="table"]')].find(
              (el) => el.getAttribute('data-name') === name,
            )
            row?.querySelector('.caret')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
          }, tableName)
          await new Promise((r) => setTimeout(r, 900))
          await page.evaluate(() => {
            const group = [...document.querySelectorAll('[data-node="table-group"]')].find(
              (el) => el.getAttribute('data-group') === 'columns',
            )
            group?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
          })
          await page.waitForFunction(
            () => document.querySelectorAll('.tree-row[data-node="column"]').length > 0,
            { timeout: 15000 },
          )
        }

        if (tableNames.includes('products')) {
          await openTableMenu('products', '设计表')
          await page.waitForSelector('.designer-table', { timeout: 20000 })
          const designerCols = await page.$$eval('.designer-table tbody tr', (els) => els.length)
          console.log(`7a. 设计表: 载入 ${designerCols} 列`)
          if (designerCols < 5) throw new Error('设计表没加载出列')
          await page.evaluate(() => {
            const btn = [...document.querySelectorAll('.modal .btn')].find((el) => el.textContent?.includes('添加列'))
            btn?.click()
          })
          await new Promise((r) => setTimeout(r, 200))
          const lastRow = (await page.$$('.designer-table tbody tr')).length - 1
          const rowInputs = await (await page.$$('.designer-table tbody tr'))[lastRow].$$('input[data-col]')
          await rowInputs[0].type('smoke_col')
          const monoInputs = await (await page.$$('.designer-table tbody tr'))[lastRow].$$('input.mono')
          await monoInputs[0].type('varchar(50)')
          await page.evaluate(() => {
            const btn = [...document.querySelectorAll('.modal .btn')].find((el) => el.textContent?.includes('预览 SQL'))
            btn?.click()
          })
          await page.waitForSelector('.designer-preview', { timeout: 15000 })
          const previewSql = await page.$$eval('.designer-preview .ddl-block', (els) =>
            els.map((el) => el.textContent || '').join('\n'),
          )
          console.log(`7b. 预览 SQL: ${previewSql.replace(/\n/g, ' ')}`)
          if (!previewSql.includes('smoke_col')) throw new Error('预览 SQL 里没有新列')
          await shot('07-设计表')
          await page.keyboard.press('Escape')
          await new Promise((r) => setTimeout(r, 400))

          // ---- 刷新表：外部加列后应能看到 ----
          await ensureColumnsOpen('products')
          const conns = await (await fetch(`${BASE}/api/connections`)).json()
          const connId = conns.connections[0].id
          const columnNames = await page.$$eval('.tree-row[data-node="column"]', (els) => els.map((el) => el.dataset.name))
          await fetch(`${BASE}/api/tables/ddl`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: connId,
              database: targetDb,
              schema: targetDb,
              spec: {
                mode: 'alter',
                table: 'products',
                comment: '商品表',
                columns: [
                  ...columnNames.map((name, index) => ({
                    name,
                    originalName: name,
                    type: index === 0 ? 'int' : 'varchar(255)',
                    nullable: index !== 0,
                    autoIncrement: index === 0,
                    primaryKey: index === 0,
                    comment: '',
                    default: '',
                  })),
                  { name: 'refresh_probe', type: 'int', nullable: true, comment: '刷新用' },
                ],
              },
            }),
          })
          await openTableMenu('products', '刷新表')
          await new Promise((r) => setTimeout(r, 1800))
          await ensureColumnsOpen('products')
          const afterRefresh = await page.$$eval('.tree-row[data-node="column"]', (els) =>
            els.map((el) => el.dataset.name),
          )
          console.log(`7c. 刷新表: 新增列可见 = ${afterRefresh.includes('refresh_probe')}（共 ${afterRefresh.length} 列）`)
          if (!afterRefresh.includes('refresh_probe')) throw new Error('刷新表没有重新读取字段')
        }

        // ---- 导出向导 / 导入向导（只验证界面能打开、选项齐全）----
        await openTableMenu(tableNames.includes('products') ? 'products' : tableNames[0], '导出数据')
        await page.waitForSelector('.format-list', { timeout: 10000 })
        const exportFormats = await page.$$eval('.format-item', (els) => els.length)
        console.log(`8a. 导出向导: ${exportFormats} 种格式`)
        if (exportFormats < 6) throw new Error('导出格式不全')
        await shot('08-导出向导')
        await page.keyboard.press('Escape')
        await new Promise((r) => setTimeout(r, 300))

        // ---- 侧栏搜索（当前库内搜表名/列名/注释）----
        const keyword = tableNames.includes('products') ? 'products' : tableNames[0]
        await page.click('.search-input')
        await page.type('.search-input', keyword)
        await page.waitForSelector('.search-row', { timeout: 15000 })
        const hits = await page.$$eval('.search-row', (els) => els.length)
        const hitKinds = await page.$$eval('.search-row', (els) => els.map((el) => el.dataset.kind))
        console.log(`6. 侧栏搜索「${keyword}」: 命中 ${hits} 条（${[...new Set(hitKinds)].join('/')}）`)
        if (!hits) throw new Error('侧栏搜索没有结果')
        await shot('06b-搜索')
        await page.click('.search-clear')
        await page.waitForFunction(() => document.querySelectorAll('.search-row').length === 0, { timeout: 8000 })
        console.log('   清空搜索后树已恢复')
      }

      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type("SELECT 1 AS num, 'hello 中文' AS txt, NULL AS empty_col, NOW() AS ts;")
      await runQuery()
      await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 20000 })
      const cells = await page.$$eval('.grid tbody tr:first-child td', (tds) => tds.map((td) => td.textContent || ''))
      console.log('5. 自定义 SQL 结果首行:', cells.join(' | '))
      await shot('04-查询结果')

      // ---- 选区执行：选中两行，点「运行」只跑这两行 ----
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type('SELECT 11 AS a;\nSELECT 22 AS b;\nSELECT 33 AS c;')
      await new Promise((r) => setTimeout(r, 200))
      await page.keyboard.down('Control')
      await page.keyboard.press('Home')
      await page.keyboard.up('Control')
      await page.keyboard.press('Home')
      await page.keyboard.down('Shift')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.up('Shift')
      const selText = await page.evaluate(() => (window.getSelection() ? window.getSelection().toString() : ''))
      console.log(`9a. 选中文本: ${JSON.stringify(selText.trim())}`)
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('.result-pane')].length
          ? [...document.querySelectorAll('.editor-toolbar .btn')].find((el) => el.textContent?.includes('运行'))
          : null
        btn?.click()
      })
      await new Promise((r) => setTimeout(r, 1200))
      const resultTabs = await page.$$eval('.result-head button', (els) =>
        els.map((el) => el.textContent?.trim()).filter((text) => text && text.startsWith('结果')),
      )
      console.log(`9b. 选中两行执行 → 结果页签 ${resultTabs.length} 个: ${resultTabs.join(' / ')}`)
      if (resultTabs.length !== 2) throw new Error(`选中执行没有只跑选中部分：${resultTabs.join('/')}`)
      await shot('09-选区执行')

      // ---- 新建查询自动带上侧栏选中的库 ----
      const newQueryDb = async () => {
        await page.evaluate(() => {
          const btn = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim().includes('新建查询'))
          btn?.click()
        })
        await page.waitForSelector('.cm-content', { timeout: 15000 })
        await new Promise((r) => setTimeout(r, 400))
        return page.$eval('.editor-toolbar select:nth-of-type(2)', (el) => el.value)
      }
      await page.click(`.tree-row[data-node="db"][data-name="${targetDb}"]`)
      await new Promise((r) => setTimeout(r, 700))
      const dbFromPickedDb = await newQueryDb()
      console.log(`9b2. 选中库 ${targetDb} 后新建查询 → 默认库: ${dbFromPickedDb}`)
      if (dbFromPickedDb !== targetDb) throw new Error(`新建查询没有带上选中的库：${dbFromPickedDb}`)

      // ---- 多语句遇错继续 + 失败汇总页 ----
      const toggleLabel = await page
        .$eval('.btn[data-action="toggle-stop-on-error"]', (el) => (el.textContent || '').trim())
        .catch(() => '')
      console.log(`9c. 遇错设置: ${toggleLabel || '（未找到开关）'}`)
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type(
        [
          'SELECT 1 AS a;',
          'SELECT * FROM definitely_no_such_table_zzz;',
          'SELECT 3 AS c;',
          'SELECT * FROM another_missing_table_zzz;',
          'SELECT 5 AS e;',
        ].join('\n'),
      )
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await page.waitForSelector('.result-tab.failure-tab', { timeout: 25000 })
      const failBadge = await page.$eval('.result-tab.failure-tab .err-badge', (el) => el.textContent?.trim())
      const tabTexts = await page.$$eval('.result-tab', (els) =>
        els.map((el) => el.textContent?.trim()).filter(Boolean),
      )
      console.log(`    遇错继续: 失败计数=${failBadge}，页签=${tabTexts.join(' / ')}`)
      if (failBadge !== '2') throw new Error(`失败语句数不对：${failBadge}`)
      // 第 3、5 条应照常执行（说明没有遇错即停）
      if (!tabTexts.some((text) => text.includes('结果 3')) || !tabTexts.some((text) => text.includes('结果 5'))) {
        throw new Error(`遇错继续没有执行后续语句：${tabTexts.join('/')}`)
      }

      await page.click('.result-tab.failure-tab')
      await new Promise((r) => setTimeout(r, 300))
      const failCards = await page.$$eval('.failure-list .msg-card', (els) =>
        els.map((el) => ({
          text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          hasSql: Boolean(el.querySelector('.msg-sql')?.textContent?.trim()),
          hasCode: Boolean(el.querySelector('.idx')?.textContent?.trim()),
        })),
      )
      console.log(`    失败页: ${failCards.length} 条，含SQL=${failCards.every((c) => c.hasSql)}，含错误码=${failCards.every((c) => c.hasCode)}`)
      failCards.forEach((card) => console.log(`      · ${card.text}`))
      if (failCards.length !== 2) throw new Error(`失败页条目数不对：${failCards.length}`)
      if (!failCards.every((card) => card.hasSql && card.hasCode)) throw new Error('失败页缺少 SQL 或错误码')
      await shot('09c-失败汇总页')

      // 失败条目多时，结果区必须内部滚动，不能把编辑器挤扁、也不能撑破工作区
      const layoutBefore = await page.evaluate(() => ({
        editor: Math.round(document.querySelector('.editor-pane').getBoundingClientRect().height),
        workspaceScroll: document.querySelector('.workspace').scrollHeight,
        workspaceClient: document.querySelector('.workspace').clientHeight,
      }))
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type(
        Array.from({ length: 30 }, (_, i) => `ALTER TABLE layout_probe_${i} MODIFY COLUMN x VARCHAR(80);`).join('\n'),
      )
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await page.waitForSelector('.result-tab.failure-tab', { timeout: 40000 })
      await new Promise((r) => setTimeout(r, 800))
      await page.click('.result-tab.failure-tab')
      await new Promise((r) => setTimeout(r, 500))
      const layoutAfter = await page.evaluate(() => {
        const list = document.querySelector('.failure-list')
        const ws = document.querySelector('.workspace')
        return {
          editor: Math.round(document.querySelector('.editor-pane').getBoundingClientRect().height),
          cards: document.querySelectorAll('.failure-list .msg-card').length,
          listScroll: list ? Math.round(list.scrollHeight) : 0,
          listClient: list ? Math.round(list.clientHeight) : 0,
          workspaceScroll: ws.scrollHeight,
          workspaceClient: ws.clientHeight,
        }
      })
      console.log(
        `    大量失败布局: 编辑器 ${layoutBefore.editor} → ${layoutAfter.editor}px，` +
          `卡片 ${layoutAfter.cards} 张（内容 ${layoutAfter.listScroll}px / 可视 ${layoutAfter.listClient}px），` +
          `工作区溢出=${layoutAfter.workspaceScroll > layoutAfter.workspaceClient + 1 ? '是' : '否'}`,
      )
      if (layoutAfter.editor < layoutBefore.editor - 20) throw new Error('失败条目多时编辑器被挤扁')
      if (layoutAfter.workspaceScroll > layoutAfter.workspaceClient + 1) throw new Error('失败页把工作区撑出了滚动条')
      if (!(layoutAfter.listScroll > layoutAfter.listClient)) throw new Error('失败列表没有内部滚动')
      await shot('09d-失败页自适应')

      // 切到「遇错停止」后只执行到第一条失败
      await page.click('.btn[data-action="toggle-stop-on-error"]')
      const stopLabel = await page.$eval('.btn[data-action="toggle-stop-on-error"]', (el) => (el.textContent || '').trim())
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type(
        ['SELECT 1 AS a;', 'SELECT * FROM still_no_such_table_zzz;', 'SELECT 3 AS c;'].join('\n'),
      )
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await page.waitForSelector('.result-tab.failure-tab', { timeout: 25000 })
      const stoppedTabs = await page.$$eval('.result-tab', (els) =>
        els.map((el) => el.textContent?.trim()).filter(Boolean),
      )
      console.log(`9d. 遇错停止(${stopLabel}): 页签=${stoppedTabs.join(' / ')}`)
      const hasThird = stoppedTabs.some((text) => text.includes('结果 3'))
      if (hasThird) throw new Error('遇错停止模式下仍然执行了后面的语句')
      await page.click('.btn[data-action="toggle-stop-on-error"]')

      // ---- 标签拖动排序 + 一键关闭全部 ----
      const tabTitles = async () =>
        page.$$eval('.tab .tab-title', (els) => els.map((el) => el.textContent?.trim() || ''))
      const openQuery = async () => {
        const buttons = await page.$$('button')
        for (const button of buttons) {
          const text = await button.evaluate((el) => el.textContent || '')
          if (text.includes('新建查询')) {
            await button.click()
            break
          }
        }
        await new Promise((r) => setTimeout(r, 400))
      }
      await openQuery()
      await openQuery()
      const beforeOrder = await tabTitles()
      if (beforeOrder.length < 2) throw new Error('标签数量不足，无法测试拖动')
      const tabCenter = async (index) => {
        const tabHandles = await page.$$('.tab')
        const box = await tabHandles[index].boundingBox()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      const dragFrom = await tabCenter(1)
      const dragTo = await tabCenter(0)
      await page.mouse.move(dragFrom.x, dragFrom.y)
      await page.mouse.down()
      await page.mouse.move(dragTo.x, dragTo.y, { steps: 10 })
      await new Promise((r) => setTimeout(r, 120))
      await page.mouse.up()
      await new Promise((r) => setTimeout(r, 250))
      const afterOrder = await tabTitles()
      console.log(`9f. 标签拖动: [${beforeOrder.join(', ')}] → [${afterOrder.join(', ')}]`)
      if (afterOrder.join('|') === beforeOrder.join('|')) throw new Error('标签拖动没有改变顺序')

      // ---- 点列名排序：菜单三项 + 排序生效 + 行身份不串 ----
      // 先跑一个带结果集的查询，否则页面上没有表格
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type('SELECT id, code, price, stock, note FROM products ORDER BY id;')
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 30000 })
      await new Promise((r) => setTimeout(r, 500))

      const sortHeaders = await page.$$('.grid thead th.sortable-th')
      if (!sortHeaders.length) throw new Error('表头不可点排序')
      const nameColIndex = 1 // id, code, price, stock, note
      const readCol = async (colIndex) =>
        page.$$eval(
          '.grid tbody tr',
          (trs, index) =>
            trs.map((tr) => tr.querySelectorAll('td')[index + 1]?.textContent?.trim()).filter((text) => text && text !== ''),
          colIndex,
        )
      const before2 = await readCol(nameColIndex)
      await sortHeaders[nameColIndex].click()
      await new Promise((r) => setTimeout(r, 300))
      const sortMenuItems = await page.$$eval('.menu .menu-item', (els) =>
        els.map((el) => el.textContent?.trim()).filter(Boolean),
      )
      console.log(`9h. 列排序菜单: ${sortMenuItems.join(' / ')}`)
      for (const label of ['升序排序', '降序排序', '移除排序']) {
        if (!sortMenuItems.some((text) => text.includes(label))) throw new Error(`排序菜单缺少「${label}」`)
      }
      for (const item of await page.$$('.menu .menu-item')) {
        const text = await item.evaluate((el) => el.textContent || '')
        if (text.includes('升序排序')) {
          await item.click()
          break
        }
      }
      await new Promise((r) => setTimeout(r, 400))
      const ascending = await readCol(nameColIndex)
      const expectedAsc = [...ascending].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
      console.log(`    升序: ${ascending.join(', ')}`)
      if (ascending.join('|') !== expectedAsc.join('|')) throw new Error('升序排序结果不对')

      // 排序后点第一行，选中必须落在同一行数据上（不能被位置带跑）
      const firstIdAfterSort = await page.$eval('.grid tbody tr', (tr) => tr.querySelectorAll('td')[1]?.textContent?.trim())
      await page.click('.grid tbody tr .rownum')
      await new Promise((r) => setTimeout(r, 300))
      const selectedId = await page
        .$eval('.row-selected', (tr) => tr.querySelectorAll('td')[1]?.textContent?.trim())
        .catch(() => null)
      console.log(`    排序后第一行 id=${firstIdAfterSort}，选中 id=${selectedId}`)
      if (selectedId !== firstIdAfterSort) throw new Error('排序后行选中串行了')

      // 移除排序还原顺序
      await (await page.$$('.grid thead th.sortable-th'))[nameColIndex].click()
      await new Promise((r) => setTimeout(r, 300))
      for (const item of await page.$$('.menu .menu-item')) {
        const text = await item.evaluate((el) => el.textContent || '')
        if (text.includes('移除排序')) {
          await item.click()
          break
        }
      }
      await new Promise((r) => setTimeout(r, 400))
      const restoredCol = await readCol(nameColIndex)
      const stillSorted = await page.$$eval('.grid thead th.sorted', (els) => els.length)
      console.log(`    移除排序后还原: ${restoredCol.join('|') === before2.join('|') ? '是' : '否'}，残留标记 ${stillSorted}`)
      if (restoredCol.join('|') !== before2.join('|')) throw new Error('移除排序没有还原顺序')
      if (stillSorted !== 0) throw new Error('移除排序后表头还残留排序标记')
      await shot('09h-列排序')

      // ---- 列宽拖动：拖第 2 列，宽度必须跟手变化 ----
      const widthsBefore = await page.$$eval('.grid thead th.sortable-th', (els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().width)),
      )
      const resizer = await page.$('.grid thead th.sortable-th [data-col-resizer="1"]')
      if (!resizer) throw new Error('结果表没有列宽拖动手柄')
      const resizerBox = await resizer.boundingBox()
      await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + resizerBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(resizerBox.x + resizerBox.width / 2 + 80, resizerBox.y + resizerBox.height / 2, { steps: 8 })
      await page.mouse.up()
      await new Promise((r) => setTimeout(r, 400))
      const widthsAfter = await page.$$eval('.grid thead th.sortable-th', (els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().width)),
      )
      const widthDelta = widthsAfter[1] - widthsBefore[1]
      console.log(`9i. 列宽拖动: ${widthsBefore[1]} → ${widthsAfter[1]}px（变化 ${widthDelta}）`)
      if (Math.abs(widthDelta - 80) > 14) throw new Error(`列宽拖动没跟手：期望 +80，实际 ${widthDelta}`)

      const hasCloseAll = await page.$('[data-action="close-all-tabs"]')
      if (!hasCloseAll) throw new Error('缺少「关闭全部」按钮')
      await hasCloseAll.click()
      await new Promise((r) => setTimeout(r, 350))
      const remainingTabs = await page.$$eval('.tab', (els) => els.length)
      console.log(`    关闭全部后剩余标签: ${remainingTabs}`)
      if (remainingTabs !== 0) throw new Error('关闭全部没有清空标签')
      await shot('09f-关闭全部标签')
      // 后面的用例需要编辑器，重新开一个查询
      await openQuery()
      await new Promise((r) => setTimeout(r, 600))

      // ---- 用户管理：顶栏入口 + 5 个页签 + 列表 ----
      const userBtn = await page.$('[data-action="open-user-manager"]')
      if (!userBtn) throw new Error('顶栏缺少「用户管理」按钮')
      await userBtn.click()
      await page.waitForSelector('.user-table', { timeout: 20000 })
      const userRows = await page.$$eval('.user-table tbody tr', (trs) => trs.length)
      const userCols = await page.$$eval('.user-table thead th', (ths) => ths.map((th) => th.textContent?.trim()))
      console.log(`9g. 用户管理: ${userRows} 行，列 = ${userCols.join(' | ')}`)
      const createBtn = await page.$('.modal-foot .btn')
      await createBtn.click()
      await page.waitForSelector('.user-tabs', { timeout: 10000 })
      const userTabs = await page.$$eval('.user-tab', (els) => els.map((el) => el.textContent?.trim()))
      console.log(`    页签 = ${userTabs.join(' / ')}`)
      if (userTabs.length !== 5) throw new Error(`用户编辑页签数不对：${userTabs.length}`)

      // 先在「常规」页填用户名（后面 SQL 预览要用到）
      const nameField = await page.$('.user-form .input')
      await nameField.click()
      await page.keyboard.type('smoke_temp_user', { delay: 3 })

      // 服务器权限清单要能渲染出来（新建用户时用兜底清单）
      const serverTab = await page.$('.user-tab[data-tab="server"]')
      await serverTab.click()
      await new Promise((r) => setTimeout(r, 250))
      const privCount = await page.$$eval('.priv-grid .checkbox', (els) => els.length)
      console.log(`    服务器权限项 = ${privCount}`)
      if (privCount < 20) throw new Error(`服务器权限清单太短：${privCount}`)

      // SQL 预览要能生成（同时验证页签没被 .placeholder 盖住）
      const sqlTab = await page.$('.user-tab[data-tab="sql"]')
      await sqlTab.click()
      await new Promise((r) => setTimeout(r, 800))
      const activeTabKey = await page.$$eval('.user-tab.active', (els) => els[0]?.dataset.tab)
      if (activeTabKey !== 'sql') throw new Error(`点 SQL 页签没切过去（当前激活 ${activeTabKey}）`)
      const previewText = await page.$eval('.sql-preview', (el) => el.textContent || '')
      const previewLines = previewText.split('\n').filter((line) => line.trim()).length
      console.log(`    SQL 预览行数 = ${previewLines}`)
      if (previewLines < 2) throw new Error(`SQL 预览没有生成语句：${previewText.slice(0, 80)}`)
      if (!previewText.includes('smoke_temp_user')) throw new Error('SQL 预览里没有用户名')

      // 切换页签时弹窗高度必须固定，否则界面会一直跳动
      const modalHeights = []
      for (const key of ['general', 'advanced', 'server', 'schema', 'sql']) {
        const tabHandle = await page.$(`.user-tab[data-tab="${key}"]`)
        await tabHandle.click()
        await new Promise((r) => setTimeout(r, 200))
        modalHeights.push(await page.$eval('.modal', (el) => Math.round(el.getBoundingClientRect().height)))
      }
      const minH = Math.min(...modalHeights)
      const maxH = Math.max(...modalHeights)
      console.log(`    切换页签时弹窗高度: ${modalHeights.join(' / ')}px`)
      if (maxH - minH > 1) throw new Error(`切换页签时弹窗高度在变：${minH}–${maxH}`)

      // 密码框要有显示/隐藏按钮（先切回「常规」页，密码框只在那里）
      await (await page.$('.user-tab[data-tab="general"]')).click()
      await new Promise((r) => setTimeout(r, 250))
      const pwdToggle = await page.$('[data-action="toggle-password"]')
      if (!pwdToggle) throw new Error('密码框缺少显示/隐藏按钮')
      const pwdBefore = await page.$eval('.password-field input', (el) => el.type)
      await pwdToggle.click()
      await new Promise((r) => setTimeout(r, 250))
      const pwdAfter = await page.$eval('.password-field input', (el) => el.type)
      console.log(`    密码显示/隐藏: ${pwdBefore} → ${pwdAfter}`)
      if (pwdBefore !== 'password' || pwdAfter !== 'text') throw new Error('密码显示/隐藏不生效')
      // 切回隐藏
      await (await page.$('[data-action="toggle-password"]')).click()
      await new Promise((r) => setTimeout(r, 200))

      await shot('09g-用户管理')
      // 先回列表（点「取消」），再关弹窗（点「关闭」）——Escape 只能退一层
      const cancelBtn = await page.$$('.modal-foot .btn')
      await cancelBtn[0].click()
      await new Promise((r) => setTimeout(r, 400))
      const closeBtn = await page.$$('.modal-foot .btn')
      await closeBtn[closeBtn.length - 1].click()
      await page.waitForFunction(() => document.querySelectorAll('.overlay').length === 0, { timeout: 10000 })
      await new Promise((r) => setTimeout(r, 300))

      // ---- SQL 历史面板 ----
      await page.click('[data-action="open-history"]')
      await page.waitForSelector('.tool-table, .tool-empty, .placeholder', { timeout: 20000 })
      await new Promise((r) => setTimeout(r, 900))
      const timeChips = await page.$$eval('[data-time-range]', (els) => els.map((el) => el.textContent.trim()))
      const kindChips = await page.$$eval('[data-kind]', (els) => els.map((el) => el.textContent.trim()))
      console.log(`9j. 历史时间筛选: ${timeChips.join(' / ')}`)
      console.log(`    历史类型筛选: ${kindChips.join(' / ')}`)
      for (const label of ['增', '删', '改', '查']) {
        if (!kindChips.some((text) => text.includes(label))) throw new Error(`历史筛选缺少「${label}」`)
      }
      if (timeChips.length < 4) throw new Error('时间筛选按钮不足')

      // 多选筛选：同时选「删」和「查」
      await page.click('[data-kind="delete"]')
      await new Promise((r) => setTimeout(r, 250))
      await page.click('[data-kind="select"]')
      await new Promise((r) => setTimeout(r, 700))
      const pickedKinds = await page.$$eval('.chip[data-kind].active', (els) => els.map((el) => el.textContent.trim()))
      console.log(`    多选生效: ${pickedKinds.join(' + ')}`)
      if (pickedKinds.length !== 2) throw new Error('历史类型筛选不是多选')

      // 行选中要变色
      const histRow = await page.$('.tool-table tbody tr')
      if (histRow) {
        await histRow.click()
        await new Promise((r) => setTimeout(r, 300))
        const picked = await page.$$eval('.tool-table tbody tr.row-picked', (trs) => trs.length)
        console.log(`    历史行选中高亮: ${picked}`)
        if (picked < 1) throw new Error('历史行选中没有变色')
      }
      await shot('09j-历史SQL')

      // ---- 自选日期范围（双月日历）----
      // 按钮要显眼：有底色、有边框、和预设 chip 明显不同
      {
        const style = await page.$eval('[data-action="open-date-picker"]', (el) => {
          const computed = getComputedStyle(el)
          return {
            bg: computed.backgroundColor,
            border: computed.borderColor,
            color: computed.color,
            cls: el.className,
          }
        })
        console.log(`9j1. 自选日期按钮: bg=${style.bg} border=${style.border}`)
        if (style.bg === 'rgba(0, 0, 0, 0)') throw new Error('自选日期按钮没有底色，不够显眼')
        if (!style.cls.includes('range-pick')) throw new Error('自选日期按钮没换样式')
      }

      await page.click('[data-action="open-date-picker"]')
      await page.waitForSelector('[data-drp-panel]', { timeout: 15000 })
      const calMonths = await page.$$eval('.drp-month-title', (els) => els.map((el) => el.textContent.trim()))
      const calCells = await page.$$eval('[data-drp-panel] .drp-cell', (els) => els.length)
      console.log(`9j2. 日期选择器: ${calMonths.join(' | ')} · ${calCells} 个格子`)
      if (calMonths.length !== 2) throw new Error('日期选择器不是双月')
      if (calCells !== 84) throw new Error(`日期格子数不对：${calCells}`)

      const dayCells = await page.$$('[data-drp-panel] .drp-cell:not(.other-month)')
      await dayCells[2].click()
      await new Promise((r) => setTimeout(r, 200))
      await dayCells[9].click()
      await new Promise((r) => setTimeout(r, 300))
      const rangeText = await page.$eval('[data-drp-summary]', (el) => el.textContent.trim())
      console.log(`    选中区间: ${rangeText}`)
      if (!rangeText.includes('至')) throw new Error('没有显示日期区间')
      await shot('09j2-自选日期')
      await page.click('[data-drp-confirm]')
      await new Promise((r) => setTimeout(r, 1200))
      const chipLabel = await page.$eval('[data-action="open-date-picker"]', (el) => el.textContent.trim())
      console.log(`    筛选按钮: ${chipLabel}`)
      if (!/\d{4}-\d{2}-\d{2}/.test(chipLabel)) throw new Error('自定义区间没显示在按钮上')
      // 还原成预设，后面的用例继续用
      await page.click('[data-time-range="7d"]')
      await new Promise((r) => setTimeout(r, 800))

      // 滚动后「记录文件」那一行不能和表头叠在一起
      {
        await page.evaluate(() => {
          const body = document.querySelector('.tool-body')
          if (body) body.scrollTop = 400
        })
        await new Promise((r) => setTimeout(r, 600))
        const overlap = await page.evaluate(() => {
          const pathBar = document.querySelector('.history-path')
          const head = document.querySelector('.tool-table thead th')
          if (!pathBar || !head) return -1
          const a = pathBar.getBoundingClientRect()
          const b = head.getBoundingClientRect()
          return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
        })
        console.log(`9j3. 历史页滚动重叠: ${overlap}px`)
        if (overlap !== 0) throw new Error(`路径条与表头重叠 ${overlap}px`)
        await shot('09j3-历史滚动')
        await page.evaluate(() => {
          const body = document.querySelector('.tool-body')
          if (body) body.scrollTop = 0
        })
      }

      // ---- 操作审计面板 ----
      await page.click('[data-action="open-audit"]')
      await new Promise((r) => setTimeout(r, 1200))
      const auditOps = await page.$$eval('[data-audit-op]', (els) => els.map((el) => el.textContent.trim()))
      const auditTips = await page.$eval('.audit-hint', (el) => el.textContent || '')
      console.log(`9k. 审计筛选: ${auditOps.join(' / ')}`)
      if (auditOps.length < 4) throw new Error('审计筛选按钮不足')
      if (!auditTips.includes('审计日志')) throw new Error('审计页缺少说明')
      await shot('09k-操作审计')

      // ---- 诊断面板 ----
      await page.click('[data-action="open-diagnose"]')
      await new Promise((r) => setTimeout(r, 1400))
      const diagTabs = await page.$$eval('[data-diag-tab]', (els) => els.map((el) => el.textContent.trim()))
      console.log(`9l. 诊断页签: ${diagTabs.join(' / ')}`)
      if (diagTabs.length !== 4) throw new Error('诊断页签数量不对')

      // 四个页签要在打开时一次全加载：切到锁页不该还是空的
      await page.click('[data-diag-tab="locks"]')
      await new Promise((r) => setTimeout(r, 900))
      const lockText = await page.$eval('.tool-body', (el) => el.textContent || '')
      if (!lockText.includes('活动会话')) throw new Error('锁页面没有渲染会话表')
      await shot('09l-锁与事务')

      // 锁页要带真正能调 InnoDB 的开关
      {
        const deadlockSwitch = await page.$('[data-switch="innodb_print_all_deadlocks"]')
        const waitTimeout = await page.$('[data-switch-input="innodb_lock_wait_timeout"]')
        console.log(`9l1. 锁页开关: 死锁日志=${Boolean(deadlockSwitch)} 等待超时=${Boolean(waitTimeout)}`)
        if (!deadlockSwitch) throw new Error('锁页缺少「死锁写日志」开关')
        if (!waitTimeout) throw new Error('锁页缺少「锁等待超时」输入')
        const lockBars = await page.$$eval('.tool-subbar', (els) => els.length)
        console.log(`     工具条分成 ${lockBars} 行`)
      }

      // 慢 SQL 页要有「开关」而不是只让用户自己去敲 SQL
      await page.click('[data-diag-tab="slow"]')
      await new Promise((r) => setTimeout(r, 1200))
      const slowBar = await page.$eval('.tool-subbar', (el) => el.textContent || '').catch(() => '')
      const hasSlowSwitch = await page.$('[data-switch="slow_query_log"]')
      const hasEnableBtn = await page.$('[data-switch-action="enable-slow-log"]')
      console.log(`9l2. 慢SQL 工具条: ${slowBar.replace(/\s+/g, ' ').trim().slice(0, 70)}`)
      console.log(`     开关=${Boolean(hasSlowSwitch)} 一键开启=${Boolean(hasEnableBtn)}`)
      if (!hasSlowSwitch && !hasEnableBtn) throw new Error('慢 SQL 页没有开关')
      await shot('09l2-诊断开关')

      // ---- 搜索结果的右键菜单 + 列类型显示 ----
      {
        await page.click('.search-input')
        await page.keyboard.type('price')
        await page.keyboard.press('Enter')
        await page.waitForFunction(
          () => document.querySelectorAll('[data-node="search-result"]').length > 0,
          { timeout: 25000 },
        )
        const resultCount = await page.$$eval('[data-node="search-result"]', (els) => els.length)
        const hasTypeBadge = await page.$('.search-type')
        console.log(`9l3. 搜索 "price": ${resultCount} 条，列类型标签=${Boolean(hasTypeBadge)}`)
        if (!resultCount) throw new Error('搜索没有结果')
        if (!hasTypeBadge) throw new Error('搜索结果的列没有显示类型')

        // 表与字段要能一眼区分：标签 + 缩进
        {
          const kindRows = await page.$$eval('[data-node="search-result"]', (els) =>
            els.map((el) => ({
              kind: el.getAttribute('data-kind'),
              pad: getComputedStyle(el).paddingLeft,
              tag: el.querySelector('.search-kind-tag')?.textContent.trim() ?? '',
            })),
          )
          const kinds = [...new Set(kindRows.map((row) => row.kind))]
          console.log(`     结果类型: ${kinds.join(' / ')}`)
          console.log(`     标签: ${kindRows.map((row) => row.tag).join(', ')}`)
          if (!kindRows.every((row) => row.tag)) throw new Error('搜索结果缺少「表 / 字段」标签')
          const tableRow = kindRows.find((row) => row.kind === 'table')
          const columnRow = kindRows.find((row) => row.kind === 'column')
          if (tableRow && columnRow && tableRow.pad === columnRow.pad) {
            throw new Error('表与字段没有缩进区分')
          }
        }

        const firstResult = await page.$('[data-node="search-result"]')
        const rb = await firstResult.boundingBox()
        await page.mouse.click(rb.x + rb.width / 2, rb.y + rb.height / 2, { button: 'right' })
        await new Promise((r) => setTimeout(r, 700))
        const resultMenu = await page.$$eval('.menu .menu-item', (els) =>
          els.map((el) => el.textContent.trim()).filter(Boolean),
        )
        console.log(`     右键菜单: ${resultMenu.slice(0, 4).join(' / ')}…`)
        if (resultMenu.length < 3) throw new Error('搜索结果右键没有菜单')
        await shot('09l3-搜索右键')
        await page.keyboard.press('Escape')
        await new Promise((r) => setTimeout(r, 300))

        // 搜索结果里的「表」要能展开看下级结构（列/索引/约束/外键/引用/触发器）
        const searchCaret = await page.$('[data-action="expand-search-table"]')
        if (searchCaret) {
          await searchCaret.click()
          await page.waitForSelector('[data-node="table-group"]', { timeout: 20000 })
          await new Promise((r) => setTimeout(r, 800))
          const groups = await page.$$eval('[data-node="table-group"]', (els) =>
            els.map((el) => el.getAttribute('data-group')),
          )
          console.log(`     搜索表展开分组: ${groups.join(', ')}`)
          if (groups.length !== 6) throw new Error(`搜索表展开应有 6 个分组，实际 ${groups.length}`)
          // 展开「列」看三级
          await page.evaluate(() => {
            const g = [...document.querySelectorAll('[data-node="table-group"]')].find(
              (el) => el.getAttribute('data-group') === 'columns',
            )
            g?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
          })
          await new Promise((r) => setTimeout(r, 700))
          const searchCols = await page.$$eval('[data-node="column"]', (els) => els.length)
          console.log(`     「列」展开后字段数: ${searchCols}`)
          if (!searchCols) throw new Error('搜索结果展开「列」没有内容')
          await shot('09l3b-搜索表展开')
          // 收起
          await page.click('[data-action="expand-search-table"]')
          await new Promise((r) => setTimeout(r, 600))
          if ((await page.$$eval('[data-node="table-group"]', (els) => els.length)) !== 0) {
            throw new Error('搜索结果再次点击没有收起')
          }
        }

        // 清空搜索，回到正常树（必须清掉，否则侧栏只剩搜索结果）
        const clearBtn = await page.$('.search-clear')
        if (clearBtn) await clearBtn.click()
        else {
          const input = await page.$('.search-input')
          if (input) {
            await input.click({ clickCount: 3 })
            await page.keyboard.press('Backspace')
          }
        }
        await page.waitForFunction(() => document.querySelectorAll('.search-row').length === 0, { timeout: 10000 })
        await new Promise((r) => setTimeout(r, 600))
      }

      // ---- 结构页就地修改列 ----
      {
        // 诊断面板占着当前标签，先切回一张表的标签；没有表标签就重新打开一张
        const allTabs = await page.$$('.tab')
        let switchedTab = false
        for (const tab of allTabs) {
          const text = await tab.evaluate((el) => el.textContent || '')
          if (text.includes('products')) {
            await tab.click()
            switchedTab = true
            break
          }
        }
        if (!switchedTab) {
          const beforeTree = await page.evaluate(() => ({
            tables: document.querySelectorAll('.tree-row[data-node="table"]').length,
            cats: document.querySelectorAll('.tree-row[data-node="category"]').length,
            dbs: document.querySelectorAll('.tree-row[data-node="db"]').length,
            searchRows: document.querySelectorAll('.search-row').length,
            overlays: document.querySelectorAll('.overlay').length,
            menus: document.querySelectorAll('.menu').length,
          }))
          console.log('     侧栏状态:', JSON.stringify(beforeTree))

          // 可能残留菜单/遮罩挡住点击：先清掉
          await page.keyboard.press('Escape')
          await new Promise((r) => setTimeout(r, 300))

          // 用 DOM 直接触发（避免被遮挡或被滚动位置影响）
          const opened = await page.evaluate(() => {
            const db = [...document.querySelectorAll('.tree-row[data-node="db"]')].find(
              (el) => el.getAttribute('data-name') === 'dbshell_smoke_test',
            )
            if (!db) return 'no-db'
            db.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            return 'clicked'
          })
          console.log('     展开库:', opened)
          await new Promise((r) => setTimeout(r, 1500))
          const afterExpand = await page.evaluate(() => ({
            cats: document.querySelectorAll('.tree-row[data-node="category"]').length,
          }))
          console.log('     展开后分类数:', afterExpand.cats)

          // 分类可能是展开状态：点一下会收起，所以先看表是否已经可见
          const alreadyVisible = await page.evaluate(
            () => document.querySelectorAll('.tree-row[data-node="table"]').length > 0,
          )
          if (!alreadyVisible) {
            await page.evaluate(() => {
              const cat = [...document.querySelectorAll('.tree-row[data-node="category"]')].find(
                (el) => el.getAttribute('data-name') === 'tables',
              )
              cat?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            })
            await new Promise((r) => setTimeout(r, 1500))
          }
          const tableNames = await page.$$eval('.tree-row[data-node="table"]', (els) =>
            els.map((el) => el.getAttribute('data-name')),
          )
          console.log('     侧栏表:', tableNames.join(', '))
          const tableNode = await page.$('.tree-row[data-node="table"][data-name="products"]')
          if (!tableNode) throw new Error('侧栏找不到 products 表')

          // 表节点要能展开出 6 个分组（列/索引/约束/外键/引用/触发器）
          {
            // 表可能已经展开（前面刷新时展开过），已展开就不用再点
            const alreadyOpen = await page.evaluate(
              () => document.querySelectorAll('[data-node="table-group"]').length > 0,
            )
            if (!alreadyOpen) {
              await page.evaluate(() => {
                const row = [...document.querySelectorAll('.tree-row[data-node="table"]')].find(
                  (el) => el.getAttribute('data-name') === 'products',
                )
                row?.querySelector('.caret')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
              })
            }
            await page.waitForSelector('[data-node="table-group"]', { timeout: 20000 })
            await new Promise((r) => setTimeout(r, 800))
            const treeGroups = await page.$$eval('[data-node="table-group"]', (els) =>
              els.map((el) => el.getAttribute('data-group')),
            )
            console.log(`9x. 表的二级分组: ${treeGroups.join(', ')}`)
            if (treeGroups.length !== 6) throw new Error(`表的二级分组应为 6 个，实际 ${treeGroups.length}`)

            // 六个分组要有各自的颜色，便于区分
            const groupColors = await page.$$eval('[data-node="table-group"]', (els) =>
              els.map((el) => ({
                group: el.getAttribute('data-group'),
                color: getComputedStyle(el.querySelector('.tree-icon')).color,
              })),
            )
            const uniqueColors = new Set(groupColors.map((item) => item.color))
            console.log(`     分组配色: ${groupColors.map((i) => `${i.group}=${i.color}`).join(' ')}`)
            if (uniqueColors.size !== 6) {
              throw new Error(`六个分组应有 6 种不同颜色，实际 ${uniqueColors.size} 种`)
            }
            // 展开「列」验证三级；已经展开就别再点（再点会收起）
            if ((await page.$$eval('.tree-row[data-node="column"]', (els) => els.length)) === 0) {
              await page.evaluate(() => {
                const g = [...document.querySelectorAll('[data-node="table-group"]')].find(
                  (el) => el.getAttribute('data-group') === 'columns',
                )
                g?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
              })
              await new Promise((r) => setTimeout(r, 900))
            }
            const treeCols = await page.$$eval('[data-node="column"]', (els) => els.length)
            console.log(`     三级「列」内容: ${treeCols} 项`)
            if (!treeCols) throw new Error('展开「列」没有三级内容')
            // 双击索引 → 打开索引设计器，可改可预览
            {
              const hasIndexes = await (async () => {
                // 先展开「索引」分组（默认收起）
                await page.evaluate(() => {
                  const g = [...document.querySelectorAll('[data-node="table-group"]')].find(
                    (el) => el.getAttribute('data-group') === 'indexes',
                  )
                  if (!document.querySelector('[data-node="tree-index"]')) {
                    g?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
                  }
                })
                return page
                  .waitForSelector('[data-node="tree-index"]', { timeout: 8000 })
                  .then(() => true)
                  .catch(() => false)
              })()
              if (hasIndexes) {
                await new Promise((r) => setTimeout(r, 600))
                const indexNames = await page.$$eval('[data-node="tree-index"]', (els) =>
                  els.map((el) => el.getAttribute('data-name')),
                )
                console.log(`     树里的索引: ${indexNames.join(', ')}`)

                const pick = indexNames.find((name) => name !== 'PRIMARY') || indexNames[0]
                const node = await page.$(`[data-node="tree-index"][data-name="${pick}"]`)
                const nb = await node.boundingBox()
                await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2)
                await page.mouse.down()
                await page.mouse.up()
                await page.mouse.down({ clickCount: 2 })
                await page.mouse.up({ clickCount: 2 })
                await page.waitForSelector('.idx-designer', { timeout: 20000 })
                await new Promise((r) => setTimeout(r, 1000))
                const designerRows = await page.$$eval('[data-index-row]', (els) =>
                  els.map((el) => el.getAttribute('data-index-row')),
                )
                const active = await page
                  .$eval('.idx-list-row.active .idx-name', (el) => el.textContent.trim())
                  .catch(() => '')
                console.log(`     索引设计器: ${designerRows.length} 个索引，选中 ${active}`)
                if (!designerRows.length) throw new Error('索引设计器没有列出索引')
                if (active !== pick) throw new Error(`双击没有定位到索引 ${pick}`)
                // 字段逐行编辑：可单独设排序顺序（ASC/DESC）
                {
                  const colRows = await page.$$eval('[data-index-col-row]', (els) => els.length)
                  const orders = await page.$$eval('[data-index-col-order]', (els) =>
                    els.map((el) => el.value),
                  )
                  console.log(`     字段行: ${colRows} 行，排序: ${orders.join(', ')}`)
                  if (!colRows) throw new Error('索引设计器没有字段行')
                  if (!orders.length) throw new Error('字段没有「排序顺序」下拉')

                  // 把最后一行改成 DESC，SQL 里应出现 DESC
                  const lastIndex = String(colRows - 1)
                  await page.select(`[data-index-col-order="${lastIndex}"]`, 'DESC')
                  await new Promise((r) => setTimeout(r, 1500))
                  const orderSql = await page
                    .$eval('[data-index-preview]', (el) => el.textContent || '')
                    .catch(() => '')
                  console.log(`     DESC 预览: ${orderSql.replace(/\s+/g, ' ').slice(0, 80)}`)
                  if (!orderSql.includes('DESC')) throw new Error('选择 DESC 后 SQL 里没有 DESC')

                  // 加一行再删掉，验证 + − 按钮
                  await page.click('[data-index-col-add]')
                  await new Promise((r) => setTimeout(r, 500))
                  const added = await page.$$eval('[data-index-col-row]', (els) => els.length)
                  if (added !== colRows + 1) throw new Error('「+」没有新增字段行')
                  await page.click('[data-index-col-remove]')
                  await new Promise((r) => setTimeout(r, 500))
                  const removed = await page.$$eval('[data-index-col-row]', (els) => els.length)
                  if (removed !== colRows) throw new Error('「−」没有删除字段行')
                  console.log(`     + / − 正常（${colRows} → ${added} → ${removed}）`)

                  // 按钮要有中文说明且文字居中
                  const actionButtons = await page.$$eval('.col-action', (els) =>
                    els.map((el) => {
                      const computed = getComputedStyle(el)
                      return {
                        text: (el.textContent || '').trim(),
                        centered: computed.justifyContent === 'center' || computed.textAlign === 'center',
                      }
                    }),
                  )
                  console.log(`     操作按钮: ${actionButtons.map((b) => b.text).join(' / ')}`)
                  if (actionButtons.length !== 4) throw new Error(`操作按钮应有 4 个，实际 ${actionButtons.length}`)
                  for (const button of actionButtons) {
                    if (!/[\u4e00-\u9fa5]/.test(button.text)) {
                      throw new Error(`按钮「${button.text}」没有中文说明`)
                    }
                    if (!button.centered) throw new Error(`按钮「${button.text}」文字没有居中`)
                  }
                }

                await shot('09y-索引设计器')
                await page.keyboard.press('Escape')
                await new Promise((r) => setTimeout(r, 500))
              }
            }
            await shot('09x-表三级结构')
            // 全部收起，免得影响后面的点击
            await page.evaluate(() => {
              const row = [...document.querySelectorAll('.tree-row[data-node="table"]')].find(
                (el) => el.getAttribute('data-name') === 'products',
              )
              row?.querySelector('.caret')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            })
            await new Promise((r) => setTimeout(r, 600))
          }

          await tableNode.click()
          await page.waitForSelector('.grid tbody tr', { timeout: 25000 })
        }
        await new Promise((r) => setTimeout(r, 1200))
        const tabTitles = await page.$$eval('.tab', (els) => els.map((el) => el.textContent.trim()))
        console.log('     当前标签:', tabTitles.join(' | '))
        await page.waitForSelector('.view-switch button', { timeout: 20000 })
        const switched = await page.evaluate(() => {
          const btn = [...document.querySelectorAll('.view-switch button')].find((el) =>
            (el.textContent || '').includes('结构'),
          )
          if (!btn) return false
          btn.click()
          return true
        })
        if (!switched) throw new Error('找不到「结构」切换按钮')
        await page.waitForFunction(
          () => document.querySelectorAll('[data-struct-column]').length > 0,
          { timeout: 25000 },
        )
        const columnRows = await page.$$eval('[data-struct-column]', (els) =>
          els.map((el) => el.getAttribute('data-struct-column')),
        )
        console.log(`9l4. 结构页列: ${columnRows.join(', ')}`)
        if (!columnRows.length) throw new Error('结构页没有可编辑的列')

        const priceRow = await page.$('[data-struct-column="price"]')
        const prb = await priceRow.boundingBox()
        await page.mouse.move(prb.x + prb.width / 2, prb.y + prb.height / 2)
        await page.mouse.down()
        await page.mouse.up()
        await page.mouse.down({ clickCount: 2 })
        await page.mouse.up({ clickCount: 2 })
        await page.waitForSelector('.modal', { timeout: 15000 })
        await new Promise((r) => setTimeout(r, 800))
        const editorOpen = await page.$('[data-column-name]')
        console.log(`     列编辑弹窗: ${Boolean(editorOpen)}`)
        if (!editorOpen) throw new Error('双击列没有打开编辑器')
        // 没改动时预览应为空（不该误报变更）
        const emptyPreview = await page.$eval('[data-column-preview]', (el) => el.textContent).catch(() => '')
        console.log(`     未改动时预览: "${(emptyPreview || '').replace(/\s+/g, ' ').slice(0, 30)}"`)

        // 改了字段要自动重算预览（不用点「重新预览」）
        {
          await page.click('[data-column-comment]')
          await page.keyboard.down('Control')
          await page.keyboard.press('a')
          await page.keyboard.up('Control')
          await page.keyboard.type('冒烟测试注释', { delay: 12 })
          await new Promise((r) => setTimeout(r, 1600))
          const autoPreview = await page
            .$eval('[data-column-preview]', (el) => el.textContent || '')
            .catch(() => '')
          console.log(`     改注释后自动预览: ${autoPreview.replace(/\s+/g, ' ').slice(0, 60)}`)
          if (!autoPreview.includes('冒烟测试注释')) {
            throw new Error('改动后预览没有自动更新')
          }
        }

        await shot('09l4-列编辑器')
        await page.keyboard.press('Escape')
        await new Promise((r) => setTimeout(r, 400))
      }

      // 前面切到了表标签，这里切回诊断继续后面的 binlog 用例
      {
        const diagTabs = await page.$$('.tab')
        for (const tab of diagTabs) {
          const text = await tab.evaluate((el) => el.textContent || '')
          if (text.includes('诊断')) {
            await tab.click()
            break
          }
        }
        await page.waitForSelector('[data-diag-tab="binlog"]', { timeout: 20000 })
      }

      await page.click('[data-diag-tab="binlog"]')
      await new Promise((r) => setTimeout(r, 1600))
      const binlogFiles = await page.$$eval('.binlog-file', (els) => els.length)
      console.log(`    binlog 文件数: ${binlogFiles}`)
      if (binlogFiles > 0) {
        await page.click('.binlog-file')
        await new Promise((r) => setTimeout(r, 1800))
        const eventRows = await page.$$eval('.binlog-events .tool-table tbody tr', (trs) => trs.length)
        console.log(`    binlog 事件数: ${eventRows}`)
        if (eventRows === 0) throw new Error('binlog 事件没有渲染（可能被空态遮住）')
      }
      await shot('09m-binlog')

      // ---- binlog 自动回滚：造删除 → 生成回滚 SQL → 执行 → 数据回来 ----
      {
        const connId = (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id
        const runSql = (sql, database) =>
          fetch(`${BASE}/api/query`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ connectionId: connId, database, sql }),
          }).then((r) => r.json())

        await runSql(
          'DROP TABLE IF EXISTS rb_smoke; ' +
            'CREATE TABLE rb_smoke (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(30), memo VARCHAR(40));',
          targetDb,
        )
        await runSql("INSERT INTO rb_smoke (name, memo) VALUES ('甲', '备注A'), ('乙', NULL);", targetDb)
        await new Promise((r) => setTimeout(r, 1500))
        const rollbackWindowStart = new Date()
        await new Promise((r) => setTimeout(r, 1200))
        await runSql('DELETE FROM rb_smoke WHERE id = 1;', targetDb)
        const afterDelete = await runSql('SELECT COUNT(*) FROM rb_smoke;', targetDb)
        const rowsAfterDelete = Number(afterDelete.statements[0].rows[0][0])

        await page.click('[data-diag-tab="rollback"]')
        await new Promise((r) => setTimeout(r, 2000))
        const fileChips = await page.$$('[data-rb-file]')
        if (!fileChips.length) throw new Error('回滚页没有 binlog 文件可选')
        await fileChips[0].click()
        await new Promise((r) => setTimeout(r, 1200))

        const setValue = async (selector, value) => {
          await page.evaluate(
            (sel, val) => {
              const el = document.querySelector(sel)
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
              setter.call(el, val)
              el.dispatchEvent(new Event('input', { bubbles: true }))
            },
            selector,
            value,
          )
        }
        const pad = (n) => String(n).padStart(2, '0')
        const toLocal = (d) =>
          `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
          `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
        await setValue('[data-rb-start]', toLocal(rollbackWindowStart))
        await setValue('[data-rb-stop]', toLocal(new Date()))
        await setValue('[data-rb-tables]', 'rb_smoke')
        await page.click('[data-action="rollback-preview"]')
        await page.waitForFunction(
          () => document.querySelectorAll('.rb-item').length > 0 || document.querySelector('.rb-empty'),
          { timeout: 60000 },
        )
        const rbItems = await page.$$eval('.rb-item', (els) =>
          els.map((el) => el.textContent.replace(/\s+/g, ' ').trim()),
        )
        console.log(`9o. 回滚语句 ${rbItems.length} 条: ${rbItems[0]?.slice(0, 70) ?? '（空）'}`)
        if (!rbItems.length) throw new Error('没有生成回滚语句')
        if (!rbItems[0].includes('INSERT')) throw new Error('删除操作应生成 INSERT 回滚语句')
        await shot('09o-回滚预览')

        await page.click('[data-action="rollback-execute"]')
        await new Promise((r) => setTimeout(r, 3500))
        const restored = await runSql('SELECT COUNT(*) FROM rb_smoke;', targetDb)
        const rowsRestored = Number(restored.statements[0].rows[0][0])
        console.log(`    删除后 ${rowsAfterDelete} 行 → 回滚后 ${rowsRestored} 行`)
        if (rowsRestored !== 2) throw new Error(`回滚后行数不对：期望 2，实际 ${rowsRestored}`)
        const memo = await runSql('SELECT memo FROM rb_smoke WHERE id = 1;', targetDb)
        if (String(memo.statements[0].rows[0][0]) !== '备注A') throw new Error('回滚后字段值不对')
        await runSql('DROP TABLE IF EXISTS rb_smoke;', targetDb)
        await shot('09p-回滚完成')
      }

      // ---- 设置弹窗（浏览器模式下没有 preload，检查降级提示）----
      // 桌面版的「视图 → 设置」是发 dbshell:menu 事件，这里直接派发同样的事件
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' }))
      })
      await page.waitForSelector('[data-settings-nav]', { timeout: 15000 })
      const settingsNavs = await page.$$eval('[data-settings-nav]', (els) => els.map((el) => el.textContent.trim()))
      console.log(`9q. 设置分类: ${settingsNavs.join(' | ')}`)
      if (settingsNavs.length !== 3) throw new Error('设置分类数量不对（关于已挪到帮助菜单）')
      const hasStorage = settingsNavs.some((text) => text.includes('数据存储'))
      if (!hasStorage) throw new Error('设置里没有数据存储项')
      // 浏览器模式应给出降级提示，而不是空白
      const degrade = await page.$('.settings-note.warn')
      console.log(`    浏览器模式降级提示: ${degrade ? '有' : '无'}`)
      await shot('09q-设置')
      await page.keyboard.press('Escape')
      await new Promise((r) => setTimeout(r, 400))

      // 关于现在在「帮助 → 关于 DBShell」，桌面版菜单派发 'about' 事件打开
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'about' }))
      })
      await page.waitForSelector('[data-dialog="about"]', { timeout: 15000 })
      const aboutText = await page.$eval('[data-dialog="about"]', (el) => el.textContent.replace(/\s+/g, ' '))
      if (!aboutText.includes('版本')) throw new Error('关于弹窗没有版本信息')
      await page.keyboard.press('Escape')
      await new Promise((r) => setTimeout(r, 400))

      // ---- SQL 性能分析 ----
      // 诊断面板占着当前标签，先切回一个查询标签才有编辑器
      const queryTabs = await page.$$('.tab')
      for (const tab of queryTabs) {
        const text = await tab.evaluate((el) => el.textContent || '')
        if (text.includes('查询')) {
          await tab.click()
          break
        }
      }
      await page.waitForSelector('.cm-content', { timeout: 15000 })
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type('SELECT * FROM products WHERE name LIKE \'%键%\' ORDER BY price DESC;')
      await new Promise((r) => setTimeout(r, 300))
      await page.click('[data-action="analyze-sql"]')
      await page.waitForSelector('.modal', { timeout: 20000 })
      await page.waitForFunction(
        () => document.querySelectorAll('.analyze-plan').length > 0 || document.querySelectorAll('.tool-empty').length > 0,
        { timeout: 20000 },
      )
      const planText = await page.$eval('.analyze-plan', (el) => el.textContent || '').catch(() => '')
      console.log(`9n. 性能分析: 计划 ${planText.length} 字符`)
      if (!planText.length) throw new Error('性能分析没有显示执行计划')
      await shot('09n-性能分析')
      await page.keyboard.press('Escape')
      await new Promise((r) => setTimeout(r, 400))

      // ---- 整体事务开关：失败即全部回滚 ----
      const txLabel = async () =>
        page.$eval('.btn[data-action="toggle-transaction"]', (el) => (el.textContent || '').trim())
      const dbRowCount = async (sql) => {
        const res = await fetch(`${BASE}/api/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionId: (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id,
            database: targetDb,
            sql,
          }),
        })
        const json = await res.json()
        return Number(json.statements[0].rows[0][0])
      }
      console.log(`9e. 事务开关默认值: ${await txLabel()}`)
      const beforeTx = await dbRowCount('SELECT COUNT(*) FROM products;')

      await page.click('.btn[data-action="toggle-transaction"]')
      const txOn = await txLabel()
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type(
        [
          "INSERT INTO products (code, name) VALUES ('TX-1', '事务行1');",
          'INSERT INTO missing_table_zzz (a) VALUES (1);',
        ].join('\n'),
      )
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await page.waitForSelector('.notice-bar', { timeout: 25000 })
      await new Promise((r) => setTimeout(r, 600))
      const txNotices = await page.$$eval('.notice-bar', (els) =>
        els.map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()),
      )
      const rolledBackNotice = txNotices.some((text) => text.includes('已回滚'))
      const afterTx = await dbRowCount('SELECT COUNT(*) FROM products;')
      console.log(
        `    整体事务(${txOn}): 回滚提示=${rolledBackNotice}，products ${beforeTx} → ${afterTx} 行（应不变）`,
      )
      if (!rolledBackNotice) throw new Error('整体事务没有给出回滚提示')
      if (afterTx !== beforeTx) throw new Error(`整体事务没有回滚：${beforeTx} → ${afterTx}`)
      await shot('09e-整体事务回滚')

      // 关掉整体事务，同样的脚本应该留下失败前的那行
      await page.click('.btn[data-action="toggle-transaction"]')
      console.log(`    关掉后: ${await txLabel()}`)
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type("INSERT INTO products (code, name) VALUES ('TX-2', '自动提交行');\nINSERT INTO missing_table_zzz (a) VALUES (1);")
      await new Promise((r) => setTimeout(r, 200))
      await runQuery()
      await new Promise((r) => setTimeout(r, 2500))
      const afterAuto = await dbRowCount('SELECT COUNT(*) FROM products;')
      console.log(`    自动提交: products ${afterTx} → ${afterAuto} 行（应 +1）`)
      if (afterAuto !== afterTx + 1) throw new Error(`自动提交没有保留失败前的修改：${afterTx} → ${afterAuto}`)
      await fetch(`${BASE}/api/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: (await (await fetch(`${BASE}/api/connections`)).json()).connections[0].id,
          database: targetDb,
          sql: "DELETE FROM products WHERE code IN ('TX-1','TX-2');",
        }),
      })

      // 大结果集：验证虚拟滚动与截断提示
      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type(
        "SET SESSION cte_max_recursion_depth = 10000; WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM seq WHERE n < 5999) SELECT n, REPEAT('x', 40) AS filler FROM seq;",
      )
      await runQuery()
      await page.waitForFunction(() => document.querySelectorAll('.grid tbody tr').length > 0, { timeout: 40000 })
      const big = await page.evaluate(() => {
        const wrap = document.querySelector('.grid-wrap')
        return {
          domRows: document.querySelectorAll('.grid tbody tr').length,
          notice: document.querySelector('.notice-bar')?.textContent || '',
          scrollHeight: wrap?.scrollHeight,
          clientHeight: wrap?.clientHeight,
        }
      })
      console.log(`5b. 6000 行结果：DOM 行节点 ${big.domRows}，滚动高度 ${big.scrollHeight}/${big.clientHeight}`)
      console.log(`    截断提示: ${big.notice ? big.notice.slice(0, 60) : '（缺失！）'}`)
      if (!big.notice) throw new Error('大结果集没有出现截断提示')
      if (big.domRows > 200) throw new Error(`虚拟滚动失效：DOM 里有 ${big.domRows} 行`)

      await page.evaluate(() => {
        const wrap = document.querySelector('.grid-wrap')
        if (wrap) wrap.scrollTop = wrap.scrollHeight
      })
      await new Promise((r) => setTimeout(r, 300))
      const lastRow = await page.evaluate(() => {
        const cells = [...document.querySelectorAll('.grid tbody td.rownum')]
        return cells.length ? cells[cells.length - 1].textContent : ''
      })
      console.log('    滚到底部最后一行行号:', lastRow)
      if (Number(lastRow) < 4900) throw new Error(`虚拟滚动对齐异常，底部行号只有 ${lastRow}`)
      await shot('05b-大结果集')

      await page.click('.cm-content')
      await selectAllInEditor()
      await page.keyboard.type('SELEC * FROM definitely_not_a_table;')
      await runQuery()
      await page.waitForSelector('.msg-card.error', { timeout: 15000 })
      console.log('6. 错误视图:', (await page.$eval('.msg-card.error .msg-body', (el) => el.textContent))?.slice(0, 50))
      await shot('06-错误提示')

      await clickByText('.btn', '新建连接')
      await page.waitForSelector('.modal', { timeout: 5000 })
      await shot('07-新建连接弹窗')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 })
      console.log('7. 连接弹窗可打开/关闭')
    }
  } catch (err) {
    failures.push(err.message)
    try {
      await shot('99-失败现场')
    } catch {}
    console.error('× 失败:', err.message)
  } finally {
    await browser.close()
  }

  if (consoleErrors.length) {
    console.log('\n浏览器控制台错误:')
    for (const line of consoleErrors) console.log('  -', line)
  }
  console.log(failures.length === 0 ? '\n界面冒烟测试通过' : `\n界面冒烟测试失败（${failures.length} 项）`)
  process.exit(failures.length === 0 ? 0 : 1)
}

main()