/**
 * Electron 22 / Node 16 兼容冒烟（打包后服务端实际跑在这个 Node 里）。
 *
 * 运行：
 *   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/compat-node16.cjs
 *
 * 覆盖：mssql / oracledb(thin) / sql.js(WASM) 能否加载；驱动注册表在 Node 16 下能否用；
 *       SQLite 用临时文件跑一次 test + listTables。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

async function main() {
  console.log(`Node ${process.versions.node} / Electron ${process.versions.electron || '(node mode)'}`)

  const mssql = require('mssql')
  assert.equal(typeof mssql.ConnectionPool, 'function')
  console.log('   ✓ mssql 加载')

  const oracledb = require('oracledb')
  assert.equal(typeof oracledb.getConnection, 'function')
  console.log(`   ✓ oracledb 加载${oracledb.thin ? '（thin 模式）' : ''}`)

  const initSqlJs = require('sql.js')
  const wasmFile = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasmFile })
  const memory = new SQL.Database()
  assert.equal(memory.exec('select 1 as ok')[0].values[0][0], 1)
  memory.close()
  console.log('   ✓ sql.js WASM 能初始化并查询')

  const drivers = await import('../server/drivers/index.js')
  const ids = drivers.driverMetas.map((meta) => meta.id)
  assert.deepEqual(ids, ['mysql', 'mariadb', 'tidb', 'postgres', 'mssql', 'oracle', 'sqlite', 'dameng'])
  console.log(`   ✓ 驱动注册表加载（${ids.length} 个）`)

  const sqlite = drivers.getDriver('sqlite')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-node16-'))
  const file = path.join(dir, 'compat.db')
  const seed = new SQL.Database()
  seed.run('create table t (id integer primary key, name text); insert into t(name) values (\'ok\');')
  fs.writeFileSync(file, Buffer.from(seed.export()))
  seed.close()

  try {
    const conn = {
      id: 'node16-sqlite',
      driver: 'sqlite',
      file,
      host: '',
      port: 0,
      user: '',
      database: '',
      ssl: false,
      ssh: { enabled: false },
    }
    const testResult = await sqlite.test(conn)
    assert.equal(testResult.ok, true)
    const tables = await sqlite.listTables(conn, 'main')
    assert.ok(tables.some((table) => table.name === 't'))
    console.log('   ✓ SQLite 在 Node 16 下能连接、读表')
  } finally {
    sqlite.clearCaches()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // 导入文件转换：SheetJS 读 xlsx / xls + 生成 SQL，打包后服务端实际跑在 Node 16
  const XLSX = await import('xlsx')
  const convert = await import('../server/convert.js')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ['', 'CODE', 'NAME'],
      [1, '048', '涎腺'],
      [2, '002', '网膜'],
    ]),
    'Sheet1',
  )
  for (const [fileName, bookType] of [
    ['compat.xlsx', 'xlsx'],
    ['compat.xls', 'biff8'],
  ]) {
    const buffer = XLSX.write(book, { type: 'buffer', bookType })
    const upload = convert.parseUploadFile(fileName, buffer)
    const preview = convert.previewUpload(upload, { sheetName: 'Sheet1', headerRow: 'auto' })
    assert.equal(preview.totalRows, 2)
    assert.equal(preview.previewRows[0][1], '048')
    const sql = convert.runConversion(upload, {
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns: preview.columns.map((column) => ({
        index: column.index,
        type: 'auto',
      })),
      mapping: [
        { target: 'user_id', mode: 'fixed', value: '7' },
        { target: 'code', mode: 'source', sourceIndex: 1 },
        { target: 'name', mode: 'source', sourceIndex: 2 },
      ],
      targetColumns: [
        { name: 'user_id', dataType: 'int', nullable: false, default: null },
        { name: 'code', dataType: 'varchar(20)', nullable: false, default: null },
        { name: 'name', dataType: 'varchar(50)', nullable: false, default: null },
      ],
      format: 'sql',
      table: 'compat',
      dialect: 'mysql',
    })
    assert.ok(sql.content.includes("(7, '048', '涎腺')"))
  }
  console.log('   ✓ 导入文件转换（xlsx / xls → SQL）在 Node 16 下可用')

  console.log('NODE16-OK')
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
