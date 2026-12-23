import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Icon } from './Icon'

export interface FilterColumnOption {
  name: string
  type?: string
  comment?: string
}

interface Props {
  value: string
  columns: FilterColumnOption[]
  placeholder?: string
  onChange: (value: string) => void
  /** 没有正在补全时按 Enter 执行过滤 */
  onRun: () => void
}

/** 光标前正在输入的标识符（例如 `name li` 里光标停在 `li` 后面） */
function tokenAt(value: string, caret: number): { start: number; end: number; text: string; inQuote: boolean } {
  const clamped = Math.max(0, Math.min(value.length, caret))
  const before = value.slice(0, clamped)
  const match = /[A-Za-z0-9_$]*$/.exec(before)
  const text = match ? match[0] : ''

  // 判断光标是否在单引号 / 双引号 / 反引号字符串里，字符串里的内容不提示列名
  let quote: string | null = null
  for (let i = 0; i < clamped; i++) {
    const ch = value[i]
    if (quote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === quote) {
        if (value[i + 1] === quote) {
          i++
          continue
        }
        quote = null
      }
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
    }
  }
  return { start: clamped - text.length, end: clamped, text, inQuote: quote !== null }
}

/**
 * 表「数据」页的 WHERE 过滤输入框。
 * 输入列名开头时会像 SQL 编辑器一样弹出当前表的字段候选（前缀匹配），
 * 鼠标点击或 Tab / Enter 选中；输入字符串字面量时不打扰。
 */
export function TableFilterInput({ value, columns, placeholder, onChange, onRun }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [focused, setFocused] = useState(false)
  const [caret, setCaret] = useState(value.length)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [pendingCaret, setPendingCaret] = useState<number | null>(null)

  const token = useMemo(() => tokenAt(value, caret), [value, caret])

  const suggestions = useMemo(() => {
    if (!columns.length || token.inQuote || !token.text) return []
    const keyword = token.text.toLowerCase()
    return columns
      .filter((column) => column.name.toLowerCase().startsWith(keyword))
      .sort((left, right) => {
        const leftName = left.name.toLowerCase()
        const rightName = right.name.toLowerCase()
        const leftExact = leftName === keyword ? 0 : 1
        const rightExact = rightName === keyword ? 0 : 1
        if (leftExact !== rightExact) return leftExact - rightExact
        return left.name.localeCompare(right.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
      })
  }, [columns, token])

  const showMenu = focused && open && suggestions.length > 0

  useEffect(() => {
    if (activeIndex >= suggestions.length) setActiveIndex(0)
  }, [activeIndex, suggestions.length])

  useEffect(() => {
    if (pendingCaret == null) return
    const input = inputRef.current
    if (input) {
      input.focus()
      input.setSelectionRange(pendingCaret, pendingCaret)
    }
    setPendingCaret(null)
  }, [value, pendingCaret])

  useEffect(() => {
    if (!value) setOpen(false)
  }, [value])

  const syncCaret = (input: HTMLInputElement | null) => {
    if (!input) return
    setCaret(input.selectionStart ?? input.value.length)
  }

  const applySuggestion = (name: string) => {
    const input = inputRef.current
    const start = input ? input.selectionStart ?? token.start : token.start
    const end = input ? input.selectionEnd ?? token.end : token.end
    // 只在当前标识符上替换；若用户确实选中了范围则替换选区
    const replaceStart = end > start ? start : token.start
    const replaceEnd = end > start ? end : token.end
    const next = value.slice(0, replaceStart) + name + value.slice(replaceEnd)
    onChange(next)
    setPendingCaret(replaceStart + name.length)
    setOpen(false)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (showMenu) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((index) => (index + 1) % suggestions.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((index) => (index - 1 + suggestions.length) % suggestions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const picked = suggestions[Math.min(activeIndex, suggestions.length - 1)]
        if (picked) applySuggestion(picked.name)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        return
      }
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      setOpen(false)
      onRun()
    }
  }

  return (
    <div className="table-filter-input-wrap">
      <input
        ref={inputRef}
        className="table-filter-input"
        value={value}
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value
          const nextCaret = event.target.selectionStart ?? next.length
          onChange(next)
          setCaret(nextCaret)
          setOpen(true)
          setActiveIndex(0)
        }}
        onFocus={(event) => {
          setFocused(true)
          setOpen(true)
          syncCaret(event.currentTarget)
        }}
        onBlur={() => {
          setFocused(false)
          setOpen(false)
        }}
        onSelect={(event) => {
          setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)
        }}
        onKeyDown={handleKeyDown}
        data-action="table-filter-input"
      />
      {showMenu ? (
        <div
          className="filter-suggest-menu"
          role="listbox"
          aria-label="表字段候选"
          data-action="table-filter-suggestions"
          onMouseDown={(event) => event.preventDefault()}
        >
          {suggestions.map((column, index) => (
            <button
              type="button"
              key={column.name}
              role="option"
              aria-selected={index === activeIndex}
              className={`filter-suggest-item ${index === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => applySuggestion(column.name)}
              data-action="table-filter-suggestion"
              data-column={column.name}
            >
              <Icon name="columns" size={12} />
              <span className="filter-suggest-name">{column.name}</span>
              {column.type ? <span className="filter-suggest-type">{column.type}</span> : null}
              {column.comment ? <span className="filter-suggest-comment">{column.comment}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
