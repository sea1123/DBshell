/**
 * SQL 历史 / 操作审计的数据库筛选（纯本地文件，不连库）。
 *
 * 覆盖：
 *   - queryHistory 按 database 精确过滤
 *   - queryAudit 按 database 精确过滤（原本路由传了但函数没用上）
 *   - 两个接口都返回 databases（去重排序），且它不随 database 筛选而缩小，
 *     这样前端下拉切换后其他库仍能选回来
 *
 * 用法：node scripts/test-audit-database-filter.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-audit-filter-'))
process.env.DBSHELL_DATA = dir

const { addHistory, queryHistory, addAudit, queryAudit } = await import('../server/audit.js')

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    console.error(`   ✗ ${name}`)
    throw err
  }
}

try {
  addHistory({ connectionId: 'c1', connectionName: '测试连接', database: 'db_one', sql: 'SELECT 1' })
  addHistory({ connectionId: 'c1', connectionName: '测试连接', database: 'db_two', sql: 'SELECT 2' })
  addHistory({ connectionId: 'c1', connectionName: '测试连接', database: 'db_one', sql: 'INSERT INTO t VALUES (1)' })

  addAudit({ connectionId: 'c1', connectionName: '测试连接', op: 'update', database: 'db_one', table: 't', summary: '修改 t' })
  addAudit({ connectionId: 'c1', connectionName: '测试连接', op: 'delete', database: 'db_two', table: 'u', summary: '删除 u' })

  console.log('1. SQL 历史')
  const allHistory = queryHistory({ limit: 50 })
  check('返回全部记录 + 两个候选库', () => {
    assert.equal(allHistory.items.length, 3)
    assert.deepEqual(allHistory.databases, ['db_one', 'db_two'])
  })
  check('按数据库过滤只留该库记录', () => {
    const one = queryHistory({ database: 'db_one', limit: 50 })
    assert.equal(one.items.length, 2)
    assert.ok(one.items.every((item) => item.database === 'db_one'))
  })
  check('筛选后候选库仍包含其它库（可切回）', () => {
    assert.deepEqual(queryHistory({ database: 'db_one', limit: 50 }).databases, ['db_one', 'db_two'])
  })

  console.log('2. 操作审计')
  const allAudit = queryAudit({ limit: 50 })
  check('返回全部记录 + 两个候选库', () => {
    assert.equal(allAudit.items.length, 2)
    assert.deepEqual(allAudit.databases, ['db_one', 'db_two'])
  })
  check('按数据库过滤只留该库记录', () => {
    const two = queryAudit({ database: 'db_two', limit: 50 })
    assert.equal(two.items.length, 1)
    assert.equal(two.items[0].database, 'db_two')
    assert.equal(two.items[0].op, 'delete')
  })
  check('筛选后候选库仍包含其它库（可切回）', () => {
    assert.deepEqual(queryAudit({ database: 'db_two', limit: 50 }).databases, ['db_one', 'db_two'])
  })

  console.log(`\n结论：${passed} 项全部通过`)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
