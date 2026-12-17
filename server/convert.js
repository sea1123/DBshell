/**
 * 文件转换核心：把上传的表格文件解析成「工作表 → 行列」，再生成 SQL / CSV / JSON / XLSX。
 *
 * 这里不碰 HTTP 和数据库：路由负责暂存上传文件，导入数据库仍走现有的 /api/import 通道。
 * 输出复用 transfer.js 的 writer，保证 SQL 方言转义、CSV 转义、XLSX 结构与导出功能一致。
 */
import path from 'node:path'
import * as XLSX from 'xlsx'
import { MAX_CONVERT_BYTES, MAX_CONVERT_MB } from './config.js'
import { createWriter, formatMeta, parseCsv, parseJson } from './transfer.js'

export class ConvertError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'ConvertError'
    this.status = status
  }
}

export const CONVERT_MAX_MB = MAX_CONVERT_MB
export const CONVERT_MAX_ROWS = 100000
export const CONVERT_MAX_COLUMNS = 500
export const CONVERT_PREVIEW_ROWS = 20
export const CONVERT_SOURCE_EXTS = ['.xlsx', '.xls', '.xlsm', '.csv', '.tsv', '.json']
export const CONVERT_FORMATS = ['sql', 'csv', 'json', 'xlsx']
export const CONVERT_DIALECTS = ['mysql', 'mariadb', 'tidb', 'postgres', 'mssql', 'oracle', 'dameng', 'sqlite']

const MAX_HEADER_SCAN_ROWS = 30
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const DATE_TEXT_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/

function isPlainText(value) {
  return typeof value === 'string'
}

function isBlankHeader(value) {
  return value == null || (typeof value === 'string' && value.trim() === '')
}

function isNumericText(value, rejectLeadingZero = true) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text || !NUMERIC_RE.test(text)) return false
  if (rejectLeadingZero && /^[+-]?0\d/.test(text)) return false
  return Number.isFinite(Number(text))
}

function isDateText(value) {
  return typeof value === 'string' && DATE_TEXT_RE.test(value.trim())
}

/** 去掉每行尾部的空单元格；表格矩阵只裁尾部，不裁开头，保证「第 N 行」就是原表行号 */
function trimRowTrailing(row) {
  const copy = Array.isArray(row) ? row.slice() : []
  while (copy.length && copy[copy.length - 1] == null) copy.pop()
  return copy
}

function normalizeMatrix(rows) {
  const next = rows.map((row) => trimRowTrailing(row))
  while (next.length && next[next.length - 1].length === 0) next.pop()
  return next
}

function matrixWidth(matrix) {
  let width = 0
  for (const row of matrix) if (row.length > width) width = row.length
  return width
}

/** 空字符串按「空单元格」处理；空白字符（如空格）当普通文本保留 */
function normalizeTextCell(value) {
  if (value === '') return null
  return value == null ? null : value
}

function normalizeJsonCell(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value === '' ? null : value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  return value
}

function formatDateValue(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null
  const pad = (value) => String(value).padStart(2, '0')
  // SheetJS 把 Excel 的日期序列号转成 Date 时，UTC 字段才是 Excel 里显示的年月日/时间
  // （本地时区字段会带时区偏移，东八区会凭空多 8 小时）。这里统一按 UTC 字段格式化。
  const year = date.getUTCFullYear()
  // Excel 的时间单元格（没有日期）解析出来常在 1899/1900 年，按纯时间输出
  if (year < 1904) {
    return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  }
  const day = `${year}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  if (date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0) return day
  return `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

function valueText(value) {
  if (value == null) return ''
  if (value instanceof Date) return formatDateValue(value) || ''
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/**
 * SheetJS 单元格 → 普通值。
 * 数值按数值保留；带 000 这类前导零格式的数值保留成显示文本（如 048）。
 */
function excelCellValue(cell) {
  if (!cell) return null
  const type = cell.t
  if (type === 'd') {
    const date = cell.v instanceof Date ? cell.v : new Date(cell.v)
    return Number.isNaN(date.getTime()) ? null : date
  }
  if (type === 'n') {
    const shown = typeof cell.w === 'string' ? cell.w.trim() : ''
    if (shown && /^0\d+$/.test(shown) && typeof cell.v === 'number') return shown
    return typeof cell.v === 'number' && Number.isFinite(cell.v) ? cell.v : null
  }
  if (type === 's') {
    const text = cell.v == null ? '' : String(cell.v)
    return text === '' ? null : text
  }
  if (type === 'b') return Boolean(cell.v)
  if (type === 'e') return typeof cell.w === 'string' && cell.w ? cell.w : null
  if (type === 'z') return null
  const value = cell.v
  if (value == null || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return String(value)
}

function isLabelLike(value) {
  if (value == null) return false
  if (value instanceof Date) return false
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text || text.length > 80) return false
  if (NUMERIC_RE.test(text)) return false
  if (DATE_TEXT_RE.test(text)) return false
  return true
}

/**
 * 猜表头行（1 起）：跳过只有一格的标题行，找「非空单元格较多、多数像字段名、
 * 后面几行有相近列数的数据」的第一行。找不到时返回 0（无表头）。
 */
export function suggestHeaderRow(rows) {
  const scan = []
  for (let index = 0; index < Math.min(rows.length, MAX_HEADER_SCAN_ROWS); index += 1) {
    const row = Array.isArray(rows[index]) ? rows[index] : []
    const values = row.filter((value) => !isBlankHeader(value))
    scan.push({
      index,
      count: values.length,
      labels: values.filter(isLabelLike).length,
    })
  }
  for (let pos = 0; pos < scan.length; pos += 1) {
    const current = scan[pos]
    if (current.count < 2) continue
    if (current.labels < Math.ceil(current.count * 0.5)) continue
    const next = scan.slice(pos + 1).filter((item) => item.count > 0).slice(0, 6)
    if (!next.length) continue
    const threshold = Math.max(1, Math.ceil(current.count * 0.5))
    if (next.some((item) => item.count >= threshold)) return current.index + 1
  }
  const first = scan.find((item) => item.count > 0)
  if (first && first.labels === first.count) return first.index + 1
  return 0
}

function inferColumnType(values) {
  const list = values.filter((value) => value != null)
  if (!list.length) return 'text'
  if (list.every((value) => value instanceof Date)) return 'date'
  if (list.every((value) => typeof value === 'number')) return 'number'
  if (list.every((value) => value instanceof Date || isDateText(value))) return 'date'
  if (list.every((value) => isPlainText(value))) {
    if (list.every((value) => isNumericText(value, true))) return 'number'
    if (list.every((value) => isDateText(value))) return 'date'
  }
  return 'text'
}

function coerceValue(value, type) {
  if (value == null) return null
  if (value instanceof Date) return formatDateValue(value)
  if (typeof value === 'object') return JSON.stringify(value)
  if (type === 'number') {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null
    if (typeof value === 'boolean') return value ? 1 : 0
    if (typeof value === 'string' && isNumericText(value, false)) return Number(value.trim())
    return value
  }
  if (type === 'text') {
    if (typeof value === 'string') return value
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    return String(value)
  }
  if (type === 'date') {
    return typeof value === 'string' ? value : String(value)
  }
  return value
}

function sanitizeFilePart(name) {
  let text = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (text.length > 120) text = text.slice(0, 120).trim()
  return text || 'converted'
}

function extOf(fileName) {
  return path.extname(String(fileName || '')).toLowerCase()
}

function decodeText(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
  if (text.includes('\uFFFD')) {
    throw new ConvertError('这个文本文件看起来不是 UTF-8 编码；请先另存为 UTF-8 编码的 CSV / TSV，或转成 Excel 文件再导入转换')
  }
  return text
}

function excelPreviewRows(ws, limit) {
  const ref = ws && ws['!ref']
  if (!ref) return []
  const range = XLSX.utils.decode_range(ref)
  const maxRow = Math.min(range.e.r, limit - 1)
  const maxCol = Math.min(range.e.c, CONVERT_MAX_COLUMNS - 1)
  const rows = []
  for (let rowIndex = 0; rowIndex <= maxRow; rowIndex += 1) {
    const row = []
    for (let colIndex = 0; colIndex <= maxCol; colIndex += 1) {
      row.push(excelCellValue(ws[XLSX.utils.encode_cell({ r: rowIndex, c: colIndex })]))
    }
    rows.push(trimRowTrailing(row))
  }
  return rows
}

function excelSheetMeta(ws, name) {
  const ref = ws && ws['!ref']
  let rowCount = 0
  let colCount = 0
  if (ref) {
    const range = XLSX.utils.decode_range(ref)
    rowCount = range.e.r + 1
    colCount = range.e.c + 1
  }
  const empty = !ref || rowCount === 0 || colCount === 0
  return {
    name,
    rowCount,
    colCount,
    empty,
    suggestedHeaderRow: empty ? 0 : suggestHeaderRow(excelPreviewRows(ws, MAX_HEADER_SCAN_ROWS)),
    fixedHeaderRow: null,
  }
}

function matrixSheet(name, matrix, fixedHeaderRow = null) {
  const rows = matrix.length
  const cols = matrixWidth(matrix)
  return {
    name,
    rowCount: rows,
    colCount: cols,
    empty: rows === 0 || cols === 0,
    suggestedHeaderRow: fixedHeaderRow != null ? fixedHeaderRow : rows ? suggestHeaderRow(matrix) : 0,
    fixedHeaderRow,
  }
}

/** 从工作表直接读非空单元格来构造矩阵（不信任 !ref，避免格式造成的超大区域） */
function excelSheetMatrix(ws) {
  if (!ws) return []
  const entries = []
  let maxRow = -1
  let maxCol = -1
  for (const key of Object.keys(ws)) {
    if (!key || key[0] === '!') continue
    const cell = ws[key]
    if (!cell) continue
    const value = excelCellValue(cell)
    if (value == null) continue
    let pos
    try {
      pos = XLSX.utils.decode_cell(key)
    } catch {
      continue
    }
    entries.push([pos.r, pos.c, value])
    if (pos.r > maxRow) maxRow = pos.r
    if (pos.c > maxCol) maxCol = pos.c
  }
  if (maxRow < 0) return []
  if (maxRow + 1 > CONVERT_MAX_ROWS + 500) {
    throw new ConvertError(`工作表行数超过上限（最多 ${CONVERT_MAX_ROWS.toLocaleString()} 行数据），请拆分后再转换`)
  }
  if (maxCol + 1 > CONVERT_MAX_COLUMNS) {
    throw new ConvertError(`工作表列数超过上限（最多 ${CONVERT_MAX_COLUMNS} 列），请先删除不需要的列`)
  }
  const matrix = Array.from({ length: maxRow + 1 }, () => new Array(maxCol + 1).fill(null))
  for (const [row, col, value] of entries) matrix[row][col] = value
  return normalizeMatrix(matrix)
}

/**
 * 解析上传内容，返回用于预览/转换的工作簿对象（路由把它缓存在内存里）。
 * xls / xlsx / xlsm 交给 SheetJS；csv / tsv / json 走现有 transfer.js 的解析函数。
 */
export function parseUploadFile(fileName, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new ConvertError('文件是空的，没有可转换的内容')
  if (buffer.length > MAX_CONVERT_BYTES) {
    throw new ConvertError(`文件超过 ${MAX_CONVERT_MB}MB 上限，请拆分成更小的文件后再转换`)
  }
  const cleanName = path.basename(String(fileName || '转换文件'))
  const ext = extOf(cleanName)
  if (!CONVERT_SOURCE_EXTS.includes(ext)) {
    throw new ConvertError(`不支持的文件格式：${ext || '无扩展名'}；支持 .xlsx / .xls / .xlsm / .csv / .tsv / .json`)
  }
  const upload = {
    fileName: cleanName,
    ext,
    kind: '',
    size: buffer.length,
    sheets: [],
    workbook: null,
    matrices: new Map(),
  }

  if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm') {
    let workbook
    try {
      workbook = XLSX.read(buffer, {
        type: 'buffer',
        cellDates: true,
        cellNF: true,
        cellFormula: false,
        cellStyles: false,
      })
    } catch (err) {
      throw new ConvertError(`无法读取 Excel 文件（可能已加密或格式损坏）：${err?.message || err}`)
    }
    if (!workbook?.SheetNames?.length) throw new ConvertError('工作簿里没有工作表')
    upload.kind = 'excel'
    upload.workbook = workbook
    upload.sheets = workbook.SheetNames.map((name) => excelSheetMeta(workbook.Sheets[name], name))
    return upload
  }

  if (ext === '.csv' || ext === '.tsv') {
    const text = decodeText(buffer)
    let parsed
    try {
      parsed = parseCsv(text, { delimiter: ext === '.tsv' ? '\t' : ',', hasHeader: false })
    } catch (err) {
      throw new ConvertError(`无法解析文本文件：${err?.message || err}`)
    }
    if (parsed.rows.length > CONVERT_MAX_ROWS + 1) {
      throw new ConvertError(`工作表行数超过上限（最多 ${CONVERT_MAX_ROWS.toLocaleString()} 行数据），请拆分后再转换`)
    }
    const matrix = normalizeMatrix(parsed.rows.map((row) => row.map(normalizeTextCell)))
    upload.kind = 'text'
    upload.sheets = [matrixSheet('Sheet1', matrix)]
    upload.matrices.set('Sheet1', matrix)
    return upload
  }

  const text = decodeText(buffer)
  let parsed
  try {
    parsed = parseJson(text)
  } catch (err) {
    throw new ConvertError(
      err instanceof SyntaxError ? `JSON 解析失败：${err.message}` : err?.message || 'JSON 解析失败',
    )
  }
  if (parsed.rows.length > CONVERT_MAX_ROWS) {
    throw new ConvertError(`数据行数超过上限（最多 ${CONVERT_MAX_ROWS.toLocaleString()} 行），请拆分后再转换`)
  }
  const header = parsed.columns.map((name) => normalizeJsonCell(name))
  const rows = parsed.rows.map((row) => row.map(normalizeJsonCell))
  const matrix = normalizeMatrix([header, ...rows])
  upload.kind = 'json'
  upload.sheets = [matrixSheet('Sheet1', matrix, 1)]
  upload.matrices.set('Sheet1', matrix)
  return upload
}

function requireSheet(upload, sheetName) {
  const sheet = upload.sheets.find((item) => item.name === sheetName)
  if (!sheet) throw new ConvertError('找不到所选的工作表，请重新选择文件')
  return sheet
}

export function getSheetMatrix(upload, sheetName) {
  if (upload.matrices.has(sheetName)) return upload.matrices.get(sheetName)
  if (upload.kind !== 'excel') throw new ConvertError('找不到所选的工作表，请重新选择文件')
  const ws = upload.workbook?.Sheets?.[sheetName]
  if (!ws) throw new ConvertError('找不到所选的工作表，请重新选择文件')
  const matrix = excelSheetMatrix(ws)
  upload.matrices.set(sheetName, matrix)
  return matrix
}

function resolveHeaderRow(sheet, matrix, requested) {
  if (sheet.fixedHeaderRow != null) return sheet.fixedHeaderRow
  if (requested === 'auto' || requested == null || requested === '') return sheet.suggestedHeaderRow
  const value = Number(requested)
  if (!Number.isInteger(value) || value < 0) throw new ConvertError('表头行参数不正确')
  if (value > matrix.length) throw new ConvertError(`表头行不能超过第 ${matrix.length} 行`)
  return value
}

/** 把工作表按所选表头拆成列定义 + 数据行（此时不做 SQL/CSV 等格式的转换） */
function readTable(upload, sheetName, headerRowInput) {
  const sheet = requireSheet(upload, sheetName)
  const matrix = getSheetMatrix(upload, sheetName)
  const headerRow = resolveHeaderRow(sheet, matrix, headerRowInput)
  const headerCells = headerRow > 0 ? matrix[headerRow - 1] || [] : []
  const dataRows = (headerRow > 0 ? matrix.slice(headerRow) : matrix.slice()).filter((row) =>
    row.some((value) => value != null),
  )
  if (dataRows.length > CONVERT_MAX_ROWS) {
    throw new ConvertError(`工作表有效数据超过 ${CONVERT_MAX_ROWS.toLocaleString()} 行上限，请拆分后再转换`)
  }
  let width = headerCells.length
  for (const row of dataRows) if (row.length > width) width = row.length
  if (width > CONVERT_MAX_COLUMNS) {
    throw new ConvertError(`工作表列数超过上限（最多 ${CONVERT_MAX_COLUMNS} 列），请先删除不需要的列`)
  }

  const usedNames = new Set()
  const columns = []
  for (let index = 0; index < width; index += 1) {
    const rawHeader = headerRow > 0 ? headerCells[index] : null
    const hasHeader = headerRow > 0 && !isBlankHeader(rawHeader)
    const sourceName = hasHeader ? valueText(rawHeader).trim() : ''
    const baseName = sourceName || `col_${index + 1}`
    let name = baseName
    let suffix = 2
    while (usedNames.has(name.toLowerCase())) {
      name = `${baseName}_${suffix}`
      suffix += 1
    }
    usedNames.add(name.toLowerCase())
    const values = dataRows.map((row) => row[index] ?? null)
    columns.push({
      index,
      name,
      sourceName,
      hasHeader,
      inferredType: inferColumnType(values),
    })
  }

  return {
    sheetName,
    headerRow,
    suggestedHeaderRow: sheet.suggestedHeaderRow,
    columns,
    rows: dataRows,
  }
}

export function previewUpload(upload, { sheetName, headerRow }) {
  const sheet = requireSheet(upload, sheetName)
  const table = readTable(upload, sheetName, headerRow)
  return {
    sheet: sheet.name,
    headerRow: table.headerRow,
    suggestedHeaderRow: sheet.suggestedHeaderRow,
    fixedHeaderRow: sheet.fixedHeaderRow,
    sheetRowCount: sheet.rowCount,
    totalRows: table.rows.length,
    colCount: table.columns.length,
    columns: table.columns.map(({ index, name, sourceName, hasHeader, inferredType }) => ({
      index,
      name,
      sourceName,
      hasHeader,
      inferredType,
    })),
    previewRows: table.rows
      .slice(0, CONVERT_PREVIEW_ROWS)
      .map((row) => table.columns.map((column) => valueText(row[column.index] ?? null))),
    fileNameBase: fileNameBase(upload, sheetName),
  }
}

function fileNameBase(upload, sheetName) {
  const sourceBase = String(upload.fileName || '').replace(/\.[^.]+$/, '')
  if (upload.kind === 'excel') return sanitizeFilePart(`${sourceBase}_${sheetName}`)
  return sanitizeFilePart(sourceBase || 'converted')
}

function normalizeColumnType(value) {
  const type = String(value || 'auto').toLowerCase()
  if (!['auto', 'text', 'number', 'date'].includes(type)) {
    throw new ConvertError(`不支持的列类型：${value}`)
  }
  return type
}

function resolveColumns(table, configs) {
  if (!Array.isArray(configs) || !configs.length) throw new ConvertError('缺少列配置')
  const byIndex = new Map()
  for (const config of configs) {
    const index = Number(config?.index)
    if (!Number.isInteger(index) || index < 0 || index >= table.columns.length) {
      throw new ConvertError('列配置和当前工作表不一致，请重新选择工作表或表头')
    }
    if (byIndex.has(index)) throw new ConvertError('列配置里有重复的列，请重新选择')
    byIndex.set(index, config)
  }

  const selected = []
  const used = new Map()
  for (const column of table.columns) {
    const config = byIndex.get(column.index)
    if (!config || config.include === false) continue
    const name = String(config.name ?? column.name ?? '').trim()
    if (!name) throw new ConvertError('列名不能为空，请填写要输出的列名')
    const lower = name.toLowerCase()
    if (used.has(lower)) {
      throw new ConvertError(`列名不能重复：「${name}」和「${used.get(lower)}」`)
    }
    used.set(lower, name)
    selected.push({
      index: column.index,
      name,
      type: normalizeColumnType(config.type),
      inferredType: column.inferredType,
    })
  }
  if (!selected.length) throw new ConvertError('至少选择一列才能转换')
  return selected
}

function prepareRows(upload, options) {
  const table = readTable(upload, options?.sheet, options?.headerRow)
  if (!table.rows.length) throw new ConvertError('当前选择没有数据行，无法转换')
  const selected = resolveColumns(table, options?.columns)
  const rows = table.rows.map((row) =>
    selected.map((column) =>
      coerceValue(row[column.index] ?? null, column.type === 'auto' ? column.inferredType : column.type),
    ),
  )
  return {
    table,
    selected,
    rows,
    names: selected.map((column) => column.name),
  }
}

/** 直接导入用：返回当前列设置下的列名和数据行（数值/空值/日期已整理好） */
export function convertRowsForImport(upload, options) {
  const prepared = prepareRows(upload, options)
  return {
    columns: prepared.names,
    rows: prepared.rows,
    rowCount: prepared.rows.length,
    fileNameBase: fileNameBase(upload, options?.sheet),
  }
}

/**
 * 生成目标文件内容。
 * SQL 对象里需要 table / dialect；CSV、JSON、XLSX 不需要。
 */
export function runConversion(upload, options) {
  const format = String(options?.format || '').toLowerCase()
  if (!CONVERT_FORMATS.includes(format)) throw new ConvertError(`不支持的输出格式：${format || '空'}`)
  const prepared = prepareRows(upload, options)
  const meta = formatMeta(format)
  const columns = prepared.names.map((name) => ({ name }))
  const base = fileNameBase(upload, options?.sheet)
  const fileName = `${base}.${meta.ext}`

  if (format === 'sql') {
    const tableName = String(options?.table || '').trim()
    if (!tableName) throw new ConvertError('请填写 SQL 插入语句使用的表名')
    const dialect = String(options?.dialect || 'mysql').toLowerCase()
    if (!CONVERT_DIALECTS.includes(dialect)) throw new ConvertError(`不支持的 SQL 方言：${dialect}`)
    const writer = createWriter('sql', { table: tableName, columns, dialect })
    const chunks = [writer.start()]
    for (let index = 0; index < prepared.rows.length; index += 2000) {
      chunks.push(writer.rows(prepared.rows.slice(index, index + 2000)))
    }
    chunks.push(writer.end())
    return {
      format,
      ext: meta.ext,
      mime: meta.mime,
      fileName,
      content: chunks.join(''),
      buffer: null,
      columns: prepared.names,
      rowCount: prepared.rows.length,
      rows: prepared.rows,
      dialect,
      table: tableName,
    }
  }

  const writer = createWriter(format, { table: '', columns })
  if (format === 'xlsx') {
    writer.start()
    writer.rows(prepared.rows)
    const buffer = writer.end()
    return {
      format,
      ext: meta.ext,
      mime: meta.mime,
      fileName,
      content: null,
      buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || ''),
      columns: prepared.names,
      rowCount: prepared.rows.length,
      rows: prepared.rows,
    }
  }

  const chunks = [writer.start()]
  for (let index = 0; index < prepared.rows.length; index += 2000) {
    chunks.push(writer.rows(prepared.rows.slice(index, index + 2000)))
  }
  chunks.push(writer.end())
  let content = chunks.join('')
  // CSV 给 Excel 打开时默认带 BOM，否则 Windows 上的 Excel 容易把中文认成乱码
  if (format === 'csv') content = `\uFEFF${content}`
  return {
    format,
    ext: meta.ext,
    mime: meta.mime,
    fileName,
    content,
    buffer: null,
    columns: prepared.names,
    rowCount: prepared.rows.length,
    rows: prepared.rows,
  }
}
