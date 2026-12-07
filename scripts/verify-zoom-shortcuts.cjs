/**
 * 「视图 → 放大 / 缩小 / 实际大小」快捷键的真 Electron 自检。
 *
 * 背景：以前用的是 Electron 自带 role: 'zoomIn'，它的默认加速度是
 * `CommandOrControl+Plus`，只认小键盘的 +；普通键盘按 Ctrl+=（出 + 要按 Shift）
 * 在 Windows 上匹配不上，用户按了没反应。现在改成 before-input-event 自己判断物理键。
 *
 * 这里在真 Electron 进程里发合成按键，检查 webContents 的 zoomFactor 是否按档位变化：
 *   Ctrl+= 、Ctrl+Shift+= → 放大
 *   Ctrl+-               → 缩小
 *   Ctrl+0               → 回到 1
 *   不带 Ctrl / 带 Alt    → 不动
 * 连按到两端会夹在 0.5 / 3 之间。
 *
 * 用法：npx electron scripts/verify-zoom-shortcuts.cjs
 */
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const {
  ZOOM_STEPS,
  zoomIn,
  zoomOut,
  resetZoom,
  zoomDirectionFor,
  attachZoomShortcuts,
} = require(path.join(__dirname, '..', 'desktop', 'zoom.cjs'))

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

function near(actual, expected) {
  return Math.abs(Number(actual) - expected) < 1e-6
}

async function main() {
  await app.whenReady()

  const win = new BrowserWindow({
    width: 900,
    height: 600,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  attachZoomShortcuts(win)
  await win.loadURL(
    'data:text/html,' +
      encodeURIComponent(
        '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif">' +
          '<h1>zoom shortcut test</h1><button id="btn">按钮</button></body>',
      ),
  )
  await sleep(120)
  const wc = win.webContents

  async function press(keyCode, modifiers) {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    await sleep(60)
  }

  const factor = () => wc.getZoomFactor()

  console.log('1. 纯函数：按键 → 缩放方向')
  check(zoomDirectionFor({ key: '=', code: 'Equal' }) === 1, 'Ctrl+= 算放大（普通键盘）')
  check(zoomDirectionFor({ key: '+', code: 'Equal' }) === 1, 'Ctrl+Shift+= 算放大（key 是 +）')
  check(zoomDirectionFor({ key: '+', code: 'NumpadAdd' }) === 1, '小键盘 + 算放大')
  check(zoomDirectionFor({ key: '-', code: 'Minus' }) === -1, 'Ctrl+- 算缩小')
  check(zoomDirectionFor({ key: '0', code: 'Digit0' }) === 0, 'Ctrl+0 算实际大小')
  check(zoomDirectionFor({ key: 'a', code: 'KeyA' }) === null, '普通字母不触发缩放')

  console.log('2. 快捷键真的生效')
  check(near(factor(), 1), `初始缩放 1（实际 ${factor()}）`)

  await press('=', ['control'])
  check(near(factor(), 1.1), `Ctrl+= 放大到 1.1（实际 ${factor()}）`)

  await press('=', ['control', 'shift'])
  check(near(factor(), 1.25), `Ctrl+Shift+= 继续放大到 1.25（实际 ${factor()}）`)

  await press('-', ['control'])
  check(near(factor(), 1.1), `Ctrl+- 缩小回 1.1（实际 ${factor()}）`)

  await press('0', ['control'])
  check(near(factor(), 1), `Ctrl+0 回到实际大小（实际 ${factor()}）`)

  await press('=', ['control', 'alt'])
  check(near(factor(), 1), 'Ctrl+Alt+= 不触发（留给系统/输入法）')

  await press('=', [])
  check(near(factor(), 1), '不按 Ctrl 的 = 不触发')

  console.log('3. 菜单点击走同一份逻辑，且两端有夹紧')
  zoomIn(win)
  check(near(factor(), 1.1), `菜单「放大」生效（实际 ${factor()}）`)
  zoomOut(win)
  check(near(factor(), 1), `菜单「缩小」生效（实际 ${factor()}）`)
  resetZoom(win)
  check(near(factor(), 1), '菜单「实际大小」生效')

  for (let i = 0; i < 20; i += 1) zoomIn(win)
  check(near(factor(), ZOOM_STEPS[ZOOM_STEPS.length - 1]), `连按放大夹在最大档 ${ZOOM_STEPS[ZOOM_STEPS.length - 1]}`)
  for (let i = 0; i < 20; i += 1) zoomOut(win)
  check(near(factor(), ZOOM_STEPS[0]), `连按缩小夹在最小档 ${ZOOM_STEPS[0]}`)
  resetZoom(win)
  check(near(factor(), 1), '最后回到 1，不影响下一次启动')

  win.destroy()
  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    app.exit(1)
    return
  }
  console.log('缩放快捷键验证全部通过')
  app.exit(0)
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
