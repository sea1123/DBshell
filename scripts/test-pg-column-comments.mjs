/**
 * PostgreSQL 列注释解析的验证（本机没有 PG 服务，用假 client 跑真实代码路径）。
 *
 * 直接调用 runStatement，让 resolveColumnComments / applyColumnComments 真的执行。
 *
 * 用法：node scripts/_test-pg-comments.mjs
 */
import { runStatement } from '../server/drivers/postgres.js'

const TABLE_OID = 16384
const fields = [
  { name: 'file_id', dataTypeID: 1043, tableID: TABLE_OID, columnID: 1 },
  { name: 'file_name', dataTypeID: 1043, tableID: TABLE_OID, columnID: 2 },
  { name: 'no_comment_col', dataTypeID: 23, tableID: TABLE_OID, columnID: 3 },
]

const queries = []

const fakeClient = {
  async query(config) {
    const text = typeof config === 'string' ? config : config.text
    queries.push(text.replace(/\s+/g, ' ').trim().slice(0, 60))

    if (text.includes('col_description')) {
      // 只给前两列注释，第三列故意没有
      return {
        rows: [
          [TABLE_OID, 1, '文件ID'],
          [TABLE_OID, 2, '文件名'],
          [TABLE_OID, 3, null],
        ],
      }
    }
    if (text.includes('pg_attribute') && text.includes('attnum = ANY')) {
      // resolveEditContext 里的查询，这里返回空让它走 null
      return { rows: [] }
    }
    if (text.includes('pg_index') || text.includes('relkind')) {
      return { rows: [] }
    }
    // 主查询
    return {
      fields,
      rows: [['f_abc', 'x.xls', 1]],
      command: 'SELECT',
    }
  },
}

const outcome = await runStatement(fakeClient, 'SELECT * FROM download_record', { rowLimit: 0 })

const failures = []
const check = (ok, msg) => {
  console.log(`   ${ok ? '✓' : '✗'} ${msg}`)
  if (!ok) failures.push(msg)
}

check(outcome.kind === 'rows', '返回结果集')
const byName = new Map(outcome.columns.map((c) => [c.name, c]))
check(byName.get('file_id')?.comment === '文件ID', `file_id 带到注释（${byName.get('file_id')?.comment}）`)
check(byName.get('file_name')?.comment === '文件名', `file_name 带到注释（${byName.get('file_name')?.comment}）`)
check(byName.get('no_comment_col')?.comment === undefined, '没有注释的列不带 comment 字段')
check(outcome.columns.every((c) => c.type), '类型仍然完整')
check(queries.some((q) => q.includes('col_description')), '确实走了 col_description 查询')

console.log('\n执行的查询：')
for (const q of queries) console.log('  -', q)

if (failures.length) {
  console.error(`\n失败 ${failures.length} 项`)
  process.exit(1)
}
console.log('\nPostgreSQL 列注释解析通过')