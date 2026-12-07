/**
 * 生成 latest.json 的纯逻辑（不依赖 electron / readline / fetch）。
 *
 * 为什么单独放这里：发布工具的桌面版跑在 Electron 22（内置 Node 16），
 * 不能 import `scripts/publish-update.mjs`（它顶层用了 node:readline/promises）。
 * 命令行脚本和图形工具共用这一份实现。
 */

const INSTALLER_RE = /^DBShell-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-setup\.exe$/i

/** 从任意 Gitee 链接里认出「用户名/仓库」；认不出返回空串 */
export function parseRepo(text) {
  const matched = /gitee\.com\/([^/\s?#]+)\/([^/\s?#]+)/i.exec(String(text || ''))
  if (!matched) return ''
  return `${matched[1]}/${matched[2].replace(/\.git$/i, '')}`
}

/** 从 package.json 的 dbshellUpdate.feedUrl / homepage / repository 里猜仓库 */
export function repoFromPackage(pkg) {
  const repository = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url
  const candidates = [pkg?.dbshellUpdate?.feedUrl, pkg?.dbshellUpdate?.homepage, repository]
  for (const item of candidates) {
    const repo = parseRepo(item)
    if (repo) return repo
  }
  return ''
}

/**
 * 把更新说明拆成数组：支持「；」分号、换行，去掉行首的 - * • 符号。
 * 客户端弹窗会逐条列出来。
 */
export function splitNotes(text) {
  return String(text || '')
    .split(/[;；\n]/)
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean)
}

/** 从 DBShell-0.4.3-setup.exe 这样的文件名里取版本号；不是安装包返回空串 */
export function versionFromInstallerName(name) {
  const matched = INSTALLER_RE.exec(String(name || ''))
  return matched ? matched[1] : ''
}

/**
 * 从 [{ name, path, mtimeMs }] 里挑最新修改的正式安装包（忽略 portable / blockmap / 老命名）。
 * 目录里没有安装包返回 null。
 */
export function pickNewestInstaller(entries) {
  const fit = (entries || []).filter((item) => item && INSTALLER_RE.test(String(item.name || '')))
  if (!fit.length) return null
  return fit.slice().sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))[0]
}

/** 组装 latest.json 的内容（字段顺序固定，便于 diff 和人工核对） */
export function buildManifest({ version, url, sha256, size, pubDate, notes, mandatory, homepage }) {
  const list = (notes || []).map((line) => String(line).trim()).filter(Boolean)
  return {
    version,
    url,
    sha256,
    size,
    pubDate,
    notes: list.length ? list : [`升级到 ${version}`],
    mandatory: mandatory === true,
    homepage: homepage || '',
  }
}
