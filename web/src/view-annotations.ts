import { desktopApi } from './desktop-api'

/** 本机私有视图注释；桌面版存 DBSHELL_DATA，浏览器版存 localStorage，不写入数据库对象。 */
export interface ViewAnnotation {
  alias?: string
  columns?: Record<string, string>
}

const STORAGE_KEY = 'dbshell.view-annotations.v1'
export const VIEW_ANNOTATIONS_EVENT = 'dbshell:view-annotations-changed'
let cache: Record<string, ViewAnnotation> = {}
let loaded = false
let loadPromise: Promise<Record<string, ViewAnnotation>> | null = null

/** 旧 preload / 测试桩可能没有注释接口，此时退回浏览器本地存储 */
function annotationDesktopApi() {
  const desktop = desktopApi()
  if (!desktop) return null
  return typeof desktop.getViewAnnotations === 'function' && typeof desktop.setViewAnnotation === 'function'
    ? desktop
    : null
}

export function viewAnnotationKey(connectionId: string, database: string, schema: string, view: string) {
  return JSON.stringify([connectionId, database, schema, view])
}

export function readViewAnnotations(): Record<string, ViewAnnotation> {
  if (loaded) return cache
  // 桌面版数据不在随机端口的 localStorage 里，必须等主进程返回文件内容。
  if (annotationDesktopApi()) return cache
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    cache = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    loaded = true
    return cache
  } catch {
    cache = {}
    loaded = true
    return cache
  }
}

export function loadViewAnnotations(): Promise<Record<string, ViewAnnotation>> {
  if (loaded) return Promise.resolve(cache)
  if (loadPromise) return loadPromise
  const desktop = annotationDesktopApi()
  if (!desktop) return Promise.resolve(readViewAnnotations())
  loadPromise = desktop
    .getViewAnnotations()
    .then((value) => {
      cache = value && typeof value === 'object' ? value : {}
      loaded = true
      window.dispatchEvent(new Event(VIEW_ANNOTATIONS_EVENT))
      return cache
    })
    .catch(() => {
      cache = {}
      loaded = true
      return cache
    })
  return loadPromise
}

export function readViewAnnotation(key: string): ViewAnnotation {
  return readViewAnnotations()[key] ?? {}
}

export function writeViewAnnotation(key: string, update: Partial<ViewAnnotation>): ViewAnnotation {
  const all = readViewAnnotations()
  const next: ViewAnnotation = { ...all[key], ...update }
  if (!next.alias && !Object.keys(next.columns ?? {}).length) {
    delete all[key]
  } else {
    all[key] = next
  }
  cache = all
  const desktop = annotationDesktopApi()
  if (desktop) {
    void loadViewAnnotations().then(() => {
      const merged = { ...cache[key], ...update }
      if (!merged.alias && !Object.keys(merged.columns ?? {}).length) delete cache[key]
      else cache[key] = merged
      void desktop.setViewAnnotation(key, update).catch(() => {})
      window.dispatchEvent(new Event(VIEW_ANNOTATIONS_EVENT))
    })
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
    } catch {
      /* 浏览器存储不可用时保留当前会话行为 */
    }
  }
  window.dispatchEvent(new Event(VIEW_ANNOTATIONS_EVENT))
  return next
}
