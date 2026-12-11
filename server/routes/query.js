import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { splitSql } from '../sql/split.js'
import { HttpError, normalizeDbError } from '../errors.js'
import { MAX_ROWS, QUERY_TIMEOUT_MS, MAX_STATEMENTS } from '../config.js'
import { addHistory } from '../audit.js'

export const router = express.Router()

/** 一次响应里所有语句加起来最多回传的行数，防止误跑大查询把浏览器撑死 */
const MAX_TOTAL_ROWS = 20000

function leadingKeywords(sql) {
  const text = String(sql)
  let i = 0
  // 跳过前导注释与空白
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '-' && next === '-') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (ch === '#') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    break
  }
  const tail = text.slice(i, i + 80)
  const words = tail.match(/[A-Za-z_]+/g) || []
  return words.slice(0, 3).map((w) => w.toUpperCase())
}

function transactionEffect(sql) {
  const words = leadingKeywords(sql)
  const first = words[0]
  const second = words[1]
  if (first === 'BEGIN') return 'open'
  if (first === 'START' && second === 'TRANSACTION') return 'open'
  if (first === 'COMMIT' || first === 'END') return 'close'
  if (first === 'ROLLBACK') return second === 'TO' ? 'none' : 'close'
  if (first === 'SAVEPOINT' || first === 'RELEASE') return 'none'
  return 'none'
}

router.post('/query', async (req, res) => {
  const body = req.body || {}
  const conn = getConnection(body.connectionId)
  const driver = getDriver(conn.driver)

  const database = String(body.database || conn.database || '').trim()
  const rawSql = String(body.sql || '')
  if (!rawSql.trim()) throw new HttpError(400, 'SQL 不能为空')

  const maxRows = Math.min(Math.max(Number(body.maxRows) || MAX_ROWS, 1), 50000)
  const perStatementTimeout = Math.min(Math.max(Number(body.timeoutMs) || QUERY_TIMEOUT_MS, 1000), 600000)
  const stopOnError = body.stopOnError !== false
  const wantTransaction = body.transaction === true

  const allStatements = splitSql(rawSql, conn.driver)
  if (allStatements.length === 0) throw new HttpError(400, '没有可执行的 SQL 语句')
  const statements = allStatements.slice(0, MAX_STATEMENTS)

  const warnings = []
  if (allStatements.length > MAX_STATEMENTS) {
    warnings.push(`语句过多，只执行了前 ${MAX_STATEMENTS} 条`)
  }

  // 脚本里已经有 BEGIN/COMMIT 时不再套一层，否则会打乱用户自己的事务边界
  // 注意 transactionEffect 对普通语句返回 'none'，只有 open/close 才算事务控制
  const hasManualTransaction = statements.some((sql) => {
    const effect = transactionEffect(sql)
    return effect === 'open' || effect === 'close'
  })
  const wrapTransaction = wantTransaction && !hasManualTransaction
  if (wantTransaction && hasManualTransaction) {
    warnings.push('脚本里已有 BEGIN / COMMIT 等事务控制语句，未再外层包事务')
  }

  const startedAt = performance.now()
  const results = []
  let transactionOpen = false
  let remainingRows = MAX_TOTAL_ROWS
  let failedBeforeRollback = false

  await driver.withClient(conn, database, async (client, session) => {
    if (wrapTransaction) {
      await client.query('BEGIN')
      transactionOpen = true
      if (['mysql', 'mariadb', 'tidb'].includes(conn.driver)) {
        warnings.push('MySQL 协议系的 DDL（CREATE / ALTER / DROP / TRUNCATE）会隐式提交，在整体事务里也回滚不了')
      }
    }

    for (let index = 0; index < statements.length; index += 1) {
      const sql = statements[index]
      const t0 = performance.now()

      try {
        // rowLimit 给驱动：能流式的就走流式（读满即停），不能流式的再整块读回来
        const rowLimit = Math.max(1, Math.min(maxRows, remainingRows))
        // 表标签页会带 target（明确的库表）：驱动据此判断结果集能否回表编辑
        const target = statements.length === 1 && body.target && body.target.table ? body.target : undefined
        const outcome = await driver.runStatement(client, sql, {
          timeoutMs: perStatementTimeout,
          database,
          rowLimit,
          inTransaction: transactionOpen,
          conn,
          target,
        })
        const elapsedMs = Math.round(performance.now() - t0)

        if (outcome.kind === 'rows') {
          const limit = Math.max(0, Math.min(maxRows, remainingRows))
          const totalRows = outcome.rows.length
          const rows = totalRows > limit ? outcome.rows.slice(0, limit) : outcome.rows
          remainingRows -= rows.length
          results.push({
            index,
            sql,
            status: 'ok',
            kind: 'rows',
            command: outcome.command,
            columns: outcome.columns,
            rows,
            rowCount: rows.length,
            // 流式读取时拿不到真实总行数，别编一个
            totalRows: outcome.streamed ? undefined : totalRows,
            truncated: Boolean(outcome.truncated) || totalRows > rows.length,
            streamed: outcome.streamed || undefined,
            /** 可编辑上下文：所有列来自同一张基表时才有 */
            edit: outcome.edit ?? null,
            elapsedMs,
          })
        } else {
          results.push({
            index,
            sql,
            status: 'ok',
            kind: 'command',
            command: outcome.command,
            affectedRows: outcome.affectedRows,
            changedRows: outcome.changedRows,
            insertId: outcome.insertId,
            warnings: outcome.warnings,
            info: outcome.info,
            rowCount: 0,
            elapsedMs,
          })
        }

        const effect = transactionEffect(sql)
        if (effect === 'open') transactionOpen = true
        if (effect === 'close') transactionOpen = false
      } catch (err) {
        const elapsedMs = Math.round(performance.now() - t0)
        results.push({
          index,
          sql,
          status: 'error',
          kind: 'error',
          elapsedMs,
          error: normalizeDbError(err),
        })
        failedBeforeRollback = true
        const effect = transactionEffect(sql)
        if (effect === 'open') transactionOpen = true
        if (err?.code === 'QUERY_TIMEOUT') {
          // 连接已被销毁，后续语句无法继续
          warnings.push('语句执行超时，连接已中断，剩余语句未执行')
          break
        }
        if (stopOnError) break
      }
    }

    if (wrapTransaction) {
      // 只要有一条失败就整体回滚，保证「要么全成功，要么全不生效」
      if (failedBeforeRollback) {
        try {
          await client.query('ROLLBACK')
        } catch {
          session.discard = true
        }
        transactionOpen = false
        // 回滚结论通过 response.transaction 字段表达，这里不再重复写 warning
      } else {
        try {
          await client.query('COMMIT')
          transactionOpen = false
        } catch (err) {
          session.discard = true
          warnings.push(`整体事务提交失败：${err?.message || err}`)
        }
      }
    }

    // 还开着事务就断开会话（服务端自动回滚），避免半开事务的连接被池复用
    if (transactionOpen) {
      session.discard = true
      warnings.push('脚本结束时事务仍未提交，会话已断开，服务端已自动回滚该事务')
    }
  })

  const rolledBack = wrapTransaction && failedBeforeRollback

  // 记一条历史；写历史失败不能影响查询结果返回
  // 表标签页的「看数据」是后台预览，不进 SQL 历史（前端传 skipHistory）
  if (!body.skipHistory) {
    try {
      addHistory({
        connectionId: conn.id,
        connectionName: conn.name,
        driver: conn.driver,
        database,
        sql: statements.length === 1 ? statements[0] : rawSql,
        statementCount: statements.length,
        durationMs: Math.round(performance.now() - startedAt),
        status: results.some((item) => item.status === 'error') ? 'error' : 'ok',
        rowCount: results.reduce((sum, item) => sum + (item.rowCount || 0), 0),
        errorMessage:
          results.find((item) => item.status === 'error')?.error?.message ?? null,
        wrapped: wrapTransaction,
        rolledBack,
      })
    } catch {
      /* 历史记录失败不影响查询 */
    }
  }

  res.json({
    statements: results,
    statementCount: statements.length,
    elapsedMs: Math.round(performance.now() - startedAt),
    database,
    driver: conn.driver,
    warnings,
    transaction: wrapTransaction
      ? { wrapped: true, rolledBack, committed: !rolledBack && !transactionOpen }
      : { wrapped: false, rolledBack: false, committed: false },
    limits: { maxRows, timeoutMs: perStatementTimeout, maxTotalRows: MAX_TOTAL_ROWS },
  })
})