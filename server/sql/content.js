/**
 * SQL 脚本的「内容类型」：表结构 / 数据 / 两者。
 *
 * 导入时按语句分类筛选；导出时由 dump / 单表导出按同一个模式决定写什么。
 * 分类规则：
 *   - 数据（data）：INSERT / REPLACE / UPDATE / DELETE / MERGE / LOAD / COPY / TRUNCATE / CALL
 *   - 结构（schema）：CREATE / ALTER / DROP / RENAME / COMMENT / GRANT / REVOKE / DECLARE
 *     （Oracle / 达梦 的 BEGIN ... EXECUTE IMMEDIATE ... END 匿名块视为结构）
 *   - 会话 / 其他（context）：SET / USE / BEGIN / COMMIT / LOCK / SELECT / PRAGMA / SHOW ...
 *     这些在「只结构」和「只数据」两种模式下都保留，否则脚本里的库选择、字符集、外键开关会丢。
 *
 * MySQL 的 /*!40101 ... *\/ 可执行注释会被拆开看里面的关键字（mysqldump 大量用这种写法）。
 */

export const CONTENT_MODES = ['all', 'schema', 'data']

export function normalizeContentMode(value, fallback = 'all') {
  const mode = String(value == null ? '' : value).trim().toLowerCase()
  if (!mode || mode === 'all' || mode === 'both') return 'all'
  if (mode === 'schema' || mode === 'structure' || mode === 'table') return 'schema'
  if (mode === 'data' || mode === 'rows') return 'data'
  return CONTENT_MODES.includes(mode) ? mode : fallback
}

export function contentModeLabel(mode) {
  const normalized = normalizeContentMode(mode)
  if (normalized === 'schema') return '只表结构'
  if (normalized === 'data') return '只数据'
  return '表结构+数据'
}

function isMysqlDialect(dialect) {
  return ['mysql', 'mariadb', 'tidb'].includes(String(dialect || '').toLowerCase())
}

/**
 * 去掉前导空白 / 注释，取前几个关键字。
 * 可执行注释 /*!50001 CREATE ... *\/ 会把里面的内容当代码继续扫描。
 */
function leadingKeywords(sql, dialect, depth = 0) {
  if (depth > 4) return []
  const text = String(sql ?? '')
  const n = text.length
  let i = 0

  for (;;) {
    while (i < n && /\s/.test(text[i])) i += 1
    if (i >= n) return []
    if (text[i] === '-' && text[i + 1] === '-') {
      while (i < n && text[i] !== '\n') i += 1
      continue
    }
    if (text[i] === '#' && isMysqlDialect(dialect)) {
      while (i < n && text[i] !== '\n') i += 1
      continue
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      if (text[i + 2] === '!') {
        // MySQL 可执行注释：跳过 /*! 与版本号，把它当作普通 SQL 继续找关键字
        let j = i + 3
        while (j < n && /\d/.test(text[j])) j += 1
        return leadingKeywords(text.slice(j), dialect, depth + 1)
      }
      const end = text.indexOf('*/', i + 2)
      if (end < 0) return []
      i = end + 2
      continue
    }
    break
  }

  const tail = text.slice(i, i + 160)
  const words = tail.match(/[A-Za-z_]+/g) || []
  return words.slice(0, 4).map((word) => word.toUpperCase())
}

const DATA_KEYWORDS = new Set([
  'INSERT', 'REPLACE', 'UPDATE', 'DELETE', 'MERGE', 'LOAD', 'COPY', 'TRUNCATE', 'CALL',
])
const SCHEMA_KEYWORDS = new Set([
  'CREATE', 'ALTER', 'DROP', 'RENAME', 'COMMENT', 'GRANT', 'REVOKE', 'DECLARE',
])

/** 返回 'schema' | 'data' | 'context' */
export function classifyStatement(sql, dialect = 'mysql') {
  const words = leadingKeywords(sql, dialect)
  const first = words[0] || ''
  const second = words[1] || ''
  if (!first) return 'context'

  // ALTER SESSION / ALTER SYSTEM 是会话/系统设置，不是表结构
  if (first === 'ALTER' && (second === 'SESSION' || second === 'SYSTEM')) return 'context'

  // Oracle / 达梦的匿名块常用来做 DROP（DROP ... 不存在时吞掉错误），归到结构
  if (first === 'BEGIN') {
    return /\bEXECUTE\s+IMMEDIATE\b/i.test(String(sql)) ? 'schema' : 'context'
  }
  if (first === 'DECLARE') return 'schema'

  if (DATA_KEYWORDS.has(first)) return 'data'
  if (SCHEMA_KEYWORDS.has(first)) return 'schema'
  return 'context'
}

export function statementInContentMode(statement, contentMode, dialect = 'mysql') {
  const mode = normalizeContentMode(contentMode)
  if (mode === 'all') return true
  const kind = classifyStatement(statement, dialect)
  if (kind === 'context') return true
  return mode === 'schema' ? kind === 'schema' : kind === 'data'
}

/** 保留所选内容的语句；会话/上下文语句两种模式都保留 */
export function filterStatements(statements, contentMode, dialect = 'mysql') {
  const list = Array.isArray(statements) ? statements : []
  if (normalizeContentMode(contentMode) === 'all') return list
  return list.filter((sql) => statementInContentMode(sql, contentMode, dialect))
}
