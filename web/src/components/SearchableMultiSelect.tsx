import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

export interface SearchableMultiOption {
  value: string
  label: string
  /** 选项右侧的次要信息，例如列类型 */
  hint?: string
  disabled?: boolean
}

interface SearchableMultiSelectProps {
  values: string[]
  options: SearchableMultiOption[]
  onChange: (values: string[]) => void
  disabled?: boolean
  placeholder?: string
  title?: string
  /** 测试 / 自动化用：触发器的 data-action；菜单和搜索框会追加 -menu / -search / -option */
  dataAction?: string
  searchPlaceholder?: string
  emptyText?: string
  ariaLabel?: string
  maxChips?: number
}

interface MenuPosition {
  left: number
  top?: number
  bottom?: number
  width: number
  maxHeight: number
}

function filterOptions(options: SearchableMultiOption[], query: string) {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return options
  return options.filter(
    (option) => option.label.toLowerCase().includes(keyword) || (option.hint || '').toLowerCase().includes(keyword),
  )
}

function firstEnabledIndex(options: SearchableMultiOption[]) {
  for (let index = 0; index < options.length; index += 1) {
    if (!options[index].disabled) return index
  }
  return 0
}

export function SearchableMultiSelect({
  values,
  options,
  onChange,
  disabled = false,
  placeholder = '请选择',
  title,
  dataAction,
  searchPlaceholder = '请输入关键字查询',
  emptyText = '没有匹配的选项',
  ariaLabel,
  maxChips = 2,
}: SearchableMultiSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const triggerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const selectedSet = useMemo(() => new Set(values), [values])
  const selectedOptions = useMemo(
    () => options.filter((option) => selectedSet.has(option.value)),
    [options, selectedSet],
  )
  const filtered = useMemo(() => filterOptions(options, query), [options, query])
  const visibleLimit = Math.max(1, maxChips)
  const visibleChips = selectedOptions.slice(0, visibleLimit)
  const hiddenCount = Math.max(0, selectedOptions.length - visibleChips.length)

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
    const selectedIndex = options.findIndex((option) => selectedSet.has(option.value) && !option.disabled)
    setQuery('')
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(options))
    setOpen(true)
  }

  const changeQuery = (next: string) => {
    setQuery(next)
    const nextFiltered = filterOptions(options, next)
    const selectedIndex = nextFiltered.findIndex((option) => selectedSet.has(option.value) && !option.disabled)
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

  const toggleValue = (value: string) => {
    if (disabled) return
    const next = new Set(selectedSet)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    onChange(options.filter((option) => next.has(option.value)).map((option) => option.value))
  }

  const removeValue = (value: string) => {
    if (disabled) return
    const next = new Set(selectedSet)
    next.delete(value)
    onChange(options.filter((option) => next.has(option.value)).map((option) => option.value))
  }

  const triggerClass = [
    'select',
    'searchable-select-trigger',
    'searchable-multi-trigger',
    selectedOptions.length ? '' : 'is-placeholder',
    disabled ? 'is-disabled' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="searchable-select searchable-multi-select">
      <div
        ref={triggerRef}
        className={triggerClass}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        aria-label={ariaLabel || title || placeholder}
        tabIndex={disabled ? -1 : 0}
        data-action={dataAction}
        data-value={values.join(',')}
        title={title}
        onClick={() => {
          if (disabled) return
          if (open) setOpen(false)
          else openMenu()
        }}
        onKeyDown={(event) => {
          if (disabled) return
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            openMenu()
          }
        }}
      >
        {selectedOptions.length ? (
          <>
            {visibleChips.map((option) => (
              <span className="searchable-multi-chip" key={option.value} title={option.label}>
                <span className="searchable-multi-chip-label">{option.label}</span>
                {disabled ? null : (
                  <button
                    type="button"
                    className="searchable-multi-chip-remove"
                    aria-label={`移除 ${option.label}`}
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation()
                      removeValue(option.value)
                    }}
                  >
                    <Icon name="close" size={10} />
                  </button>
                )}
              </span>
            ))}
            {hiddenCount > 0 ? <span className="searchable-multi-chip more">+{hiddenCount}</span> : null}
          </>
        ) : (
          <span className="searchable-multi-placeholder">{placeholder}</span>
        )}
      </div>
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
                      if (option && !option.disabled) toggleValue(option.value)
                    } else if (event.key === 'Tab') {
                      setOpen(false)
                    }
                  }}
                />
              </div>
              <div
                className="searchable-select-options"
                role="listbox"
                aria-multiselectable="true"
                aria-label={ariaLabel || title}
              >
                {filtered.length ? (
                  filtered.map((option, index) => {
                    const selected = selectedSet.has(option.value)
                    const active = index === activeIndex
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={option.disabled}
                        className={`searchable-select-option searchable-multi-option${active ? ' active' : ''}${
                          selected ? ' selected' : ''
                        }`}
                        data-action={dataAction ? `${dataAction}-option` : undefined}
                        data-value={option.value}
                        title={option.hint ? `${option.label} · ${option.hint}` : option.label}
                        onMouseEnter={() => {
                          if (!option.disabled) setActiveIndex(index)
                        }}
                        onClick={() => toggleValue(option.value)}
                      >
                        <span className="searchable-select-option-label">{option.label}</span>
                        {option.hint ? <span className="searchable-multi-hint">{option.hint}</span> : null}
                        <span className="searchable-multi-check">
                          {selected ? <Icon name="check" size={12} /> : null}
                        </span>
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
