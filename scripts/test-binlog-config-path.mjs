/**
 * binlog 未开启时，诊断页给出的 my.ini / my.cnf 路径：
 * 必须是从安装根目录 basedir 开始的完整路径，不能只写一个文件名。
 *
 * 用法：node scripts/test-binlog-config-path.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guessConfigFile } from '../server/drivers/mysql.js'

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

console.log('配置文件路径')
check('Windows 远程实例：basedir + my.ini', () => {
  assert.equal(
    guessConfigFile({ basedir: 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\', version: '8.0.11' }, '172.16.21.2'),
    'C:\\Program Files\\MySQL\\MySQL Server 8.0\\my.ini',
  )
})

check('末尾斜杠会被去掉，不会出现双斜杠', () => {
  const result = guessConfigFile({ basedir: 'D:\\mysql\\\\' }, '10.0.0.8')
  assert.equal(result, 'D:\\mysql\\my.ini')
  assert.ok(!result.includes('\\\\'), result)
})

check('Linux 远程实例：basedir + my.cnf', () => {
  assert.equal(guessConfigFile({ basedir: '/usr/local/mysql/' }, '10.0.0.9'), '/usr/local/mysql/my.cnf')
})

check('没有 basedir 时返回空串（回退到通用提示）', () => {
  assert.equal(guessConfigFile({}, '127.0.0.1'), '')
})

check('本机连接：basedir 下真实存在的文件优先', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-mycnf-'))
  try {
    fs.writeFileSync(path.join(dir, 'my.ini'), '[mysqld]\n')
    assert.equal(guessConfigFile({ basedir: dir }, 'localhost'), path.join(dir, 'my.ini'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('本机连接：找不到文件时仍按安装根目录给完整路径', () => {
  const missing = 'C:\\DBSHELL-MISSING-MYSQL\\MySQL Server 9.9'
  assert.equal(guessConfigFile({ basedir: missing, version: '9.9.9' }, '127.0.0.1'), `${missing}\\my.ini`)
})

console.log('')
console.log(`全部通过（${passed} 项）`)
