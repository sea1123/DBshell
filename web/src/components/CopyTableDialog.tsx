import { useState } from 'react'
import type { Connection } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  conn: Connection
  database: string
  schema?: string
  table: string
  onClose: () => void
  onDone: () => void
}

export function CopyTableDialog({ conn, database, schema, table, onClose, onDone }: Props) {
  const toast = useToast()
  const [newTable, setNewTable] = useState(`${table}_copy`)
  const [withData, setWithData] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    const name = newTable.trim()
    if (!name) {
      setError('请填写新表名')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const result = await api.copyTable(conn.id, database, { schema, table, newTable: name, withData })
      toast.ok(`已复制为 ${name}${withData ? '（含数据）' : '（仅结构）'}，共 ${result.statements.length} 条语句`)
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
      title="复制表"
      subtitle={`${table} → 新表 · ${database}`}
      onClose={onClose}
      width={520}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary sm" onClick={submit} disabled={busy}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="copy" size={13} />}
            复制
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field span-2">
          <label>新表名</label>
          <input className="input" value={newTable} onChange={(event) => setNewTable(event.target.value)} autoFocus />
        </div>
        <div className="span-full">
          <label className="checkbox">
            <input type="checkbox" checked={withData} onChange={(event) => setWithData(event.target.checked)} />
            同时复制数据（不勾选则只复制表结构、索引与注释）
          </label>
        </div>
      </div>

      <div className="designer-hint" style={{ marginTop: 12 }}>
        {conn.driver === 'postgres'
          ? 'PostgreSQL 用 CREATE TABLE … (LIKE … INCLUDING ALL)，索引与约束会一起带过去。'
          : 'MySQL 用 CREATE TABLE … LIKE，结构/索引/注释都会复制；勾选数据时再执行一次 INSERT … SELECT。'}
      </div>

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  )
}