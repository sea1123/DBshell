/**
 * 视图菜单的缩放（放大 / 缩小 / 实际大小）。
 *
 * 为什么不用 Electron 自带的 role: 'zoomIn'：
 * role 的默认 accelerator 是 `CommandOrControl+Plus`，它只认**小键盘**的 +；
 * 普通键盘上要打出 + 得按住 Shift（Ctrl+Shift+=），Windows 上匹配不上，
 * 结果就是「菜单里明明写着 Ctrl++，按了没反应」。
 *
 * 所以这里自己判断物理键：
 *   Ctrl + =  /  Ctrl + Shift + =  /  小键盘 +   → 放大
 *   Ctrl + -  /  小键盘 -                       → 缩小
 *   Ctrl + 0                                    → 实际大小
 * 菜单项只负责显示快捷键提示（registerAccelerator: false），真正处理在 before-input-event 里，
 * 这样菜单点击和键盘两条路走的是同一份逻辑。
 */

/** 跟 Chrome 一致的缩放档位，够用且不会跳太多 */
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

/** 找最接近当前缩放比例的档位，避免浮点误差一点点累积 */
function nearestZoomIndex(factor) {
  const current = Number.isFinite(factor) && factor > 0 ? factor : 1
  let best = 0
  for (let i = 1; i < ZOOM_STEPS.length; i += 1) {
    if (Math.abs(ZOOM_STEPS[i] - current) < Math.abs(ZOOM_STEPS[best] - current)) best = i
  }
  return best
}

/**
 * direction：1 放大、-1 缩小、0 回到实际大小。
 * 已经在两端就不动，不报错（用户连按几下也不至于崩）。
 */
function applyZoom(win, direction) {
  if (!win || win.isDestroyed()) return
  const webContents = win.webContents
  if (!webContents || webContents.isDestroyed()) return
  if (direction === 0) {
    webContents.setZoomFactor(1)
    return
  }
  const index = nearestZoomIndex(webContents.getZoomFactor())
  const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, index + direction))
  webContents.setZoomFactor(ZOOM_STEPS[next])
}

function zoomIn(win) {
  applyZoom(win, 1)
}

function zoomOut(win) {
  applyZoom(win, -1)
}

function resetZoom(win) {
  applyZoom(win, 0)
}

/**
 * 把一个按键事件翻译成缩放方向；不是缩放键就返回 null。
 *
 * 同时看 key 和 code：
 *  - `input.code` 是物理键（KeyX / Equal / NumpadAdd…），不受输入法/布局影响，优先；
 *  - `input.key` 兜底，用 webContents.sendInputEvent 造的合成事件可能没有 code。
 * Ctrl+Shift+= 的 key 通常是 '+'，Ctrl+= 的 key 是 '='，两个都算放大。
 */
function zoomDirectionFor(input) {
  if (!input) return null
  const code = String(input.code || '')
  const key = String(input.key || '')
  if (code === 'Equal' || code === 'NumpadAdd' || key === '=' || key === '+') return 1
  if (code === 'Minus' || code === 'NumpadSubtract' || key === '-' || key === '_') return -1
  if (code === 'Digit0' || code === 'Numpad0' || key === '0') return 0
  return null
}

/**
 * 挂到指定窗口上。用 before-input-event 而不是全局快捷键：
 *  - 只在本窗口有焦点时生效，不会抢别的程序；
 *  - preventDefault 之后菜单的快捷键表不会再响应，不会出现「一次按两下」。
 */
function attachZoomShortcuts(win) {
  if (!win || win.isDestroyed()) return
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return
    // 只认 Ctrl（mac 上是 Command），带了 Alt 的组合先不动，留给系统/输入法
    if (!(input.control || input.meta) || input.alt) return
    const direction = zoomDirectionFor(input)
    if (direction === null) return
    event.preventDefault()
    applyZoom(win, direction)
  })
}

module.exports = {
  ZOOM_STEPS,
  nearestZoomIndex,
  applyZoom,
  zoomIn,
  zoomOut,
  resetZoom,
  zoomDirectionFor,
  attachZoomShortcuts,
}
