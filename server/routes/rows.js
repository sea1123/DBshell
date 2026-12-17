import express from 'express'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import { HttpError, normalizeDbError } from '../errors.js'
import { addAudit } from '../audit.js'

export const router = express.Router()

/** 一次批量插入的上限：表格最多展示这么多行，复制整页也不会超 */
const MAX_BATCH_ROWS = 5000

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

/**
 * 批量插入（表格里「复制到表中」用）：
 * columns + rows 一一对应，值全部走绑定变量。
 * 支持 bulkInsert 的驱动（MySQL / PostgreSQL 系）一个事务里多值 INSERT，
 * 其余驱动逐行走 insertRow（每行仍各自校验列与参数）。
 */
router.post('/rows/insert-many', async (req, res) => {
  const body = req.body || {}
  const { conn, database, schema, table, driver } = resolveTarget(body)

  const columns = Array.isArray(body.columns) ? body.columns.map((name) => String(name ?? '')) : []
  if (!columns.length || columns.some((name) => !name)) {
    throw new HttpError(400, '缺少要插入的列')
  }
  if (new Set(columns).size !== columns.length) {
    throw new HttpError(400, '要插入的列有重复')
  }
  const rows = Array.isArray(body.rows) ? body.rows : []
  if (!rows.length) throw new HttpError(400, '没有要插入的行')
  if (rows.length > MAX_BATCH_ROWS) {
    throw new HttpError(400, `一次最多插入 ${MAX_BATCH_ROWS} 行，请减少选中的行数`)
  }
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length) {
      throw new HttpError(400, `每行要有 ${columns.length} 个值，和列一一对应`)
    }
  }

  const recordAudit = (count) => {
    audit({
      op: 'insert',
      connectionId: conn.id,
      connectionName: conn.name,
      driver: conn.driver,
      database,
      schema,
      table,
      summary: `向 ${table} 插入 ${count} 行`,
      detail: {
        columns,
        rows: rows.length,
        // 只留前几行做线索，避免审计文件被整页数据撑大
        sample: rows.slice(0, 3).map((row) =>
          Object.fromEntries(columns.map((column, index) => [column, row[index] === undefined ? null : row[index]])),
        ),
      },
      affected: count,
    })
  }

  let inserted = 0
  let usedBulk = false
  try {
    // getDriver() 用 Proxy 给没实现的方法补了 501 兜底，所以 typeof 永远是 function；
    // 只有驱动模块自己真的导出了 bulkInsert 才走批量路径
    const hasBulkInsert = Object.prototype.hasOwnProperty.call(driver, 'bulkInsert')
    if (hasBulkInsert) {
      usedBulk = true
      const result = await driver.bulkInsert(conn, database, { schema, table, columns, rows })
      inserted = Number(result?.inserted) || rows.length
    } else {
      for (const row of rows) {
        const values = columns.map((column, index) => ({
          column,
          value: row[index] === undefined ? null : row[index],
        }))
        await driver.insertRow(conn, database, { schema, table, values })
        inserted += 1
      }
    }
  } catch (err) {
    const info = normalizeDbError(err)
    if (inserted > 0) recordAudit(inserted)
    const prefix = usedBulk
      ? '批量插入失败（整批未写入）'
      : `第 ${inserted + 1} 行插入失败${inserted ? `（前 ${inserted} 行已写入）` : ''}`
    throw new HttpError(
      400,
      `${prefix}：${info.message}`,
      { detail: info.detail, code: info.code },
    )
  }

  recordAudit(inserted)
  res.json({ ok: true, inserted })
})
