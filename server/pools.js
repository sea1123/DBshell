import mysql from 'mysql2/promise'
import pg from 'pg'
import { QUERY_TIMEOUT_MS } from './config.js'
import { resolveTarget, setTunnelClosedHandler } from './tunnel.js'

const IDLE_LIMIT_MS = 10 * 60 * 1000

/** key: `${connId}::${database}` */
const pools = new Map()

function poolKey(connId, database) {
  return `${connId}::${database || ''}`
}

function mysqlOptions(conn, database, target) {
  return {
    host: target.host,
    port: target.port,
    user: conn.user,
    password: conn.password || undefined,
    database: database || undefined,
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    rowsAsArray: true,
    connectTimeout: 10000,
    waitForConnections: true,
    connectionLimit: 4,
    maxIdle: 2,
    idleTimeout: 60000,
    queueLimit: 0,
    enableKeepAlive: true,
  }
}

function pgOptions(conn, database, target) {
  return {
    host: target.host,
    port: target.port,
    user: conn.user,
    password: conn.password || undefined,
    database: database || 'postgres',
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    max: 4,
    idleTimeoutMillis: 60000,
    connectionTimeoutMillis: 10000,
    application_name: 'dbshell',
    statement_timeout: QUERY_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS + 5000,
    keepAlive: true,
  }
}

function createPool(conn, database, target) {
  if (conn.driver === 'postgres') {
    const pool = new pg.Pool(pgOptions(conn, database, target))
    pool.on('error', () => {})
    return pool
  }
  const pool = mysql.createPool(mysqlOptions(conn, database, target))
  if (typeof pool.on === 'function') pool.on('error', () => {})
  return pool
}

/**
 * 取连接池。配了 SSH 隧道时，这里会先确保隧道就绪，
 * 池子指向本地转发端口（127.0.0.1:xxxxx）。
 */
export async function getPool(conn, database) {
  const key = poolKey(conn.id, database)
  let entry = pools.get(key)
  if (!entry) {
    const target = await resolveTarget(conn)
    entry = {
      key,
      connId: String(conn.id),
      driver: conn.driver,
      pool: createPool(conn, database, target),
      lastUsed: Date.now(),
    }
    pools.set(key, entry)
  }
  entry.lastUsed = Date.now()
  return entry.pool
}

// SSH 隧道断开时，相关池子已经没用了，直接丢掉，下次重连会重建隧道
setTunnelClosedHandler((connId) => {
  void dropPools(connId)
})

async function closeEntry(entry) {
  try {
    await entry.pool.end()
  } catch {
    /* 已经关闭或断开，忽略 */
  }
}

export async function dropPools(connId) {
  const prefix = `${connId}::`
  const jobs = []
  for (const [key, entry] of pools) {
    if (key.startsWith(prefix)) {
      pools.delete(key)
      jobs.push(closeEntry(entry))
    }
  }
  await Promise.allSettled(jobs)
}

export async function closeAllPools() {
  const entries = [...pools.values()]
  pools.clear()
  await Promise.allSettled(entries.map(closeEntry))
}

export function poolStats() {
  return {
    pools: pools.size,
    detail: [...pools.values()].map((e) => ({ key: e.key, driver: e.driver, idleMs: Date.now() - e.lastUsed })),
  }
}

const sweeper = setInterval(() => {
  const now = Date.now()
  for (const [key, entry] of pools) {
    if (now - entry.lastUsed > IDLE_LIMIT_MS) {
      pools.delete(key)
      closeEntry(entry)
    }
  }
}, 60 * 1000)
sweeper.unref?.()