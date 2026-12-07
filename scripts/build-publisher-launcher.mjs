/**
 * 打包「轻量版」发布工具：约 40 KB 的启动器 + 内嵌几十 KB 的页面逻辑。
 *
 * 和 Electron 版的区别：不内置 Chromium（所以体积小），但要求本机装了 Node。
 * 双击后启动器解压内嵌文件、后台起 node 服务、用默认浏览器打开页面。
 *
 * 用法：node scripts/build-publisher-launcher.mjs
 * 产物：release/publisher/DBShell发布工具-<版本>-轻量版.exe
 *
 * 依赖：Windows 自带的 .NET Framework 编译器（csc.exe），不需要装 SDK。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version

const OUT_DIR = path.join(root, 'release', 'publisher')
const OUT_FILE = path.join(OUT_DIR, `DBShell发布工具-${version}-轻量版.exe`)

/** 要塞进启动器的文件（保持目录结构） */
const FILES = [
  ['tools/publisher/server.mjs', 'tools/publisher/server.mjs'],
  ['tools/publisher/lib.mjs', 'tools/publisher/lib.mjs'],
  ['tools/publisher/gitee.mjs', 'tools/publisher/gitee.mjs'],
  ['tools/publisher/http.mjs', 'tools/publisher/http.mjs'],
  ['tools/publisher/manifest.mjs', 'tools/publisher/manifest.mjs'],
  ['tools/publisher/publish-core.mjs', 'tools/publisher/publish-core.mjs'],
  ['tools/publisher/verify.mjs', 'tools/publisher/verify.mjs'],
  ['tools/publisher/config.example.json', 'tools/publisher/config.example.json'],
  ['tools/publisher/public/index.html', 'tools/publisher/public/index.html'],
  ['package.json', 'package.json'],
]

function findCsc() {
  const bases = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ]
  for (const item of bases) {
    if (fs.existsSync(item)) return item
  }
  // 再找找别的版本
  const frameworkRoot = 'C:\\Windows\\Microsoft.NET\\Framework64'
  if (fs.existsSync(frameworkRoot)) {
    for (const dir of fs.readdirSync(frameworkRoot)) {
      const candidate = path.join(frameworkRoot, dir, 'csc.exe')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  throw new Error('找不到 .NET Framework 的 csc.exe（Windows 自带，通常不用装东西）')
}

function zipDirectory(sourceDir, targetZip) {
  const esc = (value) => value.replace(/'/g, "''")
  const script =
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${esc(sourceDir)}','${esc(targetZip)}')`
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    stdio: 'inherit',
  })
}

/**
 * 这次打包的指纹：按内嵌文件内容算，改一个字节就换一个值。
 * 启动器把它连同服务一起跑，页面拿它对比「正在跑的是不是这次打包的版本」。
 */
function buildStamp(files) {
  const hash = crypto.createHash('sha256')
  const entries = [...files].sort((a, b) => (a[1] < b[1] ? -1 : 1))
  for (const [from, to] of entries) {
    const content = fs.readFileSync(path.join(root, from))
    hash.update(to + '\n')
    hash.update(crypto.createHash('sha256').update(content).digest('hex') + '\n')
  }
  return hash.digest('hex').slice(0, 12)
}

function main() {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-launcher-'))
  const appDir = path.join(staging, 'app')
  const zipPath = path.join(staging, 'app.zip')

  try {
    for (const [from, to] of FILES) {
      const source = path.join(root, from)
      if (!fs.existsSync(source)) throw new Error(`缺少文件：${from}`)
      const target = path.join(appDir, to)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
    }

    zipDirectory(appDir, zipPath)
    const zipSize = fs.statSync(zipPath).size
    const stamp = buildStamp(FILES)
    const buildInfoPath = path.join(staging, 'BuildInfo.cs')
    fs.writeFileSync(
      buildInfoPath,
      [
        '// 由 scripts/build-publisher-launcher.mjs 生成，别手改',
        'internal static class BuildInfo',
        '{',
        `    internal const string Build = "${stamp}";`,
        '}',
        '',
      ].join('\n'),
      'utf8',
    )

    fs.mkdirSync(OUT_DIR, { recursive: true })
    const csc = findCsc()
    const args = [
      '/nologo',
      '/target:winexe',
      '/codepage:65001',
      '/optimize+',
      `/out:${OUT_FILE}`,
      '/win32icon:' +
        (fs.existsSync(path.join(root, 'tools', 'publisher', 'launcher.ico'))
          ? path.join(root, 'tools', 'publisher', 'launcher.ico')
          : path.join(root, 'desktop', 'icon.ico')),
      '/reference:System.Windows.Forms.dll',
      '/reference:System.IO.Compression.dll',
      '/reference:System.IO.Compression.FileSystem.dll',
      `/resource:${zipPath},app.zip`,
      path.join(root, 'tools', 'publisher', 'launcher.cs'),
      buildInfoPath,
    ]
    console.log(`编译启动器（csc: ${csc}，构建指纹 ${stamp}）…`)
    execFileSync(csc, args, { cwd: root, stdio: 'inherit' })

    const size = fs.statSync(OUT_FILE).size
    console.log('')
    console.log('已生成轻量版启动器')
    console.log(`  文件：${path.relative(root, OUT_FILE)}`)
    console.log(`  大小：${size} 字节（约 ${(size / 1024).toFixed(0)} KB）`)
    console.log(`  内嵌：${FILES.length} 个文件，压缩后 ${(zipSize / 1024).toFixed(1)} KB`)
    console.log(`  构建指纹：${stamp}（改动内嵌文件后会自动换值）`)
    console.log('  运行要求：本机有 Node.js 20+；双击后自动用浏览器打开页面')
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

main()
