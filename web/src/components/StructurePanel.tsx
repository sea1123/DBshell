import { useCallback, useEffect, useState } from 'react'
import type { ColumnInfo, TableDetail } from '../types'
import { api, ApiError } from '../api'
import { Icon } from './Icon'
import { useToast } from './Toast'
import { ColumnEditor } from './ColumnEditor'
import { useColumnResize } from '../useColumnResize'

/** 「列」表格的默认列宽（用户拖动后会被记住覆盖） */
const COLUMN_HEADERS = [
  { key: 'num', label: '#', width: 48 },
  { key: 'name', label: '列名', width: 160 },
  { key: 'type', label: '数据类型', width: 150 },
  { key: 'nullable', label: '非空', width: 64 },
  { key: 'key', label: '键', width: 72 },
  { key: 'default', label: '默认值', width: 140 },
  { key: 'extra', label: '额外', width: 140 },
  { key: 'comment', label: '注释', width: 200 },
]

interface Props {
  connectionId: string
  database: string
  schema: string
  table: string
  driver: string
  /** 双击索引：打开索引设计器 */
  onDesignIndex?: (indexName: string) => void
  /** 当前驱动不支持改表结构时，只读展示（不能双击改列/索引） */
  readOnly?: boolean
  /** 驱动支持建表改表、但没有索引设计器时，索引行单独只读 */
  indexReadOnly?: boolean
}

function formatBytes(value?: number) {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`
}

export function StructurePanel({ connectionId, database, schema, table, driver, onDesignIndex, readOnly = false, indexReadOnly = false }: Props) {
  const toast = useToast()
  const [detail, setDetail] = useState<TableDetail | null>(null)
  /** 正在编辑的那一列 */
  const [editingColumn, setEditingColumn] = useState<ColumnInfo | null>(null)
  const {
    resolved: columnWidth,
    startResize: startColumnResize,
  } = useColumnResize(COLUMN_HEADERS.length, (index) => COLUMN_HEADERS[index].width, { min: 44, max: 600 })
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showDdl, setShowDdl] = useState(false)

  /** 重新拉一次结构；改完列之后调用 */
  const reload = useCallback(async () => {
    try {
      const result = await api.tableDetail(connectionId, database, schema, table)
      setDetail(result.detail)
    } catch (err) {
      setError((err as ApiError).message)
    }
  }, [connectionId, database, schema, table])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .tableDetail(connectionId, database, schema, table)
      .then((result) => {
        if (!cancelled) setDetail(result.detail)
      })
      .catch((err) => {
        if (!cancelled) setError((err as ApiError).message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId, database, schema, table])

  if (loading) {
    return (
      <div className="structure-panel">
        <div className="placeholder" style={{ position: 'relative', padding: 40 }}>
          <Icon name="spinner" size={18} className="spin" />
          <div>正在读取表结构…</div>
        </div>
      </div>
    )
  }

  if (error || !detail) {
    return (
      <div className="structure-panel">
        <div className="message-list" style={{ position: 'relative' }}>
          <div className="msg-card error">
            <div className="msg-head">
              <Icon name="warning" size={14} />
              <span>读取表结构失败</span>
            </div>
            <div className="msg-body">{error}</div>
          </div>
        </div>
      </div>
    )
  }

  const info = detail.info
  const rows: Array<[string, string | undefined]> = [
    ['表名', `${detail.schema}.${detail.name}`],
    ['类型', detail.type === 'view' ? '视图' : '基础表'],
    ['描述', info.comment],
    ['引擎', info.engine],
    ['字符集', info.charset],
    ['排序规则', info.collation],
    ['自增值', info.autoIncrement],
    ['行数（估算）', info.rows != null ? String(info.rows) : undefined],
    ['数据大小', info.sizePretty || formatBytes(info.dataLength)],
    ['索引大小', info.totalLength ? formatBytes(info.indexLength) : formatBytes(info.indexLength)],
    ['创建时间', info.createdAt],
    ['更新时间', info.updatedAt],
  ]

  return (
    <div className="structure-panel">
      <section className="panel-section">
        <div className="panel-title">
          <Icon name="table" size={13} />
          表属性
        </div>
        <div className="kv-grid">
          {rows
            .filter(([, value]) => value != null && value !== '')
            .map(([label, value]) => (
              <div className="kv" key={label}>
                <span className="kv-label">{label}</span>
                <span className="kv-value" title={value}>
                  {value}
                </span>
              </div>
            ))}
        </div>
      </section>

      <section className="panel-section">
        <div className="panel-title">
          <Icon name="columns" size={13} />
          列 <span className="panel-count">{detail.columns.length}</span>
        </div>
        <div className="struct-table-wrap">
          <table
            className="struct-table fixed"
            style={{ width: COLUMN_HEADERS.reduce((sum, _, index) => sum + columnWidth(index), 0) }}
          >
            <colgroup>
              {COLUMN_HEADERS.map((header, index) => (
                <col key={header.key} style={{ width: columnWidth(index) }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {COLUMN_HEADERS.map((header, index) => (
                  <th key={header.key}>
                    {header.label}
                    <span
                      className="col-resizer"
                      title="拖动调整列宽"
                      onMouseDown={(event) => startColumnResize(index, event)}
                      data-col-resizer={index}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {detail.columns.map((column, index) => (
                <tr
                  key={column.name}
                  className="struct-col-row"
                  onDoubleClick={readOnly ? undefined : () => setEditingColumn(column)}
                  title={readOnly ? '当前数据库类型暂不支持修改结构' : '双击修改这一列'}
                  data-struct-column={column.name}
                >
                  <td className="num">{index + 1}</td>
                  <td className="mono strong">{column.name}</td>
                  <td className="mono">{column.dataType}</td>
                  <td>{column.nullable ? '否' : '是'}</td>
                  <td>{column.key || ''}</td>
                  <td className="mono dim">{column.default ?? ''}</td>
                  <td className="dim">{column.extra || ''}</td>
                  <td className="dim">{column.comment || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel-section">
        <div className="panel-title">
          <Icon name="schema" size={13} />
          索引 <span className="panel-count">{detail.indexes.length}</span>
        </div>
        {detail.indexes.length === 0 ? (
          <div className="panel-empty">没有索引</div>
        ) : (
          <div className="struct-table-wrap">
            <table className="struct-table">
              <thead>
                <tr>
                  <th>索引名</th>
                  <th style={{ width: 72 }}>唯一</th>
                  <th style={{ width: 90 }}>类型</th>
                  <th>列</th>
                </tr>
              </thead>
              <tbody>
                {detail.indexes.map((index) => (
                  <tr
                    key={index.name}
                    className="struct-col-row"
                    data-struct-index={index.name}
                    title={readOnly || indexReadOnly ? '当前数据库类型暂不支持修改索引' : '双击修改这个索引'}
                    onDoubleClick={readOnly || indexReadOnly ? undefined : () => onDesignIndex?.(index.name)}
                  >
                    <td className="mono strong">
                      {index.name}
                      {index.primary ? <span className="tree-badge pk" style={{ marginLeft: 6 }}>PK</span> : null}
                    </td>
                    <td>{index.unique ? '是' : '否'}</td>
                    <td className="dim">{index.type || ''}</td>
                    <td className="mono">{index.columns.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detail.ddl ? (
        <section className="panel-section">
          <div className="panel-title">
            <button className="panel-collapse" onClick={() => setShowDdl((value) => !value)}>
              <Icon name={showDdl ? 'chevron-down' : 'chevron-right'} size={12} />
              建表语句
            </button>
            <button
              className="btn sm"
              onClick={async () => {
                await navigator.clipboard.writeText(detail.ddl || '')
                toast.ok('建表语句已复制')
              }}
            >
              <Icon name="copy" size={12} />
              复制
            </button>
          </div>
          {showDdl ? <pre className="ddl-block">{detail.ddl}</pre> : null}
        </section>
      ) : (
        driver === 'postgres' ? <div className="panel-empty" style={{ padding: '4px 14px' }}>PostgreSQL 暂不提供建表语句</div> : null
      )}
      {editingColumn && detail && !readOnly ? (
        <ColumnEditor
          connectionId={connectionId}
          database={database}
          table={table}
          allColumns={detail.columns}
          tableComment={detail.info.comment ?? ''}
          column={editingColumn}
          onClose={() => setEditingColumn(null)}
          onSaved={() => void reload()}
        />
      ) : null}
    </div>
  )
}