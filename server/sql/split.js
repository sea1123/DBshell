/**
 * 按分隔符拆分 SQL 脚本，忽略字符串、标识符、注释、PostgreSQL 的 $tag$ 块与 MySQL 的 # 注释。
 * 支持 MySQL 的 DELIMITER 指令（写存储过程/触发器时必须有），这样 Navicat 里的脚本能直接粘过来。
 * 自己拆的好处：能给出「逐条语句的结果与耗时」，也不会踩到驱动里多语句返回值的形态歧义。
 */
export function splitSql(input, dialect = 'mysql') {
  const text = String(input ?? '')
  const isPostgres = dialect === 'postgres'
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(dialect)
  const statements = []
  let buf = ''
  let i = 0
  let delimiter = ';'
  const n = text.length

  const flush = () => {
    const sql = buf.trim()
    if (sql && !isBlankSql(sql, dialect)) statements.push(sql)
    buf = ''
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
          // 整行丢弃，不进入语句内容
          let cursor = text.indexOf('\n', i)
          if (cursor < 0) cursor = n
          i = cursor + 1
          buf = buf.replace(/[ \t]*$/, '')
          delimiter = match[1]
          continue
        }
      }
    }

    // 行注释：--
    if (ch === '-' && next === '-') {
      while (i < n && text[i] !== '\n') buf += text[i++]
      continue
    }

    // MySQL 的 # 行注释（PostgreSQL 里 # 是运算符，不能当注释）
    if (ch === '#' && isMysql) {
      while (i < n && text[i] !== '\n') buf += text[i++]
      continue
    }

    // 块注释：/* ... */（含 MySQL 的 /*! ... */ 可执行注释，原样保留）
    if (ch === '/' && next === '*') {
      const start = i
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      buf += text.slice(start, i)
      continue
    }

    // 引号：' " `（反引号仅 MySQL 当标识符）
    if (ch === "'" || ch === '"' || (ch === '`' && !isPostgres)) {
      const quote = ch
      buf += ch
      i++
      while (i < n) {
        const cur = text[i]
        if (cur === '\\' && !isPostgres) {
          buf += text.slice(i, i + 2)
          i += 2
          continue
        }
        if (cur === quote) {
          if (text[i + 1] === quote) { // 连写两个引号 = 转义
            buf += cur + cur
            i += 2
            continue
          }
          buf += cur
          i++
          break
        }
        buf += cur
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
        const stop = end < 0 ? n : end + delim.length
        buf += text.slice(i, stop)
        i = stop
        continue
      }
    }

    // 语句结束：可能是分号，也可能是 DELIMITER 指定的自定义分隔符
    const isDelimiter = delimiter.length === 1 ? ch === delimiter : text.startsWith(delimiter, i)
    if (isDelimiter) {
      flush()
      i += delimiter.length
      continue
    }

    buf += ch
    i++
  }

  flush()
  return statements
}

/** 去掉注释与空白后是否为空 */
export function isBlankSql(sql, dialect = 'mysql') {
  const text = String(sql ?? '')
  const isPostgres = dialect === 'postgres'
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(dialect)
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '-' && next === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (ch === '#' && isMysql) { while (i < n && text[i] !== '\n') i++; continue }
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
        if (cur === '\\' && !isPostgres) { out += text.slice(i, i + 2); i += 2; continue }
        if (cur === quote) {
          if (text[i + 1] === quote) { out += cur + cur; i += 2; continue }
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
