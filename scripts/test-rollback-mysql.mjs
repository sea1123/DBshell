/**
 * MySQL 系回滚：纯函数 + 不连库分支的单测。
 *
 * 这里不测真实 binlog 解析（由 verify-real-rollback / 真库脚本负责），
 * 只锁住两件容易回归的事：
 *   - TiDB 版本识别（别名连接 / 用 MySQL 协议连 TiDB 都要认出来）
 *   - TiDB 的预览直接返回 unavailable，而不是去连库查 binlog
 */
import assert from 'node:assert/strict'
import { isTiDBVersion, rollbackPreview } from '../server/drivers/mysql.js'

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

console.log('MySQL 系回滚单测')

check('识别 TiDB 版本串', () => {
  assert.equal(isTiDBVersion('8.0.11-TiDB-v7.5.0'), true)
  assert.equal(isTiDBVersion('5.7.25-TiDB-v5.4.3', 'TiDB Server (Apache License 2.0), Community Edition'), true)
  assert.equal(isTiDBVersion('8.0.36', 'TiDB'), true)
})

check('MySQL / MariaDB 不会被误判', () => {
  assert.equal(isTiDBVersion('8.0.42', 'MySQL Community Server - GPL'), false)
  assert.equal(isTiDBVersion('10.11.8-MariaDB', 'mariadb.org binary distribution'), false)
  assert.equal(isTiDBVersion('', ''), false)
})

await checkAsync('TiDB 预览直接返回说明，不发起连接', async () => {
  const result = await rollbackPreview({ id: 'fake', driver: 'tidb' }, 'test', {})
  assert.equal(result.available, false)
  assert.equal(result.source, 'none')
  assert.match(result.reason, /TiDB 没有本地 binlog/)
  assert.match(result.hint, /TiCDC/)
})

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
