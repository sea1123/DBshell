/**
 * 单表导出的 SQL 生成测试（不依赖数据库）。
 * 覆盖 MySQL / PostgreSQL / SQL Server / Oracle / 达梦 / SQLite 的
 * 引用符、schema 前缀、行数限制写法。
 *
 * 用法：node scripts/test-export-tables.mjs
 */
import assert from 'node:assert/strict'
import { buildExportSelect } from '../server/routes/transfer.js'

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

console.log('1. 单表导出 SQL 按方言生成')
check('MySQL 用反引号 + LIMIT', () => {
  assert.equal(
    buildExportSelect({ driver: 'mysql', database: 'cloud', schema: 'cloud', table: 'orders', where: '', limit: 100 }),
    'SELECT * FROM `cloud`.`orders` LIMIT 100',
  )
})
check('MariaDB / TiDB 复用 MySQL 方言', () => {
  assert.equal(
    buildExportSelect({ driver: 'mariadb', database: 'db', schema: 'db', table: 't', where: '', limit: 0 }),
    'SELECT * FROM `db`.`t`',
  )
  assert.equal(
    buildExportSelect({ driver: 'tidb', database: 'db', schema: 'db', table: 't', where: '', limit: 0 }),
    'SELECT * FROM `db`.`t`',
  )
})
check('PostgreSQL 用双引号 + schema 前缀 + LIMIT', () => {
  assert.equal(
    buildExportSelect({ driver: 'postgres', database: 'db', schema: 'public', table: 't', where: 'id > 1', limit: 50 }),
    'SELECT * FROM "public"."t" WHERE id > 1 LIMIT 50',
  )
})
check('SQL Server 用 TOP 且 TOP 在 * 之前', () => {
  assert.equal(
    buildExportSelect({ driver: 'mssql', database: 'db', schema: 'dbo', table: 't', where: "name <> 'x'", limit: 20 }),
    "SELECT TOP (20) * FROM [dbo].[t] WHERE name <> 'x'",
  )
  assert.equal(
    buildExportSelect({ driver: 'mssql', database: 'db', schema: 'dbo', table: 't', where: '', limit: 0 }),
    'SELECT * FROM [dbo].[t]',
  )
})
check('Oracle / 达梦用 ROWNUM，且与 WHERE 组合正确', () => {
  for (const driver of ['oracle', 'dameng']) {
    assert.equal(
      buildExportSelect({ driver, database: 'HR', schema: 'HR', table: 'T', where: '', limit: 10 }),
      'SELECT * FROM "HR"."T" WHERE ROWNUM <= 10',
      driver,
    )
    assert.equal(
      buildExportSelect({ driver, database: 'HR', schema: 'HR', table: 'T', where: 'A = 1', limit: 10 }),
      'SELECT * FROM "HR"."T" WHERE (A = 1) AND ROWNUM <= 10',
      driver,
    )
    assert.equal(
      buildExportSelect({ driver, database: 'HR', schema: 'HR', table: 'T', where: '', limit: 0 }),
      'SELECT * FROM "HR"."T"',
      driver,
    )
  }
})
check('SQLite 不带 schema 前缀，用 LIMIT', () => {
  assert.equal(
    buildExportSelect({ driver: 'sqlite', database: 'main', schema: 'main', table: 'users', where: 'age > 18', limit: 100 }),
    'SELECT * FROM "users" WHERE age > 18 LIMIT 100',
  )
})
check('标识符里的引号被正确转义', () => {
  assert.equal(
    buildExportSelect({ driver: 'oracle', database: 'A', schema: 'A', table: 'we"ird', where: '', limit: 0 }),
    'SELECT * FROM "A"."we""ird"',
  )
  assert.equal(
    buildExportSelect({ driver: 'mssql', database: 'A', schema: 'A', table: 'we]ird', where: '', limit: 0 }),
    'SELECT * FROM [A].[we]]ird]',
  )
})

console.log('2. 单表导出指定列')
check('MySQL 指定列按传入顺序引用', () => {
  assert.equal(
    buildExportSelect({
      driver: 'mysql',
      database: 'cloud',
      schema: 'cloud',
      table: 'orders',
      where: '',
      limit: 100,
      columns: ['id', 'name'],
    }),
    'SELECT `id`, `name` FROM `cloud`.`orders` LIMIT 100',
  )
})
check('PostgreSQL 指定列 + WHERE + LIMIT', () => {
  assert.equal(
    buildExportSelect({
      driver: 'postgres',
      database: 'db',
      schema: 'public',
      table: 't',
      where: 'id > 1',
      limit: 50,
      columns: ['id', 'name'],
    }),
    'SELECT "id", "name" FROM "public"."t" WHERE id > 1 LIMIT 50',
  )
})
check('SQL Server 指定列时 TOP 仍在列清单前', () => {
  assert.equal(
    buildExportSelect({
      driver: 'mssql',
      database: 'db',
      schema: 'dbo',
      table: 't',
      where: "name <> 'x'",
      limit: 20,
      columns: ['id', 'name'],
    }),
    "SELECT TOP (20) [id], [name] FROM [dbo].[t] WHERE name <> 'x'",
  )
  assert.equal(
    buildExportSelect({
      driver: 'mssql',
      database: 'db',
      schema: 'dbo',
      table: 't',
      where: '',
      limit: 0,
      columns: ['name'],
    }),
    'SELECT [name] FROM [dbo].[t]',
  )
})
check('Oracle / 达梦指定列 + ROWNUM', () => {
  for (const driver of ['oracle', 'dameng']) {
    assert.equal(
      buildExportSelect({
        driver,
        database: 'HR',
        schema: 'HR',
        table: 'T',
        where: '',
        limit: 10,
        columns: ['id', 'name'],
      }),
      'SELECT "id", "name" FROM "HR"."T" WHERE ROWNUM <= 10',
      driver,
    )
    assert.equal(
      buildExportSelect({
        driver,
        database: 'HR',
        schema: 'HR',
        table: 'T',
        where: 'A = 1',
        limit: 10,
        columns: ['name'],
      }),
      'SELECT "name" FROM "HR"."T" WHERE (A = 1) AND ROWNUM <= 10',
      driver,
    )
  }
})
check('SQLite 指定列 + WHERE + LIMIT', () => {
  assert.equal(
    buildExportSelect({
      driver: 'sqlite',
      database: 'main',
      schema: 'main',
      table: 'users',
      where: 'age > 18',
      limit: 100,
      columns: ['name', 'id'],
    }),
    'SELECT "name", "id" FROM "users" WHERE age > 18 LIMIT 100',
  )
})
check('指定列里的引号被正确转义', () => {
  assert.equal(
    buildExportSelect({
      driver: 'mysql',
      database: 'db',
      schema: 'db',
      table: 't',
      where: '',
      limit: 0,
      columns: ['we`ird'],
    }),
    'SELECT `we``ird` FROM `db`.`t`',
  )
  assert.equal(
    buildExportSelect({
      driver: 'mssql',
      database: 'db',
      schema: 'dbo',
      table: 't',
      where: '',
      limit: 0,
      columns: ['we]ird'],
    }),
    'SELECT [we]]ird] FROM [dbo].[t]',
  )
})
check('未传列 / 空数组 / 空白列名回退 SELECT *', () => {
  for (const columns of [undefined, null, [], ['  ', '']]) {
    assert.equal(
      buildExportSelect({
        driver: 'mysql',
        database: 'db',
        schema: 'db',
        table: 't',
        where: '',
        limit: 0,
        columns,
      }),
      'SELECT * FROM `db`.`t`',
    )
  }
})

console.log(`\n全部通过：${passed} 项`)
