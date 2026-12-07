/**
 * update-core.cjs 的单元测试（不依赖 electron，直接 node 跑）。
 *
 * 用法：node scripts/test-update-core.mjs
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const core = require('../desktop/update-core.cjs')

let passed = 0
const check = (name, fn) => {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`)
    process.exitCode = 1
  }
}

console.log('版本号比较')

check('0.4.0 比 0.3.1 新', () => assert.equal(core.compareVersions('0.4.0', '0.3.1'), 1))
check('0.3.1 不比 0.4.0 新', () => assert.equal(core.isNewer('0.3.1', '0.4.0'), false))
check('相同版本返回 0', () => assert.equal(core.compareVersions('0.4.0', '0.4.0'), 0))
check('带 v 前缀等价', () => assert.equal(core.compareVersions('v0.4.0', '0.4.0'), 0))
check('0.10.0 比 0.9.9 新（按数字不是按字符串）', () => assert.equal(core.compareVersions('0.10.0', '0.9.9'), 1))
check('1.0.0 正式版比 1.0.0-beta.1 新', () => assert.equal(core.compareVersions('1.0.0', '1.0.0-beta.1'), 1))
check('1.0.0-beta.2 比 1.0.0-beta.1 新', () => assert.equal(core.compareVersions('1.0.0-beta.2', '1.0.0-beta.1'), 1))
check('非法版本号返回 null，不会误判为更新', () => {
  assert.equal(core.compareVersions('abc', '0.4.0'), null)
  assert.equal(core.isNewer('abc', '0.4.0'), false)
})

console.log('更新清单解析')

const valid = {
  version: '0.5.0',
  url: 'https://gitee.com/me/dbshell/releases/download/v0.5.0/DBShell-0.5.0-setup.exe',
  sha256: 'a'.repeat(64),
  size: 76000000,
  pubDate: '2026-12-06',
  notes: ['修复 A', '新增 B'],
  mandatory: true,
  homepage: 'https://gitee.com/me/dbshell/releases',
}

check('解析完整清单', () => {
  const manifest = core.parseManifest(JSON.stringify(valid))
  assert.equal(manifest.version, '0.5.0')
  assert.equal(manifest.size, 76000000)
  assert.deepEqual(manifest.notes, ['修复 A', '新增 B'])
  assert.equal(manifest.mandatory, true)
  assert.equal(manifest.sha256, 'a'.repeat(64))
})

check('notes 支持换行字符串并去掉符号', () => {
  const manifest = core.parseManifest(
    JSON.stringify({ version: '0.5.0', url: valid.url, notes: '- 修复 A\n* 新增 B' }),
  )
  assert.deepEqual(manifest.notes, ['修复 A', '新增 B'])
})

check('缺 url 时报错', () => {
  assert.throws(() => core.parseManifest(JSON.stringify({ version: '0.5.0' })), /下载地址/)
})

check('版本号非法报错', () => {
  assert.throws(() => core.parseManifest(JSON.stringify({ version: 'x', url: valid.url })), /版本号无效/)
})

check('sha256 格式错误报错', () => {
  assert.throws(
    () => core.parseManifest(JSON.stringify({ ...valid, sha256: 'zzz' })),
    /sha256/,
  )
})

check('返回 HTML 时给出可读提示（Gitee 私有仓库典型情况）', () => {
  assert.throws(() => core.parseManifest('<!DOCTYPE html><html></html>'), /不是 JSON/)
})

check('size 非法时归零而不是 NaN', () => {
  const manifest = core.parseManifest(JSON.stringify({ version: '0.5.0', url: valid.url, size: 'abc' }))
  assert.equal(manifest.size, 0)
})

console.log('更新源地址判定')

check('空地址视为未配置', () => assert.equal(core.isUnconfiguredFeed(''), true))
check('占位符视为未配置', () =>
  assert.equal(core.isUnconfiguredFeed('https://gitee.com/YOUR_GITEE_ID/dbshell/raw/master/update/latest.json'), true))
check('真实地址视为已配置', () =>
  assert.equal(core.isUnconfiguredFeed('https://gitee.com/someone/dbshell/raw/master/update/latest.json'), false))
check('非 http 视为未配置', () => assert.equal(core.isUnconfiguredFeed('C:/update/latest.json'), true))

console.log('格式化')

check('formatBytes 常见值', () => {
  assert.equal(core.formatBytes(0), '0 B')
  assert.equal(core.formatBytes(512), '512 B')
  assert.equal(core.formatBytes(1536), '1.5 KB')
  assert.equal(core.formatBytes(76053210), '73 MB')
})

check('installerFileName 去掉 v 前缀', () => {
  assert.equal(core.installerFileName('v0.5.0'), 'DBShell-0.5.0-setup.exe')
})

console.log('保存安装包的文件名去重')

check('目录里没有同名文件时用原名', () => {
  const target = core.uniqueFilePath('C:/Users/me/Downloads', 'DBShell-0.5.0-setup.exe', () => false)
  assert.equal(target, 'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup.exe')
})

check('已有同名文件时退到「名字 (2).exe」', () => {
  const existing = new Set(['C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup.exe'])
  const target = core.uniqueFilePath('C:/Users/me/Downloads', 'DBShell-0.5.0-setup.exe', (item) => existing.has(item))
  assert.equal(target, 'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup (2).exe')
})

check('多个同名文件时继续往后排', () => {
  const existing = new Set([
    'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup.exe',
    'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup (2).exe',
    'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup (3).exe',
  ])
  const target = core.uniqueFilePath('C:/Users/me/Downloads', 'DBShell-0.5.0-setup.exe', (item) => existing.has(item))
  assert.equal(target, 'C:\\Users\\me\\Downloads\\DBShell-0.5.0-setup (4).exe')
})

check('不把点号当扩展名（无扩展名文件）', () => {
  const existing = new Set(['C:\\tmp\\notes'])
  const target = core.uniqueFilePath('C:/tmp', 'notes', (item) => existing.has(item))
  assert.equal(target, 'C:\\tmp\\notes (2)')
})

console.log(`\n全部通过（${passed} 项）`)