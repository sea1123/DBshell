import { useEffect, useMemo, useState } from 'react'
import type { ColumnInfo, DesignColumn, TableDetail } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  mode: 'create' | 'alter'
  connectionId: string
  driver: string
  database: string
  schema?: string
  table?: string
  onClose: () => void
  onDone: () => void
}

const COMMON_TYPES: Record<string, string[]> = {
  mysql: ['int', 'bigint', 'smallint', 'tinyint', 'varchar(64)', 'varchar(255)', 'text', 'longtext', 'decimal(10,2)', 'datetime', 'timestamp', 'date', 'json', 'char(36)', 'blob'],
  postgres: ['integer', 'bigint', 'smallint', 'text', 'varchar(64)', 'varchar(255)', 'numeric(10,2)', 'timestamp', 'timestamptz', 'date', 'boolean', 'jsonb', 'uuid', 'bytea'],
  mssql: ['int', 'bigint', 'smallint', 'tinyint', 'nvarchar(64)', 'nvarchar(255)', 'nvarchar(max)', 'varchar(64)', 'decimal(10,2)', 'datetime2', 'date', 'bit', 'uniqueidentifier', 'varbinary(max)'],
  oracle: ['NUMBER(10)', 'NUMBER(19)', 'NUMBER(10,2)', 'VARCHAR2(64)', 'VARCHAR2(255)', 'VARCHAR2(4000)', 'CLOB', 'DATE', 'TIMESTAMP', 'CHAR(1)', 'RAW(16)'],
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'VARCHAR(64)', 'DATETIME'],
  dameng: ['INT', 'BIGINT', 'SMALLINT', 'VARCHAR(64)', 'VARCHAR(255)', 'CLOB', 'DECIMAL(10,2)', 'DATETIME', 'DATE', 'TIMESTAMP', 'BIT'],
}

/** 各驱动默认的自增主键类型 */
const DEFAULT_ID_TYPE: Record<string, string> = {
  mysql: 'int',
  mariadb: 'int',
  tidb: 'int',
  postgres: 'bigint',
  mssql: 'int',
  oracle: 'NUMBER(10)',
  sqlite: 'INTEGER',
  dameng: 'INT',
}

function blankColumn(): DesignColumn {
  return { name: '', type: '', nullable: true, default: '', comment: '', autoIncrement: false, primaryKey: false }
}

function fromColumnInfo(column: ColumnInfo): DesignColumn {
  return {
    originalName: column.name,
    name: column.name,
    type: column.dataType,
    nullable: column.nullable,
    default: column.default == null ? '' : String(column.default),
    comment: column.comment || '',
    autoIncrement: /auto_increment/i.test(column.extra || ''),
    primaryKey: column.key === 'PRI',
  }
}

export function TableDesigner({ mode, connectionId, driver, database, schema, table, onClose, onDone }: Props) {
  const toast = useToast()
  const [tableName, setTableName] = useState(table || '')
  const [comment, setComment] = useState('')
  const [columns, setColumns] = useState<DesignColumn[]>([{ ...blankColumn(), name: 'id', type: DEFAULT_ID_TYPE[driver] || 'int', primaryKey: true, autoIncrement: true, nullable: false }])
  const [originalComment, setOriginalComment] = useState('')
  const [loading, setLoading] = useState(mode === 'alter')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<string[] | null>(null)
  const [showPreview, setShowPreview] = useState(false)

  const types = COMMON_TYPES[driver] || COMMON_TYPES.mysql
  // SQLite 没有表/列注释（ddl.js 会忽略，隐藏输入框避免误导）
  const supportsComment = driver !== 'sqlite'

  useEffect(() => {
    if (mode !== 'alter' || !table) return
    let cancelled = false
    api
      .tableDetail(connectionId, database, schema || database, table)
      .then((result) => {
        if (cancelled) return
        const detail: TableDetail = result.detail
        setComment(detail.info.comment || '')
        setOriginalComment(detail.info.comment || '')
        setColumns(detail.columns.map(fromColumnInfo))
      })
      .catch((err) => !cancelled && setError((err as ApiError).message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [mode, connectionId, database, schema, table])

  const spec = useMemo(
    () => ({
      mode,
      table: tableName.trim(),
      comment: comment.trim(),
      columns: columns.filter((column) => column.name.trim()),
    }),
    [mode, tableName, comment, columns],
  )

  const update = (index: number, patch: Partial<DesignColumn>) => {
    setColumns((prev) => prev.map((column, i) => (i === index ? { ...column, ...patch } : column)))
    setPreview(null)
  }

  const move = (index: number, delta: number) => {
    setColumns((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
    setPreview(null)
  }

  const remove = (index: number) => {
    setColumns((prev) => prev.filter((_, i) => i !== index))
    setPreview(null)
  }

  const validate = (): string | null => {
    if (!tableName.trim()) return '请填写表名'
    if (!spec.columns.length) return '至少要有一列'
    const seen = new Set<string>()
    for (const column of spec.columns) {
      if (!column.type.trim()) return `列 ${column.name} 没有数据类型`
      const key = mode === 'alter' ? column.originalName || column.name : column.name
      if (seen.has(key)) return `列名重复：${key}`
      seen.add(key)
    }
    return null
  }

  const runPreview = async () => {
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setBusy(true)
    try {
      const result = await api.tableDdl(connectionId, database, spec, { dryRun: true, schema })
      setPreview(result.statements)
      setShowPreview(true)
      if (!result.statements.length) toast.info('没有检测到结构变化')
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const execute = async () => {
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setBusy(true)
    try {
      const result = await api.tableDdl(connectionId, database, spec, { dryRun: false, schema })
      if (!result.statements.length) {
        toast.info('没有检测到结构变化')
        setBusy(false)
        return
      }
      toast.ok(`${mode === 'create' ? '已创建' : '已修改'} ${tableName}（${result.statements.length} 条语句）`)
      onDone()
      onClose()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={mode === 'create' ? '新建表' : `设计表 · ${table}`}
      subtitle={`${database}${schema && schema !== database ? `.${schema}` : ''} · 只有点「执行」才会真正改动数据库`}
      onClose={onClose}
      width={980}
      footer={
        <>
          <button className="btn sm" onClick={runPreview} disabled={busy || loading}>
            <Icon name="code" size={13} />
            预览 SQL
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary sm" onClick={execute} disabled={busy || loading || (mode === 'create' && !preview)}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="check" size={13} />}
            {mode === 'create' ? '创建表' : '执行修改'}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="designer-loading">
          <Icon name="spinner" size={16} className="spin" /> 正在读取表结构…
        </div>
      ) : (
        <div className="designer">
          <div className="form-grid">
            <div className="field">
              <label>表名</label>
              <input
                className="input"
                value={tableName}
                disabled={mode === 'alter'}
                onChange={(event) => {
                  setTableName(event.target.value)
                  setPreview(null)
                }}
                placeholder="例如 orders"
              />
            </div>
            <div className="field">
              <label>表注释</label>
              <input
                className="input"
                value={comment}
                disabled={!supportsComment}
                onChange={(event) => {
                  setComment(event.target.value)
                  setPreview(null)
                }}
                placeholder={supportsComment ? '可选' : 'SQLite 不支持注释'}
              />
            </div>
          </div>

          <div className="designer-head">
            <span className="panel-title" style={{ border: 'none', padding: 0 }}>
              <Icon name="columns" size={13} />
              列
              <span className="panel-count">{columns.length}</span>
            </span>
            <button className="btn sm" onClick={() => setColumns((prev) => [...prev, blankColumn()])}>
              <Icon name="plus" size={12} />
              添加列
            </button>
          </div>

          <div className="designer-table-wrap">
            <table className="designer-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }} />
                  <th style={{ width: 170 }}>列名</th>
                  <th style={{ width: 158 }}>数据类型</th>
                  <th style={{ width: 56 }}>主键</th>
                  <th style={{ width: 56 }}>非空</th>
                  <th style={{ width: 86 }}>自增</th>
                  <th style={{ width: 130 }}>默认值</th>
                  {supportsComment ? <th>注释</th> : null}
                  <th style={{ width: 62 }} />
                </tr>
              </thead>
              <tbody>
                {columns.map((column, index) => (
                  <tr key={`${column.originalName || 'new'}-${index}`}>
                    <td className="num">{index + 1}</td>
                    <td>
                      <input
                        className="input sm"
                        data-col={index}
                        value={column.name}
                        onChange={(event) => update(index, { name: event.target.value })}
                        placeholder="列名"
                      />
                    </td>
                    <td>
                      <input
                        className="input sm mono"
                        list={`types-${index}`}
                        value={column.type}
                        onChange={(event) => update(index, { type: event.target.value })}
                        placeholder="varchar(64)"
                      />
                      <datalist id={`types-${index}`}>
                        {types.map((type) => (
                          <option key={type} value={type} />
                        ))}
                      </datalist>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={column.primaryKey}
                        onChange={(event) => update(index, { primaryKey: event.target.checked })}
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={!column.nullable}
                        onChange={(event) => update(index, { nullable: !event.target.checked })}
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={column.autoIncrement}
                        onChange={(event) => update(index, { autoIncrement: event.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        className="input sm mono"
                        value={column.default}
                        onChange={(event) => update(index, { default: event.target.value })}
                        placeholder="留空=无默认"
                        title="数字和 CURRENT_TIMESTAMP 之类会原样拼进 DDL，其余按字符串加引号"
                      />
                    </td>
                    {supportsComment ? (
                      <td>
                        <input
                          className="input sm"
                          value={column.comment}
                          onChange={(event) => update(index, { comment: event.target.value })}
                          placeholder="可选"
                        />
                      </td>
                    ) : null}
                    <td>
                      <div className="designer-actions">
                        <button className="mini-btn" onClick={() => move(index, -1)} title="上移" disabled={index === 0}>
                          <Icon name="chevron-up" size={12} />
                        </button>
                        <button
                          className="mini-btn"
                          onClick={() => move(index, 1)}
                          title="下移"
                          disabled={index === columns.length - 1}
                        >
                          <Icon name="chevron-down" size={12} />
                        </button>
                        <button className="mini-btn danger" onClick={() => remove(index)} title="删除这一列">
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {mode === 'alter' ? (
            <div className="designer-hint">
              改主键不支持（容易把数据改坏），需要的话直接写 SQL。列改名会按「修改列」处理，数据不受影响。
            </div>
          ) : null}

          {error ? (
            <div className="test-result err" style={{ marginTop: 10 }}>
              <Icon name="warning" size={14} />
              <span>{error}</span>
            </div>
          ) : null}

          {showPreview ? (
            <div className="designer-preview">
              <div className="panel-title">
                <Icon name="code" size={13} />
                将要执行的 SQL
                <span className="panel-count">{preview?.length ?? 0}</span>
                <div style={{ flex: 1 }} />
                <button
                  className="btn sm"
                  onClick={async () => {
                    await navigator.clipboard.writeText((preview || []).join(';\n\n'))
                    toast.ok('SQL 已复制')
                  }}
                >
                  <Icon name="copy" size={12} />
                  复制
                </button>
              </div>
              <pre className="ddl-block">{(preview || []).join(';\n\n') || '（没有变化）'}</pre>
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  )
}