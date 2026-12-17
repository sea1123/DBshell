/**
 * 删除连接 → connections.json 同步（回归测试）。
 *
 * 场景（用户反馈）：侧栏「⋯ → 删除连接 → 确认删除」之后，
 * 本机 connections.json 里也要同步少掉这条，而不是等重启/下次写入才生效。
 *
 * 本脚本起临时服务 + 独立数据目录，造两条 SQLite 连接，然后用界面删掉一条，
 * 直接读 connections.json 校验：
 *   1. 被删的连接不在文件里；另一条还在；updatedAt 被刷新（确实是这次删除写的盘）；
 *   2. 再删最后一条，文件里 connections 变成 []；
 *   3. 两个服务共用一个数据目录时（桌面版开两个窗口的等价场景）：
 *      另一个进程早就读过列表，删除后它也必须看到「少了一条」，
 *      而且它之后新增连接时不能把删掉的连接写回来。
 *      —— 以前 store.js 有进程内缓存，最后这条会失败（删掉的连接被旧列表覆盖回文件）。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-connection-delete.mjs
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
const PORT = Number(process.env.PORT || 3135)
const PORT2 = PORT + 1
const BASE = `http://127.0.0.1:${PORT}`
const BASE2 = `http://127.0.0.1:${PORT2}`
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

async function waitForServer(url) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${url}/api/meta`)
      if (res.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(150)
  }
  throw new Error(`服务没起来：${url}`)
}

async function makeSqliteDb(file, table) {
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const db = new SQL.Database()
  db.run(`create table ${table}(id integer primary key, name text)`)
  fs.writeFileSync(file, Buffer.from(db.export()))
  db.close()
}

async function addConnection(base, name, file) {
  const res = await fetch(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, driver: 'sqlite', file }),
  })
  if (!res.ok) throw new Error(`创建连接失败：${await res.text()}`)
  return (await res.json()).connection
}

async function listConnections(base) {
  return (await (await fetch(`${base}/api/connections`)).json()).connections
}

function readStore(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'connections.json'), 'utf8'))
}

/** 点侧栏某一行的「⋯」，再点菜单里的「删除连接」，最后确认 */
async function deleteViaUi(page, connName) {
  const opened = await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.conn-row')].find(
      (el) => el.querySelector('.conn-name')?.textContent?.trim() === name,
    )
    if (!row) return false
    const more = row.querySelector('.conn-actions .mini-btn') || row.querySelector('.mini-btn')
    if (!more) return false
    more.click()
    return true
  }, connName)
  if (!opened) throw new Error(`找不到连接「${connName}」的更多按钮`)
  await page.waitForSelector('.menu', { timeout: 5000 })

  const clicked = await page.evaluate(() => {
    const item = [...document.querySelectorAll('.menu [role="menuitem"], .menu button, .menu div')].find(
      (el) => el.textContent?.trim() === '删除连接',
    )
    if (!item) return false
    item.click()
    return true
  })
  if (!clicked) throw new Error('菜单里没有「删除连接」')
  await page.waitForSelector('.modal', { timeout: 5000 })

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.modal .btn')].find(
      (el) => el.textContent?.trim() === '确认删除',
    )
    if (btn) btn.click()
  })
  // 等侧栏那行消失
  await page.waitForFunction(
    (name) =>
      ![...document.querySelectorAll('.conn-row .conn-name')].some(
        (el) => el.textContent?.trim() === name,
      ),
    { timeout: 8000 },
    connName,
  )
  await sleep(200)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-del-'))
  const dbA = path.join(dataDir, 'a.db')
  const dbB = path.join(dataDir, 'b.db')
  const dbC = path.join(dataDir, 'c.db')
  await makeSqliteDb(dbA, 'demo_a')
  await makeSqliteDb(dbB, 'demo_b')
  await makeSqliteDb(dbC, 'demo_c')

  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  const env2 = { ...env, PORT: String(PORT2) }
  const server2 = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: env2,
    stdio: 'ignore',
    windowsHide: true,
  })

  let browser
  try {
    await waitForServer(BASE)
    await waitForServer(BASE2)
    const a = await addConnection(BASE, '测试连接 A', dbA)
    const b = await addConnection(BASE, '测试连接 B', dbB)

    const before = readStore(dataDir)
    check(before.connections.length === 2, '文件里先有 2 条连接')
    const beforeUpdatedAt = before.updatedAt

    // 第二个进程先读一遍列表（模拟另一个窗口/另一个实例已加载过连接列表）
    const primed = await listConnections(BASE2)
    check(primed.length === 2, '另一个实例先看到 2 条连接')

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1300, height: 860 },
    })
    const page = await browser.newPage()
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(BASE, { waitUntil: 'networkidle2' })
    await page.waitForSelector('.conn-row', { timeout: 10000 })
    check((await page.$$('.conn-row')).length === 2, '侧栏显示 2 条连接')

    await sleep(1100) // 让 updatedAt 和创建时区分开
    console.log('\n1. 界面删掉「测试连接 A」')
    await deleteViaUi(page, '测试连接 A')

    const after = readStore(dataDir)
    check(
      after.connections.length === 1,
      `connections.json 只剩 1 条（实际 ${after.connections.length} 条）`,
    )
    check(
      !after.connections.some((c) => c.id === a.id || c.name === '测试连接 A'),
      '被删的「测试连接 A」已从 connections.json 里消失',
    )
    check(after.connections.some((c) => c.id === b.id), '「测试连接 B」还在文件里')
    check(after.updatedAt !== beforeUpdatedAt, '文件 updatedAt 被刷新（确认这次删除真的写了盘）')

    const listed = await listConnections(BASE)
    check(
      listed.length === 1 && listed[0].id === b.id,
      '接口返回的连接列表也是 1 条',
    )
    await page.screenshot({ path: path.join(SHOT_DIR, 'delete-connection-after.png') })

    console.log('\n2. 另一个实例（同一个数据目录）也要立刻看到删除结果')
    const seenByOther = await listConnections(BASE2)
    check(
      seenByOther.length === 1 && seenByOther[0].id === b.id,
      `另一个实例看到 1 条（实际 ${seenByOther.length} 条）`,
    )
    check(!seenByOther.some((c) => c.id === a.id), '另一个实例里没有已删除的连接')

    // 关键回归：另一个实例再写文件时，不能把删掉的连接写回来
    const c = await addConnection(BASE2, '测试连接 C', dbC)
    const afterSecondWrite = readStore(dataDir)
    check(
      !afterSecondWrite.connections.some((x) => x.id === a.id || x.name === '测试连接 A'),
      '另一个实例新增连接后，被删的「测试连接 A」没有复活',
    )
    check(
      afterSecondWrite.connections.length === 2 &&
        afterSecondWrite.connections.some((x) => x.id === b.id) &&
        afterSecondWrite.connections.some((x) => x.id === c.id),
      '文件里是「测试连接 B + 测试连接 C」共 2 条',
    )

    console.log('\n3. 继续用界面删到空')
    await deleteViaUi(page, '测试连接 B')
    const remain = readStore(dataDir)
    check(
      remain.connections.length === 1 && remain.connections[0].id === c.id,
      '删掉 B 后文件里只剩 C',
    )
    const empty = await (await fetch(`${BASE2}/api/connections/${c.id}`, { method: 'DELETE' })).json()
    check(empty.ok === true, '通过接口删掉最后一条')
    const finalStore = readStore(dataDir)
    check(finalStore.connections.length === 0, 'connections.json 的 connections 变成 []')
    check(
      !fs.readFileSync(path.join(dataDir, 'connections.json'), 'utf8').includes('测试连接'),
      '文件里查不到任何被删连接的名字（包括密码等字段）',
    )
    check(consoleErrors.length === 0, `没有页面报错${consoleErrors.length ? `：${consoleErrors.join('；')}` : ''}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.kill()
    server2.kill()
  }

  console.log('')
  if (failures.length) {
    console.log(`✗ ${failures.length} 项未通过：`)
    for (const item of failures) console.log(`  - ${item}`)
    process.exit(1)
  }
  console.log('✓ 全部通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
