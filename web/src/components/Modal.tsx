import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

interface ModalProps {
  title: ReactNode
  subtitle?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  /** 指定宽度时忽略 size，用于列多的表设计器 */
  width?: number
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
  closeOnOverlay?: boolean
}

export function Modal({ title, subtitle, size = 'md', width, children, footer, onClose, closeOnOverlay = true }: ModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return createPortal(
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (closeOnOverlay && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className={`modal ${size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : ''}`}
        role="dialog"
        aria-modal="true"
        style={width ? { width: `min(${width}px, calc(100vw - 48px))`, maxWidth: 'none' } : undefined}
      >
        <div className="modal-head">
          <div>
            <div className="modal-title">{title}</div>
            {subtitle ? <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{subtitle}</div> : null}
          </div>
          <button className="mini-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  )
}