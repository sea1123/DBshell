import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError } from '../errors.js'
import { addAudit } from '../audit.js'

export const router = express.Router()

function resolve(body) {
  const connectionId = String(body.connectionId || '')
  if (!connectionId) throw new HttpError(400, '缺少 connectionId')
  const conn = getConnection(connectionId)
  const database = String(body.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')
  return { conn, database, driver: getDriver(conn.driver) }
}

function normalizeSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new HttpError(400, '缺少表结构信息')
  const table = String(spec.table || '').trim()
  if (spec.mode !== 'create' && !table) throw new HttpError(400, '缺少表名')

  const columns = (spec.columns || []).map((column, index) => {
    const name = String(column.name || '').trim()
    if (!name && spec.mode === 'alter') return null
    if (!name) throw new HttpError(400, `第 ${index + 1} 列没有填列名`)
    return {
      name,
      originalName: column.originalName ? String(column.originalName) : undefined,
      type: String(column.type || '').trim(),
      nullable: Boolean(column.nullable),
      default: column.default == null || column.default === '' ? null : String(column.default),
      comment: column.comment ? String(column.comment) : '',
      autoIncrement: Boolean(column.autoIncrement),
      primaryKey: Boolean(column.primaryKey),
    }
  }).filter(Boolean)

  return {
    mode: spec.mode === 'alter' ? 'alter' : 'create',
    schema: spec.schema ? String(spec.schema) : undefined,
    table,
    comment: spec.comment ? String(spec.comment) : '',
    engine: spec.engine ? String(spec.engine) : undefined,
    collation: spec.collation ? String(spec.collation) : undefined,
    columns,
  }
}

/**
 * 建表 / 改表。dryRun=true 只返回 SQL（预览），false 才执行。
 * 预览和执行走同一份生成逻辑，所见即所执行。
 */
router.post('/tables/ddl', async (req, res) => {
  const body = req.body || {}
  const { conn, database, driver } = resolve(body)
  const spec = normalizeSpec(body.spec)

  if (spec.mode === 'create' && !spec.table) throw new HttpError(400, '缺少表名')
  if (!spec.columns.length) throw new HttpError(400, '至少要有一列')

  const names = new Set()
  for (const column of spec.columns) {
    if (names.has(column.name)) throw new HttpError(400, `列名重复：${column.name}`)
    names.add(column.name)
  }

  const statements = await driver.buildDdl(conn, database, spec)
  if (!statements.length) {
    return res.json({ ok: true, statements: [], executed: false, message: '没有检测到结构变化' })
  }

  if (body.dryRun) return res.json({ ok: true, statements, executed: false })

  await driver.executeDdl(conn, database, statements)
  res.json({ ok: true, statements, executed: true })
})

/** 读一张表的索引列表（索引设计器用） */
router.get('/tables/indexes', async (req, res) => {
  const { conn, database, driver } = resolve(req.query || {})
  const table = String(req.query.table || '')
  const schema = String(req.query.schema || database)
  if (!table) throw new HttpError(400, '缺少表名')
  if (typeof driver.tableIndexes !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持索引设计：${driver.meta?.label || ''}`)
  }
  const indexes = await driver.tableIndexes(conn, database, schema, table)
  res.json({ database, table, indexes })
})

/** 应用索引变更：dryRun=true 只回 SQL，不执行 */
router.post('/tables/indexes', async (req, res) => {
  const body = req.body || {}
  const { conn, database, driver } = resolve(body)
  const table = String(body.table || '')
  const schema = String(body.schema || database)
  const changes = Array.isArray(body.changes) ? body.changes : []
  if (!table) throw new HttpError(400, '缺少表名')
  if (typeof driver.applyIndexChanges !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持索引设计：${driver.meta?.label || ''}`)
  }
  const result = await driver.applyIndexChanges(conn, database, schema, table, changes, {
    dryRun: Boolean(body.dryRun),
  })
  res.json({ ok: true, ...result })
})

/** 复制表（结构 + 可选数据） */
router.post('/tables/copy', async (req, res) => {
  const body = req.body || {}
  const { conn, database, driver } = resolve(body)
  const table = String(body.table || '').trim()
  const newTable = String(body.newTable || '').trim()
  if (!table) throw new HttpError(400, '缺少源表名')
  if (!newTable) throw new HttpError(400, '请填写新表名')
  if (newTable === table) throw new HttpError(400, '新表名不能和原表一样')

  const result = await driver.copyTable(conn, database, {
    schema: body.schema ? String(body.schema) : undefined,
    table,
    newTable,
    withData: Boolean(body.withData),
  })
  res.json({ ok: true, ...result })
})

/** 清空表（TRUNCATE）：不可回滚，界面上会二次确认 */
router.post('/tables/truncate', async (req, res) => {
  const body = req.body || {}
  const { conn, database, driver } = resolve(body)
  const table = String(body.table || '').trim()
  if (!table) throw new HttpError(400, '缺少表名')

  const result = await driver.truncateTable(conn, database, {
    schema: body.schema ? String(body.schema) : undefined,
    table,
    restartIdentity: Boolean(body.restartIdentity),
    cascade: Boolean(body.cascade),
  })
  // TRUNCATE 不可回滚，必须留痕
  try {
    addAudit({
      op: 'truncate',
      connectionId: conn.id,
      connectionName: conn.name,
      driver: conn.driver,
      database,
      schema: body.schema ? String(body.schema) : database,
      table,
      summary: `清空表 ${table}（TRUNCATE，不可回滚）`,
      detail: { sql: result?.sql ?? '' },
      affected: null,
    })
  } catch {
    /* 审计失败不影响操作 */
  }
  res.json({ ok: true, ...result })
})

/** 查看视图 / 函数 / 存储过程 / 触发器的定义 */
router.get('/objects/definition', async (req, res) => {
  const connectionId = String(req.query.connectionId || '')
  if (!connectionId) throw new HttpError(400, '缺少 connectionId')
  const conn = getConnection(connectionId)
  const database = String(req.query.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')

  const type = String(req.query.type || '')
  const name = String(req.query.name || '')
  if (!name) throw new HttpError(400, '缺少对象名')

  const driver = getDriver(conn.driver)
  const result = await driver.describeObject(conn, database, {
    type,
    schema: req.query.schema ? String(req.query.schema) : undefined,
    name,
    table: req.query.table ? String(req.query.table) : undefined,
  })
  res.json({ ok: true, type, name, ...result })
})

/** 删除对象（表 / 视图 / 函数 / 存储过程 / 触发器） */
router.post('/objects/drop', async (req, res) => {
  const body = req.body || {}
  const { conn, database, driver } = resolve(body)
  const type = String(body.type || '')
  const name = String(body.name || '').trim()
  if (!name) throw new HttpError(400, '缺少对象名')
  if (!['table', 'view', 'routine', 'trigger'].includes(type)) {
    throw new HttpError(400, `不支持删除该类型：${type}`)
  }

  const result = await driver.dropObject(conn, database, {
    type,
    schema: body.schema ? String(body.schema) : undefined,
    name,
    routineType: body.routineType ? String(body.routineType) : undefined,
    table: body.table ? String(body.table) : undefined,
  })
  // 删表/删视图是高危操作，必须留痕
  try {
    addAudit({
      op: 'drop',
      connectionId: conn.id,
      connectionName: conn.name,
      driver: conn.driver,
      database,
      schema: body.schema ? String(body.schema) : database,
      table: name,
      summary: `删除${type === 'table' ? '表' : type === 'view' ? '视图' : '对象'} ${name}`,
      detail: { sql: result?.sql ?? '', type },
      affected: null,
    })
  } catch {
    /* 审计失败不影响操作 */
  }
  res.json({ ok: true, ...result })
})