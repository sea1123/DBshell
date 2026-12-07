import * as mysql from './mysql.js'
import * as postgres from './postgres.js'

const registry = {
  mysql,
  postgres,
}

export const driverMetas = [
  { id: 'mysql', label: 'MySQL / MariaDB', defaultPort: 3306, quote: '`' },
  { id: 'postgres', label: 'PostgreSQL', defaultPort: 5432, quote: '"' },
]

export function getDriver(id) {
  const driver = registry[String(id || '').toLowerCase()]
  if (!driver) {
    const err = new Error(`不支持的数据库类型：${id}`)
    err.status = 400
    throw err
  }
  return driver
}

export function defaultPort(driverId) {
  return driverMetas.find((d) => d.id === driverId)?.defaultPort ?? 3306
}