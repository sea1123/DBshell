/** 与 server/config.js 的 MAX_IMPORT_MB 保持一致 */
export const MAX_IMPORT_MB = 100
export const MAX_IMPORT_BYTES = MAX_IMPORT_MB * 1024 * 1024

/** 与 server/config.js 的 MAX_CONVERT_MB 保持一致 */
export const MAX_CONVERT_MB = 50
export const MAX_CONVERT_BYTES = MAX_CONVERT_MB * 1024 * 1024

/** 哪些驱动可以用本机 mysql 命令行客户端导入（MySQL 协议家族） */
export function supportsMysqlCliImport(driver: string) {
  return ['mysql', 'mariadb', 'tidb'].includes(String(driver || '').toLowerCase())
}

/** 桌面版 Electron 会在 <input type=file> 的 File 对象上挂真实本地路径 */
export function nativeFilePath(file: File): string {
  return String((file as File & { path?: string }).path || '')
}

export function formatBytes(bytes: number) {
  const value = Number(bytes) || 0
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

export function formatDuration(ms: number) {
  const total = Math.max(0, Number(ms) || 0)
  if (total < 1000) return `${Math.round(total)} 毫秒`
  if (total < 60 * 1000) return `${(total / 1000).toFixed(1)} 秒`
  const minutes = Math.floor(total / 60000)
  const seconds = Math.round((total % 60000) / 1000)
  return `${minutes} 分 ${seconds} 秒`
}
