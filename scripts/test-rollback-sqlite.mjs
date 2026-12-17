/**
 * SQLite .bak 整库恢复：真 sql.js + 临时文件测试。
 *
 * 流程：建库（1 行）→ 用驱动写入第 2 行（触发 .bak 备份）→ 恢复 → 校验回到 1 行，
 * 并确认恢复前的当前文件被另存为 .before-restore-*。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { rollbackInfo, restoreBackup, withClient } from '../server/drivers/sqlite.js'

const require = createRequire(import.meta.url)
const initSqlJs = require('sql.js')

let passed = 0
let failed = 0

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

function readTable(file) {
  const SQL = readTable.SQL
  const db = new SQL.Database(fs.readFileSync(file))
  try {
    const result = db.exec('SELECT id, name FROM t ORDER BY id')
    return result[0]?.values || []
  } finally {
    db.close()
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-rollback-sqlite-'))
const file = path.join(dir, 'test.db')
const conn = { id: `test-${process.pid}`, driver: 'sqlite', file }
const SQL = await initSqlJs({
  locateFile: () => path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm'),
})
readTable.SQL = SQL

// 初始库：1 行
const seed = new SQL.Database()
seed.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)')
seed.run("INSERT INTO t VALUES (1, 'a')")
fs.writeFileSync(file, Buffer.from(seed.export()))
seed.close()

console.log('SQLite .bak 恢复单测')

await checkAsync('没有 .bak 时 info 不可用并解释首次写入才生成', async () => {
  const info = await rollbackInfo(conn)
  assert.equal(info.available, false)
  assert.equal(info.source, 'backup')
  assert.match(info.hint, /首次写入/)
})

await checkAsync('写入一行后自动生成 .bak', async () => {
  await withClient(conn, 'main', async (client) => {
    await client.query("INSERT INTO t VALUES (2, 'b')")
  })
  assert.equal(fs.existsSync(`${file}.bak`), true)
  assert.deepEqual(
    readTable(file).map((row) => row[0]),
    [1, 2],
  )
  const info = await rollbackInfo(conn)
  assert.equal(info.available, true)
  assert.equal(info.canRestoreBackup, true)
  assert.ok(info.notes.some((item) => /整库恢复/.test(item)))
})

await checkAsync('从 .bak 恢复：回到 1 行 + 留 .before-restore 安全副本', async () => {
  const result = await restoreBackup(conn)
  assert.equal(result.restored, true)
  assert.ok(result.safetyPath && fs.existsSync(result.safetyPath))
  assert.deepEqual(
    readTable(file).map((row) => row[1]),
    ['a'],
  )
  const safetyFiles = fs.readdirSync(dir).filter((name) => name.includes('.before-restore-'))
  assert.equal(safetyFiles.length, 1)
})

await checkAsync('没有备份时 restore 报明确错误', async () => {
  const otherFile = path.join(dir, 'other.db')
  fs.copyFileSync(file, otherFile)
  await assert.rejects(
    () => restoreBackup({ id: 'other', driver: 'sqlite', file: otherFile }),
    /没有可恢复的备份/,
  )
})

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
