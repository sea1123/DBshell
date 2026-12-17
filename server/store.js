import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, ensureDataDir } from './config.js'
import { encrypt, decrypt } from './secret.js'
import { HttpError } from './errors.js'
import { driverMetas, getDriverMeta } from './drivers/index.js'

const FILE = path.join(DATA_DIR, 'connections.json')
const VERSION = 1

/** 注册表里有哪些驱动就接受哪些（MySQL / PostgreSQL / 以后新增的库） */
const DRIVERS = new Set(driverMetas.map((meta) => meta.id))

/** 主机型 / 文件型由驱动 meta.form 决定 */
function isFileDriver(driver) {
  return getDriverMeta(driver)?.form?.kind === 'file'
}

function fileExists() {
  try {
    fs.accessSync(FILE)
    return true
  } catch {
    return false
  }
}

/**
 * 读连接列表（内部结构，密码已解密）。
 *
 * 以前这里用进程内缓存 `cache` 兜住后续读取，结果同一个数据目录被两个进程用时
 * （桌面版开了两个窗口、或者桌面版 + `node server/index.js` 同时跑），
 * A 进程删掉的连接，B 进程的缓存里还在；B 之后随便改一条连接，
 * `writeAll` 就拿它那份带旧连接的列表覆盖文件 —— 用户看到的就是
 * 「删了连接，connections.json 里又回来了」。
 * 文件只有几 KB、增删改都是低频操作，现在每次都从盘上读，天然跟其他实例一致。
 */
function readAll() {
  if (!fileExists()) return []
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch (err) {
    throw new HttpError(500, `连接配置文件损坏：${FILE}（${err.message}）`)
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.connections) ? raw.connections : []
  return list.map((c) => ({
    id: String(c.id),
    name: String(c.name || ''),
    driver: String(c.driver || 'mysql'),
    host: String(c.host || (isFileDriver(c.driver) ? '' : '127.0.0.1')),
    port: Number(c.port) || getDriverMeta(c.driver)?.defaultPort || 3306,
    user: String(c.user || ''),
    password: decrypt(c.password),
    database: String(c.database || ''),
    file: String(c.file || ''),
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
    file: conn.file || '',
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
  const meta = getDriverMeta(driver)
  if (!meta || !DRIVERS.has(driver)) {
    throw new HttpError(400, `不支持的数据库类型：${driver || '（空）'}`)
  }

  const fileDriver = meta.form?.kind === 'file'
  const file = String(input.file ?? existing.file ?? '').trim()

  let host = ''
  let port = 0
  let user = ''

  if (fileDriver) {
    if (!file) throw new HttpError(400, '数据库文件不能为空')
  } else {
    host = String(input.host ?? existing.host ?? '').trim()
    if (!host) throw new HttpError(400, '主机不能为空')

    const defaultPort = meta.defaultPort || 3306
    port = Number(input.port ?? existing.port ?? defaultPort)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, '端口必须是 1-65535 的整数')

    user = String(input.user ?? existing.user ?? '').trim()
    if (!user) throw new HttpError(400, '用户名不能为空')
  }

  const fallbackName = fileDriver ? path.basename(file) : `${host}:${port}`
  const name = String(input.name ?? existing.name ?? '').trim() || fallbackName
  const database = String(input.database ?? existing.database ?? '').trim()

  // 密码：未传该字段表示「保持不变」；传空字符串表示「清空」
  const password = input.password === undefined ? (existing.password ?? '') : String(input.password)

  return {
    driver, host, port, user, name, database, file, password,
    ssl: fileDriver ? false : Boolean(input.ssl ?? existing.ssl ?? false),
    ssh: fileDriver
      ? { enabled: false, host: '', port: 22, user: '', password: '', keyPath: '', passphrase: '' }
      : validateSsh(input.ssh, existing.ssh),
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