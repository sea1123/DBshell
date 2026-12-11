/**
 * 索引设计单元测试（dryRun，不连数据库）。
 * 覆盖 SQL Server / Oracle / 达梦 / SQLite 的 CREATE / DROP / 改索引 SQL 生成。
 *
 * 用法：node scripts/test-index-ddl.mjs
 */
import assert from 'node:assert/strict'
import { getDriver } from '../server/drivers/index.js'
import { createDriver as createDamengDriver } from '../server/drivers/dameng.js'

let passed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    console.error(`   ✗ ${name}`)
    throw err
  }
}

const addIndex = [
  { op: 'add', name: 'idx_name', columns: [{ name: 'name' }, { name: 'age', desc: true }], unique: true },
]
const dropIndex = [{ op: 'drop', name: 'idx_old' }]
const modifyIndex = [{ op: 'modify', name: 'idx_new', originalName: 'idx_old', columns: [{ name: 'id' }] }]
const conn = { id: 'fake', driver: 'fake', host: '127.0.0.1', port: 1, user: 'x', password: 'x' }

const cases = [
  {
    label: 'SQL Server',
    driver: () => getDriver('mssql'),
    schema: 'dbo',
    table: 'users',
    add: ['CREATE UNIQUE INDEX [idx_name] ON [dbo].[users] ([name] ASC, [age] DESC)'],
    drop: ['DROP INDEX [idx_old] ON [dbo].[users]'],
    modify: ['DROP INDEX [idx_old] ON [dbo].[users]', 'CREATE INDEX [idx_new] ON [dbo].[users] ([id] ASC)'],
  },
  {
    label: 'Oracle',
    driver: () => getDriver('oracle'),
    schema: 'SYSTEM',
    table: 'USERS',
    add: ['CREATE UNIQUE INDEX "idx_name" ON "SYSTEM"."USERS" ("name" ASC, "age" DESC)'],
    drop: ['DROP INDEX "SYSTEM"."idx_old"'],
    modify: ['DROP INDEX "SYSTEM"."idx_old"', 'CREATE INDEX "idx_new" ON "SYSTEM"."USERS" ("id" ASC)'],
  },
  {
    label: '达梦',
    driver: () => createDamengDriver(),
    schema: 'SYSDBA',
    table: 'USERS',
    add: ['CREATE UNIQUE INDEX "idx_name" ON "SYSDBA"."USERS" ("name" ASC, "age" DESC)'],
    drop: ['DROP INDEX "SYSDBA"."idx_old"'],
    modify: ['DROP INDEX "SYSDBA"."idx_old"', 'CREATE INDEX "idx_new" ON "SYSDBA"."USERS" ("id" ASC)'],
  },
  {
    label: 'SQLite',
    driver: () => getDriver('sqlite'),
    schema: 'main',
    table: 'users',
    add: ['CREATE UNIQUE INDEX "idx_name" ON "users" ("name" ASC, "age" DESC)'],
    drop: ['DROP INDEX "idx_old"'],
    modify: ['DROP INDEX "idx_old"', 'CREATE INDEX "idx_new" ON "users" ("id" ASC)'],
  },
]

for (const item of cases) {
  console.log(`1. ${item.label}（dryRun）`)
  const driver = item.driver()

  await check('新增索引', async () => {
    const result = await driver.applyIndexChanges(conn, item.schema, item.schema, item.table, addIndex, {
      dryRun: true,
    })
    assert.deepEqual(result.statements, item.add)
    assert.equal(result.executed, false)
  })

  await check('删除索引', async () => {
    const result = await driver.applyIndexChanges(conn, item.schema, item.schema, item.table, dropIndex, {
      dryRun: true,
    })
    assert.deepEqual(result.statements, item.drop)
  })

  await check('改索引 = DROP + CREATE', async () => {
    const result = await driver.applyIndexChanges(conn, item.schema, item.schema, item.table, modifyIndex, {
      dryRun: true,
    })
    assert.deepEqual(result.statements, item.modify)
  })

  await check('主键索引拒绝修改', async () => {
    await assert.rejects(
      () =>
        driver.applyIndexChanges(
          conn,
          item.schema,
          item.schema,
          item.table,
          [{ op: 'drop', name: 'PRIMARY' }],
          { dryRun: true },
        ),
      (err) => /主键/.test(err.message) && /不支持/.test(err.message),
    )
  })

  await check('非法索引名被拒绝', async () => {
    await assert.rejects(
      () =>
        driver.applyIndexChanges(
          conn,
          item.schema,
          item.schema,
          item.table,
          [{ op: 'add', name: 'bad name; drop', columns: [{ name: 'id' }] }],
          { dryRun: true },
        ),
      (err) => /索引名不合法/.test(err.message),
    )
  })
}

console.log(`\n全部通过：${passed} 项`)
