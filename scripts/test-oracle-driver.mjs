/**
 * Oracle 驱动单测（不需要真实 Oracle 实例）：
 *   - meta / 能力 / 注册
 *   - runStatement 把 oracledb 的 metaData/rows 转成应用的 rows 结构
 *   - 0 行仍保留列、DML 转 command
 *   - 连不上时 test() 抛错
 *
 * 用法：node scripts/test-oracle-driver.mjs
 */
import assert from 'node:assert/strict'
import { getDriver, getDriverMeta } from '../server/drivers/index.js'
import {
  runStatement,
  ownerOf,
  loadUsers,
  loadGrants,
  executeUserStatements,
} from '../server/drivers/oracle.js'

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

console.log('1. 注册信息')
await check('Oracle 元数据正确', () => {
  const meta = getDriverMeta('oracle')
  assert.equal(meta.label, 'Oracle')
  assert.equal(meta.defaultPort, 1521)
  assert.equal(meta.defaultUser, 'system')
  assert.equal(meta.quote, '"')
  assert.equal(meta.form.kind, 'network')
  assert.equal(meta.form.fields.find((field) => field.key === 'database').label, '服务名 / SID')
  assert.deepEqual(meta.capabilities.sort(), ['browse', 'ddl', 'diagnose', 'edit', 'export', 'index', 'query', 'rollback', 'users'])
})
await check('getDriver 返回 oracle 模块', () => {
  const driver = getDriver('ORACLE')
  assert.equal(driver.meta.id, 'oracle')
  assert.equal(typeof driver.test, 'function')
  assert.equal(typeof driver.runStatement, 'function')
  assert.equal(typeof driver.updateRow, 'function')
})
await check('buildUserSql 生成 CREATE USER + GRANT', () => {
  const statements = getDriver('oracle').buildUserSql({
    mode: 'create',
    name: 'TEST_USER',
    password: "p'w",
    serverPrivileges: ['CONNECT', 'RESOURCE'],
  })
  assert.equal(statements[0], `CREATE USER "TEST_USER" IDENTIFIED BY "p'w"`)
  assert.ok(statements.includes('GRANT CONNECT TO "TEST_USER"'))
  assert.ok(statements.includes('GRANT RESOURCE TO "TEST_USER"'))
})
await check('Oracle 密码中的双引号会正确转义', () => {
  const statements = getDriver('oracle').buildUserSql({
    mode: 'create',
    name: 'TEST_USER',
    password: 'p"w',
  })
  assert.equal(statements[0], `CREATE USER "TEST_USER" IDENTIFIED BY "p""w"`)
})
await check('修改 Oracle 用户密码使用 quoted identifier 语法', () => {
  const statements = getDriver('oracle').buildUserSql({
    mode: 'update',
    name: 'TEST_USER',
    password: "p'w",
  })
  assert.equal(statements[0], `ALTER USER "TEST_USER" IDENTIFIED BY "p'w"`)
})

await check('dropUser 确认名不一致直接 400', async () => {
  await assert.rejects(
    () => getDriver('oracle').dropUser({}, { name: 'a', confirmName: 'b' }),
    (err) => err.status === 400 && /确认名不一致/.test(err.message),
  )
})

await check('killSession 非法会话号直接 400', async () => {
  await assert.rejects(
    () => getDriver('oracle').killSession({}, 'SYSTEM', 0),
    (err) => err.status === 400 && /会话号不合法/.test(err.message),
  )
})

await check('schema 解析：服务名不能当 schema（ORA-01435 回归）', () => {
  const conn = { user: 'system', database: 'FREEPDB1' }
  assert.equal(ownerOf(conn, 'FREEPDB1'), 'SYSTEM', '服务名回退到登录用户同名 schema')
  assert.equal(ownerOf(conn, 'freepdb1'), 'SYSTEM', '大小写不敏感')
  assert.equal(ownerOf(conn, 'APP'), 'APP', '真正选中的 schema 原样使用')
  assert.equal(ownerOf(conn, ''), 'SYSTEM', '没选 schema 时回退登录用户')
  assert.equal(ownerOf({ user: 'scott', database: 'ORCL' }, 'ORCL'), 'SCOTT')
})

function fakeClient(execute) {
  return { execute }
}

/** 按 SQL 返回结果的假 Oracle 连接（loadUsers / loadGrants 只用到 execute） */
function fakeOracleConnection(handler) {
  return {
    async execute(sql, binds) {
      return handler(String(sql), binds || {})
    },
  }
}

await check('权限不足时 loadUsers 退回 ALL_USERS 并标记受限', async () => {
  const connection = fakeOracleConnection((sql) => {
    if (/FROM dba_users/i.test(sql)) throw new Error('ORA-01031: insufficient privileges')
    if (/FROM all_users/i.test(sql)) return { rows: [{ USERNAME: 'APP' }, { USERNAME: 'USER' }] }
    return { rows: [] }
  })
  const result = await loadUsers(connection)
  assert.equal(result.limited, true)
  assert.deepEqual(result.rows.map((row) => row.USERNAME), ['APP', 'USER'])
})

await check('DBA_USERS 可读时 loadUsers 不标记受限', async () => {
  const connection = fakeOracleConnection((sql) => {
    if (/oracle_maintained/i.test(sql)) throw new Error('ORA-00904: invalid identifier')
    if (/FROM dba_users/i.test(sql)) {
      return { rows: [{ USERNAME: 'APP', ACCOUNT_STATUS: 'OPEN', DEFAULT_TABLESPACE: 'USERS' }] }
    }
    return { rows: [] }
  })
  const result = await loadUsers(connection)
  assert.equal(result.limited, false)
  assert.equal(result.rows[0].USERNAME, 'APP')
})

await check('读不到 DBA 权限视图时 loadGrants 不抛 ORA-01031，返回 permissionLimited', async () => {
  const connection = fakeOracleConnection((sql) => {
    if (/dba_sys_privs|dba_role_privs|dba_tab_privs/i.test(sql)) {
      throw new Error('ORA-01031: insufficient privileges')
    }
    if (/SELECT USER AS user_name/i.test(sql)) return { rows: [{ USER_NAME: 'APP' }] }
    if (/session_privs/i.test(sql)) return { rows: [] }
    if (/session_roles/i.test(sql)) return { rows: [] }
    return { rows: [] }
  })
  const detail = await loadGrants(connection, 'OTHER')
  assert.equal(detail.permissionLimited, true)
  assert.match(detail.limitedReason, /DBA_SYS_PRIVS/)
  assert.deepEqual(detail.available.server, [])
})

await check('可授予清单不含 SYSDBA（普通 DBA 授不了）', async () => {
  const connection = fakeOracleConnection((sql) => {
    if (/dba_sys_privs/i.test(sql)) return { rows: [{ PRIVILEGE: 'CREATE SESSION' }] }
    if (/dba_role_privs/i.test(sql)) return { rows: [{ GRANTED_ROLE: 'DBA' }] }
    if (/dba_tab_privs/i.test(sql)) return { rows: [] }
    if (/session_privs/i.test(sql)) return { rows: [{ PRIVILEGE: 'GRANT ANY ROLE' }] }
    if (/session_roles/i.test(sql)) return { rows: [{ ROLE: 'DBA' }] }
    return { rows: [] }
  })
  const detail = await loadGrants(connection, 'APP')
  assert.equal(detail.permissionLimited, false)
  assert.ok(detail.available.server.includes('CONNECT'))
  assert.ok(!detail.available.server.includes('SYSDBA'))
})

await check('部分执行失败时错误信息带出已执行条数', async () => {
  const client = {
    async execute(sql) {
      if (/^GRANT/i.test(sql)) throw new Error('ORA-01924: role not granted or does not exist')
      return { rows: [] }
    },
  }
  await assert.rejects(
    () =>
      executeUserStatements(client, [
        'CREATE USER "A" IDENTIFIED BY "p"',
        'GRANT SYSDBA TO "A"',
      ]),
    (err) =>
      /前 1 条语句已执行/.test(err.message) &&
      err.executed.length === 1 &&
      err.failedSql === 'GRANT SYSDBA TO "A"',
  )
})

await check('buildDdl（create）生成 Oracle 建表语句，不连库', async () => {
  const statements = await getDriver('oracle').buildDdl({}, 'HR', {
    mode: 'create',
    schema: 'HR',
    table: 'T',
    columns: [
      { name: 'ID', type: 'NUMBER(10)', nullable: false, primaryKey: true },
      { name: 'NAME', type: 'VARCHAR2(50)', nullable: true },
    ],
  })
  assert.match(statements[0], /^CREATE TABLE "HR"\."T"/)
  assert.match(statements[0], /"ID" NUMBER\(10\) NOT NULL/)
  assert.match(statements[0], /PRIMARY KEY \("ID"\)/)
})

await check('带 target 的 SELECT 返回 edit 上下文（假 connection）', async () => {
  const connection = fakeMetaConnection()
  const client = {
    connection,
    async execute(sql) {
      if (/^SELECT \* FROM "T"/i.test(sql)) {
        return {
          metaData: [{ name: 'ID', dbTypeName: 'NUMBER' }, { name: 'NAME', dbTypeName: 'VARCHAR2' }],
          rows: [{ ID: 1, NAME: 'tom' }],
        }
      }
      return connection.execute(sql, {})
    },
  }
  const result = await runStatement(client, 'SELECT * FROM "T"', { target: { schema: 'SYSTEM', table: 'T' } })
  assert.ok(result.edit, '应返回 edit 上下文')
  assert.deepEqual(result.edit.primaryKey, ['ID'])
  assert.equal(result.edit.columnMeta.find((column) => column.name === 'NAME').dataType, 'varchar2(50)')
})

/** 假 connection：按 SQL 返回 edit 上下文需要的主键 / 列 / 表类型 */
function fakeMetaConnection() {
  return {
    async execute(sql) {
      if (/FROM all_tab_columns c/i.test(sql)) {
        return {
          rows: [
            {
              COLUMN_NAME: 'ID',
              DATA_TYPE: 'NUMBER',
              DATA_LENGTH: 22,
              DATA_PRECISION: null,
              DATA_SCALE: null,
              NULLABLE: 'N',
              DATA_DEFAULT: null,
              COMMENTS: null,
              COLUMN_KEY: 'PRI',
            },
            {
              COLUMN_NAME: 'NAME',
              DATA_TYPE: 'VARCHAR2',
              DATA_LENGTH: 50,
              DATA_PRECISION: null,
              DATA_SCALE: null,
              NULLABLE: 'Y',
              DATA_DEFAULT: null,
              COMMENTS: null,
              COLUMN_KEY: '',
            },
          ],
        }
      }
      if (/FROM all_tables/i.test(sql)) return { rows: [{ KIND: 'table' }] }
      if (/FROM all_constraints cons/i.test(sql)) return { rows: [{ COLUMN_NAME: 'ID' }] }
      return { rows: [] }
    },
  }
}

console.log('2. runStatement 结果转换')
await check('SELECT 行 → rows（列名统一大写，值 JSON 安全）', async () => {
  const client = fakeClient(async () => ({
    metaData: [
      { name: 'ID', dbTypeName: 'NUMBER' },
      { name: 'NAME', dbTypeName: 'VARCHAR2' },
    ],
    rows: [
      { ID: 1, NAME: 'tom' },
      { ID: 2, NAME: 'jerry' },
    ],
  }))
  const result = await runStatement(client, 'select id, name from users')
  assert.equal(result.kind, 'rows')
  assert.equal(result.command, 'SELECT')
  assert.deepEqual(result.columns, [
    { name: 'ID', type: 'NUMBER' },
    { name: 'NAME', type: 'VARCHAR2' },
  ])
  assert.deepEqual(result.rows, [[1, 'tom'], [2, 'jerry']])
  assert.equal(result.rowCount, 2)
  assert.equal(result.edit, null)
})

await check('SELECT 0 行仍保留列信息', async () => {
  const client = fakeClient(async () => ({
    metaData: [{ name: 'ID', dbTypeName: 'NUMBER' }],
    rows: [],
  }))
  const result = await runStatement(client, 'select id from empty_table')
  assert.equal(result.kind, 'rows')
  assert.equal(result.rowCount, 0)
  assert.deepEqual(result.columns, [{ name: 'ID', type: 'NUMBER' }])
})

await check('DML → command（rowsAffected）', async () => {
  const client = fakeClient(async () => ({ rowsAffected: 3, metaData: [] }))
  const result = await runStatement(client, 'update users set name = name')
  assert.equal(result.kind, 'command')
  assert.equal(result.affectedRows, 3)
  assert.equal(result.rowCount, 0)
})

await check('Oracle 错误保留 ORA 信息', async () => {
  const client = fakeClient(async () => {
    throw new Error("ORA-00942: table or view does not exist")
  })
  await assert.rejects(
    () => runStatement(client, 'select * from missing_table'),
    (err) => /ORA-00942/.test(err.message),
  )
})

console.log('3. 连不上时的错误路径')
await check('test() 对关闭端口抛错（不挂起）', async () => {
  const conn = {
    id: 'test-oracle',
    driver: 'oracle',
    host: '127.0.0.1',
    port: 1,
    user: 'system',
    password: 'x',
    database: 'ORCL',
    ssl: false,
    ssh: { enabled: false },
  }
  await assert.rejects(() => getDriver('oracle').test(conn))
})

console.log('')
console.log(`✅ Oracle 驱动 ${passed} 项全部通过`)
process.exit(0)
