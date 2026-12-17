/**
 * 数据目录迁移单测（desktop/data-dir.cjs，纯 Node，不需要 electron）。
 *
 * 背景：0.5.1 及以前 Windows 默认把数据放在「安装目录\DBdata」，
 * NSIS 升级时会把整个安装目录删掉，导致连接与自装驱动丢失（0.5.2 修复）。
 * 这里验证：默认位置改到用户目录、老目录整目录（含 drivers/）搬过来、不覆盖已有配置。
 *
 * 用法：node scripts/test-data-dir-migration.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  installDataDir, defaultDataDir, copyTree, migrateData, isInsideInstallDir, pickDataDir,
} = require('../desktop/data-dir.cjs')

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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-datadir-'))
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

console.log('1. 路径规则')
check('Windows 的老位置是「安装目录\\DBdata」', () => {
  assert.equal(installDataDir('D:\\DBSHELL\\DBShell.exe', 'win32'), path.join('D:\\DBSHELL', 'DBdata'))
})
check('macOS 没有安装目录数据', () => {
  assert.equal(installDataDir('/Applications/DBShell.app/Contents/MacOS/DBShell', 'darwin'), null)
})
check('默认位置是 userData\\dbshell-data', () => {
  assert.equal(defaultDataDir('C:\\Users\\me\\AppData\\Roaming\\DBShell'), path.join('C:\\Users\\me\\AppData\\Roaming\\DBShell', 'dbshell-data'))
})
check('安装目录及子目录判定（放这里升级会丢）', () => {
  const exe = 'D:\\DBshell\\DBShell.exe'
  assert.equal(isInsideInstallDir('D:\\DBshell', exe, 'win32'), true, '安装目录本身')
  assert.equal(isInsideInstallDir('D:\\DBshell\\DBdata', exe, 'win32'), true, 'DBdata 子目录')
  assert.equal(isInsideInstallDir('d:\\dbshell\\mydata', exe, 'win32'), true, '大小写不敏感')
  assert.equal(isInsideInstallDir('D:\\DBshellData', exe, 'win32'), false, '同前缀但不是子目录')
  assert.equal(isInsideInstallDir('D:\\DBdata', exe, 'win32'), false, '安装目录之外')
  assert.equal(isInsideInstallDir('D:\\DBshell\\DBdata', '/Applications/DBShell.app/Contents/MacOS/DBShell', 'darwin'), false, 'macOS 不适用')
})
check('数据目录选择：安装目录里的自定义位置回退默认', () => {
  const args = {
    exePath: 'D:\\DBshell\\DBShell.exe',
    defaultDir: 'C:\\Users\\me\\AppData\\Roaming\\DBShell\\dbshell-data',
    platform: 'win32',
  }
  assert.equal(pickDataDir({ ...args, customDir: 'D:\\DBshell' }), args.defaultDir, '安装目录本身')
  assert.equal(pickDataDir({ ...args, customDir: 'D:\\DBshell\\DBdata' }), args.defaultDir, '子目录')
  assert.equal(pickDataDir({ ...args, customDir: 'D:\\DBShellData' }), 'D:\\DBShellData', '外面的目录照用')
  assert.equal(pickDataDir({ ...args, customDir: '' }), args.defaultDir, '没配置用默认')
})

console.log('2. 迁移')
check('整目录搬运：connections.json + drivers/dmdb', () => {
  const dir = tmp()
  try {
    const oldDir = path.join(dir, 'DBSHELL', 'DBdata')
    const newDir = path.join(dir, 'AppData', 'DBShell', 'dbshell-data')
    write(path.join(oldDir, 'connections.json'), JSON.stringify({ connections: [{ name: 'a' }, { name: 'b' }] }))
    write(path.join(oldDir, 'key.bin'), 'k')
    write(path.join(oldDir, 'drivers', 'dmdb', 'index.js'), 'module.exports = {}')
    write(path.join(oldDir, 'drivers', 'node_modules', 'iconv-lite', 'index.js'), 'x')

    const from = migrateData(newDir, [oldDir])
    assert.equal(from, oldDir)
    assert.ok(fs.existsSync(path.join(newDir, 'connections.json')), '连接配置搬过来了')
    assert.ok(fs.existsSync(path.join(newDir, 'key.bin')), 'key.bin 搬过来了')
    assert.ok(fs.existsSync(path.join(newDir, 'drivers', 'dmdb', 'index.js')), 'dmdb 驱动搬过来了')
    assert.ok(
      fs.existsSync(path.join(newDir, 'drivers', 'node_modules', 'iconv-lite', 'index.js')),
      '驱动依赖也搬过来了',
    )
    // 旧目录保留（不删用户文件）
    assert.ok(fs.existsSync(path.join(oldDir, 'connections.json')), '旧目录不删除')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('两边都有配置：源更新的文件覆盖，并留 .before-migrate 备份', () => {
  const dir = tmp()
  try {
    const oldDir = path.join(dir, 'install', 'DBdata')
    const newDir = path.join(dir, 'new')
    // 目标：老的 userData 配置（时间更旧）
    write(path.join(newDir, 'connections.json'), '{"connections":[{"name":"old-target"}]}')
    write(path.join(newDir, 'key.bin'), 'old-key')
    const past = new Date(Date.now() - 86400000)
    fs.utimesSync(path.join(newDir, 'connections.json'), past, past)
    fs.utimesSync(path.join(newDir, 'key.bin'), past, past)
    // 源：安装目录里正在用的配置（更新）
    write(path.join(oldDir, 'connections.json'), '{"connections":[{"name":"source-a"},{"name":"source-b"}]}')
    write(path.join(oldDir, 'key.bin'), 'new-key')
    write(path.join(oldDir, 'drivers', 'dmdb', 'index.js'), 'x')

    const from = migrateData(newDir, [oldDir])
    assert.equal(from, oldDir)
    assert.match(fs.readFileSync(path.join(newDir, 'connections.json'), 'utf8'), /source-b/, '用源里更新的配置')
    assert.equal(fs.readFileSync(path.join(newDir, 'key.bin'), 'utf8'), 'new-key', 'key.bin 跟着换')
    assert.ok(fs.existsSync(path.join(newDir, 'connections.json.before-migrate')), '被覆盖的配置有备份')
    assert.ok(fs.existsSync(path.join(newDir, 'key.bin.before-migrate')), '被覆盖的 key 有备份')
    assert.ok(fs.existsSync(path.join(newDir, 'drivers', 'dmdb', 'index.js')), '驱动补齐')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('目标配置比源新时保留目标（不倒退）', () => {
  const dir = tmp()
  try {
    const oldDir = path.join(dir, 'install', 'DBdata')
    const newDir = path.join(dir, 'new')
    write(path.join(newDir, 'connections.json'), '{"connections":[{"name":"newer-target"}]}')
    write(path.join(oldDir, 'connections.json'), '{"connections":[{"name":"stale-source"}]}')
    const past = new Date(Date.now() - 86400000)
    fs.utimesSync(path.join(oldDir, 'connections.json'), past, past)
    migrateData(newDir, [oldDir])
    assert.match(fs.readFileSync(path.join(newDir, 'connections.json'), 'utf8'), /newer-target/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('来源没有 connections.json 时跳过（不算有效数据目录）', () => {
  const dir = tmp()
  try {
    const oldDir = path.join(dir, 'old')
    const newDir = path.join(dir, 'new')
    write(path.join(oldDir, 'drivers', 'dmdb', 'index.js'), 'x')
    assert.equal(migrateData(newDir, [oldDir]), null)
    assert.equal(fs.existsSync(path.join(newDir, 'drivers')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('多个来源按顺序取第一个有效的', () => {
  const dir = tmp()
  try {
    const emptyOld = path.join(dir, 'install', 'DBdata')
    const realOld = path.join(dir, 'legacy')
    const newDir = path.join(dir, 'new')
    write(path.join(emptyOld, 'drivers', 'x', 'a.js'), 'x')
    write(path.join(realOld, 'connections.json'), '{"connections":[{"name":"real"}]}')
    const from = migrateData(newDir, [emptyOld, realOld])
    assert.equal(from, realOld)
    assert.match(fs.readFileSync(path.join(newDir, 'connections.json'), 'utf8'), /real/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('copyTree 在目标文件更新时不覆盖', () => {
  const dir = tmp()
  try {
    const from = path.join(dir, 'from')
    const to = path.join(dir, 'to')
    write(path.join(from, 'a.txt'), 'older-source')
    write(path.join(to, 'a.txt'), 'newer-target')
    const past = new Date(Date.now() - 86400000)
    fs.utimesSync(path.join(from, 'a.txt'), past, past)
    copyTree(from, to)
    assert.equal(fs.readFileSync(path.join(to, 'a.txt'), 'utf8'), 'newer-target')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n全部通过：${passed} 项`)
