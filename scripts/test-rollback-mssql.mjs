/**
 * SQL Server CDC 回滚：假 client 单测（不连 SQL Server）。
 *
 * 锁住：
 *   - Express / 未开 CDC / 已开但没捕获实例 三种状态的说明
 *   - CDC 变更行的逆操作（删→插、插→删、更新→写回前像）
 *   - 自增列、无主键的降级提示
 */
import assert from 'node:assert/strict'
import { collectCdcInfo, planCdcStatements } from '../server/drivers/mssql.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    failed += 1
    console.log(`   ✗ ${name}`)
    console.log(`     ${err?.message || err}`)
  }
}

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

function fakeClient({ edition = 'Express Edition', cdcEnabled = false, tables = [] } = {}) {
  return {
    request() {
      const request = {
        input() {
          return request
        },
        async query(sql) {
          const text = String(sql)
          if (/SERVERPROPERTY\('Edition'\)/i.test(text)) {
            return { recordset: [{ edition, version: '16.0.1000.6', is_sa: 0, is_dbo: 1 }] }
          }
          if (/sys\.databases/i.test(text)) {
            return { recordset: [{ is_cdc_enabled: cdcEnabled ? 1 : 0 }] }
          }
          if (/cdc\.change_tables/i.test(text)) {
            return { recordset: tables }
          }
          throw new Error(`未预期的 SQL：${text.slice(0, 100)}`)
        },
      }
      return request
    },
  }
}

console.log('SQL Server CDC 回滚单测')

await checkAsync('Express：说明不支持 CDC，并给快照/备份替代方案', async () => {
  const info = await collectCdcInfo(fakeClient({ edition: 'Express Edition' }), 'test')
  assert.equal(info.available, false)
  assert.match(info.reason, /Express/)
  assert.match(info.setupSql, /快照/)
})

await checkAsync('Standard 未开 CDC：给 sp_cdc_enable_db 步骤', async () => {
  const info = await collectCdcInfo(fakeClient({ edition: 'Standard Edition', cdcEnabled: false }), 'test')
  assert.equal(info.available, false)
  assert.match(info.reason, /没有开启 CDC/)
  assert.match(info.setupSql, /sp_cdc_enable_db/)
})

await checkAsync('CDC 已开但没有捕获实例：提示 sp_cdc_enable_table', async () => {
  const info = await collectCdcInfo(fakeClient({ edition: 'Enterprise Edition', cdcEnabled: true }), 'test')
  assert.equal(info.available, false)
  assert.match(info.reason, /还没有为任何表启用捕获/)
  assert.match(info.setupSql, /sp_cdc_enable_table/)
})

await checkAsync('CDC 可用：返回表和说明', async () => {
  const info = await collectCdcInfo(
    fakeClient({
      edition: 'Enterprise Edition',
      cdcEnabled: true,
      tables: [{ schema_name: 'dbo', table_name: 'T', capture_instance: 'dbo_T' }],
    }),
    'test',
  )
  assert.equal(info.available, true)
  assert.equal(info.tables[0].captureInstance, 'dbo_T')
  assert.ok(info.notes.some((item) => /保留期/.test(item)))
})

check('CDC 逆操作：删→插、插→删、更新→写回前像', () => {
  const rows = [
    { __$operation: 2, ID: 1, NAME: 'alpha' },
    { __$operation: 3, __$seqval: Buffer.from([0, 1]), ID: 1, NAME: 'alpha' },
    { __$operation: 4, __$seqval: Buffer.from([0, 1]), ID: 1, NAME: 'beta' },
    { __$operation: 1, ID: 2, NAME: 'gamma' },
  ]
  const planned = planCdcStatements(rows, {
    schema: 'dbo',
    table: 'T',
    columns: ['ID', 'NAME'],
    primaryKeys: ['ID'],
  })
  assert.deepEqual(planned.statements.map((item) => item.op), ['insert', 'update', 'delete'])
  assert.equal(planned.statements[0].sql, "INSERT INTO [dbo].[T] ([ID], [NAME]) VALUES (2, N'gamma')")
  assert.equal(planned.statements[1].sql, "UPDATE [dbo].[T] SET [ID] = 1, [NAME] = N'alpha' WHERE [ID] = 1")
  assert.equal(planned.statements[2].sql, 'DELETE FROM [dbo].[T] WHERE [ID] = 1')
})

check('自增列：找回删除时不恢复自增原值并提示', () => {
  const planned = planCdcStatements(
    [{ __$operation: 1, ID: 7, NAME: 'x' }],
    {
      schema: 'dbo',
      table: 'T',
      columns: ['ID', 'NAME'],
      primaryKeys: ['ID'],
      identityColumns: ['ID'],
    },
  )
  assert.equal(planned.statements[0].sql, "INSERT INTO [dbo].[T] ([NAME]) VALUES (N'x')")
  assert.ok(planned.warnings.some((item) => /自增列 ID/.test(item)))
})

check('无主键：用所有列定位并提示可能多行', () => {
  const planned = planCdcStatements(
    [{ __$operation: 2, A: 1, B: 'x' }],
    { schema: 'dbo', table: 'T', columns: ['A', 'B'], primaryKeys: [] },
  )
  assert.equal(planned.statements[0].sql, 'DELETE FROM [dbo].[T] WHERE [A] = 1 AND [B] = N\'x\'')
  assert.ok(planned.warnings.some((item) => /没有主键/.test(item)))
})

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
