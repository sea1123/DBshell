/**
 * 更新相关的纯逻辑 —— 不依赖 electron，可以被 node 直接 import 跑测试。
 *
 * 清单（latest.json）约定：
 * {
 *   "version": "0.4.1",                       // 必填，形如 1.2.3 / v1.2.3 / 1.2.3-beta.1
 *   "url": "https://.../DBShell-0.4.1-setup.exe", // 必填，http(s) 直链
 *   "sha256": "64 位十六进制",                 // 选填，填了下载后会校验
 *   "size": 76000000,                         // 选填，字节数
 *   "pubDate": "2026-12-06",                  // 选填
 *   "notes": ["修复 xxx", "新增 yyy"],         // 选填，数组或换行分隔字符串
 *   "mandatory": false,                       // 选填，true 时弹窗标注「重要更新」
 *   "homepage": "https://gitee.com/owner/repo/releases" // 选填，「更新说明」按钮用
 * }
 */
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/
const SHA256_RE = /^[a-f0-9]{64}$/

/** 解析版本号；不合法返回 null */
function parseVersion(input) {
  const text = String(input == null ? '' : input).trim()
  const matched = VERSION_RE.exec(text)
  if (!matched) return null
  return {
    major: Number(matched[1]),
    minor: Number(matched[2]),
    patch: Number(matched[3]),
    pre: (matched[4] || '').toLowerCase(),
  }
}

/**
 * 比较两个版本号：a>b 返回 1，相等 0，a<b 返回 -1；任一方不合法返回 null。
 * 预发布版（1.0.0-beta）永远小于同号正式版（1.0.0）。
 */
function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1
  }
  if (left.pre === right.pre) return 0
  if (!left.pre) return 1
  if (!right.pre) return -1
  return left.pre > right.pre ? 1 : -1
}

/** candidate 是否比 current 新（版本号不合法时一律 false，避免误弹窗） */
function isNewer(candidate, current) {
  return compareVersions(candidate, current) === 1
}

function normalizeNotes(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean)
  }
  if (typeof value === 'string') {
    return value
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•]\s*/, '').trim())
      .filter(Boolean)
  }
  return []
}

/** 解析并校验 latest.json；不合法直接抛错（错误信息给用户看） */
function parseManifest(text) {
  let raw
  try {
    raw = JSON.parse(String(text == null ? '' : text))
  } catch {
    // Gitee 私有仓库/地址写错时，返回的其实是 HTML 登录页
    throw new Error('更新源返回的不是 JSON，请确认地址指向 latest.json 且仓库是公开的')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('更新清单格式不对（应当是一个 JSON 对象）')
  }

  const version = String(raw.version || '').trim()
  if (!parseVersion(version)) {
    throw new Error(`更新清单里的版本号无效：${version || '（空）'}`)
  }

  const url = String(raw.url || '').trim()
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('更新清单缺少安装包下载地址（url 必须是 http/https 直链）')
  }

  const sha256 = String(raw.sha256 || '').trim().toLowerCase()
  if (sha256 && !SHA256_RE.test(sha256)) {
    throw new Error('更新清单里的 sha256 不是 64 位十六进制')
  }

  const size = Number(raw.size)
  return {
    version: String(parseVersion(version) ? version.replace(/^v/i, '') : version),
    url,
    sha256,
    size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    notes: normalizeNotes(raw.notes),
    pubDate: String(raw.pubDate || '').trim(),
    mandatory: raw.mandatory === true,
    homepage: /^https?:\/\//i.test(String(raw.homepage || '')) ? String(raw.homepage).trim() : '',
  }
}

/** 更新源地址是否还是占位符（没配置过就别去请求） */
function isUnconfiguredFeed(url) {
  const text = String(url || '').trim()
  if (!text) return true
  if (!/^https?:\/\//i.test(text)) return true
  return /YOUR_[A-Z_]+|example\.com|xxx|<|\s/.test(text)
}

function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  // 与前端 utils.formatBytes 保持同一规则：>=10 不留小数，否则保留 1 位
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`
}

/** 文件 sha256（小写十六进制） */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 安装包文件名，统一成 electron-builder 的产物名 */
function installerFileName(version) {
  return `DBShell-${String(version).replace(/^v/i, '')}-setup.exe`
}

/**
 * 目标目录里已有同名文件时，按资源管理器的习惯排到下一个可用名字：
 * `DBShell-0.5.0-setup.exe` → `DBShell-0.5.0-setup (2).exe` → `… (3).exe`。
 * exists 可注入，方便脱离磁盘做测试。
 */
function uniqueFilePath(dir, fileName, exists = fs.existsSync) {
  const first = path.join(dir, fileName)
  if (!exists(first)) return first
  const ext = path.extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  for (let index = 2; index <= 999; index += 1) {
    const candidate = path.join(dir, `${stem} (${index})${ext}`)
    if (!exists(candidate)) return candidate
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

module.exports = {
  parseVersion,
  compareVersions,
  isNewer,
  parseManifest,
  normalizeNotes,
  isUnconfiguredFeed,
  formatBytes,
  sha256File,
  installerFileName,
  uniqueFilePath,
}