/**
 * publish-update.mjs 的测试：纯函数 + 真实 CLI 跑一遍（不联网、不碰 release/）。
 *
 * 用法：node scripts/test-publish-update.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  parseRepo,
  repoFromPackage,
  splitNotes,
  versionFromInstallerName,
  pickNewestInstaller,
  buildManifest,
} from './publish-update.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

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

console.log('从链接里认 Gitee 仓库')

check('raw 文件地址', () => {
  assert.equal(parseRepo('https://gitee.com/shallowdream301/dbshell/raw/master/release/latest.json'), 'shallowdream301/dbshell')
})
check('releases 页面地址', () => {
  assert.equal(parseRepo('https://gitee.com/someone/dbshell/releases/tag/v0.4.2'), 'someone/dbshell')
})
check('带 .git 后缀', () => {
  assert.equal(parseRepo('https://gitee.com/someone/dbshell.git'), 'someone/dbshell')
})
check('不是 Gitee 链接返回空串', () => {
  assert.equal(parseRepo('https://github.com/someone/dbshell'), '')
  assert.equal(parseRepo(''), '')
  assert.equal(parseRepo(null), '')
})
check('package.json 里 feedUrl 优先', () => {
  const pkg = {
    dbshellUpdate: {
      feedUrl: 'https://gitee.com/a-repo/named/raw/master/release/latest.json',
      homepage: 'https://gitee.com/other/name/releases',
    },
  }
  assert.equal(repoFromPackage(pkg), 'a-repo/named')
})
check('没有 feedUrl 时退回 homepage', () => {
  const pkg = { dbshellUpdate: { homepage: 'https://gitee.com/someone/dbshell/releases' } }
  assert.equal(repoFromPackage(pkg), 'someone/dbshell')
})
check('其它字段都没有时退回 repository', () => {
  assert.equal(repoFromPackage({ repository: { url: 'https://gitee.com/someone/repo.git' } }), 'someone/repo')
  assert.equal(repoFromPackage({}), '')
})

console.log('更新说明拆分')

check('分号与换行都算分隔', () => {
  assert.deepEqual(splitNotes('修复 A；新增 B;C\n改进 D'), ['修复 A', '新增 B', 'C', '改进 D'])
})
check('去掉行首符号和空白', () => {
  assert.deepEqual(splitNotes('- 修复 A\n* 新增 B\n• 改进 C'), ['修复 A', '新增 B', '改进 C'])
})
check('空输入得到空数组', () => {
  assert.deepEqual(splitNotes(''), [])
  assert.deepEqual(splitNotes(undefined), [])
})

console.log('安装包识别')

check('从文件名取版本号', () => {
  assert.equal(versionFromInstallerName('DBShell-0.4.3-setup.exe'), '0.4.3')
  assert.equal(versionFromInstallerName('DBShell-1.0.0-beta.1-setup.exe'), '1.0.0-beta.1')
  assert.equal(versionFromInstallerName('DBShell-0.4.3-portable.exe'), '')
  assert.equal(versionFromInstallerName('DBShell-0.4.3-setup.exe.blockmap'), '')
})
check('挑最新修改的那个安装包', () => {
  const newest = pickNewestInstaller([
    { name: 'DBShell-0.4.0-setup.exe', path: 'a', mtimeMs: 300 },
    { name: 'DBShell-0.4.2-setup.exe', path: 'b', mtimeMs: 900 },
    { name: 'DBShell-0.4.1-setup.exe.blockmap', path: 'c', mtimeMs: 999 },
  ])
  assert.equal(newest.path, 'b')
})
check('目录里没有安装包返回 null', () => {
  assert.equal(pickNewestInstaller([]), null)
  assert.equal(pickNewestInstaller([{ name: 'readme.txt', path: 'x', mtimeMs: 1 }]), null)
})

console.log('清单组装')

check('没有说明时给默认一条', () => {
  const manifest = buildManifest({
    version: '0.4.3',
    url: 'https://example.com/a.exe',
    sha256: 'a'.repeat(64),
    size: 1024,
    pubDate: '2026-12-06',
    notes: [],
    mandatory: false,
    homepage: 'https://gitee.com/someone/dbshell/releases/tag/v0.4.3',
  })
  assert.deepEqual(manifest.notes, ['升级到 0.4.3'])
  assert.equal(manifest.mandatory, false)
  assert.deepEqual(Object.keys(manifest), ['version', 'url', 'sha256', 'size', 'pubDate', 'notes', 'mandatory', 'homepage'])
})
check('mandatory 只有明确传 true 才算', () => {
  const base = { version: '1.0.0', url: 'https://e.com/a', sha256: 'b'.repeat(64), size: 1, pubDate: '2026-01-01', notes: ['x'] }
  assert.equal(buildManifest(base).mandatory, false)
  assert.equal(buildManifest({ ...base, mandatory: 'yes' }).mandatory, false)
  assert.equal(buildManifest({ ...base, mandatory: true }).mandatory, true)
})

/* ---------------- 真跑 CLI（不联网） ---------------- */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-publish-'))
const fakeExe = path.join(tmp, 'DBShell-9.9.9-setup.exe')
const payload = crypto.randomBytes(4096)
fs.writeFileSync(fakeExe, payload)
const expectedSha = crypto.createHash('sha256').update(payload).digest('hex')

function runPublish(args) {
  return spawnSync(process.execPath, [path.join(here, 'publish-update.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DBSHELL_UPDATE_URL: '' },
  })
}

console.log('CLI：本地自测模式（--base-url）')

const outDir = path.join(tmp, 'out')
const first = runPublish([
  '--version', '9.9.9',
  '--exe', fakeExe,
  '--base-url', 'http://127.0.0.1:4599',
  '--out', outDir,
])
check('退出码 0', () => {
  assert.equal(first.status, 0, `stdout=${first.stdout}\nstderr=${first.stderr}`)
})
check('生成 latest.json 且内容正确', () => {
  const file = path.join(outDir, 'latest.json')
  assert.ok(fs.existsSync(file), '没有生成 latest.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(manifest.version, '9.9.9')
  assert.equal(manifest.url, 'http://127.0.0.1:4599/DBShell-9.9.9-setup.exe')
  assert.equal(manifest.sha256, expectedSha)
  assert.equal(manifest.size, payload.length)
  assert.deepEqual(manifest.notes, ['升级到 9.9.9'])
  assert.match(manifest.pubDate, /^\d{4}-\d{2}-\d{2}$/)
})
check('输出里提示了本地自测与提交步骤', () => {
  assert.match(first.stdout, /已生成更新清单/)
  assert.match(first.stdout, /地址来源：--base-url/)
})

console.log('CLI：更新说明与仓库自动识别')

const second = runPublish([
  '--version', '9.9.9',
  '--exe', fakeExe,
  '--notes', '修复 A；新增 B',
  '--out', path.join(tmp, 'out2'),
])
check('没给 --gitee 也能从 package.json 认出仓库并拼地址', () => {
  assert.equal(second.status, 0, `stdout=${second.stdout}\nstderr=${second.stderr}`)
  const manifest = JSON.parse(fs.readFileSync(path.join(tmp, 'out2', 'latest.json'), 'utf8'))
  assert.match(manifest.url, /^https:\/\/gitee\.com\/shallowdream301\/dbshell\/releases\/download\/v9\.9\.9\//)
  assert.equal(manifest.homepage, 'https://gitee.com/shallowdream301/dbshell/releases/tag/v9.9.9')
  assert.deepEqual(manifest.notes, ['修复 A', '新增 B'])
})

console.log('CLI：找不到安装包时的提示')

const third = runPublish(['--version', '0.0.1', '--exe', path.join(tmp, 'nope.exe'), '--out', tmp])
check('退出码非 0 且提示先打包', () => {
  assert.notEqual(third.status, 0)
  assert.match(`${third.stdout}${third.stderr}`, /找不到安装包/)
})

fs.rmSync(tmp, { recursive: true, force: true })

if (process.exitCode) {
  console.error(`\n有失败项（通过 ${passed} 项）`)
} else {
  console.log(`\n全部通过（${passed} 项）`)
}