/**
 * 桌面端自动更新的前端桥接。
 *
 * 浏览器里跑（`npm run dev` 直接开 3001）时 window.dbshell 不存在，
 * 这里统一返回 null，界面自动降级、不渲染更新弹窗。
 */

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'confirm'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'uptodate'
  | 'error'

/**
 * 弹窗目的：
 *  - install：常规自动更新，下载后原地安装；
 *  - save：「获取最新版本安装包」，只把文件存进下载目录，不安装。
 */
export type UpdateMode = 'install' | 'save'

export interface UpdateNotesInfo {
  version: string
  url: string
  sha256: string
  size: number
  notes: string[]
  pubDate: string
  mandatory: boolean
  homepage: string
}

export interface UpdateProgress {
  received: number
  total: number
  percent: number | null
  bytesPerSecond: number
}

export interface UpdateError {
  code: string
  message: string
}

export interface UpdateState {
  phase: UpdatePhase
  mode: UpdateMode
  currentVersion: string
  latest: UpdateNotesInfo | null
  progress: UpdateProgress | null
  error: UpdateError | null
  canInstall: boolean
  feedConfigured: boolean
  autoCheck: boolean
  checkedAt: number
  homepage: string
  /** save 模式：安装包保存目录、最终文件路径、保存的字节数、是否复用了已有文件 */
  saveDir: string
  savedPath: string
  savedSize: number
  reused: boolean
}

export interface UpdateConfig {
  currentVersion: string
  feedUrl: string
  effectiveFeedUrl: string
  defaultFeedUrl: string
  configured: boolean
  autoCheck: boolean
  canInstall: boolean
  /** 当前平台是否支持自动更新：目前只有 Windows 版有 NSIS 静默安装链路 */
  supported: boolean
  skippedVersion: string
  homepage: string
}

export interface DesktopUpdatesApi {
  getState: () => Promise<UpdateState>
  check: (options?: { manual?: boolean }) => Promise<UpdateState>
  download: () => Promise<UpdateState>
  /** 「获取最新版本安装包」：先弹确认，确认后再真正下载到下载目录 */
  prepareSave: () => Promise<UpdateState>
  saveInstaller: () => Promise<UpdateState>
  /** 下载中取消（只对「获取安装包」生效） */
  cancel: () => Promise<UpdateState>
  /** 在资源管理器里定位刚保存的安装包 */
  showSaved: () => Promise<{ ok: boolean; message?: string }>
  install: () => Promise<UpdateState>
  dismiss: () => Promise<UpdateState>
  skip: () => Promise<UpdateState>
  close: () => Promise<UpdateState>
  getConfig: () => Promise<UpdateConfig>
  setConfig: (patch: { autoCheck?: boolean; feedUrl?: string }) => Promise<{ ok: boolean; config: UpdateConfig }>
  openHomepage: () => Promise<{ ok: boolean }>
  onEvent: (callback: (state: UpdateState) => void) => (() => void) | void
}

/** 取桌面端更新接口；浏览器返回 null */
export function desktopUpdates(): DesktopUpdatesApi | null {
  const bridge = (window as unknown as { dbshell?: { updates?: DesktopUpdatesApi } }).dbshell
  return bridge?.updates || null
}