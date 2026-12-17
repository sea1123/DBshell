/**
 * 自动回滚页 UI 自检（无头 Chrome）：
 *   1. MySQL：诊断 → 自动回滚，显示 MySQL binlog 来源、binlog 文件下拉、生成按钮
 *   2. Oracle PDB 未开补充日志：说明在哪里执行 / 完整切容器脚本 / 一键在查询页打开
 *   3. SQLite：没有 binlog 页签，自动回滚页显示 .bak 备份与「从 .bak 恢复」
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001；脚本会临建一个 SQLite 连接（结束时删除）。
 * 用法：node scripts/verify-rollback-ui.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const SQLITE_NAME = '__Rollback UI SQLite__'

const failures = []
const consoleErrors = []

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

async function api(pathname, init) {
  const response = await fetch(`${BASE}${pathname}`, {
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    ...init,
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`${pathname} 失败：${json?.error?.message || response.status}`)
  return json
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

const require = createRequire(import.meta.url)
const initSqlJs = require('sql.js')

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-rollback-ui-'))
  const file = path.join(dir, 'ui.db')
  const SQL = await initSqlJs({
    locateFile: () => path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm'),
  })
  const seed = new SQL.Database()
  seed.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)')
  seed.run("INSERT INTO t VALUES (1, 'a')")
  fs.writeFileSync(file, Buffer.from(seed.export()))
  seed.close()

  const created = await api('/api/connections', {
    method: 'POST',
    body: JSON.stringify({
      name: SQLITE_NAME,
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file,
    }),
  })
  const sqliteId = created.connection?.id || created.id

  // 写入一行 → 触发 .bak
  await api('/api/query', {
    method: 'POST',
    body: JSON.stringify({ connectionId: sqliteId, sql: "INSERT INTO t VALUES (2, 'b')" }),
  })

  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/favicon/i.test(msg.text())) consoleErrors.push(`console.error: ${msg.text()}`)
  })
  page.on('dialog', (dialog) => void dialog.accept())

  let fakeRollback = null
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    if (fakeRollback && request.method() === 'POST' && request.url().endsWith('/api/rollback/info')) {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(fakeRollback),
      })
      return
    }
    void request.continue()
  })

  const shot = async (name) => {
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) })
    console.log(`   截图 → shots/${name}.png`)
  }

  const waitDiagnoseEnabled = async () => {
    await page.waitForFunction(
      () => {
        const button = document.querySelector('[data-action="open-diagnose"]')
        return button && !button.disabled
      },
      { timeout: 20000 },
    )
  }

  const clickConnection = async (text) => {
    const handle = await page.evaluateHandle(
      (label) =>
        [...document.querySelectorAll('.conn-row[data-node="conn"]')].find((el) => el.textContent?.includes(label)) ??
        null,
      text,
    )
    const element = handle.asElement()
    if (!element) throw new Error(`侧栏找不到连接「${text}」`)
    await element.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }

  const openRollbackTab = async () => {
    await waitDiagnoseEnabled()
    await page.click('[data-action="open-diagnose"]')
    await page.waitForSelector('[data-diag-tab="rollback"]', { timeout: 15000 })
    await page.click('[data-diag-tab="rollback"]')
    await page.waitForSelector('.rollback-head', { timeout: 15000 })
  }

  try {
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    await page.waitForSelector('.conn-row[data-node="conn"]', { timeout: 20000 })
    const firstConn = await page.$('.conn-row[data-node="conn"]')
    if (firstConn) await firstConn.click()

    console.log('1. MySQL：自动回滚页显示 binlog 来源')
    await openRollbackTab()
    await page.waitForFunction(
      () => document.querySelector('.rollback-head')?.textContent?.includes('MySQL binlog'),
      { timeout: 20000 },
    )
    const mysqlInfo = await page.evaluate(() => ({
      head: document.querySelector('.rollback-head')?.textContent || '',
      files: document.querySelectorAll('[data-rb-file] option').length,
      hasPreview: Boolean(document.querySelector('[data-action="rollback-preview"]')),
      hasRestore: Boolean(document.querySelector('[data-action="rollback-restore"]')),
    }))
    check(mysqlInfo.head.includes('MySQL binlog'), 'MySQL 显示 binlog 来源')
    check(mysqlInfo.files > 0, `MySQL 显示 binlog 文件下拉（${mysqlInfo.files} 个）`)
    check(mysqlInfo.hasPreview, 'MySQL 有「生成回滚 SQL」按钮')
    check(!mysqlInfo.hasRestore, 'MySQL 不显示 SQLite 的 .bak 恢复按钮')
    await shot('verify-rollback-01-mysql')

    console.log('2. Oracle PDB：未开补充日志时说明「在哪里执行」+ 一键在查询页打开')
    fakeRollback = {
      ok: true,
      available: false,
      source: 'logminer',
      label: 'Oracle LogMiner',
      reason: '没有开启最小补充日志（SUPPLEMENTAL_LOG_DATA_MIN=NO）',
      hint:
        'LogMiner 至少需要最小补充日志，否则用户表的 DML 不会出现在 V$LOGMNR_CONTENTS 里。' +
        '在 DBShell 里点顶栏「新建查询」，把下面整段执行一次，再回本页点「刷新」。' +
        '需要 SYSDBA 或 DBA 公共用户（如 SYSTEM）。',
      setupSql: [
        '-- 在 DBShell 里：顶栏「新建查询」→ 粘贴整段 → Ctrl+Enter 执行',
        '',
        '-- 1) 当前会话临时切到 CDB 根容器（只影响这次执行，不改连接配置）',
        'ALTER SESSION SET CONTAINER = CDB$ROOT;',
        '',
        '-- 2) 开启最小补充日志',
        'ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;',
        '',
        '-- 3) 切回当前 PDB（LogMiner 回滚要在 FREEPDB1 里挖，别留在根容器）',
        'ALTER SESSION SET CONTAINER = "FREEPDB1";',
      ].join('\n'),
      warnings: ['SUPPLEMENTAL_LOG_DATA_MIN=NO'],
      notes: ['LogMiner 读的是 redo，不是 UNDO；已提交的 INSERT / UPDATE / DELETE 都能生成 SQL_UNDO。'],
    }
    await page.click('.rb-refresh')
    await page.waitForSelector('.rb-error', { timeout: 15000 })
    const fakeInfo = await page.evaluate(() => ({
      text: document.querySelector('.rollback-box')?.textContent || '',
      hasCopy: Boolean(document.querySelector('[data-action="copy-rollback-setup"]')),
      hasSetup: Boolean(document.querySelector('.rb-setup pre')),
    }))
    check(fakeInfo.text.includes('没有开启最小补充日志'), '不可用页显示原因')
    check(fakeInfo.text.includes('顶栏「新建查询」'), 'hint 说明了在 DBShell 哪里执行')
    check(fakeInfo.text.includes('ALTER SESSION SET CONTAINER = CDB$ROOT'), '开启步骤带切容器的完整脚本')
    check(fakeInfo.hasCopy && fakeInfo.hasSetup, '不可用页显示开启步骤与复制按钮')
    await shot('verify-rollback-02-unavailable')
    const hasOpen = Boolean(await page.$('[data-action="load-rollback-setup"]'))
    check(hasOpen, '不可用页有「在查询页打开」按钮')
    if (hasOpen) {
      const tabsBefore = await page.$$eval('.tab', (els) => els.length)
      await page.click('[data-action="load-rollback-setup"]')
      await page.waitForFunction(
        (count) => document.querySelectorAll('.tab').length === count + 1,
        { timeout: 15000 },
        tabsBefore,
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      const loaded = await page.evaluate(() => ({
        activeTab: document.querySelector('.tab.active')?.textContent || '',
        editorText: document.querySelector('.cm-content')?.innerText || '',
      }))
      check(loaded.activeTab.includes('诊断载入'), `开启步骤打开成查询页（实际：${loaded.activeTab.trim() || '无'}）`)
      check(loaded.editorText.includes('CDB$ROOT'), '查询页里带着切容器 + 开启 SQL')
      await shot('verify-rollback-02b-setup-query')
    }

    // 「在查询页打开」会切到新标签；切回诊断标签后要重新点「自动回滚」子页签
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.tab')].find((el) => (el.textContent || '').includes('诊断'))
      tab?.click()
    })
    await page.waitForSelector('[data-diag-tab="rollback"]', { timeout: 15000 })
    await page.click('[data-diag-tab="rollback"]')
    await page.waitForSelector('.rb-refresh', { timeout: 15000 })
    await new Promise((resolve) => setTimeout(resolve, 300))

    fakeRollback = null
    await page.click('.rb-refresh')
    await page.waitForFunction(
      () => document.querySelector('.rollback-head')?.textContent?.includes('MySQL binlog'),
      { timeout: 20000 },
    )
    check(true, '刷新后恢复为真实 MySQL 能力')

    console.log('3. SQLite：无 binlog 页签，显示 .bak 恢复')
    const closeAll = await page.$('[data-action="close-all-tabs"]')
    if (closeAll) await closeAll.click()
    await clickConnection(SQLITE_NAME)
    await openRollbackTab()
    await page.waitForFunction(
      () => document.querySelector('.rollback-head')?.textContent?.includes('SQLite'),
      { timeout: 20000 },
    )
    const sqliteInfo = await page.evaluate(() => ({
      head: document.querySelector('.rollback-head')?.textContent || '',
      hasBinlogTab: Boolean(document.querySelector('[data-diag-tab="binlog"]')),
      hasRestore: Boolean(document.querySelector('[data-action="rollback-restore"]')),
      hasFileSelect: Boolean(document.querySelector('[data-rb-file]')),
      setup: document.querySelector('.rb-backup')?.textContent || '',
    }))
    check(!sqliteInfo.hasBinlogTab, 'SQLite 不显示 binlog 页签')
    check(sqliteInfo.head.includes('SQLite'), 'SQLite 显示 .bak 来源')
    check(sqliteInfo.hasRestore, 'SQLite 显示「从 .bak 恢复」按钮')
    check(!sqliteInfo.hasFileSelect, 'SQLite 不显示 binlog 文件下拉')
    check(/\.bak/.test(sqliteInfo.setup), '.bak 备份信息可见')
    await shot('verify-rollback-03-sqlite')

    console.log('4. SQLite：点恢复后数据回到 .bak 备份点')
    await page.click('[data-action="rollback-restore"]')
    await page.waitForFunction(
      () => document.body.textContent?.includes('已从 .bak 恢复'),
      { timeout: 20000 },
    )
    const after = await api('/api/query', {
      method: 'POST',
      body: JSON.stringify({ connectionId: sqliteId, sql: 'SELECT COUNT(*) AS n FROM t' }),
    })
    const count = Number(after.statements?.[0]?.rows?.[0]?.[0])
    check(count === 1, `恢复后只剩备份时的 1 行（实际 ${count}）`)
  } finally {
    await browser.close()
    try {
      await fetch(`${BASE}/api/connections/${sqliteId}`, { method: 'DELETE' })
    } catch {
      /* 清理失败不覆盖主结论 */
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('5. 控制台无报错')
  check(consoleErrors.length === 0, consoleErrors.length ? `控制台报错：${consoleErrors.join(' | ')}` : '控制台无报错')

  console.log(`\n${failures.length ? `失败 ${failures.length} 项` : '全部通过'}`)
  if (failures.length) {
    for (const failure of failures) console.log(` - ${failure}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
