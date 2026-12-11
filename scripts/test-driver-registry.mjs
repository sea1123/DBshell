/**
 * 驱动注册表单元测试（不依赖数据库）。
 *
 * 覆盖：meta 新字段、缺失方法 501 兜底、空实现、外部驱动注册、未知驱动 400。
 * 用法：node scripts/test-driver-registry.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 用空数据目录隔离：机器上装了 dmdb 也不影响「未安装」断言
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-registry-'))
process.env.DBSHELL_DATA = dataDir
delete process.env.DBSHELL_DMDB_PATH

const { getDriver, listDriverMetas, registerExternalDriver, hasExternalDriver, defaultPort, driverMetas } =
  await import('../server/drivers/index.js')

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    console.error(`   ✗ ${name}`)
    throw err
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`   ✓ ${name}`)
  } catch (err) {
    console.error(`   ✗ ${name}`)
    throw err
  }
}

async function main() {
  console.log('1. 内置驱动 meta')
  check('注册表里有 7 个内置驱动', () => {
    assert.deepEqual(driverMetas.map((meta) => meta.id), ['mysql', 'mariadb', 'tidb', 'postgres', 'mssql', 'oracle', 'sqlite', 'dameng'])
  })
  check('每个驱动都有 form / capabilities / install', () => {
    for (const meta of driverMetas) {
      assert.ok(['network', 'file'].includes(meta.form?.kind), `${meta.id} form.kind`)
      assert.ok(Array.isArray(meta.form?.fields) && meta.form.fields.length >= 1, `${meta.id} fields`)
      if (meta.form.kind === 'file') {
        assert.ok(meta.form.fields.some((field) => field.kind === 'file'), `${meta.id} file field`)
      }
      assert.ok(Array.isArray(meta.capabilities) && meta.capabilities.length > 0, `${meta.id} capabilities`)
      assert.ok(['builtin', 'module'].includes(meta.install?.type), `${meta.id} install`)
      if (meta.install?.type === 'module') assert.ok(meta.install.hint, `${meta.id} install hint`)
    }
  })
  check('MySQL 带 binlog 能力，PostgreSQL 不带', () => {
    assert.ok(driverMetas.find((meta) => meta.id === 'mysql').capabilities.includes('binlog'))
    assert.ok(!driverMetas.find((meta) => meta.id === 'postgres').capabilities.includes('binlog'))
  })
  check('/api/meta 形态：内置驱动 installed=true，达梦待装', () => {
    const metas = listDriverMetas()
    assert.equal(metas.length, 8)
    assert.ok(metas.filter((meta) => meta.id !== 'dameng').every((meta) => meta.installed === true))
    assert.equal(metas.find((meta) => meta.id === 'dameng').installed, false)
  })
  check('defaultPort 仍按驱动返回', () => {
    assert.equal(defaultPort('mysql'), 3306)
    assert.equal(defaultPort('postgres'), 5432)
  })

  console.log('2. 未知 / 外部驱动')
  check('未知驱动抛 400', () => {
    assert.throws(
      () => getDriver('nope'),
      (err) => err.status === 400 && /不支持/.test(err.message),
    )
  })

  const fake = {
    meta: {
      id: 'fakedb',
      label: 'FakeDB',
      defaultPort: 1234,
      quote: '"',
      form: { kind: 'network', fields: [] },
      capabilities: ['query'],
      install: { type: 'module', package: 'fake-driver' },
    },
    test: async () => ({ ok: true }),
  }
  check('注册外部驱动后可以取到', () => {
    registerExternalDriver(fake)
    assert.equal(hasExternalDriver('FakeDB'), true)
    assert.equal(getDriver('FAKEDB').meta.label, 'FakeDB')
  })
  await checkAsync('外部驱动已实现的方法照常调用', async () => {
    assert.deepEqual(await getDriver('fakedb').test(), { ok: true })
  })
  await checkAsync('缺失的编辑方法抛 501 + 中文说明', async () => {
    await assert.rejects(
      () => getDriver('fakedb').updateRow(),
      (err) => err.status === 501 && /FakeDB/.test(err.message) && /编辑数据/.test(err.message),
    )
  })
  await checkAsync('可选方法给空实现，不报错', async () => {
    const driver = getDriver('fakedb')
    assert.deepEqual(await driver.listRoutines(), [])
    assert.deepEqual(await driver.listTriggers(), [])
    assert.deepEqual(await driver.searchObjects(), [])
    assert.deepEqual(await driver.tableReferencedBy(), [])
    assert.equal(await driver.serverVersion(), '')
    assert.equal(driver.clearCaches(), undefined)
  })
  check('外部驱动缺 meta 时拒绝注册', () => {
    assert.throws(() => registerExternalDriver({ meta: { id: 'x' } }), /meta\.id/)
  })

  console.log('')
  console.log(`✅ 驱动注册表 ${passed} 项全部通过`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => {
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
