import { useState } from 'react'
import type { Connection, ConnectionInput, DriverId, DriverMeta, TestResult } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  mode: 'create' | 'edit'
  initial?: Connection | null
  drivers: DriverMeta[]
  defaultDriver?: DriverId
  onClose: () => void
  onSaved: (conn: Connection, mode: 'create' | 'edit') => void
}

interface FormState {
  name: string
  driver: DriverId
  host: string
  port: string
  user: string
  password: string
  database: string
  ssl: boolean
  sshEnabled: boolean
  sshHost: string
  sshPort: string
  sshUser: string
  sshPassword: string
  sshKeyPath: string
  sshPassphrase: string
}

const emptyForm = (driver: DriverId): FormState => ({
  name: '',
  driver,
  host: '127.0.0.1',
  port: driver === 'postgres' ? '5432' : '3306',
  user: driver === 'postgres' ? 'postgres' : 'root',
  password: '',
  database: '',
  ssl: false,
  sshEnabled: false,
  sshHost: '',
  sshPort: '22',
  sshUser: '',
  sshPassword: '',
  sshKeyPath: '',
  sshPassphrase: '',
})

export function ConnectionDialog({ mode, initial, drivers, defaultDriver = 'mysql', onClose, onSaved }: Props) {
  const toast = useToast()
  const [form, setForm] = useState<FormState>(() =>
    initial
      ? {
          name: initial.name,
          driver: initial.driver,
          host: initial.host,
          port: String(initial.port),
          user: initial.user,
          password: '',
          database: initial.database || '',
          ssl: initial.ssl,
          sshEnabled: Boolean(initial.ssh?.enabled),
          sshHost: initial.ssh?.host || '',
          sshPort: String(initial.ssh?.port || 22),
          sshUser: initial.ssh?.user || '',
          sshPassword: '',
          sshKeyPath: initial.ssh?.keyPath || '',
          sshPassphrase: '',
        }
      : emptyForm(defaultDriver),
  )
  const [showPassword, setShowPassword] = useState(false)
  const [showSshPassword, setShowSshPassword] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
    setTestResult(null)
  }

  const changeDriver = (driver: DriverId) => {
    setForm((prev) => {
      const knownDefaults = ['3306', '5432']
      const nextPort = knownDefaults.includes(prev.port) ? (driver === 'postgres' ? '5432' : '3306') : prev.port
      const nextUser = prev.user === '' || prev.user === 'root' || prev.user === 'postgres'
        ? (driver === 'postgres' ? 'postgres' : 'root')
        : prev.user
      return { ...prev, driver, port: nextPort, user: nextUser }
    })
    setTestResult(null)
  }

  const buildPayload = (): ConnectionInput & { linkId?: string } => {
    const payload: ConnectionInput & { linkId?: string } = {
      name: form.name.trim() || `${form.host}:${form.port}`,
      driver: form.driver,
      host: form.host.trim(),
      port: Number(form.port),
      user: form.user.trim(),
      database: form.database.trim(),
      ssl: form.ssl,
      ssh: {
        enabled: form.sshEnabled,
        host: form.sshHost.trim(),
        port: Number(form.sshPort) || 22,
        user: form.sshUser.trim(),
        keyPath: form.sshKeyPath.trim(),
      },
    }
    // 编辑模式下密码留空 = 不修改
    if (form.password !== '' || mode === 'create') payload.password = form.password
    if (form.sshPassword !== '') payload.ssh!.password = form.sshPassword
    if (form.sshPassphrase !== '') payload.ssh!.passphrase = form.sshPassphrase
    if (mode === 'edit' && initial) payload.linkId = initial.id
    return payload
  }

  const validate = (): string | null => {
    if (!form.host.trim()) return '请填写主机地址'
    if (!form.user.trim()) return '请填写用户名'
    const port = Number(form.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口需要是 1-65535 的整数'

    if (form.sshEnabled) {
      if (!form.sshHost.trim()) return '请填写 SSH 主机'
      if (!form.sshUser.trim()) return '请填写 SSH 用户名'
      const sshPort = Number(form.sshPort)
      if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) return 'SSH 端口需要是 1-65535 的整数'
      const hasSavedSecret = Boolean(initial?.ssh?.hasPassword || initial?.ssh?.hasPassphrase)
      if (!form.sshPassword && !form.sshKeyPath.trim() && !hasSavedSecret) {
        return 'SSH 需要填写密码或私钥文件路径'
      }
    }
    return null
  }

  const handleTest = async () => {
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setTesting(true)
    setTestResult(null)
    try {
      const result = await api.testDraft(buildPayload())
      setTestResult(result)
    } catch (err) {
      const e = err as ApiError
      setTestResult({ ok: false, error: { message: e.message, detail: e.detail } })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setSaving(true)
    try {
      const payload = buildPayload()
      const result = mode === 'edit' && initial
        ? await api.updateConnection(initial.id, payload)
        : await api.createConnection(payload)
      onSaved(result.connection, mode)
      toast.ok(mode === 'edit' ? '连接已更新' : `已保存连接「${result.connection.name}」`)
      onClose()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={mode === 'edit' ? '编辑连接' : '新建连接'}
      subtitle="凭据只保存在本机数据目录，密码加密存储"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={handleTest} disabled={testing || saving}>
            {testing ? <Icon name="spinner" size={14} className="spin" /> : <Icon name="plug" size={14} />}
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn primary" onClick={handleSave} disabled={saving || testing}>
            {saving ? <Icon name="spinner" size={14} className="spin" /> : <Icon name="save" size={14} />}
            {saving ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field">
          <label>连接名称</label>
          <input
            className="input"
            value={form.name}
            placeholder={`${form.host}:${form.port}`}
            onChange={(e) => set('name', e.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label>数据库类型</label>
          <select className="select" value={form.driver} onChange={(e) => changeDriver(e.target.value as DriverId)}>
            {drivers.map((driver) => (
              <option key={driver.id} value={driver.id}>
                {driver.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>主机</label>
          <input className="input" value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="127.0.0.1" />
        </div>
        <div className="field">
          <label>端口</label>
          <input
            className="input"
            value={form.port}
            onChange={(e) => set('port', e.target.value.replace(/[^\d]/g, ''))}
            inputMode="numeric"
            placeholder={form.driver === 'postgres' ? '5432' : '3306'}
          />
        </div>

        <div className="field">
          <label>用户名</label>
          <input className="input" value={form.user} onChange={(e) => set('user', e.target.value)} />
        </div>
        <div className="field">
          <label>密码</label>
          <div style={{ position: 'relative' }}>
            <input
              className="input"
              type={showPassword ? 'text' : 'password'}
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
              placeholder={mode === 'edit' && initial?.hasPassword ? '••••••（留空表示不修改）' : ''}
              style={{ paddingRight: 32 }}
            />
            <button
              type="button"
              className="mini-btn"
              onClick={() => setShowPassword((v) => !v)}
              style={{ position: 'absolute', right: 3, top: 3 }}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
            >
              <Icon name={showPassword ? 'eye-off' : 'eye'} size={14} />
            </button>
          </div>
        </div>

        <div className="field span-2">
          <label>默认数据库（可选）</label>
          <input
            className="input"
            value={form.database}
            onChange={(e) => set('database', e.target.value)}
            placeholder={form.driver === 'postgres' ? 'postgres' : '留空则连接后再选库'}
          />
        </div>

        <div className="span-full">
          <label className="checkbox">
            <input type="checkbox" checked={form.ssl} onChange={(e) => set('ssl', e.target.checked)} />
            使用 SSL/TLS 连接（自签名证书也会接受）
          </label>
        </div>

        <div className="span-full ssh-section">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.sshEnabled}
              onChange={(e) => set('sshEnabled', e.target.checked)}
            />
            通过 SSH 隧道连接（数据库在内网 / 只允许跳板机访问时用）
          </label>

          {form.sshEnabled ? (
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div className="field">
                <label>SSH 主机</label>
                <input
                  className="input"
                  value={form.sshHost}
                  onChange={(e) => set('sshHost', e.target.value)}
                  placeholder="例如 1.2.3.4"
                />
              </div>
              <div className="field">
                <label>SSH 端口</label>
                <input
                  className="input"
                  value={form.sshPort}
                  inputMode="numeric"
                  onChange={(e) => set('sshPort', e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="22"
                />
              </div>
              <div className="field">
                <label>SSH 用户名</label>
                <input
                  className="input"
                  value={form.sshUser}
                  onChange={(e) => set('sshUser', e.target.value)}
                  placeholder="root"
                />
              </div>
              <div className="field">
                <label>SSH 密码</label>
                <div className="password-field">
                  <input
                    className="input"
                    type={showSshPassword ? 'text' : 'password'}
                    value={form.sshPassword}
                    onChange={(e) => set('sshPassword', e.target.value)}
                    placeholder={mode === 'edit' && initial?.ssh?.hasPassword ? '••••••（留空表示不修改）' : '用私钥登录时可留空'}
                  />
                  <button
                    type="button"
                    className="mini-btn password-toggle"
                    onClick={() => setShowSshPassword((value) => !value)}
                    aria-label={showSshPassword ? '隐藏密码' : '显示密码'}
                    title={showSshPassword ? '隐藏密码' : '显示密码'}
                  >
                    <Icon name={showSshPassword ? 'eye-off' : 'eye'} size={14} />
                  </button>
                </div>
              </div>
              <div className="field span-2">
                <label>私钥文件路径（可选，优先于密码）</label>
                <input
                  className="input"
                  value={form.sshKeyPath}
                  onChange={(e) => set('sshKeyPath', e.target.value)}
                  placeholder="例如 C:\Users\you\.ssh\id_rsa"
                />
              </div>
              <div className="field span-2">
                <label>私钥口令（可选）</label>
                <input
                  className="input"
                  type="password"
                  value={form.sshPassphrase}
                  onChange={(e) => set('sshPassphrase', e.target.value)}
                  placeholder={mode === 'edit' && initial?.ssh?.hasPassphrase ? '••••••（留空表示不修改）' : '私钥没有口令就留空'}
                />
              </div>
              <div className="span-full" style={{ fontSize: 11.5, color: 'var(--ink-3)', lineHeight: 1.6 }}>
                隧道会在本机随机端口起一个转发，数据库地址仍然填<b>从跳板机看得到</b>的那个（例如 127.0.0.1:3306）。
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="test-result err">
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      {testResult ? (
        testResult.ok ? (
          <div className="test-result ok">
            <Icon name="check" size={14} />
            <div>
              连接成功 · 耗时 {testResult.elapsedMs}ms
              <div className="mono" style={{ marginTop: 3, wordBreak: 'break-all' }}>
                {testResult.serverVersion}
                {testResult.currentUser ? ` · ${testResult.currentUser}` : ''}
              </div>
            </div>
          </div>
        ) : (
          <div className="test-result err">
            <Icon name="warning" size={14} />
            <div>
              <div>{testResult.error?.message || '连接失败'}</div>
              {testResult.error?.detail ? (
                <div className="mono" style={{ marginTop: 3 }}>
                  {testResult.error.detail}
                </div>
              ) : null}
            </div>
          </div>
        )
      ) : null}
    </Modal>
  )
}