/**
 * 发布工具「浏览…」返回路径的编码回归测试。
 *
 * 背景：PowerShell 的标准输出是本地代码页（中文系统 GBK），Node 按 UTF-8 直接读会把
 * `D:\tool\数据库\...` 读成乱码，页面报「文件不存在」。现在统一走 UTF-8 Base64。
 *
 * 用法：node scripts/test-publisher-pick-path.mjs
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { decodePickedPath } from '../tools/publisher/server.mjs'

const execFileAsync = promisify(execFile)
const SAMPLE = 'D:\\tool\\数据库\\release\\DBShell-0.4.4-setup.exe'

// 和 pickInstallerFile() 里完全一样的方式：PowerShell 输出 UTF-8 Base64
const script = [
  '$path = "D:\\tool\\数据库\\release\\DBShell-0.4.4-setup.exe"',
  '$bytes = [System.Text.Encoding]::UTF8.GetBytes($path)',
  '[Console]::Out.WriteLine([Convert]::ToBase64String($bytes))',
].join('; ')
const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', script])
assert.equal(decodePickedPath(stdout), SAMPLE)
console.log('  ✓ 中文路径经 PowerShell → Base64 → Node 解码后一致')

assert.equal(decodePickedPath(''), '')
console.log('  ✓ 取消选择（空输出）返回空串')

assert.equal(decodePickedPath('\r\n  \r\n'), '')
console.log('  ✓ 只有空白的输出返回空串')

assert.equal(decodePickedPath('not-base64!!'), '')
console.log('  ✓ 非法输出不会返回乱码路径')

console.log('')
console.log('全部通过（4 项）')
