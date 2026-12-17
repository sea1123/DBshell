import { desktopApi } from './desktop-api'

/**
 * 转换结果「保存文件」的统一入口：
 *   1. 桌面版：走主进程的系统保存框（先拿到一次性 token，再写入）；
 *   2. 浏览器支持 File System Access API：用 showSaveFilePicker 弹保存框；
 *   3. 都不支持：退回浏览器下载。
 */

interface WritableLike {
  write: (data: Blob) => Promise<void>
  close: () => Promise<void>
}

interface FileHandleLike {
  name?: string
  createWritable: () => Promise<WritableLike>
}

export type SaveTarget =
  | { kind: 'desktop'; token: string; path: string }
  | { kind: 'fs'; handle: FileHandleLike }
  | { kind: 'download'; fileName: string }

type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName?: string }) => Promise<FileHandleLike>
}

function isAbortError(err: unknown) {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
}

/**
 * 先让用户确定保存位置。返回 null 表示用户取消。
 * 必须在点击事件里、任何 await 之前调用，浏览器才认为这是用户手势。
 */
export async function chooseSaveTarget(fileName: string, defaultDir?: string): Promise<SaveTarget | null> {
  const bridge = desktopApi()
  if (bridge?.chooseConvertSavePath) {
    const picked = await bridge.chooseConvertSavePath({ fileName, defaultDir })
    if (!picked?.token || !picked.path) return null
    return { kind: 'desktop', token: picked.token, path: picked.path }
  }
  const picker = (window as PickerWindow).showSaveFilePicker
  if (typeof picker === 'function') {
    try {
      const handle = await picker({ suggestedName: fileName })
      return { kind: 'fs', handle }
    } catch (err) {
      if (isAbortError(err)) return null
      throw err
    }
  }
  return { kind: 'download', fileName }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取转换结果失败'))
    reader.onload = () => {
      const text = String(reader.result || '')
      const comma = text.indexOf(',')
      resolve(comma >= 0 ? text.slice(comma + 1) : '')
    }
    reader.readAsDataURL(blob)
  })
}

/** 把转换结果写到刚才选定的位置，返回给用户看的保存位置说明 */
export async function writeSaveTarget(target: SaveTarget, blob: Blob): Promise<string> {
  if (target.kind === 'desktop') {
    const bridge = desktopApi()
    if (!bridge?.writeConvertFile) throw new Error('当前桌面版本不支持保存文件')
    const base64 = await blobToBase64(blob)
    const result = await bridge.writeConvertFile(target.token, base64)
    if (!result?.ok) throw new Error(result?.message || '保存文件失败')
    return result.path || target.path
  }
  if (target.kind === 'fs') {
    const writable = await target.handle.createWritable()
    try {
      await writable.write(blob)
      await writable.close()
    } catch (err) {
      try {
        await (writable as WritableLike & { abort?: () => Promise<void> }).abort?.()
      } catch {
        /* 取消失败不影响报错 */
      }
      throw err
    }
    return target.handle.name || ''
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = target.fileName
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60 * 1000)
  return target.fileName
}
