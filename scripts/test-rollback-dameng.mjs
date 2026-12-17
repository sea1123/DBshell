/**
 * 达梦 DM8 回滚：假 client 单测（不连达梦）。
 *
 * 锁住：
 *   - 闪回 / LogMiner 两种来源的探测与优先级
 *   - 参数缺失时的中文原因与开启步骤
 *   - V$FLASHBACK_TRX_INFO.UNDO_SQL 的 I/D/U 映射
 *   - V$LOGMNR_CONTENTS 的 CSF 续行、倒序、跳过无 UNDO 的记录
 */
import assert from 'node:assert/strict'
import {
  collectDmRollbackInfo,
  planDmFlashbackRows,
  planDmLogminerRows,
} from '../server/drivers/dameng.js'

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

function fakeClient({ params = {}, flashbackView = true } = {}) {
  return {
    async execute(sql) {
      const text = String(sql)
      if (/V\$DM_INI/i.test(text)) {
        return { rows: Object.entries(params).map(([PARA_NAME, PARA_VALUE]) => ({ PARA_NAME, PARA_VALUE })) }
      }
      if (/V\$FLASHBACK_TRX_INFO/i.test(text)) {
        if (!flashbackView) throw new Error('-2101 无效的表或视图名')
        return { rows: [{ N: 0 }] }
      }
      if (/V\$ARCHIVED_LOG/i.test(text)) {
        return { rows: [{ NAME: '/dm/arch/1.log', SEQUENCE: 1 }] }
      }
      throw new Error(`未预期的 SQL：${text.slice(0, 80)}`)
    },
  }
}

console.log('达梦 DM8 回滚单测')

await checkAsync('闪回开启：优先走 flashback 并给出保留期提示', async () => {
  const client = fakeClient({
    params: { ENABLE_FLASHBACK: '1', ARCH_INI: '0', RLOG_APPEND_LOGIC: '0', UNDO_RETENTION: '600' },
  })
  const info = await collectDmRollbackInfo(client, {})
  assert.equal(info.available, true)
  assert.equal(info.source, 'flashback')
  assert.equal(info.defaults.minutes, 10)
  assert.ok(info.notes.some((item) => /UNDO 保留时间/.test(item)))
})

await checkAsync('闪回未开：available:false + 开启步骤', async () => {
  const client = fakeClient({
    params: { ENABLE_FLASHBACK: '0', ARCH_INI: '0', RLOG_APPEND_LOGIC: '0', UNDO_RETENTION: '90' },
    flashbackView: false,
  })
  const info = await collectDmRollbackInfo(client, {})
  assert.equal(info.available, false)
  assert.match(info.reason, /ENABLE_FLASHBACK=0/)
  assert.match(info.hint, /ENABLE_FLASHBACK=1/)
  assert.match(info.setupSql, /RLOG_APPEND_LOGIC=2/)
  assert.ok(info.warnings.some((item) => /UNDO_RETENTION 只有 90 秒/.test(item)))
})

await checkAsync('归档 + RLOG_APPEND_LOGIC=2：退回 LogMiner', async () => {
  const client = fakeClient({
    params: { ENABLE_FLASHBACK: '0', ARCH_INI: '1', RLOG_APPEND_LOGIC: '2', UNDO_RETENTION: '900' },
    flashbackView: false,
  })
  const info = await collectDmRollbackInfo(client, {})
  assert.equal(info.available, true)
  assert.equal(info.source, 'logminer')
  assert.equal(info.config.appendingLogic, '2')
})

check('闪回 UNDO_SQL：I/D/U 映射 + 表过滤 + 跳过空值', () => {
  const rows = [
    { START_TRXID: 100, COMMIT_TIMESTAMP: '2026-12-12 10:00:01', OPERATION: 'I', TABLE_OWNER: 'SYSDBA', TABLE_NAME: 'T', UNDO_SQL: 'DELETE FROM "T" WHERE ID=1;' },
    { START_TRXID: 101, COMMIT_TIMESTAMP: '2026-12-12 10:00:02', OPERATION: 'U', TABLE_OWNER: 'SYSDBA', TABLE_NAME: 'T', UNDO_SQL: 'UPDATE "T" SET A=1 WHERE ID=1;' },
    { START_TRXID: 102, COMMIT_TIMESTAMP: '2026-12-12 10:00:03', OPERATION: 'D', TABLE_OWNER: 'SYSDBA', TABLE_NAME: 'T', UNDO_SQL: 'INSERT INTO "T"("ID") VALUES(2);' },
    { START_TRXID: 103, COMMIT_TIMESTAMP: '2026-12-12 10:00:04', OPERATION: 'U', TABLE_OWNER: 'OTHER', TABLE_NAME: 'X', UNDO_SQL: 'UPDATE "X" SET A=1;' },
    { START_TRXID: 104, COMMIT_TIMESTAMP: '2026-12-12 10:00:05', OPERATION: 'U', TABLE_OWNER: 'SYSDBA', TABLE_NAME: 'T', UNDO_SQL: '' },
  ]
  const planned = planDmFlashbackRows(rows, { owner: 'SYSDBA', tables: ['t'] })
  assert.deepEqual(planned.statements.map((item) => item.op), ['delete', 'update', 'insert'])
  assert.equal(planned.statements[0].sql, 'DELETE FROM "T" WHERE ID=1')
  assert.ok(planned.warnings.some((item) => /1 条闪回记录没有 UNDO_SQL/.test(item)))
})

check('LogMiner SQL_UNDO：CSF 拼接 + 倒序 + 跳过 Unsupported', () => {
  const rows = [
    { SCN: 1, OPERATION_CODE: 3, SEG_OWNER: 'SYSDBA', TABLE_NAME: 'A', CSF: 0, SQL_REDO: 'update A set X=', SQL_UNDO: 'UPDATE "A" SET "X"=' },
    { SCN: 1, OPERATION_CODE: 3, SEG_OWNER: 'SYSDBA', TABLE_NAME: 'A', CSF: 1, SQL_REDO: "'abc'", SQL_UNDO: "'abc' WHERE ID=1" },
    { SCN: 2, OPERATION_CODE: 1, SEG_OWNER: 'SYSDBA', TABLE_NAME: 'B', CSF: 0, SQL_REDO: 'insert B', SQL_UNDO: 'DELETE FROM "B" WHERE ID=2' },
    { SCN: 3, OPERATION_CODE: 3, SEG_OWNER: 'SYSDBA', TABLE_NAME: 'A', CSF: 0, SQL_REDO: 'update A', SQL_UNDO: 'Unsupported' },
  ]
  const planned = planDmLogminerRows(rows, { owner: 'SYSDBA', tables: [] })
  assert.equal(planned.statements.length, 2)
  assert.equal(planned.statements[0].sql, 'DELETE FROM "B" WHERE ID=2')
  assert.equal(planned.statements[1].sql, "UPDATE \"A\" SET \"X\"='abc' WHERE ID=1")
  assert.ok(planned.warnings.some((item) => /1 条日志变更没有可用的 SQL_UNDO/.test(item)))
})

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
