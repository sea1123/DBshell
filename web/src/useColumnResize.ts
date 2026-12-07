import { useCallback, useRef, useState } from 'react'

/**
 * 表格列宽拖动。
 *
 * 用法：
 *   const { widths, startResize, reset } = useColumnResize(columns.length, (i) => 默认宽度)
 *   表头里放 <span onMouseDown={(e) => startResize(index, e)} className="col-resizer" />
 *   列宽用 widths[index]，没有值时用默认值。
 *
 * 拖动时用 window 监听，鼠标移出表格也不会中断；双击分隔条恢复自动宽度。
 */
export function useColumnResize(
  count: number,
  defaultWidth: (index: number) => number,
  { min = 60, max = 1200 }: { min?: number; max?: number } = {},
) {
  const [widths, setWidths] = useState<number[] | null>(null)
  const dragRef = useRef<{ index: number; startX: number; startWidth: number } | null>(null)

  const resolved = (index: number) => {
    const custom = widths?.[index]
    return custom && custom > 0 ? custom : defaultWidth(index)
  }

  const startResize = useCallback(
    (index: number, event: React.MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const startWidth = resolved(index)
      dragRef.current = { index, startX: event.clientX, startWidth }
      document.body.classList.add('col-resizing')

      const onMove = (moveEvent: MouseEvent) => {
        const drag = dragRef.current
        if (!drag) return
        const next = Math.min(max, Math.max(min, drag.startWidth + (moveEvent.clientX - drag.startX)))
        setWidths((prev) => {
          const base = prev ? [...prev] : Array.from({ length: count }, (_, i) => defaultWidth(i))
          while (base.length < count) base.push(defaultWidth(base.length))
          base[drag.index] = next
          return base
        })
      }
      const onUp = () => {
        dragRef.current = null
        document.body.classList.remove('col-resizing')
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [widths, count, min, max],
  )

  const reset = useCallback(() => setWidths(null), [])

  return { widths, resolved, startResize, reset }
}