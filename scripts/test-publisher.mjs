/**
 * 发布工具测试：纯函数 + 假 Gitee 全流程（不联网、不碰真仓库）。
 *
 * 用法：node scripts/test-publisher.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

import {
  parseFeedUrl,
  normalizeVersion,
  versionFromFileName,
  formatBytes,
  redact,
  normalizeToken,
} from '../tools/publisher/lib.mjs'
import { createGitee } from '../tools/publisher/gitee.mjs'
import { verifyPublish } from '../tools/publisher/verify.mjs'
import { runPublish } from '../tools/publisher/publish-core.mjs'
import { startMockGitee, blobSha } from './mock-gitee.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

let passed = 0
const failures = []
const check = (name, fn) => {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failures.push(name)
    console.error(`  ✗ ${name}\n    ${err.message}`)
  }
}
const checkAsync = async (name, fn) => {
  try {
    await fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failures.push(name)
    console.error(`  ✗ ${name}\n    ${err.message}`)
  }
}

/* ---------------- 纯函数 ---------------- */

console.log('配置解析')

check('从 feedUrl 拆出仓库/分支/路径', () => {
  assert.deepEqual(parseFeedUrl('https://gitee.com/shallowdream301/dbshell/raw/master/release/latest.json'), {
    owner: 'shallowdream301',
    repo: 'dbshell',
    branch: 'master',
    path: 'release/latest.json',
  })
})
check('非 raw 链接返回 null', () => {
  assert.equal(parseFeedUrl('https://gitee.com/a/b/releases'), null)
  assert.equal(parseFeedUrl(''), null)
})
check('版本号规整', () => {
  assert.equal(normalizeVersion('v0.4.3'), '0.4.3')
  assert.equal(normalizeVersion('0.4.3-beta.1'), '0.4.3-beta.1')
  assert.equal(normalizeVersion('abc'), '')
})
check('从文件名取版本号', () => {
  assert.equal(versionFromFileName('DBShell-0.4.3-setup.exe'), '0.4.3')
  assert.equal(versionFromFileName('DBShell-0.4.3-portable.exe'), '')
})
check('formatBytes / redact', () => {
  assert.equal(formatBytes(76069025), '73 MB')
  assert.equal(redact('url?access_token=abc123&x=1', 'abc123'), 'url?access_token=***&x=1')
})
check('模板里的占位 token 不算已配置', () => {
  assert.equal(normalizeToken('在这里填 Gitee 私人令牌：https://gitee.com/profile/personal_access_tokens'), '')
  assert.equal(normalizeToken(''), '')
  assert.equal(normalizeToken('   '), '')
  assert.equal(normalizeToken('1234567890abcdef'), '1234567890abcdef')
})

/* ---------------- 假 Gitee ---------------- */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-publisher-test-'))
const version = '9.9.9'
const fileName = `DBShell-${version}-setup.exe`
const payload = crypto.randomBytes(64 * 1024)
fs.writeFileSync(path.join(tmp, fileName), payload)
const expectedSha = crypto.createHash('sha256').update(payload).digest('hex')

const mock = await startMockGitee({ assetDir: tmp })
const { db, calls } = mock

const config = {
  owner: 'me',
  repo: 'demo',
  branch: 'master',
  feedPath: 'release/latest.json',
  feedUrl: mock.feedUrl('master', 'release/latest.json'),
  apiBase: mock.apiBase,
  token: 'test-token',
}

function makeGitee() {
  return createGitee({
    owner: config.owner,
    repo: config.repo,
    token: config.token,
    apiBase: config.apiBase,
    log: () => {},
  })
}

console.log('假 Gitee：首次发布全流程')

let result = null
await checkAsync('发布成功并跑完 5 步', async () => {
  result = await runPublish({
    gitee: makeGitee(),
    config,
    filePath: path.join(tmp, fileName),
    version,
    notes: '新增 A；修复 B',
    mandatory: true,
    verify: (options) => verifyPublish({ ...options, attempts: 3, delayMs: 50 }),
  })
  assert.equal(result.ok, true, `失败：${result.error}`)
  assert.equal(result.steps.filter((item) => item.status === 'ok').length, 5)
})

await checkAsync('创建了 Release v9.9.9', () => {
  assert.ok(calls.includes('POST /releases'))
  assert.ok(db.releases.has(`v${version}`))
  assert.equal(db.releases.get(`v${version}`).name, `DBShell ${version}`)
})

await checkAsync('附件已上传且大小正确', () => {
  const asset = [...db.assets.values()].find((item) => item.name === fileName)
  assert.ok(asset, '没找到附件')
  assert.ok(asset.size > payload.length, '上传体积应大于文件本身（含 multipart 头）')
})

await checkAsync('latest.json 内容正确', () => {
  const file = db.files.get('release/latest.json')
  assert.ok(file, '没有提交 latest.json')
  const manifest = JSON.parse(file.content)
  assert.equal(manifest.version, version)
  assert.equal(manifest.sha256, expectedSha)
  assert.equal(manifest.size, payload.length)
  assert.equal(manifest.mandatory, true)
  assert.deepEqual(manifest.notes, ['新增 A', '修复 B'])
  assert.equal(manifest.url, `http://127.0.0.1:${mock.port}/files/${encodeURIComponent(fileName)}`)
  assert.match(manifest.homepage, /\/releases\/tag\/v9\.9\.9$/)
})

await checkAsync('检测结果全部通过', () => {
  assert.equal(result.verify.ok, true)
  assert.ok(result.verify.checks.length >= 5, `检查项只有 ${result.verify.checks.length} 个`)
  assert.ok(result.verify.checks.every((item) => item.ok))
})

console.log('假 Gitee：覆盖发布 / 冲突重试 / 检测失败')

await checkAsync('同名附件会先删后传，Release 不重复创建', async () => {
  calls.length = 0
  const again = await runPublish({
    gitee: makeGitee(),
    config,
    filePath: path.join(tmp, fileName),
    version,
    notes: '第二次发布',
    verify: (options) => verifyPublish({ ...options, attempts: 3, delayMs: 50 }),
  })
  assert.equal(again.ok, true, again.error)
  assert.ok(calls.some((item) => item.startsWith('DELETE /releases/')), '没有删除同名旧附件')
  assert.ok(!calls.includes('POST /releases'), 'Release 已存在时不应重复创建')
})

await checkAsync('提交冲突会重新取 sha 后重试成功', async () => {
  db.failNextPutOnce = true
  const retry = await runPublish({
    gitee: makeGitee(),
    config,
    filePath: path.join(tmp, fileName),
    version,
    notes: '冲突重试',
    verify: (options) => verifyPublish({ ...options, attempts: 3, delayMs: 50 }),
  })
  assert.equal(retry.ok, true, retry.error)
  const manifest = JSON.parse(db.files.get('release/latest.json').content)
  assert.deepEqual(manifest.notes, ['冲突重试'])
})

await checkAsync('清单版本对不上时检测判失败', async () => {
  const current = db.files.get('release/latest.json')
  const manifest = JSON.parse(current.content)
  manifest.version = '9.9.8'
  db.files.set('release/latest.json', { sha: blobSha(JSON.stringify(manifest)), content: JSON.stringify(manifest) })
  const verify = await verifyPublish({
    feedUrl: config.feedUrl,
    version,
    expected: { size: payload.length, sha256: expectedSha, assetName: fileName },
    attempts: 2,
    delayMs: 30,
  })
  assert.equal(verify.ok, false)
  assert.ok(verify.checks.some((item) => !item.ok))
  db.files.set('release/latest.json', current)
})

/* ---------------- 收尾 ---------------- */

await mock.close()
fs.rmSync(tmp, { recursive: true, force: true })

console.log('')
if (failures.length) {
  console.error(`失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  - ${item}`)
  process.exit(1)
}
console.log(`全部通过（${passed} 项）`)
