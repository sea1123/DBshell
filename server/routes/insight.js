/**
 * 「诊断类」接口：执行计划分析、慢 SQL、锁与事务、binlog 浏览。
 *
 * 这些功能高度依赖数据库版本与配置，所以统一原则：
 *  - 能力不具备时返回结构化说明（available: false + 原因 + 怎么开），不抛 500
 *  - 只做只读查询；唯一的写操作是 KILL（需要显式传确认）
 */

import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError, normalizeDbError } from '../errors.js'
import { dropPools } from '../pools.js'

export const router = express.Router()

function resolve(body) {
  const connectionId = String(body.connectionId || '')
  if (!connectionId) throw new HttpError(400, '缺少 connectionId')
  const conn = getConnection(connectionId)
  // 显式传空字符串表示「不限定数据库」（诊断页的「全部数据库」筛选）；
  // 完全没传时才退回连接自己的默认库，保持旧调用的兼容。
  const database = body.database == null ? String(conn.database || '') : String(body.database)
  return { conn, database, driver: getDriver(conn.driver) }
}

/** 把查询结果（可能是对象数组）转成纯 JSON */
function rowsOf(result) {
  if (!result) return []
  if (Array.isArray(result.rows)) return result.rows
  return []
}

/* ==================== 1. 执行计划分析 ==================== */

router.post('/analyze', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const sql = String(req.body?.sql || '').trim()
    if (!sql) throw new HttpError(400, 'SQL 不能为空')
    if (!/^select\b/i.test(sql.replace(/^\s*(?:\/\*[\s\S]*?\*\/|--[^\n]*\n|\s)+/g, ''))) {
      throw new HttpError(400, '只有 SELECT 语句可以做执行计划分析')
    }
    if (typeof driver.explain !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持执行计划分析：${driver.meta.label}`)
    }
    const result = await driver.explain(conn, database, sql)
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/* ==================== 2. 慢 SQL ==================== */

router.post('/slow-queries', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (typeof driver.slowQueries !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持慢 SQL 查询：${driver.meta.label}`)
    }
    const result = await driver.slowQueries(conn, database, {
      limit: Number(req.body?.limit) || 200,
      minSeconds: Number(req.body?.minSeconds) || 0,
    })
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/* ==================== 3. 锁与事务 ==================== */

router.post('/locks', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (typeof driver.locks !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持锁查询：${driver.meta.label}`)
    }
    const result = await driver.locks(conn, database)
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

router.post('/locks/kill', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const sessionId = String(req.body?.sessionId || '').trim()
    if (!/^\d+$/.test(sessionId)) throw new HttpError(400, '会话 ID 必须是数字')
    if (req.body?.confirm !== true) throw new HttpError(400, '终止会话需要显式确认')
    if (typeof driver.killSession !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持终止会话：${driver.meta.label}`)
    }
    const result = await driver.killSession(conn, database, sessionId)
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/* ==================== 4. binlog ==================== */

router.post('/binlog', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (typeof driver.binlogInfo !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持 binlog 浏览：${driver.meta.label}`)
    }
    const result = await driver.binlogInfo(conn, database)
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

router.post('/binlog/events', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const file = String(req.body?.file || '').trim()
    if (!file || file.includes('..') || !/^[\w.-]+$/.test(file)) throw new HttpError(400, 'binlog 文件名不合法')
    if (typeof driver.binlogEvents !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持 binlog 浏览：${driver.meta.label}`)
    }
    const result = await driver.binlogEvents(conn, database, { file, limit: Number(req.body?.limit) || 200 })
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/* ==================== 4.5 诊断开关 ==================== */

router.post('/diagnostics/switch', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (typeof driver.setDiagnosticSwitch !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持修改诊断开关：${driver.meta.label}`)
    }
    const name = String(req.body?.name || '')
    const result = await driver.setDiagnosticSwitch(conn, database, {
      name,
      enabled: Boolean(req.body?.enabled),
      value: req.body?.value,
    })

    /**
     * long_query_time 是会话级变量：改 GLOBAL 只对「新建立的连接」生效，
     * 池子里已有的连接还停在旧值上，慢查询就不会被记录。
     * 所以改完这类变量后丢掉连接池，让后续查询用新会话。
     */
    if (result.ok && ['long_query_time', 'slow_query_log', 'log_output'].includes(name.toLowerCase())) {
      await dropPools(conn.id)
      result.poolsReset = true
      result.note = result.note || '连接池已重建，新会话会按新设置生效'
    }

    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})
/* ==================== 6. 自动回滚（按驱动） ==================== */

/** 回滚执行只允许 DML：防止前端被篡改成 DDL/DCL 脚本 */
const ROLLBACK_DML = /^(INSERT|UPDATE|DELETE|MERGE)\b/i

function assertRollbackDml(sql) {
  const text = String(sql || '').replace(/^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)+/, '')
  if (!ROLLBACK_DML.test(text)) {
    throw new HttpError(400, `回滚脚本里只能执行 DML，发现非 DML 语句：${String(sql).slice(0, 80)}`)
  }
}

/** 生成「回到某时间窗之前」的逆向 SQL；不同驱动走各自的原生日志/备份 */
router.post('/rollback/info', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (typeof driver.rollbackInfo !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持自动回滚：${driver.meta.label}`)
    }
    const result = await driver.rollbackInfo(conn, database)
    // Oracle 的联机/归档日志数组只在生成预览时用，列表接口只回数量，避免响应过大
    if (result && typeof result === 'object') {
      delete result.onlineLogs
      delete result.archivedLogs
    }
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

router.post('/rollback/preview', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const file = String(req.body?.file || '').trim()
    if (file && (file.includes('..') || !/^[\w.-]+$/.test(file))) {
      throw new HttpError(400, 'binlog 文件名不合法')
    }
    if (typeof driver.rollbackPreview !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持自动回滚：${driver.meta.label}`)
    }
    const result = await driver.rollbackPreview(conn, database, {
      file: file || undefined,
      startTime: req.body?.startTime,
      stopTime: req.body?.stopTime,
      tables: Array.isArray(req.body?.tables) ? req.body.tables : [],
    })
    if (result && typeof result === 'object') {
      delete result.onlineLogs
      delete result.archivedLogs
    }
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/** 真正执行回滚：整个脚本放一个事务里，任何一条失败就全部撤销 */
router.post('/rollback/execute', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const statements = Array.isArray(req.body?.statements)
      ? req.body.statements.map((item) => String(item?.sql ?? item ?? '').trim()).filter(Boolean)
      : []
    if (!statements.length) throw new HttpError(400, '没有要执行的回滚语句')
    if (statements.length > 5000) throw new HttpError(400, '单次回滚语句过多（上限 5000 条）')
    if (req.body?.confirm !== true) throw new HttpError(400, '执行回滚需要显式确认')
    for (const sql of statements) assertRollbackDml(sql)
    if (typeof driver.runTransaction !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持事务回滚执行：${driver.meta.label}`)
    }

    const startedAt = Date.now()
    const result = await driver.runTransaction(conn, database, statements)
    res.json({ ok: true, ...result, elapsedMs: Date.now() - startedAt })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/** SQLite 这类没有服务端日志的库：从 .bak 整库恢复（恢复前再备份当前文件） */
router.post('/rollback/restore', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    if (req.body?.confirm !== true) throw new HttpError(400, '恢复备份需要显式确认')
    if (typeof driver.restoreBackup !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持从备份恢复：${driver.meta.label}`)
    }
    const result = await driver.restoreBackup(conn, database)
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})


/* ==================== 7. binlog 自动回滚（MySQL 旧接口，保留兼容） ==================== */

router.post('/binlog/rollback/preview', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const file = String(req.body?.file || '').trim()
    if (!file || file.includes('..') || !/^[\w.-]+$/.test(file)) throw new HttpError(400, 'binlog 文件名不合法')
    if (!database) throw new HttpError(400, '请先选择数据库')
    if (typeof driver.binlogRollback !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持 binlog 回滚：${driver.meta.label}`)
    }
    const result = await driver.binlogRollback(conn, database, {
      file,
      startTime: req.body?.startTime,
      stopTime: req.body?.stopTime,
      tables: Array.isArray(req.body?.tables) ? req.body.tables : [],
    })
    res.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})

/** 真正执行回滚：整个脚本放一个事务里，任何一条失败就全部回滚 */
router.post('/binlog/rollback/execute', async (req, res, next) => {
  try {
    const { conn, database, driver } = resolve(req.body || {})
    const statements = Array.isArray(req.body?.statements)
      ? req.body.statements.map((item) => String(item?.sql ?? item ?? '').trim()).filter(Boolean)
      : []
    if (!statements.length) throw new HttpError(400, '没有要执行的回滚语句')
    if (statements.length > 5000) throw new HttpError(400, '单次回滚语句过多（上限 5000 条）')
    if (req.body?.confirm !== true) throw new HttpError(400, '执行回滚需要显式确认')
    if (typeof driver.runTransaction !== 'function') {
      throw new HttpError(400, `当前数据库类型不支持事务回滚执行：${driver.meta.label}`)
    }

    const startedAt = Date.now()
    const result = await driver.runTransaction(conn, database, statements)
    res.json({
      ok: true,
      ...result,
      elapsedMs: Date.now() - startedAt,
    })
  } catch (err) {
    if (err instanceof HttpError) return next(err)
    next(normalizeDbError(err))
  }
})
