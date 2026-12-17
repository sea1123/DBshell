/**
 * Oracle LogMiner 回滚：纯函数 + 假 client 单测（不连 Oracle）。
 *
 * 锁住：
 *   - 环境探测（V$DATABASE / 容器 / 权限探针 / 联机日志按 GROUP 去重）
 *   - 权限不足时 available:false 且有中文原因
 *   - SQL_UNDO 的三种操作映射、CSF 续行拼接、倒序执行、Unsupported 跳过
 */
import assert from 'node:assert/strict'
import {
  collectLogminerInfo,
  planLogminerStatements,
} from '../server/drivers/oracle.js'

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

function fakeClient({ failProbe = false, supplementalLog = 'YES', container = 'FREEPDB1', cdbName = 'FREE' } = {}) {
  return {
    async execute(sql) {
      const text = String(sql)
      if (/FROM V\$DATABASE/i.test(text)) {
        return {
          rows: [
            {
              DBID: '123456',
              NAME: 'FREE',
              LOG_MODE: 'NOARCHIVELOG',
              DATABASE_ROLE: 'PRIMARY',
              SUPPLEMENTAL_LOG_DATA_MIN: supplementalLog,
              FORCE_LOGGING: 'NO',
            },
          ],
        }
      }
      if (/SYS_CONTEXT\('USERENV','CON_NAME'\)/i.test(text)) {
        return { rows: [{ CON_NAME: container, CDB_NAME: cdbName, ISDBA: 'TRUE' }] }
      }
      if (/V\$LOGMNR_CONTENTS/i.test(text)) {
        if (failProbe) {
          const err = new Error('ORA-00942: table or view does not exist')
          throw err
        }
        const err = new Error('ORA-01306: dbms_logmnr.start_logmnr() must be invoked before selecting from v$logmnr_contents')
        throw err
      }
      if (/V\$LOG\b/i.test(text)) {
        return {
          rows: [
            { LOG_GROUP: 1, LOG_SEQUENCE: 10, STATUS: 'ACTIVE', MEMBER: '/u01/redo01a.log' },
            { LOG_GROUP: 1, LOG_SEQUENCE: 10, STATUS: 'ACTIVE', MEMBER: '/u02/redo01b.log' },
            { LOG_GROUP: 2, LOG_SEQUENCE: 11, STATUS: 'INACTIVE', MEMBER: '/u01/redo02a.log' },
          ],
        }
      }
      if (/V\$ARCHIVED_LOG/i.test(text)) {
        return {
          rows: [
            { LOG_SEQUENCE: 9, NAME: '/arch/1_9.arc', FIRST_TS: '2026-12-12 10:00:00', NEXT_TS: '2026-12-12 10:10:00', STATUS: 'A' },
          ],
        }
      }
      throw new Error(`未预期的 SQL：${text.slice(0, 80)}`)
    },
  }
}

console.log('Oracle LogMiner 回滚单测')

await checkAsync('环境探测：联机日志按 GROUP 去重 + NOARCHIVELOG 提示', async () => {
  const info = await collectLogminerInfo(fakeClient(), { user: 'system' })
  assert.equal(info.available, true)
  assert.equal(info.source, 'logminer')
  assert.equal(info.config.logMode, 'NOARCHIVELOG')
  assert.equal(info.config.container, 'FREEPDB1')
  assert.equal(info.onlineLogs.length, 2)
  assert.deepEqual(info.onlineLogs.map((log) => log.name), ['/u01/redo01a.log', '/u01/redo02a.log'])
  assert.equal(info.archivedLogs.length, 1)
  assert.ok(info.warnings.some((item) => /NOARCHIVELOG/.test(item)))
  assert.ok(info.warnings.some((item) => /PDB FREEPDB1/.test(item)))
})

await checkAsync('权限不足：available:false + 原因/提示', async () => {
  const info = await collectLogminerInfo(fakeClient({ failProbe: true }), { user: 'system' })
  assert.equal(info.available, false)
  assert.match(info.reason, /V\$LOGMNR_CONTENTS/)
  assert.match(info.hint, /LOGMINING/)
})

await checkAsync('未开最小补充日志：available:false + 开启步骤', async () => {
  const info = await collectLogminerInfo(fakeClient({ supplementalLog: 'NO' }), { user: 'system' })
  assert.equal(info.available, false)
  assert.match(info.reason, /SUPPLEMENTAL_LOG_DATA_MIN=NO/)
  assert.match(info.setupSql, /ALTER DATABASE ADD SUPPLEMENTAL LOG DATA/)
  // PDB 连接：步骤里要带「切到 CDB$ROOT / 切回 PDB」，并说明在 DBShell 哪个入口执行
  assert.match(info.setupSql, /ALTER SESSION SET CONTAINER = CDB\$ROOT/)
  assert.match(info.setupSql, /ALTER SESSION SET CONTAINER = "FREEPDB1"/)
  assert.match(info.setupSql, /新建查询/)
  assert.match(info.hint, /新建查询/)
})

await checkAsync('CDB$ROOT 连接：只给 ALTER DATABASE 一句，不用切容器', async () => {
  const info = await collectLogminerInfo(
    fakeClient({ supplementalLog: 'NO', container: 'CDB$ROOT' }),
    { user: 'system' },
  )
  assert.equal(info.available, false)
  assert.match(info.setupSql, /ALTER DATABASE ADD SUPPLEMENTAL LOG DATA/)
  assert.doesNotMatch(info.setupSql, /ALTER SESSION SET CONTAINER/)
})

check('SQL_UNDO：三种操作映射 + 倒序执行', () => {
  const rows = [
    { SCN: 100, TS: '2026-12-12 10:00:01', OPERATION: 'INSERT', SEG_OWNER: 'APP', TABLE_NAME: 'T', STATUS: 0, CSF: 0, SQL_REDO: "insert into T values(1)", SQL_UNDO: 'delete from "APP"."T" where "ID"=1' },
    { SCN: 101, TS: '2026-12-12 10:00:02', OPERATION: 'UPDATE', SEG_OWNER: 'APP', TABLE_NAME: 'T', STATUS: 0, CSF: 0, SQL_REDO: 'update T set A=2', SQL_UNDO: 'update "APP"."T" set "A"=1 where "ID"=1' },
    { SCN: 102, TS: '2026-12-12 10:00:03', OPERATION: 'DELETE', SEG_OWNER: 'APP', TABLE_NAME: 'T', STATUS: 0, CSF: 0, SQL_REDO: 'delete from T where id=2', SQL_UNDO: 'insert into "APP"."T"("ID") values(2)' },
  ]
  const planned = planLogminerStatements(rows, { owner: 'APP', tables: [] })
  assert.equal(planned.statements.length, 3)
  assert.deepEqual(planned.statements.map((s) => s.op), ['insert', 'update', 'delete'])
  assert.equal(planned.statements[0].sql, 'insert into "APP"."T"("ID") values(2)')
  assert.equal(planned.statements[0].scn, 102)
  assert.equal(planned.statements[2].sql, 'delete from "APP"."T" where "ID"=1')
})

check('SQL_UNDO：CSF 续行拼接、Unsupported 跳过、表过滤', () => {
  const rows = [
    { SCN: 1, OPERATION: 'UPDATE', SEG_OWNER: 'APP', TABLE_NAME: 'A', STATUS: 0, CSF: 0, SQL_REDO: 'update A set X=', SQL_UNDO: 'update "APP"."A" set "X"=' },
    { SCN: 1, OPERATION: 'UPDATE', SEG_OWNER: 'APP', TABLE_NAME: 'A', STATUS: 0, CSF: 1, SQL_REDO: "'abcdefgh'", SQL_UNDO: "'abcdefgh' where id=1" },
    { SCN: 2, OPERATION: 'INSERT', SEG_OWNER: 'APP', TABLE_NAME: 'B', STATUS: 0, CSF: 0, SQL_REDO: 'insert B', SQL_UNDO: 'delete from "APP"."B" where id=2' },
    { SCN: 3, OPERATION: 'UPDATE', SEG_OWNER: 'APP', TABLE_NAME: 'A', STATUS: 0, CSF: 0, SQL_REDO: 'update A set C=1', SQL_UNDO: 'Unsupported' },
  ]
  const all = planLogminerStatements(rows, { owner: 'APP', tables: [] })
  assert.equal(all.statements.length, 2)
  assert.equal(all.statements[0].sql, 'delete from "APP"."B" where id=2')
  assert.equal(all.statements[1].sql, "update \"APP\".\"A\" set \"X\"='abcdefgh' where id=1")
  assert.ok(all.warnings.some((item) => /1 条变更没有可用的 SQL_UNDO/.test(item)))

  const onlyA = planLogminerStatements(rows, { owner: 'APP', tables: ['a'] })
  assert.equal(onlyA.statements.length, 1)
  assert.equal(onlyA.statements[0].table, 'A')
})

console.log(`\n${passed} 通过 / ${failed} 失败`)
if (failed) process.exit(1)
