/**
 * 两处 UI 修复的自检（无头 Chrome）：
 *
 * 1. 侧栏空状态的「＋ 新建连接」按钮：加号和文字要垂直居中对齐。
 *    回归原因：`.empty-side .icon { margin: 0 auto 10px }` 也命中了按钮里的小图标，
 *    把图标往上顶了约 5px，还把颜色改成灰的。现在只对 `.empty-side > .icon` 生效。
 *    脚本会先用旧规则复现偏移（应有明显偏差），再验证修复后的偏差 ≤ 1.5px。
 *
 * 2. 设置 → 数据存储：数据目录改为只读展示（不再有输入框/选择目录/保存/恢复默认位置），
 *    下面列出关键文件（connections.json / key.bin / sql-history.json / audit-log.json /
 *    update.json / drivers/）的完整路径，并保留「打开目录」「复制路径」。
 *    桌面版和浏览器模式都要显示路径；点开文件夹只有桌面版有。
 *
 * 脚本自己起临时服务（独立数据目录），不读写用户的真实连接配置。
 * 前置：npm run build
 * 用法：node scripts/verify-align-and-storage.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve('.')
const SHOT_DIR = path.join(ROOT, 'shots')
const PORT = Number(process.env.PORT || 3133)
const BASE = `http://127.0.0.1:${PORT}`
const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(condition, message) {
  if (condition) console.log(`   ✓ ${message}`)
  else {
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

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/meta`)
      if (res.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(150)
  }
  throw new Error('服务没起来')
}

/** 桌面端接口桩：让设置页走「桌面版」分支 */
function desktopStub(dataDir) {
  return `
    window.dbshell = Object.assign(window.dbshell || {}, {
      getSettings: async () => ({
        dataDir: ${JSON.stringify(dataDir)},
        defaultDir: ${JSON.stringify(dataDir)},
        customDir: null,
        ignoredCustomDir: null,
        warning: '',
        locationFile: 'C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\DBShell\\\\dbshell-location.json',
        pendingRestart: false,
        canChange: true,
      }),
      versions: async () => ({ app: '0.5.2', electron: '22.3.27', chrome: '108.0.5359.215', node: '16.17.1' }),
      openDir: async () => ({ ok: true }),
      chooseDataDir: async () => null,
      setDataDir: async () => ({ ok: true }),
      resetDataDir: async () => ({ ok: true }),
      relaunch: async () => ({ ok: true }),
    })
  `
}

/** 量按钮里图标与文字的垂直中心 */
async function measurePlusButton(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('.empty-side .btn')
    if (!btn) return null
    const svg = btn.querySelector('svg')
    if (!svg) return null
    const svgBox = svg.getBoundingClientRect()
    const btnBox = btn.getBoundingClientRect()
    const svgStyle = getComputedStyle(svg)
    const textNode = Array.from(btn.childNodes).find(
      (node) => node.nodeType === 3 && node.textContent.trim(),
    )
    let textBox = null
    if (textNode) {
      const range = document.createRange()
      range.selectNodeContents(textNode)
      textBox = range.getBoundingClientRect()
    }
    return {
      svgCenter: svgBox.top + svgBox.height / 2,
      svgHeight: svgBox.height,
      svgMarginBottom: svgStyle.marginBottom,
      svgColor: svgStyle.color,
      textColor: getComputedStyle(btn).color,
      text: textNode ? textNode.textContent.trim() : '',
      textCenter: textBox ? textBox.top + textBox.height / 2 : null,
      textHeight: textBox ? textBox.height : null,
      btnCenter: btnBox.top + btnBox.height / 2,
      btnHeight: btnBox.height,
    }
  })
}

function openSettings(page) {
  return page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' }))
  })
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  // 用固定的临时目录名，让截图里的路径好认；每次跑前清掉旧文件
  const dataDir = path.join(os.tmpdir(), 'dbshell-align-demo', 'dbshell-data')
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true })
  fs.mkdirSync(dataDir, { recursive: true })

  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  let browser
  try {
    await waitForServer()
    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--no-sandbox', '--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1200, height: 800 },
    })
    const page = await browser.newPage()
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })
    await page.evaluateOnNewDocument(desktopStub(dataDir))

    /* ---------------- 1. 侧栏空状态：＋ 与文字对齐 ---------------- */
    console.log('\n1. 侧栏空状态的「＋ 新建连接」对齐')

    // 让侧栏进入「没有连接」的空状态（不碰真实数据）
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = request.url()
      if (request.method() === 'GET' && /\/api\/connections\/?$/.test(url)) {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ connections: [] }),
        })
        return
      }
      void request.continue()
    })

    await page.goto(BASE, { waitUntil: 'networkidle2' })
    await page.waitForSelector('.empty-side .btn', { timeout: 10000 })

    // 先把旧规则注回去，确认能复现用户看到的偏移
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.id = 'legacy-empty-icon-rule'
      style.textContent = '.empty-side .icon{margin:0 auto 10px;color:#b9c3d6}'
      document.head.appendChild(style)
    })
    await sleep(120)
    const legacy = await measurePlusButton(page)
    check(Boolean(legacy), '找到侧栏空状态的「新建连接」按钮')
    const legacyGap = Math.abs(legacy.svgCenter - legacy.textCenter)
    console.log(
      `   旧规则：图标中心 ${legacy.svgCenter.toFixed(2)} / 文字中心 ${legacy.textCenter.toFixed(2)}` +
        `（偏差 ${legacyGap.toFixed(2)}px，图标 margin-bottom ${legacy.svgMarginBottom}）`,
    )
    check(legacyGap >= 3, '旧规则能复现加号偏上（偏差 ≥ 3px）')
    await page.evaluate(() => document.getElementById('legacy-empty-icon-rule')?.remove())
    await sleep(120)

    const fixed = await measurePlusButton(page)
    const gap = Math.abs(fixed.svgCenter - fixed.textCenter)
    console.log(
      `   修复后：图标中心 ${fixed.svgCenter.toFixed(2)} / 文字中心 ${fixed.textCenter.toFixed(2)}` +
        `（偏差 ${gap.toFixed(2)}px，图标 margin-bottom ${fixed.svgMarginBottom}）`,
    )
    check(gap <= 1.5, '修复后加号与文字垂直居中对齐（偏差 ≤ 1.5px）')
    check(fixed.svgMarginBottom === '0px', '按钮里的图标不再带 margin-bottom')
    check(fixed.svgColor === fixed.textColor, '按钮里的图标与文字同色（主按钮上都是白字）')
    check(
      Math.abs(fixed.svgCenter - fixed.btnCenter) <= 1,
      '加号也在按钮的垂直中心上',
    )
    check(consoleErrors.length === 0, `没有页面报错${consoleErrors.length ? `：${consoleErrors.join('；')}` : ''}`)

    const shotBox = await page.evaluate(() => {
      const btn = document.querySelector('.empty-side .btn')
      const empty = btn.closest('.empty-side')
      const rect = empty.getBoundingClientRect()
      return { x: rect.x, y: rect.y - 6, width: rect.width, height: rect.height + 12 }
    })
    await page.screenshot({
      path: path.join(SHOT_DIR, 'align-empty-sidebar.png'),
      clip: shotBox,
    })
    console.log('   截图 → shots/align-empty-sidebar.png')

    /* ---------------- 2. 设置 → 数据存储（桌面版） ---------------- */
    console.log('\n2. 设置 → 数据存储（桌面版）')
    await openSettings(page)
    await page.waitForSelector('.settings-layout', { timeout: 10000 })
    await page.waitForSelector('[data-settings-data-dir]', { timeout: 10000 })
    await sleep(300)

    const storage = await page.evaluate(() => {
      const text = document.querySelector('.settings-body')?.textContent || ''
      const rows = Array.from(document.querySelectorAll('.settings-body .settings-kv')).map((row) => ({
        label: row.querySelector('span')?.textContent?.trim() || '',
        value: row.querySelector('code')?.textContent?.trim() || '',
      }))
      return {
        text,
        rows,
        mainPath: document.querySelector('[data-settings-data-dir]')?.textContent?.trim() || '',
        mainPathTag: document.querySelector('[data-settings-data-dir]')?.tagName || '',
        hasPick: Boolean(document.querySelector('[data-action="choose-data-dir"]')),
        hasSave: Boolean(document.querySelector('[data-action="save-data-dir"]')),
        hasReset: Boolean(document.querySelector('[data-action="reset-data-dir"]')),
        hasInput: Boolean(document.querySelector('input[data-settings-data-dir]')),
        hasOpen: Boolean(document.querySelector('[data-action="open-data-dir"]')),
        hasCopy: Boolean(document.querySelector('[data-action="copy-data-dir"]')),
        footerButtons: Array.from(document.querySelectorAll('.modal-foot .btn')).map(
          (btn) => btn.textContent.trim(),
        ),
      }
    })

    check(!storage.hasPick, '没有「选择目录」按钮')
    check(!storage.hasSave, '没有「保存」按钮（数据目录不再可改）')
    check(!storage.hasReset, '没有「恢复默认位置」按钮')
    check(!storage.hasInput, '没有数据目录输入框')
    check(!storage.text.includes('选择目录'), '页面文字里也没有「选择目录」')
    check(!storage.footerButtons.includes('保存'), '弹窗底部没有「保存」按钮')
    check(storage.hasOpen, '保留「打开目录」')
    check(storage.hasCopy, '保留「复制路径」')
    check(storage.mainPathTag === 'CODE', '数据目录用只读的 code 展示，不是输入框')
    check(storage.mainPath === dataDir, `主路径显示 ${dataDir}`)

    const wanted = [
      ['连接配置', 'connections.json'],
      ['密码密钥', 'key.bin'],
      ['SQL 历史', 'sql-history.json'],
      ['审计日志', 'audit-log.json'],
      ['更新设置', 'update.json'],
      ['驱动目录', 'drivers'],
      ['视图私有注释（桌面版）', 'view-annotations.json'],
      ['位置记录', 'dbshell-location.json'],
    ]
    for (const [label, file] of wanted) {
      const row = storage.rows.find((item) => item.label === label)
      check(Boolean(row), `关键文件里有「${label}」`)
      if (row) {
        check(row.value.endsWith(file), `「${label}」指向 …\\${file}（实际 ${row.value}）`)
      }
    }
    check(
      storage.rows.filter((row) => row.value.startsWith(dataDir)).length >= 6,
      '关键文件都落在当前数据目录里',
    )

    const dialog = await page.$('.modal')
    if (dialog) await dialog.screenshot({ path: path.join(SHOT_DIR, 'settings-storage-desktop.png') })
    console.log('   截图 → shots/settings-storage-desktop.png')

    /* ---------------- 3. 浏览器模式：也能看到路径 ---------------- */
    console.log('\n3. 设置 → 数据存储（浏览器模式）')
    // 新开一个标签页（不注入桌面桩），模拟直接用浏览器打开 3001
    const webPage = await browser.newPage()
    await webPage.evaluateOnNewDocument(() => {
      // 保险：确保没有被别的脚本塞进 dbshell
      delete window.dbshell
    })
    await webPage.setRequestInterception(true)
    webPage.on('request', (request) => {
      const url = request.url()
      if (request.method() === 'GET' && /\/api\/connections\/?$/.test(url)) {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ connections: [] }),
        })
        return
      }
      void request.continue()
    })
    await webPage.goto(BASE, { waitUntil: 'networkidle2' })
    await webPage.waitForSelector('.empty-side .btn', { timeout: 10000 })
    await openSettings(webPage)
    await webPage.waitForSelector('[data-settings-data-dir]', { timeout: 10000 })
    await sleep(300)

    const browserMode = await webPage.evaluate(() => ({
      mainPath: document.querySelector('[data-settings-data-dir]')?.textContent?.trim() || '',
      hasOpen: Boolean(document.querySelector('[data-action="open-data-dir"]')),
      hasCopy: Boolean(document.querySelector('[data-action="copy-data-dir"]')),
      hint: document.querySelector('.settings-body')?.textContent?.includes('浏览器模式') || false,
      rowCount: document.querySelectorAll('.settings-body .settings-kv').length,
      text: document.querySelector('.settings-body')?.textContent || '',
    }))
    check(browserMode.mainPath === dataDir, '浏览器模式也显示真实数据目录')
    check(browserMode.rowCount >= 6, '浏览器模式也列出关键文件')
    check(!browserMode.text.includes('不能修改数据位置'), '不再出现「浏览器模式下不能修改数据位置」整段提示')
    check(browserMode.hasOpen === false, '浏览器模式不显示「打开目录」')
    check(browserMode.hasCopy, '浏览器模式仍可「复制路径」')
    check(browserMode.hint, '浏览器模式给出「用桌面版打开目录」的说明')

    const dialog2 = await webPage.$('.modal')
    if (dialog2) await dialog2.screenshot({ path: path.join(SHOT_DIR, 'settings-storage-browser.png') })
    console.log('   截图 → shots/settings-storage-browser.png')
    await webPage.close()
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.kill()
  }

  console.log('')
  if (failures.length) {
    console.log(`✗ ${failures.length} 项未通过：`)
    for (const item of failures) console.log(`  - ${item}`)
    process.exit(1)
  }
  console.log('✓ 全部通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
