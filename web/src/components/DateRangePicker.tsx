import { useMemo, useState } from 'react'
import { Icon } from './Icon'

export interface DateRange {
  start: Date | null
  end: Date | null
}

interface Props {
  /** 当前选中范围 */
  value: DateRange
  /** 确认时回调 */
  onConfirm: (range: DateRange) => void
  onClose: () => void
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

const PRESETS = [
  { key: 'today', label: '今天', days: 0 },
  { key: 'yesterday', label: '昨天', days: 1 },
  { key: '7d', label: '近 7 天', days: 6 },
  { key: '30d', label: '近 30 天', days: 29 },
]

function startOfDay(date: Date) {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy
}

function endOfDay(date: Date) {
  const copy = new Date(date)
  copy.setHours(23, 59, 59, 999)
  return copy
}

function sameDay(a: Date | null, b: Date | null) {
  if (!a || !b) return false
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function formatDate(date: Date | null) {
  if (!date) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 一个月的日历格子（周一开头） */
function monthCells(year: number, month: number) {
  const first = new Date(year, month, 1)
  // getDay(): 0=周日，转成周一开头
  const offset = (first.getDay() + 6) % 7
  const start = new Date(year, month, 1 - offset)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start)
    date.setDate(start.getDate() + index)
    return date
  })
}

function MonthPanel({
  year,
  month,
  range,
  hoverDate,
  onPick,
  onHover,
}: {
  year: number
  month: number
  range: DateRange
  hoverDate: Date | null
  onPick: (date: Date) => void
  onHover: (date: Date | null) => void
}) {
  const cells = useMemo(() => monthCells(year, month), [year, month])
  const today = new Date()

  // 预览区间：已选起点 + 悬停点
  const previewEnd = range.end ?? (range.start && hoverDate ? hoverDate : null)
  const from = range.start && previewEnd && range.start <= previewEnd ? range.start : previewEnd
  const to = range.start && previewEnd && range.start <= previewEnd ? previewEnd : range.start

  return (
    <div className="drp-month">
      <div className="drp-month-title">
        {year} 年 {month + 1} 月
      </div>
      <div className="drp-weekdays">
        {WEEKDAYS.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className="drp-grid">
        {cells.map((date) => {
          const inMonth = date.getMonth() === month
          const isStart = sameDay(date, range.start)
          const isEnd = sameDay(date, range.end)
          const inRange = from && to && date >= startOfDay(from) && date <= endOfDay(to) && !isStart && !isEnd
          const isToday = sameDay(date, today)
          return (
            <button
              key={date.toISOString()}
              type="button"
              className={[
                'drp-cell',
                inMonth ? '' : 'other-month',
                isStart ? 'range-start' : '',
                isEnd ? 'range-end' : '',
                inRange ? 'in-range' : '',
                isToday ? 'today' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => onPick(date)}
              onMouseEnter={() => onHover(date)}
              onMouseLeave={() => onHover(null)}
            >
              {date.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** 双月日历：点起点 → 点终点，也支持快捷区间 */
export function DateRangePicker({ value, onConfirm, onClose }: Props) {
  const [range, setRange] = useState<DateRange>(value)
  const [hoverDate, setHoverDate] = useState<Date | null>(null)
  // 默认显示「当前选择所在月」与下一个月
  const anchor = value.end ?? value.start ?? new Date()
  const [cursor, setCursor] = useState({ year: anchor.getFullYear(), month: anchor.getMonth() })

  const shiftMonth = (delta: number) => {
    const next = new Date(cursor.year, cursor.month + delta, 1)
    setCursor({ year: next.getFullYear(), month: next.getMonth() })
  }

  const pick = (date: Date) => {
    const day = startOfDay(date)
    // 没有起点、或起点终点都已有 → 重新开始选
    if (!range.start || (range.start && range.end)) {
      setRange({ start: day, end: null })
      return
    }
    // 已有起点：比它早就把旧的当终点
    if (day < range.start) {
      setRange({ start: day, end: range.start })
    } else {
      setRange({ start: range.start, end: day })
    }
  }

  const applyPreset = (days: number) => {
    const end = endOfDay(new Date())
    const start = startOfDay(new Date())
    start.setDate(start.getDate() - days)
    setRange({ start, end })
  }

  const nextMonth = new Date(cursor.year, cursor.month + 1, 1)

  return (
    <div className="drp-panel" data-drp-panel>
      <div className="drp-head">
        <div className="drp-presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              className="chip"
              onClick={() => applyPreset(preset.days)}
              data-drp-preset={preset.key}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="drp-nav">
          <button type="button" className="icon-btn nav-prev" onClick={() => shiftMonth(-1)} title="上个月">
            <Icon name="chevron-right" size={12} />
          </button>
          <button type="button" className="icon-btn nav-next" onClick={() => shiftMonth(1)} title="下个月">
            <Icon name="chevron-right" size={12} />
          </button>
        </div>
      </div>

      <div className="drp-months">
        <MonthPanel
          year={cursor.year}
          month={cursor.month}
          range={range}
          hoverDate={hoverDate}
          onPick={pick}
          onHover={setHoverDate}
        />
        <MonthPanel
          year={nextMonth.getFullYear()}
          month={nextMonth.getMonth()}
          range={range}
          hoverDate={hoverDate}
          onPick={pick}
          onHover={setHoverDate}
        />
      </div>

      <div className="drp-foot">
        <span className="drp-summary" data-drp-summary>
          {range.start ? formatDate(range.start) : '开始日期'}
          {' 至 '}
          {range.end ? formatDate(range.end) : '结束日期'}
        </span>
        <div className="drp-foot-actions">
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setRange({ start: null, end: null })
            }}
            data-drp-clear
          >
            清空
          </button>
          <button type="button" className="btn sm" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={!range.start}
            onClick={() => onConfirm(range.start && !range.end ? { start: range.start, end: endOfDay(range.start) } : range)}
            data-drp-confirm
          >
            确定
          </button>
        </div>
      </div>
    </div>
  )
}