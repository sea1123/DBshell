import { useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { Connection, ConnectionInput, DriverFormField, DriverId, DriverMeta, TestResult } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { DriverLogo } from './DriverLogo'
import { useToast } from './Toast'

interface Props {
  mode: 'create' | 'edit'
  initial?: Connection | null
  drivers: DriverMeta[]
  defaultDriver?: DriverId
  onClose: () => void
  onSaved: (conn: Connection, mode: 'create' | 'edit') => void
  /** 外部驱动手动装好后，通知父级刷新类型列表 */
  onDriversChanged?: () => void
}

interface FormState {
  name: string
  driver: DriverId
  host: string
  port: string
  user: string
  password: string
  database: string
  file: string
  ssl: boolean
  sshEnabled: boolean
  sshHost: string
  sshPort: string
  sshUser: string
  sshPassword: string
  sshKeyPath: string
  sshPassphrase: string
}

/** 类型选择卡片上的说明，按驱动 id 取；没有配置的退回通用文案 */
const DRIVER_HINTS: Partial<Record<DriverId, string>> = {
  mysql: 'MySQL 协议，支持 SSL / SSH 隧道',
  mariadb: 'MariaDB，MySQL 协议兼容',
  tidb: 'TiDB，MySQL 协议兼容，默认端口 4000',
  postgres: '支持 SSL / SSH 隧道连接',
  mssql: 'Microsoft SQL Server，默认端口 1433',
  oracle: 'Oracle Thin 模式，无需安装 Oracle Client',
  sqlite: '本地单文件数据库',
  dameng: '达梦 DM8，需要另装 dmdb 驱动',
}

/** 驱动 meta 没带 form 时的兜底字段（和旧版表单一致） */
const DEFAULT_FIELDS: DriverFormField[] = [
  { key: 'host', label: '主机', placeholder: '127.0.0.1', required: true, span: 1 },
  { key: 'port', label: '端口', kind: 'number', required: true, span: 1 },
  { key: 'user', label: '用户名', required: true, span: 1 },
  { key: 'password', label: '密码', kind: 'password', span: 1 },
  { key: 'database', label: '默认数据库（可选）', placeholder: '留空则连接后再选库', span: 2 },
]

const emptyForm = (meta?: DriverMeta): FormState => {
  const fileDriver = meta?.form?.kind === 'file'
  return {
    name: '',
    driver: meta?.id ?? 'mysql',
    host: fileDriver ? '' : '127.0.0.1',
    port: fileDriver ? '' : String(meta?.defaultPort || 3306),
    user: fileDriver ? '' : meta?.defaultUser || '',
    password: '',
    database: '',
    file: '',
    ssl: false,
    sshEnabled: false,
    sshHost: '',
    sshPort: '22',
    sshUser: '',
    sshPassword: '',
    sshKeyPath: '',
    sshPassphrase: '',
  }
}

/** ArrayBuffer → base64（分块，避免大文件导致栈溢出） */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function ConnectionDialog({
  mode,
  initial,
  drivers,
  defaultDriver = 'mysql',
  onClose,
  onSaved,
  onDriversChanged,
}: Props) {
  const toast = useToast()
  // 新建连接先选数据库类型，再填连接信息；编辑连接直接进表单
  const [step, setStep] = useState<'driver' | 'form'>(mode === 'edit' ? 'form' : 'driver')
  const [form, setForm] = useState<FormState>(() => {
    if (initial) {
      return {
        name: initial.name,
        driver: initial.driver,
        host: initial.host,
        port: initial.port ? String(initial.port) : '',
        user: initial.user,
        password: '',
        database: initial.database || '',
        file: initial.file || '',
        ssl: initial.ssl,
        sshEnabled: Boolean(initial.ssh?.enabled),
        sshHost: initial.ssh?.host || '',
        sshPort: String(initial.ssh?.port || 22),
        sshUser: initial.ssh?.user || '',
        sshPassword: '',
        sshKeyPath: initial.ssh?.keyPath || '',
        sshPassphrase: '',
      }
    }
    return emptyForm(drivers.find((driver) => driver.id === defaultDriver) ?? drivers[0])
  })
  const [showPassword, setShowPassword] = useState(false)
  const [showSshPassword, setShowSshPassword] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 未安装的外部驱动（达梦）：展示手动下载提醒 */
  const [installTarget, setInstallTarget] = useState<DriverMeta | null>(null)
  const [checkingDriver, setCheckingDriver] = useState(false)
  const [importingDriver, setImportingDriver] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const driverInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const activeMeta = drivers.find((driver) => driver.id === form.driver)
  const isFileDriver = activeMeta?.form?.kind === 'file'
  const fields = activeMeta?.form ? activeMeta.form.fields : DEFAULT_FIELDS

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
    setTestResult(null)
  }

  const changeDriver = (driver: DriverId) => {
    const nextMeta = drivers.find((item) => item.id === driver)
    if (!nextMeta || nextMeta.installed === false) return
    setForm((prev) => {
      const prevMeta = drivers.find((item) => item.id === prev.driver)
      const knownPorts = new Set(drivers.map((item) => String(item.defaultPort || '')))
      const knownUsers = new Set(drivers.map((item) => item.defaultUser || ''))
      const nextFile = nextMeta.form?.kind === 'file'
      const prevFile = prevMeta?.form?.kind === 'file'

      const nextPort = nextFile
        ? ''
        : prevFile || prev.port === '' || knownPorts.has(prev.port)
          ? String(nextMeta.defaultPort || '')
          : prev.port
      const nextUser = nextFile
        ? ''
        : prevFile || prev.user === '' || knownUsers.has(prev.user)
          ? nextMeta.defaultUser || ''
          : prev.user
      const nextHost = nextFile ? '' : prevFile || !prev.host ? '127.0.0.1' : prev.host

      return { ...prev, driver, host: nextHost, port: nextPort, user: nextUser, ssl: nextFile ? false : prev.ssl }
    })
    setTestResult(null)
  }

  const chooseDriver = (meta: DriverMeta) => {
    if (meta.installed === false) return
    changeDriver(meta.id)
    setStep('form')
  }

  /** 未安装的外部驱动：打开「手动下载」提醒面板（版权原因，软件不代下载） */
  const openInstallPanel = (meta: DriverMeta) => {
    setInstallTarget(meta)
    setInstallError(null)
    setTestResult(null)
  }

  const recheckDriver = async () => {
    if (!installTarget) return
    setCheckingDriver(true)
    setInstallError(null)
    try {
      const result = await api.reloadDriver(installTarget.id)
      if (!result.installed) {
        setInstallError('还没检测到驱动。请确认已经装到下面的目录，再点「重新检测」。')
        return
      }
      toast.ok(`${installTarget.label} 驱动已就绪`)
      onDriversChanged?.()
      setInstallTarget(null)
    } catch (err) {
      setInstallError((err as ApiError).message)
    } finally {
      setCheckingDriver(false)
    }
  }

  const copyInstallCommand = async () => {
    if (!installTarget) return
    const dir = installTarget.install?.path || ''
    const command = `npm install dmdb --prefix "${dir}"`
    try {
      await navigator.clipboard.writeText(command)
      toast.ok('安装命令已复制，粘贴到终端执行即可')
    } catch {
      toast.err('复制失败，请手动复制上面的命令')
    }
  }

  /** 点「安装驱动」：后端从 npm 官方源下载并解压到驱动目录 */
  const runInstall = async () => {
    if (!installTarget) return
    setImportingDriver(true)
    setInstallError(null)
    try {
      const result = await api.installDriver(installTarget.id)
      if (!result.installed) {
        setInstallError('驱动文件已下载，但加载失败，请重试或改用方式三导入压缩包')
        return
      }
      toast.ok(result.already ? '驱动已就绪' : `驱动已安装（${result.version || '最新版'}），已就绪`)
      onDriversChanged?.()
      setInstallTarget(null)
    } catch (err) {
      setInstallError((err as Error).message)
    } finally {
      setImportingDriver(false)
    }
  }

  const chooseArchive = () => driverInputRef.current?.click()

  /** 选择本地 .zip / .tgz 驱动包，读成 base64 交给后端解压 */
  const handleArchiveFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !installTarget) return
    if (file.size > 3 * 1024 * 1024) {
      setInstallError('驱动包太大（上限 3MB），请选择 dmdb 的压缩包')
      return
    }
    setImportingDriver(true)
    setInstallError(null)
    try {
      const buffer = await file.arrayBuffer()
      const result = await api.importDriverArchive(installTarget.id, file.name, arrayBufferToBase64(buffer))
      if (!result.installed) {
        setInstallError('文件已导入，但驱动加载失败，请确认压缩包里是 dmdb 驱动')
        return
      }
      toast.ok(`驱动已导入（${result.files} 个文件），已就绪`)
      onDriversChanged?.()
      setInstallTarget(null)
    } catch (err) {
      setInstallError((err as Error).message)
    } finally {
      setImportingDriver(false)
    }
  }

  const backToDrivers = () => {
    setTestResult(null)
    setError(null)
    setStep('driver')
  }

  const fieldValue = (key: string): string => {
    switch (key) {
      case 'host': return form.host
      case 'port': return form.port
      case 'user': return form.user
      case 'password': return form.password
      case 'database': return form.database
      case 'file': return form.file
      default: return ''
    }
  }

  const setFieldValue = (key: string, value: string) => {
    switch (key) {
      case 'host': set('host', value); break
      case 'port': set('port', value.replace(/[^\d]/g, '')); break
      case 'user': set('user', value); break
      case 'password': set('password', value); break
      case 'database': set('database', value); break
      case 'file': set('file', value); break
      default: break
    }
  }

  const pickFile = () => fileInputRef.current?.click()

  const onFilePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0] as (File & { path?: string }) | undefined
    if (picked) setFieldValue('file', picked.path || picked.name)
    event.target.value = ''
  }

  const buildPayload = (): ConnectionInput & { linkId?: string } => {
    const fallbackName = isFileDriver
      ? form.file.trim().split(/[\\/]/).pop() || 'database'
      : `${form.host}:${form.port}`
    const payload: ConnectionInput & { linkId?: string } = {
      name: form.name.trim() || fallbackName,
      driver: form.driver,
      host: isFileDriver ? '' : form.host.trim(),
      port: isFileDriver ? 0 : Number(form.port),
      user: isFileDriver ? '' : form.user.trim(),
      database: form.database.trim(),
      file: isFileDriver ? form.file.trim() : '',
      ssl: isFileDriver ? false : form.ssl,
      ssh: {
        enabled: isFileDriver ? false : form.sshEnabled,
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
    if (isFileDriver) {
      if (!form.file.trim()) return '请选择或填写数据库文件'
      return null
    }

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

  const driverLabel = activeMeta?.label ?? form.driver
  const namePlaceholder = isFileDriver ? '例如 demo.db' : `${form.host}:${form.port}`
  const filePlaceholder = isFileDriver ? '选择或填写数据库文件路径' : `${form.host}:${form.port}`

  /** 按驱动 meta 的字段定义渲染一个连接字段 */
  const renderField = (field: DriverFormField) => {
    if (field.key === 'password') {
      return (
        <div className="field" key={field.key}>
          <label>{field.label}</label>
          <div style={{ position: 'relative' }}>
            <input
              className="input"
              type={showPassword ? 'text' : 'password'}
              value={form.password}
              onChange={(event) => setFieldValue('password', event.target.value)}
              placeholder={mode === 'edit' && initial?.hasPassword ? '••••••（留空表示不修改）' : field.placeholder || ''}
              style={{ paddingRight: 32 }}
            />
            <button
              type="button"
              className="mini-btn"
              onClick={() => setShowPassword((value) => !value)}
              style={{ position: 'absolute', right: 3, top: 3 }}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
            >
              <Icon name={showPassword ? 'eye-off' : 'eye'} size={14} />
            </button>
          </div>
        </div>
      )
    }

    if (field.kind === 'file') {
      return (
        <div className={`field ${field.span === 2 ? 'span-2' : ''}`} key={field.key}>
          <label>{field.label}</label>
          <div className="file-field">
            <input
              className="input"
              value={form.file}
              onChange={(event) => setFieldValue('file', event.target.value)}
              placeholder={field.placeholder || filePlaceholder}
              spellCheck={false}
            />
            <button type="button" className="btn" onClick={pickFile}>
              浏览…
            </button>
            <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={onFilePicked} />
          </div>
        </div>
      )
    }

    const className = `field ${field.span === 2 ? 'span-2' : ''}`
    const placeholder =
      field.placeholder ||
      (field.key === 'port' ? String(activeMeta?.defaultPort || '') : '')

    return (
      <div className={className} key={field.key}>
        <label>{field.label}</label>
        <input
          className="input"
          value={fieldValue(field.key)}
          onChange={(event) => setFieldValue(field.key, event.target.value)}
          inputMode={field.kind === 'number' ? 'numeric' : undefined}
          placeholder={placeholder}
          spellCheck={false}
        />
      </div>
    )
  }

  if (step === 'driver') {
    return (
      <Modal
        title="新建连接"
        subtitle="第 1 步，共 2 步 · 选择要连接的数据库类型"
        size="lg"
        onClose={onClose}
        footer={
          <>
            <div className="grow" />
            <button className="btn" onClick={onClose}>
              取消
            </button>
          </>
        }
      >
        {installTarget ? (
          <div className="driver-install">
            <div className="driver-install-title">
              <Icon name="warning" size={15} />
              因版权限制，达梦驱动不能随安装包分发
            </div>
            <p className="driver-install-text">
              达梦官方 Node 驱动是商业软件，许可证禁止随 DBShell 安装包分发。点「安装驱动」会从 npm 官方源直接下载到你的电脑，
              DBShell 不缓存、不中转；也可以选本机已下载的压缩包导入。装好后不需要重启。
            </p>
            <div className="driver-install-step">
              <div className="driver-install-label">方式一（推荐）：一键安装（从 npm 官方源下载）</div>
              <button
                className="btn primary sm driver-install-download"
                onClick={() => void runInstall()}
                disabled={importingDriver}
              >
                {importingDriver ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="download" size={13} />}
                安装驱动
              </button>
              <div className="driver-install-hint">
                会装到下面的驱动目录；需要联网，下载来源是 registry.npmjs.org。
              </div>
            </div>
            <div className="driver-install-step">
              <div className="driver-install-label">方式二：自己执行 npm 命令</div>
              <code className="driver-install-cmd">{`npm install dmdb --prefix "${installTarget.install?.path || ''}"`}</code>
              <button className="btn sm" onClick={() => void copyInstallCommand()}>
                <Icon name="copy" size={12} />
                复制命令
              </button>
            </div>
            <div className="driver-install-step">
              <div className="driver-install-label">方式三：选择本机已下载的驱动包</div>
              <div className="driver-install-hint">支持 .zip / .tgz / .tar.gz，选择后自动解压到下面的驱动目录。</div>
              <button className="btn sm driver-install-download" onClick={chooseArchive} disabled={importingDriver}>
                {importingDriver ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
                选择驱动文件
              </button>
              <input
                ref={driverInputRef}
                type="file"
                accept=".zip,.tgz,.tar.gz,.gz"
                style={{ display: 'none' }}
                onChange={(event) => void handleArchiveFile(event)}
              />
            </div>
            {installError ? (
              <div className="test-result err">
                <Icon name="warning" size={13} />
                <span>{installError}</span>
              </div>
            ) : null}
            <div className="driver-install-actions">
              <button className="btn sm" onClick={() => setInstallTarget(null)} disabled={checkingDriver}>
                返回
              </button>
              <button className="btn primary sm" onClick={() => void recheckDriver()} disabled={checkingDriver}>
                {checkingDriver ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="refresh" size={12} />}
                重新检测
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="driver-grid">
              {drivers.map((driver) => {
                const unavailable = driver.installed === false
                const hint = unavailable
                  ? '因版权限制，点开可安装驱动'
                  : driver.install?.type === 'module'
                    ? '本地驱动已就绪，可以连接'
                    : DRIVER_HINTS[driver.id] ?? '连接到该数据库'
                return (
                  <button
                    key={driver.id}
                    type="button"
                    className={`driver-card ${unavailable ? 'unavailable' : ''}`}
                    onClick={() => (unavailable ? openInstallPanel(driver) : chooseDriver(driver))}
                    aria-label={unavailable ? `${driver.label}（需安装驱动）` : `连接到 ${driver.label}`}
                  >
                    <span className="driver-card-icon">
                      <DriverLogo id={driver.id} size={38} />
                    </span>
                    <span className="driver-card-text">
                      <span className="driver-card-name">
                        {driver.label}
                        {unavailable ? <span className="driver-card-badge">需安装驱动</span> : null}
                      </span>
                      <span className="driver-card-desc">{hint}</span>
                      <span className="driver-card-port">
                        {driver.form?.kind === 'file' ? '本地文件' : `默认端口 ${driver.defaultPort}`}
                      </span>
                    </span>
                    <span className="driver-card-go" aria-hidden="true">
                      ›
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="driver-picker-tip">
              <Icon name="info" size={13} />
              <span>选好类型后填写连接信息；凭据只保存在本机，密码会加密存储。标着「需安装驱动」的类型要先装好驱动。</span>
            </div>
          </>
        )}
      </Modal>
    )
  }

  return (
    <Modal
      title={mode === 'edit' ? '编辑连接' : '新建连接'}
      subtitle={
        mode === 'edit'
          ? '凭据只保存在本机数据目录，密码加密存储'
          : `${driverLabel} · 第 2 步，共 2 步 · ${isFileDriver ? '本地文件' : '密码只保存在本机'}`
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={handleTest} disabled={testing || saving}>
            {testing ? <Icon name="spinner" size={14} className="spin" /> : <Icon name="plug" size={14} />}
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="grow" />
          {mode === 'create' ? (
            <button className="btn" onClick={backToDrivers} disabled={saving || testing}>
              上一步
            </button>
          ) : null}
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
            placeholder={namePlaceholder}
            onChange={(event) => set('name', event.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label>数据库类型</label>
          <select
            className="select"
            value={form.driver}
            onChange={(event) => changeDriver(event.target.value as DriverId)}
          >
            {drivers.map((driver) => (
              <option key={driver.id} value={driver.id} disabled={driver.installed === false}>
                {driver.label}
                {driver.installed === false ? '（未装驱动）' : ''}
              </option>
            ))}
          </select>
        </div>

        {fields.map(renderField)}

        {!isFileDriver ? (
          <>
            <div className="span-full">
              <label className="checkbox">
                <input type="checkbox" checked={form.ssl} onChange={(event) => set('ssl', event.target.checked)} />
                使用 SSL/TLS 连接（自签名证书也会接受）
              </label>
            </div>

            <div className="span-full ssh-section">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={form.sshEnabled}
                  onChange={(event) => set('sshEnabled', event.target.checked)}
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
                      onChange={(event) => set('sshHost', event.target.value)}
                      placeholder="例如 1.2.3.4"
                    />
                  </div>
                  <div className="field">
                    <label>SSH 端口</label>
                    <input
                      className="input"
                      value={form.sshPort}
                      inputMode="numeric"
                      onChange={(event) => set('sshPort', event.target.value.replace(/[^\d]/g, ''))}
                      placeholder="22"
                    />
                  </div>
                  <div className="field">
                    <label>SSH 用户名</label>
                    <input
                      className="input"
                      value={form.sshUser}
                      onChange={(event) => set('sshUser', event.target.value)}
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
                        onChange={(event) => set('sshPassword', event.target.value)}
                        placeholder={
                          mode === 'edit' && initial?.ssh?.hasPassword
                            ? '••••••（留空表示不修改）'
                            : '用私钥登录时可留空'
                        }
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
                      onChange={(event) => set('sshKeyPath', event.target.value)}
                      placeholder="例如 C:\Users\you\.ssh\id_rsa"
                    />
                  </div>
                  <div className="field span-2">
                    <label>私钥口令（可选）</label>
                    <input
                      className="input"
                      type="password"
                      value={form.sshPassphrase}
                      onChange={(event) => set('sshPassphrase', event.target.value)}
                      placeholder={
                        mode === 'edit' && initial?.ssh?.hasPassphrase
                          ? '••••••（留空表示不修改）'
                          : '私钥没有口令就留空'
                      }
                    />
                  </div>
                  <div className="span-full" style={{ fontSize: 11.5, color: 'var(--ink-3)', lineHeight: 1.6 }}>
                    隧道会在本机随机端口起一个转发，数据库地址仍然填<b>从跳板机看得到</b>的那个（例如 127.0.0.1:3306）。
                  </div>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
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
