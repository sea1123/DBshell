import { useEffect, useState } from 'react'
import type { ColumnInfo } from '../types'
import { api } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  connectionId: string
  database: string
  table: string
  /** 表里所有列（生成 ALTER 时要传完整定义） */
  allColumns: ColumnInfo[]
  /** 表注释：alter 时必须原样带回，否则会被清空 */
  tableComment?: string
  /** 要改的那一列 */
  column: ColumnInfo
  onClose: () => void
  onSaved: () => void
}

interface Draft {
  name: string
  type: string
  nullable: boolean
  defaultValue: string
  comment: string
}

function toDraft(column: ColumnInfo): Draft {
  return {
    name: column.name,
    type: column.dataType,
    // ColumnInfo.nullable 表示「可以为空」
    nullable: column.nullable,
    defaultValue: column.default ?? '',
    comment: column.comment ?? '',
  }
}

/**
 * 结构页里就地改一列。
 * 生成的 ALTER 用 MODIFY COLUMN（改名用 CHANGE），只动这一列，其它列原样带上。
 */
export function ColumnEditor({
  connectionId,
  database,
  table,
  allColumns,
  tableComment = '',
  column,
  onClose,
  onSaved,
}: Props) {
  const toast = useToast()
  const [draft, setDraft] = useState<Draft>(() => toDraft(column))
  const [preview, setPreview] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  const isPrimaryKey = Boolean(column.key && column.key.includes('PRI'))
  const isAutoIncrement = String(column.extra || '').toLowerCase().includes('auto_increment')

  /**
   * 把「改过的这一列 + 其它列原样」拼成 alter spec。
   * 注意 spec.comment 是**表注释**，不是列注释；漏掉它会把表注释清空。
   */
  const buildSpec = (tableComment: string) => ({
    mode: 'alter' as const,
    schema: database,
    table,
    comment: tableComment,
    columns: allColumns.map((item) => {
      const edited = item.name === column.name
      return {
        name: edited ? draft.name.trim() || item.name : item.name,
        originalName: item.name,
        type: edited ? draft.type.trim() : item.dataType,
        nullable: edited ? draft.nullable : item.nullable,
        default: edited ? draft.defaultValue.trim() : item.default ?? '',
        comment: edited ? draft.comment : item.comment ?? '',
        autoIncrement: String(item.extra || '').toLowerCase().includes('auto_increment'),
        primaryKey: Boolean(item.key && item.key.includes('PRI')),
      }
    }),
  })

  const loadPreview = async () => {
    setLoading(true)
    try {
      const result = await api.tableDdl(connectionId, database, buildSpec(tableComment), { dryRun: true })
      setPreview(result.statements ?? [])
    } catch (err) {
      setPreview([])
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  /**
   * 改了任意字段就自动重算预览（防抖 300ms）。
   * 之前只算一次，用户改完还没点「重新预览」时会看到「没有检测到结构变化」，容易误解。
   */
  const draftKey = JSON.stringify(draft)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPreview()
    }, 300)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey])

  const save = async () => {
    setSaving(true)
    try {
      const result = await api.tableDdl(connectionId, database, buildSpec(tableComment))
      if (!result.executed) {
        toast.ok(result.message || '没有需要执行的变更')
        onClose()
        return
      }
      toast.ok(`已修改列 ${column.name}，执行了 ${result.statements?.length ?? 0} 条语句`)
      onSaved()
      onClose()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={`修改列 · ${column.name}`}
      subtitle={`${database}.${table}`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn sm" onClick={() => void loadPreview()} disabled={loading || saving}>
            重新预览
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn sm primary" onClick={() => void save()} disabled={saving} data-action="save-column">
            {saving ? <Icon name="spinner" size={12} className="spin" /> : null}
            执行修改
          </button>
        </>
      }
    >
      <div className="col-editor">
        <label className="ce-field">
          <span>列名</span>
          <input
            className="input"
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            data-column-name
          />
        </label>
        <label className="ce-field">
          <span>类型</span>
          <input
            className="input mono"
            value={draft.type}
            onChange={(event) => setDraft({ ...draft, type: event.target.value })}
            placeholder="例如 varchar(64) / int / decimal(10,2)"
            data-column-type
          />
        </label>
        <label className="ce-field">
          <span>默认值</span>
          <input
            className="input mono"
            value={draft.defaultValue}
            onChange={(event) => setDraft({ ...draft, defaultValue: event.target.value })}
            placeholder="留空表示无默认值；写 NULL 表示默认 NULL"
            data-column-default
          />
        </label>
        <label className="ce-field full">
          <span>注释</span>
          <input
            className="input"
            value={draft.comment}
            onChange={(event) => setDraft({ ...draft, comment: event.target.value })}
            data-column-comment
          />
        </label>
        <label className="ce-check">
          <input
            type="checkbox"
            checked={draft.nullable}
            onChange={(event) => setDraft({ ...draft, nullable: event.target.checked })}
            data-column-nullable
          />
          <span>允许为空（NULL）</span>
        </label>

        {isPrimaryKey || isAutoIncrement ? (
          <div className="ce-note">
            <Icon name="info" size={12} />
            <span>
              这一列是{isPrimaryKey ? '主键' : ''}
              {isPrimaryKey && isAutoIncrement ? ' + ' : ''}
              {isAutoIncrement ? '自增' : ''}，属性会原样保留；
              主键本身的增删需要写 SQL。
            </span>
          </div>
        ) : null}
      </div>

      <div className="ce-preview-title">将执行的 SQL</div>
      {loading ? (
        <div className="ce-preview">正在生成…</div>
      ) : preview.length ? (
        <pre className="ce-preview" data-column-preview>
          {preview.join('\n')}
        </pre>
      ) : (
        <div className="ce-preview dim">没有检测到结构变化</div>
      )}
    </Modal>
  )
}