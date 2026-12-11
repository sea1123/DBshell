/**
 * MariaDB / TiDB 别名驱动测试（复用 mysql.js，只换 meta）。
 * 用法：node scripts/test-driver-aliases.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 空数据目录隔离：装了 dmdb 也不影响「达梦未安装」断言
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-aliases-'))
process.env.DBSHELL_DATA = dataDir
delete process.env.DBSHELL_DMDB_PATH

const { driverMetas, getDriver, getDriverMeta, defaultPort, listDriverMetas } =
  await import('../server/drivers/index.js')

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

console.log('1. 注册表')
check('五个驱动按顺序注册', () => {
  assert.deepEqual(driverMetas.map((meta) => meta.id), ['mysql', 'mariadb', 'tidb', 'postgres', 'mssql', 'oracle', 'sqlite', 'dameng'])
})
check('MariaDB：3306 / root / 反引号', () => {
  const meta = getDriverMeta('mariadb')
  assert.equal(meta.label, 'MariaDB')
  assert.equal(meta.defaultPort, 3306)
  assert.equal(meta.defaultUser, 'root')
  assert.equal(meta.quote, '`')
  assert.equal(meta.form.kind, 'network')
})
check('TiDB：4000 / root / 反引号', () => {
  const meta = getDriverMeta('tidb')
  assert.equal(meta.label, 'TiDB')
  assert.equal(meta.defaultPort, 4000)
  assert.equal(meta.defaultUser, 'root')
  assert.equal(meta.quote, '`')
})
check('MySQL 自身标签不再带 MariaDB', () => {
  assert.equal(getDriverMeta('mysql').label, 'MySQL')
})
check('别名都带 MySQL 的全套能力', () => {
  const base = new Set(getDriverMeta('mysql').capabilities)
  for (const id of ['mariadb', 'tidb']) {
    const caps = new Set(getDriverMeta(id).capabilities)
    assert.deepEqual([...base].sort(), [...caps].sort())
    assert.ok(caps.has('binlog'))
  }
})
check('/api/meta 形态：内置 7 个 installed=true，达梦待装', () => {
  const metas = listDriverMetas()
  assert.equal(metas.length, 8)
  assert.ok(metas.filter((meta) => meta.id !== 'dameng').every((meta) => meta.installed === true))
  assert.equal(metas.find((meta) => meta.id === 'dameng').installed, false)
})

console.log('2. 复用 mysql.js 的实现')
check('getDriver 返回别名自己的 meta', () => {
  assert.equal(getDriver('mariadb').meta.id, 'mariadb')
  assert.equal(getDriver('tidb').meta.label, 'TiDB')
})
check('函数实现与 mysql 是同一份（没有复制驱动代码）', () => {
  const mysqlDriver = getDriver('mysql')
  for (const id of ['mariadb', 'tidb']) {
    const alias = getDriver(id)
    assert.equal(alias.withClient, mysqlDriver.withClient)
    assert.equal(alias.runStatement, mysqlDriver.runStatement)
    assert.equal(alias.listTables, mysqlDriver.listTables)
    assert.equal(alias.updateRow, mysqlDriver.updateRow)
  }
})
check('CASE 不敏感 + 默认端口', () => {
  assert.equal(getDriver('MARIADB').meta.id, 'mariadb')
  assert.equal(defaultPort('tidb'), 4000)
  assert.equal(defaultPort('mariadb'), 3306)
})

console.log('')
console.log(`✅ 驱动别名 ${passed} 项全部通过`)
fs.rmSync(dataDir, { recursive: true, force: true })
