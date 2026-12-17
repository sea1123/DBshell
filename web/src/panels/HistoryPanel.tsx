import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DateRangePicker } from '../components/DateRangePicker'
import { useToast } from '../components/Toast'

/** 「增删改查」+ DDL 筛选按钮的定义，历史页与审计页共用 */
const KIND_FILTERS = [
  { key: 'insert', label: '增', hint: 'INSERT / REPLACE' },
  { key: 'delete', label: '删', hint: 'DELETE / DROP / TRUNCATE' },
  { key: 'update', label: '改', hint: 'UPDATE / ALTER' },
  { key: 'select', label: '查', hint: 'SELECT / SHOW / EXPLAIN' },
  { key: 'ddl', label: '结构', hint: 'CREATE / ALTER / DROP' },
  { key: 'other', label: '其他', hint: '其他语句' },
]

const TIME_RANGES = [
  { key: 'today', label: '今天', hours: 0 },
  { key: '1h', label: '近 1 小时', hours: 1 },
  { key: '24h', label: '近 24 小时', hours: 24 },
  { key: '7d', label: '近 7 天', hours: 24 * 7 },
  { key: '30d', label: '近 30 天', hours: 24 * 30 },
  { key: 'all', label: '全部', hours: -1 },
]

function rangeToMs(key: string): number | undefined {
  if (key === 'all') return undefined
  const range = TIME_RANGES.find((item) => item.key === key)
  if (!range) return undefined
  if (key === 'today') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    return start.getTime()
  }
  return Date.now() - range.hours * 3600 * 1000
}

function formatTime(ms: number) {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

interface HistoryItem {
  id: string
  at: number
  kind: string
  sql: string
  database?: string
  connectionName?: string
  driver?: string
  durationMs?: number
  status?: string
  rowCount?: number
  errorMessage?: string | null
  statementCount?: number
}

interface Props {
  connectionId?: string
  connectionName?: string
  onLoadSql: (sql: string, database?: string) => void
}

/** SQL 历史：时间筛选 + 增删改查筛选（可多选）+ 行多选 */
export function HistoryPanel({ connectionId, connectionName, onLoadSql }: Props) {
  const toast = useToast()
  const [timeRange, setTimeRange] = useState('7d')
  /** 自选日期范围：一旦选中就覆盖预设 */
  const [customRange, setCustomRange] = useState<{ start: Date | null; end: Date | null }>({ start: null, end: null })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [kinds, setKinds] = useState<string[]>([])
  const [keyword, setKeyword] = useState('')
  const [items, setItems] = useState<HistoryItem[]>([])
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  /** 数据目录的真实位置 */
  const [dataDir, setDataDir] = useState<Awaited<ReturnType<typeof api.dataDir>> | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.queryHistory({
        from: customRange.start ? customRange.start.getTime() : rangeToMs(timeRange),
        to: customRange.end ? customRange.end.getTime() : undefined,
        kinds,
        connectionId: connectionId || undefined,
        keyword: keyword.trim() || undefined,
        limit: 800,
      })
      setItems(result.items)
      setSelected([])
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [timeRange, customRange, kinds, connectionId, keyword, toast])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, customRange, kinds, connectionId])

  // 数据目录只取一次
  useEffect(() => {
    api
      .dataDir()
      .then(setDataDir)
      .catch(() => {
        /* 拿不到就退回显示文件名 */
      })
  }, [])

  const toggleKind = (key: string) => {
    setKinds((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  const toggleRow = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const allSelected = items.length > 0 && selected.length === items.length
  const removeSelected = async () => {
    if (!selected.length) return
    try {
      const result = await api.deleteHistory(selected)
      toast.ok(`已删除 ${result.deleted} 条历史`)
      await load()
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  const clearAll = async () => {
    try {
      const result = await api.clearHistory()
      toast.ok(`已清空 ${result.deleted} 条历史`)
      await load()
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  const copySelected = async () => {
    const text = items.filter((item) => selected.includes(item.id)).map((item) => item.sql).join(';\n\n')
    if (!text) return
    await navigator.clipboard.writeText(text)
    toast.ok(`已复制 ${selected.length} 条 SQL`)
  }

  return (
    <div className="tool-panel">
      <div className="tool-toolbar">
        <div className="tool-filter-group">
          <span className="tool-filter-label">时间</span>
          {TIME_RANGES.map((range) => (
            <button
              key={range.key}
              className={`chip ${timeRange === range.key && !customRange.start ? 'active' : ''}`}
              onClick={() => {
                setCustomRange({ start: null, end: null })
                setTimeRange(range.key)
              }}
              data-time-range={range.key}
            >
              {range.label}
            </button>
          ))}
          <div className="drp-anchor">
            <button
              className={`range-pick ${customRange.start ? 'active' : ''}`}
              onClick={() => setPickerOpen((open) => !open)}
              data-action="open-date-picker"
              title="自选日期范围"
            >
              <Icon name="calendar" size={12} />
              <span>
                {customRange.start
                  ? `${formatDate(customRange.start)} ~ ${formatDate(customRange.end ?? customRange.start)}`
                  : '自选日期'}
              </span>
              {customRange.start ? (
                <span
                  className="range-pick-clear"
                  role="button"
                  tabIndex={0}
                  onClick={(event) => {
                    event.stopPropagation()
                    setCustomRange({ start: null, end: null })
                  }}
                  title="清除自定义区间"
                >
                  <Icon name="close" size={10} />
                </span>
              ) : null}
            </button>
            {pickerOpen ? (
              <>
                <div className="drp-backdrop" onClick={() => setPickerOpen(false)} />
                <DateRangePicker
                  value={customRange}
                  onConfirm={(range) => {
                    setCustomRange(range)
                    setPickerOpen(false)
                    // 自定义范围优先，稍后由 effect 触发查询
                  }}
                  onClose={() => setPickerOpen(false)}
                />
              </>
            ) : null}
          </div>
        </div>

        <div className="tool-filter-group">
          <span className="tool-filter-label">类型</span>
          {KIND_FILTERS.map((filter) => (
            <button
              key={filter.key}
              className={`chip kind-${filter.key} ${kinds.includes(filter.key) ? 'active' : ''}`}
              onClick={() => toggleKind(filter.key)}
              title={filter.hint}
              data-kind={filter.key}
            >
              {kinds.includes(filter.key) ? '✓ ' : ''}
              {filter.label}
            </button>
          ))}
          {kinds.length ? (
            <button className="chip ghost nowrap" onClick={() => setKinds([])} title="清除类型筛选">
              清除
            </button>
          ) : null}
        </div>

        <div className="tool-filter-group grow">
          <input
            className="input sm"
            placeholder="搜索 SQL 或库名，回车查询"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void load()
            }}
          />
          <button className="btn sm" onClick={() => void load()} disabled={loading}>
            <Icon name="search" size={12} />
            搜索
          </button>
        </div>

        <div className="tool-actions">
          <span className="dim">{items.length} 条{selected.length ? ` · 选中 ${selected.length}` : ''}</span>
          <button className="btn sm" onClick={copySelected} disabled={!selected.length}>
            复制 SQL
          </button>
          <button className="btn sm danger" onClick={removeSelected} disabled={!selected.length}>
            删除选中
          </button>
          <button className="btn sm" onClick={clearAll} disabled={!items.length}>
            清空历史
          </button>
        </div>
        <span className="tool-connection" data-tool-connection>
          当前连接：{connectionName || '未选择连接'}
        </span>
      </div>

      <div className="history-path">
        <span className="dim" title={dataDir?.files.history || 'sql-history.json'}>
          记录文件：{dataDir?.files.history || 'sql-history.json'}
        </span>
        {dataDir?.files.history ? (
          <button
            className="btn xs"
            onClick={async () => {
              await navigator.clipboard.writeText(dataDir.files.history)
              toast.ok('路径已复制')
            }}
            data-action="copy-history-path"
          >
            复制路径
          </button>
        ) : null}
      </div>

      <div className="tool-body">
        {loading ? (
          <div className="placeholder">
            <Icon name="spinner" size={20} className="spin" />
            <div>正在读取历史…</div>
          </div>
        ) : items.length === 0 ? (
          <div className="placeholder">
            <Icon name="terminal" size={22} />
            <div className="big">没有匹配的历史</div>
            <div>执行过 SQL 之后，这里会按时间记录每一条语句</div>
          </div>
        ) : (
          <table className="tool-table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() => setSelected(allSelected ? [] : items.map((item) => item.id))}
                  />
                </th>
                <th style={{ width: 150 }}>时间</th>
                <th style={{ width: 62 }}>类型</th>
                <th style={{ width: 120 }}>数据库</th>
                <th>SQL</th>
                <th style={{ width: 74 }}>耗时</th>
                <th style={{ width: 70 }}>状态</th>
                <th style={{ width: 130 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const isSelected = selected.includes(item.id)
                const isExpanded = expanded === item.id
                return (
                  <tr
                    key={item.id}
                    className={isSelected ? 'row-picked' : ''}
                    onClick={() => toggleRow(item.id)}
                    data-history-row={item.id}
                  >
                    <td onClick={(event) => event.stopPropagation()}>
                      <input type="checkbox" checked={isSelected} onChange={() => toggleRow(item.id)} />
                    </td>
                    <td className="mono dim">{formatTime(item.at)}</td>
                    <td>
                      <span className={`kind-badge kind-${item.kind}`}>
                        {KIND_FILTERS.find((filter) => filter.key === item.kind)?.label || item.kind}
                      </span>
                    </td>
                    <td className="mono dim">{item.database || '-'}</td>
                    <td className="sql-cell" title={isExpanded ? '' : item.sql}>
                      <div className={isExpanded ? 'sql-full' : 'sql-clip'}>{item.sql}</div>
                      {isExpanded && item.errorMessage ? (
                        <div className="sql-error">错误：{item.errorMessage}</div>
                      ) : null}
                    </td>
                    <td className="mono dim">{item.durationMs != null ? `${item.durationMs}ms` : '-'}</td>
                    <td>
                      {item.status === 'error' ? (
                        <span className="status-err">失败</span>
                      ) : (
                        <span className="status-ok">成功</span>
                      )}
                    </td>
                    <td onClick={(event) => event.stopPropagation()}>
                      <div className="row-actions">
                        <button
                          className="btn xs"
                          onClick={() => {
                            setExpanded(isExpanded ? null : item.id)
                          }}
                        >
                          {isExpanded ? '收起' : '展开'}
                        </button>
                        <button
                          className="btn xs"
                          onClick={() => onLoadSql(item.sql, item.database)}
                          title="载入到新的查询标签页"
                        >
                          载入
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function formatDate(date: Date | null) {
  if (!date) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export { KIND_FILTERS, TIME_RANGES, rangeToMs, formatTime, formatDate }
export type { HistoryItem }
