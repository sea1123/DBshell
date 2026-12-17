/**
 * 整库导出（dump.js）方言测试：用假驱动跑真 dumpDatabase，检查脚本片段。
 * 覆盖 MySQL / PostgreSQL / SQL Server / Oracle / 达梦 / SQLite。
 *
 * 用法：node scripts/test-dump-dialects.mjs
 */
import assert from 'node:assert/strict'
import { buildTableExportSchema, dumpDatabase } from '../server/dump.js'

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

/** 假驱动：一张表 users（id/name），一个视图 v_users */
function fakeDriver(dialect) {
  return {
    async listTables() {
      return [
        { schema: 'S', name: 'users', type: 'table' },
        { schema: 'S', name: 'v_users', type: 'view' },
      ]
    },
    async listRoutines() {
      return []
    },
    async listTriggers() {
      return []
    },
    async describeTable() {
      return {
        info: { comment: '' },
        // MySQL 分支直接写 describeTable 给的 ddl；其余方言用它重建
        ddl: 'CREATE TABLE `users` (`id` int NOT NULL, `name` varchar(20))',
        columns: [
          { name: 'id', dataType: 'int', nullable: false, key: 'PRI' },
          { name: 'name', dataType: 'varchar(20)', nullable: true },
        ],
      }
    },
    async describeObject(conn, database, { type }) {
      if (type === 'view') return { sql: `CREATE VIEW "S"."v_users" AS SELECT id, name FROM "S"."users"` }
      return { sql: null }
    },
    async streamRows(conn, database, sql, { onFields, onBatch }) {
      onFields?.([{ name: 'id' }, { name: 'name' }])
      onBatch?.([[1, 'a']])
      return { columns: [], rowCount: 1 }
    },
    async withClient(conn, database, fn) {
      const client = {
        async query(sql) {
          if (/pg_get_viewdef/i.test(sql)) {
            return { rows: [{ pg_get_viewdef: 'SELECT id, name FROM users' }] }
          }
          if (/SHOW CREATE VIEW/i.test(sql)) {
            return [[['v_users', 'CREATE VIEW `v_users` AS SELECT 1']]]
          }
          if (/SHOW CREATE TABLE/i.test(sql)) {
            return [[['users', 'CREATE TABLE `users` (`id` int, `name` varchar(20))']]]
          }
          return [[[]]]
        },
      }
      return fn(client, {})
    },
  }
}

async function dump(conn, options = {}) {
  const chunks = []
  const stats = await dumpDatabase(
    conn,
    fakeDriver(conn.driver),
    'demo',
    (chunk) => chunks.push(String(chunk)),
    options,
  )
  return { text: chunks.join(''), stats }
}

console.log('1. MySQL')
await check('建库 / USE / INSERT / 外键开关', async () => {
  const { text, stats } = await dump({ id: 'm', driver: 'mysql' })
  assert.match(text, /CREATE DATABASE IF NOT EXISTS `demo`/)
  assert.match(text, /USE `demo`;/)
  assert.match(text, /DROP TABLE IF EXISTS `demo`\.`users`;/)
  assert.match(text, /CREATE TABLE `users`/)
  assert.match(text, /INSERT INTO `users` \(`id`, `name`\) VALUES \(1, 'a'\)/)
  assert.match(text, /SET FOREIGN_KEY_CHECKS=1;/)
  assert.equal(stats.tables, 1)
  assert.equal(stats.rows, 1)
})

console.log('2. PostgreSQL')
await check('search_path / CREATE TABLE / 视图', async () => {
  const { text } = await dump({ id: 'p', driver: 'postgres' })
  assert.match(text, /SET search_path TO "S";/)
  assert.match(text, /CREATE TABLE "S"\."users"/)
  assert.match(text, /INSERT INTO "users"/)
  assert.match(text, /DROP VIEW IF EXISTS "S"\."v_users";/)
  assert.equal(text.includes('CREATE DATABASE'), false)
})

console.log('3. SQL Server')
await check('USE [demo] / [schema].[table] / OBJECT_DEFINITION', async () => {
  const { text } = await dump({ id: 's', driver: 'mssql' })
  assert.match(text, /USE \[demo\];/)
  assert.match(text, /DROP TABLE IF EXISTS \[S\]\.\[users\];/)
  assert.match(text, /CREATE TABLE \[S\]\.\[users\]/)
  assert.match(text, /INSERT INTO \[users\]/)
  assert.match(text, /DROP VIEW IF EXISTS \[S\]\.\[v_users\];/)
  assert.match(text, /CREATE VIEW "S"\."v_users" AS SELECT id, name/)
})

console.log('4. Oracle / 达梦')
for (const [driver, label] of [['oracle', 'Oracle'], ['dameng', '达梦']]) {
  await check(`${label}：匿名块 DROP / 双引号 / CREATE OR REPLACE 视图`, async () => {
    const { text } = await dump({ id: driver, driver })
    assert.match(text, /BEGIN\n  EXECUTE IMMEDIATE 'DROP TABLE "S"\."users"';/)
    assert.match(text, /CREATE TABLE "S"\."users"/)
    assert.match(text, /INSERT INTO "users"/)
    assert.match(text, /CREATE VIEW "S"\."v_users" AS SELECT id, name/)
    assert.equal(text.includes('DROP VIEW IF EXISTS'), false)
  })
}

console.log('5. SQLite')
await check('无 schema 前缀 / DROP IF EXISTS / INSERT', async () => {
  const { text } = await dump({ id: 'l', driver: 'sqlite' })
  assert.match(text, /DROP TABLE IF EXISTS "users";/)
  assert.match(text, /CREATE TABLE "users"/)
  assert.match(text, /INSERT INTO "users"/)
  assert.match(text, /CREATE VIEW "S"\."v_users" AS SELECT id, name/)
})

console.log('6. 内容选择：只表结构 / 只数据 / 两者')
await check('MySQL 只表结构不写数据，只数据不写建表/视图', async () => {
  const schemaOnly = await dump({ id: 'm', driver: 'mysql' }, { contentMode: 'schema' })
  assert.match(schemaOnly.text, /内容：只表结构/)
  assert.match(schemaOnly.text, /CREATE TABLE `users`/)
  assert.match(schemaOnly.text, /CREATE VIEW `v_users`/)
  assert.match(schemaOnly.text, /CREATE DATABASE IF NOT EXISTS `demo`/)
  assert.equal(schemaOnly.text.includes('INSERT INTO'), false)
  assert.equal(schemaOnly.stats.rows, 0)

  const dataOnly = await dump({ id: 'm', driver: 'mysql' }, { contentMode: 'data' })
  assert.match(dataOnly.text, /内容：只数据/)
  assert.match(dataOnly.text, /USE `demo`;/)
  assert.match(dataOnly.text, /INSERT INTO `users` \(`id`, `name`\) VALUES \(1, 'a'\);/)
  assert.equal(dataOnly.text.includes('CREATE TABLE'), false)
  assert.equal(dataOnly.text.includes('CREATE DATABASE'), false)
  assert.equal(dataOnly.text.includes('DROP TABLE'), false)
  assert.equal(dataOnly.text.includes('CREATE VIEW'), false)
  assert.equal(dataOnly.stats.tables, 1)
  assert.equal(dataOnly.stats.rows, 1)
})
await check('其他方言只表结构 / 只数据也按模式生效', async () => {
  for (const driver of ['postgres', 'mssql', 'sqlite']) {
    const schemaOnly = await dump({ id: driver, driver }, { contentMode: 'schema' })
    assert.equal(schemaOnly.text.includes('INSERT INTO'), false, driver)
    assert.match(schemaOnly.text, /CREATE TABLE/, driver)
    const dataOnly = await dump({ id: driver, driver }, { contentMode: 'data' })
    assert.match(dataOnly.text, /INSERT INTO/, driver)
    assert.equal(dataOnly.text.includes('CREATE TABLE'), false, driver)
    assert.equal(dataOnly.text.includes('CREATE VIEW'), false, driver)
  }
  const oracleData = await dump({ id: 'oracle', driver: 'oracle' }, { contentMode: 'data' })
  assert.match(oracleData.text, /INSERT INTO "users"/)
  assert.equal(oracleData.text.includes('EXECUTE IMMEDIATE'), false)
  assert.equal(oracleData.text.includes('CREATE TABLE'), false)
})

console.log('7. 单表导出的表结构')
await check('MySQL 单表结构包含 DROP + CREATE，表名不带模式前缀', async () => {
  const schema = await buildTableExportSchema(
    { id: 'm', driver: 'mysql' },
    fakeDriver('mysql'),
    { database: 'demo', schema: 'S', table: 'users' },
  )
  assert.match(schema.drop, /DROP TABLE IF EXISTS `users`;/)
  assert.match(schema.create, /CREATE TABLE `users`/)
  assert.equal(schema.create.includes('`S`.'), false)
})
await check('SQLite 单表结构按方言重建', async () => {
  const schema = await buildTableExportSchema(
    { id: 'l', driver: 'sqlite' },
    fakeDriver('sqlite'),
    { database: 'main', schema: 'main', table: 'users' },
  )
  assert.match(schema.drop, /DROP TABLE IF EXISTS "users";/)
  assert.match(schema.create, /CREATE TABLE "users"/)
})

console.log(`\n全部通过：${passed} 项`)
