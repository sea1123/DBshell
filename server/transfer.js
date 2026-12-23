import zlib from 'node:zlib'

/**
 * 导出/导入的格式层。
 *
 * 导出做成「流式写入器」：process 一行写一行，不会因为表大就把结果全放内存。
 * 例外是 xlsx —— 它本质是一个 zip，只能整份生成，所以有行数上限。
 */

const FORMATS = {
  csv: { ext: 'csv', mime: 'text/csv; charset=utf-8', label: 'CSV 文件' },
  txt: { ext: 'txt', mime: 'text/plain; charset=utf-8', label: '文本文件（制表符分隔）' },
  sql: { ext: 'sql', mime: 'application/sql; charset=utf-8', label: 'SQL 脚本文件' },
  json: { ext: 'json', mime: 'application/json; charset=utf-8', label: 'JSON 文件' },
  xml: { ext: 'xml', mime: 'application/xml; charset=utf-8', label: 'XML 文件' },
  html: { ext: 'html', mime: 'text/html; charset=utf-8', label: 'HTML 文件' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel 文件' },
}

export const EXPORT_FORMATS = Object.entries(FORMATS).map(([value, meta]) => ({ value, ...meta }))

export function formatMeta(format) {
  return FORMATS[format] || FORMATS.csv
}

export function safeFileName(name) {
  return String(name || 'export').replace(/[\\/:*?"<>|]/g, '_')
}

function stamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export function exportFileName(table, format) {
  return `${safeFileName(table)}_${stamp()}.${formatMeta(format).ext}`
}

/* ---------------- 单元格取值 ---------------- */

function isNull(value) {
  return value === null || value === undefined
}

function text(value) {
  if (isNull(value)) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** CSV 字段转义：含分隔符/引号/换行就加引号 */
function csvCell(value, delimiter) {
  const raw = text(value)
  if (raw === '') return isNull(value) ? '' : '""'
  if (raw.includes(delimiter) || raw.includes('"') || raw.includes('\n') || raw.includes('\r')) {
    return `"${raw.replace(/"/g, '""')}"`
  }
  return raw
}

function xmlEscape(value) {
  return text(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function htmlEscape(value) {
  return xmlEscape(value)
}

function sqlLiteral(value) {
  if (isNull(value)) return 'NULL'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'object') return `'${JSON.stringify(value).replace(/'/g, "''")}'`
  return `'${String(value).replace(/'/g, "''")}'`
}

/* ---------------- xlsx（最小实现） ---------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c
  }
  return table
})()

function crc32(buffer) {
  let crc = -1
  for (let i = 0; i < buffer.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

/** 只存储不压缩的 zip —— Excel / WPS 都能正常打开 */
function zip(files) {
  const chunks = []
  const central = []
  let offset = 0
  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()

  for (const file of files) {
    const nameBuffer = Buffer.from(file.name, 'utf8')
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8')
    const checksum = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    local.writeUInt16LE(0, 28)

    chunks.push(local, nameBuffer, data)

    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(0x0800, 8)
    dir.writeUInt16LE(0, 10)
    dir.writeUInt16LE(dosTime, 12)
    dir.writeUInt16LE(dosDate, 14)
    dir.writeUInt32LE(checksum, 16)
    dir.writeUInt32LE(data.length, 20)
    dir.writeUInt32LE(data.length, 24)
    dir.writeUInt16LE(nameBuffer.length, 28)
    dir.writeUInt32LE(offset, 42)
    central.push(dir, nameBuffer)

    offset += local.length + nameBuffer.length + data.length
  }

  const centralBuffer = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...chunks, centralBuffer, end])
}

function colLetter(index) {
  let letter = ''
  let n = index + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    letter = String.fromCharCode(65 + rem) + letter
    n = Math.floor((n - 1) / 26)
  }
  return letter
}

function xlsxCell(ref, value) {
  if (isNull(value)) return `<c r="${ref}"/>`
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`
}

function buildXlsx(columns, rows) {
  const header = `<row r="1">${columns.map((name, i) => xlsxCell(`${colLetter(i)}1`, name)).join('')}</row>`
  const body = rows
    .map((row, rowIndex) => {
      const r = rowIndex + 2
      const cells = row.map((value, i) => xlsxCell(`${colLetter(i)}${r}`, value)).join('')
      return `<row r="${r}">${cells}</row>`
    })
    .join('')

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${header}${body}</sheetData></worksheet>`

  return zip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ])
}

/* ---------------- 写入器 ---------------- */

const XLSX_ROW_LIMIT = 100000
const SQL_INSERT_BATCH = 500
const SQL_INSERT_BATCH_BYTES = 2 * 1024 * 1024

function supportsMultiRowInsert(dialect) {
  return ['mysql', 'mariadb', 'tidb', 'postgres', 'mssql', 'sqlite'].includes(
    String(dialect || '').toLowerCase(),
  )
}

export function createWriter(format, { table, tableRef: givenTableRef, columns, dialect = 'mysql', insertBatchSize = SQL_INSERT_BATCH }) {
  const meta = formatMeta(format)
  const names = columns.map((column) => column.name)
  const state = { rows: 0, first: true }
  // 表名 / 列清单每行都重新拼一遍太浪费了；整份文件里它们是不变的
  const tableRef = givenTableRef || quoteSqlIdent(table, dialect)
  const columnList = names.map((name) => quoteSqlIdent(name, dialect)).join(', ')
  const insertHead = `INSERT INTO ${tableRef} (${columnList}) VALUES `
  const multiRow = supportsMultiRowInsert(dialect)
  const batchSize =
    Number.isInteger(insertBatchSize) && insertBatchSize > 0
      ? Math.min(insertBatchSize, 10000)
      : SQL_INSERT_BATCH

  function row(values) {
    state.rows += 1
    switch (format) {
      case 'csv':
      case 'txt': {
        const delimiter = format === 'txt' ? '\t' : ','
        return `${values.map((value) => csvCell(value, delimiter)).join(delimiter)}\r\n`
      }
      case 'sql': {
        const literal = values.map((value) => sqlLiteral(value)).join(', ')
        return `${insertHead}(${literal});\n`
      }
      case 'json': {
        const object = {}
        names.forEach((name, index) => {
          object[name] = values[index] ?? null
        })
        const line = `${state.first ? '' : ',\n'}${JSON.stringify(object)}`
        state.first = false
        return line
      }
      case 'xml': {
        const cells = names
          .map((name, index) => `<col name="${xmlEscape(name)}">${xmlEscape(values[index])}</col>`)
          .join('')
        return `<row>${cells}</row>\n`
      }
      case 'html': {
        const cells = values
          .map((value) => `<td>${isNull(value) ? '<i style="color:#999">NULL</i>' : htmlEscape(value)}</td>`)
          .join('')
        return `<tr>${cells}</tr>\n`
      }
      case 'xlsx':
        writer.__rows.push(values)
        return ''
      default:
        return ''
    }
  }

  /** 一批行：SQL 且方言支持时合并成一条多行 INSERT，其余格式/方言退化为逐行拼接 */
  function rows(valuesList) {
    const list = Array.isArray(valuesList) ? valuesList : []
    if (format !== 'sql' || !multiRow) {
      let out = ''
      for (const values of list) out += row(values)
      return out
    }
    let out = ''
    let groups = []
    let groupChars = 0
    const flush = () => {
      if (!groups.length) return
      out += `${insertHead}${groups.join(', ')};\n`
      groups = []
      groupChars = 0
    }
    for (const values of list) {
      const group = `(${values.map((value) => sqlLiteral(value)).join(', ')})`
      // 大字段（TEXT / BLOB）时按字符数兜底，别让一条 INSERT 超过 max_allowed_packet
      if (groups.length && (groups.length >= batchSize || groupChars + group.length > SQL_INSERT_BATCH_BYTES)) {
        flush()
      }
      groups.push(group)
      groupChars += group.length
      state.rows += 1
    }
    flush()
    return out
  }

  const writer = {
    mime: meta.mime,
    ext: meta.ext,
    /** xlsx 只能整份生成，用内存换格式完整性 */
    buffered: format === 'xlsx',
    start() {
      switch (format) {
        case 'csv':
        case 'txt': {
          const delimiter = format === 'txt' ? '\t' : ','
          return `${names.map((name) => csvCell(name, delimiter)).join(delimiter)}\r\n`
        }
        case 'json':
          return '[\n'
        case 'xml':
          return `<?xml version="1.0" encoding="UTF-8"?>\n<rows table="${xmlEscape(table)}">\n`
        case 'html':
          return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${htmlEscape(table)}</title><style>body{font-family:system-ui,sans-serif;font-size:13px}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:4px 8px;text-align:left}th{background:#f2f5fa}</style></head><body><table><thead><tr>${names
            .map((name) => `<th>${htmlEscape(name)}</th>`)
            .join('')}</tr></thead><tbody>\n`
        default:
          return ''
      }
    },
    /** 返回要写出的字符串（xlsx 返回空，最后统一打包） */
    row,
    /** 一批行合并写出（SQL 会拼成多行 INSERT） */
    rows,
    end() {
      switch (format) {
        case 'json':
          return '\n]\n'
        case 'xml':
          return '</rows>\n'
        case 'html':
          return '</tbody></table></body></html>\n'
        case 'xlsx':
          return buildXlsx(names, writer.__rows)
        default:
          return ''
      }
    },
    __rows: [],
  }

  return writer
}

/** 按 SQL 方言给标识符加引号（convert.js 还要用它拼「模式.表名」 */
export function quoteSqlIdent(name, dialect) {
  const text = String(name)
  if (dialect === 'mssql') return `[${text.replace(/]/g, ']]')}]`
  if (['postgres', 'oracle', 'dameng', 'sqlite'].includes(dialect)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return `\`${text.replace(/`/g, '``')}\``
}

export function xlsxRowLimit() {
  return XLSX_ROW_LIMIT
}

/* ---------------- 导入解析 ---------------- */

/** RFC4180 风格的 CSV 解析，支持引号、转义与自定义分隔符 */
export function parseCsv(content, { delimiter = ',', hasHeader = true } = {}) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const textValue = String(content).replace(/^\uFEFF/, '')

  for (let i = 0; i < textValue.length; i += 1) {
    const char = textValue[i]

    if (quoted) {
      if (char === '"') {
        if (textValue[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }

    if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (char === '\r') {
      // 忽略，等 \n 或结尾
    } else {
      cell += char
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }

  // 去掉完全空白的行
  const cleaned = rows.filter((item) => item.length > 1 || (item[0] ?? '').trim() !== '')
  if (!cleaned.length) return { columns: [], rows: [] }

  if (!hasHeader) {
    return { columns: cleaned[0].map((_, index) => `col_${index + 1}`), rows: cleaned }
  }
  const header = cleaned[0].map((name, index) => (name || '').trim() || `col_${index + 1}`)
  return { columns: header, rows: cleaned.slice(1) }
}

export function parseJson(content) {
  const parsed = JSON.parse(String(content))
  const list = Array.isArray(parsed) ? parsed : parsed?.rows
  if (!Array.isArray(list)) throw new Error('JSON 需要是对象数组，或者带 rows 数组的对象')
  const columns = []
  for (const item of list) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const key of Object.keys(item)) if (!columns.includes(key)) columns.push(key)
    }
  }
  if (!columns.length) throw new Error('JSON 里没有可导入的字段')
  return { columns, rows: list.map((item) => columns.map((key) => item?.[key] ?? null)) }
}
