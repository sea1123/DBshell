import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, ensureDataDir } from './config.js'
import { encrypt, decrypt } from './secret.js'
import { HttpError } from './errors.js'

const FILE = path.join(DATA_DIR, 'connections.json')
const VERSION = 1

const DRIVERS = new Set(['mysql', 'postgres'])

let cache = null

function fileExists() {
  try {
    fs.accessSync(FILE)
    return true
  } catch {
    return false
  }
}

/** 返回内部结构（密码已解密）：[{ id, name, driver, host, port, user, password, database, ssl }] */
function readAll() {
  if (cache) return cache
  if (!fileExists()) {
    cache = []
    return cache
  }
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch (err) {
    throw new HttpError(500, `连接配置文件损坏：${FILE}（${err.message}）`)
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.connections) ? raw.connections : []
  cache = list.map((c) => ({
    id: String(c.id),
    name: String(c.name || ''),
    driver: String(c.driver || 'mysql'),
    host: String(c.host || '127.0.0.1'),
    port: Number(c.port) || (c.driver === 'postgres' ? 5432 : 3306),
    user: String(c.user || ''),
    password: decrypt(c.password),
    database: String(c.database || ''),
    ssl: Boolean(c.ssl),
    // SSH 隧道配置（密码同样加密保存）
    ssh: {
      enabled: Boolean(c.ssh?.enabled),
      host: String(c.ssh?.host || ''),
      port: Number(c.ssh?.port) || 22,
      user: String(c.ssh?.user || ''),
      password: decrypt(c.ssh?.password),
      keyPath: String(c.ssh?.keyPath || ''),
      passphrase: decrypt(c.ssh?.passphrase),
    },
    createdAt: c.createdAt || null,
    updatedAt: c.updatedAt || null,
  }))
  return cache
}

function writeAll(list) {
  ensureDataDir()
  const payload = {
    version: VERSION,
    updatedAt: new Date().toISOString(),
    connections: list.map((c) => ({
      ...c,
      password: encrypt(c.password),
      ssh: c.ssh
        ? { ...c.ssh, password: encrypt(c.ssh.password), passphrase: encrypt(c.ssh.passphrase) }
        : undefined,
    })),
  }
  const tmp = `${FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, FILE)
  cache = list
}

/** 对外的安全结构：绝不包含密码，只告诉前端「是否已保存密码」 */
export function toPublic(conn) {
  return {
    id: conn.id,
    name: conn.name,
    driver: conn.driver,
    host: conn.host,
    port: conn.port,
    user: conn.user,
    database: conn.database,
    ssl: conn.ssl,
    ssh: {
      enabled: Boolean(conn.ssh?.enabled),
      host: conn.ssh?.host || '',
      port: conn.ssh?.port || 22,
      user: conn.ssh?.user || '',
      keyPath: conn.ssh?.keyPath || '',
      hasPassword: Boolean(conn.ssh?.password),
      hasPassphrase: Boolean(conn.ssh?.passphrase),
    },
    hasPassword: Boolean(conn.password),
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  }
}

export function listConnections() {
  return readAll().map(toPublic)
}

export function getConnection(id) {
  const found = readAll().find((c) => c.id === String(id))
  if (!found) throw new HttpError(404, '连接不存在')
  return found
}

export function findConnection(id) {
  return readAll().find((c) => c.id === String(id)) || null
}

function validate(input, existing = {}) {
  const driver = String(input.driver ?? existing.driver ?? '').toLowerCase()
  if (!DRIVERS.has(driver)) throw new HttpError(400, '不支持的数据库类型（目前支持 MySQL / PostgreSQL）')

  const host = String(input.host ?? existing.host ?? '').trim()
  if (!host) throw new HttpError(400, '主机不能为空')

  const defaultPort = driver === 'postgres' ? 5432 : 3306
  const port = Number(input.port ?? existing.port ?? defaultPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, '端口必须是 1-65535 的整数')

  const user = String(input.user ?? existing.user ?? '').trim()
  if (!user) throw new HttpError(400, '用户名不能为空')

  const name = String(input.name ?? existing.name ?? '').trim() || `${host}:${port}`
  const database = String(input.database ?? existing.database ?? '').trim()

  // 密码：未传该字段表示「保持不变」；传空字符串表示「清空」
  const password = input.password === undefined ? (existing.password ?? '') : String(input.password)

  return {
    driver, host, port, user, name, database, password,
    ssl: Boolean(input.ssl ?? existing.ssl ?? false),
    ssh: validateSsh(input.ssh, existing.ssh),
  }
}

/** SSH 隧道：整体可开关；密码/私钥口令同样「不传即保持」 */
function validateSsh(input, existing) {
  const prev = existing || {}
  const source = input === undefined ? prev : { ...prev, ...input }
  const enabled = Boolean(source.enabled)

  if (!enabled) {
    return { enabled: false, host: prev.host || '', port: prev.port || 22, user: prev.user || '', password: prev.password || '', keyPath: prev.keyPath || '', passphrase: prev.passphrase || '' }
  }

  const host = String(source.host ?? '').trim()
  if (!host) throw new HttpError(400, 'SSH 主机不能为空')
  const port = Number(source.port ?? 22)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'SSH 端口必须是 1-65535 的整数')
  const user = String(source.user ?? '').trim()
  if (!user) throw new HttpError(400, 'SSH 用户名不能为空')

  const keyPath = String(source.keyPath ?? '').trim()
  const password = source.password === undefined ? (prev.password ?? '') : String(source.password)
  const passphrase = source.passphrase === undefined ? (prev.passphrase ?? '') : String(source.passphrase)

  if (!keyPath && !password) throw new HttpError(400, 'SSH 需要填密码或者私钥路径')

  return { enabled: true, host, port, user, password, keyPath, passphrase }
}

export function createConnection(input) {
  const fields = validate(input)
  const now = new Date().toISOString()
  const conn = { id: crypto.randomUUID(), ...fields, createdAt: now, updatedAt: now }
  writeAll([...readAll(), conn])
  return toPublic(conn)
}

export function updateConnection(id, input) {
  const list = readAll()
  const idx = list.findIndex((c) => c.id === String(id))
  if (idx < 0) throw new HttpError(404, '连接不存在')
  const merged = { ...list[idx], ...validate(input, list[idx]) }
  merged.updatedAt = new Date().toISOString()
  const next = [...list]
  next[idx] = merged
  writeAll(next)
  return toPublic(merged)
}

export function deleteConnection(id) {
  const list = readAll()
  const next = list.filter((c) => c.id !== String(id))
  if (next.length === list.length) throw new HttpError(404, '连接不存在')
  writeAll(next)
}

export function dataFilePath() {
  return FILE
}