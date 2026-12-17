/**
 * 导出任务：先在后端生成完整文件，再让前端下载。
 *
 * 这样页面上既能显示进度，也能保证用户拿到的文件是完整的——
 * 不会出现「浏览器已经在下载，导出却被中断」的半截脚本。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'
import { normalizeDbError } from './errors.js'

const JOB_DIR = path.join(DATA_DIR, 'export-jobs')
const JOB_TTL_MS = 30 * 60 * 1000
const STALE_FILE_MS = 24 * 60 * 60 * 1000

/** @type {Map<string, any>} */
const jobs = new Map()

function ensureJobDir() {
  fs.mkdirSync(JOB_DIR, { recursive: true })
  return JOB_DIR
}

/** 启动时清掉上次运行留下的临时文件（超过一天） */
function cleanupStaleFiles() {
  try {
    if (!fs.existsSync(JOB_DIR)) return
    const now = Date.now()
    for (const name of fs.readdirSync(JOB_DIR)) {
      const file = path.join(JOB_DIR, name)
      try {
        const stat = fs.statSync(file)
        if (stat.isFile() && now - stat.mtimeMs > STALE_FILE_MS) fs.unlinkSync(file)
      } catch {
        /* 忽略单个文件 */
      }
    }
  } catch {
    /* 目录不可读不影响导出 */
  }
}

cleanupStaleFiles()

function cleanupJob(job) {
  if (job.cleanupTimer) return
  job.cleanupTimer = setTimeout(() => {
    jobs.delete(job.id)
    try {
      fs.unlinkSync(job.filePath)
    } catch {
      /* 已经删掉或不存在 */
    }
  }, JOB_TTL_MS)
  job.cleanupTimer.unref?.()
}

function percentOf(job) {
  if (job.status === 'done') return 100
  if (job.kind === 'database' && job.objectTotal > 0) {
    return Math.min(99, Math.floor((job.objectDone / job.objectTotal) * 100))
  }
  if (job.kind === 'table' && job.estimatedRows > 0) {
    return Math.min(99, Math.floor((job.rows / job.estimatedRows) * 100))
  }
  return null
}

export function publicExportJob(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    fileName: job.fileName,
    bytes: job.bytes,
    rows: job.rows,
    phase: job.phase,
    objectDone: job.objectDone,
    objectTotal: job.objectTotal,
    objectName: job.objectName,
    estimatedRows: job.estimatedRows || null,
    percent: percentOf(job),
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    elapsedMs: Math.max(0, (job.finishedAt || Date.now()) - job.startedAt),
    error: job.error,
  }
}

/**
 * 创建并启动导出任务。task(write, report) 负责把内容写出来：
 * - write(chunk) 写字符串/字节，任务自己累计字节数；
 * - report({ phase, objectDone, objectTotal, objectName, rows }) 更新进度。
 */
export function startExportJob({ kind, fileName, mime, estimatedRows, task }) {
  ensureJobDir()
  const id = crypto.randomBytes(12).toString('base64url')
  const filePath = path.join(JOB_DIR, `${id}.part`)
  const job = {
    id,
    kind,
    status: 'running',
    phase: '准备导出',
    fileName,
    mime,
    filePath,
    bytes: 0,
    rows: 0,
    objectDone: 0,
    objectTotal: 0,
    objectName: '',
    estimatedRows: Number(estimatedRows) > 0 ? Math.floor(Number(estimatedRows)) : 0,
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    cleanupTimer: null,
  }
  jobs.set(id, job)

  void (async () => {
    let fd = null
    try {
      fd = fs.openSync(filePath, 'wx')
      const write = (chunk) => {
        if (!chunk) return
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
        if (!buffer.length) return
        let offset = 0
        while (offset < buffer.length) {
          offset += fs.writeSync(fd, buffer, offset, buffer.length - offset)
        }
        job.bytes += buffer.length
      }
      const report = (progress) => {
        if (!progress || typeof progress !== 'object') return
        if (progress.phase) job.phase = progress.phase
        if (progress.objectDone != null) job.objectDone = Number(progress.objectDone) || 0
        if (progress.objectTotal != null) job.objectTotal = Number(progress.objectTotal) || 0
        if (progress.objectName != null) job.objectName = String(progress.objectName || '')
        if (progress.rows != null) job.rows = Number(progress.rows) || 0
        if (progress.estimatedRows != null) {
          const estimate = Number(progress.estimatedRows)
          job.estimatedRows = Number.isFinite(estimate) && estimate > 0 ? Math.floor(estimate) : 0
        }
      }
      await task(write, report)
      fs.closeSync(fd)
      fd = null
      job.status = 'done'
      job.phase = '导出完成'
      job.finishedAt = Date.now()
    } catch (err) {
      if (fd != null) {
        try {
          fs.closeSync(fd)
        } catch {
          /* 忽略 */
        }
      }
      try {
        fs.unlinkSync(filePath)
      } catch {
        /* 可能还没创建 */
      }
      job.status = 'error'
      job.phase = '导出失败'
      job.error = normalizeDbError(err)
      job.finishedAt = Date.now()
    } finally {
      cleanupJob(job)
    }
  })()

  return job
}

export function getExportJob(id) {
  return jobs.get(String(id || '')) || null
}

export function getExportJobFile(job) {
  return job ? job.filePath : null
}
