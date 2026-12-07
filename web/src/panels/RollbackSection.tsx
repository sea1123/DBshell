import { useState } from 'react'
import type { RollbackPreviewResult } from '../types'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { useToast } from '../components/Toast'

interface Props {
  activeFile: string | null
  connectionId: string
  database: string
  /** 可选 binlog 文件（列表末尾是最新的） */
  files?: string[]
  onPickFile?: (name: string) => void
  /** 回滚完成后通知外层刷新 */
  onDone?: () => void
}

/** 本地时间 → datetime-local 需要的 `YYYY-MM-DDTHH:mm:ss`（回滚需要秒级精度） */
function toLocalInput(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

function inputToIso(value: string) {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** binlog 自动回滚：选时间窗 → 生成逆向 SQL → 勾选执行 */
export function RollbackSection({
  activeFile,
  connectionId,
  database,
  files = [],
  onPickFile,
  onDone,
}: Props) {
  const toast = useToast()
  const [start, setStart] = useState(() => toLocalInput(new Date(Date.now() - 10 * 60 * 1000)))
  const [stop, setStop] = useState(() => toLocalInput(new Date()))
  const [tables, setTables] = useState('')
  const [loading, setLoading] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [result, setResult] = useState<RollbackPreviewResult | null>(null)
  const [checked, setChecked] = useState<number[]>([])

  const preview = async () => {
    if (!activeFile) return
    setLoading(true)
    setResult(null)
    setChecked([])
    try {
      const response = await api.binlogRollbackPreview({
        connectionId,
        database,
        file: activeFile,
        startTime: inputToIso(start),
        stopTime: inputToIso(stop),
        tables: tables.split(',').map((item) => item.trim()).filter(Boolean),
      })
      setResult(response)
      if (response.available && response.statements?.length) {
        // 默认全选
        setChecked(response.statements.map((_, index) => index))
      }
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const execute = async () => {
    if (!result?.statements || !checked.length) return
    const chosen = checked
      .slice()
      .sort((a, b) => a - b)
      .map((index) => result.statements![index])
    if (
      !window.confirm(
        `即将执行 ${chosen.length} 条回滚语句，整个操作放在一个事务里，任何一条失败会全部撤销。\n\n` +
          `涉及表：${[...new Set(chosen.map((item) => item.table))].join('、')}\n\n确定继续吗？`,
      )
    ) {
      return
    }
    setExecuting(true)
    try {
      const response = await api.binlogRollbackExecute({
        connectionId,
        database,
        statements: chosen.map((item) => ({ sql: item.sql, op: item.op, table: item.table })),
      })
      toast.ok(`回滚完成：${response.executed} 条语句，耗时 ${response.elapsedMs}ms`)
      setResult(null)
      setChecked([])
      onDone?.()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setExecuting(false)
    }
  }

  const toggle = (index: number) => {
    setChecked((prev) => (prev.includes(index) ? prev.filter((item) => item !== index) : [...prev, index]))
  }

  return (
    <div className="rollback-box">
      <div className="rollback-head">
        <Icon name="warning" size={13} />
        <strong>自动回滚</strong>
        <span className="dim">
          调 <code>mysqlbinlog</code> 解码行事件生成逆向 SQL；执行时整体一个事务，任何一条失败全部撤销
        </span>
      </div>

      {files.length ? (
        <div className="rb-files">
          <span className="dim">binlog 文件</span>
          <select
            className="input sm rb-file-select"
            value={activeFile ?? ''}
            onChange={(event) => {
              if (event.target.value) onPickFile?.(event.target.value)
            }}
            title="按新 → 旧排列，包含全部 binlog 文件"
            data-rb-file
          >
            <option value="">选择文件…</option>
            {files
              .slice()
              .reverse()
              .map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
          </select>
          <span className="dim">共 {files.length} 个</span>
        </div>
      ) : null}

      <div className="rollback-form">
        <label className="rb-field">
          <span>开始</span>
          <input
            type="datetime-local"
            step="1"
            className="input sm"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            data-rb-start
          />
        </label>
        <label className="rb-field">
          <span>结束</span>
          <input
            type="datetime-local"
            step="1"
            className="input sm"
            value={stop}
            onChange={(event) => setStop(event.target.value)}
            data-rb-stop
          />
        </label>
        <label className="rb-field">
          <span>只看表</span>
          <input
            className="input sm"
            placeholder="逗号分隔，留空=全部"
            value={tables}
            onChange={(event) => setTables(event.target.value)}
            data-rb-tables
          />
        </label>
        <button
          className="btn sm primary"
          disabled={!activeFile || loading}
          onClick={() => void preview()}
          data-action="rollback-preview"
        >
          {loading ? <Icon name="spinner" size={12} className="spin" /> : <Icon name="refresh" size={12} />}
          生成回滚 SQL
        </button>
        {!activeFile ? <span className="dim">先选择一个 binlog 文件</span> : null}
      </div>

      {result ? (
        result.available ? (
          <>
            <div className="rb-summary">
              <span>
                扫描 {result.summary?.events ?? 0} 个行事件，生成{' '}
                <strong>{checked.length}</strong> / {result.statements?.length ?? 0} 条回滚语句
              </span>
              {result.statements?.length ? (
                <span className="dim">
                  涉及表：{[...new Set(result.statements.map((item) => item.table))].join('、')}
                </span>
              ) : null}
              {result.range ? (
                <span className="dim">
                  {result.range.start} ~ {result.range.stop}
                </span>
              ) : null}
            </div>

            {(result.warnings?.length ?? 0) > 0 ? (
              <div className="rb-warnings">
                {result.warnings?.map((warning, index) => (
                  <div key={index}>
                    <Icon name="warning" size={12} /> {warning}
                  </div>
                ))}
              </div>
            ) : null}

            {(result.statements?.length ?? 0) === 0 ? (
              <div className="rb-empty">{result.message || '该时间范围内没有可回滚的行变更'}</div>
            ) : (
              <>
                <div className="rb-list">
                  {result.statements?.map((statement, index) => (
                    <label key={index} className={`rb-item ${checked.includes(index) ? 'checked' : ''}`}>
                      <input type="checkbox" checked={checked.includes(index)} onChange={() => toggle(index)} />
                      <span
                        className={`op-badge op-${
                          statement.op === 'insert' ? 'insert' : statement.op === 'delete' ? 'delete' : 'update'
                        }`}
                      >
                        {statement.op === 'insert' ? '插回' : statement.op === 'delete' ? '删除' : '还原'}
                      </span>
                      <code className="rb-sql">{statement.sql}</code>
                    </label>
                  ))}
                </div>

                <div className="rb-actions">
                  <span className="dim">已勾选 {checked.length} 条 · 按「后发生的先撤销」排序</span>
                  <button
                    className="btn sm danger"
                    disabled={!checked.length || executing}
                    onClick={() => void execute()}
                    data-action="rollback-execute"
                  >
                    {executing ? <Icon name="spinner" size={12} className="spin" /> : <Icon name="warning" size={12} />}
                    执行回滚
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <div className="rb-error">
            <div>
              <Icon name="warning" size={13} /> {result.reason}
            </div>
            {result.hint ? <div className="mono hint-block">{result.hint}</div> : null}
          </div>
        )
      ) : null}
    </div>
  )
}