/**
 * 达梦驱动安装测试（server/driver-install.js）：
 *   1) 导入压缩包（.tgz / .zip，解压 + 包名校验 + 替换目录）；
 *   2) 从假 npm registry 下载安装（含 integrity 校验失败路径）。
 *
 * 用法：node scripts/test-driver-install.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createHash } from 'node:crypto'
import tar from 'tar'
import AdmZip from 'adm-zip'
import { importDriverArchive, installNpmDriver } from '../server/driver-install.js'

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

const workDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-driver-test-'))
const b64 = (buffer) => Buffer.from(buffer).toString('base64')

async function makeTgz(packageName, version = '1.2.3') {
  const root = workDir()
  const pkgDir = path.join(root, 'package')
  fs.mkdirSync(pkgDir, { recursive: true })
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: packageName, version }))
  fs.writeFileSync(path.join(pkgDir, 'index.js'), 'module.exports = {}')
  fs.writeFileSync(path.join(pkgDir, 'src.js'), '// src')
  const tgzPath = path.join(root, 'driver.tgz')
  await tar.c({ gzip: true, cwd: root, file: tgzPath }, ['package'])
  const buffer = fs.readFileSync(tgzPath)
  fs.rmSync(root, { recursive: true, force: true })
  return buffer
}

function makeZip(packageName, version = '1.2.3') {
  const zip = new AdmZip()
  zip.addFile(
    `dmdb/package.json`,
    Buffer.from(JSON.stringify({ name: packageName, version })),
  )
  zip.addFile('dmdb/index.js', Buffer.from('module.exports = {}'))
  return zip.toBuffer()
}

console.log('1. 导入压缩包')
await check('tgz：解压到目标目录并读取版本', async () => {
  const dir = workDir()
  try {
    const tgz = await makeTgz('dmdb', '3.1.4')
    const targetDir = path.join(dir, 'drivers', 'dmdb')
    const result = await importDriverArchive({
      fileName: 'dmdb-3.1.4.tgz',
      dataBase64: b64(tgz),
      targetDir,
      packageName: 'dmdb',
    })
    assert.equal(result.version, '3.1.4')
    assert.ok(fs.existsSync(path.join(targetDir, 'package.json')))
    assert.ok(fs.existsSync(path.join(targetDir, 'index.js')))
    assert.ok(fs.existsSync(path.join(targetDir, 'src.js')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await check('zip：解压到目标目录', async () => {
  const dir = workDir()
  try {
    const zip = makeZip('dmdb', '4.5.6')
    const targetDir = path.join(dir, 'drivers', 'dmdb')
    const result = await importDriverArchive({
      fileName: 'dmdb.zip',
      dataBase64: b64(zip),
      targetDir,
      packageName: 'dmdb',
    })
    assert.equal(result.version, '4.5.6')
    assert.ok(fs.existsSync(path.join(targetDir, 'package.json')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await check('不支持的扩展名被拒绝', async () => {
  await assert.rejects(
    () =>
      importDriverArchive({
        fileName: 'driver.js',
        dataBase64: b64('x'),
        targetDir: path.join(workDir(), 'dmdb'),
        packageName: 'dmdb',
      }),
    (err) => err.status === 400 && /只支持/.test(err.message),
  )
})

await check('包名不是 dmdb 时拒绝', async () => {
  const dir = workDir()
  try {
    const tgz = await makeTgz('other-driver')
    await assert.rejects(
      () =>
        importDriverArchive({
          fileName: 'other.tgz',
          dataBase64: b64(tgz),
          targetDir: path.join(dir, 'dmdb'),
          packageName: 'dmdb',
        }),
      (err) => err.status === 400 && /这不是 dmdb 驱动/.test(err.message),
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log('2. 从 npm 源安装（假 registry）')
const tgz = await makeTgz('dmdb', '1.0.0')
const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`
let badIntegrity = false

const server = http.createServer((req, res) => {
  const url = req.url || ''
  if (url === '/dmdb') {
    const body = JSON.stringify({
      'dist-tags': { latest: '1.0.0' },
      versions: {
        '1.0.0': {
          dist: {
            tarball: `http://127.0.0.1:${server.address().port}/dmdb.tgz`,
            integrity: badIntegrity ? 'sha512-AAAA' : integrity,
          },
        },
      },
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(body)
    return
  }
  if (url === '/dmdb.tgz') {
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    res.end(tgz)
    return
  }
  res.writeHead(404)
  res.end('not found')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.env.DBSHELL_NPM_REGISTRY = `http://127.0.0.1:${server.address().port}`

try {
  await check('下载 + 校验 + 安装成功', async () => {
    const dir = workDir()
    try {
      const targetDir = path.join(dir, 'drivers', 'dmdb')
      const result = await installNpmDriver({ packageName: 'dmdb', targetDir })
      assert.equal(result.version, '1.0.0')
      assert.equal(result.source, 'npm')
      assert.ok(fs.existsSync(path.join(targetDir, 'package.json')))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('integrity 不一致时取消安装', async () => {
    badIntegrity = true
    const dir = workDir()
    try {
      await assert.rejects(
        () => installNpmDriver({ packageName: 'dmdb', targetDir: path.join(dir, 'dmdb') }),
        (err) => err.status === 502 && /校验失败/.test(err.message),
      )
    } finally {
      badIntegrity = false
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
} finally {
  await new Promise((resolve) => server.close(resolve))
}

console.log(`\n全部通过：${passed} 项`)
