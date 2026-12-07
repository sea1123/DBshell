import { useRef, useState } from 'react'
import type { Connection } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  conn: Connection
  database?: string
  onClose: () => void
  onDone: () => void
}

interface Failure {
  index: number
  sql?: string
  error?: { message: string; code?: string }
}

/**
 * 整库导入：选一个 .sql 脚本，逐条执行。
 * 脚本里如果自带 CREATE DATABASE / USE，可以不选库直接跑（MySQL）。
 */
export function ImportDatabaseDialog({ conn, database, onClose, onDone }: Props) {
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [fileName, setFileName] = useState('')
  const [content, setContent] = useState('')
  const [targetDb, setTargetDb] = useState(database || '')
  const [stopOnError, setStopOnError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    total: number
    succeeded: number
    failed: number
    stoppedEarly: boolean
    failures: Failure[]
  } | null>(null)

  const pickFile = async (file?: File | null) => {
    if (!file) return
    setError(null)
    setResult(null)
    if (file.size > 50 * 1024 * 1024) {
      setError('文件超过 50MB，请拆分后再导入')
      return
    }
    const text = await file.text()
    setFileName(file.name)
    setContent(text)
  }

  const submit = async () => {
    if (!content.trim()) {
      setError('请先选择 .sql 文件')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const response = await api.importDatabase(conn.id, {
        database: targetDb || undefined,
        content,
        stopOnError,
      })
      setResult(response)
      if (response.failed === 0) {
        toast.ok(`导入完成：${response.succeeded} 条语句全部执行成功`)
        onDone()
      } else {
        toast.err(`导入完成：${response.succeeded} 成功 / ${response.failed} 失败`)
        onDone()
      }
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="导入数据库"
      subtitle={`${conn.name}${targetDb ? ` · ${targetDb}` : ''}`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            {result ? '关闭' : '取消'}
          </button>
          <button className="btn primary sm" onClick={submit} disabled={busy || !content.trim()}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
            开始导入
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field span-2">
          <label>SQL 脚本（.sql）</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" value={fileName} readOnly placeholder="还没选择文件" style={{ flex: 1 }} />
            <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={busy}>
              选择文件
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".sql,text/plain"
              style={{ display: 'none' }}
              onChange={(event) => {
                void pickFile(event.target.files?.[0])
                event.target.value = ''
              }}
            />
          </div>
        </div>

        <div className="field span-2">
          <label>目标数据库（脚本自带 CREATE DATABASE / USE 时可留空）</label>
          <input
            className="input"
            value={targetDb}
            onChange={(event) => setTargetDb(event.target.value)}
            placeholder="例如 shop_prod"
          />
        </div>

        <div className="span-full">
          <label className="checkbox">
            <input type="checkbox" checked={stopOnError} onChange={(event) => setStopOnError(event.target.checked)} />
            遇到错误立即停止（默认继续执行后面的语句，失败项会列在下面）
          </label>
        </div>
      </div>

      <div className="designer-hint" style={{ marginTop: 12 }}>
        脚本按语句逐条执行，支持 <code>DELIMITER</code>、注释、存储过程/触发器定义。
        {conn.driver === 'postgres' ? ' PostgreSQL 需要目标库已存在，脚本里的 CREATE DATABASE 不会生效。' : ''}
      </div>

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      {result ? (
        <div style={{ marginTop: 12 }}>
          <div className={`notice-bar ${result.failed ? 'danger' : 'ok'}`} style={{ borderRadius: 7, border: '1px solid #e4e9f2' }}>
            <Icon name={result.failed ? 'warning' : 'check'} size={13} />
            <span>
              共 {result.total} 条语句：成功 {result.succeeded}，失败 {result.failed}
              {result.stoppedEarly ? '（遇错已停止）' : ''}
            </span>
          </div>
          {result.failed ? (
            <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 8 }}>
              {result.failures.map((failure) => (
                <div className="msg-card error" key={failure.index} style={{ marginBottom: 8 }}>
                  <div className="msg-head">
                    <Icon name="warning" size={13} />
                    <span>
                      第 {failure.index + 1} 条
                      {failure.error?.code ? <span className="idx">{failure.error.code}</span> : null}
                    </span>
                  </div>
                  <div className="msg-body">{failure.error?.message}</div>
                  {failure.sql ? <pre className="msg-sql">{failure.sql}</pre> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}