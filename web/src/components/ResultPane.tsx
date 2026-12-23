import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { PendingEdit, PendingRowChanges, QueryTab, StatementResult } from '../types'
import { Icon } from './Icon'
import { TEMPORAL_TYPES, formatNow } from '../temporal'
import { ResultGrid, copyAsText, getCellSelectionText } from './ResultGrid'
import type { CellSelection } from './ResultGrid'
import { CopyRowsDialog } from './CopyRowsDialog'
import { useToast } from './Toast'

interface Props {
  tab: QueryTab
  onOpenValue: (payload: { column: { name: string; type: string }; value: unknown; rowIndex: number }) => void
  /** 编辑一个单元格：只暂存，点「保存」才落库 */
  onStageEdit?: (statementIndex: number, rowIndex: number, colIndex: number, value: unknown, original: unknown) => void
  /** 丢弃这个标签页里所有未保存的修改 */
  onDiscardEdits?: () => void
  /** 保存所有暂存的修改（单元格 + 新增行 + 删除行） */
  onSaveEdits?: () => Promise<void> | void
  /** 未保存的修改（用于回显与计数） */
  pending?: PendingEdit[]
  /** 未保存的行级改动 */
  pendingRows?: PendingRowChanges
  saving?: boolean
  /** 加一个空白待插入行 */
  /** 新增行；initial 是预填的初值（时间列默认当前时间） */
  onAddRow?: (statementIndex: number, initial?: Record<string, unknown>) => void
  /** 移除一个尚未保存的新行（还没进库，直接丢弃草稿） */
  onRemoveInsert?: (statementIndex: number, rowKey: string) => void
  /** 改待插入行的字段 */
  onSetRowValue?: (rowKey: string, column: string, value: unknown) => void
  /** 标记/取消一行待删除 */
  onToggleDelete?: (statementIndex: number, rowIndex: number) => void
  /**
   * 表标签页：把「数据 / 结构」切换按钮塞进结果头，
   * 这一行就兼作表视图的工具栏（隐藏「结果 N」页签与行数信息）
   */
  headStart?: ReactNode
  /** 表标签页：过滤条件输入栏（在「数据 / 结构」这一行下面） */
  filterBar?: ReactNode
  /** 过滤条件执行失败的原因：浮在表格右下角，当前数据保留 */
  filterError?: string
  onDismissFilterError?: () => void
  /** 驱动能力不足导致只读时的说明（优先于主键/查询形状的判断） */
  readonlyReason?: string | null
  /** 「复制到表中」写完后通知外层（刷新已经打开的目标表标签） */
  onRowsCopied?: (target: {
    connectionId: string
    database: string
    schema: string
    table: string
    inserted: number
  }) => void
}

function statementLabel(result: StatementResult, index: number): string {
  if (result.kind === 'rows') return `结果 ${index + 1}`
  if (result.kind === 'command') return `消息 ${index + 1}`
  return `错误 ${index + 1}`
}

/** 失败概述里显示的错误信息首行（太长就截断） */
function firstLine(text?: string): string {
  if (!text) return ''
  const line = text.split('\n')[0].trim()
  return line.length > 80 ? `${line.slice(0, 80)}…` : line
}

export function ResultPane({
  tab,
  onOpenValue,
  onStageEdit,
  onDiscardEdits,
  onSaveEdits,
  pending = [],
  pendingRows = { inserts: [], deletes: [] },
  saving = false,
  onAddRow,
  onRemoveInsert,
  onSetRowValue,
  onToggleDelete,
  headStart,
  filterBar,
  filterError,
  onDismissFilterError,
  readonlyReason,
  onRowsCopied,
}: Props) {
  const toast = useToast()
  const [activeIndex, setActiveIndex] = useState(0)
  /** 是否正在看「失败」汇总页 */
  const [showFailures, setShowFailures] = useState(false)
  const [activeRow, setActiveRow] = useState<number | null>(null)
  /** 点行号选中的行（可为多行），删除按钮作用于这些行 */
  const [selectedRows, setSelectedRows] = useState<number[]>([])
  /** 拖拽选中的单元格区域（显示顺序下标） */
  const [cellSelection, setCellSelection] = useState<CellSelection | null>(null)
  /** 当前排序（点表头选升/降序），换结果集时清空 */
  const [sort, setSort] = useState<{ column: number; direction: 'asc' | 'desc' } | null>(null)
  /** 「复制到表中」弹窗：点击时把选中的行快照下来 */
  const [copyToTable, setCopyToTable] = useState<{
    columns: string[]
    sourceColumns?: string[]
    rows: unknown[][]
    sourceLabel?: string
  } | null>(null)

  const response = tab.response
  const statements = useMemo(() => response?.statements ?? [], [response])
  // 只在语句条数变化时重新定位结果页；单元格写回只改 rows，不该让界面跳走
  const statementCount = statements.length

  const resolvedIndex = Math.min(activeIndex, Math.max(0, statements.length - 1))
  const active = statements[resolvedIndex]

  /** 失败的语句（多语句脚本「遇错继续」时会攒下多条） */
  const failures = useMemo(() => statements.filter((statement) => statement.status === 'error'), [statements])
  /** 成功的语句（失败页左栏 / 消息页都按「默认摘要、点击展开」展示） */
  const successes = useMemo(
    () => statements.map((statement, index) => ({ statement, index })).filter(({ statement }) => statement.status !== 'error'),
    [statements],
  )
  const successCount = successes.length
  /** 数据结果「结果 N」页签是否存在；存在时失败页保留页签栏，否则只显示分栏内容 */
  const hasRowResults = useMemo(() => statements.some((statement) => statement.kind === 'rows'), [statements])
  /** 展开了详细信息的成功语句（键 = 前缀 + 语句下标 + 序号） */
  const [expandedSuccess, setExpandedSuccess] = useState<string | null>(null)
  /** 展开了完整描述的那条失败（键 = 语句下标 + 序号） */
  const [expandedFailure, setExpandedFailure] = useState<string | null>(null)
  // 结果刷新后如果已经没有失败项，自动退出失败页
  useEffect(() => {
    if (!failures.length) setShowFailures(false)
  }, [failures.length])

  useEffect(() => {
    const list = tab.response?.statements ?? []
    const rowsIndex = list.findIndex((statement) => statement.kind === 'rows')
    const errorIndex = list.findIndex((statement) => statement.status === 'error')
    const errorCount = list.filter((statement) => statement.status === 'error').length
    // 全失败时直接停在「失败」汇总页；有成功的结果则先看数据，失败页签仍在
    setShowFailures(errorCount > 0 && rowsIndex < 0)
    setActiveIndex(rowsIndex >= 0 ? rowsIndex : errorIndex >= 0 ? errorIndex : 0)
    // 依赖 statementCount 而不是整个 response，避免写回一格就重置视图
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.runSeq, statementCount])

  // 结果变了，之前的行选择就没意义了
  useEffect(() => {
    setSelectedRows([])
    setCellSelection(null)
    setSort(null)
    setExpandedFailure(null)
    setExpandedSuccess(null)
  }, [tab.runSeq])

  // 切换「结果 N」页签时，之前结果集里的单元格选区也清掉
  useEffect(() => {
    setCellSelection(null)
  }, [resolvedIndex])

  const rows = active?.kind === 'rows' ? active.rows ?? [] : []
  const columns = active?.kind === 'rows' ? active.columns ?? [] : []

  /**
   * 点表头排序：client-side 排当前已加载的行（不重跑 SQL）。
   * 保存的是「显示顺序 → 原始下标」，选中/待删除/待提交仍然按原始下标走。
   */
  const sorted = useMemo(() => {
    if (!sort || !rows.length) return { rows, order: null as number[] | null }
    const index = sort.column
    const direction = sort.direction === 'asc' ? 1 : -1
    const order = rows.map((_, position) => position)
    order.sort((left, right) => {
      const a = rows[left]?.[index]
      const b = rows[right]?.[index]
      // NULL / undefined 恒定排最后（升降序都一样，和 Navicat 习惯一致）
      const aEmpty = a === null || a === undefined || a === ''
      const bEmpty = b === null || b === undefined || b === ''
      if (aEmpty && bEmpty) return left - right
      if (aEmpty) return 1
      if (bEmpty) return -1
      const aNum = typeof a === 'number' ? a : Number(a)
      const bNum = typeof b === 'number' ? b : Number(b)
      const bothNumeric =
        (typeof a === 'number' || (typeof a === 'string' && a.trim() !== '' && Number.isFinite(aNum))) &&
        (typeof b === 'number' || (typeof b === 'string' && b.trim() !== '' && Number.isFinite(bNum)))
      if (bothNumeric) return (aNum - bNum) * direction
      return String(a).localeCompare(String(b), 'zh-CN', { numeric: true, sensitivity: 'base' }) * direction
    })
    return { rows: order.map((position) => rows[position]), order }
  }, [rows, sort])

  /** 有主键的单表结果才允许写回 */
  const editContext = active?.kind === 'rows' ? active.edit ?? null : null
  const canEdit = Boolean(editContext && editContext.primaryKey.length > 0 && onStageEdit)

  /** 这个结果页当前暂存的修改（换页签不会串） */
  const pendingForActive = useMemo(
    () => pending.filter((edit) => edit.statementIndex === resolvedIndex),
    [pending, resolvedIndex],
  )
  const pendingMap = useMemo(() => {
    const map = new Map<string, unknown>()
    for (const edit of pendingForActive) map.set(`${edit.rowIndex}:${edit.colIndex}`, edit.value)
    return map
  }, [pendingForActive])

  /** 待保存的总数：单元格修改 + 新增行 + 删除行 */
  const totalPending = pendingForActive.length + pendingRows.inserts.length + pendingRows.deletes.length

  /** 删除按钮作用的行：优先用行号选中的多行，没选就退回光标所在行 */
  const rawTargets = selectedRows.length ? selectedRows : activeRow != null ? [activeRow] : []
  // 待插入行的下标是 rows.length + n，它们还没进库，删除就是直接移除草稿
  const activeInserts = pendingRows.inserts.filter((row) => row.statementIndex === resolvedIndex)
  const insertTargets = rawTargets
    .filter((index) => index >= rows.length)
    .map((index) => activeInserts[index - rows.length])
    .filter(Boolean)
  const deleteTargets = rawTargets.filter((index) => index < rows.length)
  const allMarked = deleteTargets.length > 0 && deleteTargets.every((row) => pendingRows.deletes.includes(row))
  const editBlockedReason = readonlyReason
    ? readonlyReason
    : !editContext
      ? '只有「整张表 / 单表列查询」的结果才能直接改；带 join、聚合、别名的结果不支持'
      : editContext.primaryKey.length === 0
        ? `表 ${editContext.table} 没有主键，无法定位要改的行（可以写 UPDATE 语句）`
        : null

  const copyRows = async () => {
    if (!columns.length) return
    try {
      // 拖选了单元格区域：只复制选中区域，并带所选列的列名
      if (cellSelection) {
        const copied = getCellSelectionText({
          selection: cellSelection,
          columns,
          rows: sorted.rows,
          rowOrder: sorted.order ?? undefined,
          pendingMap,
          pendingInserts: activeInserts,
          columnLabels: editContext?.columns,
          includeHeader: true,
        })
        if (!copied.rowCount) return
        await navigator.clipboard.writeText(copied.text)
        toast.ok(`已复制 ${copied.rowCount} 行 × ${copied.colCount} 列（带列名）`)
        return
      }
      // 有行选择就只复制选中的行，没选就复制全部
      if (selectedRows.length) {
        const picked = selectedRows
          .slice()
          .sort((a, b) => a - b)
          .map((index) => rows[index])
          .filter(Boolean)
        await copyAsText(columns, picked)
        toast.ok(`已复制选中的 ${picked.length} 行（可直接粘贴到 Excel）`)
        return
      }
      await copyAsText(columns, rows)
      toast.ok(`已复制 ${rows.length} 行（可直接粘贴到 Excel）`)
    } catch {
      toast.err('复制失败：浏览器拒绝了剪贴板访问')
    }
  }

  /** 复制到另一张表：有行选择就只拿选中的行，没选就把全部行带过去（弹窗里会标出多少行） */
  const openCopyRows = () => {
    if (!columns.length || !rows.length) return
    const picked = selectedRows.length
      ? selectedRows
          .slice()
          .sort((a, b) => a - b)
          .map((index) => rows[index])
          .filter(Boolean)
      : rows
    if (!picked.length) {
      toast.info('选中的是还没保存的新行，先把新行保存后再复制')
      return
    }
    setCopyToTable({
      columns: columns.map((column) => column.name),
      sourceColumns: editContext?.columns,
      rows: picked,
      sourceLabel: tab.kind === 'table' ? tab.table || tab.title : tab.title,
    })
  }

  /** 行数信息：查询标签页显示在结果头右侧 */
  const rowInfo =
    active?.kind === 'rows' ? (
      <span className="result-info">
        {active.rowCount ?? 0} 行 · {columns.length} 列 · {active.elapsedMs}ms
      </span>
    ) : null

  /** 不可编辑的结果给个「只读」提示（驱动能力不足时即使没有 editContext 也提示） */
  const readonlyBadge =
    active?.kind === 'rows' && !canEdit && (editContext || readonlyReason) ? (
      <span
        className="result-info"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
        title={editBlockedReason ?? ''}
      >
        <Icon name="lock" size={12} /> 只读
      </span>
    ) : null

  /** 表编辑按钮：表标签页和查询标签页共用 */
  const editButtons =
    active?.kind === 'rows' && canEdit ? (
      <>
        <button
          className="btn sm"
          onClick={() => {
            /**
             * 新增行时把「时间列」预填成当前时间。
             * 只有带 DEFAULT CURRENT_TIMESTAMP 的列 MySQL 会自己填，
             * 其它时间列（例如 complete_time）不预填就是 NULL。
             */
            const initial: Record<string, unknown> = {}
            for (const meta of editContext?.columnMeta ?? []) {
              const type = String(meta.dataType || '').toLowerCase()
              if (TEMPORAL_TYPES.has(type)) initial[meta.name] = formatNow(type)
            }
            onAddRow?.(resolvedIndex, initial)
          }}
          disabled={saving}
          title="在末尾加一个空白行（填好后点保存才写入）"
          data-action="add-row"
        >
          <Icon name="plus" size={13} />
          添加行
        </button>
        <button
          className={`btn sm ${pendingRows.deletes.length ? 'danger' : ''}`}
          onClick={() => {
            // 待插入行：直接移除草稿（还没进库，不需要标记）
            if (insertTargets.length && onRemoveInsert) {
              insertTargets.forEach((row) => onRemoveInsert(resolvedIndex, row.key))
            }
            // 真实行：标记待删除，保存后才执行 DELETE
            if (deleteTargets.length) {
              deleteTargets.forEach((row) => onToggleDelete?.(resolvedIndex, row))
            }
          }}
          disabled={(!deleteTargets.length && !insertTargets.length) || saving}
          title={
            !deleteTargets.length && !insertTargets.length
              ? '先点行号选一行（Ctrl 多选 / Shift 连选）'
              : insertTargets.length
                ? `移除 ${insertTargets.length} 个尚未保存的新行`
                : allMarked
                  ? `取消这 ${deleteTargets.length} 行的删除标记`
                  : `标记 ${deleteTargets.length} 行待删除（保存后才真正删除）`
          }
          data-action="delete-row"
        >
          <Icon name="trash" size={13} />
          {insertTargets.length
            ? `移除 ${insertTargets.length} 行`
            : allMarked
              ? '取消删除'
              : selectedRows.length > 1
                ? `删除 ${selectedRows.length} 行`
                : '删除行'}
        </button>
        <button
          className={`btn sm ${totalPending ? 'primary' : ''}`}
          onClick={() => void onSaveEdits?.()}
          disabled={!totalPending || saving}
          title={totalPending ? `保存 ${totalPending} 处修改到数据库` : '改完点这里保存'}
          data-action="save-edits"
        >
          {saving ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="save" size={13} />}
          保存{totalPending ? ` (${totalPending})` : ''}
        </button>
        <button
          className="btn sm"
          onClick={() => onDiscardEdits?.()}
          disabled={!totalPending || saving}
          title="放弃所有未保存的修改"
          data-action="discard-edits"
        >
          <Icon name="close" size={13} />
          撤销
        </button>
      </>
    ) : null

  /** 复制 / 导出 */
  const resultButtons =
    active?.kind === 'rows' ? (
      <>
        <button
          className="btn sm"
          onClick={copyRows}
          title={
            cellSelection
              ? '复制选中的单元格区域（带列名，可直接粘贴到 Excel）'
              : selectedRows.length
                ? `复制选中的 ${selectedRows.length} 行（带列名）`
                : '复制全部行（带列名）'
          }
          data-action="copy-result"
        >
          <Icon name="copy" size={13} />
          复制
        </button>
        <button
          className="btn sm"
          onClick={openCopyRows}
          title={
            selectedRows.length
              ? `把选中的 ${selectedRows.length} 行复制到另一张表`
              : '把全部行复制到另一张表（先在行号上选行可只复制选中的）'
          }
          disabled={!rows.length || saving}
          data-action="copy-to-table"
        >
          <Icon name="table" size={13} />
          复制到表中
        </button>
      </>
    ) : null

  const notices: { text: string; danger?: boolean; tone?: 'ok' }[] = []
  // 整体事务的结论放在最前面，比逐条警告更该先看到
  if (response?.transaction?.wrapped) {
    if (response.transaction.rolledBack) {
      notices.push({ text: '整体事务：有语句失败，本次全部修改已回滚', danger: true })
    } else if (response.transaction.committed) {
      notices.push({ text: '整体事务：全部语句执行成功，已提交', tone: 'ok' })
    }
  }
  for (const warning of response?.warnings ?? []) notices.push({ text: warning, danger: true })
  if (active?.truncated) {
    const limit = response?.limits.maxRows ?? 0
    const total = active.totalRows
    notices.push({
      text:
        total != null
          ? `结果超过 ${limit} 行上限，仅显示前 ${active.rowCount} 行（共 ${total} 行），建议加 LIMIT 或导出后再分析`
          : `结果超过 ${limit} 行上限，只取了前 ${active.rowCount} 行（流式读取，未统计总行数），建议加 LIMIT`,
    })
  }

  /** 成功语句条目：汇总一行（第 N 条语句执行成功 / 影响或返回行数 / 耗时），点击展开 SQL 与详情 */
  const renderSuccessItem = (statement: StatementResult, index: number, keyPrefix: string) => {
    const key = `${keyPrefix}-${statement.index ?? index}-${index}`
    const open = expandedSuccess === key
    const isRows = statement.kind === 'rows'
    const brief = isRows ? `返回 ${statement.rowCount ?? 0} 行` : `影响 ${statement.affectedRows ?? 0} 行`
    return (
      <div className={`success-item ${open ? 'open' : ''}`} key={key} data-action="success-item">
        <button
          type="button"
          className="success-summary"
          onClick={() => setExpandedSuccess(open ? null : key)}
          title={open ? '收起详细信息' : '点击查看详细信息'}
          data-action="toggle-success"
        >
          <Icon name="check" size={13} />
          <span className="success-title">第 {(statement.index ?? index) + 1} 条语句执行成功</span>
          <span className="success-brief">{brief}</span>
          <span className="success-time">{statement.elapsedMs}ms</span>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} />
        </button>
        {open ? (
          <div className="success-detail">
            {isRows ? (
              <div>
                返回 {statement.rowCount ?? 0} 行 · {(statement.columns ?? []).length} 列
              </div>
            ) : (
              <>
                <div>
                  影响行数：<strong>{statement.affectedRows ?? 0}</strong>
                </div>
                {statement.insertId ? (
                  <div>
                    自增 ID：<span className="mono">{statement.insertId}</span>
                  </div>
                ) : null}
                {statement.info ? (
                  <div>
                    服务器消息：<span className="mono">{statement.info}</span>
                  </div>
                ) : null}
              </>
            )}
            <pre className="msg-sql">{statement.sql}</pre>
          </div>
        ) : null}
      </div>
    )
  }

  /** 失败汇总且没有任何数据结果时，顶部的页签栏（失败 23 / 共 25 条语句）与分栏头重复，直接隐藏 */
  const hideResultHead = !headStart && showFailures && !hasRowResults
  /** 只有成功或只有失败时不分左右两栏，整个窗口只显示有内容的那一边 */
  const showSuccessSide = successCount > 0
  const showFailureSide = failures.length > 0

  return (
    <div className="result-pane">
      {hideResultHead ? null : (
      <div className={`result-head ${headStart ? 'compact-head' : ''}`}>
        {headStart ? (
          <>
            {headStart}
            <div className="toolbar-spacer" />
            <div className="head-tools">
              {editButtons}
              {readonlyBadge}
              {resultButtons}
            </div>
          </>
        ) : (
          <>
        {statements.length > 0 ? (
          statements.map((statement, index) =>
            // 有失败时，普通「消息」语句不再单独占页签：成功汇总在左栏，失败在右栏
            statement.kind === 'rows' || !failures.length ? (
              <button
                key={statement.index ?? index}
                className={`result-tab ${!showFailures && index === activeIndex ? 'active' : ''} ${
                  statement.status === 'error' ? 'err' : ''
                }`}
                onClick={() => {
                  setShowFailures(false)
                  setActiveIndex(index)
                }}
                title={statement.sql}
              >
                <Icon
                  name={statement.status === 'error' ? 'warning' : statement.kind === 'rows' ? 'table' : 'check'}
                  size={13}
                />
                {statementLabel(statement, index)}
                {statement.kind === 'rows' ? <span className="badge">{statement.rowCount ?? 0}</span> : null}
              </button>
            ) : null,
          )
        ) : (
          <div className="result-tab active">结果</div>
        )}

        {/* 多语句脚本里失败的语句汇总到这一页，不用逐个页签点开找 */}
        {failures.length > 0 ? (
          <button
            className={`result-tab failure-tab ${showFailures ? 'active' : ''}`}
            onClick={() => setShowFailures(true)}
            title="把这次执行里所有失败的语句列在一起"
            data-action="failures-tab"
          >
            <Icon name="warning" size={13} />
            失败
            <span className="badge err-badge">{failures.length}</span>
          </button>
        ) : null}

        <div className="result-tools">
          {showFailures ? (
            <span className="result-info">
              {failures.length} 条失败 / 共 {statements.length} 条语句
            </span>
          ) : active?.kind === 'rows' ? (
            <>
              {rowInfo}
              {readonlyBadge}
              {editButtons}
              {resultButtons}
            </>
          ) : null}
          {active?.kind === 'command' ? (
            <span className="result-info">
              影响 {active.affectedRows ?? 0} 行 · {active.elapsedMs}ms
            </span>
          ) : null}
          {active?.status === 'error' ? <span className="result-info">{active.elapsedMs}ms</span> : null}
        </div>
          </>
        )}
      </div>
      )}

      {filterBar}

      {notices.map((notice, index) => (
        <div
          className={`notice-bar ${notice.danger ? 'danger' : ''} ${notice.tone === 'ok' ? 'ok' : ''}`}
          key={index}
        >
          <Icon name={notice.tone === 'ok' ? 'check' : 'warning'} size={13} />
          <span>{notice.text}</span>
        </div>
      ))}

      <div className="result-body">
        {tab.error ? (
          <div className="message-list">
            <div className="msg-card error">
              <div className="msg-head">
                <Icon name="warning" size={14} />
                <span>请求失败</span>
              </div>
              <div className="msg-body">{tab.error}</div>
            </div>
          </div>
        ) : tab.running ? (
          <div className="placeholder">
            <Icon name="spinner" size={22} className="spin" />
            <div className="big">正在执行…</div>
            <div>大型查询可能需要几秒到几十秒</div>
          </div>
        ) : showFailures ? (
          <div className={`exec-split ${showSuccessSide && showFailureSide ? '' : 'single'}`}>
            {showSuccessSide ? (
              <section className="exec-side">
                <div className="exec-side-head success-head">
                  <Icon name="check" size={13} />
                  成功
                  <span className="badge ok-badge">{successCount}</span>
                  <span className="exec-side-meta">
                    共 {statements.length} 条语句 · 查询时间 {response?.elapsedMs ?? 0}ms
                  </span>
                </div>
                <div className="success-items">
                  {successes.map(({ statement, index }) => renderSuccessItem(statement, index, 'split'))}
                </div>
              </section>
            ) : null}

            {showFailureSide ? (
              <section className="exec-side">
                <div className="exec-side-head fail-head">
                  <Icon name="warning" size={13} />
                  失败
                  <span className="badge err-badge">{failures.length}</span>
                  {!showSuccessSide ? (
                    <span className="exec-side-meta">
                      共 {statements.length} 条语句 · 查询时间 {response?.elapsedMs ?? 0}ms
                    </span>
                  ) : null}
                </div>
                <div className="failure-items">
                  {failures.map((statement, index) => {
                    const key = `${statement.index}-${index}`
                    const open = expandedFailure === key
                    return (
                      <div className={`failure-item ${open ? 'open' : ''}`} key={key} data-action="failure-item">
                        <button
                          type="button"
                          className="failure-summary"
                          onClick={() => setExpandedFailure(open ? null : key)}
                          title={open ? '收起完整描述' : '点击查看完整描述'}
                          data-action="toggle-failure"
                        >
                          <Icon name="warning" size={13} />
                          <span className="failure-title">第 {(statement.index ?? index) + 1} 条语句执行失败</span>
                          {statement.error?.code ? <span className="failure-code">{statement.error.code}</span> : null}
                          <span className="failure-brief">{firstLine(statement.error?.message)}</span>
                          <span className="failure-time">{statement.elapsedMs}ms</span>
                          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} />
                        </button>
                        {open ? (
                          <div className="failure-detail">
                            <div>{statement.error?.message}</div>
                            {statement.error?.detail ? <div className="msg-detail">{statement.error.detail}</div> : null}
                            {statement.error?.hint ? <div className="msg-detail">提示：{statement.error.hint}</div> : null}
                            <pre className="msg-sql">{statement.sql}</pre>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </section>
            ) : null}
          </div>
        ) : !response ? (
          <div className="placeholder">
            <Icon name="terminal" size={22} />
            <div className="big">还没有执行过查询</div>
            <div>
              输入 SQL 后按 <span className="kbd-hint">Ctrl</span> + <span className="kbd-hint">Enter</span> 执行
            </div>
          </div>
        ) : statements.length === 0 ? (
          <div className="placeholder">
            <div>没有可展示的结果</div>
          </div>
        ) : active?.kind === 'rows' ? (
          <ResultGrid
            columns={columns}
            rows={sorted.rows}
            rowOrder={sorted.order ?? undefined}
            sort={sort}
            onSortChange={setSort}
            onOpenValue={onOpenValue}
            editable={canEdit}
            columnLabels={editContext?.columns}
            columnMeta={editContext?.columnMeta}
            onActiveRowChange={setActiveRow}
            selectedRows={selectedRows}
            onSelectRows={setSelectedRows}
            pendingMap={pendingMap}
            pendingDeletes={pendingRows.deletes}
            pendingInserts={pendingRows.inserts.filter((row) => row.statementIndex === resolvedIndex)}
            cellSelection={cellSelection}
            onCellSelectionChange={setCellSelection}
            onSetInsertValue={onSetRowValue}
            onCommitCell={
              onStageEdit
                ? (rowIndex, colIndex, value, original) => {
                    onStageEdit(resolvedIndex, rowIndex, colIndex, value, original)
                    return true
                  }
                : undefined
            }
          />
        ) : active?.kind === 'command' ? (
          <div className="message-list">
            {renderSuccessItem(active, resolvedIndex, 'message')}
          </div>
        ) : (
          <div className="message-list">
            <div className="msg-card error">
              <div className="msg-head">
                <Icon name="warning" size={14} />
                <span>执行失败</span>
                {active?.error?.code ? <span className="idx">{active.error.code}</span> : null}
                <span style={{ marginLeft: 'auto', fontFamily: 'var(--mono)', fontSize: 11 }}>{active?.elapsedMs}ms</span>
              </div>
              <div className="msg-body">
                <div>{active?.error?.message}</div>
                {active?.error?.detail ? <div className="msg-detail">{active.error.detail}</div> : null}
                {active?.error?.hint ? <div className="msg-detail">提示：{active.error.hint}</div> : null}
              </div>
              <pre className="msg-sql">{active?.sql}</pre>
            </div>
          </div>
        )}

      {filterError ? (
          <div className="filter-error-dock" role="alert" data-action="filter-error">
            <div className="filter-error-head">
              <Icon name="warning" size={13} />
              <span>过滤条件执行失败</span>
              <button
                type="button"
                className="mini-btn"
                onClick={onDismissFilterError}
                aria-label="关闭错误提示"
                data-action="dismiss-filter-error"
              >
                <Icon name="close" size={12} />
              </button>
            </div>
            <pre className="filter-error-body">{filterError}</pre>
          </div>
      ) : null}
      </div>

      {copyToTable ? (
        <CopyRowsDialog
          connectionId={tab.connectionId}
          database={tab.database}
          sourceLabel={copyToTable.sourceLabel}
          columns={copyToTable.columns}
          sourceColumns={copyToTable.sourceColumns}
          rows={copyToTable.rows}
          onClose={() => setCopyToTable(null)}
          onDone={(target) =>
            onRowsCopied?.({
              connectionId: tab.connectionId,
              database: target.database,
              schema: target.schema,
              table: target.table,
              inserted: target.inserted,
            })
          }
        />
      ) : null}

      </div>
  )
}
