/**
 * 自动更新弹窗的无头验证（真实 React 界面 + 假 dbshell 桥）。
 *
 * 为什么用假桥：更新状态由 Electron 主进程推送，浏览器里没有。
 * 这里在页面加载前注入 window.dbshell.updates，覆盖弹窗的各个状态与按钮行为。
 *
 * 前置：npm run build + node server/index.js（3001）
 * 用法：node scripts/verify-update-ui.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')

const failures = []
const consoleErrors = []

function check(condition, message) {
  if (condition) {
    console.log(`   ✓ ${message}`)
  } else {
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

/** 注入到页面的假桥：状态可被测试脚本改写 */
const stubScript = `
window.__updateStub = (() => {
  const listeners = new Set()
  let state = {
    phase: 'idle',
    mode: 'install',
    currentVersion: '0.4.0',
    latest: null,
    progress: null,
    error: null,
    canInstall: true,
    feedConfigured: true,
    autoCheck: true,
    checkedAt: 0,
    homepage: '',
    saveDir: 'C:\\\\Users\\\\me\\\\Downloads',
    savedPath: '',
    savedSize: 0,
    reused: false,
  }
  const calls = []
  let saveGeneration = 0
  const emit = () => { for (const fn of listeners) fn(state) }
  const set = (patch) => { state = { ...state, ...patch }; emit(); return state }

  const latest = {
    version: '0.5.0',
    url: 'https://example.invalid/DBShell-0.5.0-setup.exe',
    sha256: 'a'.repeat(64),
    size: 76_053_210,
    notes: ['修复：自动回滚文件列表不刷新', '新增：启动时自动检查更新'],
    pubDate: '2026-12-06',
    mandatory: false,
    homepage: 'https://gitee.com/me/dbshell/releases',
  }

  const api = {
    getState: async () => state,
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    check: async () => { calls.push('check'); return set({ phase: 'checking' }) },
    download: async () => {
      calls.push('download')
      set({ phase: 'downloading', latest, progress: { received: 0, total: latest.size, percent: 0, bytesPerSecond: 0 } })
      setTimeout(() => set({ phase: 'downloading', progress: { received: 38_026_605, total: latest.size, percent: 50, bytesPerSecond: 4_200_000 } }), 120)
      setTimeout(() => set({ phase: 'ready', progress: { received: latest.size, total: latest.size, percent: 100, bytesPerSecond: 0 } }), 1500)
      return state
    },
    install: async () => { calls.push('install'); return set({ phase: 'installing' }) },
    /** 「获取最新版本安装包」第一步：只弹确认，不联网 */
    prepareSave: async () => {
      calls.push('prepareSave')
      return set({
        phase: 'confirm', mode: 'save', latest: null, progress: null,
        savedPath: '', savedSize: 0, reused: false,
      })
    },
    /** 「获取最新版本安装包」：模拟检查 → 下载 → 保存到下载目录 */
    saveInstaller: async () => {
      calls.push('saveInstaller')
      const gen = ++saveGeneration
      const later = (fn, ms) => setTimeout(() => { if (gen === saveGeneration) fn() }, ms)
      set({ phase: 'checking', mode: 'save', latest: null, progress: null, savedPath: '', reused: false })
      later(() => set({
        phase: 'downloading', mode: 'save', latest,
        progress: { received: 0, total: latest.size, percent: 0, bytesPerSecond: 0 },
      }), 150)
      later(() => set({ phase: 'downloading', progress: { received: 38_026_605, total: latest.size, percent: 50, bytesPerSecond: 6_000_000 } }), 300)
      later(() => set({
        phase: 'ready', mode: 'save', latest,
        progress: { received: latest.size, total: latest.size, percent: 100, bytesPerSecond: 0 },
        savedPath: 'C:\\\\Users\\\\me\\\\Downloads\\\\DBShell-0.5.0-setup.exe',
        savedSize: latest.size,
        reused: false,
      }), 1600)
      return state
    },
    /** 下载中取消：停掉还在跑的定时器，回到 idle */
    cancel: async () => {
      calls.push('cancel')
      saveGeneration += 1
      return set({
        phase: 'idle', mode: 'install', latest: null, progress: null,
        savedPath: '', savedSize: 0, reused: false,
      })
    },
    showSaved: async () => { calls.push('showSaved'); return { ok: true } },
    dismiss: async () => { calls.push('dismiss'); return set({ phase: 'idle' }) },
    skip: async () => { calls.push('skip'); return set({ phase: 'idle' }) },
    close: async () => { calls.push('close'); return set({ phase: 'idle' }) },
    getConfig: async () => ({
      currentVersion: '0.4.0', feedUrl: '', effectiveFeedUrl: 'https://gitee.com/me/dbshell/raw/master/update/latest.json',
      defaultFeedUrl: 'https://gitee.com/me/dbshell/raw/master/update/latest.json', configured: true,
      autoCheck: true, canInstall: true, supported: true, skippedVersion: '', homepage: 'https://gitee.com/me/dbshell/releases',
    }),
    setConfig: async () => { calls.push('setConfig'); return { ok: true, config: await api.getConfig() } },
    openHomepage: async () => { calls.push('homepage'); return { ok: true } },
  }

  window.dbshell = Object.assign(window.dbshell || {}, {
    updates: api,
    // 设置页也会用到这几个接口，补齐免得报 getSettings is not a function
    getSettings: async () => ({
      dataDir: 'C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\DBShell\\\\DBdata',
      defaultDir: 'C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\DBShell\\\\DBdata',
      customDir: null,
      locationFile: 'C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\DBShell\\\\dbshell-location.json',
      pendingRestart: false,
      canChange: true,
    }),
    versions: async () => ({ app: '0.4.0', electron: '22.3.27', chrome: '108.0.5359.215', node: '16.17.1' }),
    chooseDataDir: async () => null,
    setDataDir: async () => ({ ok: true }),
    resetDataDir: async () => ({ ok: true }),
    relaunch: async () => ({ ok: true }),
    openDir: async () => ({ ok: true }),
  })
  return {
    set, calls,
    getState: () => state,
    showAvailable: () => set({ phase: 'available', latest, mode: 'install' }),
    showError: () => set({ phase: 'error', latest: null, error: { code: 'network', message: '连接更新源超时，请检查网络' } }),
    showUptodate: () => set({ phase: 'uptodate', latest: null }),
    showSaveError: () => set({
      phase: 'error', mode: 'save', latest: null, progress: null,
      error: { code: 'download', message: '安装包校验失败（sha256 不一致），请重新下载' },
    }),
  }
})()
`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function textOf(page, selector) {
  return page.$eval(selector, (el) => el.textContent || '').catch(() => '')
}

async function clickAction(page, action) {
  await page.click(`[data-action="${action}"]`)
  await sleep(180)
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
  })

  await page.evaluateOnNewDocument(stubScript)
  await page.goto(BASE, { waitUntil: 'networkidle2' })
  await sleep(400)

  console.log('1. 初始状态不显示更新弹窗')
  check((await page.$('.update-body')) === null, '没有新版本时不弹窗')

  console.log('2. 发现新版本：显示版本号、更新说明、三个选择')
  await page.evaluate(() => window.__updateStub.showAvailable())
  await sleep(260)
  const modalTitle = await textOf(page, '.modal-title')
  check(modalTitle.includes('0.5.0'), `弹窗标题带新版本号（${modalTitle.trim()}）`)
  check((await textOf(page, '.modal')).includes('0.4.0'), '副标题显示当前版本')
  check((await page.$$('.update-notes li')).length === 2, '更新说明逐条列出')
  check((await page.$('[data-action="update-download"]')) !== null, '有「立即更新」按钮')
  check((await page.$('[data-action="update-later"]')) !== null, '有「稍后（继续用旧版本）」按钮')
  check((await page.$('[data-action="update-skip"]')) !== null, '有「跳过此版本」按钮')

  // 误点遮罩不该把提示关掉（用户反馈：点到弹窗外面，弹窗直接消失）
  await page.evaluate(() => {
    const overlay = document.querySelector('.overlay')
    overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  })
  await sleep(150)
  check((await page.$('.update-body')) !== null, '误点弹窗外面的遮罩不会关掉提示')

  await page.screenshot({ path: path.join(SHOT_DIR, 'update-01-available.png') })

  console.log('3. 继续用旧版本：只关弹窗，不下载')
  await clickAction(page, 'update-later')
  check((await page.$('.update-body')) === null, '点「稍后」后弹窗关闭')
  check((await page.evaluate(() => window.__updateStub.calls)).includes('dismiss'), '调用了 dismiss（记 24 小时不再提示）')
  check(!(await page.evaluate(() => window.__updateStub.calls)).includes('download'), '没有触发下载')

  console.log('4. 下载进度')
  await page.evaluate(() => window.__updateStub.showAvailable())
  await sleep(200)
  await clickAction(page, 'update-download')
  await sleep(30)
  const downloadingText = await textOf(page, '[data-update-progress]')
  check(downloadingText.length > 0, `下载中显示进度文案（${downloadingText.trim()}）`)
  check((await page.$('.update-progress-track')) !== null, '有进度条')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-02-downloading.png') })

  console.log('5. 下载完成 → 提示安装并重启')
  await sleep(1600)
  check((await textOf(page, '.modal')).includes('已下载并校验通过'), '提示下载与校验完成')
  check((await page.$('[data-action="update-install"]')) !== null, '出现「立即安装并重启」')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-03-ready.png') })

  console.log('6. 点安装 → 进入安装中状态')
  await clickAction(page, 'update-install')
  const installingText = await textOf(page, '.modal')
  check(installingText.includes('正在安装更新') || installingText.includes('正在重启安装'), '显示安装中提示')
  check((await page.evaluate(() => window.__updateStub.calls)).includes('install'), '调用了 install')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-04-installing.png') })

  console.log('7. 网络错误状态')
  await page.evaluate(() => window.__updateStub.showError())
  await sleep(220)
  const errText = await textOf(page, '.update-error')
  check(errText.includes('连接更新源超时'), '显示错误原因')
  check((await page.$('[data-action="update-close"]')) !== null, '错误时可以关闭')
  check((await page.$('[data-action="update-retry"]')) !== null, '错误时提供「重试」')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-05-error.png') })
  await clickAction(page, 'update-close')
  check((await page.$('.update-body')) === null, '关闭后不再显示')

  console.log('8. 已是最新版本（手动检查）')
  await page.evaluate(() => window.__updateStub.showUptodate())
  await sleep(220)
  check((await textOf(page, '.modal')).includes('已是最新版本'), '提示已是最新版本')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-06-uptodate.png') })
  await page.click('[data-action="update-close"]')
  await sleep(150)

  console.log('9. 帮助菜单「获取最新版本安装包」：先确认，再下载')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'download-installer' })))
  await sleep(150)
  const menuCalls = await page.evaluate(() => window.__updateStub.calls)
  check(menuCalls.includes('prepareSave'), '菜单动作先调用 prepareSave（不直接下载）')
  check(!menuCalls.includes('saveInstaller'), '还没确认时没有开始下载')
  const confirmTitle = await textOf(page, '.modal-title')
  check(confirmTitle.includes('获取最新安装包'), `确认框标题（${confirmTitle.trim()}）`)
  check((await page.$('[data-action="update-confirm-download"]')) !== null, '有「确认下载」按钮')
  check((await textOf(page, '.modal')).includes('不会安装'), '说明只保存、不安装')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-08-saving-confirm.png') })

  await clickAction(page, 'update-confirm-download')
  const confirmCalls = await page.evaluate(() => window.__updateStub.calls)
  check(confirmCalls.includes('saveInstaller'), '点「确认下载」后才调 saveInstaller')
  await sleep(350)
  check((await page.$('.update-progress-track')) !== null, '保存模式也显示下载进度条')
  check((await textOf(page, '.modal')).includes('不会自动安装'), '明确告知只保存、不会自动安装')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-08-saving.png') })
  await sleep(1500)
  const savedTitle = await textOf(page, '.modal-title')
  check(savedTitle.includes('安装包已保存'), `下载完成标题变成「安装包已保存」（${savedTitle.trim()}）`)
  check(
    (await textOf(page, '[data-update-saved-path]')).includes('DBShell-0.5.0-setup.exe'),
    '显示安装包保存的完整路径',
  )
  check((await textOf(page, '.modal')).includes('已下载并校验通过'), '提示已校验通过')
  check((await page.$('[data-action="update-show-saved"]')) !== null, '提供「打开所在文件夹」')
  check((await page.$('[data-action="update-install"]')) === null, '保存流程没有安装按钮')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-09-saved.png') })
  await clickAction(page, 'update-show-saved')
  check(
    (await page.evaluate(() => window.__updateStub.calls)).includes('showSaved'),
    '点「打开所在文件夹」调用 showSaved',
  )
  await clickAction(page, 'update-close')
  check((await page.$('.update-body')) === null, '关闭后弹窗消失')

  console.log('9.1 下载中取消：点 × 立即停止，且不会被迟到的进度重新弹出来')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'download-installer' })))
  await sleep(120)
  await page.click('[data-action="update-confirm-download"]')
  await sleep(220)
  check((await page.$('.update-progress-track')) !== null, '已经进入下载中')
  await page.click('.modal-head .mini-btn')
  await sleep(200)
  check((await page.$('.update-body')) === null, '点 × 后弹窗关闭')
  const cancelCalls = await page.evaluate(() => window.__updateStub.calls)
  check(cancelCalls.includes('cancel'), '调用了 cancel')
  const cancelState = await page.evaluate(() => window.__updateStub.getState())
  check(cancelState.phase === 'idle', '取消后状态回到 idle')
  await sleep(1800)
  check((await page.$('.update-body')) === null, '取消后不会被迟到的下载进度重新弹出来')

  console.log('10. 获取安装包失败：能关闭，也能重试')
  await page.evaluate(() => window.__updateStub.showSaveError())
  await sleep(220)
  check((await textOf(page, '.update-error')).includes('校验失败'), '显示失败原因')
  check((await page.$('[data-action="update-save-retry"]')) !== null, '提供重新获取安装包的「重试」')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-09b-save-error.png') })
  await clickAction(page, 'update-save-retry')
  check(
    (await page.evaluate(() => window.__updateStub.calls)).filter((item) => item === 'saveInstaller').length >= 2,
    '重试重新调用 saveInstaller',
  )
  await sleep(1800)
  await clickAction(page, 'update-close')

  console.log('11. 设置页不再有「关于」，改到 帮助 → 关于 DBShell')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' })))
  await sleep(300)
  const settingsNav = await page.evaluate(() =>
    [...document.querySelectorAll('[data-settings-nav]')].map((el) => el.getAttribute('data-settings-nav')),
  )
  check(!settingsNav.includes('about'), '设置页左侧没有「关于」分类')
  check((await page.$('[data-dialog="about"]')) === null, '设置页里不再有关于内容')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-07-settings.png') })
  await page.click('.modal-head .mini-btn')
  await sleep(250)
  check((await page.$('.settings-layout')) === null, '设置弹窗已关闭')

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'about' })))
  await page.waitForSelector('[data-dialog="about"]', { timeout: 5000 })
  const aboutText = await textOf(page, '[data-dialog="about"]')
  check((await textOf(page, '.modal-title')).includes('关于 DBShell'), '弹窗标题是「关于 DBShell」')
  check(aboutText.includes('版本'), '关于弹窗显示版本')
  check(aboutText.includes('0.4.0'), '关于弹窗显示程序版本号')
  check(!/Electron|Chromium|Node/.test(aboutText), '关于弹窗只显示程序版本，不显示 Electron/Chromium/Node')
  check((await page.$('[data-action="update-feed-input"]')) === null, '关于弹窗不再显示「更新源」输入框')
  check(aboutText.includes('自动检查更新'), '关于弹窗有自动检查更新开关')
  check((await page.$('[data-action="check-update"]')) !== null, '关于弹窗有「检查更新」按钮')
  await page.screenshot({ path: path.join(SHOT_DIR, 'update-07-about.png') })

  await page.click('[data-action="toggle-auto-check"]')
  await sleep(200)
  check((await page.evaluate(() => window.__updateStub.calls)).includes('setConfig'), '切换自动检查更新会保存配置')

  await page.click('[data-action="check-update"]')
  await sleep(300)
  check((await page.evaluate(() => window.__updateStub.calls)).includes('check'), '点「检查更新」调用更新检查')
  // 检查结果会弹出更新弹窗，先让状态回 idle，再关关于弹窗
  await page.evaluate(() => window.__updateStub.set({ phase: 'idle' }))
  await sleep(200)
  await page.evaluate(() => document.querySelector('[data-action="about-close"]')?.click())
  await sleep(200)
  check((await page.$('[data-dialog="about"]')) === null, '点「关闭」后关于弹窗消失')

  console.log('11.1 非 Windows 平台（supported=false）：只显示版本和说明')
  await page.evaluate(() => {
    const original = window.dbshell.updates.getConfig
    window.dbshell.updates.getConfig = async () => ({ ...(await original()), supported: false })
  })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'about' })))
  await page.waitForSelector('[data-dialog="about"]', { timeout: 5000 })
  const aboutNonWindows = await textOf(page, '[data-dialog="about"]')
  check(aboutNonWindows.includes('只在 Windows 版提供'), 'macOS 提示自动更新仅 Windows 版提供')
  check((await page.$('[data-action="check-update"]')) === null, 'macOS 没有「检查更新」按钮')
  check((await page.$('[data-action="toggle-auto-check"]')) === null, 'macOS 没有自动检查开关')
  await page.evaluate(() => document.querySelector('[data-action="about-close"]')?.click())
  await sleep(200)

  check(consoleErrors.length === 0, `没有控制台错误${consoleErrors.length ? `：${consoleErrors.slice(0, 3).join(' | ')}` : ''}`)

  await browser.close()

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('自动更新弹窗验证全部通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})