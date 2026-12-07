import { useEffect, useState } from 'react'
import type { Connection, ExportFormat } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'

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
  const [formats, setFormats] = useState<ExportFormat[]>(FALLBACK)
  const [xlsxLimit, setXlsxLimit] = useState(100000)
  const [where, setWhere] = useState('')
  const [wholeTable, setWholeTable] = useState(true)
  const [limit, setLimit] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api
      .exportFormats()
      .then((result) => {
        if (result.formats?.length) setFormats(result.formats)
        if (result.xlsxRowLimit) setXlsxLimit(result.xlsxRowLimit)
      })
      .catch(() => {})
  }, [])

  const start = async () => {
    setError(null)
    setBusy(true)
    try {
      const url = api.exportUrl(conn.id, {
        database,
        schema,
        table,
        format,
        where: where.trim() || undefined,
        limit: !wholeTable && Number(limit) > 0 ? Number(limit) : undefined,
      })
      // 用隐藏链接触发浏览器下载；导出在服务端流式生成，不会把整表塞进内存
      const link = document.createElement('a')
      link.href = url
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(onClose, 400)
    } catch (err) {
      setError((err as ApiError).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="导出向导"
      subtitle={`${database}${schema && schema !== database ? `.${schema}` : ''}.${table}${
        rowCount != null ? ` · 约 ${rowCount.toLocaleString()} 行` : ''
      }`}
      onClose={onClose}
      width={600}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary sm" onClick={start} disabled={busy}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="download" size={13} />}
            开始导出
          </button>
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
                onChange={() => setFormat(item.value)}
              />
              <span>{item.label}</span>
              <span className="format-ext">*.{item.ext}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="wizard-section">
        <div className="wizard-title">范围</div>
        <div className="form-grid">
          <div className="field span-2">
            <label>WHERE 条件（可选，直接拼进 SELECT 的 WHERE）</label>
            <input
              className="input mono"
              value={where}
              onChange={(event) => setWhere(event.target.value)}
              placeholder="例如 created_at >= '2026-01-01' AND status = 1"
            />
          </div>
          <div className="field">
            <label className="checkbox">
              <input type="checkbox" checked={wholeTable} onChange={(event) => setWholeTable(event.target.checked)} />
              导出整表
            </label>
          </div>
          <div className="field">
            <label>最多行数</label>
            <input
              className="input mono"
              value={limit}
              disabled={wholeTable}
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
        <div className="designer-hint">导出在服务端流式生成，边读边发，不会把整张表读进内存。</div>
      )}

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  )
}