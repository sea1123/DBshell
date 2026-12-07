/**
 * 发布后的检测脚本：确认「客户端能查到更新内容」。
 *
 * 检查项：
 *   1. 更新源 latest.json 能下载、是合法 JSON（带时间戳绕 CDN 缓存，失败会重试）
 *   2. 清单里的版本号 = 刚发布的版本
 *   3. 清单里的 size / sha256 = 本地安装包（防止传错文件）
 *   4. 清单里的下载地址能访问（HEAD 探测；不支持 HEAD 就 Range 取 1 字节）
 *   5. 可选：真下载整包算 sha256（--sha，76 MB，慢）
 *
 * 单独用：
 *   node tools/publisher/verify.mjs --feed https://gitee.com/owner/repo/raw/master/release/latest.json --version 0.4.3
 *   node tools/publisher/verify.mjs --feed ... --version 0.4.3 --sha
 *
 * 也被 server.mjs 在发布流程末尾调用。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { formatBytes } from './lib.mjs'
import { request } from './http.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 包成「像 fetch 一样」的小对象（ok/status/headers.get/text/body）。
 * 底层用 node:http，Electron 22（Node 16）里也能用——它没有全局 fetch。
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const headers = {
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    'User-Agent': 'DBShell-Publisher/1.0',
    ...(options.headers || {}),
  }
  const response = await request(url, {
    method: options.method || 'GET',
    headers,
    body: options.body || null,
    timeoutMs,
  })
  const status = response.status
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => response.headers[String(name).toLowerCase()] || '' },
    body: response.stream,
    text: async () => {
      const chunks = []
      for await (const chunk of response.stream) chunks.push(Buffer.from(chunk))
      return Buffer.concat(chunks).toString('utf8')
    },
  }
}

/** 包一层，把错误变成一行文字 */
function brief(err) {
  if (!err) return ''
  if (err.name === 'AbortError') return '请求超时'
  return err.message || String(err)
}

/**
 * 探测安装包直链是否可下载。
 * 先 HEAD；有些 CDN 不支持就用 Range 取第一个字节，顺便从 Content-Range 拿总大小。
 */
async function probeAsset(url) {
  try {
    const head = await fetchWithTimeout(url, { method: 'HEAD', redirect: 'follow' })
    if (head.ok) {
      const length = Number(head.headers.get('content-length') || 0)
      return { ok: true, status: head.status, size: length > 0 ? length : 0, method: 'HEAD' }
    }
  } catch {
    /* 退到 Range */
  }
  try {
    const ranged = await fetchWithTimeout(url, { headers: { Range: 'bytes=0-0' }, redirect: 'follow' })
    if (ranged.ok || ranged.status === 206) {
      let size = Number(ranged.headers.get('content-length') || 0)
      const contentRange = ranged.headers.get('content-range') || ''
      const matched = /\/\s*(\d+)\s*$/.exec(contentRange)
      if (matched) size = Number(matched[1])
      // 把响应体丢掉，别占内存
      try {
        ranged.body?.destroy?.()
      } catch {
        /* 忽略 */
      }
      return { ok: true, status: ranged.status, size, method: 'Range' }
    }
    return { ok: false, status: ranged.status, size: 0, method: 'Range' }
  } catch (err) {
    return { ok: false, status: 0, size: 0, method: 'Range', error: brief(err) }
  }
}

/** 下载整包算 sha256（只在 verifySha 时用；76 MB） */
async function downloadSha256(url) {
  const response = await fetchWithTimeout(url, { redirect: 'follow' }, 10 * 60 * 1000)
  if (!response.ok) throw new Error(`下载安装包失败：HTTP ${response.status}`)
  const hash = crypto.createHash('sha256')
  let received = 0
  for await (const chunk of response.body) {
    hash.update(chunk)
    received += chunk.length
  }
  return { sha256: hash.digest('hex'), size: received }
}

/**
 * 跑一遍检测。
 *
 * @param {object} options
 * @param {string} options.feedUrl      latest.json 地址
 * @param {string} [options.version]    期望版本
 * @param {{size?:number, sha256?:string, assetName?:string}} [options.expected]
 * @param {boolean} [options.verifySha] 是否下载整包校验 sha256
 * @param {number} [options.attempts]   清单重试次数（Gitee raw 有 CDN 缓存）
 * @param {number} [options.delayMs]    重试间隔
 * @param {(line:string)=>void} [options.log]
 */
export async function verifyPublish({
  feedUrl,
  version,
  expected = {},
  verifySha = false,
  attempts = 8,
  delayMs = 3000,
  log = () => {},
}) {
  const checks = []
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail: detail || '' })
    log(`${ok ? '✓' : '✗'} ${name}${detail ? `：${detail}` : ''}`)
  }

  let manifest = null
  let lastProblem = ''

  // 1) 清单：带时间戳请求，版本没变就等缓存刷新后重试
  let attemptUsed = 0
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    attemptUsed = attempt
    try {
      const cacheBusted = `${feedUrl}${feedUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
      const response = await fetchWithTimeout(cacheBusted)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = await response.text()
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object') throw new Error('清单不是 JSON 对象')
      manifest = parsed
      if (version && String(parsed.version) !== String(version)) {
        lastProblem = `清单还是旧版本 ${parsed.version}（等 CDN 刷新）`
        log(`… 第 ${attempt}/${attempts} 次：${lastProblem}`)
        manifest = null
        if (attempt < attempts) await sleep(delayMs)
        continue
      }
      break
    } catch (err) {
      lastProblem = brief(err)
      log(`… 第 ${attempt}/${attempts} 次读取清单失败：${lastProblem}`)
      if (attempt < attempts) await sleep(delayMs)
    }
  }

  if (!manifest) {
    check('更新清单可访问', false, lastProblem || '拿不到 latest.json')
    return { ok: false, checks, manifest: null, attempts: attemptUsed }
  }
  check('更新清单可访问', true, `${feedUrl}（第 ${attemptUsed} 次读到）`)

  // 2) 版本号
  if (version) {
    check('清单版本号正确', String(manifest.version) === String(version), `清单 ${manifest.version} / 期望 ${version}`)
  }

  // 3) 文件大小 / sha256
  if (expected.size) {
    check(
      '清单文件大小正确',
      Number(manifest.size) === Number(expected.size),
      `清单 ${formatBytes(manifest.size)}（${manifest.size}）/ 本地 ${formatBytes(expected.size)}（${expected.size}）`,
    )
  }
  if (expected.sha256) {
    check(
      '清单 sha256 正确',
      String(manifest.sha256 || '').toLowerCase() === String(expected.sha256).toLowerCase(),
      String(manifest.sha256 || '').slice(0, 16) + '…',
    )
  }

  // 4) 下载地址
  if (!/^https?:\/\//i.test(String(manifest.url || ''))) {
    check('清单下载地址合法', false, String(manifest.url || '（空）'))
    return { ok: false, checks, manifest, attempts: attemptUsed }
  }
  check('清单下载地址合法', true, String(manifest.url))
  if (expected.assetName) {
    check(
      '下载地址指向刚上传的安装包',
      decodeURIComponent(String(manifest.url)).endsWith(expected.assetName),
      expected.assetName,
    )
  }

  log('探测安装包下载地址…')
  const asset = await probeAsset(manifest.url)
  check(
    '安装包可下载',
    asset.ok,
    asset.ok ? `HTTP ${asset.status}${asset.size ? `，${formatBytes(asset.size)}` : ''}（${asset.method}）` : `HTTP ${asset.status}${asset.error ? `，${asset.error}` : ''}`,
  )
  if (asset.ok && asset.size && expected.size) {
    check(
      '安装包大小与清单一致',
      asset.size === Number(expected.size),
      `下载端 ${formatBytes(asset.size)} / 本地 ${formatBytes(expected.size)}`,
    )
  }

  // 5) 可选：整包 sha256
  if (verifySha && asset.ok) {
    log('下载整包校验 sha256（较慢）…')
    try {
      const result = await downloadSha256(manifest.url)
      check(
        '下载文件 sha256 一致',
        String(result.sha256) === String(manifest.sha256 || ''),
        result.sha256.slice(0, 16) + '…',
      )
    } catch (err) {
      check('下载文件 sha256 一致', false, brief(err))
    }
  }

  const ok = checks.every((item) => item.ok)
  return { ok, checks, manifest, asset, attempts: attemptUsed }
}

/* ---------------- 命令行模式 ---------------- */

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index > -1 && process.argv[index + 1]) return process.argv[index + 1]
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  return fallback
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const feedUrl = arg('feed', '')
  if (!feedUrl) {
    console.error('用法：node tools/publisher/verify.mjs --feed <latest.json 地址> [--version 0.4.3] [--sha]')
    process.exit(1)
  }
  const result = await verifyPublish({
    feedUrl,
    version: arg('version', '') || undefined,
    expected: { size: Number(arg('size', 0)) || undefined, sha256: arg('sha256', '') || undefined },
    verifySha: process.argv.includes('--sha'),
    attempts: Number(arg('attempts', 8)) || 8,
    log: (line) => console.log(line),
  })
  console.log('')
  console.log(result.ok ? '检测通过：更新内容可以查询到' : '检测失败：客户端暂时查不到这次更新')
  for (const item of result.checks) {
    console.log(`  ${item.ok ? '✓' : '✗'} ${item.name}${item.detail ? `：${item.detail}` : ''}`)
  }
  process.exit(result.ok ? 0 : 1)
}
