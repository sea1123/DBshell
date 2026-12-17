import fs from 'node:fs'
import { isBlankSql } from './split.js'
import { statementInContentMode } from './content.js'

/**
 * 按行喂 SQL 的增量拆分器。
 *
 * 只用于「按结构/数据筛选大 SQL 文件」——不会像 splitSql 那样把整个文件读成字符串。
 * 逐行驱动（line 保留换行符），状态（引号、注释、DELIMITER、$tag$）跨行保留。
 * 产出两类事件：
 *   - { type: 'delimiter', text }         原样的 DELIMITER 指令行（换分隔符时必须保留）
 *   - { type: 'statement', sql, delimiter } 一条完整语句（已去掉首尾空白；delimiter 是结束它的分隔符）
 */
export function createSqlLineSplitter(dialect = 'mysql') {
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(String(dialect || '').toLowerCase())
  const isPostgres = String(dialect || '').toLowerCase() === 'postgres'

  let mode = 'normal' // normal | block | dollar | single | double | backtick
  let delimiter = ';'
  let dollarDelim = ''
  let buf = ''
  let firstLine = true

  const flush = (events) => {
    const sql = buf.trim()
    buf = ''
    if (sql && !isBlankSql(sql, dialect)) {
      events.push({ type: 'statement', sql, delimiter })
    }
  }

  return {
    push(line) {
      const events = []
      let text = String(line ?? '')
      if (firstLine) {
        firstLine = false
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      }

      // DELIMITER 指令只出现在 MySQL 系、且只在正常状态的行首
      if (isMysql && mode === 'normal') {
        const match = /^[ \t]*[Dd][Ee][Ll][Ii][Mm][Ii][Tt][Ee][Rr][ \t]+(\S+)/.exec(text)
        if (match) {
          buf = buf.replace(/[ \t]*$/, '')
          delimiter = match[1]
          events.push({ type: 'delimiter', text })
          return events
        }
      }

      let i = 0
      const n = text.length
      while (i < n) {
        if (mode === 'block') {
          const end = text.indexOf('*/', i)
          if (end < 0) {
            buf += text.slice(i)
            i = n
            break
          }
          buf += text.slice(i, end + 2)
          i = end + 2
          mode = 'normal'
          continue
        }
        if (mode === 'dollar') {
          const end = text.indexOf(dollarDelim, i)
          if (end < 0) {
            buf += text.slice(i)
            i = n
            break
          }
          buf += text.slice(i, end + dollarDelim.length)
          i = end + dollarDelim.length
          mode = 'normal'
          continue
        }
        if (mode === 'single' || mode === 'double' || mode === 'backtick') {
          const quote = mode === 'single' ? "'" : mode === 'double' ? '"' : '`'
          let closed = false
          while (i < n) {
            const ch = text[i]
            if (!isPostgres && ch === '\\') {
              buf += text.slice(i, i + 2)
              i += 2
              continue
            }
            if (ch === quote) {
              if (text[i + 1] === quote) {
                buf += quote + quote
                i += 2
                continue
              }
              buf += quote
              i += 1
              mode = 'normal'
              closed = true
              break
            }
            buf += ch
            i += 1
          }
          if (!closed) break
          continue
        }

        const ch = text[i]
        const next = text[i + 1]

        if (ch === '-' && next === '-') {
          buf += text.slice(i)
          i = n
          break
        }
        if (isMysql && ch === '#') {
          buf += text.slice(i)
          i = n
          break
        }
        if (ch === '/' && next === '*') {
          buf += '/*'
          i += 2
          mode = 'block'
          continue
        }
        if (ch === "'" || ch === '"' || (ch === '`' && !isPostgres)) {
          buf += ch
          i += 1
          mode = ch === "'" ? 'single' : ch === '"' ? 'double' : 'backtick'
          continue
        }
        if (isPostgres && ch === '$') {
          const match = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(text.slice(i))
          if (match) {
            buf += match[0]
            i += match[0].length
            dollarDelim = match[0]
            mode = 'dollar'
            continue
          }
          buf += ch
          i += 1
          continue
        }

        const atDelimiter =
          delimiter.length === 1 ? ch === delimiter : text.startsWith(delimiter, i)
        if (atDelimiter) {
          flush(events)
          i += delimiter.length
          continue
        }
        buf += ch
        i += 1
      }
      return events
    },

    end() {
      const events = []
      flush(events)
      return events
    },
  }
}

/**
 * 把 sourcePath 里符合 contentMode 的语句写到 destPath（给本机 mysql 客户端用）。
 * 结构/数据模式都会保留 DELIMITER 指令与会话语句。
 *
 * @returns {{matched:number, skipped:number, bytes:number}}
 */
export async function filterSqlFile({ sourcePath, destPath, dialect = 'mysql', contentMode = 'all' }) {
  const splitter = createSqlLineSplitter(dialect)
  const fd = fs.openSync(destPath, 'w')
  let pending = ''
  let matched = 0
  let skipped = 0

  const flushOut = () => {
    if (!pending) return
    fs.writeSync(fd, pending)
    pending = ''
  }
  const handle = (event) => {
    if (event.type === 'delimiter') {
      pending += event.text.endsWith('\n') ? event.text : `${event.text}\n`
    } else if (event.type === 'statement') {
      if (statementInContentMode(event.sql, contentMode, dialect)) {
        matched += 1
        // 分隔符另起一行：语句末尾如果是 -- 行注释，不会把分隔符注释掉
        pending += `${event.sql}\n${event.delimiter}\n`
      } else {
        skipped += 1
      }
    }
    if (pending.length >= 64 * 1024) flushOut()
  }

  try {
    const stream = fs.createReadStream(sourcePath, { encoding: 'utf8' })
    let rest = ''
    for await (const chunk of stream) {
      rest += chunk
      let index = rest.indexOf('\n')
      while (index >= 0) {
        const line = rest.slice(0, index + 1)
        rest = rest.slice(index + 1)
        for (const event of splitter.push(line)) handle(event)
        index = rest.indexOf('\n')
      }
    }
    if (rest) {
      for (const event of splitter.push(rest)) handle(event)
    }
    for (const event of splitter.end()) handle(event)
    flushOut()
  } catch (err) {
    flushOut()
    fs.closeSync(fd)
    try {
      fs.rmSync(destPath, { force: true })
    } catch {
      /* 忽略 */
    }
    throw err
  }
  fs.closeSync(fd)
  return { matched, skipped, bytes: fs.statSync(destPath).size }
}
