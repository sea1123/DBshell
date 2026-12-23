/**
 * 视图私有注释的批量导入解析（纯函数，界面只负责选文件和展示）。
 *
 * 支持三种常见来源：
 *   1. 从 Excel 直接复制两列粘贴：列名 <Tab> 注释；
 *   2. 从数据字典整张表复制（多列、带表头）：自动按真实列名匹配出「列名所在列」，
 *      再按表头（注释 / 数据元名称 / 定义…）挑出「注释所在列」；
 *   3. 只粘一列注释：按视图的列顺序依次填入。
 * 另外也支持 CSV（逗号分隔，引号转义）、UTF-16 / GBK 编码的文本文件。
 */

export type NoteDelimiter = '\t' | ',' | ''

export interface NoteImportRow {
  /** 原文里的行号（从 1 开始），用于提示未匹配的行 */
  line: number
  cells: string[]
}

export interface NoteTable {
  delimiter: NoteDelimiter
  rows: NoteImportRow[]
  /** 第一行像表头（列名 / 数据元标识 / 注释…） */
  headerLikely: boolean
}

export interface NoteColumnPick {
  nameIndex: number
  noteIndex: number
  orderMode: boolean
}

export interface NoteImportUpdate {
  column: string
  note: string
  previous: string
}

export interface NoteImportPlan {
  updates: NoteImportUpdate[]
  /** 与现有注释相同，无需写入 */
  unchanged: number
  /** 勾了「只填空的列」时保留的已有注释 */
  skippedExisting: number
  /** 空注释（跳过，不清空已有注释） */
  blank: number
  /** 找不到对应列的行；按顺序填入时是超出视图列数的行 */
  unmatched: Array<{ line: number; value: string }>
}

export const NOTE_IMPORT_MAX_ROWS = 5000
export const NOTE_IMPORT_MAX_COLS = 200

const HEADER_WORDS = new Set([
  '序号', '编号', '列名', '列', '字段', '字段名', '字段名称', '字段代码', '数据库字段', '数据库字段名',
  '数据元', '数据元标识', '数据元名称', '数据元代码', '数据元编码', '约束', '数据类型', '类型',
  '表示格式', '格式', '长度', '定义', '说明', '描述', '注释', '私有注释', '备注', '允许值', '值域',
  '名称', '中文名', '中文名称', '别名',
  'no', 'index', 'column', 'column name', 'field', 'field name', 'name', 'type', 'datatype', 'data type',
  'comment', 'note', 'description', 'definition', 'meaning', 'alias', 'label', 'format', 'remark',
])

const NAME_HEADER = /^(列名|字段名?|数据库字段名?|字段代码|数据元标识|数据元代码|数据元名称|column|column name|field|field name|name)$/i

function isHeaderWord(value: string) {
  return HEADER_WORDS.has(value.replace(/\s+/g, ' ').trim().toLowerCase())
}

function detectDelimiter(text: string): NoteDelimiter {
  if (!text.trim()) return ''
  if (text.includes('\t')) return '\t'
  if (!text.includes(',')) return ''
  const rows = splitDelimited(text, ',').filter((row) => row.cells.some((cell) => cell.trim() !== ''))
  if (!rows.length) return ''
  const multi = rows.filter((row) => row.cells.length >= 2).length
  if (multi * 2 < rows.length) return ''
  // 首行是「列名,注释」这类表头时按 CSV 处理
  if (rows[0].cells.length >= 2 && rows[0].cells.filter((cell) => isHeaderWord(cell)).length >= 2) return ','
  // 只有一列、但注释里带英文逗号时不要误拆：列名列通常是 ASCII 标识符
  const firstCells = rows.map((row) => (row.cells[0] ?? '').trim()).filter(Boolean)
  const identifierLike = firstCells.filter((cell) => /^[A-Za-z_][A-Za-z0-9_$.]*$/.test(cell)).length
  return identifierLike * 2 >= Math.max(firstCells.length, 1) ? ',' : ''
}

/** 按分隔符切行，支持 Excel / CSV 的引号转义（包括引号里的换行） */
function splitDelimited(text: string, delimiter: string): NoteImportRow[] {
  const rows: NoteImportRow[] = []
  let cells: string[] = []
  let current = ''
  let inQuotes = false
  let line = 1
  let rowLine = 1
  const pushCell = () => {
    cells.push(current)
    current = ''
  }
  const pushRow = () => {
    pushCell()
    rows.push({ line: rowLine, cells })
    cells = []
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += ch
        if (ch === '\n') line += 1
      }
    } else if (ch === '"' && current === '') {
      inQuotes = true
    } else if (ch === delimiter) {
      pushCell()
    } else if (ch === '\n') {
      pushRow()
      line += 1
      rowLine = line
    } else {
      current += ch
    }
  }
  if (current !== '' || cells.length > 0) {
    pushCell()
    rows.push({ line: rowLine, cells })
  }
  return rows
}

function detectHeader(rows: NoteImportRow[]) {
  const first = rows[0]
  if (!first || first.cells.length < 2) return false
  const hits = first.cells.filter((cell) => isHeaderWord(cell)).length
  if (hits >= 2) return true
  return hits >= 1 && /^(序号|列名|字段名?|column|name)$/i.test(first.cells[0].trim())
}

export function parseNoteTable(text: string): NoteTable {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
  const delimiter = detectDelimiter(source)
  let rows: NoteImportRow[]
  if (!delimiter) {
    rows = source
      .split('\n')
      .map((line, index) => ({ line: index + 1, cells: [line.trim()] }))
      .filter((row) => row.cells[0] !== '')
  } else {
    rows = splitDelimited(source, delimiter)
      .filter((row) => row.cells.some((cell) => cell.trim() !== ''))
      .map((row) => ({ line: row.line, cells: row.cells.map((cell) => cell.trim()) }))
  }
  return { delimiter, rows, headerLikely: detectHeader(rows) }
}

/** 去掉列名两侧的引号 / 反引号 / 方括号 */
export function normalizeColumnName(value: string) {
  return value
    .trim()
    .replace(/^[`"'\[\]]+/, '')
    .replace(/[`"'\[\]]+$/, '')
    .trim()
}

function pickOtherColumn(avoid: number, maxCells: number): number {
  for (let offset = 1; offset < maxCells; offset += 1) {
    const candidate = (avoid + offset) % maxCells
    if (candidate !== avoid) return candidate
  }
  return avoid
}

/**
 * 自动选「列名所在列 / 注释所在列」：
 * - 列名：先看哪一列的值最多地命中视图的真实列名（最可靠），否则按表头关键字，最后默认第 1 列；
 * - 注释：表头优先匹配「注释 / 数据元名称 / 定义」，没有表头时取列名右边一列；
 * - 只有一列内容时，自动切换为「按视图列顺序填入」。
 */
export function autoPickNoteColumns(table: NoteTable, columns: string[]): NoteColumnPick {
  const rows = table.rows
  if (!rows.length) return { nameIndex: 0, noteIndex: 0, orderMode: true }
  const maxCells = Math.max(...rows.map((row) => row.cells.length))
  if (maxCells <= 1) return { nameIndex: 0, noteIndex: 0, orderMode: true }

  const header = table.headerLikely ? rows[0] : null
  const dataRows = table.headerLikely ? rows.slice(1) : rows
  const columnSet = new Set(columns.map((column) => column.toLowerCase()))

  let bestIndex = 0
  let bestScore = 0
  for (let index = 0; index < maxCells; index += 1) {
    let score = 0
    for (const row of dataRows) {
      const value = normalizeColumnName(row.cells[index] ?? '').toLowerCase()
      if (value && columnSet.has(value)) score += 1
    }
    if (score > bestScore) {
      bestScore = score
      bestIndex = index
    }
  }

  let nameIndex = bestScore > 0 ? bestIndex : 0
  if (bestScore === 0 && header) {
    const headerName = header.cells.findIndex((cell) => NAME_HEADER.test(cell.trim()))
    if (headerName >= 0) nameIndex = headerName
  }

  let noteIndex = -1
  if (header) {
    const priorities = [
      /^(私有注释|注释|备注|comment|note|remark)$/i,
      /(数据元名称|中文名|名称|别名|label|alias)/i,
      /(定义|说明|描述|含义|description|definition|meaning)/i,
    ]
    for (const pattern of priorities) {
      const index = header.cells.findIndex((cell, cellIndex) => cellIndex !== nameIndex && pattern.test(cell.trim()))
      if (index >= 0) {
        noteIndex = index
        break
      }
    }
  }
  if (noteIndex < 0) {
    if (nameIndex + 1 < maxCells) noteIndex = nameIndex + 1
    else if (nameIndex - 1 >= 0) noteIndex = nameIndex - 1
    else noteIndex = 0
  }
  if (noteIndex === nameIndex) noteIndex = pickOtherColumn(nameIndex, maxCells)
  return { nameIndex, noteIndex, orderMode: false }
}

export interface NoteImportOptions {
  table: NoteTable
  /** 视图的列名（顺序就是表格里的顺序） */
  columns: string[]
  /** 当前已有的私有注释 */
  existing: Record<string, string>
  nameIndex: number
  noteIndex: number
  orderMode: boolean
  fillOnlyEmpty: boolean
}

export function buildNoteImportPlan(options: NoteImportOptions): NoteImportPlan {
  const { table, columns, existing, fillOnlyEmpty } = options
  const dataRows = table.headerLikely ? table.rows.slice(1) : table.rows
  const exact = new Map<string, string>()
  const lower = new Map<string, string>()
  for (const column of columns) {
    exact.set(column, column)
    lower.set(column.toLowerCase(), column)
  }

  const updates = new Map<string, NoteImportUpdate>()
  const unmatched: Array<{ line: number; value: string }> = []
  let unchanged = 0
  let skippedExisting = 0
  let blank = 0

  const consider = (column: string, rawNote: string) => {
    const note = rawNote.trim()
    if (!note) {
      blank += 1
      return
    }
    const previous = existing[column] ?? ''
    if (fillOnlyEmpty && previous.trim()) {
      skippedExisting += 1
      return
    }
    if (previous === note) {
      unchanged += 1
      return
    }
    updates.delete(column)
    updates.set(column, { column, note, previous })
  }

  if (options.orderMode) {
    dataRows.forEach((row, index) => {
      const column = columns[index]
      const note = (row.cells[options.noteIndex] ?? '').trim()
      if (!column) {
        const value = note || row.cells.find((cell) => cell.trim())?.trim() || ''
        if (value) unmatched.push({ line: row.line, value })
        return
      }
      consider(column, note)
    })
  } else {
    for (const row of dataRows) {
      const rawName = normalizeColumnName(row.cells[options.nameIndex] ?? '')
      if (!rawName) continue
      const column = exact.get(rawName) ?? lower.get(rawName.toLowerCase())
      if (!column) {
        unmatched.push({ line: row.line, value: rawName })
        continue
      }
      consider(column, row.cells[options.noteIndex] ?? '')
    }
  }

  return { updates: [...updates.values()], unchanged, skippedExisting, blank, unmatched }
}

/** 文本文件解码：UTF-8 / UTF-16 BOM；UTF-8 解出替换符时按 GB18030 重试（Excel 另存的 CSV） */
export function decodeImportFile(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let text: string
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2))
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(bytes.subarray(2))
  } else {
    text = new TextDecoder('utf-8').decode(bytes)
    if (text.includes('\uFFFD')) {
      try {
        text = new TextDecoder('gb18030').decode(bytes)
      } catch {
        /* 保留 UTF-8 解码结果 */
      }
    }
  }
  return text.replace(/^\uFEFF/, '')
}

export interface TsvConversion {
  text: string
  truncatedRows: boolean
  truncatedCols: boolean
}

/** Excel 工作表（二维数组）转成可粘贴的 TSV 文本；限制行/列上限，防止整本工作簿撑爆输入框 */
export function rowsToTsv(rows: unknown[][]): TsvConversion {
  const truncatedRows = rows.length > NOTE_IMPORT_MAX_ROWS
  const truncatedCols = rows.some((row) => Array.isArray(row) && row.length > NOTE_IMPORT_MAX_COLS)
  const lines: string[] = []
  const clean = (value: unknown) =>
    String(value ?? '')
      .replace(/\t/g, ' ')
      .replace(/\r?\n/g, ' ')
      .trim()
  for (const row of rows.slice(0, NOTE_IMPORT_MAX_ROWS)) {
    const cells = (Array.isArray(row) ? row : []).map(clean).slice(0, NOTE_IMPORT_MAX_COLS)
    while (cells.length && cells[cells.length - 1] === '') cells.pop()
    lines.push(cells.join('\t'))
  }
  return { text: lines.join('\n'), truncatedRows, truncatedCols }
}
