/**
 * 桌面端（preload）暴露的窄接口，设置页和「关于」共用。
 *
 * 浏览器里跑（`npm run dev` 直接开 3001）时 window.dbshell 不存在，
 * 这里统一返回 null，界面自己降级。
 */

export interface DesktopSettings {
  dataDir: string
  defaultDir: string
  customDir: string | null
  /** 因为位于安装目录而被忽略的自定义位置（升级会删掉） */
  ignoredCustomDir?: string | null
  /** 数据目录相关的警告（例如自定义位置在安装目录里） */
  warning?: string
  locationFile: string
  pendingRestart: boolean
  canChange: boolean
}

export interface DesktopVersions {
  app: string
  electron: string
  chrome: string
  node: string
}

export interface DesktopApi {
  getViewAnnotations: () => Promise<Record<string, { alias?: string; columns?: Record<string, string> }>>
  setViewAnnotation: (key: string, patch: { alias?: string; columns?: Record<string, string> }) => Promise<{ alias?: string; columns?: Record<string, string> }>
  getSettings: () => Promise<DesktopSettings>
  chooseDataDir: () => Promise<string | null>
  setDataDir: (dir: string) => Promise<{ ok: boolean; message?: string; requiresRestart?: boolean }>
  resetDataDir: () => Promise<{ ok: boolean; requiresRestart?: boolean }>
  relaunch: () => Promise<{ ok: boolean }>
  openDir: (dir: string) => Promise<{ ok: boolean; message?: string }>
  versions: () => Promise<DesktopVersions>
  /** 导入转换：系统保存框返回一次性 token 和目标路径；取消返回 null */
  chooseConvertSavePath?: (options: { fileName: string; defaultDir?: string }) => Promise<{ token: string; path: string } | null>
  /** 用保存框给出的 token 写入文件（base64） */
  writeConvertFile?: (token: string, base64: string) => Promise<{ ok: boolean; path?: string; message?: string }>
}

/** 取桌面端接口；浏览器返回 null */
export function desktopApi(): DesktopApi | null {
  const api = (window as unknown as { dbshell?: DesktopApi }).dbshell
  return api || null
}
