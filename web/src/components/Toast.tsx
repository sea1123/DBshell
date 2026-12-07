import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

type ToastKind = 'info' | 'ok' | 'err'

interface ToastItem {
  id: number
  kind: ToastKind
  text: string
}

interface ToastApi {
  push: (kind: ToastKind, text: string) => void
  info: (text: string) => void
  ok: (text: string) => void
  err: (text: string) => void
}

const ToastContext = createContext<ToastApi | null>(null)

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用')
  return ctx
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const seq = useRef(0)
  const timers = useRef<Map<number, number>>(new Map())

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id))
    const timer = timers.current.get(id)
    if (timer) {
      window.clearTimeout(timer)
      timers.current.delete(id)
    }
  }, [])

  const push = useCallback(
    (kind: ToastKind, text: string) => {
      seq.current += 1
      const id = seq.current
      setItems((prev) => [...prev.slice(-3), { id, kind, text }])
      const timer = window.setTimeout(() => remove(id), kind === 'err' ? 6000 : 3200)
      timers.current.set(id, timer)
    },
    [remove],
  )

  const api = useMemo<ToastApi>(
    () => ({
      push,
      info: (text: string) => push('info', text),
      ok: (text: string) => push('ok', text),
      err: (text: string) => push('err', text),
    }),
    [push],
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="toasts">
          {items.map((item) => (
            <div key={item.id} className={`toast ${item.kind === 'ok' ? 'ok' : item.kind === 'err' ? 'err' : ''}`}>
              <Icon name={item.kind === 'ok' ? 'check' : item.kind === 'err' ? 'warning' : 'info'} size={14} />
              <div className="toast-body">{item.text}</div>
              <button className="toast-close" onClick={() => remove(item.id)} aria-label="关闭">
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}