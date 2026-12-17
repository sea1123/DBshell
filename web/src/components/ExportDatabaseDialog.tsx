import { useEffect, useRef, useState } from 'react'
import type { Connection, ContentMode } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { TransferProgress } from './TransferProgress'
import { ContentModePicker } from './ContentModePicker'
import { exportJobDetail, exportJobTitle, triggerJobDownload, useExportJob } from '../export-job'

interface Props {
  conn: Connection
  database: string
  onClose: () => void
}

/** 整库导出：先选内容（结构/数据/全部），任务在后台生成完整文件，全部写完后才自动触发下载 */
export function ExportDatabaseDialog({ conn, database, onClose }: Props) {
  const [contentMode, setContentMode] = useState<ContentMode>('all')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const { job, pollError } = useExportJob(jobId)
  const downloadedRef = useRef<string | null>(null)

  const locked = starting || Boolean(jobId)
  const running = starting || (Boolean(jobId) && (!job || job.status === 'running'))
  const done = job?.status === 'done'
  const failed = Boolean(startError || pollError || job?.status === 'error')
  const errorText = startError || pollError || job?.error?.message || ''

  const createJob = async () => {
    if (running) return
    setStarting(true)
    setStartError(null)
    setJobId(null)
    try {
      const created = await api.startExportJob({
        kind: 'database',
        connectionId: conn.id,
        database,
        contentMode,
      })
      setJobId(created.id)
    } catch (err) {
      setStartError((err as ApiError).message)
    } finally {
      setStarting(false)
    }
  }

  useEffect(() => {
    if (job?.status === 'done' && downloadedRef.current !== job.id) {
      downloadedRef.current = job.id
      triggerJobDownload(job.id)
    }
  }, [job])

  const close = () => {
    if (running) return
    onClose()
  }

  return (
    <Modal
      title="导出数据库"
      subtitle={`${conn.name} · ${database}`}
      onClose={close}
      closeOnOverlay={!running}
      width={580}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={close} disabled={running}>
            {done || failed ? '关闭' : '取消'}
          </button>
          {done && job ? (
            <button className="btn primary sm" onClick={() => triggerJobDownload(job.id)}>
              <Icon name="download" size={13} />
              保存文件
            </button>
          ) : running ? (
            <button className="btn primary sm" disabled>
              <Icon name="spinner" size={13} className="spin" />
              导出中…
            </button>
          ) : failed ? (
            <button className="btn primary sm" onClick={() => void createJob()}>
              <Icon name="download" size={13} />
              重试
            </button>
          ) : (
            <button className="btn primary sm" onClick={() => void createJob()} disabled={starting}>
              <Icon name="download" size={13} />
              开始导出
            </button>
          )}
        </>
      }
    >
      <ContentModePicker
        title="导出内容"
        name="export-db-content-mode"
        value={contentMode}
        onChange={setContentMode}
        disabled={locked}
        hint="只表结构：只生成 CREATE / ALTER / DROP 与视图、函数、触发器定义；只数据：只生成 INSERT；表结构 + 数据：两者都导出。SET / USE 等会话语句两种模式都会保留。"
      />
      <div className="designer-hint">
        整库内容会先完整写入临时文件，全部导出成功后才会自动保存到浏览器的下载目录。
      </div>
      <div style={{ marginTop: 12 }}>
        {starting || (!job && jobId) ? (
          <TransferProgress title={starting ? '正在创建整库导出任务…' : '正在启动整库导出任务…'} />
        ) : job ? (
          <TransferProgress
            title={exportJobTitle(job)}
            detail={exportJobDetail(job)}
            percent={job.percent}
            state={job.status === 'done' ? 'done' : job.status === 'error' ? 'error' : 'running'}
          />
        ) : null}
        {errorText ? (
          <div className="test-result err" style={{ marginTop: 8 }}>
            <Icon name="warning" size={14} />
            <span>{errorText}</span>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
