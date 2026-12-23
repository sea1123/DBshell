import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

export interface SearchableSelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface SearchableSelectProps {
  value: string
  options: SearchableSelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  title?: string
  /** 测试 / 自动化用：触发器的 data-action；搜索框和选项会追加 -search / -option / -menu */
  dataAction?: string
  searchPlaceholder?: string
  emptyText?: string
  ariaLabel?: string
}

interface MenuPosition {
  left: number
  top?: number
  bottom?: number
  width: number
  maxHeight: number
}

function filterOptions(options: SearchableSelectOption[], query: string) {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return options
  return options.filter((option) => option.label.toLowerCase().includes(keyword))
}

function firstEnabledIndex(options: SearchableSelectOption[], from = 0) {
  for (let index = 0; index < options.length; index += 1) {
    if (!options[index].disabled) return index
  }
  return from
}

export function SearchableSelect({
  value,
  options,
  onChange,
  disabled = false,
  placeholder = '请选择',
  title,
  dataAction,
  searchPlaceholder = '请输入关键字查询',
  emptyText = '没有匹配的选项',
  ariaLabel,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const current = options.find((option) => option.value === value) || null
  const filtered = useMemo(() => filterOptions(options, query), [options, query])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const updatePosition = () => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const width = Math.min(Math.max(rect.width, 180), Math.max(180, viewportWidth - 16))
    const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8))
    const spaceBelow = viewportHeight - rect.bottom - 8
    const spaceAbove = rect.top - 8
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow
    const maxHeight = Math.max(140, Math.min(320, openUp ? spaceAbove : spaceBelow))
    if (openUp) {
      setPosition({ left, bottom: viewportHeight - rect.top + 4, width, maxHeight })
    } else {
      setPosition({ left, top: rect.bottom + 4, width, maxHeight })
    }
  }

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    updatePosition()
    const onReposition = () => updatePosition()
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
    // 只在展开时重新定位；触发器的移动由 resize / scroll 跟随
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    // 捕获阶段拦住 Esc，避免弹窗（Modal）跟着关闭
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const active = menuRef.current?.querySelector<HTMLElement>('.searchable-select-option.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open, filtered.length])

  const openMenu = () => {
    if (disabled) return
    const initial = options
    const selectedIndex = initial.findIndex((option) => option.value === value && !option.disabled)
    setQuery('')
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(initial))
    setOpen(true)
  }

  const changeQuery = (next: string) => {
    setQuery(next)
    const nextFiltered = filterOptions(options, next)
    const selectedIndex = nextFiltered.findIndex((option) => option.value === value && !option.disabled)
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(nextFiltered))
  }

  const moveActive = (delta: number) => {
    if (!filtered.length) return
    let index = activeIndex
    for (let step = 0; step < filtered.length; step += 1) {
      index = (index + delta + filtered.length) % filtered.length
      if (!filtered[index].disabled) {
        setActiveIndex(index)
        return
      }
    }
  }

  const choose = (option: SearchableSelectOption) => {
    if (option.disabled) return
    setOpen(false)
    onChange(option.value)
    triggerRef.current?.focus()
  }

  const selectedLabel = current?.label ?? (value || placeholder)
  const triggerClass = `select searchable-select-trigger${current ? '' : ' is-placeholder'}`

  return (
    <div className="searchable-select">
      <button
        ref={triggerRef}
        type="button"
        className={triggerClass}
        data-action={dataAction}
        data-value={value}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel || title || placeholder}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) setOpen(false)
          else openMenu()
        }}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            openMenu()
          }
        }}
      >
        <span className="searchable-select-value">{selectedLabel}</span>
      </button>
      {open && position
        ? createPortal(
            <div
              ref={menuRef}
              className="searchable-select-menu"
              style={{
                left: position.left,
                top: position.top,
                bottom: position.bottom,
                width: position.width,
                maxHeight: position.maxHeight,
              }}
              data-action={dataAction ? `${dataAction}-menu` : undefined}
            >
              <div className="searchable-select-search">
                <Icon name="search" size={13} />
                <input
                  ref={searchRef}
                  className="input"
                  value={query}
                  onChange={(event) => changeQuery(event.target.value)}
                  placeholder={searchPlaceholder}
                  data-action={dataAction ? `${dataAction}-search` : undefined}
                  aria-label="搜索选项"
                  autoComplete="off"
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      moveActive(1)
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      moveActive(-1)
                    } else if (event.key === 'Enter') {
                      event.preventDefault()
                      const option = filtered[activeIndex]
                      if (option && !option.disabled) choose(option)
                    } else if (event.key === 'Tab') {
                      setOpen(false)
                    }
                  }}
                />
              </div>
              <div className="searchable-select-options" role="listbox" aria-label={ariaLabel || title}>
                {filtered.length ? (
                  filtered.map((option, index) => {
                    const selected = option.value === value
                    const active = index === activeIndex
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={option.disabled}
                        className={`searchable-select-option${active ? ' active' : ''}${selected ? ' selected' : ''}`}
                        data-action={dataAction ? `${dataAction}-option` : undefined}
                        data-value={option.value}
                        title={option.label}
                        onMouseEnter={() => {
                          if (!option.disabled) setActiveIndex(index)
                        }}
                        onClick={() => choose(option)}
                      >
                        <span className="searchable-select-option-label">{option.label}</span>
                        {selected ? <Icon name="check" size={12} /> : null}
                      </button>
                    )
                  })
                ) : (
                  <div className="searchable-select-empty">{emptyText}</div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
