/**
 * 整库导出（dump.js）方言测试：用假驱动跑真 dumpDatabase，检查脚本片段。
 * 覆盖 MySQL / PostgreSQL / SQL Server / Oracle / 达梦 / SQLite。
 *
 * 用法：node scripts/test-dump-dialects.mjs
 */
import assert from 'node:assert/strict'
import { dumpDatabase } from '../server/dump.js'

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

async function dump(conn) {
  const chunks = []
  const stats = await dumpDatabase(conn, fakeDriver(conn.driver), 'demo', (chunk) => chunks.push(String(chunk)))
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

console.log(`\n全部通过：${passed} 项`)
