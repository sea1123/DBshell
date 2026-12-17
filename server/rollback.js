/**
 * binlog 自动回滚。
 *
 * 原理：MySQL 的 binlog 在 ROW 格式下记录了每一行的变更前后像。
 * 用官方 mysqlbinlog 把事件解码成可读文本，再按「反向操作」生成 SQL：
 *   INSERT → DELETE
 *   DELETE → INSERT
 *   UPDATE → UPDATE（WHERE 与 SET 对调）
 *
 * 为什么一定要外部进程：MySQL 没有 SQL 接口能读到 ROW 事件里的列值，
 * 只有 mysqlbinlog（或自己解析 binlog 二进制）能拿到。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** 常见安装位置，最后一个兜底由环境变量指定 */
const CANDIDATE_BINARIES = [
  'mysqlbinlog',
  'mysqlbinlog.exe',
  // MariaDB 自带的解码工具与 mysqlbinlog 输出格式兼容
  'mariadb-binlog',
  'mariadb-binlog.exe',
]

const CANDIDATE_DIRS = [
  'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin',
  'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin',
  'C:\\Program Files\\MySQL\\MySQL Server 5.7\\bin',
  'C:\\Program Files (x86)\\MySQL\\MySQL Server 8.0\\bin',
  'D:\\Program Files\\MySQL\\MySQL Server 8.4\\bin',
  'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin',
  '/usr/bin',
  '/usr/local/bin',
  '/usr/local/mysql/bin',
]

let cachedBinary = null

/** 找 mysqlbinlog；找到后缓存 */
export function findMysqlbinlog() {
  if (cachedBinary && fs.existsSync(cachedBinary)) return cachedBinary
  const fromEnv = process.env.DBSHELL_MYSQLBINLOG
  if (fromEnv && fs.existsSync(fromEnv)) {
    cachedBinary = fromEnv
    return cachedBinary
  }
  // PATH 里找
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of [...pathDirs, ...CANDIDATE_DIRS]) {
    for (const name of CANDIDATE_BINARIES) {
      const full = path.join(dir, name)
      try {
        if (fs.existsSync(full)) {
          cachedBinary = full
          return full
        }
      } catch {
        /* 忽略无权限的目录 */
      }
    }
  }
  return null
}

/* ---------------- 事件解析 ---------------- */

/** `#261203  0:18:23` → Date */
function parseEventTime(line) {
  const match = line.match(/^#(\d{2})(\d{2})(\d{2})\s+(\d{1,2}):(\d{2}):(\d{2})/)
  if (!match) return null
  const [, yy, mm, dd, hh, mi, ss] = match
  return new Date(2000 + Number(yy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss))
}

const TABLE_LINE = /^###\s+(INSERT INTO|DELETE FROM|UPDATE)\s+`([^`]+)`\.`([^`]+)`/

/**
 * 解析 mysqlbinlog -v 的输出，返回行级事件列表。
 * 每条：{ op, database, table, when, where: [{index, value}], set: [{index, value}] }
 */
export function parseRowEvents(text) {
  const events = []
  let current = null
  let mode = null
  let lastTime = null

  const flush = () => {
    if (current) {
      // 过滤掉没有有效载荷的半条事件
      if (current.set.length || current.where.length) events.push(current)
      current = null
    }
  }

  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trimEnd()

    if (line.startsWith('#')) {
      const when = parseEventTime(line)
      if (when) lastTime = when
    }

    const tableMatch = line.match(TABLE_LINE)
    if (tableMatch) {
      flush()
      const [, keyword, db, table] = tableMatch
      current = {
        op: keyword === 'INSERT INTO' ? 'insert' : keyword === 'DELETE FROM' ? 'delete' : 'update',
        database: db,
        table,
        when: lastTime,
        where: [],
        set: [],
      }
      mode = null
      continue
    }

    if (!current) continue

    if (/^###\s+WHERE$/.test(line)) {
      mode = 'where'
      continue
    }
    if (/^###\s+SET$/.test(line)) {
      mode = 'set'
      continue
    }

    const valueMatch = line.match(/^###\s+@(\d+)=(.*)$/)
    if (valueMatch && mode) {
      const index = Number(valueMatch[1])
      const value = parseBinlogValue(valueMatch[2])
      const target = mode === 'where' ? current.where : current.set
      target.push({ index, value })
    }
  }
  flush()
  return events
}

/** 把 mysqlbinlog 打印的字面量还原成 JS 值 */
export function parseBinlogValue(raw) {
  let text = String(raw).trim()

  // 去掉行尾的列元信息注释（-v 模式下 IS NULL 之类的内容也在里面）
  const commentAt = text.indexOf('/*')
  let meta = ''
  if (commentAt >= 0) {
    meta = text.slice(commentAt)
    text = text.slice(0, commentAt).trim()
  }
  if (/is_null=1/.test(meta)) return null

  if (text === 'NULL') return null
  if (text.startsWith("'")) {
    // 单引号字符串，内部转义可能是 \' \\ 等
    const body = text.slice(1, text.endsWith("'") ? -1 : undefined)
    return body.replace(/\\(.)/g, (_, ch) => {
      if (ch === 'n') return '\n'
      if (ch === 'r') return '\r'
      if (ch === 't') return '\t'
      if (ch === '0') return '\0'
      return ch
    })
  }
  if (/^0x[0-9a-fA-F]*$/.test(text)) return { hex: text.slice(2).toUpperCase() }
  if (/^-?\d+$/.test(text)) return Number(text)
  if (/^-?\d+\.\d+$/.test(text)) return text // DECIMAL 用字符串保住精度
  return text
}

/* ---------------- 净变化计算（核心） ---------------- */

/**
 * 逐条逆向会产生重复语句：同一行在窗口里被「插入后删除」「改了三次」时，
 * 逐条反转既啰嗦又容易主键冲突。
 *
 * 正确语义是「回到窗口开始前的状态」，所以按主键把事件归组，
 * 求出每行的「初始像」和「最终像」，再生成一次性的反向操作：
 *
 *   无 → 有     ⇒ DELETE
 *   有 → 无     ⇒ INSERT
 *   有 A → 有 B ⇒ UPDATE B 定位、写回 A
 *   无 → 无     ⇒ 什么都不用做（跳过）
 */
export function planRollback(events, resolver) {
  const { columnNamesOf, primaryKeysOf } = resolver
  const groups = new Map()
  const order = []
  const warnings = []

  for (const event of events) {
    const columns = columnNamesOf(event.table)
    if (!columns.length) {
      warnings.push(`表 ${event.table} 已经不存在，跳过它的 ${event.op} 回滚`)
      continue
    }
    const primaryKeys = primaryKeysOf(event.table)
    if (!primaryKeys.length) {
      warnings.push(`表 ${event.table} 没有主键，无法精确合并，按事件逐条回滚并加 LIMIT 1`)
    }

    const nameOf = (index) => columns[index - 1]
    const imageOf = (pairs) => {
      const object = {}
      for (const pair of pairs) {
        const name = nameOf(pair.index)
        if (name) object[name] = pair.value
      }
      return object
    }

    const before = event.op === 'insert' ? null : imageOf(event.where)
    const after = event.op === 'delete' ? null : imageOf(event.set)

    // 定位用的主键：优先用主键列，没有主键就退化成整行
    const keySource = after || before || {}
    const keyColumns = primaryKeys.length ? primaryKeys : Object.keys(keySource)
    const key = keyColumns.map((column) => `${column}=${JSON.stringify(keySource[column])}`).join('|')
    const groupKey = `${event.database}.${event.table}#${key}`

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        database: event.database,
        table: event.table,
        columns,
        primaryKeys,
        initial: before,
        final: after,
        when: event.when,
      })
      order.push(groupKey)
    } else {
      const group = groups.get(groupKey)
      // initial 只在第一次出现时确定（后面的 before 是中间态）
      if (group.initial === undefined) group.initial = before
      group.final = after
    }
  }

  const statements = []
  for (const groupKey of order) {
    const group = groups.get(groupKey)
    const { database, table, primaryKeys, initial, final } = group
    const target = ref(database, table)

    // 窗口内先插后删：净变化为零
    if (initial === null && final === null) continue

    // 无 → 有：反向删除
    if (initial === null && final) {
      const keys = primaryKeys.length ? primaryKeys : Object.keys(final)
      const conditions = keys
        .map((column) =>
          final[column] === null || final[column] === undefined
            ? `${quoteIdent(column)} IS NULL`
            : `${quoteIdent(column)} = ${quoteString(final[column])}`,
        )
        .join(' AND ')
      const guard = primaryKeys.length ? '' : ' LIMIT 1'
      statements.push({
        op: 'delete',
        sql: `DELETE FROM ${target} WHERE ${conditions}${guard};`,
        table,
        database,
        when: group.when,
        effect: '撤销新增',
      })
      continue
    }

    // 有 → 无：反向插回
    if (initial && final === null) {
      const columns = Object.keys(initial)
      statements.push({
        op: 'insert',
        sql:
          `INSERT INTO ${target} (${columns.map(quoteIdent).join(', ')}) VALUES ` +
          `(${columns.map((column) => quoteString(initial[column])).join(', ')});`,
        table,
        database,
        when: group.when,
        effect: '找回删除',
      })
      continue
    }

    // 有 → 有：只写回真正变化的列
    if (initial && final) {
      const changed = Object.keys(initial).filter(
        (column) => JSON.stringify(initial[column]) !== JSON.stringify(final[column]),
      )
      if (!changed.length) continue
      const keys = primaryKeys.length ? primaryKeys : Object.keys(final)
      const conditions = keys
        .map((column) =>
          final[column] === null || final[column] === undefined
            ? `${quoteIdent(column)} IS NULL`
            : `${quoteIdent(column)} = ${quoteString(final[column])}`,
        )
        .join(' AND ')
      const guard = primaryKeys.length ? '' : ' LIMIT 1'
      statements.push({
        op: 'update',
        sql:
          `UPDATE ${target} SET ${changed.map((column) => `${quoteIdent(column)} = ${quoteString(initial[column])}`).join(', ')} ` +
          `WHERE ${conditions}${guard};`,
        table,
        database,
        when: group.when,
        effect: '还原修改',
      })
    }
  }

  return { statements, warnings: [...new Set(warnings)] }
}

/* ---------------- SQL 生成 ---------------- */

function quoteIdent(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

function quoteString(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'object' && value.hex !== undefined) return `X'${value.hex}'`
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
}

function ref(database, table) {
  return `${quoteIdent(database)}.${quoteIdent(table)}`
}

/**
 * 生成回滚语句。
 * values: Map<columnIndex, value>（由调用方按 @N 序号映射成列名）
 */
export function buildRollbackStatement(event, columnNames, primaryKeys, database, table) {
  const nameOf = (index) => columnNames[index - 1]
  const valueOf = (pairs) => {
    const object = {}
    for (const pair of pairs) {
      const name = nameOf(pair.index)
      if (name) object[name] = pair.value
    }
    return object
  }

  const target = ref(database, table)

  if (event.op === 'insert') {
    // 反向：删掉这条新插入的行
    const values = valueOf(event.set)
    const keys = primaryKeys.length ? primaryKeys : Object.keys(values)
    if (!keys.length) return null
    const conditions = keys
      .map((key) => (values[key] === null || values[key] === undefined
        ? `${quoteIdent(key)} IS NULL`
        : `${quoteIdent(key)} = ${quoteString(values[key])}`))
      .join(' AND ')
    // 没有主键时用 LIMIT 1 兜底，避免误删多行
    const guard = primaryKeys.length ? '' : ' LIMIT 1'
    return {
      op: 'delete',
      sql: `DELETE FROM ${target} WHERE ${conditions}${guard};`,
      table,
      database,
      when: event.when,
    }
  }

  if (event.op === 'delete') {
    // 反向：把这行插回去
    const values = valueOf(event.where)
    const columns = Object.keys(values)
    if (!columns.length) return null
    return {
      op: 'insert',
      sql:
        `INSERT INTO ${target} (${columns.map(quoteIdent).join(', ')}) VALUES ` +
        `(${columns.map((column) => quoteString(values[column])).join(', ')});`,
      table,
      database,
      when: event.when,
    }
  }

  // UPDATE：WHERE 里的旧值 → 写回；SET 里的新值 → 作为定位条件
  const after = valueOf(event.set)
  const before = valueOf(event.where)
  const keys = primaryKeys.length ? primaryKeys : Object.keys(after)
  if (!keys.length) return null

  const sets = Object.keys(before)
    // 只回写真正变了的列，未变化的列不动（否则回滚语句又长又吓人）
    .filter((column) => JSON.stringify(before[column]) !== JSON.stringify(after[column]))
    .map((column) => `${quoteIdent(column)} = ${quoteString(before[column])}`)
  if (!sets.length) return null

  const conditions = keys
    .map((key) => (after[key] === null || after[key] === undefined
      ? `${quoteIdent(key)} IS NULL`
      : `${quoteIdent(key)} = ${quoteString(after[key])}`))
    .join(' AND ')

  const guard = primaryKeys.length ? '' : ' LIMIT 1'
  return {
    op: 'update',
    sql: `UPDATE ${target} SET ${sets.join(', ')} WHERE ${conditions}${guard};`,
    table,
    database,
    when: event.when,
  }
}

/* ---------------- 调用 mysqlbinlog ---------------- */

export function runMysqlbinlog(binary, args, { timeoutMs = 120000, maxBytes = 24 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          if (error.killed) {
            reject(new Error(`mysqlbinlog 执行超时（${Math.round(timeoutMs / 1000)}s）`))
            return
          }
          const detail = String(stderr || error.message || '').trim()
          reject(new Error(`mysqlbinlog 执行失败：${detail || error.code || '未知错误'}`))
          return
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

/** 时间转 mysqlbinlog 需要的 `YYYY-MM-DD HH:MM:SS` */
export function toBinlogDatetime(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const pad = (number) => String(number).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}