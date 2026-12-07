import { useEffect, useState } from 'react'
import { Modal } from './Modal'
import { useToast } from './Toast'
import { desktopApi } from '../desktop-api'
import { desktopUpdates } from '../desktop-updates'
import type { UpdateConfig } from '../desktop-updates'

interface Props {
  onClose: () => void
}

/**
 * 帮助 → 关于 DBShell。
 *
 * 内容就是原来「设置 → 关于」里那点东西：版本号、自动检查更新开关、检查更新按钮，
 * 外加一句兼容系统说明（原生 dialog 版本里本来就有，别丢）。
 * 用渲染进程的弹窗而不是 dialog.showMessageBox，是因为原生弹窗放不下开关和按钮。
 */
const FALLBACK_VERSION = '0.4.4'

export function AboutDialog({ onClose }: Props) {
  const toast = useToast()
  const api = desktopApi()
  const updates = desktopUpdates()
  const [version, setVersion] = useState(FALLBACK_VERSION)
  const [config, setConfig] = useState<UpdateConfig | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      // 版本号：桌面端问主进程，浏览器里用兜底值（和设置页以前的行为一致）
      if (api) {
        try {
          const versions = await api.versions()
          if (alive && versions?.app) setVersion(versions.app)
        } catch {
          /* 取不到版本号就用兜底值，不影响别的 */
        }
      }
      if (!updates) return
      try {
        const current = await updates.getConfig()
        if (alive) setConfig(current)
      } catch {
        /* 取不到更新配置就只显示版本信息 */
      }
    })()
    return () => {
      alive = false
    }
  }, [api, updates])

  return (
    <Modal
      title="关于 DBShell"
      onClose={onClose}
      size="sm"
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} data-action="about-close">
            关闭
          </button>
        </>
      }
    >
      <div className="about-dialog" data-dialog="about">
        <div className="about-logo">DBShell</div>
        <div className="about-sub">轻量数据库客户端 · MySQL / PostgreSQL</div>
        <div className="about-kv">
          <span>版本</span>
          <code>{version}</code>
        </div>
        <div className="about-kv">
          <span>兼容系统</span>
          <span className="about-compat">Windows 7 / 8.1 / Server 2012 R2 及以上</span>
        </div>

        {config && !config.supported ? (
          <div className="about-note">自动更新（检查 / 下载 / 安装）目前只在 Windows 版提供。</div>
        ) : null}

        {config?.supported ? (
          <>
            <div className="about-kv">
              <span>自动检查更新</span>
              <label className="settings-update-row">
                <input
                  type="checkbox"
                  checked={config.autoCheck}
                  data-action="toggle-auto-check"
                  onChange={(event) => {
                    const next = event.target.checked
                    void (async () => {
                      try {
                        const result = await updates!.setConfig({ autoCheck: next })
                        setConfig(result.config)
                        toast.ok(next ? '已开启启动时自动检查更新' : '已关闭启动时自动检查更新')
                      } catch (err) {
                        toast.err((err as Error).message)
                      }
                    })()
                  }}
                />
                <span className="dim">启动后自动检查是否有新版本</span>
              </label>
            </div>

            <div className="settings-actions">
              <button
                className="btn sm"
                disabled={checking}
                data-action="check-update"
                onClick={() => {
                  setChecking(true)
                  void updates!
                    .check({ manual: true })
                    .finally(() => setChecking(false))
                }}
              >
                {checking ? '正在检查…' : '检查更新'}
              </button>
              {config.canInstall ? null : <span className="dim">开发模式下不能自动安装</span>}
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
