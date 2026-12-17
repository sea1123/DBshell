/**
 * SQL 历史与审计日志的本地存储。
 *
 * 设计取舍：
 *  - 都放本地 JSON 文件（DATA_DIR 下），不写进用户的业务库。
 *    理由：审计的目的是「防误删」，本地记录不会因为库连不上/权限不足而丢；也不会污染业务库。
 *  - 追加写入用「读-改-写」，单进程（本地工具）足够；条目上限滚动淘汰，避免无限增长。
 */

import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'

const MAX_HISTORY = 3000
const MAX_AUDIT = 20000

function filePath(name) {
  return path.join(DATA_DIR, name)
}

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(filePath(name), 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

function writeJson(name, list) {
  const target = filePath(name)
  const tmp = `${target}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(list), 'utf8')
  fs.renameSync(tmp, target)
}

let seq = Date.now()

function nextId() {
  seq += 1
  return `${seq.toString(36)}`
}

/** 判断 SQL 的类型，用于「增删改查」筛选 */
export function classifySql(sql) {
  const text = String(sql || '')
    .replace(/^\s*(?:\/\*[\s\S]*?\*\/|--[^\n]*\n|#[^\n]*\n|\s)+/g, '')
    .trim()
  const keyword = (text.match(/^[A-Za-z]+/) || [''])[0].toUpperCase()
  if (keyword === 'SELECT' || keyword === 'SHOW' || keyword === 'DESC' || keyword === 'DESCRIBE' || keyword === 'EXPLAIN') {
    return 'select'
  }
  if (keyword === 'INSERT' || keyword === 'REPLACE') return 'insert'
  if (keyword === 'UPDATE') return 'update'
  if (keyword === 'DELETE') return 'delete'
  if (keyword === 'CREATE' || keyword === 'ALTER' || keyword === 'DROP' || keyword === 'TRUNCATE' || keyword === 'RENAME') {
    return 'ddl'
  }
  return 'other'
}

/* ---------------- SQL 历史 ---------------- */

export function addHistory(entry) {
  const list = readJson('sql-history.json', [])
  list.push({
    id: nextId(),
    at: Date.now(),
    kind: classifySql(entry.sql),
    ...entry,
  })
  const trimmed = list.length > MAX_HISTORY ? list.slice(list.length - MAX_HISTORY) : list
  writeJson('sql-history.json', trimmed)
}

/** 记录里出现过的数据库名（去重、排序），给筛选下拉用 */
function collectDatabases(list) {
  const names = new Set()
  for (const item of list) {
    const name = String(item?.database || '').trim()
    if (name) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

/** 按时间、类型、数据库、关键词筛选；默认倒序（最新在前） */
export function queryHistory({ from, to, kinds, keyword, connectionId, database, limit = 500 } = {}) {
  let list = readJson('sql-history.json', [])
  if (from) list = list.filter((item) => item.at >= from)
  if (to) list = list.filter((item) => item.at <= to)
  if (Array.isArray(kinds) && kinds.length) {
    const wanted = new Set(kinds)
    list = list.filter((item) => wanted.has(item.kind))
  }
  if (connectionId) list = list.filter((item) => item.connectionId === connectionId)
  // 下拉里的候选库来自当前时间/类型/连接范围内的所有记录（不受关键词/库筛选影响）
  const databases = collectDatabases(list)
  if (keyword) {
    const needle = String(keyword).toLowerCase()
    list = list.filter(
      (item) =>
        String(item.sql || '').toLowerCase().includes(needle) ||
        String(item.database || '').toLowerCase().includes(needle),
    )
  }
  if (database) list = list.filter((item) => item.database === database)
  list = [...list].reverse()
  return { total: list.length, items: list.slice(0, Math.min(Math.max(limit, 1), 3000)), databases }
}

export function deleteHistory(ids) {
  const list = readJson('sql-history.json', [])
  if (!Array.isArray(ids) || !ids.length) return 0
  const drop = new Set(ids)
  const kept = list.filter((item) => !drop.has(item.id))
  writeJson('sql-history.json', kept)
  return list.length - kept.length
}

export function clearHistory() {
  const list = readJson('sql-history.json', [])
  writeJson('sql-history.json', [])
  return list.length
}

/* ---------------- 审计日志（增删改/DDL） ---------------- */

const AUDIT_KEEP = MAX_AUDIT

export function addAudit(entry) {
  const list = readJson('audit-log.json', [])
  list.push({ id: nextId(), at: Date.now(), ...entry })
  const trimmed = list.length > AUDIT_KEEP ? list.slice(list.length - AUDIT_KEEP) : list
  writeJson('audit-log.json', trimmed)
}

export function queryAudit({ from, to, ops, keyword, connectionId, database, limit = 500 } = {}) {
  let list = readJson('audit-log.json', [])
  if (from) list = list.filter((item) => item.at >= from)
  if (to) list = list.filter((item) => item.at <= to)
  if (Array.isArray(ops) && ops.length) {
    const wanted = new Set(ops)
    list = list.filter((item) => wanted.has(item.op))
  }
  if (connectionId) list = list.filter((item) => item.connectionId === connectionId)
  const databases = collectDatabases(list)
  if (keyword) {
    const needle = String(keyword).toLowerCase()
    list = list.filter(
      (item) =>
        String(item.table || '').toLowerCase().includes(needle) ||
        String(item.summary || '').toLowerCase().includes(needle) ||
        JSON.stringify(item.detail || '').toLowerCase().includes(needle),
    )
  }
  if (database) list = list.filter((item) => item.database === database)
  list = [...list].reverse()
  return { total: list.length, items: list.slice(0, Math.min(Math.max(limit, 1), 5000)), databases }
}

export function clearAudit() {
  const list = readJson('audit-log.json', [])
  writeJson('audit-log.json', [])
  return list.length
}

export function auditStats() {
  const list = readJson('audit-log.json', [])
  return { total: list.length, latest: list.length ? list[list.length - 1].at : null }
}
