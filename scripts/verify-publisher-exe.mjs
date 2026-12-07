/**
 * 打包好的发布工具 exe 验证：真的启动 `release/publisher/DBShell发布工具-<版本>.exe`，
 * 通过 CDP 驱动它自己的窗口，走一遍「选包 → 写说明 → 发布 → 检测」。
 *
 * 用假 Gitee + 临时配置，不联网、不碰真仓库。
 *
 * 用法：node scripts/verify-publisher-exe.mjs
 * 前置：npm run dist:publisher
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { startMockGitee } from './mock-gitee.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const SHOT_DIR = path.join(root, 'shots')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const exePath = path.join(root, 'release', 'publisher', `DBShell发布工具-${pkg.version}.exe`)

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

/* ---------------- 极简 CDP 客户端（同 verify-update-electron.mjs） ---------------- */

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

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) {
      throw new Error(`页面脚本出错：${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`)
    }
    return result.result?.value
  }

  async waitFor(expression, { timeout = 20000, interval = 200 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await this.evaluate(`Boolean(${expression})`)) return true
      await sleep(interval)
    }
    return false
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
  }

  close() {
    try {
      this.#ws?.close()
    } catch {
      /* 忽略 */
    }
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve()
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', () => resolve())
    setTimeout(resolve, 4000)
  })
}

async function pageTarget(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json())
      const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* 还没起来（portable 要先解压） */
    }
    await sleep(300)
  }
  return null
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  if (!fs.existsSync(exePath)) {
    console.error(`找不到 ${exePath}\n先执行：npm run dist:publisher`)
    process.exit(1)
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-publisher-exe-'))
  const version = '9.9.9'
  const fileName = `DBShell-${version}-setup.exe`
  const payload = crypto.randomBytes(96 * 1024)
  fs.writeFileSync(path.join(tmp, fileName), payload)
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex')

  const mock = await startMockGitee({ assetDir: tmp })
  const configFile = path.join(tmp, 'config.local.json')
  fs.writeFileSync(
    configFile,
    JSON.stringify(
      {
        token: 'test-token',
        owner: 'me',
        repo: 'demo',
        branch: 'master',
        feedPath: 'release/latest.json',
        apiBase: mock.apiBase,
        feedUrl: mock.feedUrl('master', 'release/latest.json'),
        localFeedPath: path.join(tmp, 'release', 'latest.json'),
      },
      null,
      2,
    ),
    'utf8',
  )

  const serverPort = await freePort()
  const cdpPort = await freePort()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.PUBLISHER_CONFIG = configFile
  env.PUBLISHER_PORT = String(serverPort)

  console.log(`启动打包好的 exe：${path.relative(root, exePath)}`)
  const child = spawn(exePath, [`--remote-debugging-port=${cdpPort}`], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const appLog = []
  child.stdout.on('data', (chunk) => appLog.push(String(chunk)))
  child.stderr.on('data', (chunk) => appLog.push(String(chunk)))

  let cdp = null
  try {
    // portable 版要先解压，给足时间
    const target = await pageTarget(cdpPort, 60000)
    check(Boolean(target), 'exe 已启动并打开窗口')
    if (!target) throw new Error(`exe 没起来：\n${appLog.join('')}`)

    cdp = await Cdp.open(target.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')

    await cdp.waitFor("document.title && document.title.length > 0", { timeout: 15000 })
    const title = await cdp.evaluate('document.title')
    check(title.includes('发布'), `窗口标题：${title}`)
    const header = await cdp.evaluate("document.querySelector('.title')?.textContent || ''")
    check(header.includes('DBShell 发布更新'), '页面已加载发布界面')
    const configLoaded = await cdp.waitFor(
      "(document.querySelector('#repoLine')?.textContent || '').includes('me/demo')",
      { timeout: 20000 },
    )
    check(configLoaded, '配置加载完成')
    const repoLine = await cdp.evaluate("document.querySelector('#repoLine')?.textContent || ''")
    check(repoLine.includes('me/demo'), `读到配置仓库：${repoLine.trim()}`)
    const tokenPill = await cdp.evaluate("document.querySelector('#tokenPill')?.textContent || ''")
    check(tokenPill.includes('已配置'), `Token 状态：${tokenPill.trim()}`)
    await cdp.screenshot(path.join(SHOT_DIR, 'publisher-exe-01.png'))

    console.log('填入安装包并发布')
    const installerPath = path.join(tmp, fileName)
    await cdp.evaluate(`(() => {
      const input = document.getElementById('path')
      input.value = ${JSON.stringify(installerPath)}
      input.dispatchEvent(new Event('change'))
    })()`)
    const inspected = await cdp.waitFor("!document.getElementById('infoBox').classList.contains('hidden')", { timeout: 20000 })
    check(inspected, '自动读取安装包信息')
    const versionValue = await cdp.evaluate("document.getElementById('version').value")
    check(versionValue === version, `版本号自动识别：${versionValue}`)

    await cdp.evaluate(`(() => {
      const notes = document.getElementById('notes')
      notes.value = '新增：exe 版发布工具\\n修复：自动回滚排序'
      notes.dispatchEvent(new Event('input'))
    })()`)
    const previewReady = await cdp.waitFor("document.getElementById('preview').textContent.includes('新增：exe 版发布工具')", { timeout: 8000 })
    check(previewReady, '预览里有更新说明')

    await cdp.evaluate("document.getElementById('publish').click()")
    const done = await cdp.waitFor("Boolean(document.querySelector('.result.ok'))", { timeout: 90000 })
    check(done, '发布完成并显示检测结果')
    const resultText = await cdp.evaluate("document.querySelector('#result')?.textContent || ''")
    check(resultText.includes('发布完成'), '结果显示「发布完成」')
    check(resultText.includes('清单版本号正确'), '检测项：清单版本号正确')
    await cdp.screenshot(path.join(SHOT_DIR, 'publisher-exe-02-done.png'))

    const manifestFile = mock.db.files.get('release/latest.json')
    check(Boolean(manifestFile), 'latest.json 已提交到假 Gitee')
    if (manifestFile) {
      const manifest = JSON.parse(manifestFile.content)
      check(manifest.version === version && manifest.sha256 === expectedSha, '清单内容正确')
    }
  } finally {
    cdp?.close()
    await killTree(child.pid)
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('打包版 exe 验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
