import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import type { IconName } from './Icon'

export interface MenuItem {
  label: string
  icon?: IconName
  danger?: boolean
  disabled?: boolean
  /** 禁用时的悬停说明，例如「当前数据库暂不支持建表」 */
  title?: string
  separator?: boolean
  onClick?: () => void
}

interface MenuProps {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
  minWidth?: number
}

export function Menu({ x, y, items, onClose, minWidth = 160 }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const left = Math.min(x, window.innerWidth - rect.width - 8)
    const top = Math.min(y, window.innerHeight - rect.height - 8)
    setPos({ left: Math.max(8, left), top: Math.max(8, top) })
  }, [x, y])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  return createPortal(
    <div className="menu" ref={ref} style={{ left: pos.left, top: pos.top, minWidth }} role="menu">
      {items.map((item, index) =>
        item.separator ? (
          <div className="menu-sep" key={`sep-${index}`} />
        ) : (
          <button
            key={`${item.label}-${index}`}
            className={`menu-item ${item.danger ? 'danger' : ''}`}
            disabled={item.disabled}
            title={item.disabled ? item.title || '当前数据库暂不支持该操作' : item.title}
            onClick={() => {
              onClose()
              item.onClick?.()
            }}
            role="menuitem"
          >
            {item.icon ? <Icon name={item.icon} size={14} /> : <span style={{ width: 14 }} />}
            {item.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  )
}