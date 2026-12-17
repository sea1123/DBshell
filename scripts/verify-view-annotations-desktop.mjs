/**
 * 桌面版私有视图注释保存验证（本地 Electron + 临时数据目录）。
 *
 * 桌面版每次启动使用不同的内部服务端口，localStorage 的 origin 会变，所以注释改存
 * DBSHELL_DATA/view-annotations.json。这里通过 preload 接口写入、关闭进程、重启后再读，
 * 验证文件位置正确且重启后不会丢。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { WebSocket } from 'ws'

const ROOT = path.resolve('.')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const APP = path.join(ROOT, 'desktop', 'main.cjs')
const PORT = Number(process.env.CDP_PORT || 9444)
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
  throw new Error('桌面版没有在 40 秒内创建窗口')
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

async function launch(dataDir) {
  const env = { ...process.env, DBSHELL_DATA: dataDir, DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(ELECTRON, [`--remote-debugging-port=${PORT}`, APP], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  const target = await waitForTarget()
  const cdp = createCdp(target.webSocketDebuggerUrl)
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
  for (let i = 0; i < 80; i += 1) {
    const ready = await evaluate("Boolean(window.dbshell && window.dbshell.setViewAnnotation && document.readyState === 'complete')")
    if (ready) return { child, cdp, evaluate }
    await sleep(250)
  }
  throw new Error('preload 接口没有就绪')
}

async function close(instance) {
  instance.cdp.close()
  try {
    instance.child.kill()
  } catch {
    /* 忽略 */
  }
  await sleep(800)
}

async function main() {
  if (!fs.existsSync(ELECTRON)) throw new Error(`找不到 Electron：${ELECTRON}`)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-annotations-'))
  let instance = null
  try {
    instance = await launch(dataDir)
    const key = JSON.stringify(['verify-conn', 'main', 'main', 'v_verify'])
    await instance.evaluate(
      `window.dbshell.setViewAnnotation(${JSON.stringify(key)}, ${JSON.stringify({
        alias: '桌面私有视图名',
        columns: { id: '桌面私有列注释' },
      })})`,
    )
    const first = await instance.evaluate('window.dbshell.getViewAnnotations()')
    check(first?.[key]?.alias === '桌面私有视图名', '桌面 preload 接口可以写入并读回私有视图名')
    check(first?.[key]?.columns?.id === '桌面私有列注释', '桌面 preload 接口可以写入并读回私有列注释')
    const settings = await instance.evaluate('window.dbshell.getSettings()')
    const file = path.join(settings.dataDir, 'view-annotations.json')
    check(fs.existsSync(file), `注释保存到数据目录（${file}）`)
    const fromDisk = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
    check(fromDisk?.[key]?.alias === '桌面私有视图名', '注释文件内容正确')
    await close(instance)
    instance = null

    instance = await launch(dataDir)
    const second = await instance.evaluate('window.dbshell.getViewAnnotations()')
    check(second?.[key]?.alias === '桌面私有视图名', '重启桌面版后私有视图名仍在')
    check(second?.[key]?.columns?.id === '桌面私有列注释', '重启桌面版后私有列注释仍在')
  } finally {
    if (instance) await close(instance)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }

  console.log('')
  if (failures.length) {
    console.log(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 桌面版私有视图注释能保存并在重启后读回')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
