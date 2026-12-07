/**
 * 假的 Gitee API + raw + 附件下载，测试发布工具用（不联网、不碰真仓库）。
 *
 * 支持发布流程需要的接口：
 *   releases/tags、创建 release、看附件、传附件（multipart）、删附件、contents 读写
 * 以及 raw latest.json 和 /files/<名字> 的安装包下载。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

function json(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

export function blobSha(content) {
  return crypto.createHash('sha1').update(content).digest('hex')
}

/**
 * @param {object} [options]
 * @param {string} [options.assetDir] 安装包文件所在目录（/files/<name> 从这里读）
 */
export async function startMockGitee({ assetDir = '' } = {}) {
  const db = {
    releases: new Map(), // tag -> release
    assets: new Map(), // id -> asset
    nextAssetId: 100,
    nextReleaseId: 1,
    files: new Map(), // path -> { sha, content }
    /** 让下一次 PUT contents 故意 422，验证客户端会重取 sha 重试 */
    failNextPutOnce: false,
  }
  const calls = []
  let port = 0

  const releasePayload = (release) => ({
    ...release,
    assets: [...db.assets.values()].filter((item) => item.releaseId === release.id),
  })

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = url.pathname
    const body = await readBody(req)
    try {
      const repoMatch = /^\/api\/v5\/repos\/([^/]+)\/([^/]+)(\/.*)$/.exec(route)
      if (repoMatch) {
        const sub = repoMatch[3]
        calls.push(`${req.method} ${sub}`)

        const tagMatch = /^\/releases\/tags\/(.+)$/.exec(sub)
        if (req.method === 'GET' && tagMatch) {
          const release = db.releases.get(decodeURIComponent(tagMatch[1]))
          if (!release) return json(res, 404, { message: 'Not Found' })
          return json(res, 200, releasePayload(release))
        }

        if (req.method === 'POST' && sub === '/releases') {
          const payload = JSON.parse(body.toString('utf8'))
          const release = {
            id: db.nextReleaseId++,
            tag_name: payload.tag_name,
            name: payload.name,
            body: payload.body,
            target_commitish: payload.target_commitish,
          }
          db.releases.set(payload.tag_name, release)
          return json(res, 201, releasePayload(release))
        }

        const releaseById = /^\/releases\/(\d+)$/.exec(sub)
        if (req.method === 'GET' && releaseById) {
          const release = [...db.releases.values()].find((item) => item.id === Number(releaseById[1]))
          if (!release) return json(res, 404, { message: 'Not Found' })
          return json(res, 200, releasePayload(release))
        }

        const attach = /^\/releases\/(\d+)\/attach_files$/.exec(sub)
        if (req.method === 'POST' && attach) {
          const releaseId = Number(attach[1])
          const text = body.toString('latin1')
          const nameMatch = /filename="([^"]+)"/.exec(text)
          const name = nameMatch ? nameMatch[1] : 'unknown'
          const asset = {
            id: db.nextAssetId++,
            name,
            size: body.length,
            browser_download_url: `http://127.0.0.1:${port}/files/${encodeURIComponent(name)}`,
            releaseId,
          }
          db.assets.set(asset.id, asset)
          return json(res, 201, asset)
        }

        const delAsset = /^\/releases\/(\d+)\/attach_files\/(\d+)$/.exec(sub)
        if (req.method === 'DELETE' && delAsset) {
          db.assets.delete(Number(delAsset[2]))
          res.writeHead(204).end()
          return
        }

        if (sub.startsWith('/contents/')) {
          const filePath = decodeURIComponent(sub.slice('/contents/'.length))
          if (req.method === 'GET') {
            const file = db.files.get(filePath)
            if (!file) return json(res, 404, { message: 'Not Found' })
            return json(res, 200, { sha: file.sha, content: Buffer.from(file.content).toString('base64') })
          }
          if (req.method === 'PUT') {
            const payload = JSON.parse(body.toString('utf8'))
            const current = db.files.get(filePath)
            if (db.failNextPutOnce) {
              db.failNextPutOnce = false
              return json(res, 422, { message: 'sha does not match' })
            }
            if (current && payload.sha && payload.sha !== current.sha) {
              return json(res, 422, { message: 'sha does not match' })
            }
            const content = Buffer.from(payload.content, 'base64').toString('utf8')
            db.files.set(filePath, { sha: blobSha(content), content })
            return json(res, 200, { content: { sha: blobSha(content) } })
          }
        }

        return json(res, 404, { message: `mock 没有实现：${req.method} ${sub}` })
      }

      const rawMatch = /^\/raw\/[^/]+\/(.+)$/.exec(route)
      if (req.method === 'GET' && rawMatch) {
        const file = db.files.get(decodeURIComponent(rawMatch[1]))
        if (!file) return json(res, 404, { message: 'Not Found' })
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(file.content),
        })
        res.end(file.content)
        return
      }

      const fileMatch = /^\/files\/(.+)$/.exec(route)
      if ((req.method === 'GET' || req.method === 'HEAD') && fileMatch) {
        const name = decodeURIComponent(fileMatch[1])
        const target = path.join(assetDir, name)
        if (!fs.existsSync(target)) return json(res, 404, { message: 'no file' })
        const stat = fs.statSync(target)
        res.writeHead(200, { 'Content-Length': stat.size })
        if (req.method === 'HEAD') return res.end()
        fs.createReadStream(target).pipe(res)
        return
      }

      return json(res, 404, { message: 'not found' })
    } catch (err) {
      console.error('mock-gitee 出错：', err)
      return json(res, 500, { message: String(err && err.message) })
    }
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port

  return {
    port,
    apiBase: `http://127.0.0.1:${port}/api/v5`,
    /** raw 清单地址（branch / feedPath 与真实仓库同一规则） */
    feedUrl: (branch = 'master', feedPath = 'release/latest.json') =>
      `http://127.0.0.1:${port}/raw/${branch}/${feedPath}`,
    db,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
