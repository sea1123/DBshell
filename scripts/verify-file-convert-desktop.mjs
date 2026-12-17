/**
 * 桌面版「导入转换」保存框接口冒烟（本地 Electron + 临时数据目录，不打开保存框）：
 *   1. preload 暴露了 chooseConvertSavePath / writeConvertFile；
 *   2. writeConvertFile 的 IPC 通道已注册：无效 token 会返回明确失败而不是“没有 handler”。
 *
 * 需要先 npm run build。
 * 用法：node scripts/verify-file-convert-desktop.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { WebSocket } from 'ws'

const ROOT = path.resolve('.')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const APP = path.join(ROOT, 'desktop', 'main.cjs')
const PORT = Number(process.env.CDP_PORT || 9540)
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
  throw new Error('桌面版没有在 40 秒内创建窗口（确认先执行 npm run build）')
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
    const ready = await evaluate(
      "Boolean(window.dbshell && window.dbshell.chooseConvertSavePath && document.readyState === 'complete')",
    )
    if (ready) return { child, cdp, evaluate }
    await sleep(250)
  }
  throw new Error('preload 转换保存接口没有就绪')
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-convert-desktop-'))
  let instance
  try {
    instance = await launch(dataDir)
    const bridge = await instance.evaluate(
      "({ choose: typeof window.dbshell.chooseConvertSavePath, write: typeof window.dbshell.writeConvertFile })",
    )
    check(bridge.choose === 'function', 'preload 暴露了 chooseConvertSavePath')
    check(bridge.write === 'function', 'preload 暴露了 writeConvertFile')
    const invalid = await instance.evaluate(
      "window.dbshell.writeConvertFile('not-a-real-token', 'aGVsbG8=')",
    )
    check(invalid?.ok === false, 'writeConvertFile 的 IPC 通道已注册，无效 token 返回失败')
    let hasButton = false
    for (let i = 0; i < 20 && !hasButton; i += 1) {
      hasButton = await instance.evaluate(
        "Boolean(document.querySelector('[data-action=\"open-convert\"]'))",
      )
      if (!hasButton) await sleep(250)
    }
    check(hasButton, '桌面版页面有「导入转换」入口')
  } finally {
    if (instance) await close(instance)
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
    console.log('✓ 全部通过')
  })
  .catch((err) => {
    console.error('验证脚本失败：', err)
    process.exit(1)
  })
