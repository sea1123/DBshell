/**
 * 打包版「导入转换」冒烟：启动 release/win-unpacked/DBShell.exe（临时数据目录），
 *   1. 通过打包版内部服务上传 xlsx → 预览 → 生成 SQL，确认 SheetJS / 转换路由已打进包；
 *   2. 通过 CDP 确认页面有「导入转换」入口、preload 保存桥存在并且 IPC 已注册。
 *
 * 前置：npm run dist:win 或 npm run dist:dir。
 * 用法：node scripts/verify-packaged-convert.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { WebSocket } from 'ws'
import * as XLSX from 'xlsx'
import initSqlJs from 'sql.js'

const EXE = path.resolve('release/win-unpacked/DBShell.exe')
const PORT = Number(process.env.CDP_PORT || 9536)
const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

async function waitForTarget() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((response) => response.json())
      const page = targets.find((target) => target.type === 'page' && target.url.startsWith('http://127.0.0.1:'))
      if (page) return page
    } catch {
      /* 还没起来 */
    }
    await sleep(500)
  }
  throw new Error('打包版没有在 40 秒内创建窗口')
}

function createCdp(url) {
  const ws = new WebSocket(url)
  let nextId = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const message = JSON.parse(String(raw))
    if (!message.id || !pending.has(message.id)) return
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  })
  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  return {
    ready,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = (nextId += 1)
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    close() {
      try {
        ws.close()
      } catch {
        /* 忽略 */
      }
    },
  }
}

function buildWorkbook() {
  const wb = XLSX.utils.book_new()
  const rows = [['', 'EXAM_BODYS_CODE', 'EXAM_BODYS_NAME']]
  for (let i = 1; i <= 100; i += 1) rows.push([i, String(i).padStart(3, '0'), `部位${i}`])
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  sheet.B2 = { t: 'n', v: 48, z: '000' }
  XLSX.utils.book_append_sheet(wb, sheet, 'Sheet1')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet2')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

async function jsonFetch(url, init) {
  const res = await fetch(url, init)
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`找不到打包版：${EXE}（先执行 npm run dist:win）`)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-packaged-convert-'))
  const env = { ...process.env, DBSHELL_DATA: dataDir, DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  let cdp
  try {
    const target = await waitForTarget()
    const base = new URL(target.url).origin
    cdp = createCdp(target.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Runtime.enable')
    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
      }
      return result.result?.value
    }

    // 打包版内部服务：转换接口与 SheetJS 是否真的可用
    const sqliteFile = path.join(dataDir, 'packaged-convert.db')
    const require = createRequire(import.meta.url)
    const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
    const SQL = await initSqlJs({ locateFile: () => wasm })
    const seed = new SQL.Database()
    seed.run(`CREATE TABLE exam_body_part (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      EXAM_BODYS_CODE TEXT NOT NULL,
      EXAM_BODYS_NAME TEXT
    )`)
    fs.writeFileSync(sqliteFile, Buffer.from(seed.export()))
    seed.close()
    const created = await jsonFetch(`${base}/api/connections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '打包转换测试',
        driver: 'sqlite',
        host: '',
        port: 0,
        user: '',
        password: '',
        database: '',
        file: sqliteFile,
      }),
    })
    check(created.status === 201 && Boolean(created.json?.connection?.id), '打包版能创建临时 SQLite 目标连接')
    const connectionId = created.json?.connection?.id
    const workbook = buildWorkbook()
    const uploaded = await jsonFetch(`${base}/api/convert/uploads?fileName=${encodeURIComponent('病理部位.xlsx')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: workbook,
    })
    check(uploaded.status === 200 && uploaded.json?.sheets?.length === 2, '打包版服务能上传并解析 xlsx')
    const uploadId = uploaded.json?.id
    const preview = await jsonFetch(`${base}/api/convert/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId, sheet: 'Sheet1', headerRow: 'auto' }),
    })
    check(
      preview.status === 200 &&
        preview.json?.totalRows === 100 &&
        preview.json?.previewRows?.[0]?.[1] === '048',
      '打包版服务能预览并保留 048 前导零',
    )
    const columns = (preview.json?.columns || []).map((column) => ({
      index: column.index,
      type: 'auto',
    }))
    const sql = await jsonFetch(`${base}/api/convert/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadId,
        sheet: 'Sheet1',
        headerRow: 'auto',
        columns,
        mapping: [
          { target: 'id', mode: 'omit' },
          { target: 'user_id', mode: 'fixed', value: '7' },
          { target: 'EXAM_BODYS_CODE', mode: 'source', sourceIndex: 1 },
          { target: 'EXAM_BODYS_NAME', mode: 'source', sourceIndex: 2 },
        ],
        target: { connectionId, database: 'main', schema: 'main', table: 'exam_body_part' },
        format: 'sql',
        delivery: 'content',
      }),
    })
    check(
      sql.status === 200 &&
        String(sql.json?.content || '').startsWith(
          'INSERT INTO "main"."exam_body_part" ("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES (7, \'048\', \'部位1\')',
        ),
      '打包版服务能按目标表列映射生成 SQL 插入语句',
    )
    const executed = await jsonFetch(`${base}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionId, database: 'main', sql: sql.json?.content || '', skipHistory: true }),
    })
    check(
      executed.status === 200 && executed.json?.statements?.every((item) => item.status === 'ok'),
      '打包版生成的 SQL 能直接执行进所选目标表',
    )

    // 页面：入口、弹窗、保存桥
    let hasButton = false
    for (let i = 0; i < 40 && !hasButton; i += 1) {
      hasButton = await evaluate("Boolean(document.querySelector('[data-action=\"open-convert\"]'))")
      if (!hasButton) await sleep(250)
    }
    check(hasButton, '打包版页面有「导入转换」入口')
    await evaluate("document.querySelector('[data-action=\"open-convert\"]')?.click()")
    await sleep(400)
    const dialogOpen = await evaluate(
      "[...document.querySelectorAll('.modal-title')].some((el) => (el.textContent || '').includes('导入文件转换'))",
    )
    check(dialogOpen, '打包版能打开导入文件转换弹窗')
    const bridge = await evaluate(
      "({ choose: typeof window.dbshell?.chooseConvertSavePath, write: typeof window.dbshell?.writeConvertFile })",
    )
    check(bridge.choose === 'function' && bridge.write === 'function', '打包版 preload 暴露转换保存接口')
    const invalid = await evaluate("window.dbshell.writeConvertFile('not-a-real-token', 'aGVsbG8=')")
    check(invalid?.ok === false, '打包版保存写入 IPC 已注册（无效 token 返回失败）')
  } finally {
    if (cdp) cdp.close()
    try {
      child.kill()
    } catch {
      /* 忽略 */
    }
    await sleep(800)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }
}

main()
  .then(() => {
    console.log('')
    if (failures.length) {
      console.log(`✗ ${failures.length} 项未通过：`)
      for (const item of failures) console.log(`   - ${item}`)
      process.exit(1)
    }
    console.log('✓ 打包版导入转换全部通过')
  })
  .catch((err) => {
    console.error('验证脚本失败：', err)
    process.exit(1)
  })
