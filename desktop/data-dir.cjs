'use strict'

/**
 * 数据目录策略（不依赖 Electron，方便单测）。
 *
 * 历史教训：0.5.1 及以前 Windows 默认把数据放在「安装目录\DBdata」，
 * 而 electron-builder 的 NSIS 卸载器在升级时会删掉安装目录，
 * 于是连接配置和用户自装的达梦驱动（drivers/）在每次更新后被清空。
 *
 * 现在默认一律放用户目录（`<userData>/dbshell-data`）：安装、升级、卸载都不碰它。
 * 老位置的 DBdata 在首次启动时整目录搬过来（含 drivers/），规则：
 *   - 目标没有某文件 → 复制；
 *   - 两边都有 → 只有「源文件更新」才覆盖，覆盖前把目标文件备份成 `*.before-migrate`；
 *   - connections.json 被替换时，key.bin 跟着一起替换（密码靠它解密）。
 */

const fs = require('node:fs')
const path = require('node:path')

/** 覆盖前要留备份的敏感文件 */
const BACKED_UP = new Set(['connections.json', 'key.bin'])

/** 旧默认位置：安装目录下的 DBdata（仅 Windows 有） */
function installDataDir(exePath, platform = process.platform) {
  if (platform !== 'win32') return null
  try {
    return path.join(path.dirname(exePath), 'DBdata')
  } catch {
    return null
  }
}

/**
 * 这个目录是不是安装目录/它的子目录？
 *
 * NSIS 升级、卸载都会 `RMDir /r $INSTDIR`，数据放这里一定丢。
 * Windows 路径大小写不敏感，比较前统一小写。
 */
function isInsideInstallDir(dir, exePath, platform = process.platform) {
  if (platform !== 'win32' || !dir) return false
  try {
    const installDir = path.dirname(exePath)
    const normalize = (value) => path.resolve(String(value)).toLowerCase()
    const rel = path.relative(normalize(installDir), normalize(dir))
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  } catch {
    return false
  }
}

/** 新默认位置：Electron userData 下的 dbshell-data（macOS / Windows 一致） */
function defaultDataDir(userDataPath) {
  return path.join(userDataPath, 'dbshell-data')
}

/** 目标已有 connections.json 才算「这个目录有用户数据」 */
function hasConnections(dir) {
  try {
    return fs.existsSync(path.join(dir, 'connections.json'))
  } catch {
    return false
  }
}

function backupFile(file) {
  try {
    const target = `${file}.before-migrate`
    if (fs.existsSync(target)) fs.rmSync(target, { force: true })
    fs.copyFileSync(file, target)
  } catch {
    /* 备份失败不阻止迁移 */
  }
}

/**
 * 递归复制：目标缺文件就复制；源文件比目标新才覆盖（覆盖前备份敏感文件）。
 * @returns {number} 实际写入的文件数
 */
function copyTree(from, to, rel = '') {
  fs.mkdirSync(to, { recursive: true })
  let written = 0
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      written += copyTree(source, dest, nextRel)
      continue
    }
    let overwrite = !fs.existsSync(dest)
    if (!overwrite) {
      try {
        overwrite = fs.statSync(source).mtimeMs > fs.statSync(dest).mtimeMs + 1000
      } catch {
        overwrite = false
      }
    }
    if (!overwrite) continue
    if (fs.existsSync(dest) && BACKED_UP.has(entry.name)) backupFile(dest)
    fs.copyFileSync(source, dest)
    written += 1
  }
  return written
}

/**
 * 把老位置的数据搬到目标目录。
 *
 * @param {string} target 新数据目录
 * @param {string[]} sources 老数据目录，按优先级排列
 * @returns {string|null} 实际搬过的来源目录；没搬返回 null
 */
function migrateData(target, sources) {
  if (!target) return null
  const resolvedTarget = path.resolve(target)

  for (const dir of sources || []) {
    if (!dir) continue
    const resolvedSource = path.resolve(dir)
    if (resolvedSource === resolvedTarget) continue
    if (!hasConnections(resolvedSource)) continue

    // 目标还没有配置：整目录搬过去（drivers/、历史记录都带上）
    if (!hasConnections(resolvedTarget)) {
      copyTree(resolvedSource, resolvedTarget)
      return resolvedSource
    }

    // 两边都有配置：老位置曾是「安装版正在用的目录」，一般比 userData 里的老配置新。
    // 只搬更新的文件，覆盖前会留 .before-migrate 备份。
    const connectionsCopied =
      copyTree(resolvedSource, resolvedTarget) > 0 &&
      fs.existsSync(path.join(resolvedTarget, 'connections.json'))

    if (connectionsCopied) {
      // connections.json 换成老位置的那份时，key.bin 必须一起换，否则密码解不开
      const sourceKey = path.join(resolvedSource, 'key.bin')
      const targetKey = path.join(resolvedTarget, 'key.bin')
      if (fs.existsSync(sourceKey)) {
        const sameFile = fs.existsSync(targetKey) &&
          fs.readFileSync(sourceKey).equals(fs.readFileSync(targetKey))
        if (!sameFile) {
          if (fs.existsSync(targetKey)) backupFile(targetKey)
          fs.copyFileSync(sourceKey, targetKey)
        }
      }
    }
    return resolvedSource
  }
  return null
}

/** 数据目录选择：自定义位置可用就用，否则回退默认位置 */
function pickDataDir({ customDir, exePath, defaultDir, platform = process.platform }) {
  const custom = String(customDir || '').trim()
  if (custom && !isInsideInstallDir(custom, exePath, platform)) return custom
  return String(defaultDir || '').trim()
}

module.exports = { installDataDir, defaultDataDir, copyTree, migrateData, hasConnections, isInsideInstallDir, pickDataDir }
