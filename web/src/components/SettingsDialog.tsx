import { useCallback, useEffect, useState } from 'react'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'
import { desktopApi } from '../desktop-api'
import type { DesktopSettings } from '../desktop-api'

interface Props {
  onClose: () => void
}

type SectionKey = 'storage' | 'editor' | 'appearance'

/** 设置左侧分类：后面加功能往这里挂就行（「关于」已经挪到 帮助 → 关于 DBShell） */
const SECTIONS: Array<{ key: SectionKey; label: string; icon: 'database' | 'code' | 'eye'; soon?: boolean }> = [
  { key: 'storage', label: '数据存储', icon: 'database' },
  { key: 'editor', label: '编辑器', icon: 'code', soon: true },
  { key: 'appearance', label: '外观', icon: 'eye', soon: true },
]

export function SettingsDialog({ onClose }: Props) {
  const toast = useToast()
  const api = desktopApi()
  const [section, setSection] = useState<SectionKey>('storage')
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [draftDir, setDraftDir] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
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

  const pick = async () => {
    if (!api) return
    setBusy(true)
    try {
      const chosen = await api.chooseDataDir()
      if (chosen) setDraftDir(chosen)
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!api || !draftDir) return
    setBusy(true)
    try {
      const result = await api.setDataDir(draftDir)
      if (!result.ok) {
        toast.err(result.message || '保存失败')
        return
      }
      // 数据目录换了，旧文件不会自动搬过去，提醒一次
      toast.ok(
        result.requiresRestart
          ? '已保存，重启应用后生效'
          : '已保存',
      )
      setNeedRestart(Boolean(result.requiresRestart))
      setDraftDir(null)
      await load()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    if (!api) return
    setBusy(true)
    try {
      const result = await api.resetDataDir()
      toast.ok(result.requiresRestart ? '已恢复默认位置，重启后生效' : '已恢复默认位置')
      setNeedRestart(Boolean(result.requiresRestart))
      setDraftDir(null)
      await load()
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const restart = async () => {
    if (!api) return
    if (!window.confirm('应用会立即关闭并重新启动，确定吗？')) return
    await api.relaunch()
  }

  const shownDir = draftDir || settings?.dataDir || ''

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
          {section === 'storage' && draftDir ? (
            <button className="btn sm primary" onClick={() => void save()} disabled={busy} data-action="save-data-dir">
              保存
            </button>
          ) : null}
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
            !api ? (
              <div className="settings-note warn">
                <Icon name="warning" size={13} />
                <span>浏览器模式下不能修改数据位置。请使用桌面版（DBShell.exe）打开设置。</span>
              </div>
            ) : (
              <>
                <div className="settings-field">
                  <div className="settings-label">数据文件存放位置</div>
                  <div className="settings-desc">
                    连接配置、SQL 历史和审计日志都存在这个目录里。换目录后<strong>不会自动搬运旧文件</strong>，
                    需要的话请手动复制 <code>connections.json</code>、<code>key.bin</code> 等文件过去。
                  </div>
                  <div className="settings-path">
                    <input className="input" value={shownDir} readOnly data-settings-data-dir />
                    <button className="btn sm" onClick={() => void pick()} disabled={busy} data-action="choose-data-dir">
                      选择目录
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => shownDir && settings && void api.openDir(shownDir)}
                      disabled={!shownDir}
                      data-action="open-data-dir"
                    >
                      打开
                    </button>
                  </div>
                  {draftDir && draftDir !== settings?.dataDir ? (
                    <div className="settings-note">
                      <Icon name="info" size={13} />
                      <span>将改为：<code>{draftDir}</code>（保存后需重启生效）</span>
                    </div>
                  ) : null}
                </div>

                <div className="settings-field">
                  <div className="settings-label">当前生效目录</div>
                  <div className="settings-kv">
                    <span>实际使用</span>
                    <code data-settings-active-dir>{settings?.dataDir || '-'}</code>
                  </div>
                  <div className="settings-kv">
                    <span>默认位置</span>
                    <code>{settings?.defaultDir || '-'}</code>
                  </div>
                  <div className="settings-kv">
                    <span>配置文件</span>
                    <code>{settings?.locationFile || '-'}</code>
                  </div>
                  <div className="settings-actions">
                    <button className="btn sm" onClick={() => void reset()} disabled={busy} data-action="reset-data-dir">
                      恢复默认位置
                    </button>
                    {settings?.customDir ? (
                      <span className="dim">已使用自定义位置</span>
                    ) : (
                      <span className="dim">正在使用默认位置</span>
                    )}
                  </div>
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
            )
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