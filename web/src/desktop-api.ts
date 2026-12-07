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
  getSettings: () => Promise<DesktopSettings>
  chooseDataDir: () => Promise<string | null>
  setDataDir: (dir: string) => Promise<{ ok: boolean; message?: string; requiresRestart?: boolean }>
  resetDataDir: () => Promise<{ ok: boolean; requiresRestart?: boolean }>
  relaunch: () => Promise<{ ok: boolean }>
  openDir: (dir: string) => Promise<{ ok: boolean; message?: string }>
  versions: () => Promise<DesktopVersions>
}

/** 取桌面端接口；浏览器返回 null */
export function desktopApi(): DesktopApi | null {
  const api = (window as unknown as { dbshell?: DesktopApi }).dbshell
  return api || null
}
