import { useEffect, useRef, useState } from 'react'
import type { Connection, ContentMode, ExportFormat } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { TransferProgress } from './TransferProgress'
import { ContentModePicker } from './ContentModePicker'
import { exportJobDetail, exportJobTitle, triggerJobDownload, useExportJob } from '../export-job'

interface Props {
  conn: Connection
  database: string
  schema?: string
  table: string
  rowCount?: number
  onClose: () => void
}

const FALLBACK: ExportFormat[] = [
  { value: 'csv', ext: 'csv', mime: '', label: 'CSV 文件' },
  { value: 'txt', ext: 'txt', mime: '', label: '文本文件（制表符分隔）' },
  { value: 'sql', ext: 'sql', mime: '', label: 'SQL 脚本文件' },
  { value: 'json', ext: 'json', mime: '', label: 'JSON 文件' },
  { value: 'xml', ext: 'xml', mime: '', label: 'XML 文件' },
  { value: 'html', ext: 'html', mime: '', label: 'HTML 文件' },
  { value: 'xlsx', ext: 'xlsx', mime: '', label: 'Excel 文件' },
]

export function ExportDialog({ conn, database, schema, table, rowCount, onClose }: Props) {
  const [format, setFormat] = useState('csv')
  const [contentMode, setContentMode] = useState<ContentMode>('data')
  const [formats, setFormats] = useState<ExportFormat[]>(FALLBACK)
  const [xlsxLimit, setXlsxLimit] = useState(100000)
  const [where, setWhere] = useState('')
  const [wholeTable, setWholeTable] = useState(true)
  const [limit, setLimit] = useState('')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const { job, pollError } = useExportJob(jobId)
  const downloadedRef = useRef<string | null>(null)

  const running = starting || (Boolean(jobId) && (!job || job.status === 'running'))
  const done = job?.status === 'done'
  const failed = Boolean(startError || pollError || job?.status === 'error')
  const locked = starting || Boolean(jobId)
  const errorText = startError || pollError || job?.error?.message || ''

  useEffect(() => {
    api
      .exportFormats()
      .then((result) => {
        if (result.formats?.length) setFormats(result.formats)
        if (result.xlsxRowLimit) setXlsxLimit(result.xlsxRowLimit)
      })
      .catch(() => {})
  }, [])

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

  const start = async () => {
    if (running) return
    setStartError(null)
    setJobId(null)
    setStarting(true)
    try {
      const effectiveLimit = !wholeTable && Number(limit) > 0 ? Math.floor(Number(limit)) : undefined
      let estimatedRows = rowCount
      if (where.trim()) estimatedRows = undefined
      if (format === 'xlsx') estimatedRows = Math.min(estimatedRows || xlsxLimit, xlsxLimit)
      if (effectiveLimit != null) estimatedRows = estimatedRows == null ? effectiveLimit : Math.min(estimatedRows, effectiveLimit)
      if (format === 'sql' && contentMode === 'schema') estimatedRows = undefined
      const created = await api.startExportJob({
        kind: 'table',
        connectionId: conn.id,
        database,
        schema,
        table,
        format,
        where: where.trim() || undefined,
        limit: effectiveLimit,
        estimatedRows,
        contentMode: format === 'sql' ? contentMode : undefined,
      })
      setJobId(created.id)
    } catch (err) {
      setStartError((err as ApiError).message)
    } finally {
      setStarting(false)
    }
  }

  return (
    <Modal
      title="导出向导"
      subtitle={`${database}${schema && schema !== database ? `.${schema}` : ''}.${table}${
        rowCount != null ? ` · 约 ${rowCount.toLocaleString()} 行` : ''
      }`}
      onClose={close}
      closeOnOverlay={!running}
      width={600}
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
          ) : (
            <button className="btn primary sm" onClick={start} disabled={running || (locked && !failed)}>
              {running ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="download" size={13} />}
              {running ? '导出中…' : failed ? '重新导出' : '开始导出'}
            </button>
          )}
        </>
      }
    >
      <div className="wizard-section">
        <div className="wizard-title">导出格式</div>
        <div className="format-list">
          {formats.map((item) => (
            <label className={`format-item ${format === item.value ? 'active' : ''}`} key={item.value}>
              <input
                type="radio"
                name="export-format"
                value={item.value}
                checked={format === item.value}
                disabled={locked}
                onChange={() => setFormat(item.value)}
              />
              <span>{item.label}</span>
              <span className="format-ext">*.{item.ext}</span>
            </label>
          ))}
        </div>
      </div>

      {format === 'sql' ? (
        <ContentModePicker
          title="导出内容"
          name="export-table-content-mode"
          value={contentMode}
          onChange={setContentMode}
          disabled={locked}
          hint="只表结构只生成这张表的 CREATE / ALTER / DROP 语句（忽略 WHERE 与最多行数）；只数据只生成 INSERT；表结构 + 数据两者都导出。"
        />
      ) : null}

      <div className="wizard-section">
        <div className="wizard-title">范围</div>
        <div className="form-grid">
          <div className="field span-2">
            <label>WHERE 条件（可选，直接拼进 SELECT 的 WHERE）</label>
            <input
              className="input mono"
              value={where}
              disabled={locked}
              onChange={(event) => setWhere(event.target.value)}
              placeholder="例如 created_at >= '2026-01-01' AND status = 1"
            />
          </div>
          <div className="field">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={wholeTable}
                disabled={locked}
                onChange={(event) => setWholeTable(event.target.checked)}
              />
              导出整表
            </label>
          </div>
          <div className="field">
            <label>最多行数</label>
            <input
              className="input mono"
              value={limit}
              disabled={locked || wholeTable}
              onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ''))}
              placeholder="不填=不限"
            />
          </div>
        </div>
      </div>

      {format === 'xlsx' ? (
        <div className="designer-hint">
          Excel 是打包成 zip 的格式，必须整份生成，所以最多导出 {xlsxLimit.toLocaleString()} 行；
          更大的数据请先导出 CSV。
        </div>
      ) : (
        <div className="designer-hint">导出在服务端流式生成到临时文件，全部写完后才会触发文件下载。</div>
      )}

      {starting || jobId || startError || pollError ? (
        <div style={{ marginTop: 12 }}>
          {starting || (!job && jobId) ? (
            <TransferProgress title={starting ? '正在创建导出任务…' : '正在启动导出任务…'} />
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
      ) : null}
    </Modal>
  )
}
