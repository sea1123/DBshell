/**
 * 发布工具的公共小函数：配置、路径解析、sha256、大小格式化。
 *
 * 这个工具只给开发者本机用，不会被 electron-builder 打进 DBShell 安装包
 * （package.json 的 build.files 只收 desktop / server / dist）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { versionFromInstallerName } from './manifest.mjs'

/** 兼容旧名字：从 DBShell-<版本>-setup.exe 取版本号 */
export const versionFromFileName = versionFromInstallerName

export const here = path.dirname(fileURLToPath(import.meta.url))
/** 仓库根目录：tools/publisher/ 往上两层 */
export const repoRoot = path.resolve(here, '..', '..')

/** 读仓库 package.json（拿默认 owner/repo/feedUrl/version） */
export function readRepoPackage() {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
}

/**
 * 从 feedUrl 里拆出 owner / repo / 分支 / 清单路径：
 *   https://gitee.com/owner/repo/raw/master/release/latest.json
 * 拆不出来返回空对象。
 */
export function parseFeedUrl(feedUrl) {
  const text = String(feedUrl || '').trim()
  const matched = /gitee\.com\/([^/\s?#]+)\/([^/\s?#]+)\/raw\/([^/\s?#]+)\/(.+?)\s*$/i.exec(text)
  if (!matched) return null
  return {
    owner: matched[1],
    repo: matched[2].replace(/\.git$/i, ''),
    branch: matched[3],
    path: matched[4].replace(/^\/+/, ''),
  }
}

/** 根据仓库 package.json 推出默认配置 */
export function defaultsFromPackage(pkg) {
  const feedUrl = String(pkg?.dbshellUpdate?.feedUrl || '')
  const parsed = parseFeedUrl(feedUrl) || {}
  return {
    owner: parsed.owner || '',
    repo: parsed.repo || '',
    branch: parsed.branch || 'master',
    feedPath: parsed.path || 'release/latest.json',
    packageVersion: String(pkg?.version || ''),
    feedUrl,
  }
}

/** 配置文件路径：默认本目录 config.local.json；测试可用 PUBLISHER_CONFIG 指到临时文件 */
export function configFilePath() {
  return process.env.PUBLISHER_CONFIG
    ? path.resolve(process.env.PUBLISHER_CONFIG)
    : path.join(here, 'config.local.json')
}

/** 读本地配置；不存在返回 {} */
export function readLocalConfig() {
  const file = configFilePath()
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** 占位文字不算 token（模板里那句「在这里填…」不能被当成已配置） */
export function normalizeToken(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (/在这里填|填入|YOUR_[A-Z_]+|^<.*>$/.test(text)) return ''
  return text
}

/**
 * 合并出最终配置：
 *   config.local.json > 环境变量 GITEE_TOKEN（仅 token）> package.json 推导
 * 返回给前端的副本会去掉 token。
 */
export function resolveConfig() {
  const pkg = readRepoPackage()
  const base = defaultsFromPackage(pkg)
  const local = readLocalConfig()
  const env = process.env

  const owner = String(local.owner || base.owner || '').trim()
  const repo = String(local.repo || base.repo || '').trim()
  const branch = String(local.branch || base.branch || 'master').trim()
  const feedPath = String(local.feedPath || base.feedPath || 'release/latest.json').trim()
  const token = normalizeToken(env.GITEE_TOKEN || local.token)
  const apiBase = String(local.apiBase || env.GITEE_API_BASE || 'https://gitee.com/api/v5').replace(/\/+$/, '')
  // 允许配置里/环境变量里直接给 feedUrl（本地自测 mock 用）
  const feedUrl = String(
    local.feedUrl ||
      env.PUBLISHER_FEED_URL ||
      `https://gitee.com/${owner}/${repo}/raw/${branch}/${feedPath}`,
  ).trim()

  return { owner, repo, branch, feedPath, token, apiBase, feedUrl, packageVersion: base.packageVersion, localFeedPath: String(local.localFeedPath || '') }
}

/** 文件选择框默认打开的位置：优先 exe 所在目录，其次仓库 release/，最后用户「下载」 */
export function initialDirectory() {
  const candidates = [
    String(process.env.PUBLISHER_INITIAL_DIR || '').trim(),
    path.join(repoRoot, 'release'),
    path.join(os.homedir(), 'Downloads'),
  ]
  for (const item of candidates) {
    if (!item) continue
    try {
      if (fs.existsSync(item) && fs.statSync(item).isDirectory()) return item
    } catch {
      /* 下一条 */
    }
  }
  return os.homedir()
}

/** 给前端看的配置（不含 token） */
export function publicConfig(config) {
  return {
    owner: config.owner,
    repo: config.repo,
    branch: config.branch,
    feedPath: config.feedPath,
    feedUrl: config.feedUrl,
    siteUrl: `https://gitee.com/${config.owner}/${config.repo}`,
    packageVersion: config.packageVersion,
    tokenConfigured: Boolean(config.token),
    packageRoot: repoRoot,
    releaseDir: initialDirectory(),
  }
}

/** 版本号规整：去掉 v 前缀；不合法返回空串 */
export function normalizeVersion(input) {
  const text = String(input || '').trim().replace(/^v/i, '')
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(text) ? text : ''
}

/** 从 DBShell-0.4.3-setup.exe 这种文件名取版本号 */

/** 流式计算文件的 sha256 */
export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 字节数转人话（与客户端同一规则） */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`
}

/** 日志/错误里把 token 打码 */
export function redact(text, token) {
  const raw = String(text == null ? '' : text)
  if (!token) return raw
  return raw.split(token).join('***')
}
