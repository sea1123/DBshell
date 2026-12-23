/**
 * 「已保存查询」的本机存储。
 *
 * 放在数据目录的 saved-queries.json（和 SQL 历史 / 审计同一个位置），
 * 这样桌面版随机端口重启、或者浏览器换端口，都不会丢已保存的 SQL。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'
import { HttpError } from './errors.js'

const FILE = path.join(DATA_DIR, 'saved-queries.json')
const MAX_NAME_LENGTH = 100
const MAX_QUERIES = 500

function normalize(item) {
  if (!item || typeof item !== 'object') return null
  const id = String(item.id || '').trim()
  const name = String(item.name || '').trim()
  const sql = String(item.sql || '')
  if (!id || !name) return null
  const now = Date.now()
  const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : now
  const updatedAt = Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : createdAt
  return { id, name, sql, createdAt, updatedAt }
}

function readAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.queries) ? raw.queries : []
    return list.map(normalize).filter(Boolean)
  } catch {
    return []
  }
}

function writeAll(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmp = `${FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(list), 'utf8')
  fs.renameSync(tmp, FILE)
}

function publicItem(item) {
  return { id: item.id, name: item.name, sql: item.sql, createdAt: item.createdAt, updatedAt: item.updatedAt }
}

export function savedQueriesFile() {
  return FILE
}

export function listSavedQueries() {
  return readAll()
    .map(publicItem)
    .sort((left, right) => right.updatedAt - left.updatedAt)
}

/**
 * 保存一条查询。
 * - 传 id：按 id 更新（改名撞到别的查询 → 409）
 * - 不传 id：同名查询已存在时，只有 overwrite: true 才覆盖，否则 409
 */
export function saveSavedQuery(input = {}) {
  const name = String(input.name ?? '').trim()
  const sql = String(input.sql ?? '')
  if (!name) throw new HttpError(400, '查询名称不能为空')
  if (name.length > MAX_NAME_LENGTH) throw new HttpError(400, `查询名称不能超过 ${MAX_NAME_LENGTH} 个字符`)
  if (!sql.trim()) throw new HttpError(400, 'SQL 内容不能为空')

  const now = Date.now()
  const list = readAll()
  const id = String(input.id ?? '').trim()

  if (id) {
    const index = list.findIndex((item) => item.id === id)
    if (index < 0) throw new HttpError(404, '已保存查询不存在（可能已被删除）')
    const duplicate = list.find((item) => item.id !== id && item.name === name)
    if (duplicate) {
      throw new HttpError(409, `已存在同名查询「${name}」，请换个名称`, {
        code: 'SAVED_QUERY_EXISTS',
        existing: publicItem(duplicate),
      })
    }
    const next = { ...list[index], name, sql, updatedAt: now }
    list[index] = next
    writeAll(list)
    return publicItem(next)
  }

  const existingIndex = list.findIndex((item) => item.name === name)
  if (existingIndex >= 0) {
    if (!input.overwrite) {
      throw new HttpError(409, `已存在同名查询「${name}」，确认覆盖后再保存`, {
        code: 'SAVED_QUERY_EXISTS',
        existing: publicItem(list[existingIndex]),
      })
    }
    const next = { ...list[existingIndex], sql, updatedAt: now }
    list[existingIndex] = next
    writeAll(list)
    return publicItem(next)
  }

  const item = { id: crypto.randomUUID(), name, sql, createdAt: now, updatedAt: now }
  list.push(item)
  const trimmed = list.length > MAX_QUERIES ? list.slice(list.length - MAX_QUERIES) : list
  writeAll(trimmed)
  return publicItem(item)
}

export function deleteSavedQuery(id) {
  const target = String(id ?? '').trim()
  if (!target) throw new HttpError(400, '缺少要删除的查询 id')
  const list = readAll()
  const next = list.filter((item) => item.id !== target)
  if (next.length === list.length) throw new HttpError(404, '已保存查询不存在（可能已被删除）')
  writeAll(next)
  return 1
}
