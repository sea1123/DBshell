/**
 * 0.4.4 的三处界面小改动验证（无头 Chrome）：
 *   1. 欢迎页数据库图标外面不再有灰色描边
 *   2. 「查询成功，没有返回任何行」不再显示灰色表格图标
 *   3. binlog 未开启的诊断页不再显示「为什么不能做成开关」说明，
 *      并把 my.ini / my.cnf 的完整路径（从安装根目录开始）显示出来
 *
 * 前置：npm run build 后 node server/index.js 运行在 3001 端口。
 * binlog 接口用请求拦截伪造「未开启」响应，不依赖真实实例的 binlog 状态。
 * 用法：node scripts/verify-ui-tweaks.mjs
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3001'
const SHOT_DIR = path.resolve('shots')
const FAKE_CONFIG_FILE = 'D:\\mysql-8.0.40\\my.ini'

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

async function clickByText(page, selector, text) {
  const handle = await page.evaluateHandle(
    (sel, txt) => [...document.querySelectorAll(sel)].find((el) => (el.textContent || '').includes(txt)) ?? null,
    selector,
    text,
  )
  const element = handle.asElement()
  if (!element) throw new Error(`找不到文本包含「${text}」的 ${selector}`)
  await element.click()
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

  // 伪造「binlog 未开启」的诊断响应
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/binlog')) {
      const body = JSON.stringify({
        ok: true,
        available: false,
        reason: '当前实例没有开启 binlog',
        hint: `需要改 ${FAKE_CONFIG_FILE} 的 [mysqld] 段：加上 log-bin=mysql-bin（建议同时设置 binlog_format=ROW 和 server-id），保存后重启 MySQL 服务；没有 binlog 就无法做回滚。`,
        configFile: FAKE_CONFIG_FILE,
        config: {},
      })
      void request.respond({ status: 200, contentType: 'application/json', body })
      return
    }
    void request.continue()
  })

  try {
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('.app', { timeout: 15000 })
    await page.waitForSelector('.placeholder-mark', { timeout: 15000 })

    console.log('1. 欢迎页数据库图标不再有灰色描边')
    const welcome = await page.evaluate(() => {
      const mark = document.querySelector('.placeholder-mark')
      const style = getComputedStyle(mark)
      return {
        borderWidth: style.borderTopWidth,
        borderStyle: style.borderTopStyle,
        background: style.backgroundColor,
        hasSvg: Boolean(mark.querySelector('svg')),
      }
    })
    check(welcome.borderWidth === '0px' || welcome.borderStyle === 'none', `图标外框已去掉（border=${welcome.borderWidth}）`)
    check(welcome.background === 'rgba(0, 0, 0, 0)', `图标底色透明（${welcome.background}）`)
    check(welcome.hasSvg, '数据库线条图标仍保留')
    await page.screenshot({ path: path.join(SHOT_DIR, 'ui-tweak-01-welcome.png') })

    console.log('2. 空结果不再显示灰色表格图标')
    await page.waitForFunction(() => document.querySelectorAll('[data-node="conn"]').length > 0, { timeout: 20000 })
    await page.click('[data-node="conn"]')
    await clickByText(page, '.topbar button', '新建查询')
    await page.waitForSelector('.cm-content', { timeout: 15000 })
    await page.click('.cm-content')
    await page.keyboard.type('SELECT 1 AS x FROM DUAL WHERE 1 = 0')
    await page.keyboard.down('Control')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await page.waitForSelector('.grid-empty', { timeout: 20000 })
    const empty = await page.evaluate(() => {
      const box = document.querySelector('.grid-empty')
      return {
        text: (box.textContent || '').trim(),
        icons: box.querySelectorAll('svg').length,
      }
    })
    check(empty.text.includes('查询成功，没有返回任何行'), '空结果提示文字还在')
    check(empty.icons === 0, `空结果不再有图标（剩 ${empty.icons} 个）`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'ui-tweak-02-empty-grid.png') })

    console.log('3. binlog 未开启：去掉解释框，显示完整 my.ini 路径')
    await page.click('[data-action="open-diagnose"]')
    await page.waitForSelector('.tool-tab', { timeout: 15000 })
    await clickByText(page, '.tool-tab', 'binlog')
    await page.waitForSelector('.tool-empty', { timeout: 20000 })
    const diagnose = await page.evaluate(() => {
      const box = document.querySelector('.tool-empty')
      return {
        text: (box.textContent || '').replace(/\s+/g, ' '),
        hasWhy: (box.textContent || '').includes('为什么不能做成开关'),
        whyNode: document.querySelectorAll('.binlog-why').length,
      }
    })
    check(diagnose.text.includes(FAKE_CONFIG_FILE), '提示里显示完整的 my.ini 路径')
    check(!diagnose.hasWhy, '不再显示「为什么不能做成开关」解释')
    check(diagnose.whyNode === 0, '解释框节点已移除')
    await page.screenshot({ path: path.join(SHOT_DIR, 'ui-tweak-03-binlog.png') })

    check(consoleErrors.length === 0, `没有控制台错误${consoleErrors.length ? `：${consoleErrors.slice(0, 2).join(' | ')}` : ''}`)
  } finally {
    await browser.close()
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('界面小改动验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
