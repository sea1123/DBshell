/**
 * 前端版的 SQL 语句切分（带字符下标）。
 *
 * 规则和服务端 `server/sql/split.js` 保持一致：忽略字符串、标识符、注释、
 * PostgreSQL 的 $tag$ 块与 MySQL 的 `#` 注释，支持 MySQL 的 `DELIMITER` 指令。
 * 编辑器用它来判断「光标在哪条语句里」，鼠标点进一条语句时选中整条，
 * Ctrl+Enter / 运行按钮只执行这一条。
 */
export interface SqlStatementRange {
  /** 语句在原文里的起点（不含前后空白） */
  from: number
  /** 语句在原文里的终点（包含结尾分隔符） */
  to: number
  text: string
}

export function splitSqlRanges(input: string, dialect = 'mysql'): SqlStatementRange[] {
  const text = String(input ?? '')
  const isPostgres = dialect === 'postgres'
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(dialect)
  const ranges: SqlStatementRange[] = []
  let i = 0
  let delimiter = ';'
  let segStart = 0
  const n = text.length

  const flushRange = (end: number) => {
    let from = segStart
    let to = end
    while (from < to && /\s/.test(text[from])) from++
    while (to > from && /\s/.test(text[to - 1])) to--
    if (from < to && !isBlankSql(text.slice(from, to), dialect)) {
      ranges.push({ from, to, text: text.slice(from, to) })
    }
  }

  while (i < n) {
    const ch = text[i]
    const next = text[i + 1]

    // DELIMITER 指令：只有 MySQL 有，且只出现在行首
    if (isMysql && (ch === 'D' || ch === 'd')) {
      const lineBegin = text.lastIndexOf('\n', i - 1) + 1
      if (/^[ \t]*$/.test(text.slice(lineBegin, i))) {
        const match = /^[Dd][Ee][Ll][Ii][Mm][Ii][Tt][Ee][Rr][ \t]+([^\s]+)/.exec(text.slice(i, i + 80))
        if (match) {
          // 整行跳过；但范围起点仍留在上一条语句结束处，选中这条语句时会连
          // `DELIMITER ;;` 一起带上，服务端 server/sql/split.js 能正确处理。
          let cursor = text.indexOf('\n', i)
          if (cursor < 0) cursor = n
          i = cursor + 1
          delimiter = match[1]
          continue
        }
      }
    }

    // 行注释：--
    if (ch === '-' && next === '-') {
      while (i < n && text[i] !== '\n') i++
      continue
    }

    // MySQL 的 # 行注释（PostgreSQL 里 # 是运算符，不能当注释）
    if (ch === '#' && isMysql) {
      while (i < n && text[i] !== '\n') i++
      continue
    }

    // 块注释：/* ... */（含 MySQL 的 /*! ... */ 可执行注释）
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      continue
    }

    // 引号：' " `（反引号仅 MySQL 当标识符）
    if (ch === "'" || ch === '"' || (ch === '`' && !isPostgres)) {
      const quote = ch
      i++
      while (i < n) {
        const cur = text[i]
        if (cur === '\\' && !isPostgres) {
          i += 2
          continue
        }
        if (cur === quote) {
          if (text[i + 1] === quote) {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }

    // PostgreSQL 美元引用：$$ ... $$ / $tag$ ... $tag$
    if (ch === '$' && isPostgres) {
      const match = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(text.slice(i))
      if (match) {
        const delim = match[0]
        const end = text.indexOf(delim, i + delim.length)
        i = end < 0 ? n : end + delim.length
        continue
      }
    }

    // 语句结束：分号或 DELIMITER 指定的自定义分隔符
    const isDelimiter = delimiter.length === 1 ? ch === delimiter : text.startsWith(delimiter, i)
    if (isDelimiter) {
      const end = i + delimiter.length
      flushRange(end)
      i = end
      segStart = end
      continue
    }

    i++
  }

  flushRange(n)
  return ranges
}

/**
 * 取光标所在的那条语句。光标落在两条语句之间的空白里时，归到前一条语句；
 * 在第一条语句之前的空白里时归到第一条。
 */
export function statementRangeAt(input: string, pos: number, dialect = 'mysql'): SqlStatementRange | null {
  const text = String(input ?? '')
  const ranges = splitSqlRanges(text, dialect)
  if (!ranges.length) return null
  const at = Math.max(0, Math.min(text.length, pos))
  let previous: SqlStatementRange | null = null
  for (const range of ranges) {
    if (at < range.from) return previous ?? range
    if (at <= range.to) return range
    previous = range
  }
  return previous
}

/** 去掉注释与空白后是否为空（与服务端 isBlankSql 一致） */
export function isBlankSql(sql: string, dialect = 'mysql'): boolean {
  const text = String(sql ?? '')
  const isPostgres = dialect === 'postgres'
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(dialect)
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '-' && next === '-') {
      while (i < n && text[i] !== '\n') i++
      continue
    }
    if (ch === '#' && isMysql) {
      while (i < n && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      // MySQL 的 /*! ... */ 是可执行注释，不能被当成空白丢掉
      if (isMysql && text[i + 2] === '!') return false
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      continue
    }
    if (ch === "'" || ch === '"' || (ch === '`' && !isPostgres)) {
      const quote = ch
      out += ch
      i++
      while (i < n) {
        const cur = text[i]
        if (cur === '\\' && !isPostgres) {
          out += text.slice(i, i + 2)
          i += 2
          continue
        }
        if (cur === quote) {
          if (text[i + 1] === quote) {
            out += cur + cur
            i += 2
            continue
          }
          out += cur
          i++
          break
        }
        out += cur
        i++
      }
      continue
    }
    out += ch
    i++
  }
  return out.trim().length === 0
}
