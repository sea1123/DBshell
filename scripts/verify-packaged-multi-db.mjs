/**
 * 打包版多库入口冒烟：启动 release/win-unpacked/DBShell.exe（独立临时数据目录），
 * 用 CDP 直连页面（Electron 22 的页面在 puppeteer.pages() 里拿不到，所以走原始 CDP），
 * 点「新建连接」检查 8 种类型、达梦卡片置灰，截图后关闭。
 *
 * 前置：npm run dist:dir 已产出 release/win-unpacked/DBShell.exe。
 * 用法：node scripts/verify-packaged-multi-db.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { WebSocket } from 'ws'

const EXE = path.resolve('release/win-unpacked/DBShell.exe')
const PORT = Number(process.env.CDP_PORT || 9433)
const SHOT_DIR = path.resolve('shots')
const failures = []

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForTargets() {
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

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`找不到打包版：${EXE}`)
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-packaged-'))
  const env = { ...process.env, DBSHELL_DATA: dataDir, DBSHELL_NO_OPEN: '1' }
  // 本机 shell 默认带 ELECTRON_RUN_AS_NODE=1，GUI 启动前必须去掉，否则 exe 会当 Node 跑
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  let cdp = null
  try {
    const target = await waitForTargets()
    cdp = createCdp(target.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Page.enable')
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

    let ready = false
    for (let i = 0; i < 60; i += 1) {
      // 全新数据目录下没有连接，空状态页也算加载完成；body 还没解析出来时先等下一轮
      ready = await evaluate(
        "Boolean(document.querySelector('.conn-row')) || (document.body?.innerText || '').includes('还没有配置数据库连接')",
      )
      if (ready) break
      await sleep(500)
    }
    check(ready, '打包版窗口加载完成')

    await evaluate(
      "[...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes('新建连接'))?.click()",
    )
    let grid = false
    for (let i = 0; i < 40; i += 1) {
      grid = await evaluate("Boolean(document.querySelector('.driver-grid'))")
      if (grid) break
      await sleep(250)
    }
    check(grid, '打包版打开类型选择页')
    await sleep(300)

    const cards = await evaluate(`
      [...document.querySelectorAll('.driver-card')].map((el) => ({
        text: el.textContent || '',
        disabled: el.disabled,
        badge: el.querySelector('.driver-card-badge')?.textContent || '',
      }))
    `)
    check(cards.length === 8, `打包版类型卡片 8 张（实际 ${cards.length}）`)
    const dameng = cards.find((card) => card.text.includes('达梦'))
    check(Boolean(dameng), '打包版有达梦入口')
    check(dameng?.disabled === false, '打包版达梦可点（打开手动安装提醒）')
    check(dameng?.badge.includes('需安装驱动'), '打包版达梦徽标正确')

    // 版权原因：点未安装的达梦卡片打开的是「手动下载」提醒
    await evaluate(
      `[...document.querySelectorAll('.driver-card')].find((el) => (el.textContent || '').includes('达梦'))?.click()`,
    )
    let installPanel = false
    for (let i = 0; i < 20; i += 1) {
      installPanel = await evaluate("Boolean(document.querySelector('.driver-install'))")
      if (installPanel) break
      await sleep(200)
    }
    check(installPanel, '打包版打开达梦手动安装提醒')
    const installText = await evaluate("document.querySelector('.driver-install')?.textContent || ''")
    check(installText.includes('因版权限制'), '打包版提醒写明因版权限制')
    const hasInstallButton = await evaluate("Boolean(document.querySelector('.driver-install-download'))")
    check(hasInstallButton, '打包版提供「安装驱动」按钮')
    const installButtons = await evaluate(
      "[...document.querySelectorAll('.driver-install-download')].map((el) => el.textContent || '').join('|')",
    )
    check(installButtons.includes('安装驱动'), '打包版一键安装按钮文案正确')
    check(installButtons.includes('选择驱动文件'), '打包版提供「选择驱动文件」按钮')

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(SHOT_DIR, 'verify-38-packaged-picker.png'), Buffer.from(shot.data, 'base64'))
  } finally {
    cdp?.close()
    try {
      child.kill()
    } catch {
      /* 忽略 */
    }
    fs.rmSync(dataDir, { recursive: true, force: true })
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 打包版多库入口通过，截图 shots/verify-38-packaged-picker.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
