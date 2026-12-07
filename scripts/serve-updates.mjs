/**
 * 本地更新源（测试用）：把一个目录当成静态服务器，模拟 Gitee 上的 latest.json + 安装包。
 *
 * 用法：
 *   node scripts/serve-updates.mjs                    # 默认目录 release/update，端口 4599
 *   node scripts/serve-updates.mjs --dir release/update --port 4599
 *
 * 配合应用里的更新源指向：
 *   http://127.0.0.1:4599/latest.json
 *
 * 想验证「下载 73MB 安装包」又不想真装，可以起服务后用：
 *   DBSHELL_UPDATE_URL=http://127.0.0.1:4599/latest.json \
 *   DBSHELL_UPDATE_DRY_RUN=1 DBSHELL_DESKTOP_LOG=1 npx electron .
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index > -1 && process.argv[index + 1]) return process.argv[index + 1]
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  return fallback
}

const root = path.resolve(arg('dir', 'release/update'))
const port = Number(arg('port', 4599))

if (!fs.existsSync(root)) {
  console.error(`目录不存在：${root}`)
  console.error('先执行 node scripts/publish-update.mjs 生成 latest.json')
  process.exit(1)
}

const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.exe': 'application/octet-stream',
  '.blockmap': 'application/octet-stream',
  '.yml': 'text/yaml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
  const relative = urlPath === '/' ? '' : urlPath.replace(/^\/+/, '')
  const target = path.join(root, relative)

  // 防目录穿越
  if (!target.startsWith(root)) {
    res.writeHead(403).end('forbidden')
    return
  }

  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      console.log(`404 ${req.url}`)
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }

    console.log(`200 ${req.url} (${stat.size} bytes)`)
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    })
    fs.createReadStream(target).pipe(res)
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`更新源已在 http://127.0.0.1:${port}/ 提供（根目录 ${root}）`)
  console.log(`清单地址：http://127.0.0.1:${port}/latest.json`)
})