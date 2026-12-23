import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { SavedQuery } from '../types'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { useToast } from './Toast'

function formatTime(ms: number) {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 保存当前查询：输入名称；同名已存在时明确提示并改为「覆盖保存」 */
export function SaveQueryDialog({
  sql,
  onClose,
  onSaved,
}: {
  sql: string
  onClose: () => void
  onSaved: (query: SavedQuery) => void
}) {
  const [name, setName] = useState('')
  const [queries, setQueries] = useState<SavedQuery[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    api
      .listSavedQueries()
      .then((result) => {
        if (alive) setQueries(result.queries)
      })
      .catch((err) => {
        if (alive) setError((err as Error).message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const trimmed = name.trim()
  const existing = useMemo(() => queries.find((item) => item.name === trimmed), [queries, trimmed])

  const submit = async () => {
    if (!trimmed || saving) return
    if (!sql.trim()) {
      setError('当前查询没有 SQL 内容')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await api.saveSavedQuery({ name: trimmed, sql, overwrite: Boolean(existing) })
      onSaved(result.query)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="保存查询"
      subtitle="保存到本机数据目录，之后可在「已保存查询」里查看和载入"
      size="md"
      onClose={saving ? () => undefined : onClose}
      closeOnOverlay={!saving}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            className="btn sm primary"
            onClick={() => void submit()}
            disabled={!trimmed || saving}
            title={!trimmed ? '请先填写查询名称' : existing ? '用当前 SQL 覆盖同名查询' : '保存当前 SQL'}
            data-action="save-query-confirm"
          >
            {saving ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="save" size={13} />}
            {existing ? '覆盖保存' : '保存'}
          </button>
        </>
      }
    >
      <div className="saved-query-form">
        <label className="saved-query-label" htmlFor="saved-query-name">
          查询名称
        </label>
        <input
          id="saved-query-name"
          className="input"
          autoFocus
          value={name}
          maxLength={100}
          placeholder="例如：查询今日体检记录"
          disabled={saving}
          data-action="save-query-name"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void submit()
            }
          }}
        />
        {existing ? (
          <div className="saved-query-note warn" data-saved-query-overwrite>
            <Icon name="warning" size={13} />
            <span>已存在同名查询「{existing.name}」，保存后会覆盖原内容（更新保存时间）。</span>
          </div>
        ) : null}
        {loading ? <div className="saved-query-hint">正在读取已保存查询…</div> : null}
        {error ? (
          <div className="saved-query-note error" role="alert">
            <Icon name="warning" size={13} />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="saved-query-label">当前 SQL</div>
        <pre className="saved-query-sql">{sql.trim() ? sql : '（空）'}</pre>
      </div>
    </Modal>
  )
}

/** 已保存查询列表：搜索、查看、载入、删除 */
export function SavedQueriesDialog({
  onClose,
  onLoad,
}: {
  onClose: () => void
  onLoad: (query: SavedQuery) => void
}) {
  const toast = useToast()
  const [queries, setQueries] = useState<SavedQuery[]>([])
  const [loading, setLoading] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await api.listSavedQueries()
      setQueries(result.queries)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const text = keyword.trim().toLowerCase()
    if (!text) return queries
    return queries.filter(
      (item) => item.name.toLowerCase().includes(text) || item.sql.toLowerCase().includes(text),
    )
  }, [queries, keyword])

  const remove = async (query: SavedQuery) => {
    if (!window.confirm(`确定删除已保存查询「${query.name}」吗？`)) return
    try {
      await api.deleteSavedQuery(query.id)
      setQueries((prev) => prev.filter((item) => item.id !== query.id))
      toast.ok(`已删除已保存查询「${query.name}」`)
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  return (
    <Modal
      title="已保存查询"
      subtitle="选择一个查询载入当前 SQL 编辑器，也可以删除不再需要的查询"
      width={760}
      onClose={onClose}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="saved-queries-dialog">
        <div className="saved-queries-toolbar">
          <input
            className="input"
            autoFocus
            value={keyword}
            placeholder="搜索查询名称或 SQL 内容"
            data-action="saved-query-search"
            onChange={(event) => setKeyword(event.target.value)}
          />
          <span className="dim">
            {filtered.length} / {queries.length} 条
          </span>
          <button
            className="btn sm"
            onClick={() => void load()}
            disabled={loading}
            title="重新读取已保存查询"
            data-action="refresh-saved-queries"
          >
            <Icon name="refresh" size={12} />
            刷新
          </button>
        </div>

        {error ? (
          <div className="saved-query-note error" role="alert">
            <Icon name="warning" size={13} />
            <span>{error}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="saved-queries-empty">
            <Icon name="spinner" size={18} className="spin" />
            <span>正在读取已保存查询…</span>
          </div>
        ) : !queries.length ? (
          <div className="saved-queries-empty">
            <Icon name="save" size={20} />
            <span>还没有保存的查询。在查询页写好 SQL 后点「保存查询」存起来。</span>
          </div>
        ) : !filtered.length ? (
          <div className="saved-queries-empty">
            <Icon name="search" size={18} />
            <span>没有匹配「{keyword.trim()}」的已保存查询</span>
          </div>
        ) : (
          <div className="saved-query-list">
            {filtered.map((query) => (
              <div className="saved-query-item" key={query.id} data-saved-query-id={query.id}>
                <div className="saved-query-main">
                  <div className="saved-query-name">{query.name}</div>
                  <pre className="saved-query-preview">{query.sql}</pre>
                  <div className="saved-query-meta">
                    更新于 {formatTime(query.updatedAt)} · {query.sql.split(/\r?\n/).length} 行
                  </div>
                </div>
                <div className="saved-query-actions">
                  <button
                    className="btn sm primary"
                    onClick={() => onLoad(query)}
                    title="把这条 SQL 载入当前查询编辑器"
                    data-action="load-saved-query"
                  >
                    载入
                  </button>
                  <button
                    className="btn sm danger"
                    onClick={() => void remove(query)}
                    title="删除这条已保存查询"
                    data-action="delete-saved-query"
                  >
                    <Icon name="trash" size={12} />
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
