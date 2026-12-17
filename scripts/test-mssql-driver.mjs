/**
 * SQL Server 驱动单测（不需要真实 SQL Server）：
 *   - meta / 能力 / 注册
 *   - runStatement 把 mssql 返回值转成应用统一的 rows / command 结构
 *   - 0 行结果保留列信息
 *   - 登录 / 网络错误转中文提示
 *   - T-SQL 的 #temp 不被当成 MySQL 注释
 *   - 连不上时 test() 抛错（不会卡死）
 *
 * 用法：node scripts/test-mssql-driver.mjs
 */
import assert from 'node:assert/strict'
import { getDriver, getDriverMeta } from '../server/drivers/index.js'
import { parseShowplanRows, runStatement } from '../server/drivers/mssql.js'
import { splitSql } from '../server/sql/split.js'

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
await check('SQL Server 元数据正确', () => {
  const meta = getDriverMeta('mssql')
  assert.equal(meta.label, 'SQL Server')
  assert.equal(meta.defaultPort, 1433)
  assert.equal(meta.defaultUser, 'sa')
  assert.equal(meta.quote, '[')
  assert.equal(meta.form.kind, 'network')
  assert.deepEqual(meta.capabilities.sort(), ['browse', 'ddl', 'diagnose', 'edit', 'export', 'index', 'query', 'rollback', 'users'])
})
await check('getDriver 返回 mssql 模块', () => {
  const driver = getDriver('MSSQL')
  assert.equal(driver.meta.id, 'mssql')
  assert.equal(typeof driver.test, 'function')
  assert.equal(typeof driver.runStatement, 'function')
  assert.equal(typeof driver.updateRow, 'function')
  assert.equal(typeof driver.insertRow, 'function')
  assert.equal(typeof driver.deleteRows, 'function')
})
await check('buildUserSql 生成 CREATE LOGIN + 服务器角色', () => {
  const statements = getDriver('mssql').buildUserSql({
    mode: 'create',
    name: 'test_user',
    password: "p'w",
    serverPrivileges: ['sysadmin'],
  })
  assert.equal(statements[0], "CREATE LOGIN [test_user] WITH PASSWORD = 'p''w', CHECK_POLICY = OFF")
  assert.ok(statements.includes('ALTER SERVER ROLE [sysadmin] ADD MEMBER [test_user]'))
})

await check('dropUser 确认名不一致直接 400', async () => {
  await assert.rejects(
    () => getDriver('mssql').dropUser({}, { name: 'a', confirmName: 'b' }),
    (err) => err.status === 400 && /确认名不一致/.test(err.message),
  )
})

await check('killSession 非法会话号直接 400', async () => {
  await assert.rejects(
    () => getDriver('mssql').killSession({}, 'db', 0),
    (err) => err.status === 400 && /会话号不合法/.test(err.message),
  )
})

/** 造一个最小的 request 客户端 */
function fakeClient(queryImpl) {
  return { request: () => ({ query: queryImpl }) }
}

console.log('2. runStatement 结果转换')
await check('SELECT 行 → rows（列按 index 排序，值 JSON 安全）', async () => {
  const recordset = [{ name: 'tom', age: 3 }]
  recordset.columns = {
    age: { name: 'age', index: 1, type: { name: 'Int' } },
    name: { name: 'name', index: 0, type: { name: 'NVarChar' } },
  }
  const client = fakeClient(async () => ({ recordsets: [recordset], rowsAffected: [] }))
  const result = await runStatement(client, 'select name, age from t')
  assert.equal(result.kind, 'rows')
  assert.equal(result.command, 'SELECT')
  assert.deepEqual(result.columns.map((column) => column.name), ['name', 'age'])
  assert.deepEqual(result.columns.map((column) => column.type), ['NVARCHAR', 'INT'])
  assert.deepEqual(result.rows, [['tom', 3]])
  assert.equal(result.rowCount, 1)
  assert.equal(result.edit, null)
})

await check('SELECT 0 行仍保留列信息', async () => {
  const recordset = []
  recordset.columns = { id: { name: 'id', index: 0, type: { name: 'Int' } } }
  const client = fakeClient(async () => ({ recordsets: [recordset], rowsAffected: [] }))
  const result = await runStatement(client, 'select id from empty_table')
  assert.equal(result.kind, 'rows')
  assert.equal(result.rowCount, 0)
  assert.deepEqual(result.columns, [{ name: 'id', type: 'INT' }])
})

await check('UPDATE → command（rowsAffected 求和）', async () => {
  const client = fakeClient(async () => ({ recordsets: [], rowsAffected: [2] }))
  const result = await runStatement(client, 'update t set x = 1')
  assert.equal(result.kind, 'command')
  assert.equal(result.affectedRows, 2)
  assert.equal(result.rowCount, 0)
})

await check('登录失败转中文提示', async () => {
  const client = fakeClient(async () => {
    const err = new Error('Login failed for user')
    err.code = 'ELOGIN'
    throw err
  })
  await assert.rejects(
    () => runStatement(client, 'select 1'),
    (err) => /登录失败/.test(err.message),
  )
})

await check('网络错误转中文提示', async () => {
  const client = fakeClient(async () => {
    const err = new Error('Failed to connect')
    err.code = 'ESOCKET'
    throw err
  })
  await assert.rejects(
    () => runStatement(client, 'select 1'),
    (err) => /无法连接到 SQL Server/.test(err.message),
  )
})

console.log('3. 行级写操作的入参校验（不连库就拒绝，避免拼出无条件 UPDATE/DELETE）')
await check('updateRow 缺主键直接 400', async () => {
  await assert.rejects(
    () => getDriver('mssql').updateRow({ id: 'x', driver: 'mssql' }, 'db', { schema: 'dbo', table: 't', key: [], changes: [{ column: 'a', value: 1 }] }),
    (err) => err.status === 400 && /缺少主键值/.test(err.message),
  )
})
await check('deleteRows 空 keys 直接 400', async () => {
  await assert.rejects(
    () => getDriver('mssql').deleteRows({ id: 'x', driver: 'mssql' }, 'db', { schema: 'dbo', table: 't', keys: [] }),
    (err) => err.status === 400 && /没有要删除的行/.test(err.message),
  )
})
await check('insertRow 空 values 直接 400', async () => {
  await assert.rejects(
    () => getDriver('mssql').insertRow({ id: 'x', driver: 'mssql' }, 'db', { schema: 'dbo', table: 't', values: [] }),
    (err) => err.status === 400 && /没有要插入的列/.test(err.message),
  )
})

await check('buildDdl（create）生成 T-SQL 建表语句，不连库', async () => {
  const statements = await getDriver('mssql').buildDdl({}, 'db', {
    mode: 'create',
    schema: 'dbo',
    table: 't',
    columns: [
      { name: 'id', type: 'int', nullable: false, primaryKey: true },
      { name: 'name', type: 'nvarchar(50)', nullable: true },
    ],
  })
  assert.match(statements[0], /^CREATE TABLE \[dbo\]\.\[t\]/)
  assert.match(statements[0], /\[id\] int NOT NULL/)
  assert.match(statements[0], /PRIMARY KEY \(\[id\]\)/)
})

await check('带 target 的 SELECT 返回 edit 上下文（假 pool）', async () => {
  const pool = fakeEditPool()
  const recordset = [{ id: 1, name: 'tom' }]
  recordset.columns = {
    id: { name: 'id', index: 0, type: { name: 'Int' } },
    name: { name: 'name', index: 1, type: { name: 'NVarChar' } },
  }
  const client = {
    pool,
    request: () => ({ async query() { return { recordsets: [recordset], rowsAffected: [] } } }),
  }
  const result = await runStatement(client, 'select * from t', { target: { schema: 'dbo', table: 't' } })
  assert.ok(result.edit, '应返回 edit 上下文')
  assert.deepEqual(result.edit.primaryKey, ['id'])
  assert.deepEqual(result.edit.columns, ['id', 'name'])
  assert.equal(result.edit.columnMeta.find((column) => column.name === 'name').dataType, 'nvarchar(50)')
})

await check('没有 target 时 SELECT 的 edit 为 null', async () => {
  const recordset = [{ id: 1 }]
  recordset.columns = { id: { name: 'id', index: 0, type: { name: 'Int' } } }
  const client = { request: () => ({ async query() { return { recordsets: [recordset], rowsAffected: [] } } }) }
  const result = await runStatement(client, 'select * from t')
  assert.equal(result.edit, null)
})

/** 假 pool：按 SQL 内容返回 edit 上下文需要的三类元数据查询结果 */
function fakeEditPool() {
  return {
    request() {
      const request = {
        inputs: {},
        input(name, type, value) {
          request.inputs[name] = value ?? type
          return request
        },
        async query(sql) {
          // 列信息查询里也带 TABLE_CONSTRAINTS 子查询，必须先判断 COLUMNS
          if (/INFORMATION_SCHEMA\.COLUMNS/i.test(sql)) {
            return {
              recordset: [
                {
                  COLUMN_NAME: 'id',
                  DATA_TYPE: 'int',
                  IS_NULLABLE: 'NO',
                  COLUMN_DEFAULT: null,
                  CHARACTER_MAXIMUM_LENGTH: null,
                  NUMERIC_PRECISION: null,
                  NUMERIC_SCALE: null,
                  COLUMN_COMMENT: null,
                  COLUMN_KEY: 'PRI',
                },
                {
                  COLUMN_NAME: 'name',
                  DATA_TYPE: 'nvarchar',
                  IS_NULLABLE: 'YES',
                  COLUMN_DEFAULT: null,
                  CHARACTER_MAXIMUM_LENGTH: 50,
                  NUMERIC_PRECISION: null,
                  NUMERIC_SCALE: null,
                  COLUMN_COMMENT: null,
                  COLUMN_KEY: '',
                },
              ],
            }
          }
          if (/INFORMATION_SCHEMA\.TABLES/i.test(sql)) {
            return { recordset: [{ TABLE_TYPE: 'BASE TABLE' }] }
          }
          if (/INFORMATION_SCHEMA\.TABLE_CONSTRAINTS/i.test(sql)) {
            return { recordset: [{ COLUMN_NAME: 'id' }] }
          }
          return { recordset: [] }
        },
      }
      return request
    },
  }
}

await check('SHOWPLAN 行解析：扫描方式 / 索引 / 警告', () => {
  const { scan, warnings } = parseShowplanRows([
    {
      StmtText: 'SELECT * FROM [dbo].[t]',
      PhysicalOp: 'Clustered Index Scan',
      Argument: 'OBJECT:([master].[dbo].[t].[PK_t])',
      EstimateRows: 1000,
    },
    {
      StmtText: '|--Table Scan',
      PhysicalOp: 'Table Scan',
      Argument: 'OBJECT:([master].[dbo].[u])',
      EstimateRows: 50,
    },
    { StmtText: 'root', PhysicalOp: null, Argument: null },
  ])
  assert.equal(scan.length, 2)
  assert.equal(scan[0].table, 't')
  assert.equal(scan[0].key, 'PK_t')
  assert.equal(scan[0].rowsExamined, 1000)
  assert.ok(warnings.some((item) => /聚集索引扫描/.test(item)))
  assert.ok(warnings.some((item) => /全表扫描/.test(item)))
})

console.log('4. T-SQL 分号拆分')
await check('#temp 表名不会被当成注释', () => {
  const statements = splitSql('SELECT * FROM #tmp;\nSELECT 2', 'mssql')
  assert.equal(statements.length, 2)
  assert.ok(statements[0].includes('#tmp'))
})
await check('MySQL 的 # 注释仍然生效（回归）', () => {
  const statements = splitSql('SELECT 1 # 注释\n;\nSELECT 2', 'mysql')
  assert.equal(statements.length, 2)
  assert.ok(statements[0].includes('# 注释'))
})
await check('SQL Server 的 DELIMITER 不作为指令', () => {
  const statements = splitSql('DELIMITER //\nSELECT 1;', 'mssql')
  assert.equal(statements.length, 1)
  assert.ok(statements[0].includes('DELIMITER'))
})

console.log('5. 连不上时的错误路径')
await check('test() 对关闭端口抛错（不挂起）', async () => {
  const conn = {
    id: 'test-mssql',
    driver: 'mssql',
    host: '127.0.0.1',
    port: 1,
    user: 'sa',
    password: 'x',
    database: 'master',
    ssl: false,
    ssh: { enabled: false },
  }
  await assert.rejects(() => getDriver('mssql').test(conn))
})

console.log('')
console.log(`✅ SQL Server 驱动 ${passed} 项全部通过`)
process.exit(0)
