/**
 * 自动更新的端到端验证（真 Electron 主进程 + 真 preload + 本地更新源）。
 *
 * 做三件事：
 *   1. 临时目录里造一个「新版安装包」（假文件）和 latest.json，起本地静态服务；
 *   2. 用 DBSHELL_UPDATE_URL 指向它启动真应用，等主进程静默检查后弹窗出现；
 *   3. 通过 CDP 驱动真实界面：点「立即更新」→ 下载进度 → 校验完成 → 点安装（DRY_RUN，不会真装）。
 *
 * 为什么不用 puppeteer 的 browser 连接：Electron 22 的 CDP 只把窗口暴露成 page target，
 * puppeteer.connect 只认出 browser target，所以这里直连 page 的 webSocketDebuggerUrl。
 *
 * 用法：node scripts/verify-update-electron.mjs
 * 前置：npm run build
 */
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import WebSocket from 'ws'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
/**
 * 默认用 node_modules 里的 electron 跑源码；
 * 设了 DBSHELL_E2E_BIN（例如 release/win-unpacked/DBShell.exe）就测那个二进制，
 * 用来验证「打出来的安装包/解包版」本身没问题。
 */
const appBinary = process.env.DBSHELL_E2E_BIN ? path.resolve(process.env.DBSHELL_E2E_BIN) : ''
const appVersion = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).version
/** 假更新的版本号：永远比当前版本高一个 patch，发版后这个测试不会因为版本号变化而失效 */
const fakeVersion = (() => {
  const parts = appVersion.split('.').map((n) => Number(n) || 0)
  while (parts.length < 3) parts.push(0)
  parts[2] += 1
  return parts.join('.')
})()
const SHOT_DIR = path.resolve('shots')

const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(condition, message) {
  if (condition) {
    console.log(`   ✓ ${message}`)
  } else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

/* ---------------- 极简 CDP 客户端 ---------------- */

class Cdp {
  #ws
  #seq = 0
  #pending = new Map()

  static async open(webSocketDebuggerUrl) {
    const client = new Cdp()
    await client.#connect(webSocketDebuggerUrl)
    return client
  }

  #connect(url) {
    return new Promise((resolve, reject) => {
      this.#ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
      this.#ws.once('open', resolve)
      this.#ws.once('error', reject)
      this.#ws.on('message', (raw) => {
        let message
        try {
          message = JSON.parse(raw.toString())
        } catch {
          return
        }
        const entry = this.#pending.get(message.id)
        if (!entry) return
        this.#pending.delete(message.id)
        if (message.error) entry.reject(new Error(message.error.message))
        else entry.resolve(message.result)
      })
    })
  }

  send(method, params = {}) {
    const id = ++this.#seq
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      this.#ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.#pending.has(id)) {
          this.#pending.delete(id)
          reject(new Error(`CDP 超时：${method}`))
        }
      }, 30000)
    })
  }

  /** 在页面里执行表达式，返回 JSON 值 */
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result.exceptionDetails) {
      throw new Error(`页面脚本出错：${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`)
    }
    return result.result?.value
  }

  /** 轮询直到表达式为真 */
  async waitFor(expression, { timeout = 15000, interval = 150 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await this.evaluate(`Boolean(${expression})`)) return true
      await sleep(interval)
    }
    return false
  }

  async clickText(selector) {
    const ok = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.click()
      return true
    })()`)
    if (!ok) throw new Error(`找不到元素：${selector}`)
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
  }

  async text(selector) {
    return (await this.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`)) || ''
  }

  close() {
    try {
      this.#ws?.close()
    } catch {
      /* 忽略 */
    }
  }
}

/* ---------------- 环境准备 ---------------- */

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

/** 假的「安装包」：2MB 随机内容，够验证下载进度与 sha256 校验 */
function makePayload(dir, version) {
  const name = `DBShell-${version}-setup.exe`
  const file = path.join(dir, name)
  const buffer = crypto.randomBytes(2 * 1024 * 1024)
  fs.writeFileSync(file, buffer)
  return {
    file,
    name,
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  }
}

function startFeed(payload, port) {
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0]
    if (url === '/latest.json') {
      const manifest = {
        version: fakeVersion,
        url: `http://127.0.0.1:${port}/${payload.name}`,
        sha256: payload.sha256,
        size: payload.size,
        pubDate: '2026-12-06',
        notes: ['修复：自动回滚文件列表不刷新', '新增：启动时自动检查更新'],
        mandatory: false,
        homepage: 'https://gitee.com/me/dbshell/releases',
      }
      const body = JSON.stringify(manifest)
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }).end(body)
      return
    }
    if (url === `/${payload.name}`) {
      // 慢一点吐：既留出观察进度的窗口，也让「下载中取消」有足够时间点中
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.size })
      const stream = fs.createReadStream(payload.file, { highWaterMark: 64 * 1024 })
      stream.on('data', (chunk) => {
        res.write(chunk)
        stream.pause()
        setTimeout(() => stream.resume(), 25)
      })
      stream.on('end', () => res.end())
      return
    }
    res.writeHead(404).end('not found')
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve()
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', () => resolve())
    setTimeout(resolve, 4000)
  })
}

async function pageTarget(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json())
      const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* 端口还没起来 */
    }
    await sleep(250)
  }
  return null
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-update-e2e-'))
  const feedDir = path.join(tmpRoot, 'feed')
  const dataDir = path.join(tmpRoot, 'data')
  const downloadDir = path.join(tmpRoot, 'downloads')
  fs.mkdirSync(feedDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(downloadDir, { recursive: true })

  const payload = makePayload(feedDir, fakeVersion)
  const feedPort = await freePort()
  const feed = await startFeed(payload, feedPort)
  const cdpPort = await freePort()

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.DBSHELL_DATA = dataDir
  env.DBSHELL_DESKTOP_LOG = '1'
  env.DBSHELL_UPDATE_URL = `http://127.0.0.1:${feedPort}/latest.json`
  env.DBSHELL_UPDATE_DRY_RUN = '1'
  // 「获取最新版本安装包」存到临时下载目录，别写真实的 C:\Users\...\Downloads
  env.DBSHELL_DOWNLOAD_DIR = downloadDir
  // 开发模式下默认不允许安装；测试里放行，配合 DRY_RUN 只走流程不真装
  env.DBSHELL_UPDATE_ALLOW_DEV = '1'

  console.log(`启动应用（更新源 http://127.0.0.1:${feedPort}/latest.json）`)
  console.log(`  二进制：${appBinary || electronPath}${appBinary ? '（打包版）' : '（node_modules）'}`)
  const launchArgs = [`--remote-debugging-port=${cdpPort}`]
  if (!appBinary) launchArgs.push('.')
  const launchAt = Date.now()
  const child = spawn(appBinary || electronPath, launchArgs, {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const appLog = []
  child.stdout.on('data', (chunk) => appLog.push(String(chunk)))
  child.stderr.on('data', (chunk) => appLog.push(String(chunk)))

  let cdp = null
  try {
    const target = await pageTarget(cdpPort)
    check(Boolean(target), '应用已启动并暴露窗口调试端点')
    if (!target) throw new Error(`应用没起来：\n${appLog.join('')}`)

    cdp = await Cdp.open(target.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    check(true, '已连上真实窗口（含 preload 注入的更新接口）')

    const hasBridge = await cdp.evaluate("typeof window.dbshell?.updates?.download === 'function'")
    check(hasBridge, 'preload 暴露了更新接口')

    // 主进程启动后立刻静默检查（页面挂载时结果通常已经在了）
    const popped = await cdp.waitFor("document.querySelector('.update-body')", { timeout: 20000 })
    check(popped, '静默检查发现新版本后自动弹出更新弹窗')
    console.log(`   · 弹窗出现耗时约 ${Date.now() - launchAt} ms（从进程启动算起）`)
    const title = await cdp.text('.modal-title')
    check(title.includes(fakeVersion), `弹窗标题带新版本号（${title.trim()}）`)
    const modalText = await cdp.text('.modal')
    check(modalText.includes(appVersion), `弹窗显示当前版本 ${appVersion}`)
    check(modalText.includes('修复：自动回滚文件列表不刷新'), '展示远端更新说明')

    // 误点遮罩不该把提示关掉
    const survivedOverlay = await cdp.evaluate(`(() => {
      const overlay = document.querySelector('.overlay')
      if (!overlay) return false
      overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      return Boolean(document.querySelector('.update-body'))
    })()`)
    check(Boolean(survivedOverlay), '误点弹窗外面的遮罩不会关掉提示')
    await cdp.screenshot(path.join(SHOT_DIR, 'update-10-electron-available.png'))

    // 下载
    await cdp.clickText('[data-action="update-download"]')
    const sawProgress = await cdp.waitFor("document.querySelector('.update-progress-track')", { timeout: 10000 })
    check(sawProgress, '点击「立即更新」后出现下载进度条')
    const progressText = await cdp.text('[data-update-progress]')
    check(progressText.length > 0, `真实下载显示进度（${progressText.trim()}）`)
    await cdp.screenshot(path.join(SHOT_DIR, 'update-11-electron-downloading.png'))

    // 下载 + sha256 校验完成
    const ready = await cdp.waitFor(
      "document.querySelector('.modal-foot')?.textContent?.includes('立即安装并重启')",
      { timeout: 40000 },
    )
    check(ready, '下载完成并通过 sha256 校验（进入可安装状态）')
    await cdp.screenshot(path.join(SHOT_DIR, 'update-12-electron-ready.png'))

    // 安装（DRY_RUN：只验证参数与状态，不真的拉起安装程序）
    await cdp.clickText('[data-action="update-install"]')
    await sleep(700)
    const installing = await cdp.text('.modal')
    check(installing.includes('正在重启安装'), '点安装后进入安装中状态')
    await cdp.screenshot(path.join(SHOT_DIR, 'update-13-electron-installing.png'))

    const logText = appLog.join('')
    check(logText.includes(`本地 ${appVersion} / 远端 ${fakeVersion}`), '主进程读到正确的新版本号')
    check(/\[dry-run\] .*\/S --updated --force-run/.test(logText), '按 /S --updated --force-run 准备静默安装')
    check(/状态 -> ready/.test(logText), '主进程状态机走到 ready')
    // 启动时的自动检查必须静默：不进 checking 状态，界面才不会每次启动都转圈
    check(!/状态 -> checking/.test(logText), '自动检查走静默流程（不进入 checking 状态）')

    const storeFile = path.join(dataDir, 'update.json')
    check(fs.existsSync(storeFile), 'update.json 写在 DBSHELL_DATA 数据目录里（不是默认 userData）')
    if (fs.existsSync(storeFile)) {
      const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
      check(Boolean(store.lastResult), `update.json 有最近结果（${store.lastResult || '空'}）`)
    }

    // 下载下来的文件确实落在临时目录
    const downloaded = path.join(os.tmpdir(), 'dbshell-update', fakeVersion, `DBShell-${fakeVersion}-setup.exe`)
    check(fs.existsSync(downloaded), '安装包已下载到临时目录')
    if (fs.existsSync(downloaded)) {
      check(fs.statSync(downloaded).size === payload.size, '下载文件大小与远端一致')
    }

    /* ---------------- 帮助菜单「获取最新版本安装包」：先确认，再下载；下载中可取消 ---------------- */
    // 默认存到系统下载目录；端到端用 DBSHELL_DOWNLOAD_DIR 指到临时目录，别污染真实下载夹
    const saveDir = env.DBSHELL_DOWNLOAD_DIR

    console.log('   · 下载中取消')
    const prepared = await cdp.evaluate('window.dbshell.updates.prepareSave()')
    check(prepared && prepared.phase === 'confirm' && prepared.mode === 'save', '先进入「确认下载」状态，不立刻下载')
    const confirmPopped = await cdp.waitFor(
      "document.querySelector('.modal-title')?.textContent?.includes('获取最新安装包')",
      { timeout: 10000 },
    )
    check(confirmPopped, '弹窗标题是「获取最新安装包」')
    const confirmText = await cdp.text('.modal')
    check(confirmText.includes('确认下载'), '有「确认下载」按钮')
    check(confirmText.includes('不会安装'), '说明只保存、不安装')
    await cdp.clickText('[data-action="update-confirm-download"]')
    const sawTrack = await cdp.waitFor("document.querySelector('.update-progress-track')", { timeout: 10000 })
    check(sawTrack, '确认后才开始下载')
    await sleep(120)
    await cdp.clickText('.modal-head .mini-btn')
    const closedAfterCancel = await cdp.waitFor("!document.querySelector('.update-body')", { timeout: 10000 })
    check(closedAfterCancel, '下载中点击 × 会把弹窗关掉')
    const idleAfterCancel = await cdp.evaluate('window.dbshell.updates.getState()')
    check(idleAfterCancel.phase === 'idle', `取消后状态回到 idle（实际 ${idleAfterCancel.phase}）`)
    await sleep(500)
    const leftovers = fs.existsSync(saveDir) ? fs.readdirSync(saveDir).filter((name) => name.includes('.part')) : []
    check(leftovers.length === 0, `取消后没有留下半截文件（实际 ${leftovers.join(',') || '无'}）`)

    console.log('   · 确认下载并保存')
    await sleep(300)
    const prepared2 = await cdp.evaluate('window.dbshell.updates.prepareSave()')
    check(prepared2 && prepared2.phase === 'confirm', '再次打开确认框')
    await cdp.clickText('[data-action="update-confirm-download"]')
    const savedTitleReady = await cdp.waitFor(
      "document.querySelector('.modal-title')?.textContent?.includes('安装包已保存')",
      { timeout: 30000 },
    )
    check(savedTitleReady, '保存完成后标题变成「安装包已保存」')
    const saved = await cdp.evaluate('window.dbshell.updates.getState()')
    check(saved && saved.mode === 'save', '主进程状态切到 save 模式')
    check(saved && saved.phase === 'ready', `安装包保存完成后进入 ready（实际 ${saved && saved.phase}）`)
    const savedPath = saved && saved.savedPath ? saved.savedPath : ''
    check(savedPath === path.join(saveDir, payload.name), `安装包落在下载目录：${savedPath}`)
    check(fs.existsSync(savedPath), '保存的安装包文件存在')
    if (fs.existsSync(savedPath)) {
      const bytes = fs.readFileSync(savedPath)
      check(bytes.length === payload.size, '保存的文件大小与远端一致')
      check(crypto.createHash('sha256').update(bytes).digest('hex') === payload.sha256, '保存的文件 sha256 与清单一致')
    }
    check((await cdp.text('[data-update-saved-path]')).includes(payload.name), '弹窗里显示保存路径')
    await cdp.screenshot(path.join(SHOT_DIR, 'update-14-electron-saved.png'))

    // 再点一次：应复用已有文件，不再重复下载
    const again = await cdp.evaluate('window.dbshell.updates.saveInstaller()')
    check(again && again.reused === true, '同版本再次获取时复用已下载的安装包')
    check(again && again.savedPath === savedPath, '复用后路径不变')
    const exeCount = fs.readdirSync(saveDir).filter((name) => name.toLowerCase().endsWith('.exe')).length
    check(exeCount === 1, `下载目录里只有一个安装包，没有重复文件（实际 ${exeCount} 个）`)
  } finally {
    cdp?.close()
    await killTree(child.pid)
    feed.close()
    if (failures.length) {
      const logFile = path.join(tmpRoot, 'app.log')
      fs.writeFileSync(logFile, appLog.join(''), 'utf8')
      console.log(`应用日志：${logFile}`)
    }
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('端到端更新流程验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})