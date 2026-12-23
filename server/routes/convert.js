/**
 * 导入文件转换：上传 → 预览 → 按目标表列映射生成 SQL（文件 / 文本 / 直接导入行）。
 *
 * 上传内容只在内存里缓存 30 分钟（最多 8 个文件），不写数据目录、不修改源文件；
 * 目标连接/库/表由前端传入，这里读取目标表的真实列校验映射：SQL 方言、表名、列名
 * 全部取自目标表。「直接导入数据库」不在这里写库，前端用 rows 接口拿到映射后的行后
 * 走 /api/rows/insert-many。
 */
import crypto from 'node:crypto'
import express from 'express'
import { MAX_CONVERT_BYTES, MAX_CONVERT_MB } from '../config.js'
import { HttpError } from '../errors.js'
import { getConnection } from '../store.js'
import { getDriver } from '../drivers/index.js'
import {
  ConvertError,
  CONVERT_FORMATS,
  convertRowsForImport,
  parseUploadFile,
  previewUpload,
  runConversion,
} from '../convert.js'

export const router = express.Router()

const UPLOAD_TTL_MS = 30 * 60 * 1000
const MAX_CACHED_UPLOADS = 8

/** @type {Map<string, { upload: any, cleanupTimer: any }>} */
const uploads = new Map()

const rawUpload = express.raw({ type: () => true, limit: MAX_CONVERT_BYTES })

function removeUpload(id) {
  const entry = uploads.get(id)
  if (!entry) return
  uploads.delete(id)
  if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer)
}

function rememberUpload(upload) {
  const id = crypto.randomBytes(12).toString('hex')
  const entry = { upload, cleanupTimer: null }
  entry.cleanupTimer = setTimeout(() => removeUpload(id), UPLOAD_TTL_MS)
  entry.cleanupTimer.unref?.()
  uploads.set(id, entry)
  while (uploads.size > MAX_CACHED_UPLOADS) {
    const oldest = uploads.keys().next().value
    if (!oldest) break
    removeUpload(oldest)
  }
  return id
}

function getUpload(id) {
  const entry = uploads.get(String(id || ''))
  if (!entry) throw new HttpError(404, '上传的文件已过期或不存在，请重新选择文件')
  return entry.upload
}

function failure(err) {
  if (err instanceof ConvertError) return new HttpError(err.status || 400, err.message)
  if (err instanceof HttpError) return err
  console.error('[dbshell] convert', err)
  return new HttpError(500, '文件转换失败，请稍后重试')
}

function publicSheets(sheets) {
  return (sheets || []).map((sheet) => ({
    name: sheet.name,
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    empty: sheet.empty,
    suggestedHeaderRow: sheet.suggestedHeaderRow,
    fixedHeaderRow: sheet.fixedHeaderRow,
  }))
}

/** 解析所选目标表并读取它的列：SQL 方言、模式、表名、列都以数据库里的真实结构为准 */
async function resolveRunTarget(raw) {
  const target = raw && typeof raw === 'object' ? raw : {}
  const connectionId = String(target.connectionId || '').trim()
  if (!connectionId) throw new HttpError(400, '请选择要写入的目标连接')
  const conn = getConnection(connectionId)
  const database = String(target.database || conn.database || '').trim()
  if (!database) throw new HttpError(400, '请选择要写入的目标数据库')
  const tableName = String(target.table || '').trim()
  if (!tableName) throw new HttpError(400, '请选择要写入的目标表')
  const driverId = String(conn.driver || '').toLowerCase()
  const defaultSchema =
    driverId === 'postgres'
      ? 'public'
      : driverId === 'mssql'
        ? 'dbo'
        : driverId === 'sqlite'
          ? database || 'main'
          : database
  const schema = String(target.schema || defaultSchema).trim()
  const driver = getDriver(driverId)
  let columns
  try {
    columns = await driver.listColumns(conn, database, schema, tableName)
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(400, `读取目标表「${tableName}」的列失败：${err?.message || err}`)
  }
  if (!Array.isArray(columns) || !columns.length) {
    throw new HttpError(400, `目标表「${tableName}」不存在或没有列`)
  }
  return { conn, database, schema, table: tableName, columns, dialect: driverId }
}

/** 上传文件（原始二进制请求体）→ 在内存里解析并保留工作簿，返回工作表列表 */
router.post('/convert/uploads', rawUpload, (req, res, next) => {
  let id = ''
  try {
    const fileName = String(req.query.fileName || '').trim()
    if (!fileName) throw new HttpError(400, '缺少文件名')
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    if (!buffer.length) throw new HttpError(400, '没有收到文件内容')
    const upload = parseUploadFile(fileName, buffer)
    id = rememberUpload(upload)
    res.json({
      id,
      fileName: upload.fileName,
      ext: upload.ext,
      kind: upload.kind,
      size: upload.size,
      sheets: publicSheets(upload.sheets),
      maxMb: MAX_CONVERT_MB,
      formats: CONVERT_FORMATS,
    })
  } catch (err) {
    if (id) removeUpload(id)
    next(failure(err))
  }
})

/** 选择工作表和表头后取列定义 + 前 20 行预览 */
router.post('/convert/preview', (req, res, next) => {
  try {
    const body = req.body || {}
    const upload = getUpload(body.uploadId)
    const sheetName = String(body.sheet || upload.sheets[0]?.name || '')
    const result = previewUpload(upload, { sheetName, headerRow: body.headerRow })
    res.json(result)
  } catch (err) {
    next(failure(err))
  }
})

/**
 * 执行转换。
 * delivery=file：直接返回文件字节（带 Content-Disposition）
 * delivery=content：返回文本内容（SQL 复制用）
 * delivery=rows：返回规范化列名与行（前端再交给 /api/rows/insert-many）
 */
router.post('/convert/run', async (req, res, next) => {
  try {
    const body = req.body || {}
    const upload = getUpload(body.uploadId)
    const delivery = String(body.delivery || 'content').toLowerCase()
    const target = await resolveRunTarget(body.target)
    const options = {
      sheet: String(body.sheet || ''),
      headerRow: body.headerRow,
      columns: body.columns,
      mapping: body.mapping,
      targetColumns: target.columns,
      format: String(body.format || 'sql').toLowerCase(),
      table: target.table,
      schema: target.schema,
      dialect: target.dialect,
    }

    if (delivery === 'rows') {
      const result = convertRowsForImport(upload, options)
      return res.json(result)
    }

    if (delivery === 'content') {
      const result = runConversion(upload, options)
      return res.json({
        content: result.content,
        fileName: result.fileName,
        mime: result.mime,
        columns: result.columns,
        rowCount: result.rowCount,
        format: result.format,
        dialect: result.dialect,
        table: result.table,
        schema: result.schema,
      })
    }

    if (delivery === 'file') {
      const result = runConversion(upload, options)
      const payload = result.buffer ? result.buffer : Buffer.from(result.content || '', 'utf8')
      res.setHeader('Content-Type', result.mime)
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(result.fileName)}"`)
      res.setHeader('Content-Length', payload.length)
      res.setHeader('Cache-Control', 'no-store')
      return res.end(payload)
    }

    throw new HttpError(400, '不支持的输出方式')
  } catch (err) {
    next(failure(err))
  }
})
