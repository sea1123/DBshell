/**
 * 静默检查的回归测试：已是最新版本时，启动后不能出现任何更新弹窗。
 *
 * 背景：早期实现里自动检查也会进 checking 状态，导致每次启动都弹「正在检查更新」的转圈框。
 * 现在自动检查必须是静默的，只有 manual（用户点「检查更新」）才显示进度。
 *
 * 前置：npm run build
 * 用法：node scripts/verify-update-silent.mjs
 */
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const failures = []
const check = (ok, msg) => {
  console.log(`   ${ok ? '✓' : '✗'} ${msg}`)
  if (!ok) failures.push(msg)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

class Cdp {
  #ws
  #seq = 0
  #pending = new Map()
  static async open(url) {
    const c = new Cdp()
    await new Promise((resolve, reject) => {
      c.#ws = new WebSocket(url, { maxPayload: 256 * 1024 * 1024 })
      c.#ws.once('open', resolve)
      c.#ws.once('error', reject)
      c.#ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString())
        const e = c.#pending.get(m.id)
        if (!e) return
        c.#pending.delete(m.id)
        m.error ? e.reject(new Error(m.error.message)) : e.resolve(m.result)
      })
    })
    return c
  }
  send(method, params = {}) {
    const id = ++this.#seq
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      this.#ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`超时 ${method}`))
      }, 20000)
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true })
    return r.result?.value
  }
  close() {
    try {
      this.#ws?.close()
    } catch {}
  }
}

async function pageTarget(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {}
    await sleep(250)
  }
  return null
}

async function main() {
  const port = await freePort()
  const cdpPort = await freePort()
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'))
  const current = pkg.version

  // 远端版本 == 当前版本：属于「已是最新」，绝不该弹窗
  const manifest = JSON.stringify({
    version: current,
    url: `http://127.0.0.1:${port}/DBShell-${current}-setup.exe`,
    sha256: 'a'.repeat(64),
    size: 1,
    notes: ['这条不该出现在任何弹窗里'],
  })
  const server = http.createServer((req, res) => {
    if ((req.url || '').split('?')[0] === '/latest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(manifest)
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.DBSHELL_UPDATE_URL = `http://127.0.0.1:${port}/latest.json`
  env.DBSHELL_DESKTOP_LOG = '1'

  const child = spawn(electronPath, [`--remote-debugging-port=${cdpPort}`, '.'], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = []
  child.stdout.on('data', (d) => logs.push(String(d)))
  child.stderr.on('data', (d) => logs.push(String(d)))

  let cdp = null
  try {
    const target = await pageTarget(cdpPort)
    check(Boolean(target), '应用启动成功')
    if (!target) throw new Error(`应用没起来：\n${logs.join('')}`)

    cdp = await Cdp.open(target.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')

    // 主进程启动后约 2.5 秒检查，这里观察 9 秒
    let dialogEverAppeared = false
    for (let i = 0; i < 50; i += 1) {
      const dialogOpen = await cdp.eval("Boolean(document.querySelector('.update-body'))")
      if (dialogOpen) dialogEverAppeared = true
      await sleep(180)
    }

    const logText = logs.join('')
    check(!dialogEverAppeared, '已是最新版本时，全程没有任何更新弹窗（不转圈）')
    check(/检查完成：本地 [\d.]+ \/ 远端 [\d.]+ newer=false/.test(logText), '确实执行了检查且判定为不更新')
    check(!/状态 -> checking/.test(logText), '自动检查没有进入 checking 状态')
    check(/状态 -> idle/.test(logText), '自动检查后状态回到 idle（界面无感知）')
    check(!dialogEverAppeared, '弹窗自始至终未出现')
  } finally {
    cdp?.close()
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    server.close()
    await sleep(800)
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('静默检查回归测试通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})