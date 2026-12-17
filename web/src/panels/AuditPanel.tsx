import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { useToast } from '../components/Toast'
import { formatTime, formatDate, rangeToMs, TIME_RANGES } from './HistoryPanel'
import { DateRangePicker } from '../components/DateRangePicker'

/** 审计的操作类型（比 SQL 历史更贴合「数据变更」的语义） */
const OP_FILTERS = [
  { key: 'insert', label: '新增', desc: '插入数据行' },
  { key: 'update', label: '修改', desc: '更新数据行' },
  { key: 'delete', label: '删除', desc: '删除数据行' },
  { key: 'truncate', label: '清空', desc: 'TRUNCATE 清空表' },
  { key: 'drop', label: '删对象', desc: '删除表/视图等' },
]

interface AuditItem {
  id: string
  at: number
  op: string
  connectionName?: string
  database?: string
  schema?: string
  table?: string
  summary: string
  detail?: unknown
  affected?: number | null
}

interface Props {
  connectionId?: string
  connectionName?: string
  onLoadSql?: (sql: string) => void
}

/** 审计日志：谁在什么时候对哪张表做了什么，用来排查误删 */
export function AuditPanel({ connectionId, connectionName, onLoadSql }: Props) {
  const toast = useToast()
  const [timeRange, setTimeRange] = useState('7d')
  /** 自选日期范围：一旦选中就覆盖预设 */
  const [customRange, setCustomRange] = useState<{ start: Date | null; end: Date | null }>({ start: null, end: null })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [ops, setOps] = useState<string[]>([])
  const [keyword, setKeyword] = useState('')
  const [items, setItems] = useState<AuditItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  /** 数据目录的真实位置，界面上直接告诉用户文件在哪 */
  const [dataDir, setDataDir] = useState<Awaited<ReturnType<typeof api.dataDir>> | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.queryAudit({
        from: customRange.start ? customRange.start.getTime() : rangeToMs(timeRange),
        to: customRange.end ? customRange.end.getTime() : undefined,
        ops,
        connectionId: connectionId || undefined,
        keyword: keyword.trim() || undefined,
        limit: 800,
      })
      setItems(result.items)
      setTotal(result.total)
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [timeRange, customRange, ops, connectionId, keyword, toast])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, customRange, ops, connectionId])

  // 数据目录只取一次
  useEffect(() => {
    api
      .dataDir()
      .then(setDataDir)
      .catch(() => {
        /* 拿不到就退回显示文件名 */
      })
  }, [])

  const toggleOp = (key: string) => {
    setOps((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  const clearAll = async () => {
    try {
      const result = await api.clearAudit()
      toast.ok(`已清空 ${result.deleted} 条审计记录`)
      await load()
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  /** 从删除记录里还原出主键条件，生成一条可执行的查询 SQL */
  const buildLookupSql = (item: AuditItem): string | null => {
    const detail = item.detail as { keys?: Array<Record<string, unknown>> } | undefined
    const keys = detail?.keys
    if (!Array.isArray(keys) || !keys.length) return null
    const ref = item.schema && item.schema !== item.database ? `\`${item.schema}\`.\`${item.table}\`` : `\`${item.table}\``
    const conditions = keys
      .map((key) =>
        Object.entries(key)
          .map(([column, value]) => {
            if (value === null || value === undefined) return `\`${column}\` IS NULL`
            if (typeof value === 'number') return `\`${column}\` = ${value}`
            return `\`${column}\` = '${String(value).replace(/'/g, "''")}'`
          })
          .join(' AND '),
      )
      .join(' OR ')
    return `SELECT * FROM ${ref} WHERE ${conditions};`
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
              data-audit-range={range.key}
            >
              {range.label}
            </button>
          ))}
          <div className="drp-anchor">
            <button
              className={`range-pick ${customRange.start ? 'active' : ''}`}
              onClick={() => setPickerOpen((open) => !open)}
              data-action="open-audit-date-picker"
              title="自选日期范围"
            >
              <Icon name="calendar" size={12} />
              {customRange.start
                ? `${formatDate(customRange.start)} ~ ${formatDate(customRange.end ?? customRange.start)}`
                : '自选日期'}
            </button>
            {pickerOpen ? (
              <>
                <div className="drp-backdrop" onClick={() => setPickerOpen(false)} />
                <DateRangePicker
                  value={customRange}
                  onConfirm={(range) => {
                    setCustomRange(range)
                    setPickerOpen(false)
                  }}
                  onClose={() => setPickerOpen(false)}
                />
              </>
            ) : null}
          </div>
        </div>

        <div className="tool-filter-group">
          <span className="tool-filter-label">操作</span>
          {OP_FILTERS.map((filter) => (
            <button
              key={filter.key}
              className={`chip op-${filter.key} ${ops.includes(filter.key) ? 'active' : ''}`}
              onClick={() => toggleOp(filter.key)}
              title={filter.desc}
              data-audit-op={filter.key}
            >
              {ops.includes(filter.key) ? '✓ ' : ''}
              {filter.label}
            </button>
          ))}
          {ops.length ? (
            <button className="chip ghost" onClick={() => setOps([])}>
              清除
            </button>
          ) : null}
        </div>

        <div className="tool-filter-group grow">
          <input
            className="input sm"
            placeholder="搜索表名或内容，回车查询"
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
          <span className="dim">
            {items.length} / {total} 条
          </span>
          <button className="btn sm" onClick={clearAll} disabled={!items.length}>
            清空日志
          </button>
        </div>
        <span className="tool-connection" data-tool-connection>
          当前连接：{connectionName || '未选择连接'}
        </span>
      </div>

      <div className="audit-hint">
        <Icon name="warning" size={12} />
        <span>
          审计日志记录在本机
          <code title={dataDir?.files.audit || 'audit-log.json'}>
            {dataDir?.files.audit || 'audit-log.json'}
          </code>
          <button
            className="btn xs"
            onClick={async () => {
              if (!dataDir?.files.audit) return
              await navigator.clipboard.writeText(dataDir.files.audit)
              toast.ok('路径已复制')
            }}
            style={{ marginLeft: 6 }}
            data-action="copy-audit-path"
          >
            复制路径
          </button>
          <br />
          不写入业务库；写入数据库的 UPDATE/DELETE/INSERT 会被记录，其中删除会保存被删行的主键值，可用于排查和找回。
        </span>
      </div>

      <div className="tool-body">
        {loading ? (
          <div className="placeholder">
            <Icon name="spinner" size={20} className="spin" />
            <div>正在读取审计日志…</div>
          </div>
        ) : items.length === 0 ? (
          <div className="placeholder">
            <Icon name="info" size={22} />
            <div className="big">没有审计记录</div>
            <div>通过界面修改或删除数据后，这里会留下记录</div>
          </div>
        ) : (
          <table className="tool-table">
            <thead>
              <tr>
                <th style={{ width: 150 }}>时间</th>
                <th style={{ width: 74 }}>操作</th>
                <th style={{ width: 130 }}>连接</th>
                <th style={{ width: 110 }}>数据库</th>
                <th style={{ width: 130 }}>表</th>
                <th>摘要</th>
                <th style={{ width: 70 }}>影响行</th>
                <th style={{ width: 96 }}>详情</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const isExpanded = expanded === item.id
                const lookup = item.op === 'delete' ? buildLookupSql(item) : null
                return (
                  <tr key={item.id} className={`op-row op-${item.op}`}>
                    <td className="mono dim">{formatTime(item.at)}</td>
                    <td>
                      <span className={`op-badge op-${item.op}`}>
                        {OP_FILTERS.find((filter) => filter.key === item.op)?.label || item.op}
                      </span>
                    </td>
                    <td className="dim">{item.connectionName || '-'}</td>
                    <td className="mono dim">{item.database || '-'}</td>
                    <td className="mono">{item.table || '-'}</td>
                    <td className="sql-cell">
                      <div className="sql-clip">{item.summary}</div>
                    </td>
                    <td className="mono dim">{item.affected ?? '-'}</td>
                    <td>
                      <button className="btn xs" onClick={() => setExpanded(isExpanded ? null : item.id)}>
                        {isExpanded ? '收起' : '展开'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {expanded ? (
        <div className="audit-detail">
          {(() => {
            const item = items.find((row) => row.id === expanded)
            if (!item) return null
            const lookup = item.op === 'delete' ? buildLookupSql(item) : null
            return (
              <>
                <div className="audit-detail-head">
                  <strong>{item.summary}</strong>
                  <span className="dim">
                    {formatTime(item.at)} · {item.connectionName} / {item.schema || item.database}
                  </span>
                </div>
                <pre className="audit-detail-body">{JSON.stringify(item.detail ?? {}, null, 2)}</pre>
                {lookup ? (
                  <div className="audit-lookup">
                    <div className="dim">根据记录的主键生成的查询语句（用于确认数据是否还在）：</div>
                    <pre className="audit-detail-body">{lookup}</pre>
                    <button className="btn xs" onClick={() => onLoadSql?.(lookup)}>
                      载入到查询
                    </button>
                  </div>
                ) : null}
              </>
            )
          })()}
        </div>
      ) : null}
    </div>
  )
}
