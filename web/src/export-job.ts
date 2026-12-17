import { useEffect, useState } from 'react'
import { api, ApiError } from './api'
import type { ExportJobState } from './types'
import { formatBytes } from './utils'

/** 轮询导出任务进度；任务结束（成功或失败）后停止 */
export function useExportJob(jobId: string | null) {
  const [job, setJob] = useState<ExportJobState | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)

  useEffect(() => {
    setJob(null)
    setPollError(null)
    if (!jobId) return
    let stopped = false
    let timer: number | undefined
    let failures = 0

    const tick = async () => {
      try {
        const next = await api.getExportJob(jobId)
        if (stopped) return
        failures = 0
        setPollError(null)
        setJob(next)
        if (next.status === 'running') timer = window.setTimeout(tick, 400)
      } catch (err) {
        if (stopped) return
        const status = err instanceof ApiError ? err.status : 0
        setPollError((err as Error).message)
        if (status === 404) return
        failures += 1
        if (failures < 10) timer = window.setTimeout(tick, 1000)
      }
    }

    void tick()
    return () => {
      stopped = true
      if (timer) window.clearTimeout(timer)
    }
  }, [jobId])

  return { job, pollError }
}

/** 用隐藏 iframe/链接触发下载；调用时机必须是任务已经完成之后 */
export function triggerJobDownload(jobId: string) {
  const link = document.createElement('a')
  link.href = api.exportJobDownloadUrl(jobId)
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export function exportJobTitle(job: ExportJobState | null): string {
  if (!job) return '正在创建导出任务…'
  if (job.status === 'done') return '导出完成'
  if (job.status === 'error') return '导出失败'
  if (job.kind === 'database') {
    if (job.objectTotal > 0) return `正在导出数据库（${job.objectDone}/${job.objectTotal} 个对象）`
    return '正在导出数据库…'
  }
  if (job.percent != null) return `正在导出表（约 ${job.percent}%）`
  return '正在导出表…'
}

export function exportJobDetail(job: ExportJobState | null): string {
  if (!job) return ''
  const parts: string[] = []
  if (job.phase && job.phase !== '导出完成' && job.phase !== '导出失败') parts.push(job.phase)
  if (job.status !== 'done' && job.objectName) parts.push(`当前：${job.objectName}`)
  if (job.rows > 0) parts.push(`${job.rows.toLocaleString()} 行`)
  if (job.bytes > 0) parts.push(formatBytes(job.bytes))
  if (job.status === 'done') parts.push(job.fileName)
  return parts.join(' · ')
}
