/**
 * Gitee API v5 的最小封装（只包发布更新需要的那几个接口）。
 *
 * 认证：统一走 query 参数 access_token（Gitee v5 的通用方式），
 * 日志/报错里一律打码，不把 token 打到界面上。
 *
 * 用到的接口：
 *   GET    /repos/{o}/{r}/releases/tags/{tag}        按标签查 Release
 *   POST   /repos/{o}/{r}/releases                   建 Release
 *   GET    /repos/{o}/{r}/releases/{id}              看附件列表
 *   POST   /repos/{o}/{r}/releases/{id}/attach_files 传附件
 *   DELETE /repos/{o}/{r}/releases/{id}/attach_files/{fileId} 删附件
 *   GET    /repos/{o}/{r}/contents/{path}            读仓库文件（拿 sha）
 *   PUT    /repos/{o}/{r}/contents/{path}            新建/更新仓库文件
 */
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import { redact } from './lib.mjs'
import { requestText } from './http.mjs'

export class GiteeError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message)
    this.name = 'GiteeError'
    this.status = status
    this.body = body
  }
}

/** 状态码 → 人话（界面上直接显示，不用查文档） */
function hintForStatus(status) {
  switch (status) {
    case 401:
      return 'Token 无效或已过期，请重新生成后写进 tools/publisher/config.local.json'
    case 403:
      return 'Token 权限不足：生成时至少要勾 projects（仓库）读写权限'
    case 404:
      return '仓库 / Release / 文件不存在，检查 owner、repo、分支和标签名'
    case 413:
    case 422:
      return '上传被拒绝：附件可能超过 Gitee 的 100 MB 上限，或参数不对'
    default:
      return `请求失败（HTTP ${status}）`
  }
}

function encodePath(value) {
  return String(value)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function createGitee({
  owner,
  repo,
  token,
  apiBase = 'https://gitee.com/api/v5',
  log = () => {},
}) {
  if (!owner || !repo) throw new GiteeError('没有配置 Gitee 仓库（owner/repo）')
  if (!token) throw new GiteeError('没有配置 Gitee Token')

  const repoBase = `${apiBase.replace(/\/+$/, '')}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`

  /** 带 token 的请求；日志里只留路径，不留 token */
  async function call(pathname, { method = 'GET', json, searchParams, timeoutMs = 60000 } = {}) {
    const url = new URL(`${repoBase}${pathname}`)
    url.searchParams.set('access_token', token)
    if (searchParams) {
      for (const [key, value] of Object.entries(searchParams)) url.searchParams.set(key, String(value))
    }

    const headers = {}
    let body = null
    if (json !== undefined) {
      body = JSON.stringify(json)
      headers['Content-Type'] = 'application/json;charset=UTF-8'
    }

    log(`Gitee ${method} ${url.pathname}`)
    let response
    try {
      response = await requestText(url.toString(), { method, headers, body, timeoutMs })
    } catch (err) {
      const reason = err && err.message ? err.message : String(err)
      throw new GiteeError(`连不上 Gitee：${reason}`, { status: 0 })
    }

    const text = response.text
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }

    if (response.status < 200 || response.status >= 300) {
      const apiMessage =
        parsed && typeof parsed === 'object'
          ? parsed.message || parsed.error || parsed.error_description || ''
          : String(parsed || '')
      const message = `${hintForStatus(response.status)}${apiMessage ? `；Gitee 说：${apiMessage}` : ''}`
      throw new GiteeError(redact(message, token), { status: response.status, body: text.slice(0, 500) })
    }
    return parsed
  }

  /** 按标签查 Release；没有返回 null */
  async function getReleaseByTag(tag) {
    try {
      return await call(`/releases/tags/${encodeURIComponent(tag)}`)
    } catch (err) {
      if (err instanceof GiteeError && err.status === 404) return null
      throw err
    }
  }

  async function createRelease({ tag, name, body, targetCommitish }) {
    return call('/releases', {
      method: 'POST',
      json: {
        tag_name: tag,
        name: name || tag,
        body: body || '',
        target_commitish: targetCommitish || undefined,
        prerelease: false,
      },
    })
  }

  async function getRelease(releaseId) {
    return call(`/releases/${releaseId}`)
  }

  async function listAssets(release) {
    const full = release && Array.isArray(release.assets) ? release : await getRelease(release.releaseId ?? release.id)
    return Array.isArray(full && full.assets) ? full.assets : []
  }

  /**
   * 手写 multipart 上传。
   * 不用 fetch + FormData：Electron 22 内置 Node 16 没有这些全局对象，
   * 而 node:http 的流式上传在命令行和桌面版里都一样稳，且不会把 76 MB 读进内存。
   */
  function uploadMultipart(targetUrl, filePath, fileName, { timeoutMs = 15 * 60 * 1000 } = {}) {
    return new Promise((resolve, reject) => {
      let parsed
      try {
        parsed = new URL(targetUrl)
      } catch {
        reject(new GiteeError('上传地址无效'))
        return
      }
      const client = parsed.protocol === 'https:' ? https : http
      const boundary = `----DBShellBoundary${crypto.randomBytes(12).toString('hex')}`
      const stat = fs.statSync(filePath)
      const head = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n',
        'utf8',
      )
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
      const total = head.length + stat.size + tail.length

      const request = client.request(
        parsed,
        {
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': total,
            'User-Agent': 'DBShell-Publisher/1.0',
          },
        },
        (response) => {
          const chunks = []
          response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
          response.on('end', () => {
            const status = response.statusCode || 0
            const text = Buffer.concat(chunks).toString('utf8')
            if (status < 200 || status >= 300) {
              let apiMessage = ''
              try {
                const body = JSON.parse(text)
                apiMessage = body.message || body.error || ''
              } catch {
                /* 不是 JSON 就当纯文本 */
              }
              const message = `${hintForStatus(status)}${apiMessage ? `；Gitee 说：${apiMessage}` : ''}`
              reject(new GiteeError(redact(message, token), { status, body: text.slice(0, 500) }))
              return
            }
            let body = null
            try {
              body = JSON.parse(text)
            } catch {
              body = text
            }
            resolve(body)
          })
        },
      )

      request.setTimeout(timeoutMs, () => request.destroy(new Error('上传超时（网络慢或文件太大），可重试')))
      request.on('error', (err) => reject(new GiteeError(`上传失败：${err && err.message ? err.message : err}`, { status: 0 })))

      request.write(head)
      const stream = fs.createReadStream(filePath)
      stream.on('error', (err) => {
        request.destroy()
        reject(new GiteeError(`读取安装包失败：${err.message}`))
      })
      stream.pipe(request, { end: false })
      stream.on('end', () => request.end(tail))
    })
  }

  /** 上传附件（multipart，流式，不整读进内存） */
  async function uploadAsset(releaseId, filePath, fileName) {
    const stat = fs.statSync(filePath)
    const url = new URL(`${repoBase}/releases/${releaseId}/attach_files`)
    url.searchParams.set('access_token', token)
    log(`上传附件 ${fileName}（${(stat.size / 1024 / 1024).toFixed(1)} MB）…`)
    const uploaded = await uploadMultipart(url, filePath, fileName)
    if (!uploaded || typeof uploaded !== 'object') {
      throw new GiteeError('上传附件后 Gitee 没有返回附件信息')
    }
    return uploaded
  }

  async function deleteAsset(releaseId, attachFileId) {
    return call(`/releases/${releaseId}/attach_files/${attachFileId}`, { method: 'DELETE' })
  }

  /** 读仓库文件；不存在返回 null，存在返回 {sha, content(base64)} */
  async function getFile(filePath, ref) {
    try {
      const file = await call(`/contents/${encodePath(filePath)}`, { searchParams: ref ? { ref } : undefined })
      if (!file || Array.isArray(file)) return null
      return file
    } catch (err) {
      if (err instanceof GiteeError && err.status === 404) return null
      throw err
    }
  }

  /** 新建/更新仓库文件；sha 传当前文件 sha（新建时不要传） */
  async function putFile({ filePath, branch, message, content, sha }) {
    const json = {
      content: Buffer.from(String(content), 'utf8').toString('base64'),
      message: message || 'update latest.json',
      branch,
    }
    if (sha) json.sha = sha
    return call(`/contents/${encodePath(filePath)}`, { method: 'PUT', json })
  }

  return {
    getReleaseByTag,
    createRelease,
    getRelease,
    listAssets,
    uploadAsset,
    deleteAsset,
    getFile,
    putFile,
  }
}
