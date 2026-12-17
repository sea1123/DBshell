import { useEffect, useState } from 'react'
import type { RollbackInfoResult, RollbackPreviewResult } from '../types'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { useToast } from '../components/Toast'

interface Props {
  connectionId: string
  database: string
  driver: string
  /** 由 DiagnosePanel 读取的当前驱动回滚能力 */
  info: RollbackInfoResult | null
  loading?: boolean
  onRefresh?: () => void
  /** 回滚完成后通知外层刷新 */
  onDone?: () => void
  /** 把「开启步骤」放进查询页，用户直接在那儿执行 */
  onLoadSql?: (sql: string, database?: string) => void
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

function formatBytes(bytes?: number) {
  const value = Number(bytes) || 0
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  if (value >= 1024) return `${Math.round(value / 1024)} KB`
  return `${value} B`
}

function formatTime(ms?: number | null) {
  if (!ms) return '-'
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleString()
}

/** 每种来源的说明文案 */
function sourceHint(info: RollbackInfoResult) {
  switch (info.source) {
    case 'binlog':
      return '调 mysqlbinlog 解码 binlog 行事件生成逆向 SQL；执行时整体一个事务，任何一条失败全部撤销'
    case 'logminer':
      return 'Oracle LogMiner 读取 redo，取 V$LOGMNR_CONTENTS 的 SQL_UNDO；执行时整体一个事务'
    case 'flashback':
      return '达梦闪回事务 V$FLASHBACK_TRX_INFO.UNDO_SQL；依赖 UNDO 保留时间，执行时整体一个事务'
    case 'cdc':
      return 'SQL Server CDC 变更表的前像/后像；按 CDC 保留期生成逆向 SQL，执行时整体一个事务'
    case 'backup':
      return 'SQLite 没有行级变更日志，只能从首次写入前生成的 .bak 整库恢复'
    default:
      return '当前数据库没有可用的行级回滚来源'
  }
}

/** 自动回滚：按驱动选择 binlog / LogMiner / 闪回 / CDC / .bak 恢复 */
export function RollbackSection({ connectionId, database, driver, info, loading, onRefresh, onDone, onLoadSql }: Props) {
  const toast = useToast()
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [start, setStart] = useState(() => toLocalInput(new Date(Date.now() - 10 * 60 * 1000)))
  const [stop, setStop] = useState(() => toLocalInput(new Date()))
  const [tables, setTables] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [result, setResult] = useState<RollbackPreviewResult | null>(null)
  const [checked, setChecked] = useState<number[]>([])

  // 默认选中最新一个 binlog 文件
  useEffect(() => {
    const files = info?.files ?? []
    setActiveFile(files.length ? files[files.length - 1].name : null)
  }, [info?.files])

  // 能力刷新 / 切换来源时重置时间窗（默认 10 分钟，达梦按保留期可能更短）
  useEffect(() => {
    const minutes = Math.max(1, Number(info?.defaults?.minutes) || 10)
    const now = Date.now()
    setStop(toLocalInput(new Date(now)))
    setStart(toLocalInput(new Date(now - minutes * 60 * 1000)))
  }, [info?.source, info?.available, info?.defaults?.minutes])

  const preview = async () => {
    if (driver === 'sqlite') return
    setPreviewing(true)
    setResult(null)
    setChecked([])
    try {
      const response = await api.rollbackPreview({
        connectionId,
        database,
        file: info?.source === 'binlog' ? activeFile || undefined : undefined,
        startTime: inputToIso(start),
        stopTime: inputToIso(stop),
        tables: tables
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      })
      setResult(response)
      if (response.available && response.statements?.length) {
        setChecked(response.statements.map((_, index) => index))
      }
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setPreviewing(false)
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
      const response = await api.rollbackExecute({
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

  const restore = async () => {
    if (!info?.backup) return
    if (
      !window.confirm(
        `即将用备份覆盖当前数据库文件：\n\n${info.backup.path}\n\n` +
          '这是整库恢复，不是行级回滚。恢复前会把当前文件另存为 .before-restore-*，可以反悔。确定继续吗？',
      )
    ) {
      return
    }
    setRestoring(true)
    try {
      const response = await api.rollbackRestore({ connectionId, database })
      toast.ok(
        `已从 .bak 恢复${response.safetyPath ? '，当前文件已另存为 .before-restore-*' : ''}`,
      )
      onDone?.()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setRestoring(false)
    }
  }

  const copySetup = async () => {
    if (!info?.setupSql) return
    try {
      await navigator.clipboard.writeText(info.setupSql)
      toast.ok('开启步骤已复制')
    } catch {
      toast.err('复制失败，请手动选中文本框内容')
    }
  }

  const toggle = (index: number) => {
    setChecked((prev) => (prev.includes(index) ? prev.filter((item) => item !== index) : [...prev, index]))
  }

  if (loading && !info) {
    return (
      <div className="rollback-box">
        <div className="placeholder">
          <Icon name="spinner" size={18} className="spin" />
          <div>正在读取回滚能力…</div>
        </div>
      </div>
    )
  }

  if (!info) {
    return (
      <div className="rollback-box">
        <div className="rb-empty">还没有读取到回滚能力，点右上角「刷新」重试。</div>
      </div>
    )
  }

  const unavailable = !info.available
  const backupMode = info.source === 'backup'

  return (
    <div className="rollback-box">
      <div className="rollback-head">
        <Icon name="warning" size={13} />
        <strong>{info.label || '自动回滚'}</strong>
        <span className="dim">{sourceHint(info)}</span>
        {onRefresh ? (
          <button className="btn sm rb-refresh" onClick={() => onRefresh()} disabled={loading || previewing || executing || restoring}>
            <Icon name="refresh" size={12} />
            刷新
          </button>
        ) : null}
      </div>

      {(info.notes?.length ?? 0) > 0 && !unavailable ? (
        <div className="rb-notes">
          {info.notes?.map((note, index) => (
            <div key={index} className="dim">
              · {note}
            </div>
          ))}
        </div>
      ) : null}

      {(info.warnings?.length ?? 0) > 0 ? (
        <div className="rb-warnings">
          {info.warnings?.map((warning, index) => (
            <div key={index}>
              <Icon name="warning" size={12} /> {warning}
            </div>
          ))}
        </div>
      ) : null}

      {unavailable ? (
        <div className="rb-error">
          <div className="rb-error-title">
            <Icon name="warning" size={13} /> {info.reason || '当前数据库没有可用的回滚来源'}
          </div>
          {info.hint ? <div className="rb-hint">{info.hint}</div> : null}
          {info.setupSql ? (
            <div className="rb-setup">
              <div className="rb-setup-head">
                <span className="dim">开启 / 替代方案（在查询页执行）</span>
                <div className="rb-setup-actions">
                  {onLoadSql ? (
                    <button
                      className="btn sm primary"
                      onClick={() => {
                        if (info.setupSql) onLoadSql(info.setupSql, database)
                      }}
                      data-action="load-rollback-setup"
                    >
                      在查询页打开
                    </button>
                  ) : null}
                  <button className="btn sm" onClick={() => void copySetup()} data-action="copy-rollback-setup">
                    复制
                  </button>
                </div>
              </div>
              <pre className="mono hint-block">{info.setupSql}</pre>
            </div>
          ) : null}
          {info.notes?.length ? (
            <ul className="rb-note-list">
              {info.notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : backupMode ? (
        <div className="rb-backup">
          <div className="rb-backup-grid">
            <div>
              <span className="dim">备份文件</span>
              <code className="mono">{info.backup?.path || '-'}</code>
              <span className="dim">
                {formatBytes(info.backup?.size)} · {formatTime(info.backup?.mtimeMs)}
              </span>
            </div>
            <div>
              <span className="dim">当前文件</span>
              <code className="mono">{info.current?.path || info.config?.file || '-'}</code>
              <span className="dim">
                {info.current ? `${formatBytes(info.current.size)} · ${formatTime(info.current.mtimeMs)}` : '文件不存在'}
              </span>
            </div>
          </div>
          <div className="rb-actions">
            <span className="dim">整库恢复，不生成行级 SQL；恢复前会自动另存当前文件</span>
            <button
              className="btn sm danger"
              disabled={restoring || !info.canRestoreBackup}
              onClick={() => void restore()}
              data-action="rollback-restore"
            >
              {restoring ? <Icon name="spinner" size={12} className="spin" /> : <Icon name="warning" size={12} />}
              从 .bak 恢复
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="rollback-form">
            {info.source === 'binlog' && (info.files?.length ?? 0) > 0 ? (
              <label className="rb-field rb-file-field">
                <span>binlog 文件</span>
                <select
                  className="input sm rb-file-select"
                  value={activeFile ?? ''}
                  onChange={(event) => setActiveFile(event.target.value || null)}
                  title="按新 → 旧排列，包含全部 binlog 文件"
                  data-rb-file
                >
                  {info.files
                    ?.slice()
                    .reverse()
                    .map((file) => (
                      <option key={file.name} value={file.name}>
                        {file.name}
                      </option>
                    ))}
                </select>
                <span className="dim">共 {info.files?.length ?? 0} 个</span>
              </label>
            ) : null}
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
              disabled={previewing || (info.source === 'binlog' && !activeFile)}
              onClick={() => void preview()}
              data-action="rollback-preview"
            >
              {previewing ? <Icon name="spinner" size={12} className="spin" /> : <Icon name="refresh" size={12} />}
              生成回滚 SQL
            </button>
          </div>

          {result ? (
            result.available ? (
              <>
                <div className="rb-summary">
                  <span>
                    扫描 {result.summary?.events ?? 0} 个变更，生成 <strong>{checked.length}</strong> /{' '}
                    {result.statements?.length ?? 0} 条回滚语句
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
                <div className="rb-error-title">
                  <Icon name="warning" size={13} /> {result.reason}
                </div>
                {result.hint ? <div className="rb-hint">{result.hint}</div> : null}
              </div>
            )
          ) : null}
        </>
      )}
    </div>
  )
}
