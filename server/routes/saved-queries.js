/** 已保存查询：查看 / 保存 / 覆盖 / 删除 */

import express from 'express'
import { deleteSavedQuery, listSavedQueries, saveSavedQuery } from '../saved-queries.js'

export const router = express.Router()

router.get('/saved-queries', (req, res) => {
  res.json({ queries: listSavedQueries() })
})

router.post('/saved-queries', (req, res) => {
  const query = saveSavedQuery(req.body || {})
  res.json({ query })
})

router.delete('/saved-queries/:id', (req, res) => {
  res.json({ ok: true, deleted: deleteSavedQuery(req.params.id) })
})
