/**
 * 发布更新：根据构建好的安装包生成 latest.json（含 sha256 / size），并打印上传清单。
 *
 * 三种用法：
 *   1. **双击仓库根目录的「生成更新清单.bat」**（推荐）——进交互向导，只问更新说明等两三个问题
 *   2. 命令行一次到位（CI 或习惯命令行时）：
 *        node scripts/publish-update.mjs --notes "修复 a；新增 b"
 *        node scripts/publish-update.mjs --notes "..." --tag v0.4.3   # 从 Gitee API 读附件真实地址
 *   3. 本地自测（不联网）：
 *        node scripts/publish-update.mjs --base-url http://127.0.0.1:4599 --out update
 *
 * 会自动处理的事：
 *   - 版本号默认读 package.json；找不到对应安装包时，改用 release/ 里最新的 DBShell-<版本>-setup.exe
 *   - Gitee 仓库默认从 package.json 的 dbshellUpdate.feedUrl / homepage 里认出来，不用手打
 *   - sha256、大小、日期、首页链接都自动算/拼
 *   - 产物写到 release/latest.json（同目录放安装包就能配 scripts/serve-updates.mjs 本地测试）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import {
  parseRepo,
  repoFromPackage,
  splitNotes,
  versionFromInstallerName,
  pickNewestInstaller,
  buildManifest,
} from '../tools/publisher/manifest.mjs'

export { parseRepo, repoFromPackage, splitNotes, versionFromInstallerName, pickNewestInstaller, buildManifest }

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

/* ---------------- 文件 / 网络 ---------------- */

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index > -1 && process.argv[index + 1]) return process.argv[index + 1]
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  return fallback
}

/** 扫 release/ 找最新的安装包（带 mtime），供「版本对不上时兜底」 */
function findNewestInstaller(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return null
  }
  const entries = names.map((name) => {
    const filePath = path.join(dir, name)
    let mtimeMs = 0
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs
    } catch {
      /* 读不到时间就当最旧 */
    }
    return { name, path: filePath, mtimeMs }
  })
  return pickNewestInstaller(entries)
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * 从 Gitee release 里取附件的真实下载地址。
 * 附件上传后用这个最稳，不用手拼 URL。
 */
async function giteeAssetUrl(ownerRepo, releaseTag, fileName, version) {
  const api = `https://gitee.com/api/v5/repos/${ownerRepo}/releases/tags/${encodeURIComponent(releaseTag)}`
  let response
  try {
    response = await fetch(api, { headers: { 'User-Agent': `DBShell/${version}` } })
  } catch (err) {
    throw new Error(`连不上 Gitee API：${err.message}`)
  }
  if (!response.ok) {
    throw new Error(`查询 release「${releaseTag}」失败：HTTP ${response.status}（仓库要公开、标签名要对）`)
  }
  const release = await response.json()
  if (!release || typeof release !== 'object') {
    throw new Error(`Gitee 上找不到 release「${releaseTag}」（标签名是否拼对？仓库要公开）`)
  }
  const assets = Array.isArray(release.assets) ? release.assets : []
  const hit = assets.find((asset) => String(asset.name) === fileName)
  if (!hit) {
    const names = assets.map((asset) => asset.name).join('、') || '（空）'
    throw new Error(`release「${releaseTag}」里没有附件 ${fileName}；现在有：${names}`)
  }
  const downloadUrl = String(hit.browser_download_url || '')
  if (!/^https?:\/\//i.test(downloadUrl)) throw new Error(`附件 ${fileName} 没拿到有效下载地址`)
  return downloadUrl
}

function ruleUrl(gitee, version, fileName) {
  return `https://gitee.com/${gitee}/releases/download/v${version}/${fileName}`
}

function homepageFor(gitee, version) {
  return gitee ? `https://gitee.com/${gitee}/releases/tag/v${version}` : ''
}

/** 交互向导：一行一条更新说明，空行结束 */
async function askNotes(ask, version) {
  console.log('')
  console.log('更新说明：一行一条，直接回车结束（客户端弹窗会逐条列出来）')
  const lines = []
  for (;;) {
    const answer = (await ask(`  ${lines.length + 1}. `)).trim()
    if (!answer) break
    lines.push(answer)
  }
  return lines.length ? lines : [`升级到 ${version}`]
}

/**
 * 极简问答器。
 *
 * 不用 readline 的 question()：那个在「管道/重定向输入」时会丢掉后续行、然后静默退出；
 * 这里改成监听 line 事件先入队，ask() 时再取，终端手打和 `printf ... | node ...` 都可靠。
 */
function createPrompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const queued = []
  const waiting = []
  let closed = false

  rl.on('line', (line) => {
    if (waiting.length) waiting.shift()(line)
    else queued.push(line)
  })
  rl.on('close', () => {
    closed = true
    while (waiting.length) waiting.shift()('')
  })

  return {
    async ask(prompt) {
      process.stdout.write(prompt)
      if (queued.length) return queued.shift()
      if (closed) return ''
      const answer = await new Promise((resolve) => waiting.push(resolve))
      return answer == null ? '' : answer
    },
    close: () => rl.close(),
  }
}

/** 生成后弹出资源管理器并选中文件（Windows 才有；失败不影响结果） */
function revealFile(filePath) {
  try {
    if (process.platform !== 'win32') return
    spawn('explorer.exe', [`/select,${filePath}`], { detached: true, stdio: 'ignore' }).unref()
  } catch {
    /* 打不开就算了 */
  }
}

/* ---------------- 主流程 ---------------- */

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp()
    return
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const releaseDir = path.join(root, 'release')
  let version = String(arg('version', pkg.version)).replace(/^v/i, '')
  const forcedExe = arg('exe')
  let exePath = forcedExe
    ? path.resolve(root, forcedExe)
    : path.join(releaseDir, `DBShell-${version}-setup.exe`)
  let versionNote = ''

  // 只在自己推出来的路径不存在时才兜底找最新的；用户显式给了 --exe 就按他的来，找不到直接报错
  if (!forcedExe && !fs.existsSync(exePath)) {
    const newest = findNewestInstaller(releaseDir)
    if (newest) {
      const fromName = versionFromInstallerName(newest.name)
      exePath = newest.path
      if (fromName && fromName !== version) {
        version = fromName
        versionNote = `package.json 是 ${pkg.version}，但用的是最新的 ${newest.name}，版本号按 ${version} 生成`
      }
    }
  }
  if (!fs.existsSync(exePath)) {
    console.error(`找不到安装包：${path.relative(root, exePath)}`)
    console.error('先执行：npm run dist:win')
    process.exitCode = 1
    return
  }

  const fileName = path.basename(exePath)
  let gitee = arg('gitee', '') || repoFromPackage(pkg)
  const baseUrl = arg('base-url', '')
  let notes = splitNotes(arg('notes', ''))
  let mandatory = process.argv.includes('--mandatory')
  let tag = arg('tag', '')
  /** 向导模式下默认「附件已上传」，去 Gitee 读真实地址；--tag 传了也走这条路 */
  let preferRealUrl = Boolean(tag)
  let reveal = process.argv.includes('--open')

  // 没给地址来源 + 有终端 → 进交互向导（双击 .bat 就是这条路）
  const interactive =
    process.argv.includes('--interactive') ||
    process.argv.includes('-i') ||
    (!baseUrl && !arg('gitee') && process.stdin.isTTY)

  if (interactive && !baseUrl) {
    const prompter = createPrompter()
    const ask = prompter.ask
    try {
      console.log('')
      console.log('=== 生成 latest.json（更新清单）===')
      console.log(`  安装包：${path.relative(root, exePath)}`)
      console.log(`  版本号：${version}`)
      if (versionNote) console.log(`  提示：${versionNote}`)
      console.log('')

      if (!gitee) {
        gitee = (await ask('Gitee 用户名/仓库（例如 someone/dbshell）：')).trim()
      }
      if (!gitee) {
        console.error('没有 Gitee 仓库地址，拼不出下载链接。')
        process.exitCode = 1
        return
      }

      if (!notes.length) notes = await askNotes(ask, version)
      const mandatoryAnswer = (await ask('是不是重要更新（弹窗会标「重要更新」）？[y/N] '))
        .trim()
        .toLowerCase()
      if (mandatoryAnswer === 'y' || mandatoryAnswer === 'yes') mandatory = true

      const uploadedAnswer = (
        await ask('安装包已经传到 Gitee Release 了吗？（Y/n，回车=已传） ')
      )
        .trim()
        .toLowerCase()
      preferRealUrl = uploadedAnswer !== 'n' && uploadedAnswer !== 'no'
      reveal = true
    } finally {
      prompter.close()
    }
  }

  if (!gitee && !baseUrl) {
    console.error('请指定下载地址来源：在向导里填 Gitee 仓库，或用 --gitee / --base-url 参数。')
    process.exitCode = 1
    return
  }

  let url = ''
  let urlSource = ''
  if (preferRealUrl && gitee) {
    if (!tag) tag = `v${version}`
    try {
      url = await giteeAssetUrl(gitee, tag, fileName, version)
      urlSource = `Gitee API（release ${tag}）`
    } catch (err) {
      console.warn('')
      console.warn(`⚠ ${err.message}`)
      console.warn('  先按规则拼地址；附件传好后重新跑一次（或加 --tag）即可换成真实地址。')
    }
  }
  if (!url) {
    url = baseUrl ? `${baseUrl.replace(/\/+$/, '')}/${fileName}` : ruleUrl(gitee, version, fileName)
    urlSource = baseUrl ? '--base-url（本地自测）' : '按规则拼（附件上传后建议重跑换真实地址）'
  }

  const size = fs.statSync(exePath).size
  const sha256 = await sha256File(exePath)
  const manifest = buildManifest({
    version,
    url,
    sha256,
    size,
    pubDate: new Date().toISOString().slice(0, 10),
    notes,
    mandatory,
    homepage: homepageFor(gitee, version),
  })

  const outDir = path.resolve(root, arg('out', 'release'))
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, 'latest.json')
  fs.writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  const mb = (size / 1024 / 1024).toFixed(1)
  console.log('')
  console.log('已生成更新清单')
  console.log(`  文件：${path.relative(root, outFile)}`)
  console.log(`  版本：${version}`)
  console.log(`  大小：${size} 字节（${mb} MB）`)
  console.log(`  sha256：${sha256}`)
  console.log(`  下载：${url}`)
  console.log(`  地址来源：${urlSource}`)
  if (versionNote) console.log(`  注意：${versionNote}`)
  console.log('')
  if (interactive || process.argv.includes('--print')) {
    console.log('文件内容：')
    console.log(JSON.stringify(manifest, null, 2))
    console.log('')
  }

  console.log('接下来：')
  if (!urlSource.startsWith('Gitee API')) {
    console.log('  ⚠ 先把安装包传到 Gitee Release，再重跑一次（或加 --tag v' + version + '）拿到真实下载地址')
  }
  console.log(`  1. Gitee 新建 Release：https://gitee.com/${gitee || '<用户名>/<仓库>'}/releases/new`)
  console.log(`     标签 v${version}，标题 DBShell ${version}，附件用 ${fileName}`)
  console.log('  2. 把生成的 latest.json 提交到仓库（默认路径 release/latest.json）')
  console.log('  3. 旧版客户端启动后就能看到「发现新版本」弹窗')
  console.log('')
  console.log('本地自测整套流程（不联网）：')
  console.log(`  node scripts/publish-update.mjs --base-url http://127.0.0.1:4599 --out update`)
  console.log('  node scripts/serve-updates.mjs --dir update --port 4599')
  console.log('')
  console.log('命令行一次到位（不走向导）：')
  console.log(`  node scripts/publish-update.mjs --notes "修复 a；新增 b" --tag v${version}`)

  if (reveal) revealFile(outFile)
}

function printHelp() {
  console.log(`用法：
  node scripts/publish-update.mjs                      # 交互向导（双击「生成更新清单.bat」等同）
  node scripts/publish-update.mjs --notes "修复 a；新增 b"
  node scripts/publish-update.mjs --notes "..." --tag v0.4.3   # 从 Gitee API 读附件真实地址
  node scripts/publish-update.mjs --base-url http://127.0.0.1:4599 --out update

参数：
  --version <版本>     默认读 package.json；找不到对应安装包时按 release/ 里最新的包纠正
  --exe <路径>         指定安装包（默认 release/DBShell-<版本>-setup.exe）
  --gitee <用户/仓库>   默认从 package.json 的 dbshellUpdate.feedUrl / homepage 自动识别
  --tag <v0.4.3>       去 Gitee API 读该 release 附件的真实下载地址
  --notes "a；b"       更新说明，分号或换行分隔；不给则向导里逐行输入
  --mandatory          标记为「重要更新」
  --out <目录>         输出目录，默认 release/
  --interactive, -i    强制进交互向导
  --print              打印 latest.json 全文
  --open               生成后打开资源管理器并选中文件
  --help, -h           显示本帮助`)
}

// 只有直接 node scripts/publish-update.mjs 才执行；被 import（单测）时只导出函数
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err)
    process.exitCode = 1
  })
}