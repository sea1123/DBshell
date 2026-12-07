import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnInfo, IndexChange, IndexInfo } from '../types'
import { api } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  connectionId: string
  database: string
  schema: string
  table: string
  /** 打开时默认选中的索引名 */
  initialIndex?: string
  /** 表里的列，用来给「字段」下拉用 */
  columns?: ColumnInfo[]
  onClose: () => void
  onSaved: () => void
}

/** 索引里一个字段的编辑行 */
interface ColumnRow {
  name: string
  /** 前缀长度，null 表示整列 */
  prefix: number | null
  /** true = DESC */
  desc: boolean
}

/** 表单里正在编辑的索引（还没保存） */
interface Draft {
  /** 原索引名；新增时为空 */
  original?: string
  name: string
  unique: boolean
  type: string
  comment: string
  /** 按顺序排列的字段行 */
  columnRows: ColumnRow[]
}

function toDraft(index: IndexInfo): Draft {
  return {
    original: index.name,
    name: index.name,
    unique: index.unique,
    type: index.type || 'BTREE',
    comment: index.comment || '',
    columnRows: index.columns.map((column) => ({
      name: column.name,
      prefix: column.prefix ?? null,
      desc: Boolean(column.desc),
    })),
  }
}

const emptyRow = (name = ''): ColumnRow => ({ name, prefix: null, desc: false })

/** 两组字段是否等价（用于判断有没有真改动） */
function sameColumns(a: ColumnRow[], b: ColumnRow[]): boolean {
  if (a.length !== b.length) return false
  return a.every((row, index) => {
    const target = b[index]
    return (
      target &&
      target.name.trim() === row.name.trim() &&
      Boolean(target.desc) === Boolean(row.desc) &&
      (target.prefix ?? null) === (row.prefix ?? null)
    )
  })
}

/** 转成接口要的格式 */
function toChangeColumns(rows: ColumnRow[]): Array<{ name: string; desc?: boolean; prefix?: number | null }> {
  return rows
    .filter((row) => row.name.trim())
    .map((row) => ({
      name: row.name.trim(),
      desc: row.desc,
      prefix: row.prefix && row.prefix > 0 ? row.prefix : null,
    }))
}

/**
 * 索引设计器：左边列索引，右边改属性，底部预览 ALTER SQL。
 * 支持新增、删除、修改（改 = 先 DROP 再 ADD）。
 */
export function IndexDesigner({
  connectionId,
  database,
  schema,
  table,
  initialIndex,
  columns = [],
  onClose,
  onSaved,
}: Props) {
  const toast = useToast()
  const [indexes, setIndexes] = useState<IndexInfo[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [drops, setDrops] = useState<string[]>([])
  /** 字段表格里选中的行（用 ↑ ↓ 排序时以它为基准） */
  const [selectedRow, setSelectedRow] = useState(0)
  const [preview, setPreview] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.tableIndexes(connectionId, database, schema, table)
      setIndexes(result.indexes)
      const picked =
        result.indexes.find((index) => index.name === initialIndex) ||
        result.indexes.find((index) => index.name !== 'PRIMARY') ||
        result.indexes[0]
      if (picked) setDraft(toDraft(picked))
      else setDraft({ name: '', unique: false, type: 'BTREE', comment: '', columnRows: [emptyRow()] })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, database, schema, table, initialIndex])

  useEffect(() => {
    void load()
  }, [load])

  /** 只保留真正改过的索引，生成最小变更集 */
  const changes = useMemo<IndexChange[]>(() => {
    const list: IndexChange[] = []
    if (!indexes || !draft) return list

    // 1) 删除
    for (const name of drops) list.push({ op: 'drop', name })

    // 2) 修改（原名和新名都可能有变化）
    if (draft.original) {
      const before = indexes.find((index) => index.name === draft.original)
      if (before && !drops.includes(before.name)) {
        const parsed = toChangeColumns(draft.columnRows)
        const beforeRows: ColumnRow[] = before.columns.map((column) => ({
          name: column.name,
          prefix: column.prefix ?? null,
          desc: Boolean(column.desc),
        }))
        const columnsSame = sameColumns(draft.columnRows, beforeRows)
        const changed =
          draft.name !== before.name ||
          draft.unique !== before.unique ||
          String(draft.type).toUpperCase() !== String(before.type).toUpperCase() ||
          (draft.comment || '') !== (before.comment || '') ||
          !columnsSame
        if (changed) {
          // 主键不能当普通索引改，只提示不动
          if (before.primary) {
            list.push({
              op: 'modify',
              name: 'PRIMARY',
              originalName: 'PRIMARY',
              columns: parsed,
              unique: true,
              type: draft.type,
              comment: draft.comment,
            })
          } else {
            list.push({
              op: 'modify',
              name: draft.name.trim() || before.name,
              originalName: before.name,
              columns: parsed,
              unique: draft.unique,
              type: draft.type,
              comment: draft.comment,
            })
          }
        }
      }
    } else if (draft.name.trim()) {
      // 3) 新增
      const parsed = toChangeColumns(draft.columnRows)
      if (parsed.length) {
        list.push({
          op: 'add',
          name: draft.name.trim(),
          columns: parsed,
          unique: draft.unique,
          type: draft.type,
          comment: draft.comment,
        })
      }
    }
    return list
  }, [indexes, draft, drops])

  /** 变更集一改就重新算预览 SQL */
  useEffect(() => {
    let cancelled = false
    if (!changes.length) {
      setPreview([])
      return
    }
    api
      .applyIndexes(connectionId, database, table, changes, { dryRun: true, schema })
      .then((result) => {
        if (!cancelled) setPreview(result.statements ?? [])
      })
      .catch((err) => {
        if (!cancelled) setPreview([`-- ${(err as Error).message}`])
      })
    return () => {
      cancelled = true
    }
  }, [changes, connectionId, database, schema, table])

  const save = async () => {
    if (!changes.length) {
      toast.ok('没有修改')
      onClose()
      return
    }
    setSaving(true)
    try {
      const result = await api.applyIndexes(connectionId, database, table, changes, { schema })
      toast.ok(`已执行 ${result.statements?.length ?? 0} 条语句`)
      onSaved()
      onClose()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const addNew = () => {
    setDraft({
      name: `idx_${Date.now().toString().slice(-6)}`,
      unique: false,
      type: 'BTREE',
      comment: '',
      columnRows: [emptyRow(columns[0]?.name || '')],
    })
  }

  const dropCurrent = () => {
    if (!draft?.original) return
    setDrops((prev) => [...new Set([...prev, draft.original!])])
    const rest = (indexes ?? []).filter(
      (index) => index.name !== draft.original && !drops.includes(index.name),
    )
    if (rest.length) setDraft(toDraft(rest[0]))
    else setDraft({ name: '', unique: false, type: 'BTREE', comment: '', columnRows: [emptyRow()] })
  }

  const visible = (indexes ?? []).filter((index) => !drops.includes(index.name))
  const isPrimary = Boolean(draft?.original && indexes?.find((i) => i.name === draft.original)?.primary)

  return (
    <Modal
      title="索引设计"
      subtitle={`${database}.${table}`}
      onClose={onClose}
      width={860}
      footer={
        <>
          <button className="btn sm" onClick={addNew} data-action="index-add">
            <Icon name="plus" size={12} /> 新建索引
          </button>
          <button className="btn sm" onClick={dropCurrent} disabled={!draft?.original} data-action="index-drop">
            <Icon name="trash" size={12} /> 删除选中
          </button>
          <div style={{ flex: 1 }} />
          <span className="dim" style={{ marginRight: 8 }}>
            {changes.length ? `${changes.length} 处待执行` : '没有修改'}
          </span>
          <button className="btn sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            className="btn sm primary"
            onClick={() => void save()}
            disabled={saving || !changes.length}
            data-action="index-save"
          >
            {saving ? <Icon name="spinner" size={12} className="spin" /> : null}
            执行修改
          </button>
        </>
      }
    >
      {error ? (
        <div className="tool-error">{error}</div>
      ) : loading || !indexes ? (
        <div className="ce-preview dim">正在读取索引…</div>
      ) : (
        <div className="idx-designer">
          <div className="idx-list">
            <div className="idx-list-title">已有索引（{visible.length}）</div>
            {visible.length === 0 ? <div className="tree-empty">没有索引</div> : null}
            {visible.map((index) => (
              <button
                key={index.name}
                className={`idx-list-row ${draft?.original === index.name ? 'active' : ''}`}
                onClick={() => setDraft(toDraft(index))}
                data-index-row={index.name}
              >
                <Icon name={index.primary ? 'lock' : 'schema'} size={12} />
                <span className="idx-name">{index.name}</span>
                {index.unique && !index.primary ? <span className="tree-badge pk">UQ</span> : null}
                <span className="idx-cols">{index.columns.map((c) => c.name).join(', ')}</span>
              </button>
            ))}
            {drops.length ? (
              <div className="idx-drops">待删除：{drops.join(', ')}</div>
            ) : null}
          </div>

          <div className="idx-form">
            <label className="ce-field">
              <span>索引名</span>
              <input
                className="input mono"
                value={draft?.name ?? ''}
                onChange={(event) => setDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))}
                disabled={isPrimary}
                data-index-name
              />
            </label>
            <label className="ce-field">
              <span>索引类型</span>
              <select
                className="input"
                value={draft?.type ?? 'BTREE'}
                onChange={(event) => setDraft((prev) => (prev ? { ...prev, type: event.target.value } : prev))}
                data-index-type
              >
                <option value="BTREE">BTREE</option>
                <option value="HASH">HASH</option>
                <option value="FULLTEXT">FULLTEXT</option>
                <option value="SPATIAL">SPATIAL</option>
              </select>
            </label>
            <div className="ce-field full">
              <span>字段（按顺序排列，可单独设排序顺序和子部分）</span>
              <div className="idx-cols-editor" data-index-columns-editor>
                <table className="idx-cols-table">
                  <thead>
                    <tr>
                      <th>名</th>
                      <th style={{ width: 82 }}>子部分</th>
                      <th style={{ width: 108 }}>排序顺序</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(draft?.columnRows ?? []).map((row, rowIndex) => (
                      <tr
                        key={rowIndex}
                        data-index-col-row={rowIndex}
                        className={selectedRow === rowIndex ? 'active' : ''}
                        onClick={() => setSelectedRow(rowIndex)}
                      >
                        <td>
                          <input
                            className="input mono xs"
                            value={row.name}
                            list="idx-column-options"
                            placeholder="列名"
                            data-index-col-name={rowIndex}
                            onChange={(event) =>
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      columnRows: prev.columnRows.map((item, index) =>
                                        index === rowIndex ? { ...item, name: event.target.value } : item,
                                      ),
                                    }
                                  : prev,
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input mono xs"
                            type="number"
                            min={1}
                            value={row.prefix ?? ''}
                            placeholder="整列"
                            data-index-col-prefix={rowIndex}
                            onChange={(event) => {
                              const raw = event.target.value.trim()
                              const prefix = raw === '' ? null : Math.max(1, Number(raw) || 1)
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      columnRows: prev.columnRows.map((item, index) =>
                                        index === rowIndex ? { ...item, prefix } : item,
                                      ),
                                    }
                                  : prev,
                              )
                            }}
                          />
                        </td>
                        <td>
                          <select
                            className="input xs"
                            value={row.desc ? 'DESC' : 'ASC'}
                            data-index-col-order={rowIndex}
                            onChange={(event) =>
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      columnRows: prev.columnRows.map((item, index) =>
                                        index === rowIndex
                                          ? { ...item, desc: event.target.value === 'DESC' }
                                          : item,
                                      ),
                                    }
                                  : prev,
                              )
                            }
                          >
                            <option value="ASC">ASC</option>
                            <option value="DESC">DESC</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <datalist id="idx-column-options">
                  {columns.map((column) => (
                    <option key={column.name} value={column.name} />
                  ))}
                </datalist>
                <div className="idx-cols-actions">
                  <button
                    className="btn xs col-action"
                    title="把选中的字段往上挪一位"
                    data-index-col-up
                    onClick={() =>
                      setDraft((prev) => {
                        if (!prev) return prev
                        const active = prev.columnRows.findIndex((_, index) => index === selectedRow)
                        if (active <= 0) return prev
                        const next = [...prev.columnRows]
                        ;[next[active - 1], next[active]] = [next[active], next[active - 1]]
                        setSelectedRow(active - 1)
                        return { ...prev, columnRows: next }
                      })
                    }
                  >
                    ↑ 上移
                  </button>
                  <button
                    className="btn xs col-action"
                    title="把选中的字段往下挪一位"
                    data-index-col-down
                    onClick={() =>
                      setDraft((prev) => {
                        if (!prev) return prev
                        const active = selectedRow
                        if (active < 0 || active >= prev.columnRows.length - 1) return prev
                        const next = [...prev.columnRows]
                        ;[next[active + 1], next[active]] = [next[active], next[active + 1]]
                        setSelectedRow(active + 1)
                        return { ...prev, columnRows: next }
                      })
                    }
                  >
                    ↓ 下移
                  </button>
                  <button
                    className="btn xs col-action"
                    title="在末尾添加一个字段"
                    data-index-col-add
                    onClick={() =>
                      setDraft((prev) => (prev ? { ...prev, columnRows: [...prev.columnRows, emptyRow()] } : prev))
                    }
                  >
                    + 添加字段
                  </button>
                  <button
                    className="btn xs col-action"
                    title="删除选中的字段"
                    data-index-col-remove
                    onClick={() =>
                      setDraft((prev) => {
                        if (!prev || prev.columnRows.length <= 1) return prev
                        const next = prev.columnRows.filter((_, index) => index !== selectedRow)
                        setSelectedRow(Math.max(0, Math.min(selectedRow, next.length - 1)))
                        return { ...prev, columnRows: next }
                      })
                    }
                  >
                    − 删除字段
                  </button>
                  <span className="dim idx-cols-hint">
                    先点一行选中字段
                  </span>
                </div>
              </div>
            </div>
            <label className="ce-field full">
              <span>注释</span>
              <input
                className="input"
                value={draft?.comment ?? ''}
                onChange={(event) => setDraft((prev) => (prev ? { ...prev, comment: event.target.value } : prev))}
                data-index-comment
              />
            </label>
            <label className="ce-check">
              <input
                type="checkbox"
                checked={Boolean(draft?.unique)}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, unique: event.target.checked } : prev))
                }
                data-index-unique
              />
              <span>唯一索引（UNIQUE）</span>
            </label>
            {isPrimary ? (
              <div className="ce-note">
                <Icon name="info" size={12} />
                <span>这是主键索引，名称不能改；改字段相当于重建主键。</span>
              </div>
            ) : null}
            <div className="full">
              <div className="ce-preview-title">将执行的 SQL</div>
              {preview.length ? (
                <pre className="ce-preview" data-index-preview>
                  {preview.join('\n')}
                </pre>
              ) : (
                <div className="ce-preview dim">没有修改</div>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}