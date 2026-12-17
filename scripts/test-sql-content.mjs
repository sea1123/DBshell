/**
 * SQL 内容分类 / 多行 INSERT writer / 大文件流式筛选 的单元测试（不依赖数据库）。
 *
 * 用法：node scripts/test-sql-content.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  classifyStatement,
  contentModeLabel,
  filterStatements,
  normalizeContentMode,
} from '../server/sql/content.js'
import { filterSqlFile } from '../server/sql/filter-file.js'
import { createWriter } from '../server/transfer.js'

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

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    console.error(`   ✗ ${name}`)
    throw err
  }
}

console.log('1. 语句分类')
check('结构语句', () => {
  for (const sql of [
    'CREATE TABLE t (id int)',
    'CREATE OR REPLACE VIEW v AS SELECT 1',
    'ALTER TABLE t ADD COLUMN c int',
    'DROP TABLE IF EXISTS t',
    'RENAME TABLE a TO b',
    'COMMENT ON TABLE t IS \'x\'',
    'GRANT SELECT ON t TO u',
    '/*!50001 CREATE ALGORITHM=UNDEFINED VIEW v AS SELECT 1 */',
    "BEGIN\n  EXECUTE IMMEDIATE 'DROP TABLE x';\nEND;",
  ]) {
    assert.equal(classifyStatement(sql, 'mysql'), 'schema', sql)
  }
})
check('数据语句', () => {
  for (const sql of [
    'INSERT INTO t VALUES (1)',
    'REPLACE INTO t VALUES (1)',
    'UPDATE t SET a = 1',
    'DELETE FROM t WHERE id = 1',
    'LOAD DATA LOCAL INFILE \'a.csv\' INTO TABLE t',
    'COPY t FROM STDIN',
    'TRUNCATE TABLE t',
    'CALL p()',
    '  -- 注释\nINSERT INTO t VALUES (2)',
  ]) {
    assert.equal(classifyStatement(sql, 'mysql'), 'data', sql)
  }
})
check('会话 / 上下文语句（两种模式都保留）', () => {
  for (const sql of [
    'SET NAMES utf8mb4',
    'USE demo',
    'START TRANSACTION',
    'BEGIN',
    'COMMIT',
    'SELECT 1',
    'LOCK TABLES t WRITE',
    'ALTER SESSION SET NLS_DATE_FORMAT = \'YYYY-MM-DD\'',
    '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */',
    'PRAGMA foreign_keys = OFF',
    'EXPLAIN SELECT 1',
  ]) {
    assert.equal(classifyStatement(sql, 'mysql'), 'context', sql)
  }
})
check('normalizeContentMode / label', () => {
  assert.equal(normalizeContentMode(undefined), 'all')
  assert.equal(normalizeContentMode('both'), 'all')
  assert.equal(normalizeContentMode('structure'), 'schema')
  assert.equal(normalizeContentMode('rows'), 'data')
  assert.equal(contentModeLabel('schema'), '只表结构')
  assert.equal(contentModeLabel('data'), '只数据')
  assert.equal(contentModeLabel('all'), '表结构+数据')
})
check('filterStatements 按模式筛选并保留上下文', () => {
  const statements = [
    'SET NAMES utf8mb4',
    'CREATE TABLE t (id int)',
    'INSERT INTO t VALUES (1)',
    'DROP TABLE t',
  ]
  assert.deepEqual(filterStatements(statements, 'all'), statements)
  assert.deepEqual(filterStatements(statements, 'schema'), [
    'SET NAMES utf8mb4',
    'CREATE TABLE t (id int)',
    'DROP TABLE t',
  ])
  assert.deepEqual(filterStatements(statements, 'data'), [
    'SET NAMES utf8mb4',
    'INSERT INTO t VALUES (1)',
  ])
})

console.log('2. SQL writer 多行 INSERT')
check('MySQL / PostgreSQL / SQL Server / SQLite 合并多行', () => {
  for (const dialect of ['mysql', 'postgres', 'mssql', 'sqlite']) {
    const writer = createWriter('sql', {
      table: 't',
      columns: [{ name: 'id' }, { name: 'name' }],
      dialect,
      insertBatchSize: 2,
    })
    const out = writer.rows([
      [1, 'a'],
      [2, "b'c"],
      [3, null],
    ])
    assert.equal((out.match(/INSERT INTO /g) || []).length, 2, dialect)
    assert.ok(out.includes("(2, 'b''c')"), dialect)
    assert.ok(out.includes('(3, NULL)'), dialect)
    assert.ok(out.split('\n')[0].includes("(1, 'a'), (2, 'b''c')"), dialect)
    assert.ok(out.split('\n')[0].includes('id') && out.split('\n')[0].includes('name'), dialect)
    const single = createWriter('sql', {
      table: 't',
      columns: [{ name: 'id' }],
      dialect,
    }).rows([[1]])
    assert.match(single, /^INSERT INTO .+ VALUES \(1\);\n$/, dialect)
  }
})
check('Oracle / 达梦保持单行 INSERT', () => {
  for (const dialect of ['oracle', 'dameng']) {
    const writer = createWriter('sql', {
      table: 't',
      columns: [{ name: 'id' }],
      dialect,
    })
    const out = writer.rows([[1], [2], [3]])
    assert.equal((out.match(/INSERT INTO /g) || []).length, 3, dialect)
  }
})
check('列清单 / 表名只拼一次（同一 writer 多次 batch 不重复出现坏格式）', () => {
  const writer = createWriter('sql', {
    table: 'we`ird',
    columns: [{ name: 'a`b' }],
    dialect: 'mysql',
    insertBatchSize: 10,
  })
  const out = writer.rows([[1], [2]]) + writer.rows([[3]])
  assert.equal((out.match(/INSERT INTO /g) || []).length, 2)
  assert.ok(out.includes('`we``ird` (`a``b`) VALUES'))
})
check('CSV writer 的 rows 仍按行输出', () => {
  const writer = createWriter('csv', { table: 't', columns: [{ name: 'id' }, { name: 'name' }] })
  const out = writer.start() + writer.rows([[1, 'a,b'], [2, 'c']])
  assert.equal(out, 'id,name\r\n1,"a,b"\r\n2,c\r\n')
})

console.log('3. 大文件流式筛选')
await checkAsync('结构 / 数据模式输出正确的语句并保留 DELIMITER 与会话语句', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-content-test-'))
  const source = path.join(dir, 'source.sql')
  fs.writeFileSync(
    source,
    [
      '-- header comment',
      'SET NAMES utf8mb4;',
      'CREATE TABLE `t` (`id` int);',
      'INSERT INTO `t` VALUES (1), (2);',
      '/*!40101 SET @a=1 */;',
      'DELIMITER ;;',
      'CREATE PROCEDURE p()',
      'BEGIN',
      '  SELECT 1;',
      'END ;;',
      'DELIMITER ;',
      'INSERT INTO `t` VALUES (3);',
      '',
    ].join('\n'),
    'utf8',
  )
  try {
    const schemaOut = path.join(dir, 'schema.sql')
    const schema = await filterSqlFile({
      sourcePath: source,
      destPath: schemaOut,
      dialect: 'mysql',
      contentMode: 'schema',
    })
    const schemaText = fs.readFileSync(schemaOut, 'utf8')
    assert.equal(schema.matched, 4)
    assert.equal(schema.skipped, 2)
    assert.ok(schemaText.includes('CREATE TABLE'))
    assert.ok(schemaText.includes('CREATE PROCEDURE'))
    assert.ok(schemaText.includes('SET NAMES utf8mb4'))
    assert.ok(schemaText.includes('DROP') === false)
    assert.ok(!schemaText.includes('INSERT INTO'))

    const dataOut = path.join(dir, 'data.sql')
    const data = await filterSqlFile({
      sourcePath: source,
      destPath: dataOut,
      dialect: 'mysql',
      contentMode: 'data',
    })
    const dataText = fs.readFileSync(dataOut, 'utf8')
    assert.equal(data.matched, 4)
    assert.equal(data.skipped, 2)
    assert.ok(dataText.includes('INSERT INTO `t` VALUES (1), (2)'))
    assert.ok(dataText.includes('INSERT INTO `t` VALUES (3)'))
    assert.ok(dataText.includes('SET NAMES utf8mb4'))
    assert.ok(dataText.includes('/*!40101 SET @a=1 */'))
    assert.ok(!dataText.includes('CREATE TABLE'))
    assert.ok(!dataText.includes('CREATE PROCEDURE'))
    // 分隔符指令保留
    assert.ok(dataText.includes('DELIMITER ;;'))
    assert.ok(dataText.includes('DELIMITER ;'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
await checkAsync('语句末尾的 -- 行注释不会把分隔符注释掉', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-content-test-'))
  const source = path.join(dir, 'source.sql')
  const dest = path.join(dir, 'out.sql')
  fs.writeFileSync(source, 'INSERT INTO t VALUES (1) -- note\n;\n', 'utf8')
  try {
    const result = await filterSqlFile({ sourcePath: source, destPath: dest, dialect: 'mysql', contentMode: 'data' })
    assert.equal(result.matched, 1)
    const text = fs.readFileSync(dest, 'utf8')
    assert.ok(/INSERT INTO t VALUES \(1\) -- note\n;/.test(text), text)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n全部通过：${passed} 项`)
