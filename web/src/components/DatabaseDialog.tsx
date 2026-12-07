import { useState } from 'react'
import type { Connection } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  mode: 'create' | 'drop'
  conn: Connection
  /** 删除时必填：目标数据库 */
  database?: string
  onClose: () => void
  onDone: () => void
}

const CHARSETS = ['utf8mb4', 'utf8', 'gbk', 'gb18030', 'latin1', 'binary']

export function DatabaseDialog({ mode, conn, database, onClose, onDone }: Props) {
  const toast = useToast()
  const isDrop = mode === 'drop'

  const [name, setName] = useState('')
  const [charset, setCharset] = useState('utf8mb4')
  const [collation, setCollation] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setError(null)
    setBusy(true)
    try {
      if (isDrop) {
        const result = await api.dropDatabase({ connectionId: conn.id, database: database!, confirmName: confirmText })
        toast.ok(`已删除数据库 ${result.database}`)
      } else {
        const trimmed = name.trim()
        if (!trimmed) {
          setError('请填写数据库名')
          setBusy(false)
          return
        }
        const result = await api.createDatabase({
          connectionId: conn.id,
          name: trimmed,
          charset: charset || undefined,
          collation: collation.trim() || undefined,
        })
        toast.ok(`已创建数据库 ${result.database}`)
      }
      onDone()
      onClose()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const canSubmit = isDrop ? confirmText === database : name.trim().length > 0

  if (isDrop) {
    return (
      <Modal
        title="删除数据库"
        subtitle={database}
        onClose={onClose}
        width={520}
        footer={
          <>
            <div style={{ flex: 1 }} />
            <button className="btn sm" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button className="btn danger sm" onClick={submit} disabled={busy || !canSubmit}>
              {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="trash" size={13} />}
              确定删除
            </button>
          </>
        }
      >
        <div className="notice-bar danger" style={{ marginBottom: 12, borderRadius: 7, border: '1px solid #f2cbc7' }}>
          <Icon name="warning" size={13} />
          <span>数据库里的所有表、视图、函数、触发器都会一起删除，且<strong>不可恢复</strong>。</span>
        </div>
        <div className="form-grid">
          <div className="field span-2">
            <label>
              请输入库名 <code>{database}</code> 以确认
            </label>
            <input
              className="input"
              value={confirmText}
              onChange={(event) => setConfirmText(event.target.value)}
              placeholder={database}
              autoFocus
            />
          </div>
        </div>
        {conn.driver === 'postgres' ? (
          <div className="designer-hint" style={{ marginTop: 10 }}>
            PostgreSQL 不能删除当前连接所在的库；如果刚删的表还在别的会话里被占用，可能提示「有活动连接」。
          </div>
        ) : null}
        {error ? (
          <div className="test-result err" style={{ marginTop: 10 }}>
            <Icon name="warning" size={14} />
            <span>{error}</span>
          </div>
        ) : null}
      </Modal>
    )
  }

  return (
    <Modal
      title="新建数据库"
      subtitle={conn.name}
      onClose={onClose}
      width={520}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary sm" onClick={submit} disabled={busy || !canSubmit}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="plus" size={13} />}
            创建
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field span-2">
          <label>数据库名</label>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如 shop_prod"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmit && !busy) void submit()
            }}
          />
        </div>

        {conn.driver === 'mysql' ? (
          <>
            <div className="field">
              <label>字符集</label>
              <select className="input" value={charset} onChange={(event) => setCharset(event.target.value)}>
                {CHARSETS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>排序规则（可空）</label>
              <input
                className="input"
                value={collation}
                onChange={(event) => setCollation(event.target.value)}
                placeholder="如 utf8mb4_general_ci"
              />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label>编码（可空）</label>
              <input
                className="input"
                value={charset === 'utf8mb4' ? 'UTF8' : charset}
                onChange={(event) => setCharset(event.target.value)}
                placeholder="UTF8"
              />
            </div>
            <div className="field">
              <label>Collation（可空）</label>
              <input
                className="input"
                value={collation}
                onChange={(event) => setCollation(event.target.value)}
                placeholder="如 zh_CN.UTF-8"
              />
            </div>
          </>
        )}
      </div>

      <div className="designer-hint" style={{ marginTop: 12 }}>
        {conn.driver === 'mysql'
          ? `将执行：CREATE DATABASE \`name\` DEFAULT CHARACTER SET ${charset}${collation ? ` COLLATE ${collation}` : ''}`
          : '将执行：CREATE DATABASE "name"（留空则用服务器默认编码）'}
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