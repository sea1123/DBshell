import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, ensureDataDir } from './config.js'

const KEY_FILE = path.join(DATA_DIR, 'key.bin')
const PREFIX = 'enc1:'

let cachedKey = null

/**
 * 本机密钥：首次运行时随机生成，保存到数据目录（POSIX 下权限 0600）。
 * 作用是让 connections.json 单独被拷走时密码不可读，属于「防误传」级别，
 * 不是抗本地攻击的强加密。
 */
function key() {
  if (cachedKey) return cachedKey
  ensureDataDir()
  let raw
  try {
    raw = fs.readFileSync(KEY_FILE)
    if (raw.length !== 32) throw new Error('bad key length')
  } catch {
    raw = crypto.randomBytes(32)
    fs.writeFileSync(KEY_FILE, raw, { mode: 0o600 })
  }
  cachedKey = crypto.createHash('sha256').update(raw).digest()
  return cachedKey
}

export function encrypt(plain) {
  const text = plain == null ? '' : String(plain)
  if (!text) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + Buffer.concat([iv, tag, body]).toString('base64')
}

export function decrypt(stored) {
  const text = stored == null ? '' : String(stored)
  if (!text) return ''
  if (!text.startsWith(PREFIX)) return text
  try {
    const buf = Buffer.from(text.slice(PREFIX.length), 'base64')
    const iv = buf.subarray(0, 12)
    const tag = buf.subarray(12, 28)
    const body = buf.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}