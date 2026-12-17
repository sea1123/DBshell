/**
 * 回滚执行器的纯单元测试（不连数据库）。
 *
 * 覆盖：
 *   - normalizeStatement 去分号 / 空白 / 空串
 *   - 成功路径：BEGIN → 逐条 → COMMIT
 *   - 失败路径：ROLLBACK + 错误带第几条和失败 SQL
 *   - ROLLBACK 本身失败时仍抛原始错误
 *   - 空语句列表不 BEGIN
 */
import assert from 'node:assert/strict'
import { normalizeStatement, runStatementsInTransaction } from '../server/sql/transaction.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    failed += 1
    console.log(`   ✗ ${name}`)
    console.log(`     ${err?.message || err}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    failed += 1
    console.log(`   ✗ ${name}`)
    console.log(`     ${err?.message || err}`)
  }
}

function fakeClient({ failAt = -1, failRollback = false } = {}) {
  const queries = []
  let dmlIndex = 0
  return {
    queries,
    async query(sql) {
      queries.push(sql)
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        if (sql === 'ROLLBACK' && failRollback) throw new Error('rollback 也失败')
        return
      }
      dmlIndex += 1
      if (dmlIndex === failAt) throw new Error('模拟执行失败')
    },
  }
}

console.log('回滚执行器单测')

check('normalizeStatement 去尾分号与空白', () => {
  assert.equal(normalizeStatement('  DELETE FROM t WHERE id=1;  '), 'DELETE FROM t WHERE id=1')
  assert.equal(normalizeStatement('UPDATE t SET a=1'), 'UPDATE t SET a=1')
  assert.equal(normalizeStatement(null), '')
  assert.equal(normalizeStatement('   '), '')
})

await checkAsync('成功：BEGIN → 两条 → COMMIT', async () => {
  const client = fakeClient()
  const result = await runStatementsInTransaction(client, ['DELETE FROM t WHERE id=1;', 'UPDATE t SET a=1;'])
  assert.deepEqual(result, { executed: 2, failed: 0, committed: true, statements: 2 })
  assert.deepEqual(client.queries, ['BEGIN', 'DELETE FROM t WHERE id=1', 'UPDATE t SET a=1', 'COMMIT'])
})

await checkAsync('失败：第 2 条报错 → ROLLBACK + 错误信息', async () => {
  const client = fakeClient({ failAt: 2 })
  await assert.rejects(
    () => runStatementsInTransaction(client, ['DELETE FROM t WHERE id=1', 'UPDATE t SET a=1', 'DELETE FROM t2']),
    (err) => {
      assert.match(err.message, /第 2\/3 条失败，已整体回滚/)
      assert.equal(err.failedSql, 'UPDATE t SET a=1')
      return true
    },
  )
  assert.deepEqual(client.queries, ['BEGIN', 'DELETE FROM t WHERE id=1', 'UPDATE t SET a=1', 'ROLLBACK'])
})

await checkAsync('ROLLBACK 失败仍抛原始错误', async () => {
  const client = fakeClient({ failAt: 1, failRollback: true })
  await assert.rejects(
    () => runStatementsInTransaction(client, ['DELETE FROM t WHERE id=1']),
    /模拟执行失败（回滚第 1\/1 条失败，已整体回滚）/,
  )
})

await checkAsync('空列表不开启事务', async () => {
  const client = fakeClient()
  const result = await runStatementsInTransaction(client, [])
  assert.deepEqual(result, { executed: 0, failed: 0, committed: true, statements: 0 })
  assert.deepEqual(client.queries, [])
})

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
