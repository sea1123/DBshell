import express from 'express'
import {
  listConnections, createConnection, updateConnection, deleteConnection, getConnection, findConnection,
} from '../store.js'
import { getDriver, defaultPort, driverMetas } from '../drivers/index.js'
import { dropPools } from '../pools.js'
import { closeTunnel } from '../tunnel.js'
import { HttpError, normalizeDbError } from '../errors.js'

export const router = express.Router()

function buildTempConnection(body) {
  const driver = String(body.driver || '').toLowerCase()
  if (!['mysql', 'postgres'].includes(driver)) throw new HttpError(400, '请选择数据库类型')
  if (!body.host) throw new HttpError(400, '主机不能为空')
  if (!body.user) throw new HttpError(400, '用户名不能为空')

  // 编辑已保存的连接时，密码留空表示沿用已保存的密码
  let password = body.password == null ? null : String(body.password)
  let sshSource = body.ssh
  const saved = body.linkId ? findConnection(body.linkId) : null
  if (saved) {
    if ((password == null || password === '') && saved.password) password = saved.password
    // 表单没改 SSH 密码/口令时，沿用已保存的
    if (sshSource && typeof sshSource === 'object') {
      sshSource = {
        ...sshSource,
        password: sshSource.password || saved.ssh?.password || '',
        passphrase: sshSource.passphrase || saved.ssh?.passphrase || '',
      }
    }
  }

  return {
    id: `tmp-${process.pid}`,
    driver,
    host: String(body.host).trim(),
    port: Number(body.port) || defaultPort(driver),
    user: String(body.user).trim(),
    password: password || '',
    database: String(body.database || '').trim(),
    ssl: Boolean(body.ssl),
    ssh: {
      enabled: Boolean(sshSource?.enabled),
      host: String(sshSource?.host || '').trim(),
      port: Number(sshSource?.port) || 22,
      user: String(sshSource?.user || '').trim(),
      password: sshSource?.password || '',
      keyPath: String(sshSource?.keyPath || '').trim(),
      passphrase: sshSource?.passphrase || '',
    },
  }
}

router.get('/meta', (req, res) => {
  res.json({ drivers: driverMetas })
})

router.get('/connections', (req, res) => {
  res.json({ connections: listConnections() })
})

router.post('/connections', (req, res) => {
  res.status(201).json({ connection: createConnection(req.body || {}) })
})

// 未保存的表单也能先测连接
/**
 * SSH 隧道通了但数据库端口不通时，驱动只会给一个 ECONNRESET，
 * 对用户没什么指引，这里换成一句能照着排查的话。
 */
function decorateSshError(conn, normalized) {
  if (!conn?.ssh?.enabled) return normalized
  const code = normalized?.code
  if (['ECONNRESET', 'ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST', 'ETIMEDOUT'].includes(code) || !code) {
    return {
      ...normalized,
      message: 'SSH 隧道已建立，但数据库端口连不上',
      detail: `${conn.host}:${conn.port} 从跳板机看不可达（检查数据库地址/端口，以及跳板机上是否允许转发）${
        normalized?.detail ? `｜原始错误：${normalized.detail}` : ''
      }`,
    }
  }
  return normalized
}

router.post('/connections/test', async (req, res) => {
  const conn = buildTempConnection(req.body || {})
  const driver = getDriver(conn.driver)
  try {
    const result = await driver.test(conn)
    res.json(result)
  } catch (err) {
    res.status(400).json({ ok: false, error: decorateSshError(conn, normalizeDbError(err)) })
  }
})

router.put('/connections/:id', async (req, res) => {
  const updated = updateConnection(req.params.id, req.body || {})
  await closeTunnel(req.params.id)
  await dropPools(req.params.id)
  res.json({ connection: updated })
})

router.delete('/connections/:id', async (req, res) => {
  deleteConnection(req.params.id)
  await closeTunnel(req.params.id)
  await dropPools(req.params.id)
  res.json({ ok: true })
})

router.post('/connections/:id/test', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  try {
    const result = await driver.test(conn)
    res.json({ ...result, connection: { id: conn.id, name: conn.name } })
  } catch (err) {
    res.status(400).json({ ok: false, error: decorateSshError(conn, normalizeDbError(err)) })
  }
})

router.get('/connections/:id/databases', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  const [databases, serverVersion] = await Promise.all([
    driver.listDatabases(conn),
    driver.serverVersion(conn).catch(() => null),
  ])
  res.json({ databases, serverVersion })
})

/** 新建数据库 */
router.post('/connections/:id/databases', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  const body = req.body || {}
  const name = String(body.name || '').trim()
  if (!name) throw new HttpError(400, '数据库名不能为空')
  if (!/^[\w\u4e00-\u9fa5$-]{1,64}$/.test(name)) {
    throw new HttpError(400, '数据库名只能包含字母、数字、下划线、中划线或中文')
  }
  if (typeof driver.createDatabase !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持新建数据库：${driver.meta.label}`)
  }
  const result = await driver.createDatabase(conn, {
    name,
    charset: body.charset ? String(body.charset) : '',
    collation: body.collation ? String(body.collation) : '',
    ifNotExists: body.ifNotExists === true,
  })
  res.json({ ok: true, database: name, ...result })
})

/** 删除数据库（要求二次确认库名） */
router.delete('/connections/:id/databases/:database', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  const database = String(req.params.database || '').trim()
  if (!database) throw new HttpError(400, '数据库名不能为空')
  if (typeof driver.dropDatabase !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持删除数据库：${driver.meta.label}`)
  }
  const result = await driver.dropDatabase(conn, {
    name: database,
    confirmName: req.body?.confirmName ?? req.query.confirmName,
  })
  res.json({ ok: true, database, ...result })
})

router.get('/connections/:id/tables', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')
  const driver = getDriver(conn.driver)
  if (req.query.refresh === '1' && driver.clearCaches) driver.clearCaches()
  const tables = await driver.listTables(conn, database)
  res.json({ database, tables })
})

router.get('/connections/:id/routines', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')
  const driver = getDriver(conn.driver)
  const routines = await driver.listRoutines(conn, database)
  res.json({ database, routines })
})

router.get('/connections/:id/triggers', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  if (!database) throw new HttpError(400, '请先选择数据库')
  const driver = getDriver(conn.driver)
  const triggers = await driver.listTriggers(conn, database)
  res.json({ database, triggers })
})

router.get('/connections/:id/table-detail', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  const table = String(req.query.table || '')
  const schema = String(req.query.schema || (conn.driver === 'postgres' ? 'public' : database))
  if (!database) throw new HttpError(400, '请先选择数据库')
  if (!table) throw new HttpError(400, '缺少表名')
  const driver = getDriver(conn.driver)
  const detail = await driver.describeTable(conn, database, schema, table)
  res.json({ database, table, detail })
})

/** 树里展开表的下级节点：列 / 索引 / 约束 / 外键 / 引用 / 触发器 */
router.get('/connections/:id/table-children', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  const table = String(req.query.table || '')
  const schema = String(req.query.schema || (conn.driver === 'postgres' ? 'public' : database))
  if (!database) throw new HttpError(400, '请先选择数据库')
  if (!table) throw new HttpError(400, '缺少表名')
  const driver = getDriver(conn.driver)
  if (typeof driver.tableChildren !== 'function') {
    return res.json({ columns: [], indexes: [], foreignKeys: [], constraints: [], triggers: [], referencedBy: [] })
  }
  const [children, referencedBy] = await Promise.all([
    driver.tableChildren(conn, database, schema, table),
    typeof driver.tableReferencedBy === 'function'
      ? driver.tableReferencedBy(conn, database, schema, table).catch(() => [])
      : Promise.resolve([]),
  ])
  res.json({ ...children, referencedBy })
})
router.get('/connections/:id/search', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  const keyword = String(req.query.q || '').trim()
  if (!database) throw new HttpError(400, '请先选择数据库')
  if (keyword.length < 1) throw new HttpError(400, '搜索关键词不能为空')
  const driver = getDriver(conn.driver)
  const results = await driver.searchObjects(conn, database, keyword)
  res.json({ database, keyword, results })
})

router.get('/connections/:id/columns', async (req, res) => {
  const conn = getConnection(req.params.id)
  const database = String(req.query.database || conn.database || '')
  const table = String(req.query.table || '')
  const schema = String(req.query.schema || (conn.driver === 'postgres' ? 'public' : database))
  if (!database) throw new HttpError(400, '请先选择数据库')
  if (!table) throw new HttpError(400, '缺少表名')
  const driver = getDriver(conn.driver)
  // 刷新表结构时把元数据缓存清掉，避免改完表还在用旧的主键/类型
  if (req.query.refresh === '1' && driver.clearCaches) driver.clearCaches()
  const columns = await driver.listColumns(conn, database, schema, table)
  res.json({ database, schema, table, columns })
})

/* ---------------- 用户管理 ---------------- */

/** 列出用户 */
router.get('/connections/:id/users', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.listUsers !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持用户管理：${driver.meta.label}`)
  }
  const users = await driver.listUsers(conn)
  res.json({ driver: conn.driver, users })
})

/** 新建用户 */
router.post('/connections/:id/users', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.createUser !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持新建用户：${driver.meta.label}`)
  }
  const body = req.body || {}
  const name = String(body.name || '').trim()
  if (!name) throw new HttpError(400, '用户名不能为空')
  const result = await driver.createUser(conn, { ...body, name })
  res.json({ ok: true, ...result })
})

/** 读取某个用户的完整权限（服务器级 + 库级 + SHOW GRANTS 原文） */
router.get('/connections/:id/users/:name/grants', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.getUserGrants !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持查看权限：${driver.meta.label}`)
  }
  const detail = await driver.getUserGrants(conn, {
    name: req.params.name,
    host: String(req.query.host || '%'),
  })
  res.json(detail)
})

/** 只生成 SQL 不执行，给「SQL 预览」页签用 */
router.post('/connections/:id/users/preview', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.buildUserSql !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持 SQL 预览：${driver.meta.label}`)
  }
  const statements = driver.buildUserSql({ ...(req.body || {}), mode: req.body?.mode === 'create' ? 'create' : 'update' })
  res.json({ statements })
})

/** 修改用户（账号属性 + 服务器权限 + 库级权限） */
router.put('/connections/:id/users/:name', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.updateUser !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持修改用户：${driver.meta.label}`)
  }
  const body = req.body || {}
  const result = await driver.updateUser(conn, { ...body, originalName: req.params.name })
  res.json({ ok: true, ...result })
})

/** 删除用户 */
router.delete('/connections/:id/users/:name', async (req, res) => {
  const conn = getConnection(req.params.id)
  const driver = getDriver(conn.driver)
  if (typeof driver.dropUser !== 'function') {
    throw new HttpError(400, `当前数据库类型不支持删除用户：${driver.meta.label}`)
  }
  const result = await driver.dropUser(conn, {
    name: req.params.name,
    host: req.body?.host ?? req.query.host,
    confirmName: req.body?.confirmName ?? req.query.confirmName,
  })
  res.json({ ok: true, ...result })
})

router.get('/health', (req, res) => {
  res.json({ ok: true, connections: listConnections().length })
})