import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError } from '../errors.js'
import { addAudit } from '../audit.js'

export const router = express.Router()

/** 记一条审计；审计失败绝不能影响业务操作 */
function audit(entry) {
  try {
    addAudit(entry)
  } catch {
    /* 忽略 */
  }
}

/** 把 {column, value}[] 压成对象，方便在审计页里展示 */
function toObject(pairs) {
  const object = {}
  for (const pair of pairs || []) {
    if (pair && typeof pair.column === 'string') object[pair.column] = pair.value
  }
  return object
}

/**
 * 行级写操作的三个接口形状是一套：
 *   key / keys   —— 主键组（数组形态，天然支持组合主键与批量）
 *   changes      —— 要写的列
 *   expected     —— 乐观锁：这些旧值必须仍然成立才会落库
 * 这样以后加「批量保存一格多处」时不用改协议。
 */
function resolveTarget(body) {
  const conn = getConnection(body.connectionId)
  const database = String(body.database || conn.database || '')
  const schema = String(body.schema || (conn.driver === 'postgres' ? 'public' : database))
  const table = String(body.table || '')
  if (!table) throw new HttpError(400, '缺少表名')
  return { conn, database, schema, table, driver: getDriver(conn.driver) }
}

router.post('/rows/update', async (req, res) => {
  const body = req.body || {}
  const { conn, database, schema, table, driver } = resolveTarget(body)

  if (!Array.isArray(body.key) || body.key.length === 0) {
    throw new HttpError(400, '缺少主键值，无法定位要修改的行（无主键的表请直接写 UPDATE 语句）')
  }
  if (!Array.isArray(body.changes) || body.changes.length === 0) {
    throw new HttpError(400, '没有要修改的列')
  }

  const result = await driver.updateRow(conn, database, {
    schema,
    table,
    key: body.key,
    changes: body.changes,
    expected: Array.isArray(body.expected) ? body.expected : [],
  })

  audit({
    op: 'update',
    connectionId: conn.id,
    connectionName: conn.name,
    driver: conn.driver,
    database,
    schema,
    table,
    summary: `修改 ${table} 的 ${body.changes.map((c) => c.column).join(', ')}`,
    detail: { key: toObject(body.key), changes: toObject(body.changes) },
    affected: result?.affected ?? 1,
  })

  res.json({ ok: true, ...result })
})

router.post('/rows/delete', async (req, res) => {
  const body = req.body || {}
  const { conn, database, schema, table, driver } = resolveTarget(body)

  const isColumnItem = (item) => item && typeof item === 'object' && typeof item.column === 'string'

  let keys = null
  if (Array.isArray(body.keys)) {
    // 兼容三种写法：[[{column,value}]]、[{column,value}]（单行扁平写法）、[]（非法）
    keys = body.keys.every(isColumnItem) ? [body.keys] : body.keys
  } else if (Array.isArray(body.key)) {
    keys = [body.key]
  }

  if (!Array.isArray(keys) || keys.length === 0) {
    throw new HttpError(400, '缺少主键值，无法定位要删除的行')
  }
  for (const key of keys) {
    if (!Array.isArray(key) || key.length === 0 || !key.every(isColumnItem)) {
      throw new HttpError(400, '主键值的格式不对：每个主键应是 { column, value } 组成的数组')
    }
  }

  const result = await driver.deleteRows(conn, database, { schema, table, keys })

  audit({
    op: 'delete',
    connectionId: conn.id,
    connectionName: conn.name,
    driver: conn.driver,
    database,
    schema,
    table,
    summary: `从 ${table} 删除 ${keys.length} 行`,
    // 把被删行的主键记全，这是找回数据的关键线索
    detail: { keys: keys.map((key) => toObject(key)) },
    affected: result?.affected ?? keys.length,
  })

  res.json({ ok: true, ...result })
})

router.post('/rows/insert', async (req, res) => {
  const body = req.body || {}
  const { conn, database, schema, table, driver } = resolveTarget(body)

  if (!Array.isArray(body.values) || body.values.length === 0) {
    throw new HttpError(400, '没有要插入的列')
  }

  const result = await driver.insertRow(conn, database, { schema, table, values: body.values })

  audit({
    op: 'insert',
    connectionId: conn.id,
    connectionName: conn.name,
    driver: conn.driver,
    database,
    schema,
    table,
    summary: `向 ${table} 插入 1 行`,
    detail: { values: toObject(body.values) },
    affected: 1,
  })

  res.json({ ok: true, ...result })
})