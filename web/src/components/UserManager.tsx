import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Connection, DbUser, UserGrants, UserPayload, UserSchemaPrivilege } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  conn: Connection
  onClose: () => void
}

type TabKey = 'general' | 'advanced' | 'server' | 'schema' | 'sql'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'general', label: '常规' },
  { key: 'advanced', label: '高级' },
  { key: 'server', label: '服务器权限' },
  { key: 'schema', label: '库级权限' },
  { key: 'sql', label: 'SQL 预览' },
]

const MYSQL_PLUGINS = ['caching_sha2_password', 'mysql_native_password', 'sha256_password']

const PG_ATTRS = ['LOGIN', 'SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS']

/**
 * 新建用户时还没有从后端拿到权限清单，先用这份静态表兜底，
 * 打开已有用户时会用后端返回的全量清单（含 MySQL 8 动态权限）替换。
 */
const FALLBACK_SERVER_PRIVILEGES = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE',
  'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
  'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'EXECUTE',
  'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE',
  'CREATE USER', 'EVENT', 'TRIGGER',
  'RELOAD', 'SHUTDOWN', 'PROCESS', 'FILE', 'SUPER',
  'REPLICATION SLAVE', 'REPLICATION CLIENT', 'SHOW DATABASES',
  'CREATE TABLESPACE', 'GRANT OPTION',
]

const FALLBACK_SCHEMA_PRIVILEGES = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE',
  'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
  'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'EXECUTE',
  'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE',
  'EVENT', 'TRIGGER', 'GRANT OPTION',
]

/**
 * SQL Server / Oracle / 达梦 的「角色 / 系统权限」清单。
 * 新建用户时后端还没返回可授予清单，用这份兜底；
 * 已有用户的清单以 getUserGrants 的 available.server 为准（权限不足时为空，界面会禁用勾选）。
 */
const ORACLE_SERVER_PRIVILEGES = [
  'CONNECT', 'RESOURCE', 'DBA', 'CREATE SESSION', 'CREATE TABLE',
  'CREATE VIEW', 'CREATE PROCEDURE', 'CREATE SEQUENCE', 'CREATE TRIGGER',
]
const MSSQL_SERVER_ROLES = [
  'sysadmin', 'serveradmin', 'securityadmin', 'processadmin', 'setupadmin',
  'bulkadmin', 'diskadmin', 'dbcreator', 'public',
]
const DAMENG_SERVER_PRIVILEGES = [
  'DBA', 'RESOURCE', 'PUBLIC', 'CREATE SESSION', 'CREATE TABLE', 'CREATE VIEW',
  'CREATE PROCEDURE', 'CREATE SEQUENCE', 'CREATE TRIGGER',
]

/** 表单状态（新建和编辑共用） */
interface FormState {
  name: string
  host: string
  plugin: string
  password: string
  confirm: string
  expirePolicy: 'DEFAULT' | 'NEVER' | 'INTERVAL'
  expireDays: number
  locked: boolean
  maxQueries: number
  maxUpdates: number
  maxConnections: number
  maxUserConnections: number
  serverPrivileges: string[]
  schemaPrivileges: UserSchemaPrivilege[]
  roleAttrs: Record<string, boolean>
}

const emptyForm = (isPg: boolean): FormState => ({
  name: '',
  host: isPg ? '%' : 'localhost',
  plugin: '',
  password: '',
  confirm: '',
  expirePolicy: 'DEFAULT',
  expireDays: 90,
  locked: false,
  maxQueries: 0,
  maxUpdates: 0,
  maxConnections: 0,
  maxUserConnections: 0,
  serverPrivileges: isPg ? ['LOGIN'] : [],
  schemaPrivileges: [],
  roleAttrs: isPg ? { LOGIN: true } : {},
})

/** 用户管理：列表 + 分页签编辑器（常规 / 高级 / 服务器权限 / 库级权限 / SQL 预览） */
export function UserManager({ conn, onClose }: Props) {
  const toast = useToast()
  const isPg = conn.driver === 'postgres'
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(conn.driver)
  /** SQL Server / Oracle / 达梦：用「角色 / 系统权限」模型，没有 host / 资源限制 / 库级勾选 */
  const isNative = !isMysql && !isPg
  const isOracle = conn.driver === 'oracle'
  const isMssql = conn.driver === 'mssql'
  const isDameng = conn.driver === 'dameng'
  const nativePrivilegeFallback = isOracle
    ? ORACLE_SERVER_PRIVILEGES
    : isMssql
      ? MSSQL_SERVER_ROLES
      : isDameng
        ? DAMENG_SERVER_PRIVILEGES
        : []
  const tabs = isMysql || isPg ? TABS : TABS.filter((item) => item.key !== 'advanced' && item.key !== 'schema')

  const [users, setUsers] = useState<DbUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** 用户列表是否因为权限不足而降级（Oracle：只能列出用户名） */
  const [listLimited, setListLimited] = useState(false)
  const [listLimitedReason, setListLimitedReason] = useState('')

  /** null = 只看列表；'new' = 新建；其他 = 正在编辑那个用户 */
  const [editing, setEditing] = useState<DbUser | 'new' | null>(null)
  const [tab, setTab] = useState<TabKey>('general')
  const [form, setForm] = useState<FormState>(() => emptyForm(isPg))
  const [grants, setGrants] = useState<UserGrants | null>(null)
  /** 读不到目标用户的权限（不是网络错误）：禁用权限勾选，保存时也不提交权限 */
  const [grantsLimited, setGrantsLimited] = useState(false)
  const [grantsLimitedReason, setGrantsLimitedReason] = useState('')
  const [preview, setPreview] = useState<string[]>([])
  const [confirmDrop, setConfirmDrop] = useState<DbUser | null>(null)
  const [dropText, setDropText] = useState('')
  const [newDb, setNewDb] = useState('')
  /** 密码框是否明文显示（新建/编辑共用） */
  const [showPassword, setShowPassword] = useState(false)

  const patch = (value: Partial<FormState>) => setForm((prev) => ({ ...prev, ...value }))

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await api.listUsers(conn.id)
      setUsers(response.users)
      setListLimited(Boolean(response.permissionLimited))
      setListLimitedReason(response.limitedReason || '')
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }, [conn.id])

  useEffect(() => {
    void load()
  }, [load])

  /** 打开编辑：拉权限详情，把表单填满 */
  const startEdit = useCallback(
    async (user: DbUser) => {
      setEditing(user)
      setShowPassword(false)
      setTab('general')
      setError(null)
      setGrantsLimited(false)
      setGrantsLimitedReason('')
      setForm({
        name: user.name,
        host: user.host,
        plugin: user.plugin || '',
        password: '',
        confirm: '',
        expirePolicy: 'DEFAULT',
        expireDays: 90,
        locked: Boolean(user.locked),
        maxQueries: user.limits?.maxQueries ?? 0,
        maxUpdates: user.limits?.maxUpdates ?? 0,
        maxConnections: user.limits?.maxConnections ?? 0,
        maxUserConnections: user.limits?.maxUserConnections ?? 0,
        serverPrivileges: user.roleAttrs
          ? PG_ATTRS.filter((key) => user.roleAttrs?.[key])
          : [],
        schemaPrivileges: [],
        roleAttrs: user.roleAttrs || {},
      })
      try {
        const detail = await api.getUserGrants(conn.id, user.name, user.host)
        setGrants(detail)
        setGrantsLimited(Boolean(detail.permissionLimited))
        setGrantsLimitedReason(detail.limitedReason || '')
        setForm((prev) => ({
          ...prev,
          serverPrivileges: detail.serverPrivileges,
          schemaPrivileges: detail.schemaPrivileges,
          roleAttrs: detail.roleAttrs || prev.roleAttrs,
        }))
      } catch (err) {
        setGrants(null)
        setError((err as ApiError).message)
      }
    },
    [conn.id],
  )

  const startCreate = () => {
    setEditing('new')
    setShowPassword(false)
    setTab('general')
    setError(null)
    setGrants(null)
    setGrantsLimited(false)
    setGrantsLimitedReason('')
    setPreview([])
    setForm(emptyForm(isPg))
  }

  /** 组装提交给后端的 payload */
  const buildPayload = useCallback((): UserPayload => {
    const original = editing && editing !== 'new' ? editing : null
    return {
      name: form.name.trim(),
      // host / plugin / 资源限制只有 MySQL 系有意义
      host: isMysql ? form.host.trim() || 'localhost' : undefined,
      originalName: original?.name,
      originalHost: isMysql ? original?.host : undefined,
      plugin: isMysql ? form.plugin || undefined : undefined,
      password: form.password || undefined,
      expirePolicy: isMysql ? form.expirePolicy : 'DEFAULT',
      expireDays: form.expireDays,
      locked: form.locked,
      limits: isMysql
        ? {
            maxQueries: form.maxQueries,
            maxUpdates: form.maxUpdates,
            maxConnections: form.maxConnections,
            maxUserConnections: form.maxUserConnections,
          }
        : isPg
          ? { maxConnections: form.maxConnections }
          : undefined,
      // PG 的角色属性塞进 serverPrivileges（后端按属性名处理）
      serverPrivileges: isPg
        ? PG_ATTRS.filter((key) => form.roleAttrs[key])
        : // 权限读不到时不提交权限，避免把空勾选当成「什么都没给」或者误点全选后提交无关权限
          grantsLimited && editing !== 'new'
          ? []
          : // 已有但当前账号不能授予的权限（如 SYSDBA）不重复提交，否则每次保存都会 GRANT 失败
            grants
            ? form.serverPrivileges.filter((item) => grants.available.server.includes(item))
            : form.serverPrivileges,
      schemaPrivileges: isMysql || isPg ? form.schemaPrivileges.filter((entry) => entry.database.trim()) : [],
    }
  }, [editing, form, grants, grantsLimited, isMysql, isPg])

  /** 切到 SQL 预览页时现算一次，保证和保存时完全一致 */
  useEffect(() => {
    if (tab !== 'sql' || !editing) return
    let cancelled = false
    const payload = buildPayload()
    if (!payload.name) {
      setPreview(['-- 先填写用户名'])
      return
    }
    api
      .previewUserSql(conn.id, payload)
      .then((response) => {
        if (!cancelled) setPreview(response.statements)
      })
      .catch((err) => {
        if (!cancelled) setPreview([`-- 生成失败：${(err as ApiError).message}`])
      })
    return () => {
      cancelled = true
    }
  }, [tab, editing, buildPayload, conn.id])

  const submit = async () => {
    const name = form.name.trim()
    if (!name) {
      setError('用户名不能为空')
      setTab('general')
      return
    }
    if (form.password && form.password !== form.confirm) {
      setError('两次输入的密码不一致')
      setTab('general')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const payload = buildPayload()
      if (editing === 'new') {
        await api.createUser(conn.id, payload)
        toast.ok(`已创建用户 ${name}`)
      } else if (editing) {
        await api.updateUser(conn.id, editing.name, payload)
        toast.ok(`已保存 ${name} 的修改`)
      }
      setEditing(null)
      await load()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const submitDrop = async () => {
    if (!confirmDrop || dropText !== confirmDrop.name) return
    setError(null)
    setBusy(true)
    try {
      await api.dropUser(conn.id, confirmDrop.name, {
        host: isPg ? undefined : confirmDrop.host,
        confirmName: dropText,
      })
      toast.ok(`已删除用户 ${confirmDrop.name}`)
      setConfirmDrop(null)
      setDropText('')
      if (editing && editing !== 'new' && editing.name === confirmDrop.name) setEditing(null)
      await load()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  /** 服务器权限勾选：已勾选的排前面，其余按字母序 */
  const serverPrivilegeOptions = useMemo(() => {
    // 有 grants 就以它为准——权限不足时 available.server 是空数组，不能再用通用清单兜底
    const all = grants
      ? grants.available.server
      : isPg
        ? PG_ATTRS
        : isNative
          ? nativePrivilegeFallback
          : FALLBACK_SERVER_PRIVILEGES
    const checked = new Set(form.serverPrivileges)
    const first = [...checked].filter((item) => all.includes(item))
    const rest = all.filter((item) => !checked.has(item))
    // 目标用户已有、但当前账号不能授予的权限（例如 SYSDBA）：显示出来但禁止勾选
    const extra = [...checked].filter((item) => !all.includes(item))
    return [...new Set([...first, ...rest, ...extra])]
  }, [grants, form.serverPrivileges, isPg, isNative, nativePrivilegeFallback])

  /** 当前账号能否授予某一项（null = 还没有权限详情，新建用户时按兜底清单全可勾） */
  const grantableSet = useMemo(() => (grants ? new Set(grants.available.server) : null), [grants])

  const toggleServerPriv = (name: string) => {
    if (isPg) {
      setForm((prev) => ({ ...prev, roleAttrs: { ...prev.roleAttrs, [name]: !prev.roleAttrs[name] } }))
      return
    }
    setForm((prev) => ({
      ...prev,
      serverPrivileges: prev.serverPrivileges.includes(name)
        ? prev.serverPrivileges.filter((item) => item !== name)
        : [...prev.serverPrivileges, name],
    }))
  }

  const isCheckedServerPriv = (name: string) =>
    isPg ? Boolean(form.roleAttrs[name]) : form.serverPrivileges.includes(name)

  const toggleSchemaPriv = (index: number, privilege: string) => {
    setForm((prev) => {
      const next = prev.schemaPrivileges.map((entry, idx) =>
        idx === index
          ? {
              ...entry,
              privileges: entry.privileges.includes(privilege)
                ? entry.privileges.filter((item) => item !== privilege)
                : [...entry.privileges, privilege],
            }
          : entry,
      )
      return { ...prev, schemaPrivileges: next }
    })
  }

  const addSchemaEntry = () => {
    const database = newDb.trim()
    if (!database) return
    if (form.schemaPrivileges.some((entry) => entry.database === database)) {
      setNewDb('')
      return
    }
    setForm((prev) => ({
      ...prev,
      schemaPrivileges: [...prev.schemaPrivileges, { database, table: '', privileges: [] }],
    }))
    setNewDb('')
  }

  const removeSchemaEntry = (index: number) => {
    setForm((prev) => ({ ...prev, schemaPrivileges: prev.schemaPrivileges.filter((_, idx) => idx !== index) }))
  }

  const schemaPrivOptionList =
    grants?.available.schema || (isPg ? ['CONNECT', 'CREATE', 'TEMPORARY'] : FALLBACK_SCHEMA_PRIVILEGES)

  /* ---------------- 列表视图 ---------------- */
  if (!editing) {
    return (
      <Modal
        title="用户管理"
        subtitle={`${conn.name}${isPg ? ' · PostgreSQL 角色' : ''}`}
        onClose={onClose}
        width={980}
        footer={
          <>
            <button className="btn sm" onClick={startCreate} disabled={busy}>
              <Icon name="plus" size={13} />
              新建用户
            </button>
            <button className="btn sm" onClick={() => void load()} disabled={loading || busy}>
              <Icon name="refresh" size={13} />
              刷新
            </button>
            <div style={{ flex: 1 }} />
            <button className="btn sm" onClick={onClose}>
              关闭
            </button>
          </>
        }
      >
        {error ? (
          <div className="test-result err" style={{ marginBottom: 10 }}>
            <Icon name="warning" size={14} />
            <span>{error}</span>
          </div>
        ) : null}

        {listLimited ? (
          <div className="designer-hint" style={{ marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="info" size={13} />
            <span>{listLimitedReason || '当前账号权限不足，只能列出用户名；账号状态与权限编辑不可用。'}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="placeholder" style={{ padding: 28 }}>
            <Icon name="spinner" size={20} className="spin" />
            <div>正在读取用户列表…</div>
          </div>
        ) : (
          <div className="user-table-wrap">
            <table className="user-table">
              <thead>
                <tr>
                  <th>用户</th>
                  {isPg ? null : <th>主机</th>}
                  <th>超级用户</th>
                  <th>有密码</th>
                  <th>每小时查询</th>
                  <th>每小时更新</th>
                  <th>最大连接</th>
                  <th style={{ width: 170 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={`${user.name}@${user.host}`} className="user-row" onDoubleClick={() => void startEdit(user)}>
                    <td className="mono">{user.name}</td>
                    {isPg ? null : <td className="mono">{user.host}</td>}
                    <td>{user.superUser ? <span className="tag-ok">是</span> : <span className="dim">否</span>}</td>
                    <td>{user.hasPassword ? '是' : <span className="dim">无</span>}</td>
                    <td className="mono dim">{user.limits?.maxQueries ?? 0}</td>
                    <td className="mono dim">{user.limits?.maxUpdates ?? 0}</td>
                    <td className="mono dim">{user.limits?.maxUserConnections ?? 0}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn xs" onClick={() => void startEdit(user)} disabled={busy}>
                          编辑
                        </button>
                        <button
                          className="btn xs"
                          onClick={() => void startEdit(user)}
                          disabled={busy}
                          title="编辑权限"
                        >
                          权限
                        </button>
                        <button
                          className="btn xs danger"
                          onClick={() => {
                            setConfirmDrop(user)
                            setDropText('')
                          }}
                          disabled={busy}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="dim" style={{ textAlign: 'center', padding: 16 }}>
                      没有读到用户（可能需要更高的权限）
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}

        {confirmDrop ? (
          <div className="user-editor danger">
            <div className="user-editor-title">
              <Icon name="warning" size={13} />
              删除用户 <strong className="mono">{confirmDrop.name}{isMysql ? `@${confirmDrop.host}` : ''}</strong>
            </div>
            <div className="form-grid">
              <div className="field span-2">
                <label>
                  请输入完整用户名 <code>{confirmDrop.name}</code> 以确认
                </label>
                <input className="input" value={dropText} onChange={(event) => setDropText(event.target.value)} autoFocus />
              </div>
            </div>
            <div className="user-editor-actions">
              <button className="btn sm" onClick={() => setConfirmDrop(null)} disabled={busy}>
                取消
              </button>
              <button className="btn danger sm" onClick={submitDrop} disabled={busy || dropText !== confirmDrop.name}>
                确定删除
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    )
  }

  /* ---------------- 编辑视图 ---------------- */
  const isNew = editing === 'new'
  return (
    <Modal
      title={isNew ? '新建用户' : `编辑用户 ${form.name}${isMysql ? `@${form.host}` : ''}`}
      subtitle={conn.name}
      onClose={() => setEditing(null)}
      width={980}
      footer={
        <>
          <button className="btn sm" onClick={() => setEditing(null)} disabled={busy}>
            取消
          </button>
          <div style={{ flex: 1 }} />
          <span className="dim" style={{ fontSize: 11.5, marginRight: 4 }}>
            {isPg ? 'PostgreSQL 角色' : isMysql ? 'MySQL 账号' : '数据库用户'}
          </span>
          <button className="btn primary sm" onClick={submit} disabled={busy} data-action="save-user">
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="check" size={13} />}
            {isNew ? '创建' : '保存'}
          </button>
        </>
      }
    >
      <div className="user-tabs">
        {tabs.map((item) => (
          <button
            key={item.key}
            className={`user-tab ${tab === item.key ? 'active' : ''}`}
            onClick={() => setTab(item.key)}
            data-tab={item.key}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="test-result err" style={{ marginBottom: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      {/* 固定高度的内容区：切换页签时弹窗不再忽高忽低，内容多了在框内滚动 */}
      <div className="user-tab-body">
      {tab === 'general' ? (
        <div className="form-grid user-form">
          <div className="field">
            <label>用户名</label>
            <input className="input" value={form.name} onChange={(event) => patch({ name: event.target.value })} autoFocus />
          </div>
          {isMysql ? (
            <div className="field">
              <label>主机</label>
              <input className="input" value={form.host} onChange={(event) => patch({ host: event.target.value })} />
            </div>
          ) : null}
          {isMysql ? (
            <div className="field">
              <label>加密插件</label>
              <select className="input" value={form.plugin} onChange={(event) => patch({ plugin: event.target.value })}>
                <option value="">（不修改）</option>
                {MYSQL_PLUGINS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="field">
            <label>密码{isNew ? '' : '（留空则不修改）'}</label>
            <div className="password-field">
              <input
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={form.password}
                onChange={(event) => patch({ password: event.target.value })}
                autoComplete="new-password"
              />
              <button
                type="button"
                className="mini-btn password-toggle"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                title={showPassword ? '隐藏密码' : '显示密码'}
                data-action="toggle-password"
              >
                <Icon name={showPassword ? 'eye-off' : 'eye'} size={14} />
              </button>
            </div>
          </div>
          <div className="field">
            <label>确认密码</label>
            <div className="password-field">
              <input
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={form.confirm}
                onChange={(event) => patch({ confirm: event.target.value })}
                autoComplete="new-password"
              />
            </div>
          </div>
          {isMysql ? (
            <div className="field">
              <label>密码过期策略</label>
              <select
                className="input"
                value={form.expirePolicy}
                onChange={(event) => patch({ expirePolicy: event.target.value as FormState['expirePolicy'] })}
              >
                <option value="DEFAULT">DEFAULT（跟随全局设置）</option>
                <option value="NEVER">NEVER（永不过期）</option>
                <option value="INTERVAL">按天数过期</option>
              </select>
            </div>
          ) : null}
          {isMysql && form.expirePolicy === 'INTERVAL' ? (
            <div className="field">
              <label>有效天数</label>
              <input
                className="input"
                type="number"
                min={1}
                value={form.expireDays}
                onChange={(event) => patch({ expireDays: Number(event.target.value) })}
              />
            </div>
          ) : null}
          {isPg ? null : (
            <div className="field span-2">
              <label className="checkbox">
                <input type="checkbox" checked={form.locked} onChange={(event) => patch({ locked: event.target.checked })} />
                锁定账号（ACCOUNT LOCK，锁定后无法登录）
              </label>
            </div>
          )}
          {form.password && form.confirm && form.password !== form.confirm ? (
            <div className="span-full test-result err">
              <Icon name="warning" size={13} />
              <span>两次输入的密码不一致</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'advanced' && isMysql ? (
        <div className="form-grid user-form">
          <div className="field">
            <label>每小时查询数 MAX_QUERIES_PER_HOUR（0=不限制）</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.maxQueries}
              onChange={(event) => patch({ maxQueries: Number(event.target.value) })}
              disabled={isPg}
            />
          </div>
          <div className="field">
            <label>每小时更新数 MAX_UPDATES_PER_HOUR（0=不限制）</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.maxUpdates}
              onChange={(event) => patch({ maxUpdates: Number(event.target.value) })}
              disabled={isPg}
            />
          </div>
          <div className="field">
            <label>每小时连接数 MAX_CONNECTIONS_PER_HOUR（0=不限制）</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.maxConnections}
              onChange={(event) => patch({ maxConnections: Number(event.target.value) })}
              disabled={isPg}
            />
          </div>
          <div className="field">
            <label>{isPg ? '最大连接数 CONNECTION LIMIT（-1=不限制）' : '最大用户连接数 MAX_USER_CONNECTIONS（0=不限制）'}</label>
            <input
              className="input"
              type="number"
              min={isPg ? -1 : 0}
              value={form.maxUserConnections}
              onChange={(event) => patch({ maxUserConnections: Number(event.target.value) })}
            />
          </div>
          <div className="span-full designer-hint">
            这些是服务器端资源限制，超过阈值时新连接/查询会被拒绝。填 0（PG 填 -1）表示不做限制。
          </div>
        </div>
      ) : null}

      {tab === 'server' ? (
        grantsLimited ? (
          <div className="placeholder" style={{ padding: 24 }}>
            <Icon name="info" size={18} />
            <div style={{ marginTop: 8 }}>当前账号无法读取该用户的权限</div>
            <div className="dim" style={{ fontSize: 11.5, marginTop: 6 }}>
              {grantsLimitedReason || '需要 DBA 或 SELECT ANY DICTIONARY 权限。'}
            </div>
            <div className="dim" style={{ fontSize: 11.5, marginTop: 6 }}>
              仍然可以修改密码、锁定状态等账号属性；保存时不会改动权限。
            </div>
          </div>
        ) : (
          <div>
            <div className="user-priv-head">
              <span>
                {isNative ? '角色 / 系统权限' : isPg ? '角色属性' : '服务器级权限（*.*）'} · 已选{' '}
                {isPg ? Object.values(form.roleAttrs).filter(Boolean).length : form.serverPrivileges.length} 项
              </span>
              {!isPg ? (
                <>
                  <button
                    className="btn xs"
                    onClick={() =>
                      patch({
                        serverPrivileges: [...(grants?.available.server ?? nativePrivilegeFallback)],
                      })
                    }
                  >
                    全选
                  </button>
                  <button className="btn xs" onClick={() => patch({ serverPrivileges: [] })}>
                    清空
                  </button>
                </>
              ) : null}
            </div>
            <div className="priv-grid">
              {(isPg ? PG_ATTRS : serverPrivilegeOptions).map((name) => {
                const locked = grantableSet ? !grantableSet.has(name) : false
                return (
                  <label className="checkbox" key={name} title={locked ? '当前账号不能授予该权限，仅显示已有状态' : undefined}>
                    <input
                      type="checkbox"
                      checked={isCheckedServerPriv(name)}
                      onChange={() => toggleServerPriv(name)}
                      disabled={locked}
                    />
                    <span className="mono">{name}</span>
                  </label>
                )
              })}
            </div>
            <div className="designer-hint" style={{ marginTop: 10 }}>
              {isPg
                ? 'PostgreSQL 没有全局权限位，这里对应角色属性；库级权限请在「库级权限」页签里配置。'
                : isNative
                  ? '保存时按勾选追加 GRANT / 角色（不会自动撤销已有权限）。灰色项是目标用户已有、但当前账号无权授予的权限，保存时不会重复提交。'
                  : '保存时会先 REVOKE ALL，再按勾选重新 GRANT。GRANT OPTION 允许该用户把权限转授给别人。'}
            </div>
          </div>
        )
      ) : null}

      {tab === 'schema' && (isMysql || isPg) ? (
        <div>
          <div className="user-priv-head">
            <span>
              库级权限 · {form.schemaPrivileges.length} 个库
            </span>
            <input
              className="input"
              style={{ width: 160 }}
              placeholder="输入库名后回车添加"
              value={newDb}
              onChange={(event) => setNewDb(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addSchemaEntry()
              }}
              list="dbshell-schema-names"
            />
            <datalist id="dbshell-schema-names">
              {(grants?.schemaPrivileges || []).map((entry) => (
                <option key={entry.database} value={entry.database} />
              ))}
            </datalist>
            <button className="btn xs" onClick={addSchemaEntry}>
              添加
            </button>
          </div>

          {form.schemaPrivileges.length === 0 ? (
            <div className="placeholder" style={{ padding: 20 }}>
              <div>还没有为这个用户单独授权任何库</div>
              <div className="dim" style={{ fontSize: 11.5 }}>
                服务器级权限已经覆盖所有库；只有要「只给某几个库」时才需要在这里配置
              </div>
            </div>
          ) : (
            <div className="user-table-wrap" style={{ maxHeight: 300 }}>
              <table className="user-table">
                <thead>
                  <tr>
                    <th style={{ minWidth: 140 }}>数据库</th>
                    {schemaPrivOptionList.map((privilege) => (
                      <th key={privilege} className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                        {privilege}
                      </th>
                    ))}
                    <th style={{ width: 60 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {form.schemaPrivileges.map((entry, index) => (
                    <tr key={`${entry.database}-${index}`}>
                      <td className="mono">{entry.database}</td>
                      {schemaPrivOptionList.map((privilege) => (
                        <td key={privilege} style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={entry.privileges.includes(privilege)}
                            onChange={() => toggleSchemaPriv(index, privilege)}
                          />
                        </td>
                      ))}
                      <td>
                        <button className="btn xs danger" onClick={() => removeSchemaEntry(index)}>
                          移除
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="designer-hint" style={{ marginTop: 10 }}>
            保存时会对每个库先 REVOKE 再按勾选 GRANT；移除此行不会收回历史上已授予的权限。
          </div>
        </div>
      ) : null}

      {tab === 'sql' ? (
        <div>
          <div className="user-priv-head">
            <span>将要执行的 SQL（只预览，不会执行）</span>
          </div>
          <pre className="sql-preview">{preview.join(';\n')} ;</pre>
        </div>
      ) : null}
      </div>
    </Modal>
  )
}
