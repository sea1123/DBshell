import * as mysql from './mysql.js'
import * as postgres from './postgres.js'
import * as mssql from './mssql.js'
import * as oracle from './oracle.js'
import * as sqlite from './sqlite.js'
import * as dameng from './dameng.js'
import { HttpError } from '../errors.js'
import { CAPABILITY, networkForm } from './meta.js'

/**
 * 驱动注册表。
 *
 * 每个驱动模块导出：
 *   - meta：{ id, label, defaultPort, quote, form, capabilities, install }
 *   - 查询/浏览/编辑等接口函数（见 METHOD_LABELS）
 *
 * 新增数据库时在后面追加模块即可；未实现的方法由 wrapDriver() 统一兜底，
 * 返回 501 + 中文提示，而不是 undefined/TypeError。
 *
 * MariaDB / TiDB 与 MySQL 同协议，直接复用 mysql.js，只换 meta。
 */
const mariadbMeta = {
  ...mysql.meta,
  id: 'mariadb',
  label: 'MariaDB',
  defaultPort: 3306,
  defaultUser: 'root',
  form: networkForm(),
}

const tidbMeta = {
  ...mysql.meta,
  id: 'tidb',
  label: 'TiDB',
  defaultPort: 4000,
  defaultUser: 'root',
  form: networkForm({ databasePlaceholder: '例如 test，可留空' }),
  // TiDB 不支持 MySQL 账号的部分属性（资源限制等），不提供 MySQL 账号式的用户管理
  capabilities: mysql.meta.capabilities.filter((capability) => capability !== CAPABILITY.USERS),
}

const registry = {
  mysql: wrapDriver(mysql),
  mariadb: wrapDriver(mysql, mariadbMeta),
  tidb: wrapDriver(mysql, tidbMeta),
  postgres: wrapDriver(postgres),
  mssql: wrapDriver(mssql),
  oracle: wrapDriver(oracle),
  sqlite: wrapDriver(sqlite),
}

/** 需要用户自装驱动（dmdb、JDBC 桥等）的模块，安装后注册到这里 */
const externalDrivers = new Map()

export const driverMetas = [
  mysql.meta,
  mariadbMeta,
  tidbMeta,
  postgres.meta,
  mssql.meta,
  oracle.meta,
  sqlite.meta,
  dameng.meta,
]

/** 缺失方法的中文名：用于拼「当前连接类型「X」暂不支持 Y」 */
const METHOD_LABELS = {
  test: '测试连接',
  listDatabases: '读取数据库列表',
  listTables: '读取表列表',
  listColumns: '读取列信息',
  describeTable: '读取表结构',
  withClient: '建立查询会话',
  runStatement: '执行 SQL',
  streamRows: '读取查询结果',
  updateRow: '编辑数据',
  insertRow: '插入数据',
  deleteRows: '删除数据',
  bulkInsert: '批量导入',
  buildDdl: '生成建表/改表语句',
  executeDdl: '执行建表/改表语句',
  copyTable: '复制表',
  truncateTable: '清空表',
  describeObject: '查看对象定义',
  dropObject: '删除对象',
  applyIndexChanges: '修改索引',
  tableChildren: '查看表子对象',
  tableIndexes: '查看索引',
  createDatabase: '新建数据库',
  dropDatabase: '删除数据库',
  listCollations: '读取排序规则',
  listUsers: '用户管理',
  getUserGrants: '查看权限',
  buildUserSql: '生成用户 SQL',
  createUser: '新建用户',
  updateUser: '修改用户',
  dropUser: '删除用户',
  explain: '执行计划分析',
  slowQueries: '慢 SQL 查询',
  locks: '锁查询',
  killSession: '终止会话',
  binlogInfo: 'binlog 浏览',
  binlogEvents: 'binlog 浏览',
  binlogRollback: 'binlog 回滚',
  setDiagnosticSwitch: '修改诊断开关',
  runTransaction: '整体事务',
  rollbackInfo: '自动回滚',
  rollbackPreview: '生成回滚 SQL',
  restoreBackup: '恢复备份',
}

/** 没有对应功能、但调用方会直接调用的方法，给一个无副作用的空实现 */
const EMPTY_FALLBACKS = {
  clearCaches: () => {},
  listRoutines: async () => [],
  listTriggers: async () => [],
  searchObjects: async () => [],
  tableReferencedBy: async () => [],
  serverVersion: async () => '',
}

function wrapDriver(module, meta = module?.meta) {
  const label = meta?.label || meta?.id || '该数据库'
  return new Proxy(module, {
    get(target, prop, receiver) {
      // 别名驱动（MariaDB / TiDB）复用 mysql.js，但 meta 要换成自己的
      if (prop === 'meta' && meta) return meta
      if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver)
      if (typeof prop !== 'string') return undefined
      if (prop in EMPTY_FALLBACKS) return EMPTY_FALLBACKS[prop]
      if (prop in METHOD_LABELS) {
        return async () => {
          throw new HttpError(501, `当前连接类型「${label}」暂不支持${METHOD_LABELS[prop]}`)
        }
      }
      return undefined
    },
  })
}

/** 注册用户自装的驱动模块（达梦 dmdb、后续 JDBC 桥等） */
export function registerExternalDriver(module) {
  const id = String(module?.meta?.id || '').toLowerCase()
  if (!id || !module.meta?.label) {
    throw new Error('外部驱动缺少 meta.id / meta.label')
  }
  externalDrivers.set(id, wrapDriver(module))
  return true
}

export function hasExternalDriver(id) {
  return externalDrivers.has(String(id || '').toLowerCase())
}

export function getDriverMeta(id) {
  return driverMetas.find((meta) => meta.id === String(id || '').toLowerCase()) || null
}

/** 驱动是否可用：内置驱动始终可用，外部驱动要等模块注册 */
export function isDriverInstalled(meta) {
  if (!meta) return false
  if (meta.install?.type !== 'module') return true
  return hasExternalDriver(meta.id)
}

/** 给 /api/meta 用：附带 installed 状态 */
export function listDriverMetas() {
  return driverMetas.map((meta) => ({ ...meta, installed: isDriverInstalled(meta) }))
}

export function getDriver(id) {
  const key = String(id || '').toLowerCase()
  const driver = registry[key] || externalDrivers.get(key)
  if (!driver) {
    const meta = driverMetas.find((item) => item.id === key)
    if (meta && meta.install?.type === 'module') {
      throw new HttpError(400, `「${meta.label}」需要先安装驱动：${meta.install.hint || meta.install.package || ''}`)
    }
    const err = new Error(`不支持的数据库类型：${id}`)
    err.status = 400
    throw err
  }
  return driver
}

export function defaultPort(driverId) {
  return driverMetas.find((d) => d.id === driverId)?.defaultPort ?? 3306
}

// 达梦驱动不随安装包分发：用户把 dmdb 放进数据目录后，启动时自动注册
if (dameng.isAvailable()) {
  try {
    registerExternalDriver(dameng.createDriver())
  } catch (err) {
    console.error(`[dbshell] 达梦驱动加载失败：${err?.message || err}`)
  }
}

/**
 * 重新扫描外部驱动（安装/卸载 dmdb 后调用）。
 * 返回重新注册后的可用状态。
 */
export function reloadExternalDrivers() {
  dameng.resetLoader()
  externalDrivers.delete('dameng')
  if (!dameng.isAvailable()) return false
  try {
    registerExternalDriver(dameng.createDriver())
    return true
  } catch (err) {
    console.error(`[dbshell] 达梦驱动加载失败：${err?.message || err}`)
    return false
  }
}
