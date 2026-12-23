import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ColumnMeta, EditColumnMeta } from '../types'
import { TEMPORAL_TYPES, formatNow, toInputValue, fromInputValue } from '../temporal'
import { Icon } from './Icon'
import { Menu } from './Menu'
import { useColumnResize } from '../useColumnResize'

const ROW_H = 28
const OVERSCAN = 10
const MIN_COL_W = 92
const MAX_COL_W = 340

interface Props {
  columns: ColumnMeta[]
  rows: unknown[][]
  /**
   * 显示顺序 → 原始行下标。排序后 rows 已经是显示顺序，
   * 但选中/待删除/待提交这些「行身份」必须用原始下标，否则排序会串行。
   */
  rowOrder?: number[]
  /** 当前排序列与方向（用于表头指示） */
  sort?: { column: number; direction: 'asc' | 'desc' } | null
  /** 点表头请求排序：升序 / 降序 / 取消 */
  onSortChange?: (sort: { column: number; direction: 'asc' | 'desc' } | null) => void
  onOpenValue: (payload: { column: ColumnMeta; value: unknown; rowIndex: number }) => void
  /** 该结果集是否可写回（单表 + 有主键） */
  editable?: boolean
  /** 编辑列名（真实基表列名），用于提示 */
  columnLabels?: string[]
  /** 基表列的元信息（可空、类型），用来决定空值怎么落库、时间列怎么编辑 */
  columnMeta?: EditColumnMeta[]
  /** 提交一个单元格；返回 true 表示保存成功（关掉编辑器） */
  onCommitCell?: (rowIndex: number, colIndex: number, value: unknown, original: unknown) => Promise<boolean> | boolean
  /** 暂存的修改：`row:col` → 新值，用来回显 */
  pendingMap?: Map<string, unknown>
  /** 待删除的行（原结果下标） */
  pendingDeletes?: number[]
  /** 待插入的行（渲染在真实行之后） */
  pendingInserts?: Array<{ key: string; values: Record<string, unknown> }>
  /** 改待插入行的一个字段 */
  onSetInsertValue?: (rowKey: string, column: string, value: unknown) => void
  /** 选中的行（点行号列选择，支持 Ctrl 多选与 Shift 连选） */
  selectedRows?: number[]
  /** 选择变化 */
  onSelectRows?: (rows: number[]) => void
  /** 选中的行变化时通知外层（用于「删除行」按钮） */
  onActiveRowChange?: (rowIndex: number | null) => void
  /** 拖拽选中的单元格区域（行/列都是当前显示顺序的下标） */
  cellSelection?: CellSelection | null
  /** 选中单元格区域变化 */
  onCellSelectionChange?: (selection: CellSelection | null) => void
}

/** 用鼠标拖出来的单元格矩形选区：anchor 是按下起点，focus 是当前拖到的位置 */
export interface CellSelection {
  anchorRow: number
  anchorCol: number
  focusRow: number
  focusCol: number
}

export function cellSelectionBounds(selection: CellSelection) {
  return {
    top: Math.min(selection.anchorRow, selection.focusRow),
    bottom: Math.max(selection.anchorRow, selection.focusRow),
    left: Math.min(selection.anchorCol, selection.focusCol),
    right: Math.max(selection.anchorCol, selection.focusCol),
  }
}

/**
 * 把单元格选区格式化成可直接粘贴到 Excel 的 TSV。
 * - rows 是当前显示顺序；rowOrder 是「显示行 → 原始行下标」，用于找 pendingMap 的暂存修改
 * - pendingInserts 是末尾还没保存的新行
 * - includeHeader 为 true 时，第一行是选中列的列名（表右上角「复制」按钮用）
 */
export function getCellSelectionText({
  selection,
  columns,
  rows,
  rowOrder,
  pendingMap,
  pendingInserts = [],
  columnLabels,
  includeHeader = false,
}: {
  selection: CellSelection
  columns: ColumnMeta[]
  rows: unknown[][]
  rowOrder?: number[]
  pendingMap?: Map<string, unknown>
  pendingInserts?: Array<{ values: Record<string, unknown> }>
  columnLabels?: string[]
  includeHeader?: boolean
}): { text: string; rowCount: number; colCount: number } {
  const bounds = cellSelectionBounds(selection)
  const totalRows = rows.length + pendingInserts.length
  const firstRow = Math.max(0, bounds.top)
  const lastRow = Math.min(totalRows - 1, bounds.bottom)
  const firstCol = Math.max(0, bounds.left)
  const lastCol = Math.min(columns.length - 1, bounds.right)
  if (lastRow < firstRow || lastCol < firstCol) return { text: '', rowCount: 0, colCount: 0 }

  const lines: string[] = []
  if (includeHeader) {
    lines.push(columns.slice(firstCol, lastCol + 1).map((column) => column.name).join('\t'))
  }
  for (let displayRow = firstRow; displayRow <= lastRow; displayRow += 1) {
    const cells: string[] = []
    for (let colIndex = firstCol; colIndex <= lastCol; colIndex += 1) {
      let value: unknown
      if (displayRow < rows.length) {
        const sourceRow = rowOrder ? (rowOrder[displayRow] ?? displayRow) : displayRow
        const key = `${sourceRow}:${colIndex}`
        value = pendingMap?.has(key) ? pendingMap.get(key) : rows[displayRow]?.[colIndex]
      } else {
        const insert = pendingInserts[displayRow - rows.length]
        const columnName = columnLabels?.[colIndex]
        value = insert && columnName ? insert.values[columnName] : null
      }
      cells.push(value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value))
    }
    lines.push(cells.join('\t'))
  }
  return { text: lines.join('\n'), rowCount: lastRow - firstRow + 1, colCount: lastCol - firstCol + 1 }
}

const NUMERIC_TEXT = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/

function formatCell(value: unknown): { text: string; cls: string } {
  if (value === null || value === undefined) return { text: 'NULL', cls: 'cell-null' }
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', cls: 'cell-bool' }
  if (typeof value === 'number') return { text: String(value), cls: 'cell-num' }
  // BIGINT/DECIMAL 为了不丢精度会以字符串回传，这里仍按数字右对齐
  if (typeof value === 'string') return { text: value, cls: NUMERIC_TEXT.test(value) ? 'cell-num' : '' }
  try {
    return { text: JSON.stringify(value) ?? String(value), cls: '' }
  } catch {
    return { text: String(value), cls: '' }
  }
}

function computeWidths(columns: ColumnMeta[], rows: unknown[][]): number[] {
  const sample = Math.min(rows.length, 60)
  return columns.map((column, index) => {
    let longest = Math.max(column.name.length + 3, column.type.length + 2, 8)
    for (let r = 0; r < sample; r += 1) {
      const cell = rows[r]?.[index]
      const length = cell === null || cell === undefined ? 4 : String(cell).length
      if (length > longest) longest = length
    }
    return Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(longest * 7.05) + 20))
  })
}

export function ResultGrid({
  columns,
  rows,
  rowOrder,
  sort = null,
  onSortChange,
  onOpenValue,
  editable = false,
  columnLabels,
  columnMeta,
  onCommitCell,
  onActiveRowChange,
  pendingMap,
  pendingDeletes = [],
  pendingInserts = [],
  onSetInsertValue,
  selectedRows = [],
  onSelectRows,
  cellSelection = null,
  onCellSelectionChange,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(400)
  /** 表头排序菜单：记录点了哪一列、弹在哪 */
  const [sortMenu, setSortMenu] = useState<{ column: number; x: number; y: number } | null>(null)
  const [active, setActive] = useState<{ row: number; col: number } | null>(null)
  /** row 用「原始行下标」（行身份）；displayRow 是当前显示顺序里的行位置，取原值要用它 */
  const [editing, setEditing] = useState<{ row: number; displayRow: number; col: number } | null>(null)
  const [draft, setDraft] = useState('')
  const [draftNull, setDraftNull] = useState(false)
  const [saving, setSaving] = useState(false)

  const canEdit = editable && Boolean(onCommitCell)

  const activeRowRef = useRef(onActiveRowChange)
  activeRowRef.current = onActiveRowChange
  useEffect(() => {
    activeRowRef.current?.(active?.row ?? null)
  }, [active?.row])

  const autoWidths = useMemo(() => computeWidths(columns, rows), [columns, rows])
  /** 有列注释时表头要加高一行，没注释就保持原样 */
  const hasComments = useMemo(() => columns.some((column) => Boolean(column.comment)), [columns])
  // 用户拖过的列宽优先，没拖过就用自动宽度
  const {
    resolved: columnWidth,
    startResize,
    reset: resetWidths,
  // 最小列宽放宽到 24px：表没地方时可以拖得很窄，拖动上限保持不变、随时能再拉宽
  } = useColumnResize(columns.length, (index) => autoWidths[index] ?? MIN_COL_W, { min: 24, max: 900 })
  const widths = columns.map((_, index) => columnWidth(index))
  /**
   * 表格显式宽度 = 行号列 + 所有数据列。
   * 只用 width:max-content 时浏览器会把表头文字的最小宽度算进去，
   * 列宽拉到很小（比如 24px）实际也缩不下去；显式给宽度后 table-layout:fixed
   * 才会真正按 colgroup 的列宽走，剩余空间仍由末尾的填充列吃掉。
   */
  const tableWidth = 52 + widths.reduce((sum, width) => sum + width, 0)

  /** Shift 连选的锚点（上一次点行号的行） */
  const anchorRowRef = useRef<number | null>(null)
  /** 拖拽连选状态：按下的锚点行 + 是否追加（Ctrl） */
  const dragRef = useRef<{ anchor: number; additive: boolean; moved: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  /** 单元格拖选：按下鼠标后移动经过其它格时更新 focus */
  const cellDragRef = useRef(false)
  const selectionRef = useRef<CellSelection | null>(cellSelection ?? null)
  selectionRef.current = cellSelection ?? null
  const cellSelectionChangeRef = useRef(onCellSelectionChange)
  cellSelectionChangeRef.current = onCellSelectionChange
  const applyCellSelection = useCallback((next: CellSelection | null) => {
    selectionRef.current = next
    cellSelectionChangeRef.current?.(next)
  }, [])
  const selectionRange = useMemo(
    () => (cellSelection ? cellSelectionBounds(cellSelection) : null),
    [cellSelection],
  )

  const rangeBetween = useCallback((a: number, b: number) => {
    const from = Math.min(a, b)
    const to = Math.max(a, b)
    const span: number[] = []
    for (let i = from; i <= to; i += 1) span.push(i)
    return span
  }, [])

  /** 点行号：普通点选单行，Ctrl 切换，Shift 从锚点连选 */
  const handleRowNumberClick = useCallback(
    (rowIndex: number, event: React.MouseEvent) => {
      if (!onSelectRows) return
      const additive = event.ctrlKey || event.metaKey
      const range = event.shiftKey && anchorRowRef.current != null

      if (range) {
        const span = rangeBetween(anchorRowRef.current as number, rowIndex)
        onSelectRows(additive ? [...new Set([...selectedRows, ...span])] : span)
        return
      }

      anchorRowRef.current = rowIndex
      if (additive) {
        onSelectRows(
          selectedRows.includes(rowIndex)
            ? selectedRows.filter((index) => index !== rowIndex)
            : [...selectedRows, rowIndex],
        )
      } else {
        onSelectRows(selectedRows.length === 1 && selectedRows[0] === rowIndex ? [] : [rowIndex])
      }
    },
    [onSelectRows, rangeBetween, selectedRows],
  )

  /** 按下行号：开始一段可能的拖拽；不拖就是普通点选 */
  const handleRowNumberMouseDown = useCallback(
    (rowIndex: number, event: React.MouseEvent) => {
      if (!onSelectRows || event.button !== 0) return
      // 阻止浏览器默认的文本拖选，否则会选到单元格文字
      event.preventDefault()
      // 整行选择和单元格选区互斥，避免两套蓝底同时出现
      cellDragRef.current = false
      if (selectionRef.current) applyCellSelection(null)

      if (event.shiftKey) {
        handleRowNumberClick(rowIndex, event)
        return
      }

      const additive = event.ctrlKey || event.metaKey
      dragRef.current = { anchor: rowIndex, additive, moved: false }
      anchorRowRef.current = rowIndex
      setDragging(true)
      if (additive) {
        onSelectRows(
          selectedRows.includes(rowIndex)
            ? selectedRows.filter((index) => index !== rowIndex)
            : [...selectedRows, rowIndex],
        )
      } else {
        onSelectRows([rowIndex])
      }
    },
    [applyCellSelection, handleRowNumberClick, onSelectRows, selectedRows],
  )

  /** 拖到某一行：实时把选择更新成锚点到当前行 */
  const handleRowMouseEnter = useCallback(
    (rowIndex: number) => {
      const drag = dragRef.current
      if (!drag || !onSelectRows) return
      if (rowIndex === drag.anchor && !drag.moved) return
      drag.moved = true
      const span = rangeBetween(drag.anchor, rowIndex)
      onSelectRows(drag.additive ? [...new Set([...selectedRows, ...span])].sort((a, b) => a - b) : span)
    },
    [onSelectRows, rangeBetween, selectedRows],
  )

  // 鼠标在哪松手都要结束拖拽（可能松在表格外）
  useEffect(() => {
    const stop = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setDragging(false)
      cellDragRef.current = false
    }
    const stopCellDrag = () => {
      cellDragRef.current = false
    }
    window.addEventListener('mouseup', stop)
    window.addEventListener('mouseup', stopCellDrag)
    window.addEventListener('blur', stop)
    window.addEventListener('blur', stopCellDrag)
    return () => {
      window.removeEventListener('mouseup', stop)
      window.removeEventListener('mouseup', stopCellDrag)
      window.removeEventListener('blur', stop)
      window.removeEventListener('blur', stopCellDrag)
    }
  }, [])

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => setViewportHeight(el.clientHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setScrollTop(0)
    setActive(null)
    setEditing(null)
    cellDragRef.current = false
    selectionRef.current = null
    cellSelectionChangeRef.current?.(null)
    if (wrapRef.current) wrapRef.current.scrollTop = 0
  }, [rows, columns])

  /** 按下一格：开始单元格拖选（支持 Shift 从已有锚点扩大选区） */
  const handleCellMouseDown = useCallback(
    (displayRow: number, sourceRow: number, colIndex: number, event: React.MouseEvent) => {
      if (event.button !== 0) return
      const target = event.target as HTMLElement | null
      // 编辑中的输入框 / NULL 按钮保留自己的鼠标行为
      if (target?.closest?.('.cell-editor')) return
      if (editing && editing.row === sourceRow && editing.col === colIndex) return
      // 阻止浏览器进入文字选择状态：整块拖选由单元格自己处理
      event.preventDefault()
      wrapRef.current?.focus({ preventScroll: true })

      const current = selectionRef.current
      let next: CellSelection
      if (event.shiftKey && current) {
        next = { ...current, focusRow: displayRow, focusCol: colIndex }
      } else {
        next = {
          anchorRow: displayRow,
          anchorCol: colIndex,
          focusRow: displayRow,
          focusCol: colIndex,
        }
        // 点方格选择时清掉整行选择
        if (selectedRows.length) onSelectRows?.([])
      }
      cellDragRef.current = true
      applyCellSelection(next)
      setActive({ row: sourceRow, col: colIndex })
    },
    [applyCellSelection, editing, onSelectRows, selectedRows],
  )

  /** 拖过其它格：实时更新选区终点 */
  const handleCellMouseEnter = useCallback(
    (displayRow: number, colIndex: number) => {
      if (!cellDragRef.current) return
      const current = selectionRef.current
      if (!current) return
      if (current.focusRow === displayRow && current.focusCol === colIndex) return
      applyCellSelection({ ...current, focusRow: displayRow, focusCol: colIndex })
    },
    [applyCellSelection],
  )

  const beginEdit = useCallback(
    (displayRowIndex: number, rowIndex: number, colIndex: number) => {
      // 待插入行取本地草稿；已有行取真实值（暂存的修改在 display 上体现，编辑时仍以库里为准重开）
      let value: unknown
      if (rowIndex >= rows.length) {
        const insert = pendingInserts[rowIndex - rows.length]
        const columnName = columnLabels?.[colIndex]
        value = insert && columnName ? insert.values[columnName] : undefined
      } else {
        const pendingKey = `${rowIndex}:${colIndex}`
        value = pendingMap?.has(pendingKey)
          ? pendingMap.get(pendingKey)
          // rows 是「当前显示顺序」；排序后 displayRowIndex 和原始 rowIndex 不是同一个数
          : rows[displayRowIndex]?.[colIndex]
      }
      setDraftNull(value === null || value === undefined)
      setDraft(value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value))
      setEditing({ row: rowIndex, displayRow: displayRowIndex, col: colIndex })
      setActive({ row: rowIndex, col: colIndex })
    },
    [columnLabels, pendingInserts, pendingMap, rows],
  )

  const cancelEdit = useCallback(() => {
    setEditing(null)
    setSaving(false)
  }, [])

  const commitEdit = useCallback(async (explicit?: { value: unknown }) => {
    if (!editing || !onCommitCell) return

    // 这一列的类型信息（没有就退回原来的纯文本行为）
    const meta = columnMeta?.find((item) => item.name === columnLabels?.[editing.col])
    const isTemporal = Boolean(meta && TEMPORAL_TYPES.has(meta.dataType))

    /**
     * 空值落库规则：
     *  - 可空列留空 → NULL
     *  - 非空列留空 → 空字符串（不静默塞 NULL，让约束自己报错）
     *  - 时间列留空 → 当前时间
     */
    let value: unknown
    if (explicit) {
      value = explicit.value
    } else if (isTemporal) {
      value = draft.trim() ? draft.trim() : formatNow(meta!.dataType)
    } else if (draftNull || draft === '') {
      value = meta ? (meta.nullable ? null : '') : null
    } else {
      value = draft
    }

    // 待插入行：改的是本地草稿，不是已有数据
    if (editing.row >= rows.length) {
      const insert = pendingInserts[editing.row - rows.length]
      const columnName = columnLabels?.[editing.col]
      if (insert && columnName && onSetInsertValue) {
        onSetInsertValue(insert.key, columnName, value)
        setEditing(null)
      }
      return
    }

    // 记入「待保存」，不直接落库；保存由外层统一做
    // 乐观锁的旧值同样按显示行取，避免排序后拿成别的行
    await onCommitCell(editing.row, editing.col, value, rows[editing.displayRow]?.[editing.col] ?? null)
    setEditing(null)
  }, [
    columnLabels,
    columnMeta,
    draft,
    draftNull,
    editing,
    onCommitCell,
    onSetInsertValue,
    pendingInserts,
    rows,
  ])

  const total = rows.length + pendingInserts.length
  const visibleCount = Math.ceil(viewportHeight / ROW_H) + OVERSCAN * 2
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const end = Math.min(total, start + visibleCount)
  // 真实行与待插入行拼在一起渲染，虚拟化按总行数算
  const slice: Array<{ row: unknown[]; insertKey?: string }> = [
    ...rows.slice(start, Math.min(end, rows.length)).map((row) => ({ row })),
    ...pendingInserts
      .slice(Math.max(0, start - rows.length), Math.max(0, end - rows.length))
      .map((insert) => ({ row: [] as unknown[], insertKey: insert.key })),
  ]

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (editing) return // 编辑中，按键交给输入框
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        // 多选方格时复制整个选区（不带列名）；只选了一格时也是同样的 TSV 规则
        let selection = cellSelection
        if (!selection && active) {
          const displayRow =
            active.row >= rows.length
              ? active.row
              : rowOrder
                ? (() => {
                    const found = rowOrder.indexOf(active.row)
                    return found >= 0 ? found : active.row
                  })()
                : active.row
          selection = {
            anchorRow: displayRow,
            anchorCol: active.col,
            focusRow: displayRow,
            focusCol: active.col,
          }
        }
        if (selection) {
          const { text } = getCellSelectionText({
            selection,
            columns,
            rows,
            rowOrder,
            pendingMap,
            pendingInserts,
            columnLabels,
            includeHeader: false,
          })
          void navigator.clipboard.writeText(text)
          event.preventDefault()
          return
        }
      }
      if (!active) return
      const move = (dRow: number, dCol: number) => {
        const nextRow = Math.min(total - 1, Math.max(0, active.row + dRow))
        const nextCol = Math.min(columns.length - 1, Math.max(0, active.col + dCol))
        setActive({ row: nextRow, col: nextCol })
        const el = wrapRef.current
        if (!el) return
        const rowTop = nextRow * ROW_H
        const rowBottom = rowTop + ROW_H
        if (rowTop < el.scrollTop) el.scrollTop = rowTop
        else if (rowBottom > el.scrollTop + el.clientHeight - 42) el.scrollTop = rowBottom - el.clientHeight + 42
        event.preventDefault()
      }
      if (event.key === 'ArrowDown') move(1, 0)
      else if (event.key === 'ArrowUp') move(-1, 0)
      else if (event.key === 'ArrowLeft') move(0, -1)
      else if (event.key === 'ArrowRight') move(0, 1)
      else if (event.key === 'PageDown') move(Math.floor(viewportHeight / ROW_H), 0)
      else if (event.key === 'PageUp') move(-Math.floor(viewportHeight / ROW_H), 0)
    },
    [
      active,
      cellSelection,
      columnLabels,
      columns,
      editing,
      pendingInserts,
      pendingMap,
      rowOrder,
      rows,
      total,
      viewportHeight,
    ],
  )

  return (
    <div
      className={`grid-wrap ${dragging ? 'is-row-dragging' : ''}`}
      ref={wrapRef}
      tabIndex={0}
      onScroll={(event) => setScrollTop((event.target as HTMLDivElement).scrollTop)}
      onKeyDown={handleKeyDown}
    >
      <table className={`grid${hasComments ? ' has-col-comments' : ''}`} style={{ width: tableWidth }}>
        <colgroup>
          <col style={{ width: 52 }} />
          {widths.map((width, index) => (
            <col key={index} style={{ width }} />
          ))}
          {/* 吃掉剩余宽度，避免 table-layout: fixed 把 data 列拉宽 */}
          <col />
        </colgroup>
        <thead>
          <tr>
            <th className="rownum">#</th>
            {columns.map((column, index) => {
              const isSorted = sort?.column === index
              return (
                <th
                  key={`${column.name}-${index}`}
                  className={`sortable-th ${isSorted ? 'sorted' : ''}`}
                  title={`${column.name} · ${column.type}${onSortChange ? '\n点击选择排序方式' : ''}`}
                  onClick={(event) => {
                    if (!onSortChange) return
                    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                    setSortMenu({ column: index, x: rect.left, y: rect.bottom })
                  }}
                  data-sortable={onSortChange ? '1' : undefined}
                >
                  <div className="th-inner">
                    <span>{column.name}</span>
                    {isSorted ? (
                      <span className="sort-mark" aria-label={sort?.direction === 'asc' ? '升序' : '降序'}>
                        {sort?.direction === 'asc' ? '▲' : '▼'}
                      </span>
                    ) : null}
                    <span className="col-type">{column.type}</span>
                    {column.comment ? (
                      <span className="col-comment" title={column.comment}>
                        {column.comment}
                      </span>
                    ) : null}
                  </div>
                  <span
                    className="col-resizer"
                    title="拖动调整列宽，双击恢复自动宽度"
                    onMouseDown={(event) => startResize(index, event)}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => {
                      event.stopPropagation()
                      resetWidths()
                    }}
                    data-col-resizer={index}
                  />
                </th>
              )
            })}
            <th className="filler-head" aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
          {start > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={columns.length + 2} style={{ height: start * ROW_H, padding: 0, border: 'none' }} />
            </tr>
          ) : null}
          {slice.map((entry, offset) => {
            const rowIndex = start + offset
            const row = entry.row
            const isNewRow = Boolean(entry.insertKey)
            // 排序后显示顺序和原始下标不同：行身份（选中/待删/待提交）一律用原始下标
            const sourceRow = isNewRow ? rowIndex : (rowOrder ? (rowOrder[rowIndex] ?? rowIndex) : rowIndex)
            const isDeleted = !isNewRow && pendingDeletes.includes(sourceRow)
            const isSelected = selectedRows.includes(sourceRow)
            return (
              <tr
                key={rowIndex}
                className={`${isNewRow ? 'row-pending-insert' : ''} ${isDeleted ? 'row-pending-delete' : ''} ${
                  isSelected ? 'row-selected' : ''
                }`}
                onMouseEnter={() => {
                  if (!isNewRow) handleRowMouseEnter(sourceRow)
                }}
              >
                <td
                  className="rownum"
                  title={isNewRow ? '待插入的新行 · 点击选中后可按「删除」移除' : '点击选中整行 · Ctrl 多选 · Shift 连选 · 按住拖动可连选'}
                  onMouseDown={(event) => {
                    handleRowNumberMouseDown(sourceRow, event)
                  }}
                  onClick={(event) => {
                    event.stopPropagation()
                    // 按下的瞬间已经决定选择；这里只处理"没拖动过"的收尾
                    if (dragRef.current?.moved) return
                  }}
                >
                  {isNewRow ? '+' : rowIndex + 1}
                </td>
                {columns.map((column, colIndex) => {
                  const columnName = columnLabels?.[colIndex]
                  // 待插入行显示本地草稿值
                  const insert = isNewRow
                    ? pendingInserts.find((item) => item.key === entry.insertKey)
                    : undefined
                  const insertValue =
                    insert && columnName && Object.prototype.hasOwnProperty.call(insert.values, columnName)
                      ? insert.values[columnName]
                      : undefined
                  const cell = isNewRow
                    ? formatCell(insertValue === undefined ? null : insertValue)
                    : formatCell(row[colIndex])
                  const isFocused = active?.row === sourceRow && active?.col === colIndex
                  const isEditing = editing?.row === sourceRow && editing?.col === colIndex
                  // 暂存的修改优先显示，并高亮标出来（保存前只改本地）
                  const pendingKey = `${sourceRow}:${colIndex}`
                  const hasPending = !isNewRow && (pendingMap?.has(pendingKey) ?? false)
                  const shown = hasPending ? formatCell(pendingMap!.get(pendingKey)) : cell
                  const isCellSelected = Boolean(
                    selectionRange &&
                      rowIndex >= selectionRange.top &&
                      rowIndex <= selectionRange.bottom &&
                      colIndex >= selectionRange.left &&
                      colIndex <= selectionRange.right,
                  )
                  return (
                    <td
                      key={colIndex}
                      data-row-index={rowIndex}
                      data-col-index={colIndex}
                      className={`${shown.cls} ${isFocused ? 'focused-cell' : ''} ${
                        isEditing ? 'editing-cell' : ''
                      } ${hasPending ? 'pending-cell' : ''} ${isCellSelected ? 'cell-selected' : ''}`}
                      title={
                        isEditing
                          ? undefined
                          : hasPending
                            ? `未保存：${shown.text}（原值 ${cell.text}）`
                            : shown.text.length > 60
                              ? shown.text.slice(0, 400)
                              : undefined
                      }
                      onClick={(event) => {
                        // 编辑中不要抢焦点，否则输入框 onBlur 会把编辑器关掉
                        if (isEditing) return
                        setActive({ row: sourceRow, col: colIndex })
                        wrapRef.current?.focus({ preventScroll: true })
                      }}
                      onMouseDown={(event) => handleCellMouseDown(rowIndex, sourceRow, colIndex, event)}
                      onMouseEnter={() => handleCellMouseEnter(rowIndex, colIndex)}
                      onDoubleClick={() => {
                        if (canEdit) beginEdit(rowIndex, sourceRow, colIndex)
                        else onOpenValue({ column, value: row[colIndex], rowIndex: sourceRow })
                      }}
                    >
                      {isEditing ? (
                        <div className="cell-editor">
                          {(() => {
                            const meta = columnMeta?.find((item) => item.name === columnLabels?.[colIndex])
                            const temporal = meta && TEMPORAL_TYPES.has(meta.dataType)
                            if (!temporal) {
                              return (
                                <input
                                  className="cell-input"
                                  autoFocus
                                  value={draftNull ? '' : draft}
                                  placeholder={draftNull ? 'NULL' : ''}
                                  disabled={saving}
                                  onChange={(event) => {
                                    setDraft(event.target.value)
                                    setDraftNull(false)
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault()
                                      void commitEdit()
                                    } else if (event.key === 'Escape') {
                                      event.preventDefault()
                                      cancelEdit()
                                    }
                                  }}
                                  onBlur={() => {
                                    if (saving) return
                                    // 点到别处（失焦）就记账，不用按回车
                                    void commitEdit()
                                  }}
                                />
                              )
                            }
                            // 时间列：用浏览器原生日期/时间控件，选完直接暂存
                            const inputType =
                              meta!.dataType === 'date'
                                ? 'date'
                                : meta!.dataType === 'time'
                                  ? 'time'
                                  : 'datetime-local'
                            return (
                              <input
                                type={inputType}
                                step="1"
                                className="cell-input temporal-input"
                                autoFocus
                                value={toInputValue(draft, meta!.dataType)}
                                disabled={saving}
                                data-cell-type={inputType}
                                onChange={(event) => {
                                  setDraft(fromInputValue(event.target.value, meta!.dataType))
                                  setDraftNull(false)
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault()
                                    void commitEdit()
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault()
                                    cancelEdit()
                                  }
                                }}
                                onBlur={() => {
                                  if (saving) return
                                  // 点到别处（失焦）就记账，不用按回车
                                  void commitEdit()
                                }}
                              />
                            )
                          })()}
                          <button
                            type="button"
                            className={`cell-null-btn ${draftNull ? 'on' : ''}`}
                            title={draftNull ? '当前将保存为 NULL，输入内容可取消' : '设为 NULL'}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              setDraftNull(true)
                              setDraft('')
                              // 点 NULL 直接记入待保存，不用再按回车
                              void commitEdit({ value: null })
                            }}
                          >
                            NULL
                          </button>
                        </div>
                      ) : (
                        shown.text
                      )}
                    </td>
                  )
                })}
                <td className="filler-cell" aria-hidden="true" />
              </tr>
            )
          })}
          {end < total ? (
            <tr aria-hidden="true">
              <td colSpan={columns.length + 2} style={{ height: (total - end) * ROW_H, padding: 0, border: 'none' }} />
            </tr>
          ) : null}
        </tbody>
      </table>
      {total === 0 ? (
        <div className="grid-empty">
          <div>查询成功，没有返回任何行</div>
        </div>
      ) : null}

      {sortMenu ? (
        <Menu
          x={sortMenu.x}
          y={sortMenu.y}
          minWidth={150}
          onClose={() => setSortMenu(null)}
          items={[
            {
              label: '升序排序',
              icon: 'chevron-up',
              onClick: () => onSortChange?.({ column: sortMenu.column, direction: 'asc' }),
            },
            {
              label: '降序排序',
              icon: 'chevron-down',
              onClick: () => onSortChange?.({ column: sortMenu.column, direction: 'desc' }),
            },
            { separator: true, label: '' },
            {
              label: '移除排序',
              icon: 'close',
              disabled: !sort,
              onClick: () => onSortChange?.(null),
            },
          ]}
        />
      ) : null}
    </div>
  )
}

/** 把结果导出成 CSV（带 BOM，Excel 打开不乱码） */
export function downloadCsv(filename: string, columns: ColumnMeta[], rows: unknown[][]) {
  const escape = (value: unknown) => {
    if (value === null || value === undefined) return ''
    const text = typeof value === 'string' ? value : String(value)
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`
    return text
  }
  const lines = [columns.map((c) => escape(c.name)).join(',')]
  for (const row of rows) {
    lines.push(columns.map((_, i) => escape(row[i])).join(','))
  }
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 复制为 TSV，方便直接粘到 Excel */
export function copyAsText(columns: ColumnMeta[], rows: unknown[][]) {
  const cell = (value: unknown) => (value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value))
  const lines = [columns.map((c) => c.name).join('\t')]
  for (const row of rows) lines.push(columns.map((_, i) => cell(row[i])).join('\t'))
  return navigator.clipboard.writeText(lines.join('\n'))
}
