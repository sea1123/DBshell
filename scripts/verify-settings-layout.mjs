/**
 * 临时验证：设置对话框各分类高度一致 + 关于弹窗副标题不再带 MySQL / PostgreSQL。
 */
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3011'
const SHOT_DIR = path.resolve('shots')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const failures = []

function findBrowser() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
  for (const c of candidates) if (fs.existsSync(c)) return c
  throw new Error('找不到浏览器')
}

function check(cond, msg) {
  if (cond) console.log(`   ✓ ${msg}`)
  else {
    failures.push(msg)
    console.log(`   ✗ ${msg}`)
  }
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  try {
    await page.goto(BASE, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.conn-row')

    // 打开设置，切两个分类量高度
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'settings' })))
    await page.waitForSelector('.settings-layout')
    const heightOf = () => page.$eval('.modal', (el) => Math.round(el.offsetHeight))
    const metrics = () =>
      page.evaluate(() => {
        const h = (sel) => {
          const el = document.querySelector(sel)
          return el ? Math.round(el.offsetHeight) : null
        }
        return { modal: h('.modal'), body: h('.modal-body'), layout: h('.settings-layout'), inner: h('.settings-body'), foot: h('.modal-foot') }
      })
    const storageHeight = await heightOf()
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-40-settings-storage.png') })

    await page.evaluate(() => {
      const item = [...document.querySelectorAll('[data-settings-nav]')].find((el) => (el.textContent || '').includes('数据库驱动'))
      item?.click()
    })
    await sleep(300)
    const driverHeight = await heightOf()
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-41-settings-drivers.png') })
    check(Math.abs(storageHeight - driverHeight) <= 2, `设置各分类对话框高度一致（${storageHeight} vs ${driverHeight}）`)

    // 关闭设置，打开关于
    await page.keyboard.press('Escape')
    await sleep(200)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: 'about' })))
    await page.waitForSelector('.about-dialog')
    const sub = await page.$eval('.about-sub', (el) => (el.textContent || '').trim())
    check(sub === '轻量数据库客户端', `关于副标题已去掉 MySQL / PostgreSQL（实际：${sub}）`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'verify-42-about.png') })
    check(errors.length === 0, `浏览器控制台没有报错${errors.length ? '：' + errors[0] : ''}`)
  } finally {
    await browser.close()
  }
  console.log('')
  if (failures.length) {
    console.log(`❌ ${failures.length} 项未通过`)
    process.exitCode = 1
  } else {
    console.log('✅ 设置窗口尺寸一致、关于副标题已去掉，截图 shots/verify-40 ~ 42')
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
