/**
 * DBShell 发布更新工具（本地网页版，只监听 127.0.0.1）。
 *
 * 打开后：
 *   1. 选安装包（调 Windows 文件选择框）→ 自动读出版本、大小、sha256
 *   2. 填更新说明、勾是否重要更新 → 右侧实时预览 latest.json
 *   3. 点「上传并发布」→ 建/找 Release → 传附件 → 更新仓库里的 latest.json → 跑检测
 *   4. 每一步状态、日志和最终检测结果都显示在页面上
 *
 * 用法：
 *   node tools/publisher/server.mjs            # 自动选端口并打开浏览器
 *   node tools/publisher/server.mjs --port 4600
 *   node tools/publisher/server.mjs --no-open
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  here,
  repoRoot,
  resolveConfig,
  publicConfig,
  configFilePath,
  readLocalConfig,
  normalizeToken,
  normalizeVersion,
  versionFromFileName,
  sha256File,
  formatBytes,
  redact,
} from './lib.mjs'
import { createGitee, GiteeError } from './gitee.mjs'
import { requestJson } from './http.mjs'
import { verifyPublish } from './verify.mjs'
import { runPublish } from './publish-core.mjs'

const execFileAsync = promisify(execFile)

const PUBLIC_DIR = path.join(here, 'public')
const MAX_BODY = 1024 * 1024
const MAX_JOBS = 20
/** 只有轻量启动器会打开：允许页面上的「关闭工具」直接把服务停掉 */
const allowShutdown = process.env.PUBLISHER_ALLOW_SHUTDOWN === '1' || process.argv.includes('--allow-shutdown')
const jobs = new Map()

/** 只留最近 20 个任务，别让内存无限涨 */
function pruneJobs() {
  if (jobs.size <= MAX_JOBS) return
  const finished = [...jobs.entries()]
    .filter(([, job]) => job.status !== 'running')
    .sort((a, b) => a[1].startedAt - b[1].startedAt)
  while (jobs.size > MAX_JOBS && finished.length) {
    jobs.delete(finished.shift()[0])
  }
}

/* ---------------- 小工具 ---------------- */

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index > -1 && process.argv[index + 1]) return process.argv[index + 1]
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  return fallback
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let received = 0
    const chunks = []
    req.on('data', (chunk) => {
      received += chunk.length
      if (received > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 只允许打开 .exe 文件，顺便挡住奇怪路径 */
function normalizeSelectedPath(input) {
  const text = String(input || '').trim().replace(/^"|"$/g, '')
  if (!text) throw new Error('没有选择安装包')
  const resolved = path.resolve(text)
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`文件不存在：${resolved}`)
  }
  return resolved
}

/** Windows 文件选择框（PowerShell + OpenFileDialog），返回绝对路径或空串 */
async function pickInstallerFile(initialDir) {
  if (process.platform !== 'win32') throw new Error('当前系统不支持原生文件选择框，请手动填写路径')
  const dir = initialDir && fs.existsSync(initialDir) ? initialDir : os.homedir()
  const escapedDir = String(dir).replace(/'/g, "''")
  /**
   * 用一个 1x1 置顶的隐形窗体当 owner：
   * 浏览器在前台时，无 owner 的对话框可能被压在后面，用户会以为按钮没反应。
   */
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.ShowInTaskbar = $false',
    "$owner.FormBorderStyle = 'None'",
    '$owner.Size = New-Object System.Drawing.Size(1,1)',
    "$owner.StartPosition = 'Manual'",
    '$owner.Location = New-Object System.Drawing.Point(-32000,-32000)',
    '$owner.Show()',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    "$dialog.Title = '选择要发布的 DBShell 安装包'",
    "$dialog.Filter = '安装包 (*.exe)|*.exe|所有文件 (*.*)|*.*'",
    `$dialog.InitialDirectory = '${escapedDir}'`,
    '$dialog.RestoreDirectory = $true',
    '$result = $dialog.ShowDialog($owner)',
    '$owner.Close()',
    // 路径里可能有中文（例如 D:\\tool\\数据库）。PowerShell 的标准输出是本地代码页（中文系统是 GBK），
    // Node 按 UTF-8 读会乱码，所以统一回传 UTF-8 的 Base64，再在 Node 里解码。
    'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $pathBytes = [System.Text.Encoding]::UTF8.GetBytes($dialog.FileName); [Console]::Out.WriteLine([Convert]::ToBase64String($pathBytes)) }',
  ].join('; ')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: 10 * 60 * 1000, windowsHide: false, maxBuffer: 1024 * 1024 },
  )
  return decodePickedPath(stdout)
}

/** 解码文件选择框回传的路径（PowerShell 输出的是 UTF-8 Base64，见 pickInstallerFile） */
export function decodePickedPath(stdout) {
  const raw = String(stdout || '').trim()
  if (!raw) return ''
  const line = raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean).pop() || ''
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(line) || line.length % 4 !== 0) return ''
  return Buffer.from(line, 'base64').toString('utf8')
}

/** 读安装包信息 + 当前线上清单（读不到不算错） */
async function inspectPackage(filePath) {
  const resolved = normalizeSelectedPath(filePath)
  const stat = fs.statSync(resolved)
  const fileName = path.basename(resolved)
  const versionFromName = versionFromFileName(fileName)
  const sha256 = await sha256File(resolved)
  const config = resolveConfig()

  let remote = null
  let remoteError = ''
  try {
    const response = await requestJson(`${config.feedUrl}?t=${Date.now()}`, {
      headers: { 'Cache-Control': 'no-cache' },
      timeoutMs: 15000,
    })
    if (response.status >= 200 && response.status < 300) remote = response.body
    else remoteError = `HTTP ${response.status}`
  } catch (err) {
    remoteError = err && err.message ? err.message : String(err)
  }

  return {
    path: resolved,
    fileName,
    version: versionFromName,
    size: stat.size,
    sizeText: formatBytes(stat.size),
    sha256,
    modifiedAt: stat.mtime.toISOString(),
    remote: remote
      ? { version: remote.version || '', size: remote.size || 0, notes: Array.isArray(remote.notes) ? remote.notes : [] }
      : null,
    remoteError,
    config: publicConfig(config),
  }
}

/* ---------------- 发布任务 ---------------- */

function createJob(payload) {
  const id = crypto.randomBytes(8).toString('hex')
  const job = {
    id,
    status: 'running',
    startedAt: Date.now(),
    endedAt: 0,
    steps: [],
    logs: [],
    result: null,
    error: '',
    version: payload.version || '',
  }
  jobs.set(id, job)
  pruneJobs()

  const config = resolveConfig()
  const log = (line) => {
    const text = redact(String(line), config.token)
    job.logs.push(text)
    if (job.logs.length > 500) job.logs.splice(0, job.logs.length - 500)
  }

  ;(async () => {
    try {
      if (!config.token) {
        throw new Error(
          `还没有配置 Gitee Token：在 ${configFilePath()} 里填上 token（Gitee 设置 → 私人令牌，勾 projects 权限）`,
        )
      }
      const gitee = createGitee({
        owner: config.owner,
        repo: config.repo,
        token: config.token,
        apiBase: config.apiBase,
        log,
      })
      const result = await runPublish({
        gitee,
        config,
        filePath: payload.path,
        version: payload.version,
        notes: payload.notes,
        mandatory: Boolean(payload.mandatory),
        verifySha: Boolean(payload.verifySha),
        skipUpload: Boolean(payload.skipUpload),
        localFeedPath: config.localFeedPath || path.join(repoRoot, config.feedPath),
        verify: (options) => verifyPublish({ ...options, attempts: 8, delayMs: 3000 }),
        onStep: (steps) => {
          job.steps = steps
        },
        log,
      })
      job.result = result
      job.status = result.ok ? 'done' : 'error'
      job.error = result.ok ? '' : result.error
    } catch (err) {
      job.status = 'error'
      job.error = redact(err && err.message ? err.message : String(err), config.token)
      log(job.error)
    } finally {
      job.endedAt = Date.now()
    }
  })()

  return job
}

/* ---------------- 静态文件 ---------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
  const target = path.resolve(PUBLIC_DIR, relative)
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('forbidden')
    return
  }
  fs.readFile(target, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    })
    res.end(data)
  })
}

/* ---------------- 路由 ---------------- */

export function createPublisherServer() {
  return http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const route = `${req.method} ${url.pathname}`
  try {
    if (route === 'GET /api/health') {
      return sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        // 轻量启动器用它判断正在跑的是不是这次打包的版本（旧服务不返回这个字段）
        build: String(process.env.PUBLISHER_APP_BUILD || ''),
        busy: [...jobs.values()].some((job) => job.status === 'running'),
      })
    }
    if (route === 'GET /api/config') {
      const config = resolveConfig()
      return sendJson(res, 200, {
        ok: true,
        config: publicConfig(config),
        tokenConfigured: Boolean(config.token),
        tokenFromEnv: Boolean(process.env.GITEE_TOKEN),
        canShutdown: allowShutdown,
        configFile: configFilePath(),
        configExists: fs.existsSync(configFilePath()),
      })
    }
    if (route === 'POST /api/config/token') {
      // 只在本机页面里输入并落盘；不写日志、不回显
      const body = await readJsonBody(req)
      const token = normalizeToken(body.token)
      if (!token || token.length < 8 || /\s/.test(token)) {
        return sendJson(res, 400, { ok: false, error: 'Token 看起来不对：应该是一串没有空格的字符' })
      }
      const file = configFilePath()
      try {
        const current = readLocalConfig()
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, `${JSON.stringify({ ...current, token }, null, 2)}\n`, 'utf8')
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: `保存配置失败：${err.message}` })
      }
      return sendJson(res, 200, { ok: true, tokenConfigured: true })
    }
    if (route === 'POST /api/shutdown') {
      if (!allowShutdown) return sendJson(res, 403, { ok: false, error: '这个入口没有开启关闭功能' })
      sendJson(res, 200, { ok: true })
      setTimeout(() => process.exit(0), 200)
      return
    }
    if (route === 'POST /api/pick-file') {
      const body = await readJsonBody(req)
      const config = resolveConfig()
      const initialDir = body.initialDir || path.join(repoRoot, 'release')
      const picked = await pickInstallerFile(initialDir)
      return sendJson(res, 200, { ok: true, path: picked })
    }
    if (route === 'POST /api/inspect') {
      const body = await readJsonBody(req)
      const info = await inspectPackage(body.path)
      return sendJson(res, 200, { ok: true, info })
    }
    if (route === 'POST /api/preview') {
      const body = await readJsonBody(req)
      const config = resolveConfig()
      const version = normalizeVersion(body.version)
      const fileName = String(body.fileName || `DBShell-${version}-setup.exe`)
      const manifest = {
        version,
        url: `https://gitee.com/${config.owner}/${config.repo}/releases/download/v${version}/${fileName}`,
        sha256: String(body.sha256 || ''),
        size: Number(body.size || 0),
        pubDate: new Date().toISOString().slice(0, 10),
        notes: String(body.notes || '')
          .split(/[;；\n]/)
          .map((line) => line.trim())
          .filter(Boolean),
        mandatory: Boolean(body.mandatory),
        homepage: `https://gitee.com/${config.owner}/${config.repo}/releases/tag/v${version}`,
      }
      if (!manifest.notes.length) manifest.notes = [`升级到 ${version}`]
      return sendJson(res, 200, { ok: true, manifest })
    }
    if (route === 'POST /api/save-local') {
      const body = await readJsonBody(req)
      const config = resolveConfig()
      const manifest = body.manifest
      if (!manifest || !normalizeVersion(manifest.version)) {
        return sendJson(res, 400, { ok: false, error: '清单里没有合法的版本号' })
      }
      const target = config.localFeedPath || path.join(repoRoot, config.feedPath)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      return sendJson(res, 200, { ok: true, path: target })
    }
    if (route === 'POST /api/publish') {
      const body = await readJsonBody(req)
      const config = resolveConfig()
      if (!config.owner || !config.repo) {
        return sendJson(res, 400, { ok: false, error: '没有识别到 Gitee 仓库，请检查 tools/publisher/config.local.json' })
      }
      if (!config.token) {
        return sendJson(res, 400, {
          ok: false,
          error: `还没有配置 Gitee Token：在 ${configFilePath()} 里填上 token`,
        })
      }
      normalizeSelectedPath(body.path)
      const job = createJob(body)
      return sendJson(res, 200, { ok: true, jobId: job.id })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/job/')) {
      const id = url.pathname.slice('/api/job/'.length)
      const job = jobs.get(id)
      if (!job) return sendJson(res, 404, { ok: false, error: '任务不存在（可能工具重启过）' })
      return sendJson(res, 200, {
        ok: true,
        job: {
          id: job.id,
          status: job.status,
          startedAt: job.startedAt,
          endedAt: job.endedAt,
          steps: job.steps,
          logs: job.logs,
          result: job.result,
          error: job.error,
        },
      })
    }
    if (req.method === 'POST' && url.pathname === '/api/recheck') {
      const body = await readJsonBody(req)
      const config = resolveConfig()
      const version = normalizeVersion(body.version)
      const result = await verifyPublish({
        feedUrl: config.feedUrl,
        version,
        expected: { size: Number(body.size) || undefined, sha256: body.sha256 || undefined, assetName: body.fileName || undefined },
        verifySha: Boolean(body.verifySha),
        attempts: 8,
        delayMs: 3000,
      })
      return sendJson(res, 200, { ok: true, verify: result })
    }
    if (req.method === 'GET') return serveStatic(req, res)
    return sendJson(res, 404, { ok: false, error: `没有这个接口：${route}` })
  } catch (err) {
      const message = err instanceof GiteeError ? err.message : err && err.message ? err.message : String(err)
      return sendJson(res, 500, { ok: false, error: redact(message, resolveConfig().token) })
    }
  })
}

/* ---------------- 启动 ---------------- */

/**
 * 启动本地服务。Electron 内嵌和命令行都用它。
 * @returns {Promise<{ server: import('node:http').Server, port: number, url: string, close: () => Promise<void> }>}
 */
export async function startPublisherServer({ port = 0, open = false } = {}) {
  const server = createPublisherServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  const actualPort = server.address().port
  const url = `http://127.0.0.1:${actualPort}/`
  if (open) {
    spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  }
  return {
    server,
    port: actualPort,
    url,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const requestedPort = Number(arg('port', process.env.PUBLISHER_PORT || 0))
  const urlFile = arg('url-file', process.env.PUBLISHER_URL_FILE || '')
  startPublisherServer({ port: requestedPort, open: !process.argv.includes('--no-open') })
    .then((handle) => {
      if (urlFile) {
        try {
          const target = path.resolve(urlFile)
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.writeFileSync(target, `${handle.url}\n`, 'utf8')
        } catch (err) {
          console.error(`写地址文件失败（不影响使用）：${err.message}`)
        }
      }
      const config = resolveConfig()
      console.log('')
      console.log('  DBShell 发布更新工具已启动')
      console.log(`  地址：${handle.url}`)
      console.log(`  仓库：${config.owner || '（未配置）'}/${config.repo || '（未配置）'} · 分支 ${config.branch}`)
      console.log(`  清单：${config.feedPath}`)
      console.log(`  Token：${config.token ? '已配置' : '未配置'}`)
      console.log(`  配置：${configFilePath()}`)
      console.log('')
      console.log('  关闭这个窗口即停止服务。')
      console.log('')
    })
    .catch((err) => {
      console.error('')
      console.error(`启动失败：${err && err.message ? err.message : err}`)
      console.error('端口被占用的话，可以加 --port 4610 换一个。')
      console.error('')
      process.exitCode = 1
    })
}

process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
