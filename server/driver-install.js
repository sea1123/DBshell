/**
 * 达梦 dmdb 的安装工具（两种来源）：
 *   1) 从 npm 官方源下载安装（用户点「安装驱动」触发）；
 *   2) 导入用户自己选择的压缩包（.zip / .tgz / .tar.gz）。
 *
 * 合规边界（dmdb LICENSE 第 3.3(b) 禁止二次发布）：
 *   - 驱动包不随 DBShell 安装包分发，DBShell 也不缓存、不中转；
 *   - 只有用户明确点击后才发起下载；
 *   - 下载直连 npm registry（测试可用 DBSHELL_NPM_REGISTRY 指向本地服务）；
 *   - 装到用户本机数据目录（%DBSHELL_DATA%/drivers/dmdb）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { createHash } from 'node:crypto'
import tar from 'tar'
import AdmZip from 'adm-zip'
import { HttpError } from './errors.js'

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const MAX_DOWNLOAD = 32 * 1024 * 1024
const MAX_ARCHIVE = 3 * 1024 * 1024

function registryBase() {
  return String(process.env.DBSHELL_NPM_REGISTRY || DEFAULT_REGISTRY).replace(/\/+$/, '')
}

/** 极简 GET：跟随重定向、限制总大小，返回 Buffer */
function fetchBuffer(url, { timeout = 120000, maxBytes = MAX_DOWNLOAD, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err, data) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(data)
    }

    const client = String(url).startsWith('https:') ? https : http
    const request = client.get(url, { timeout }, (response) => {
      const status = response.statusCode || 0
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        if (redirects <= 0) return finish(new Error('重定向次数过多'))
        const next = new URL(response.headers.location, url).toString()
        return fetchBuffer(next, { timeout, maxBytes, redirects: redirects - 1 }).then(
          (data) => finish(null, data),
          (err) => finish(err),
        )
      }
      if (status !== 200) {
        response.resume()
        return finish(new Error(`下载失败：HTTP ${status}`))
      }
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > maxBytes) {
          request.destroy()
          finish(new Error(`驱动包超过大小上限（${Math.round(maxBytes / 1024 / 1024)}MB）`))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish(null, Buffer.concat(chunks)))
      response.on('error', (err) => finish(err))
    })
    request.on('timeout', () => {
      request.destroy()
      finish(new Error('下载超时，请检查网络后重试'))
    })
    request.on('error', (err) => finish(err))
  })
}

async function fetchJson(url) {
  const buffer = await fetchBuffer(url, { maxBytes: 4 * 1024 * 1024 })
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw new Error('npm registry 返回的不是合法 JSON')
  }
}

/** 校验 npm 的 integrity 字段（形如 sha512-xxxx） */
function verifyIntegrity(buffer, integrity) {
  const text = String(integrity || '').trim()
  if (!text) return true
  const [algorithm, expected] = text.split('-')
  if (!algorithm || !expected || !/^sha(256|384|512)$/.test(algorithm)) return true
  const actual = createHash(algorithm).update(buffer).digest('base64')
  return actual === expected
}

function packageMetaUrl(registry, name) {
  return `${registry}/${encodeURIComponent(name).replace(/%40/g, '@').replace(/%2F/g, '/')}`
}

function compareSemver(a, b) {
  const pa = String(a).split('.').map((part) => parseInt(part, 10) || 0)
  const pb = String(b).split('.').map((part) => parseInt(part, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return (pa[i] || 0) - (pb[i] || 0)
  }
  return 0
}

/** 简化版 semver：支持 ^ / ~ / 精确版本 / >= / 复合范围（够 dmdb 依赖用） */
function satisfies(version, range) {
  const clean = String(range || '').trim()
  if (!clean || clean === '*' || clean === 'latest') return true
  const actual = String(version).split('.').map((part) => Number(part))
  const match = clean.match(/(\d+)\.(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const prefix = clean.slice(0, match.index).trim()
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

  if (prefix.startsWith('>=')) {
    if (cmp(actual, [major, minor, patch]) < 0) return false
  } else if (prefix.startsWith('>')) {
    if (cmp(actual, [major, minor, patch]) <= 0) return false
  } else if (prefix.startsWith('<=')) {
    if (cmp(actual, [major, minor, patch]) > 0) return false
  } else if (prefix.startsWith('<')) {
    if (cmp(actual, [major, minor, patch]) >= 0) return false
  } else if (prefix.startsWith('^')) {
    if (actual[0] !== major) return false
    if (major === 0) return actual[1] === minor && actual[2] >= patch
    return actual[1] > minor || (actual[1] === minor && actual[2] >= patch)
  } else if (prefix.startsWith('~')) {
    return actual[0] === major && actual[1] === minor && actual[2] >= patch
  } else {
    return actual[0] === major && actual[1] === minor && actual[2] === patch
  }

  // 复合范围的后半段上界，例如 ">= 2.1.2 < 3"
  const upper = clean.slice(match.index + match[0].length).match(/<\s*(\d+)/)
  if (upper && actual[0] >= Number(upper[1])) return false
  return true
}

function pickVersion(meta, range) {
  const versions = Object.keys(meta.versions || {}).filter((version) => /^\d+\.\d+\.\d+$/.test(version))
  const candidates = versions.filter((version) => satisfies(version, range))
  if (!candidates.length) return null
  candidates.sort(compareSemver)
  return candidates[candidates.length - 1]
}

/** 解压后找 package.json 所在目录（压缩包顶层或一层子目录） */
function findPackageRoot(dir) {
  if (fs.existsSync(path.join(dir, 'package.json'))) return dir
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const sub = path.join(dir, entry.name)
    if (fs.existsSync(path.join(sub, 'package.json'))) return sub
  }
  return null
}

function countFiles(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name))
    else total += 1
  }
  return total
}

/** 校验解压出来的包并整体替换目标目录 */
function installFromDir(sourceDir, targetDir, packageName) {
  const root = findPackageRoot(sourceDir)
  if (!root) throw new HttpError(400, '压缩包里没有 package.json，不是有效的驱动包')
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  } catch {
    throw new HttpError(400, 'package.json 不是合法 JSON')
  }
  if (pkg.name !== packageName) {
    throw new HttpError(400, `这不是 ${packageName} 驱动（package.json 里 name=${pkg.name || '空'}）`)
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true })
  if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true })
  fs.cpSync(root, targetDir, { recursive: true })
  return { version: String(pkg.version || ''), files: countFiles(targetDir), dependencies: pkg.dependencies || {} }
}

/** 递归安装 npm 依赖到 <drivers>/node_modules（dmdb 依赖 iconv-lite） */
async function installDependencies({ dependencies, registry, nodeModulesDir, seen, depth = 0 }) {
  if (!dependencies || depth > 5) return
  for (const [name, range] of Object.entries(dependencies)) {
    if (seen.has(name)) continue
    seen.add(name)
    let meta
    try {
      meta = await fetchJson(packageMetaUrl(registry, name))
    } catch (err) {
      throw new HttpError(502, `读取依赖 ${name} 的元数据失败：${err?.message || err}`)
    }
    const version = pickVersion(meta, range)
    if (!version) continue // 可选依赖或无法满足的版本，跳过
    const info = meta.versions[version]
    if (!info?.dist?.tarball) continue
    let tarball
    try {
      tarball = await fetchBuffer(info.dist.tarball)
    } catch (err) {
      throw new HttpError(502, `下载依赖 ${name} 失败：${err?.message || err}`)
    }
    if (!verifyIntegrity(tarball, info.dist.integrity)) {
      throw new HttpError(502, `依赖 ${name} 校验失败（sha 不一致）`)
    }
    const dest = path.join(nodeModulesDir, ...name.split('/'))
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-dep-'))
    try {
      const tgzPath = path.join(tmpDir, 'dep.tgz')
      fs.writeFileSync(tgzPath, tarball)
      fs.mkdirSync(dest, { recursive: true })
      await tar.x({ file: tgzPath, cwd: dest, strip: 1 })
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        /* 忽略临时目录清理失败 */
      }
    }
    let depPkg
    try {
      depPkg = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    await installDependencies({
      dependencies: depPkg.dependencies,
      registry,
      nodeModulesDir,
      seen,
      depth: depth + 1,
    })
  }
}

/** 从 npm 官方源下载并安装（用户点「安装驱动」触发） */
export async function installNpmDriver({ packageName, targetDir }) {
  const name = String(packageName || '').trim()
  if (!/^[A-Za-z0-9@/._-]{1,128}$/.test(name)) {
    throw new HttpError(400, `驱动包名不合法：${name}`)
  }
  if (!targetDir) throw new HttpError(400, '驱动目录未配置')

  const registry = registryBase()
  let meta
  try {
    meta = await fetchJson(`${registry}/${name}`)
  } catch (err) {
    throw new HttpError(502, `读取 npm 元数据失败（${registry}）：${err?.message || err}`)
  }
  const latest = meta['dist-tags']?.latest
  const info = meta.versions?.[latest]
  if (!info?.dist?.tarball) {
    throw new HttpError(502, `npm 上找不到 ${name} 的下载地址`)
  }

  let tarball
  try {
    tarball = await fetchBuffer(info.dist.tarball)
  } catch (err) {
    throw new HttpError(502, `下载驱动包失败：${err?.message || err}`)
  }
  if (!verifyIntegrity(tarball, info.dist.integrity)) {
    throw new HttpError(502, '驱动包校验失败（sha 不一致），已取消安装')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-npm-'))
  try {
    const tgzPath = path.join(tmpDir, 'driver.tgz')
    fs.writeFileSync(tgzPath, tarball)
    const unpackDir = path.join(tmpDir, 'unpack')
    fs.mkdirSync(unpackDir, { recursive: true })
    await tar.x({ file: tgzPath, cwd: unpackDir, strip: 1 })
    const result = installFromDir(unpackDir, targetDir, name)
    // dmdb 依赖 iconv-lite：装到 <drivers>/node_modules，Node 从 drivers/dmdb 向上能找到
    const nodeModulesDir = path.join(path.dirname(targetDir), 'node_modules')
    fs.mkdirSync(nodeModulesDir, { recursive: true })
    await installDependencies({
      dependencies: result.dependencies,
      registry,
      nodeModulesDir,
      seen: new Set(),
    })
    return {
      packageName: name,
      version: result.version,
      files: result.files,
      dir: targetDir,
      source: 'npm',
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* 临时目录清理失败不影响结果 */
    }
  }
}

/** 导入用户选择的压缩包（.zip / .tgz / .tar.gz） */
export async function importDriverArchive({ fileName, dataBase64, targetDir, packageName }) {
  if (!targetDir) throw new HttpError(400, '驱动目录未配置')
  const text = String(dataBase64 || '')
  if (!text) throw new HttpError(400, '没有收到驱动文件')
  const buffer = Buffer.from(text, 'base64')
  if (buffer.length === 0) throw new HttpError(400, '驱动文件为空')
  if (buffer.length > MAX_ARCHIVE) {
    throw new HttpError(400, '驱动包太大（上限 3MB），请选择 dmdb 的压缩包')
  }

  const lower = String(fileName || '').toLowerCase()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-archive-'))
  try {
    const unpackDir = path.join(tmpDir, 'unpack')
    fs.mkdirSync(unpackDir, { recursive: true })

    if (lower.endsWith('.zip')) {
      const zip = new AdmZip(buffer)
      zip.extractAllTo(unpackDir, true)
    } else if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz') || lower.endsWith('.gz')) {
      const tgzPath = path.join(tmpDir, 'driver.tgz')
      fs.writeFileSync(tgzPath, buffer)
      // 压缩包里可能有顶层目录（dmdb/ 或 package/），交给 findPackageRoot 找
      await tar.x({ file: tgzPath, cwd: unpackDir, strip: 0 })
    } else {
      throw new HttpError(400, '只支持 .zip / .tgz / .tar.gz 压缩包')
    }

    const result = installFromDir(unpackDir, targetDir, packageName)
    return {
      packageName,
      version: result.version,
      files: result.files,
      dir: targetDir,
      source: 'archive',
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* 临时目录清理失败不影响结果 */
    }
  }
}
