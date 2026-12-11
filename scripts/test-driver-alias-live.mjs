/**
 * MariaDB / TiDB 别名连真实 MySQL（本机测试实例）的快速验证。
 * 只读：连接测试、库列表、表列表、SELECT 1，不写任何数据。
 *
 * 用法：node scripts/test-driver-alias-live.mjs
 * 没有可用的 mysql 连接时自动跳过（退出码 0）。
 */
import assert from 'node:assert/strict'
import { listConnections, findConnection } from '../server/store.js'
import { getDriver } from '../server/drivers/index.js'

const base = listConnections().find((conn) => conn.driver === 'mysql')
if (!base) {
  console.log('（跳过）没有可用的 MySQL 连接')
  process.exit(0)
}
const internal = findConnection(base.id)
if (!internal) {
  console.log('（跳过）连接读取失败')
  process.exit(0)
}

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

for (const id of ['mariadb', 'tidb']) {
  console.log(`== ${id}`)
  const driver = getDriver(id)
  const conn = { ...internal, driver: id }

  const result = await driver.test(conn)
  check(`${id} 能连本机 MySQL`, () => assert.equal(result.ok, true))

  const dbs = await driver.listDatabases(conn)
  check(`${id} 能读数据库列表`, () => {
    assert.ok(dbs.some((db) => db.name === 'cloud'), '缺少 cloud 库')
  })

  const tables = await driver.listTables(conn, 'cloud')
  check(`${id} 能读 cloud 的表`, () => {
    assert.ok(Array.isArray(tables) && tables.length > 0)
  })

  const statement = await driver.withClient(conn, 'cloud', (client) =>
    driver.runStatement(client, 'SELECT 1 AS ok', { database: 'cloud' }),
  )
  check(`${id} 能执行 SELECT`, () => {
    assert.equal(statement.kind, 'rows')
    // rows 是二维数组（按列顺序），不是对象
    assert.equal(String(statement.rows?.[0]?.[0]), '1')
  })
}

try {
  getDriver('mysql').clearCaches()
} catch {
  // 清理缓存失败不影响结论
}

console.log('')
console.log(`✅ 别名实连 ${passed} 项全部通过`)
// 连接池会保持进程存活，测试结束直接退出
process.exit(0)
