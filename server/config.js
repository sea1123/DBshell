import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

export const DATA_DIR = process.env.DBSHELL_DATA
  ? path.resolve(process.env.DBSHELL_DATA)
  : path.join(os.homedir(), '.dbshell')

export const PORT = Number(process.env.PORT || 3001)
export const HOST = process.env.HOST || '127.0.0.1'

/** 单条语句最多返回给前端的行数，超出会截断并提示 */
export const MAX_ROWS = clampInt(process.env.DBSHELL_MAX_ROWS, 5000, 100, 50000)
/** 单条语句最长执行时间 */
export const QUERY_TIMEOUT_MS = clampInt(process.env.DBSHELL_TIMEOUT_MS, 60000, 1000, 600000)
/** 一次提交最多允许多少条语句 */
export const MAX_STATEMENTS = 200

/** 导入文件（整库 SQL / 单表 CSV、JSON）的大小上限，前后端保持一致 */
export const MAX_IMPORT_MB = 100
export const MAX_IMPORT_BYTES = MAX_IMPORT_MB * 1024 * 1024
/** 文件转换（导入转换）源文件上限，前后端保持一致 */
export const MAX_CONVERT_MB = 50
export const MAX_CONVERT_BYTES = MAX_CONVERT_MB * 1024 * 1024
/**
 * JSON / 原始文本请求体上限：正好覆盖 100MB 的文件。
 * 超过 100MB 的 .sql 不再走 HTTP 上传，改用本机 mysql 命令行客户端（server/mysql-cli.js）。
 */
export const IMPORT_BODY_LIMIT = `${MAX_IMPORT_MB}mb`

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  return DATA_DIR
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}
