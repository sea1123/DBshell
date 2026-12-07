/**
 * 发布工具网页端的端到端验证：真服务 + 假 Gitee + 无头浏览器。
 *
 * 走一遍：打开页面 → 填安装包路径 → 自动读取信息 → 写更新说明 →
 * 点「上传并发布」→ 等检测通过 → 断言仓库里的 latest.json 正确。
 *
 * 用法：node scripts/verify-publisher-ui.mjs
 * 截图输出：shots/publisher-0*.png
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startMockGitee, blobSha } from './mock-gitee.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const SHOT_DIR = path.join(root, 'shots')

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

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (response.ok) return true
    } catch {
      /* 还没起来 */
    }
    await sleep(150)
  }
  return false
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve()
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', () => resolve())
    setTimeout(resolve, 3000)
  })
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-publisher-ui-'))
  const version = '9.9.9'
  const fileName = `DBShell-${version}-setup.exe`
  const payload = crypto.randomBytes(128 * 1024)
  fs.writeFileSync(path.join(tmp, fileName), payload)
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex')
  const installerPath = path.join(tmp, fileName)

  const mock = await startMockGitee({ assetDir: tmp })
  const configFile = path.join(tmp, 'config.local.json')
  const baseConfig = {
    token: 'test-token',
    owner: 'me',
    repo: 'demo',
    branch: 'master',
    feedPath: 'release/latest.json',
    apiBase: mock.apiBase,
    feedUrl: mock.feedUrl('master', 'release/latest.json'),
    // 测试别覆盖仓库里真的 release/latest.json
    localFeedPath: path.join(tmp, 'release', 'latest.json'),
  }
  fs.writeFileSync(configFile, JSON.stringify(baseConfig, null, 2), 'utf8')

  const port = await freePort()
  const serverLog = []
  const child = spawn(process.execPath, [path.join(root, 'tools/publisher/server.mjs'), '--no-open', '--port', String(port)], {
    cwd: root,
    env: { ...process.env, PUBLISHER_CONFIG: configFile, GITEE_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => serverLog.push(String(chunk)))
  child.stderr.on('data', (chunk) => serverLog.push(String(chunk)))

  let browser = null
  let page = null
  try {
    const healthy = await waitForHealth(port)
    check(healthy, '发布工具服务已启动')
    if (!healthy) throw new Error(`服务没起来：\n${serverLog.join('')}`)

    browser = await puppeteer.launch({
      executablePath: findBrowser(),
      headless: true,
      args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
      defaultViewport: { width: 1440, height: 980 },
    })
    page = await browser.newPage()
    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle2' })
    await sleep(300)

    console.log('1. 页面加载与配置显示')
    const repoLine = await page.$eval('#repoLine', (el) => el.textContent || '')
    check(repoLine.includes('me/demo'), `显示仓库 ${repoLine.trim()}`)
    const tokenPill = await page.$eval('#tokenPill', (el) => el.textContent || '')
    check(tokenPill.includes('已配置'), `Token 状态：${tokenPill.trim()}`)
    await page.screenshot({ path: path.join(SHOT_DIR, 'publisher-01-empty.png') })

    console.log('2. 填入安装包路径后自动读取信息')
    await page.type('#path', installerPath)
    await page.evaluate(() => document.getElementById('path').dispatchEvent(new Event('change')))
    await page.waitForSelector('#infoBox:not(.hidden)', { timeout: 15000 })
    const fileNameText = await page.$eval('#fileName', (el) => el.textContent || '')
    const versionValue = await page.$eval('#version', (el) => el.value || '')
    const shaText = await page.$eval('#shaText', (el) => el.textContent || '')
    check(fileNameText === fileName, `文件名正确：${fileNameText}`)
    check(versionValue === version, `版本号自动识别：${versionValue}`)
    check(shaText === expectedSha, 'sha256 自动计算正确')

    console.log('3. 写更新说明，预览 latest.json')
    await page.click('#notes')
    await page.type('#notes', '新增：发布工具\n修复：自动回滚排序')
    await sleep(500)
    const preview = await page.$eval('#preview', (el) => el.textContent || '')
    check(preview.includes('"version": "9.9.9"'), '预览里有版本号')
    check(preview.includes('新增：发布工具') && preview.includes('修复：自动回滚排序'), '预览里有两条更新说明')

    console.log('3.1 保存到本地 latest.json')
    await page.click('#saveLocal')
    await page.waitForFunction(
      () => (document.getElementById('saveHint')?.textContent || '').startsWith('已保存'),
      { timeout: 8000 },
    )
    const savedFile = path.join(tmp, 'release', 'latest.json')
    check(fs.existsSync(savedFile), '本地写出了 latest.json')
    if (fs.existsSync(savedFile)) {
      const saved = JSON.parse(fs.readFileSync(savedFile, 'utf8'))
      check(saved.version === version && saved.sha256 === expectedSha, '本地文件内容正确')
    }
    await page.screenshot({ path: path.join(SHOT_DIR, 'publisher-02-filled.png') })

    console.log('4. 点「上传并发布」，等检测完成')
    const enabled = await page.$eval('#publish', (el) => !el.disabled)
    check(enabled, '发布按钮可用')
    await page.click('#publish')
    await page.waitForSelector('.result.ok', { timeout: 90000 })
    const resultText = await page.$eval('#result', (el) => el.textContent || '')
    check(resultText.includes('发布完成'), '显示发布完成')
    check(resultText.includes('清单版本号正确'), '检测项：清单版本号正确')
    check(resultText.includes('安装包可下载'), '检测项：安装包可下载')
    await page.evaluate(() => document.getElementById('result').scrollIntoView({ block: 'center' }))
    await sleep(200)
    await page.screenshot({ path: path.join(SHOT_DIR, 'publisher-03-done.png') })

    console.log('5. 假 Gitee 里的数据正确')
    const manifestFile = mock.db.files.get('release/latest.json')
    check(Boolean(manifestFile), 'latest.json 已提交到仓库')
    if (manifestFile) {
      const manifest = JSON.parse(manifestFile.content)
      check(manifest.version === version, `清单版本 ${manifest.version}`)
      check(manifest.sha256 === expectedSha, '清单 sha256 与安装包一致')
      check(manifest.size === payload.length, '清单大小与安装包一致')
      check(Array.isArray(manifest.notes) && manifest.notes.length === 2, '清单里有 2 条更新说明')
    }
    const assets = [...mock.db.assets.values()]
    check(assets.some((item) => item.name === fileName), '安装包已上传为 Release 附件')

    console.log('6. Token 未配置时页面直接给输入框')
    fs.writeFileSync(configFile, JSON.stringify({ ...baseConfig, token: '' }, null, 2), 'utf8')
    await page.reload({ waitUntil: 'networkidle2' })
    await page.waitForFunction(
      () => (document.getElementById('tokenPill')?.textContent || '').includes('未配置'),
      { timeout: 10000 },
    )
    const tokenFormVisible = await page.$eval('#tokenForm', (el) => !el.classList.contains('hidden'))
    check(tokenFormVisible, '未配置时标题下出现 Token 输入框')
    const tokenHintText = await page.$eval('#tokenHint', (el) => el.textContent || '')
    check(tokenHintText.includes('粘贴'), '提示告诉用户可以直接粘贴')
    await page.screenshot({ path: path.join(SHOT_DIR, 'publisher-04-token.png') })

    await page.click('#tokenInput')
    await page.type('#tokenInput', 'test-token-from-page')
    await page.click('#saveToken')
    await page.waitForFunction(
      () => (document.getElementById('tokenPill')?.textContent || '').includes('已配置'),
      { timeout: 10000 },
    )
    const storedToken = JSON.parse(fs.readFileSync(configFile, 'utf8')).token
    check(storedToken === 'test-token-from-page', '页面保存的 Token 写进了配置文件')

    console.log('7. 已配置后还能更换 Token')
    const changeVisible = await page.$eval('#changeToken', (el) => !el.classList.contains('hidden'))
    check(changeVisible, '已配置时显示「更换 Token」')
    await page.click('#changeToken')
    const formAgain = await page.$eval('#tokenForm', (el) => !el.classList.contains('hidden'))
    check(formAgain, '点「更换 Token」重新出现输入框')

    check(consoleErrors.length === 0, `没有控制台错误${consoleErrors.length ? `：${consoleErrors.slice(0, 3).join(' | ')}` : ''}`)
  } finally {
    if (page) await page.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    await killTree(child.pid)
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('发布工具网页端验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
