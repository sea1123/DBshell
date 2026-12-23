/**
 * test-dameng-loader.mjs 的子进程：在设置了 DBSHELL_DMDB_PATH / DBSHELL_DATA 的
 * 环境里重新加载驱动注册表，验证假 dmdb 会被自动注册。
 */
import assert from 'node:assert/strict'

const drivers = await import('../server/drivers/index.js')

const meta = drivers.listDriverMetas().find((item) => item.id === 'dameng')
assert.ok(meta, '缺少达梦 meta')
assert.equal(meta.installed, true, '假 dmdb 应被识别为已安装')

const driver = drivers.getDriver('dameng')
const conn = {
  id: 'fake-dameng',
  driver: 'dameng',
  host: '127.0.0.1',
  port: 5236,
  user: 'SYSDBA',
  password: 'SYSDBA',
  database: '',
  ssl: false,
  ssh: { enabled: false },
}

const result = await driver.test(conn)
assert.equal(result.ok, true)
assert.ok(String(result.serverVersion).includes('DM Database'), result.serverVersion)

const databases = await driver.listDatabases(conn)
assert.deepEqual(databases.map((item) => item.name), ['DMHR', 'SYSDBA', 'test'])
assert.equal(databases.find((item) => item.name === 'test').system, false, 'test 模式不应标成系统模式')

// 空结果集：必须传 extendedMetaData，否则 dmdb 的 metaData 只有列名，表头会显示 UNKNOWN
const emptyResult = await driver.withClient(conn, 'SYSDBA', (client) =>
  driver.runStatement(client, 'SELECT ID, NAME FROM "SYSDBA"."EMPTY_T" WHERE 1 = 0', { database: 'SYSDBA' }),
)
assert.equal(emptyResult.kind, 'rows')
assert.equal(emptyResult.rowCount, 0)
assert.deepEqual(emptyResult.columns, [
  { name: 'ID', type: 'INT' },
  { name: 'NAME', type: 'VARCHAR' },
])

// 列注释优先查 DBA_COL_COMMENTS（ALL_COL_COMMENTS 在 SYSDBA 下 owner 会错）
const listedColumns = await driver.listColumns(conn, 'SYSDBA', 'SYSDBA', 'T')
assert.equal(listedColumns.find((column) => column.name === 'ID').comment, '主键')
assert.equal(listedColumns.find((column) => column.name === 'NAME').comment, '名称')

// 数据编辑：假 dmdb 对 UPDATE / INSERT / DELETE 返回 rowsAffected=1
const updateResult = await driver.updateRow(conn, 'SYSDBA', {
  schema: 'SYSDBA',
  table: 'T',
  key: [{ column: 'ID', value: 1 }],
  changes: [{ column: 'NAME', value: 'x' }],
})
assert.equal(updateResult.affectedRows, 1, 'updateRow 应返回 1 行')

const insertResult = await driver.insertRow(conn, 'SYSDBA', {
  schema: 'SYSDBA',
  table: 'T',
  values: [{ column: 'NAME', value: 'y' }],
})
assert.equal(insertResult.affectedRows, 1, 'insertRow 应返回 1 行')

const deleteResult = await driver.deleteRows(conn, 'SYSDBA', {
  schema: 'SYSDBA',
  table: 'T',
  keys: [[{ column: 'ID', value: 1 }]],
})
assert.equal(deleteResult.deletedRows, 1, 'deleteRows 应返回 1 行')

// 表预览 SELECT 带 target → 结果集应带回 edit 上下文（主键 + 列元数据）
const statement = await driver.withClient(conn, 'SYSDBA', (client) =>
  driver.runStatement(client, 'SELECT * FROM "SYSDBA"."T"', {
    database: 'SYSDBA',
    target: { schema: 'SYSDBA', table: 'T' },
  }),
)
assert.equal(statement.kind, 'rows')
assert.ok(statement.edit, '应返回 edit 上下文')
assert.equal(statement.edit.table, 'T')
assert.deepEqual(statement.edit.primaryKey, ['ID'])
assert.ok(statement.edit.columnMeta.some((column) => column.name === 'NAME'))

// DDL 生成（create 不需要真连库）
const ddl = await driver.buildDdl(conn, 'SYSDBA', {
  mode: 'create',
  schema: 'SYSDBA',
  table: 'T2',
  columns: [
    { name: 'ID', type: 'INT', nullable: false, primaryKey: true },
    { name: 'NAME', type: 'VARCHAR(50)', nullable: true },
  ],
})
assert.match(ddl[0], /^CREATE TABLE "SYSDBA"\."T2"/)
assert.match(ddl[0], /PRIMARY KEY \("ID"\)/)

// 用户 SQL：DM 的密码必须用双引号（quoted identifier），不能是单引号字符串
const createUserSql = driver.buildUserSql({
  mode: 'create',
  name: 'TEST_USER',
  password: `p'w`,
  serverPrivileges: ['CREATE SESSION'],
})
assert.equal(createUserSql[0], `CREATE USER "TEST_USER" IDENTIFIED BY "p'w"`)
assert.equal(createUserSql[1], 'GRANT CREATE SESSION TO "TEST_USER"')
const updateUserSql = driver.buildUserSql({
  mode: 'update',
  name: 'TEST_USER',
  password: 'p"w',
  locked: true,
})
assert.equal(updateUserSql[0], 'ALTER USER "TEST_USER" IDENTIFIED BY "p""w"')
assert.equal(updateUserSql[1], 'ALTER USER "TEST_USER" ACCOUNT LOCK')

// 诊断：killSession 只做参数校验（假连接不做真实 KILL）
await assert.rejects(
  () => driver.killSession(conn, 'SYSDBA', 0),
  (err) => err.status === 400 && /会话号不合法/.test(err.message),
)

// 诊断：EXPLAIN FOR 返回计划文本（假 dmdb 给两行计划）
const plan = await driver.explain(conn, 'SYSDBA', 'SELECT 1 FROM DUAL')
assert.equal(plan.available, true, 'explain 应返回可用计划')
assert.ok(plan.text.length >= 1, 'explain 应有可读文本')
assert.ok(plan.text.some((line) => /NSET2/.test(line)), 'explain 文本包含操作符')

// 手动装好驱动后可以重新检测（不用重启）
assert.equal(drivers.reloadExternalDrivers(), true, 'reloadExternalDrivers 应重新注册假 dmdb')

console.log('FAKE-DM-OK')
process.exit(0)
