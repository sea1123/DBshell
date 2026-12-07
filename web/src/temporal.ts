/**
 * 时间类列的共用工具。
 * 放在独立模块里，因为新增行（ResultPane）和单元格编辑（ResultGrid）都要用。
 */

/** 这些类型在编辑时用日期时间控件，留空时默认填当前时间 */
export const TEMPORAL_TYPES = new Set([
  'date',
  'datetime',
  'timestamp',
  'time',
  'datetime2',
  'smalldatetime',
  'timestamp without time zone',
  'timestamp with time zone',
])

export const pad2 = (value: number) => String(value).padStart(2, '0')

/** 按列类型生成「当前时间」的字面量 */
export function formatNow(dataType: string): string {
  const now = new Date()
  const date = String(now.getFullYear()) + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate())
  if (dataType === 'date') return date
  const time = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds())
  if (dataType === 'time') return time
  return date + ' ' + time
}

/** 数据库里的时间字符串 → datetime-local 需要的 YYYY-MM-DDTHH:mm:ss */
export function toInputValue(raw: string, dataType: string): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  // 已经是 ISO 格式（带 T）就直接用
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 19)
  if (dataType === 'date') return text.slice(0, 10)
  if (dataType === 'time') return text.slice(0, 8)
  // "2026-01-01 10:00:00" → "2026-01-01T10:00:00"
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/)
  if (match) return `${match[1]}T${match[2].length === 5 ? `${match[2]}:00` : match[2]}`
  return text.slice(0, 19).replace(' ', 'T')
}

/** datetime-local 的值 → 数据库能接受的 YYYY-MM-DD HH:mm:ss */
export function fromInputValue(value: string, dataType: string): string {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (dataType === 'date') return text.slice(0, 10)
  if (dataType === 'time') return text.length === 5 ? `${text}:00` : text.slice(0, 8)
  const normalized = text.replace('T', ' ')
  // 只有分钟精度时补上秒，避免 MySQL 报错或被截断
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized) ? `${normalized}:00` : normalized
}