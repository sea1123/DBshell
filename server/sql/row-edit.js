/**
 * 行级写操作（UPDATE / DELETE / INSERT）的共享拼装逻辑。
 *
 * 各库的差异只有两处：
 *   - 标识符引用符：` ` / " " / [ ]
 *   - 绑定变量占位符：? / $1 / :1 / @p1
 * 用参数传进来，SQL 拼装和「主键 + 乐观锁」的判断逻辑保持一份。
 *
 * 所有列名都经过驱动自己的 quote 函数转义，值一律走绑定变量，
 * 不做字符串拼接——避免引号/反斜杠/中文值被拼坏。
 */

export function badRequest(message) {
  const err = new Error(message)
  err.status = 400
  return err
}

/** 主键组必须是 [{ column, value }] 形态，空键直接拒绝（否则 WHERE 会变成空条件） */
export function requireKey(key, action) {
  if (!Array.isArray(key) || key.length === 0) {
    throw badRequest(`缺少主键值，无法${action}该行（无主键的表请直接写 SQL 语句）`)
  }
  for (const item of key) {
    if (!item || typeof item.column !== 'string' || !item.column) {
      throw badRequest(`主键值的格式不对：每个主键应是 { column, value }`)
    }
  }
}

/** 比较「数据库里的旧值」和前端传来的 expected，注意数字/字符串的宽松相等 */
export function sameValue(a, b) {
  if (a === b) return true
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (a instanceof Date || b instanceof Date) {
    const left = a instanceof Date ? a.getTime() : new Date(a).getTime()
    const right = b instanceof Date ? b.getTime() : new Date(b).getTime()
    return Number.isFinite(left) && Number.isFinite(right) && left === right
  }
  if (typeof a === 'bigint' || typeof b === 'bigint') return String(a) === String(b)
  return String(a) === String(b)
}

/**
 * 拼 WHERE：主键必须全部匹配，expected 里的旧值也必须仍然成立（乐观锁）。
 *
 * @param {Array<{column:string,value:any}>} key 主键组
 * @param {Array<{column:string,value:any}>} expected 必须保持不变的旧值
 * @param {object} options
 * @param {(name:string) => string} options.quote 标识符转义
 * @param {(index:number) => string} options.placeholder 第 index 个绑定变量的占位符（从 1 开始）
 * @param {number} [options.start=1] 本段 SQL 里已经用掉的绑定变量个数 + 1
 * @returns {{ clause: string, params: any[] }}
 */
export function buildWhere(key, expected = [], { quote, placeholder, start = 1 } = {}) {
  const conditions = []
  const params = []

  const add = (item) => {
    if (!item || typeof item.column !== 'string' || !item.column) {
      throw badRequest('主键值的格式不对：每个条件应是 { column, value }')
    }
    const column = quote(item.column)
    if (item.value === null || item.value === undefined) {
      conditions.push(`${column} IS NULL`)
      return
    }
    conditions.push(`${column} = ${placeholder(start + params.length)}`)
    params.push(item.value)
  }

  for (const item of key || []) add(item)
  for (const item of expected || []) add(item)
  if (!conditions.length) throw badRequest('缺少定位条件，拒绝执行无条件的修改/删除')

  return { clause: conditions.join(' AND '), params }
}

/** 占位符生成器：给各驱动复用 */
export const PLACEHOLDERS = {
  question: () => '?',
  dollar: (index) => `$${index}`,
  colon: (index) => `:${index}`,
  at: (index) => `@p${index}`,
}

/**
 * insertRow 的列/值片段：只拼列名，值走绑定变量。
 * @param {Array<{column:string,value:any}>} values
 */
export function buildInsertColumns(values, { quote, placeholder, start = 1 } = {}) {
  if (!Array.isArray(values) || values.length === 0) throw badRequest('没有要插入的列')
  for (const item of values) {
    if (!item || typeof item.column !== 'string' || !item.column) {
      throw badRequest('插入列的格式不对：每列应是 { column, value }')
    }
  }
  const columns = values.map((item) => quote(item.column)).join(', ')
  const marks = values.map((_, index) => placeholder(start + index)).join(', ')
  const params = values.map((item) => (item.value === undefined ? null : item.value))
  return { columns, marks, params }
}
