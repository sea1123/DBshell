/**
 * 连接存储：文件型数据库（SQLite 等）与主机型数据库的保存/校验。
 *
 * 用一个临时 DBSHELL_DATA，不碰用户真实的 ~/.dbshell。
 * 文件型驱动暂时用测试注入的 sqlite meta（真正的 sqlite 驱动在后续批次加）。
 * 用法：node scripts/test-connection-store-file.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-store-'))
process.env.DBSHELL_DATA = dataDir

const drivers = await import('../server/drivers/index.js')
// 模拟一个文件型驱动 meta（只用于存储层测试，不注册驱动实现）
drivers.driverMetas.push({
  id: 'sqlite',
  label: 'SQLite',
  defaultPort: 0,
  quote: '"',
  form: { kind: 'file', fields: [{ key: 'file', label: '数据库文件', kind: 'file', required: true }] },
  capabilities: ['query', 'browse'],
  install: { type: 'builtin' },
})

const store = await import('../server/store.js')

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

function main() {
  console.log('1. 文件型连接')
  const created = store.createConnection({
    driver: 'sqlite',
    file: 'C:\\data\\demo.db',
    name: '',
  })
  check('保存成功并自动用文件名作连接名', () => {
    assert.equal(created.name, 'demo.db')
    assert.equal(created.file, 'C:\\data\\demo.db')
    assert.equal(created.host, '')
    assert.equal(created.port, 0)
    assert.equal(created.ssl, false)
  })
  check('文件型连接不需要 host / port / 用户名', () => {
    const list = store.listConnections()
    assert.equal(list.length, 1)
    assert.equal(list[0].file, 'C:\\data\\demo.db')
  })
  check('文件型连接不写 SSH 配置', () => {
    const conn = store.findConnection(created.id)
    assert.equal(conn.ssh.enabled, false)
  })
  check('不填文件会报 400', () => {
    assert.throws(
      () => store.createConnection({ driver: 'sqlite', file: '   ' }),
      (err) => err.status === 400 && /数据库文件/.test(err.message),
    )
  })
  check('更新文件路径', () => {
    const updated = store.updateConnection(created.id, { file: 'D:\\db\\other.sqlite' })
    assert.equal(updated.file, 'D:\\db\\other.sqlite')
  })

  console.log('2. 主机型连接不受影响')
  const mysql = store.createConnection({
    driver: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    password: 'secret',
    database: 'cloud',
    name: '本地 MySQL',
  })
  check('MySQL 连接照常保存，file 为空', () => {
    assert.equal(mysql.driver, 'mysql')
    assert.equal(mysql.port, 3306)
    assert.equal(mysql.file, '')
  })
  check('主机型仍然校验主机 / 端口', () => {
    assert.throws(
      () => store.createConnection({ driver: 'mysql', host: '', user: 'root', port: 3306 }),
      (err) => err.status === 400 && /主机/.test(err.message),
    )
    assert.throws(
      () => store.createConnection({ driver: 'mysql', host: '127.0.0.1', user: 'root', port: 70000 }),
      (err) => err.status === 400 && /端口/.test(err.message),
    )
  })
  check('未知驱动会被拒绝', () => {
    assert.throws(
      () => store.createConnection({ driver: 'nope', host: '127.0.0.1', user: 'root', port: 1 }),
      (err) => err.status === 400 && /不支持的数据库类型/.test(err.message),
    )
  })
  check('文件内容里保留了 file 字段', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'connections.json'), 'utf8'))
    const sqlite = raw.connections.find((conn) => conn.driver === 'sqlite')
    assert.equal(sqlite.file, 'D:\\db\\other.sqlite')
  })

  console.log('')
  console.log(`✅ 连接存储 ${passed} 项全部通过`)
}

try {
  main()
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true })
}
