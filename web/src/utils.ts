/** 通用格式化工具（跨组件复用；原来 Sidebar / StructurePanel 各自有一份 formatBytes） */

/** 字节数 → "1.2 MB"；非法/非正值返回空串 */
export function formatBytes(value?: number): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`
}