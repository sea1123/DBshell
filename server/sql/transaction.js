/**
 * 「整体事务」通用执行器。
 *
 * 各驱动的 withClient() 都给孩子 client 提供了统一的 query()，
 * 并把 BEGIN / COMMIT / ROLLBACK 映射到自己的事务 API（mysql2、mssql.Transaction、
 * oracledb 的 autoCommit、sql.js 的 BEGIN…）。所以这里只写一份：
 *   - 顺序执行全部语句，任何一条失败就整体回滚；
 *   - 失败信息带上「第几条 / 哪条 SQL」，方便在回滚预览里定位。
 *
 * 注意：只该放 DML。MySQL 协议系与部分库的 DDL 会隐式提交，无法回滚。
 */

/** 去掉首尾空白与结尾分号（Oracle / 达梦的 execute 不接受结尾分号） */
export function normalizeStatement(sql) {
  return String(sql ?? '')
    .trim()
    .replace(/;\s*$/, '')
    .trim()
}

/**
 * 在已打开的 client 上执行一组语句。
 * @param {{ query: (sql: string) => Promise<unknown> }} client
 * @param {string[]} statements
 * @param {{ label?: string }} [options]
 */
export async function runStatementsInTransaction(client, statements, { label = '回滚' } = {}) {
  const list = Array.isArray(statements) ? statements.map(normalizeStatement).filter(Boolean) : []
  if (!list.length) {
    return { executed: 0, failed: 0, committed: true, statements: 0 }
  }

  let executed = 0
  await client.query('BEGIN')
  try {
    for (const sql of list) {
      await client.query(sql)
      executed += 1
    }
    await client.query('COMMIT')
    return { executed, failed: 0, committed: true, statements: list.length }
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      /* 回滚失败时仍要抛出原始错误，具体连接由驱动 finally 统一处理 */
    }
    const detail = new Error(
      `${err?.message || err}（${label}第 ${executed + 1}/${list.length} 条失败，已整体回滚）`,
    )
    detail.status = err?.status || 400
    detail.failedSql = list[executed]
    throw detail
  }
}
