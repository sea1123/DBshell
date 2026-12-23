/** SQL 历史与审计日志的读写接口 */

import express from 'express'
import path from 'node:path'
import {
  queryHistory, deleteHistory, clearHistory,
  queryAudit, clearAudit, auditStats,
} from '../audit.js'
import { DATA_DIR } from '../config.js'

export const router = express.Router()

function readFilters(source) {
  const parseTime = (value) => {
    if (value === undefined || value === null || value === '') return undefined
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : undefined
  }
  const list = (value) => {
    if (!value) return []
    if (Array.isArray(value)) return value.map(String)
    return String(value).split(',').map((item) => item.trim()).filter(Boolean)
  }
  return {
    from: parseTime(source.from),
    to: parseTime(source.to),
    kinds: list(source.kinds || source.ops),
    ops: list(source.ops || source.kinds),
    keyword: source.keyword ? String(source.keyword) : '',
    connectionId: source.connectionId ? String(source.connectionId) : '',
    database: source.database ? String(source.database) : '',
    limit: Number(source.limit) || 500,
  }
}

/** 数据目录的实际位置：界面上要告诉用户文件到底在哪 */
router.get('/data-dir', (req, res) => {
  res.json({
    dir: DATA_DIR,
    files: {
      audit: path.join(DATA_DIR, 'audit-log.json'),
      history: path.join(DATA_DIR, 'sql-history.json'),
      connections: path.join(DATA_DIR, 'connections.json'),
      // 设置 → 数据存储 里展示的关键文件
      secret: path.join(DATA_DIR, 'key.bin'),
      update: path.join(DATA_DIR, 'update.json'),
      drivers: path.join(DATA_DIR, 'drivers'),
      annotations: path.join(DATA_DIR, 'view-annotations.json'),
      savedQueries: path.join(DATA_DIR, 'saved-queries.json'),
    },
  })
})
/* ---------------- SQL 历史 ---------------- */

router.get('/history', (req, res) => {
  const filters = readFilters(req.query)
  res.json(queryHistory(filters))
})

router.post('/history/delete', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []
  if (!ids.length) return res.json({ ok: true, deleted: 0 })
  res.json({ ok: true, deleted: deleteHistory(ids) })
})

router.post('/history/clear', (req, res) => {
  res.json({ ok: true, deleted: clearHistory() })
})

/* ---------------- 审计日志 ---------------- */

router.get('/audit', (req, res) => {
  const filters = readFilters(req.query)
  res.json({ ...queryAudit(filters), stats: auditStats() })
})

router.post('/audit/clear', (req, res) => {
  res.json({ ok: true, deleted: clearAudit() })
})
