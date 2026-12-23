/**
 * 达梦驱动加载器测试（不需要真 DM8）：
 *   - 没装 dmdb：类型页可见但 installed=false，连接时提示去装驱动
 *   - 放了假 dmdb：启动时自动注册，test/listDatabases 可走通
 *
 * 用法：node scripts/test-dameng-loader.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// 先隔离数据目录，再加载驱动注册表（否则本机 drivers/ 下的 dmdb 会干扰第一段断言）
const emptyDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-dameng-empty-'))
process.env.DBSHELL_DATA = emptyDataDir
delete process.env.DBSHELL_DMDB_PATH

const { getDriver, getDriverMeta, listDriverMetas } = await import('../server/drivers/index.js')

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

console.log('1. 未安装 dmdb')
await check('meta 是 module 安装类型，带安装说明', () => {
  const meta = getDriverMeta('dameng')
  assert.equal(meta.label, '达梦 DM8')
  assert.equal(meta.defaultPort, 5236)
  assert.equal(meta.defaultUser, 'SYSDBA')
  assert.equal(meta.form.kind, 'network')
  assert.equal(meta.install.type, 'module')
  assert.ok(meta.install.hint.includes('drivers'))
})
await check('listDriverMetas 里 installed=false', () => {
  const meta = listDriverMetas().find((item) => item.id === 'dameng')
  assert.equal(meta.installed, false)
})
await check('getDriver 抛 400 + 安装提示', () => {
  assert.throws(
    () => getDriver('dameng'),
    (err) => err.status === 400 && /安装驱动/.test(err.message) && /dmdb/.test(err.message),
  )
})

console.log('2. 放一个假 dmdb 后自动注册')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-dameng-'))
const moduleDir = path.join(dir, 'dmdb')
fs.mkdirSync(moduleDir, { recursive: true })
fs.writeFileSync(
  path.join(moduleDir, 'package.json'),
  JSON.stringify({ name: 'dmdb', version: '0.0.0-fake', main: 'index.js' }),
)
fs.writeFileSync(
  path.join(moduleDir, 'index.js'),
  `
const OUT_FORMAT_OBJECT = 4002
function makeConnection() {
  return {
    async execute(sql, binds, options) {
      if (/WHERE 1 = 0/i.test(sql)) {
        const extended = Boolean(options && options.extendedMetaData)
        return {
          rows: [],
          metaData: extended
            ? [{ name: 'ID', dbTypeName: 'INT' }, { name: 'NAME', dbTypeName: 'VARCHAR' }]
            : [{ name: 'ID' }, { name: 'NAME' }],
        }
      }
      if (/object_type\\s*=\\s*'SCH'/i.test(sql)) {
        return {
          rows: [
            { OBJECT_NAME: 'DMHR' },
            { OBJECT_NAME: 'SYSDBA' },
            { OBJECT_NAME: 'test' },
          ],
        }
      }
      if (/all_users/i.test(sql)) return { rows: [{ USERNAME: 'DMHR' }, { USERNAME: 'SYSDBA' }] }
      if (/v\\$version/i.test(sql)) return { rows: [{ BANNER: 'DM Database Server 8.1.3' }] }
      if (/USER AS user_name/i.test(sql)) return { rows: [{ USER_NAME: 'SYSDBA' }] }
      if (/EXPLAIN FOR/i.test(sql)) {
        return {
          rows: [
            { PLAN_ID: 1, LEVEL_ID: 0, PLAN_NAME: 'NSET2' },
            { PLAN_ID: 2, LEVEL_ID: 1, PLAN_NAME: 'TBSCAN2' },
          ],
        }
      }
      if (/FROM all_tables/i.test(sql)) return { rows: [{ KIND: 'table' }] }
      if (/FROM all_tab_columns/i.test(sql)) {
        const withComments = /dba_col_comments/i.test(sql)
        return {
          rows: [
            { COLUMN_NAME: 'ID', DATA_TYPE: 'INT', DATA_LENGTH: 0, DATA_PRECISION: null, DATA_SCALE: null, NULLABLE: 'N', DATA_DEFAULT: null, COLUMN_KEY: 'PRI', COMMENTS: withComments ? '主键' : null },
            { COLUMN_NAME: 'NAME', DATA_TYPE: 'VARCHAR', DATA_LENGTH: 50, DATA_PRECISION: null, DATA_SCALE: null, NULLABLE: 'Y', DATA_DEFAULT: null, COLUMN_KEY: '', COMMENTS: withComments ? '名称' : null },
          ],
        }
      }
      if (/all_cons_columns/i.test(sql)) return { rows: [{ COLUMN_NAME: 'ID' }] }
      if (/FROM all_indexes/i.test(sql)) return { rows: [] }
      if (/SELECT \\* FROM "SYSDBA"\\."T"/i.test(sql)) {
        return {
          rows: [{ ID: 1, NAME: 'a' }],
          metaData: [{ name: 'ID', dbTypeName: 'INT' }, { name: 'NAME', dbTypeName: 'VARCHAR' }],
        }
      }
      if (/^SELECT/i.test(sql) && /FROM "SYSDBA"/i.test(sql)) return { rows: [{ ID: 1, NAME: 'a' }] }
      if (/^UPDATE|^DELETE|^INSERT/i.test(sql)) return { rowsAffected: 1 }
      return { rows: [] }
    },
    async close() {},
    async commit() {},
    async rollback() {},
  }
}
module.exports = {
  OUT_FORMAT_OBJECT,
  getConnection: async () => makeConnection(),
  createPool: async () => ({ getConnection: async () => makeConnection(), close: async () => {} }),
}
`,
)

const dataDir = path.join(dir, 'data')
fs.mkdirSync(dataDir, { recursive: true })
const child = spawnSync(process.execPath, [path.join('scripts', '_dameng-fake-child.mjs')], {
  env: {
    ...process.env,
    DBSHELL_DATA: dataDir,
    DBSHELL_DMDB_PATH: moduleDir,
  },
  encoding: 'utf8',
})
await check('子进程自动注册并可 test / listDatabases', () => {
  if (child.status !== 0) {
    console.error(child.stdout)
    console.error(child.stderr)
  }
  assert.equal(child.status, 0)
  assert.ok(child.stdout.includes('FAKE-DM-OK'), child.stdout)
})

fs.rmSync(dir, { recursive: true, force: true })

console.log('')
console.log(`✅ 达梦驱动加载器 ${passed} 项全部通过`)
fs.rmSync(emptyDataDir, { recursive: true, force: true })
process.exit(0)
