const MAX_BUFFER_PREVIEW = 48

/**
 * 把驱动返回的单元格值转成可安全 JSON 化的形式。
 * 目标是「看得懂 + 不丢精度」：大整数用字符串、二进制给十六进制预览、时间保持原始文本。
 */
export function toJsonValue(value) {
  if (value === null || value === undefined) return null

  const type = typeof value
  if (type === 'string' || type === 'boolean') return value
  if (type === 'number') return Number.isFinite(value) ? value : String(value)
  if (type === 'bigint') return value.toString()

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    const head = buf.subarray(0, MAX_BUFFER_PREVIEW).toString('hex')
    return buf.length > MAX_BUFFER_PREVIEW
      ? `0x${head}… (${buf.length} bytes)`
      : `0x${head}`
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return value.toISOString()
  }

  if (type === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }

  return String(value)
}

/** 把一行（数组或对象）转成数组 */
export function toJsonRow(row, columns) {
  if (Array.isArray(row)) return row.map(toJsonValue)
  return columns.map((c) => toJsonValue(row?.[c.name]))
}