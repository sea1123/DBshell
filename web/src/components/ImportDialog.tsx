import { useMemo, useRef, useState } from 'react'
import type { ColumnInfo, Connection } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  conn: Connection
  database: string
  schema?: string
  table: string
  tableColumns: ColumnInfo[]
  onClose: () => void
  onDone: () => void
}

const MAX_BYTES = 20 * 1024 * 1024

export function ImportDialog({ conn, database, schema, table, tableColumns, onClose, onDone }: Props) {
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [format, setFormat] = useState<'csv' | 'txt' | 'json' | 'sql'>('csv')
  const [fileName, setFileName] = useState('')
  const [content, setContent] = useState('')
  const [hasHeader, setHasHeader] = useState(true)
  const [delimiter, setDelimiter] = useState(',')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ mode?: string; inserted?: number; statements?: number; message?: string } | null>(
    null,
  )

  const fileColumns = useMemo(() => {
    if (!content) return [] as string[]
    const firstLine = content.split(/\r?\n/).find((line) => line.trim() !== '')
    if (!firstLine) return []
    if (format === 'json') return []
    if (!hasHeader) return []
    const cells = firstLine.split(delimiter)
    return cells.map((cell) => cell.replace(/^"|"$/g, '').trim())
  }, [content, delimiter, format, hasHeader])

  const onPick = async (file: File) => {
    setError(null)
    setResult(null)
    if (file.size > MAX_BYTES) {
      setError(`文件太大（${(file.size / 1024 / 1024).toFixed(1)}MB），上限 20MB，请拆分后再导入`)
      return
    }
    const text = await file.text()
    setContent(text)
    setFileName(file.name)
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.json')) setFormat('json')
    else if (lower.endsWith('.sql')) setFormat('sql')
    else if (lower.endsWith('.txt') || lower.endsWith('.tsv')) {
      setFormat('txt')
      setDelimiter('\t')
    } else {
      setFormat('csv')
      setDelimiter(',')
    }
  }

  const submit = async () => {
    if (!content.trim()) {
      setError('还没有选择文件')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const response = await api.importData(conn.id, {
        database,
        schema,
        table,
        format,
        content,
        columns: format === 'sql' ? undefined : fileColumns.length ? fileColumns : undefined,
        options: { delimiter, hasHeader },
      })
      setResult(response)
      toast.ok(
        response.mode === 'sql'
          ? `已执行 ${response.statements} 条语句`
          : `已导入 ${response.inserted ?? 0} 行`,
      )
      onDone()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="导入向导"
      subtitle={`导入到 ${database}${schema && schema !== database ? `.${schema}` : ''}.${table}`}
      onClose={onClose}
      width={720}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button className="btn primary sm" onClick={submit} disabled={busy || !content}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
            开始导入
          </button>
        </>
      }
    >
      <div className="wizard-section">
        <div className="wizard-title">选择文件</div>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,.tsv,.json,.sql"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void onPick(file)
          }}
        />
        <div className="file-picker">
          <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Icon name="upload" size={13} />
            选择文件
          </button>
          <span className="file-name">{fileName || '支持 .csv / .txt / .tsv / .json / .sql，上限 20MB'}</span>
          {content ? <span className="panel-count">{(content.length / 1024).toFixed(1)} KB</span> : null}
        </div>
      </div>

      <div className="wizard-section">
        <div className="wizard-title">格式</div>
        <div className="format-list">
          {[
            ['csv', 'CSV / 分隔符文本'],
            ['json', 'JSON（对象数组）'],
            ['sql', 'SQL 脚本（逐条执行）'],
          ].map(([value, label]) => (
            <label className={`format-item ${format === value ? 'active' : ''}`} key={value}>
              <input
                type="radio"
                name="import-format"
                checked={format === value}
                onChange={() => setFormat(value as 'csv' | 'json' | 'sql')}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {format === 'csv' || format === 'txt' ? (
          <div className="form-grid" style={{ marginTop: 10 }}>
            <div className="field">
              <label>分隔符</label>
              <select className="input" value={delimiter} onChange={(event) => setDelimiter(event.target.value)}>
                <option value=",">逗号 ,</option>
                <option value={'\t'}>制表符 Tab</option>
                <option value=";">分号 ;</option>
                <option value="|">竖线 |</option>
              </select>
            </div>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <label className="checkbox">
                <input type="checkbox" checked={hasHeader} onChange={(event) => setHasHeader(event.target.checked)} />
                首行是列名
              </label>
            </div>
          </div>
        ) : null}
      </div>

      {format !== 'sql' && fileColumns.length ? (
        <div className="wizard-section">
          <div className="wizard-title">字段</div>
          <div className="import-columns">
            {fileColumns.map((name) => {
              const exists = tableColumns.some((column) => column.name === name)
              return (
                <span className={`import-col ${exists ? 'ok' : 'warn'}`} key={name} title={exists ? '表里有这一列' : '表里没有这一列，导入会失败'}>
                  {name}
                  {exists ? null : <Icon name="warning" size={10} />}
                </span>
              )
            })}
          </div>
          <div className="designer-hint">文件里的列名会直接当作目标列名；标黄的是表里不存在的列，先确认再导入。</div>
        </div>
      ) : null}

      {result ? (
        <div className="test-result ok" style={{ marginTop: 10 }}>
          <Icon name="check" size={14} />
          <span>
            {result.mode === 'sql'
              ? `已执行 ${result.statements} 条语句`
              : `已导入 ${result.inserted ?? 0} 行${result.message ? ` · ${result.message}` : ''}`}
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  )
}