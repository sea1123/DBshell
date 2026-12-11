/**
 * 设置 → 数据库驱动：安装状态、驱动目录、打开按钮（浏览器下降级）。
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口。
 * 用法：node scripts/verify-driver-manager.mjs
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const meta = await fetch(`${BASE}/api/meta`).then((response) => response.json())

  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1500, height: 900 },
  })

  try {
    const page = await browser.newPage()
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' }))
    })
    await page.waitForSelector('.settings-layout')
    await page.click('[data-settings-nav="drivers"]')
    await page.waitForSelector('.driver-status-row')
    await sleep(250)

    const rows = await page.$$eval('.driver-status-row', (els) =>
      els.map((el) => ({
        id: el.getAttribute('data-driver-status'),
        text: el.textContent || '',
        pill: el.querySelector('.driver-status-pill')?.textContent || '',
      })),
    )
    const damengInstalled = Boolean(meta.drivers.find((driver) => driver.id === 'dameng')?.installed)
    check(rows.length === meta.drivers.length, `驱动列表显示 ${meta.drivers.length} 项`)
    check(
      rows.some((row) => row.id === 'dameng' && (damengInstalled ? row.pill.includes('可用') : row.pill.includes('需安装驱动'))),
      damengInstalled ? '达梦显示「可用」' : '达梦显示「需安装驱动」',
    )
    check(
      rows.filter((row) => row.id !== 'dameng').every((row) => row.pill.includes('可用')),
      '内置驱动显示「可用」',
    )
    check(rows.every((row) => row.text.length > 0), '每行都有说明文字')

    const dir = await page.$eval('[data-driver-dir]', (el) => el.value)
    check(dir.includes('drivers'), `驱动目录路径可见（${dir}）`)
    const openDisabled = await page.$eval('[data-action="open-driver-dir"]', (el) => el.disabled)
    check(openDisabled === true, '浏览器模式下「打开驱动目录」置灰')
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-37-driver-manager.png') })

    check(consoleErrors.length === 0, `浏览器控制台没有报错${consoleErrors.length ? `（${consoleErrors[0]}）` : ''}`)
  } finally {
    await browser.close()
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${failures.length} 项未通过：`)
    for (const failure of failures) console.log(`   - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('✅ 驱动管理页通过，截图在 shots/verify-37-driver-manager.png')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
