import { useMemo, useState } from 'react'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { formatBytes } from '../utils'
import type { UpdateState, DesktopUpdatesApi } from '../desktop-updates'

interface Props {
  state: UpdateState
  api: DesktopUpdatesApi
  onClose: () => void
}

/** 把字节数/速度转成人话 */
function rateText(bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return ''
  return `${formatBytes(bytesPerSecond)}/s`
}

function remainingText(received: number, total: number, bytesPerSecond: number): string {
  if (!total || !bytesPerSecond) return ''
  const left = Math.max(total - received, 0)
  const seconds = Math.round(left / bytesPerSecond)
  if (seconds <= 0) return ''
  if (seconds < 60) return `剩余约 ${seconds} 秒`
  return `剩余约 ${Math.ceil(seconds / 60)} 分钟`
}

export function UpdateDialog({ state, api, onClose }: Props) {
  const [busy, setBusy] = useState(false)
  const { phase, latest, progress, error } = state
  /** 「获取最新版本安装包」：只把文件存进下载目录，不安装 */
  const saving = state.mode === 'save'

  // 「确认下载」「已保存」「错误」这类状态可以关；真正下载/安装时不允许误关
  const closable = saving
    ? phase === 'confirm' || phase === 'ready' || phase === 'error'
    : phase !== 'downloading' && phase !== 'installing'

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

  /** 右上角 × / Esc：保存模式下载中就取消下载，其余按 closable 处理 */
  const closeFromChrome = () => {
    if (saving && phase === 'downloading') {
      void api.cancel()
      return
    }
    if (closable) onClose()
  }

  const title = useMemo(() => {
    if (saving) {
      switch (phase) {
        case 'confirm':
          return '获取最新安装包'
        case 'checking':
          return '正在获取最新安装包'
        case 'downloading':
          return '正在下载安装包'
        case 'ready':
          return '安装包已保存'
        case 'error':
          return '获取安装包失败'
        default:
          return '获取最新版本安装包'
      }
    }
    switch (phase) {
      case 'checking':
        return '正在检查更新'
      case 'available':
        return latest ? `发现新版本 ${latest.version}` : '发现新版本'
      case 'downloading':
        return '正在下载更新'
      case 'ready':
        return '更新已准备好'
      case 'installing':
        return '正在安装更新'
      case 'uptodate':
        return '已是最新版本'
      case 'error':
        return '检查更新失败'
      default:
        return '软件更新'
    }
  }, [phase, latest, saving])

  const subtitle = phase === 'available' ? `当前版本 ${state.currentVersion}` : undefined

  const footer = (() => {
    if (saving) {
      if (phase === 'confirm') {
        return (
          <>
            <button className="btn" disabled={busy} onClick={onClose} data-action="update-close">
              取消
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(api.saveInstaller)}
              data-action="update-confirm-download"
            >
              <Icon name="download" size={14} />
              确认下载
            </button>
          </>
        )
      }
      if (phase === 'checking') {
        return (
          <button className="btn" disabled data-action="update-saving-checking">
            正在获取最新版本…
          </button>
        )
      }
      if (phase === 'downloading') {
        return (
          <button className="btn" disabled={busy} onClick={() => void run(api.cancel)} data-action="update-cancel">
            取消下载
          </button>
        )
      }
      if (phase === 'ready') {
        return (
          <>
            <button className="btn" onClick={onClose} data-action="update-close">
              关闭
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(api.showSaved)}
              data-action="update-show-saved"
            >
              <Icon name="external" size={14} />
              打开所在文件夹
            </button>
          </>
        )
      }
      if (phase === 'error') {
        return (
          <>
            <button className="btn" onClick={onClose} data-action="update-close">
              关闭
            </button>
            <button className="btn primary" disabled={busy} onClick={() => void run(api.saveInstaller)} data-action="update-save-retry">
              重试
            </button>
          </>
        )
      }
      return (
        <button className="btn" onClick={onClose} data-action="update-close">
          关闭
        </button>
      )
    }

    if (phase === 'available') {
      return (
        <>
          <button className="btn" disabled={busy} onClick={() => void run(api.dismiss)} data-action="update-later">
            稍后（继续用旧版本）
          </button>
          <button className="btn" disabled={busy} onClick={() => void run(api.skip)} data-action="update-skip">
            跳过此版本
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => void run(api.download)}
            data-action="update-download"
          >
            <Icon name="download" size={14} />
            立即更新
          </button>
        </>
      )
    }
    if (phase === 'downloading') {
      return (
        <button className="btn" disabled data-action="update-downloading">
          正在下载…
        </button>
      )
    }
    if (phase === 'ready') {
      return (
        <>
          <button className="btn" disabled={busy} onClick={() => void run(api.dismiss)} data-action="update-later">
            稍后
          </button>
          <button
            className="btn primary"
            disabled={busy || !state.canInstall}
            onClick={() => void run(api.install)}
            data-action="update-install"
          >
            立即安装并重启
          </button>
        </>
      )
    }
    if (phase === 'installing') {
      return (
        <button className="btn" disabled>
          正在重启安装…
        </button>
      )
    }
    if (phase === 'error') {
      // 下载失败还能重试下载；检查失败就重试检查
      const retry = latest ? () => run(api.download) : () => run(() => api.check({ manual: true }))
      return (
        <>
          <button className="btn" onClick={onClose} data-action="update-close">
            关闭
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void retry()} data-action="update-retry">
            重试
          </button>
        </>
      )
    }
    return (
      <button className="btn" onClick={onClose} data-action="update-close">
        关闭
      </button>
    )
  })()

  return (
    /*
     * 更新提示故意不响应「点遮罩关闭」：用户在弹窗旁边误点一下就会把提示弄没，
     * 还得去「帮助 → 检查更新」找回来。要关就点右上角 × 或按钮里的「关闭 / 稍后」。
     */
    <Modal title={title} subtitle={subtitle} size="sm" footer={footer} onClose={closeFromChrome} closeOnOverlay={false}>
      {phase === 'checking' ? (
        <div className="update-body">
          <div className="update-spinner" />
          <div className="dim">{saving ? '正在读取更新源里的版本信息…' : '正在连接更新服务器…'}</div>
        </div>
      ) : null}

      {phase === 'confirm' && saving ? (
        <div className="update-body">
          <div className="dim">会先读取更新源里的最新版本，再把安装包下载到系统「下载」目录：</div>
          <div className="update-path">{state.saveDir}</div>
          <div className="dim">
            只保存文件，不会安装、也不会重启软件。下载途中可以点右上角 × 或下面的「取消下载」。
          </div>
        </div>
      ) : null}

      {phase === 'available' && latest ? (
        <div className="update-body">
          <div className="update-version-row">
            <span className="update-version">{latest.version}</span>
            {latest.pubDate ? <span className="dim">{latest.pubDate}</span> : null}
            {latest.mandatory ? <span className="update-badge">重要更新</span> : null}
          </div>
          {latest.notes.length > 0 ? (
            <ul className="update-notes">
              {latest.notes.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          ) : (
            <div className="dim">本次更新暂无说明。</div>
          )}
          <div className="update-meta dim">
            {latest.size > 0 ? `安装包 ${formatBytes(latest.size)}` : '安装包大小未知'}
            {state.canInstall ? '' : '；开发模式下不能自动安装'}
          </div>
          {state.homepage ? (
            <button className="link-btn" onClick={() => void api.openHomepage()} data-action="update-homepage">
              查看更新说明
            </button>
          ) : null}
        </div>
      ) : null}

      {phase === 'downloading' ? (
        <div className="update-body">
          <div className="update-progress-track">
            <div
              className="update-progress-bar"
              style={{ width: `${progress?.percent == null ? 8 : Math.max(2, progress.percent)}%` }}
              data-update-percent={progress?.percent ?? ''}
            />
          </div>
          <div className="update-progress-text">
            <span data-update-progress>
              {progress
                ? `${progress.percent == null ? '下载中' : `${progress.percent}%`} · ${formatBytes(progress.received) || '0 B'}${
                    progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''
                  }`
                : '准备下载…'}
            </span>
            <span className="dim">
              {progress ? [rateText(progress.bytesPerSecond), remainingText(progress.received, progress.total, progress.bytesPerSecond)].filter(Boolean).join(' · ') : ''}
            </span>
          </div>
          <div className="dim">
            {saving
              ? '下载完成后只保存文件，不会自动安装；点右上角 × 可取消。'
              : '下载完成后会校验安装包，然后提示你安装。'}
          </div>
        </div>
      ) : null}

      {phase === 'ready' && saving ? (
        <div className="update-body">
          <div className="update-done">
            <Icon name="check" size={16} />
            <span>
              {state.reused
                ? `下载目录里已有 ${latest?.version || '该版本'} 的安装包，校验通过，直接复用。`
                : `最新版 ${latest?.version || ''} 安装包已下载并校验通过。`}
            </span>
          </div>
          <div className="update-path" data-update-saved-path>
            {state.savedPath}
          </div>
          <div className="update-meta dim">
            {state.savedSize > 0 ? `文件大小 ${formatBytes(state.savedSize)}。` : ''}
            保存在下载目录里，可以直接拷到别的电脑安装。
          </div>
          <div className="dim">要升级本机时，请用「帮助 → 检查更新…」。</div>
        </div>
      ) : null}

      {phase === 'ready' && !saving ? (
        <div className="update-body">
          <div className="update-done">
            <Icon name="check" size={16} />
            <span>新版本 {latest?.version} 已下载并校验通过。</span>
          </div>
          <div className="dim">点「立即安装并重启」会关闭当前窗口、静默安装，装完自动打开新版本。</div>
        </div>
      ) : null}

      {phase === 'installing' ? (
        <div className="update-body">
          <div className="update-spinner" />
          <div className="dim">正在退出并安装，稍后会自动重新打开 DBShell。</div>
        </div>
      ) : null}

      {phase === 'uptodate' ? (
        <div className="update-body">
          <div className="update-done">
            <Icon name="check" size={16} />
            <span>当前已是最新版本（{state.currentVersion}）。</span>
          </div>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="update-body">
          <div className="update-error">
            <Icon name="warning" size={14} />
            <span>{error?.message || '未知错误'}</span>
          </div>
          <div className="dim">
            {saving ? '没有保存成功，检查网络后再试一次。' : '可以继续使用当前版本，稍后再试。'}
          </div>
        </div>
      ) : null}
    </Modal>
  )
}