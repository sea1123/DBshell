/**
 * SQLite 驱动测试（真 sql.js + 临时数据库文件，不碰用户数据）。
 *   - 建库：users 表 + 主键 / 索引 / 视图 / 触发器，导出到临时 .db
 *   - 连接测试、库/表/列、结构、搜索、SELECT
 *   - 写入：runStatement 的 INSERT/UPDATE/DELETE 落盘、写前 .bak 备份
 *   - 行级写：updateRow / insertRow / deleteRows（乐观锁 reason）
 *   - 编辑上下文：表预览 SELECT 带 target 时返回主键
 *   - 文件被外部改动时拒绝写入
 * 用法：node scripts/test-sqlite-driver.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import initSqlJs from 'sql.js'
import { getDriver, getDriverMeta } from '../server/drivers/index.js'

const require = createRequire(import.meta.url)
const wasmFile = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
const SQL = await initSqlJs({ locateFile: () => wasmFile })

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-sqlite-'))
const file = path.join(dir, 'demo.db')
const backupFile = `${file}.bak`

const seed = new SQL.Database()
seed.run(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    age INTEGER,
    bio TEXT
  );
  CREATE INDEX idx_users_name ON users(name);
  CREATE VIEW adult_users AS SELECT id, name FROM users WHERE age >= 18;
  CREATE TABLE audit_log (id INTEGER PRIMARY KEY, note TEXT);
`)
seed.run(`INSERT INTO users (name, age, bio) VALUES ('tom', 20, 'hello'), ('jerry', 17, NULL);`)
seed.run(`CREATE TRIGGER users_ai AFTER INSERT ON users BEGIN INSERT INTO audit_log(note) VALUES ('new'); END;`)
fs.writeFileSync(file, Buffer.from(seed.export()))
seed.close()
const seedBytes = fs.readFileSync(file)

const conn = { id: 'sqlite-test', driver: 'sqlite', file, host: '', port: 0, user: '', database: '', ssl: false, ssh: { enabled: false } }
const driver = getDriver('sqlite')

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

/** 绕过驱动的缓存，直接读文件里的数据 */
function readFileValue(sql) {
  const db = new SQL.Database(fs.readFileSync(file))
  try {
    return db.exec(sql)?.[0]?.values ?? []
  } finally {
    db.close()
  }
}

try {
  console.log('1. 注册与连接')
  await check('meta：文件型 / 支持编辑', () => {
    const meta = getDriverMeta('sqlite')
    assert.equal(meta.label, 'SQLite')
    assert.equal(meta.form.kind, 'file')
    assert.equal(meta.form.fields[0].key, 'file')
    assert.deepEqual(meta.capabilities.sort(), ['browse', 'ddl', 'edit', 'export', 'index', 'query', 'rollback'])
  })
  await check('test() 返回 SQLite 版本', async () => {
    const result = await driver.test(conn)
    assert.equal(result.ok, true)
    assert.ok(result.serverVersion.startsWith('SQLite '))
  })
  await check('不存在的文件报 400', async () => {
    await assert.rejects(
      () => driver.listTables({ ...conn, id: 'missing', file: path.join(dir, 'nope.db') }, 'main'),
      (err) => err.status === 400 && /不存在/.test(err.message),
    )
  })

  console.log('2. 表 / 列 / 结构')
  await check('listDatabases 返回 main', async () => {
    const dbs = await driver.listDatabases(conn)
    assert.ok(dbs.some((db) => db.name === 'main'))
  })
  await check('listTables：表 + 视图 + 列数', async () => {
    const tables = await driver.listTables(conn, 'main')
    const names = tables.map((table) => table.name)
    assert.ok(names.includes('users'))
    assert.ok(names.includes('audit_log'))
    assert.ok(names.includes('adult_users'))
    const users = tables.find((table) => table.name === 'users')
    assert.equal(users.type, 'table')
    assert.equal(users.columns, 4)
    assert.equal(tables.find((table) => table.name === 'adult_users').type, 'view')
  })
  await check('listColumns：类型 / 非空 / 主键', async () => {
    const columns = await driver.listColumns(conn, 'main', 'main', 'users')
    assert.deepEqual(columns.map((column) => column.name), ['id', 'name', 'age', 'bio'])
    assert.equal(columns[0].key, 'PRI')
    assert.equal(columns[0].dataType, 'INTEGER')
    assert.equal(columns[1].nullable, false)
    assert.equal(columns[2].nullable, true)
  })
  await check('describeTable：列 + 索引 + DDL', async () => {
    const detail = await driver.describeTable(conn, 'main', 'main', 'users')
    assert.equal(detail.name, 'users')
    assert.equal(detail.type, 'table')
    assert.equal(detail.columns.length, 4)
    assert.ok(detail.indexes.some((index) => index.name === 'idx_users_name'))
    assert.ok(detail.ddl.includes('CREATE TABLE users'))
  })
  await check('tableChildren：列 + 索引 + 外键结构', async () => {
    const children = await driver.tableChildren(conn, 'main', 'main', 'users')
    assert.equal(children.columns.length, 4)
    assert.ok(children.indexes.length >= 1)
    assert.ok(children.triggers.some((trigger) => trigger.name === 'users_ai'))
  })

  console.log('3. 查询')
  await check('SELECT 返回行列', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, 'SELECT id, name, age FROM users ORDER BY id'),
    )
    assert.equal(result.kind, 'rows')
    assert.deepEqual(result.columns.map((column) => column.name), ['id', 'name', 'age'])
    assert.deepEqual(result.rows, [
      [1, 'tom', 20],
      [2, 'jerry', 17],
    ])
    assert.equal(result.rowCount, 2)
  })
  await check('PRAGMA 可以查询', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, 'PRAGMA table_info(users)'),
    )
    assert.equal(result.kind, 'rows')
    assert.equal(result.rows.length, 4)
  })
  await check('空表带 target：表头用声明类型而不是 UNKNOWN', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, 'SELECT * FROM audit_log', {
        database: 'main',
        target: { schema: 'main', table: 'audit_log' },
      }),
    )
    assert.equal(result.kind, 'rows')
    assert.equal(result.rowCount, 0)
    assert.deepEqual(result.columns.map((column) => column.name), ['id', 'note'])
    assert.deepEqual(result.columns.map((column) => column.type), ['INTEGER', 'TEXT'])
  })
  await check('搜索能命中表和列', async () => {
    const hits = await driver.searchObjects(conn, 'main', 'name')
    assert.ok(hits.some((item) => item.kind === 'table' || item.kind === 'column'))
    assert.ok(hits.some((item) => item.column === 'name'))
  })

  console.log('4. 写入与落盘')
  await check('runStatement 的 UPDATE 写回文件，并生成 .bak 备份', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, "UPDATE users SET age = 21 WHERE id = 1"),
    )
    assert.equal(result.kind, 'command')
    assert.ok(fs.existsSync(backupFile), '应生成 .bak 备份')
    assert.deepEqual(fs.readFileSync(backupFile), seedBytes, '备份应是写入前的原始文件')
    assert.deepEqual(readFileValue('SELECT age FROM users WHERE id = 1'), [[21]])
    assert.notDeepEqual(fs.readFileSync(file), seedBytes, '原文件应已更新')
  })
  await check('INSERT 走同一条落盘路径', async () => {
    await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, "INSERT INTO users (name, age) VALUES ('spike', 30)"),
    )
    assert.deepEqual(readFileValue("SELECT age FROM users WHERE name = 'spike'"), [[30]])
  })
  await check('DELETE 走同一条落盘路径', async () => {
    await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, "DELETE FROM users WHERE name = 'spike'"),
    )
    assert.deepEqual(readFileValue("SELECT COUNT(*) FROM users WHERE name = 'spike'"), [[0]])
  })

  console.log('5. 行级写（updateRow / insertRow / deleteRows）')
  await check('updateRow 修改并落盘', async () => {
    const result = await driver.updateRow(conn, 'main', {
      schema: 'main',
      table: 'users',
      key: [{ column: 'id', value: 1 }],
      changes: [{ column: 'name', value: 'tommy' }],
    })
    assert.equal(result.affectedRows, 1)
    assert.deepEqual(readFileValue('SELECT name FROM users WHERE id = 1'), [['tommy']])
  })
  await check('updateRow 乐观锁：旧值已变时返回 changed', async () => {
    const result = await driver.updateRow(conn, 'main', {
      schema: 'main',
      table: 'users',
      key: [{ column: 'id', value: 1 }],
      changes: [{ column: 'age', value: 40 }],
      expected: [{ column: 'name', value: '不是这个名字' }],
    })
    assert.equal(result.affectedRows, 0)
    assert.equal(result.reason, 'changed')
    assert.deepEqual(readFileValue('SELECT age FROM users WHERE id = 1'), [[21]], '不应落库')
  })
  await check('insertRow 返回自增 ID 并落盘', async () => {
    const result = await driver.insertRow(conn, 'main', {
      schema: 'main',
      table: 'users',
      values: [
        { column: 'name', value: 'dora' },
        { column: 'age', value: 8 },
      ],
    })
    assert.equal(result.affectedRows, 1)
    assert.ok(result.insertId, '应返回 last_insert_rowid')
    assert.deepEqual(readFileValue('SELECT name FROM users WHERE id = ' + result.insertId), [['dora']])
  })
  await check('deleteRows 删除并落盘', async () => {
    const result = await driver.deleteRows(conn, 'main', {
      schema: 'main',
      table: 'users',
      keys: [[{ column: 'name', value: 'dora' }]],
    })
    assert.equal(result.deletedRows, 1)
    assert.deepEqual(readFileValue("SELECT COUNT(*) FROM users WHERE name = 'dora'"), [[0]])
  })
  await check('视图不可编辑（updateRow 拒绝）', async () => {
    await assert.rejects(
      () =>
        driver.updateRow(conn, 'main', {
          schema: 'main',
          table: 'adult_users',
          key: [{ column: 'id', value: 1 }],
          changes: [{ column: 'name', value: 'x' }],
        }),
      (err) => err.status === 400 && /基础表/.test(err.message),
    )
  })

  console.log('6. 编辑上下文')
  await check('表预览 SELECT 带 target 时返回主键与列元数据', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, 'SELECT * FROM "users" LIMIT 200', {
        target: { schema: 'main', table: 'users' },
      }),
    )
    assert.equal(result.kind, 'rows')
    assert.ok(result.edit, '应返回 edit 上下文')
    assert.deepEqual(result.edit.primaryKey, ['id'])
    assert.ok(result.edit.columnMeta.some((column) => column.name === 'age'))
  })
  await check('没有 target 时不返回编辑上下文', async () => {
    const result = await driver.withClient(conn, 'main', (client) =>
      driver.runStatement(client, 'SELECT * FROM "users" LIMIT 1'),
    )
    assert.equal(result.edit, null)
  })

  console.log('7. DDL（建表 / 改表 / 复制 / 清空 / 删除）')
  await check('建表（自增主键）并落盘', async () => {
    const statements = await driver.buildDdl(conn, 'main', {
      mode: 'create',
      schema: 'main',
      table: 'ddl_demo',
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true, autoIncrement: true },
        { name: 'label', type: 'TEXT', nullable: true },
      ],
    })
    assert.ok(statements[0].includes('CREATE TABLE'))
    assert.ok(statements[0].includes('"id" INTEGER PRIMARY KEY AUTOINCREMENT'))
    await driver.executeDdl(conn, 'main', statements)
    assert.deepEqual(readFileValue("SELECT name FROM sqlite_master WHERE name = 'ddl_demo'"), [['ddl_demo']])
  })
  await check('改表：加列 + 改名', async () => {
    const statements = await driver.buildDdl(conn, 'main', {
      mode: 'alter',
      schema: 'main',
      table: 'ddl_demo',
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true, autoIncrement: true },
        { name: 'renamed', originalName: 'label', type: 'TEXT', nullable: true },
        { name: 'added', type: 'INTEGER', nullable: true },
      ],
    })
    assert.ok(statements.some((sql) => sql.includes('ADD COLUMN "added"')))
    assert.ok(statements.some((sql) => sql.includes('RENAME COLUMN "label" TO "renamed"')))
    await driver.executeDdl(conn, 'main', statements)
    const columns = await driver.listColumns(conn, 'main', 'main', 'ddl_demo')
    assert.deepEqual(columns.map((column) => column.name), ['id', 'renamed', 'added'])
  })
  await check('复制表 / 清空 / 删除对象', async () => {
    const copy = await driver.copyTable(conn, 'main', {
      schema: 'main',
      table: 'ddl_demo',
      newTable: 'ddl_copy',
      withData: false,
    })
    assert.ok(copy.statements[0].includes('CREATE TABLE'))
    await driver.insertRow(conn, 'main', {
      schema: 'main',
      table: 'ddl_copy',
      values: [{ column: 'renamed', value: 'x' }],
    })
    const truncated = await driver.truncateTable(conn, 'main', { schema: 'main', table: 'ddl_copy' })
    assert.ok(truncated.sql.startsWith('DELETE FROM'))
    assert.deepEqual(readFileValue('SELECT COUNT(*) FROM ddl_copy'), [[0]])
    const dropped = await driver.dropObject(conn, 'main', { type: 'table', name: 'ddl_copy' })
    assert.ok(dropped.sql.includes('DROP TABLE'))
    await driver.dropObject(conn, 'main', { type: 'table', name: 'ddl_demo' })
    assert.deepEqual(readFileValue("SELECT name FROM sqlite_master WHERE name IN ('ddl_demo','ddl_copy')"), [])
  })
  await check('SQLite 改列类型给明确提示（不静默）', async () => {
    await assert.rejects(
      () =>
        driver.buildDdl(conn, 'main', {
          mode: 'alter',
          schema: 'main',
          table: 'users',
          columns: [
            { name: 'id', type: 'INTEGER', nullable: false },
            { name: 'name', type: 'TEXT NOT NULL', nullable: false },
          ],
        }),
      (err) => /SQLite 不支持直接修改列/.test(err.message),
    )
  })

  console.log('8. 索引设计')
  await check('建索引 → 列表 → 改名 → 删除（都落盘）', async () => {
    await driver.applyIndexChanges(conn, 'main', 'main', 'users', [
      { op: 'add', name: 'idx_users_age', columns: [{ name: 'age', desc: true }], unique: false },
    ])
    let indexes = await driver.tableIndexes(conn, 'main', 'main', 'users')
    const created = indexes.find((index) => index.name === 'idx_users_age')
    assert.ok(created, '新索引应出现在列表里')
    assert.deepEqual(created.columns.map((column) => column.name), ['age'])
    assert.equal(created.columns[0].desc, true)
    assert.ok(indexes.some((index) => index.name === 'idx_users_name' && index.columns[0].name === 'name'))

    await driver.applyIndexChanges(conn, 'main', 'main', 'users', [
      { op: 'modify', name: 'idx_users_age2', originalName: 'idx_users_age', columns: [{ name: 'age' }] },
    ])
    indexes = await driver.tableIndexes(conn, 'main', 'main', 'users')
    assert.ok(indexes.some((index) => index.name === 'idx_users_age2'), '改名后的索引存在')
    assert.ok(!indexes.some((index) => index.name === 'idx_users_age'), '旧索引已删除')

    await driver.applyIndexChanges(conn, 'main', 'main', 'users', [{ op: 'drop', name: 'idx_users_age2' }])
    indexes = await driver.tableIndexes(conn, 'main', 'main', 'users')
    assert.ok(!indexes.some((index) => index.name === 'idx_users_age2'), '索引已删除')
    // 落盘：直接读文件确认索引不在了
    const db = new SQL.Database(fs.readFileSync(file))
    const names = db.exec("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_users_%'")?.[0]?.values ?? []
    db.close()
    assert.ok(!names.some((row) => row[0] === 'idx_users_age2'), '文件里也没有该索引')
  })

  console.log('9. 写保护：文件被外部改动')
  await check('mtime 不一致时拒绝写入（409）', async () => {
    await driver.withClient(conn, 'main', async (client) => {
      // 会话已经打开（entry 里记着旧 mtime），此时外部改文件 → 写回前必须发现
      const future = new Date(Date.now() + 5000)
      fs.utimesSync(file, future, future)
      await assert.rejects(
        () => driver.runStatement(client, 'UPDATE users SET age = 99 WHERE id = 2'),
        (err) => err.status === 409 && /已被其他程序修改/.test(err.message),
      )
    })
    driver.clearCaches?.()
  })
} finally {
  driver.clearCaches?.()
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log('')
console.log(`✅ SQLite 驱动 ${passed} 项全部通过`)
process.exit(0)
