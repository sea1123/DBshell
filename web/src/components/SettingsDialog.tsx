import { useCallback, useEffect, useState } from 'react'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { DriverLogo } from './DriverLogo'
import { useToast } from './Toast'
import { desktopApi } from '../desktop-api'
import type { DesktopSettings } from '../desktop-api'
import { api as serverApi } from '../api'
import type { DriverMeta } from '../types'

interface Props {
  onClose: () => void
}

type SectionKey = 'storage' | 'drivers' | 'editor' | 'appearance'

/** 设置左侧分类：后面加功能往这里挂就行（「关于」已经挪到 帮助 → 关于 DBShell） */
const SECTIONS: Array<{ key: SectionKey; label: string; icon: 'database' | 'code' | 'eye'; soon?: boolean }> = [
  { key: 'storage', label: '数据存储', icon: 'database' },
  { key: 'drivers', label: '数据库驱动', icon: 'database' },
  { key: 'editor', label: '编辑器', icon: 'code', soon: true },
  { key: 'appearance', label: '外观', icon: 'eye', soon: true },
]

export function SettingsDialog({ onClose }: Props) {
  const toast = useToast()
  const api = desktopApi()
  const [section, setSection] = useState<SectionKey>('storage')
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [drivers, setDrivers] = useState<DriverMeta[]>([])
  /** 服务端给出的数据目录与关键文件（浏览器模式下也能显示） */
  const [dataFiles, setDataFiles] = useState<Awaited<ReturnType<typeof serverApi.dataDir>> | null>(null)
  const [needRestart, setNeedRestart] = useState(false)

  const load = useCallback(async () => {
    if (!api) return
    try {
      const current = await api.getSettings()
      setSettings(current)
      setNeedRestart(current.pendingRestart)
    } catch (err) {
      toast.err((err as Error).message)
    }
  }, [api, toast])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    serverApi
      .meta()
      .then((result) => setDrivers(result.drivers))
      .catch(() => {})
  }, [])

  // 数据目录和关键文件位置：桌面版/浏览器模式都从服务端拿，桌面端拿不到也没关系
  useEffect(() => {
    serverApi
      .dataDir()
      .then(setDataFiles)
      .catch(() => {})
  }, [])

  const driverDir = drivers.find((driver) => driver.install?.path)?.install?.path || ''

  const openDriverDir = async () => {
    if (!api || !driverDir) return
    try {
      const result = await api.openDir(driverDir)
      if (!result.ok) toast.err(result.message || '打不开驱动目录')
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  const restart = async () => {
    if (!api) return
    if (!window.confirm('应用会立即关闭并重新启动，确定吗？')) return
    await api.relaunch()
  }

  // 数据目录只读展示：位置由程序自动管理（默认在用户目录），这里不再提供更换入口
  // 优先用服务端返回的目录：下面「关键文件」的路径也是服务端按同一个目录拼的
  const dataDir = dataFiles?.dir || settings?.dataDir || ''
  const files = dataFiles?.files

  const openDataDir = async () => {
    if (!api || !dataDir) return
    try {
      const result = await api.openDir(dataDir)
      if (!result.ok) toast.err(result.message || '打不开数据目录')
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  const copyDataDir = async () => {
    if (!dataDir) return
    try {
      await navigator.clipboard.writeText(dataDir)
      toast.ok('路径已复制')
    } catch {
      toast.err('复制失败，请手动选中路径')
    }
  }

  return (
    <Modal
      title="设置"
      subtitle="数据存放位置与功能选项"
      onClose={onClose}
      width={860}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="settings-layout">
        <div className="settings-nav">
          {SECTIONS.map((item) => (
            <button
              key={item.key}
              className={`settings-nav-item ${section === item.key ? 'active' : ''}`}
              onClick={() => setSection(item.key)}
              data-settings-nav={item.key}
            >
              <Icon name={item.icon} size={13} />
              <span>{item.label}</span>
              {item.soon ? <span className="soon-tag">待接入</span> : null}
            </button>
          ))}
        </div>

        <div className="settings-body">
          {section === 'storage' ? (
            <>
              {settings?.warning ? (
                <div className="settings-note warn" data-settings-warning>
                  <Icon name="warning" size={13} />
                  <span>{settings.warning}</span>
                </div>
              ) : null}

              <div className="settings-field">
                <div className="settings-label">数据存储位置</div>
                <div className="settings-desc">
                  连接配置、SQL 历史、审计日志、桌面版私有视图注释和用户自装的驱动都放在这个目录里。位置由程序自动管理
                  （默认在用户目录下，安装、升级、卸载都不会删除它），所以这里只做展示，不需要手动更换。
                </div>
                <div className="settings-path">
                  <code className="settings-path-value" data-settings-data-dir>
                    {dataDir || '读取中…'}
                  </code>
                  {api ? (
                    <button className="btn sm" onClick={() => void openDataDir()} disabled={!dataDir} data-action="open-data-dir">
                      打开目录
                    </button>
                  ) : null}
                  <button className="btn sm" onClick={() => void copyDataDir()} disabled={!dataDir} data-action="copy-data-dir">
                    复制路径
                  </button>
                </div>
                {!api ? (
                  <div className="settings-note">
                    <Icon name="info" size={13} />
                    <span>浏览器模式不能直接打开文件夹，请到桌面版（DBShell.exe）里点「打开目录」。</span>
                  </div>
                ) : null}
              </div>

                <div className="settings-field">
                  <div className="settings-label">关键文件</div>
                <div className="settings-desc">出问题时可以直接按下面的路径找到对应文件。</div>
                <div className="settings-kv">
                  <span>连接配置</span>
                  <code data-settings-file="connections">{files?.connections || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>密码密钥</span>
                  <code data-settings-file="secret">{files?.secret || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>SQL 历史</span>
                  <code data-settings-file="history">{files?.history || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>已保存查询</span>
                  <code data-settings-file="savedQueries">{files?.savedQueries || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>审计日志</span>
                  <code data-settings-file="audit">{files?.audit || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>更新设置</span>
                  <code data-settings-file="update">{files?.update || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>驱动目录</span>
                  <code data-settings-file="drivers">{files?.drivers || '-'}</code>
                </div>
                <div className="settings-kv">
                  <span>视图私有注释（桌面版）</span>
                  <code data-settings-file="annotations">{files?.annotations || '-'}</code>
                </div>
                {settings?.locationFile ? (
                  <div className="settings-kv">
                    <span>位置记录</span>
                    <code data-settings-file="location">{settings.locationFile}</code>
                  </div>
                ) : null}
              </div>

              {needRestart ? (
                <div className="settings-note warn">
                  <Icon name="warning" size={13} />
                  <span>数据位置已修改，重启应用后生效。</span>
                  <button className="btn sm" onClick={() => void restart()} data-action="relaunch-app">
                    立即重启
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          {section === 'drivers' ? (
            <>
              <div className="settings-field">
                <div className="settings-label">数据库驱动</div>
                <div className="settings-desc">
                  内置驱动随安装包发布；标着「需安装驱动」的类型要先把对应驱动放进驱动目录，再重启 DBShell。
                </div>
                <div className="driver-status-list">
                  {drivers.map((driver) => (
                    <div className="driver-status-row" key={driver.id} data-driver-status={driver.id}>
                      <span className="driver-status-icon">
                        <DriverLogo id={driver.id} size={20} />
                      </span>
                      <div className="driver-status-main">
                        <div className="driver-status-name">{driver.label}</div>
                        <div className="driver-status-meta">
                          {driver.install?.type === 'module'
                            ? driver.install.hint || '需要手动安装驱动'
                            : '内置驱动'}
                        </div>
                      </div>
                      <span className={`driver-status-pill ${driver.installed ? 'ok' : 'warn'}`}>
                        {driver.installed ? '可用' : '需安装驱动'}
                      </span>
                    </div>
                  ))}
                  {drivers.length === 0 ? <div className="dim">驱动列表加载中…</div> : null}
                </div>
              </div>

              <div className="settings-field">
                <div className="settings-label">驱动目录</div>
                <div className="settings-path">
                  <input className="input" value={driverDir || '（未提供）'} readOnly data-driver-dir />
                  <button
                    className="btn sm"
                    onClick={() => void openDriverDir()}
                    disabled={!api || !driverDir}
                    data-action="open-driver-dir"
                  >
                    打开驱动目录
                  </button>
                </div>
                {!api ? (
                  <div className="settings-note">
                    <Icon name="info" size={13} />
                    <span>浏览器模式下不能直接打开目录，请手动复制上面的路径。</span>
                  </div>
                ) : null}
                <div className="settings-desc">
                  达梦 dmdb 的许可证禁止随安装包分发，需要自行获取后放到 <code>drivers/dmdb</code>；
                  也可以设置 <code>DBSHELL_DMDB_PATH</code> 指向它。
                </div>
              </div>
            </>
          ) : null}

          {section === 'editor' ? (
            <div className="settings-empty">
              <Icon name="code" size={26} />
              <div className="big">编辑器选项（预留）</div>
              <div className="dim">
                计划支持：字体大小、Tab 宽度、自动补全开关、默认 LIMIT 行数、快捷键自定义。
              </div>
            </div>
          ) : null}

          {section === 'appearance' ? (
            <div className="settings-empty">
              <Icon name="eye" size={26} />
              <div className="big">外观选项（预留）</div>
              <div className="dim">计划支持：主题（浅色/深色）、行高密度、字体族选择。</div>
            </div>
          ) : null}

        </div>
      </div>
    </Modal>
  )
}
