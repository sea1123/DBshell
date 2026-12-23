import { useEffect, useState } from 'react'
import type { CharsetInfo, CollationInfo, Connection } from '../types'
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

/** 接口拿不到时兜底的常见排序规则（真实列表以服务端 information_schema 为准） */
const FALLBACK_COLLATIONS: Record<string, string[]> = {
  utf8mb4: ['utf8mb4_general_ci', 'utf8mb4_unicode_ci', 'utf8mb4_0900_ai_ci', 'utf8mb4_bin'],
  utf8: ['utf8_general_ci', 'utf8_unicode_ci', 'utf8_bin'],
  gbk: ['gbk_chinese_ci', 'gbk_bin'],
  gb18030: ['gb18030_chinese_ci', 'gb18030_bin'],
  latin1: ['latin1_swedish_ci', 'latin1_general_ci', 'latin1_general_cs', 'latin1_bin'],
  binary: ['binary'],
}

const FALLBACK_CHARSETS: CharsetInfo[] = CHARSETS.map((name) => ({ name }))
const FALLBACK_CATALOG: CollationInfo[] = Object.entries(FALLBACK_COLLATIONS).flatMap(([charset, names]) =>
  names.map((name) => ({ name, charset, default: false })),
)

export function DatabaseDialog({ mode, conn, database, onClose, onDone }: Props) {
  const toast = useToast()
  const isDrop = mode === 'drop'
  const isMysqlFamily = ['mysql', 'mariadb', 'tidb'].includes(conn.driver)
  const isDameng = conn.driver === 'dameng'
  /** 达梦的 database 层级是模式（schema） */
  const objectNoun = isDameng ? '模式' : '数据库'

  const [name, setName] = useState('')
  const [owner, setOwner] = useState(conn.user || '')
  const [charset, setCharset] = useState('utf8mb4')
  const [collation, setCollation] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [charsetCatalog, setCharsetCatalog] = useState<CharsetInfo[]>(FALLBACK_CHARSETS)
  const [collationCatalog, setCollationCatalog] = useState<CollationInfo[]>(FALLBACK_CATALOG)

  // MySQL 系：服务端实际的字符集与排序规则列表（失败就继续用内置兜底列表）
  useEffect(() => {
    if (isDrop || !isMysqlFamily) return
    let cancelled = false
    api
      .listCollations(conn.id)
      .then((result) => {
        if (cancelled) return
        if (Array.isArray(result.charsets) && result.charsets.length) setCharsetCatalog(result.charsets)
        if (Array.isArray(result.collations) && result.collations.length) setCollationCatalog(result.collations)
      })
      .catch(() => {
        /* 用内置兜底列表 */
      })
    return () => {
      cancelled = true
    }
  }, [conn.id, isDrop, isMysqlFamily])

  const submit = async () => {
    setError(null)
    setBusy(true)
    try {
      if (isDrop) {
        const result = await api.dropDatabase({ connectionId: conn.id, database: database!, confirmName: confirmText })
        toast.ok(`已删除${objectNoun} ${result.database}`)
      } else {
        const trimmed = name.trim()
        if (!trimmed) {
          setError(`请填写${isDameng ? '模式名' : '数据库名'}`)
          setBusy(false)
          return
        }
        const result = await api.createDatabase({
          connectionId: conn.id,
          name: trimmed,
          ...(isDameng
            ? { owner: owner.trim() || undefined }
            : { charset: charset || undefined, collation: collation.trim() || undefined }),
        })
        toast.ok(`已创建${objectNoun} ${result.database}`)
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
  const charsetOptions =
    charset && !charsetCatalog.some((item) => item.name === charset)
      ? [{ name: charset }, ...charsetCatalog]
      : charsetCatalog
  const charsetInfo = charsetCatalog.find((item) => item.name === charset)
  const serverCollations = collationCatalog.filter((item) => item.charset === charset).map((item) => item.name)
  const collationOptions = [
    ...new Set([
      ...(charsetInfo?.defaultCollation ? [charsetInfo.defaultCollation] : []),
      ...(FALLBACK_COLLATIONS[charset] || []),
      ...serverCollations,
      ...(collation ? [collation] : []),
    ]),
  ]
  const defaultCollation =
    charsetInfo?.defaultCollation ||
    collationCatalog.find((item) => item.charset === charset && item.default)?.name ||
    ''

  if (isDrop) {
    return (
      <Modal
        title={`删除${objectNoun}`}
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
          <span>{objectNoun}里的所有表、视图、函数、触发器都会一起删除，且<strong>不可恢复</strong>。</span>
        </div>
        <div className="form-grid">
          <div className="field span-2">
            <label>
              请输入{isDameng ? '模式名' : '库名'} <code>{database}</code> 以确认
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
        {isDameng ? (
          <div className="designer-hint" style={{ marginTop: 10 }}>
            将执行 DROP SCHEMA "{database}" CASCADE；SYS / SYSDBA 等系统模式不允许删除。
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
      title={`新建${objectNoun}`}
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
          <label>{isDameng ? '模式名' : '数据库名'}</label>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={isDameng ? '例如 test' : '例如 shop_prod'}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmit && !busy) void submit()
            }}
          />
        </div>

        {isDameng ? (
          <div className="field span-2">
            <label>所属用户（默认当前登录用户）</label>
            <input
              className="input"
              value={owner}
              onChange={(event) => setOwner(event.target.value)}
              placeholder={conn.user || 'SYSDBA'}
            />
          </div>
        ) : null}

        {isMysqlFamily ? (
          <>
            <div className="field">
              <label>字符集</label>
              <select
                className="input"
                value={charset}
                data-charset-select
                onChange={(event) => {
                  setCharset(event.target.value)
                  setCollation('')
                }}
              >
                {charsetOptions.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>排序规则</label>
              <select
                className="input"
                value={collation}
                onChange={(event) => setCollation(event.target.value)}
                data-collation-select
              >
                <option value="">默认{defaultCollation ? `（${defaultCollation}）` : '（跟随字符集）'}</option>
                {collationOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                    {name === defaultCollation ? '（默认）' : ''}
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : isDameng ? null : (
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
        {isMysqlFamily
          ? `将执行：CREATE DATABASE \`name\` DEFAULT CHARACTER SET ${charset}${collation ? ` COLLATE ${collation}` : ''}`
          : isDameng
            ? `将执行：CREATE SCHEMA "${name.trim() || 'name'}" AUTHORIZATION "${owner.trim() || conn.user || 'SYSDBA'}"`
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
