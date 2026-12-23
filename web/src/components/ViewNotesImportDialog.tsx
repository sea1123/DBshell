import { useMemo, useRef, useState } from 'react'
import type { WorkBook } from 'xlsx'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { useToast } from './Toast'
import {
  NOTE_IMPORT_MAX_COLS,
  NOTE_IMPORT_MAX_ROWS,
  autoPickNoteColumns,
  buildNoteImportPlan,
  decodeImportFile,
  parseNoteTable,
  rowsToTsv,
  type NoteColumnPick,
  type NoteTable,
  type TsvConversion,
} from '../view-annotations-import'

type XlsxModule = typeof import('xlsx')

interface Props {
  viewName: string
  columns: string[]
  existing: Record<string, string>
  onApply: (columns: Record<string, string>) => void
  onClose: () => void
}

function sheetToTsv(xlsx: XlsxModule, workbook: WorkBook, sheetName: string): TsvConversion {
  const sheet = workbook.Sheets[sheetName]
  if (!sheet) return { text: '', truncatedRows: false, truncatedCols: false }
  const rows = xlsx.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: '',
    blankrows: false,
  }) as unknown[][]
  return rowsToTsv(rows)
}

function truncateLabel(value: string, max = 18) {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function columnOptionLabel(table: NoteTable, index: number) {
  const header = table.headerLikely ? (table.rows[0]?.cells[index] ?? '') : ''
  const sample = table.rows[table.headerLikely ? 1 : 0]?.cells[index] ?? ''
  const detail = header || sample
  return detail ? `第 ${index + 1} 列 · ${truncateLabel(detail)}` : `第 ${index + 1} 列`
}

function anotherColumn(avoid: number, maxCells: number) {
  for (let offset = 1; offset < maxCells; offset += 1) {
    const candidate = (avoid + offset) % maxCells
    if (candidate !== avoid) return candidate
  }
  return avoid
}

/**
 * 视图列私有注释的批量导入：
 * 粘贴 Excel/CSV（列名 + 注释，或整张带表头的数据字典）或选择 .xlsx/.csv/.txt 文件，
 * 预览匹配结果后一次性写入本机私有注释（不写数据库）。
 */
export function ViewNotesImportDialog({ viewName, columns, existing, onApply, onClose }: Props) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [pick, setPick] = useState<NoteColumnPick | null>(null)
  const [fillOnlyEmpty, setFillOnlyEmpty] = useState(false)
  const [sheets, setSheets] = useState<string[]>([])
  const [sheetName, setSheetName] = useState('')
  const [sourceName, setSourceName] = useState('')
  const [conversion, setConversion] = useState<TsvConversion | null>(null)
  const [fileError, setFileError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const bookRef = useRef<{ xlsx: XlsxModule; workbook: WorkBook } | null>(null)

  const table = useMemo(() => parseNoteTable(text), [text])
  const maxCells = useMemo(
    () => table.rows.reduce((max, row) => Math.max(max, row.cells.length), 0),
    [table],
  )
  const auto = useMemo(() => autoPickNoteColumns(table, columns), [table, columns])
  const effective = pick ?? auto
  const orderMode = maxCells <= 1 ? true : effective.orderMode
  const maxIndex = Math.max(maxCells - 1, 0)
  const nameIndex = Math.min(Math.max(effective.nameIndex, 0), maxIndex)
  const noteIndex = Math.min(Math.max(effective.noteIndex, 0), maxIndex)
  const plan = useMemo(
    () =>
      buildNoteImportPlan({
        table,
        columns,
        existing,
        nameIndex,
        noteIndex,
        orderMode,
        fillOnlyEmpty,
      }),
    [table, columns, existing, nameIndex, noteIndex, orderMode, fillOnlyEmpty],
  )

  const updatePick = (patch: Partial<NoteColumnPick>) => {
    setPick({ nameIndex, noteIndex, orderMode, ...patch })
  }

  const changeOrderMode = (checked: boolean) => {
    if (!checked && maxCells > 1 && nameIndex === noteIndex) {
      updatePick({ orderMode: false, nameIndex: anotherColumn(noteIndex, maxCells) })
    } else {
      updatePick({ orderMode: checked })
    }
  }

  const applySheet = (xlsx: XlsxModule, workbook: WorkBook, name: string) => {
    const converted = sheetToTsv(xlsx, workbook, name)
    setText(converted.text)
    setSheetName(name)
    setConversion(converted)
    setPick(null)
  }

  const clearAll = () => {
    setText('')
    setPick(null)
    setSheets([])
    setSheetName('')
    setSourceName('')
    setConversion(null)
    setFileError('')
    bookRef.current = null
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleFile = async (file: File | null) => {
    if (!file) return
    setPick(null)
    setFileError('')
    setSheets([])
    setSheetName('')
    setConversion(null)
    setSourceName('')
    bookRef.current = null
    if (file.size > 30 * 1024 * 1024) {
      setFileError('文件超过 30MB，请只保留需要的工作表，或复制列名和注释后直接粘贴')
      return
    }
    try {
      if (/\.(xlsx|xlsm|xls)$/i.test(file.name)) {
        const xlsx = await import('xlsx')
        const workbook = xlsx.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' })
        const names = workbook.SheetNames.slice()
        if (!names.length) throw new Error('工作簿里没有工作表')
        bookRef.current = { xlsx, workbook }
        setSourceName(file.name)
        setSheets(names)
        applySheet(xlsx, workbook, names[0])
      } else {
        setText(decodeImportFile(await file.arrayBuffer()))
        setSourceName(file.name)
      }
    } catch (err) {
      setSourceName('')
      setFileError(`读取文件失败：${(err as Error)?.message || String(err)}`)
    }
  }

  const switchSheet = (name: string) => {
    const current = bookRef.current
    if (!current) {
      setSheetName(name)
      return
    }
    applySheet(current.xlsx, current.workbook, name)
  }

  const apply = () => {
    if (!plan.updates.length) return
    const nextColumns = { ...existing }
    for (const update of plan.updates) nextColumns[update.column] = update.note
    onApply(nextColumns)
    toast.ok(`已为 ${plan.updates.length} 列写入私有注释`)
    onClose()
  }

  const truncated = Boolean(conversion?.truncatedRows || conversion?.truncatedCols)
  const sourceInfo = sourceName
    ? `已读取「${sourceName}」${sheetName ? `工作表「${sheetName}」` : ''}${
        truncated ? `（只取前 ${NOTE_IMPORT_MAX_ROWS} 行 / ${NOTE_IMPORT_MAX_COLS} 列）` : ''
      }`
    : ''

  const hasRows = table.rows.length > 0

  return (
    <Modal
      title="批量导入私有注释"
      subtitle={`${viewName} · 只保存在本机，不会写入数据库视图`}
      size="lg"
      width={780}
      onClose={onClose}
      footer={
        <>
          <div className="grow" />
          <button className="btn sm" onClick={onClose}>
            取消
          </button>
          <button
            className="btn sm primary"
            onClick={apply}
            disabled={!plan.updates.length}
            title={
              plan.updates.length
                ? `把预览中的注释写入 ${plan.updates.length} 个视图列`
                : '没有可写入的注释'
            }
            data-action="view-notes-import-apply"
          >
            <Icon name="check" size={12} />
            写入 {plan.updates.length} 列
          </button>
        </>
      }
    >
      <div className="view-notes-import">
        <div className="view-notes-import-tips">
          <Icon name="info" size={13} />
          <span>
            从 Excel 复制后直接粘贴（列名 + 注释两列，或整张带表头的数据字典，下面可选列名 / 注释所在列）；
            也可以选择 Excel / CSV / TXT 文件。只粘贴一列注释时，按视图的列顺序依次填入。
          </span>
        </div>

        <textarea
          className="textarea view-notes-import-text"
          rows={7}
          value={text}
          spellCheck={false}
          autoFocus
          placeholder={'tyshxydm\t统一社会信用代码\ntjjbh\t体检记录标识\n…'}
          aria-label="粘贴列名与注释"
          data-action="view-notes-import-text"
          onChange={(event) => {
            setText(event.target.value)
            setPick(null)
          }}
        />

        <div className="view-notes-import-toolbar">
          <button
            className="btn sm"
            type="button"
            onClick={() => fileInputRef.current?.click()}
            data-action="view-notes-pick-file"
          >
            <Icon name="upload" size={12} />
            选择文件
          </button>
          <input
            ref={fileInputRef}
            className="view-notes-import-file"
            type="file"
            accept=".xlsx,.xls,.xlsm,.csv,.tsv,.txt"
            tabIndex={-1}
            aria-hidden="true"
            data-action="view-notes-import-file"
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null
              void handleFile(file)
              event.target.value = ''
            }}
          />
          {sheets.length > 1 ? (
            <label className="view-notes-import-sheet">
              <span>工作表</span>
              <select
                className="select"
                value={sheetName}
                onChange={(event) => switchSheet(event.target.value)}
                data-action="view-notes-sheet"
              >
                {sheets.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {text ? (
            <button className="btn sm ghost" type="button" onClick={clearAll} data-action="view-notes-clear">
              清空
            </button>
          ) : null}
          {sourceInfo ? (
            <span className="view-notes-import-source" title={sourceInfo}>
              {sourceInfo}
            </span>
          ) : null}
        </div>

        {fileError ? (
          <div className="view-notes-import-error" role="alert">
            <Icon name="warning" size={13} />
            <span>{fileError}</span>
          </div>
        ) : null}

        {!hasRows ? (
          <div className="view-notes-import-empty">粘贴内容或选择文件后，这里会显示匹配结果</div>
        ) : (
          <>
            <div className="view-notes-import-fields">
              {maxCells > 1 ? (
                <>
                  {orderMode ? null : (
                    <label className="view-notes-import-field">
                      <span>列名所在列</span>
                      <select
                        className="select"
                        value={nameIndex}
                        onChange={(event) => updatePick({ nameIndex: Number(event.target.value) })}
                        data-action="view-notes-name-column"
                      >
                        {Array.from({ length: maxCells }, (_, index) => (
                          <option key={index} value={index} disabled={index === noteIndex}>
                            {columnOptionLabel(table, index)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="view-notes-import-field">
                    <span>注释所在列</span>
                    <select
                      className="select"
                      value={noteIndex}
                      onChange={(event) => updatePick({ noteIndex: Number(event.target.value) })}
                      data-action="view-notes-note-column"
                    >
                      {Array.from({ length: maxCells }, (_, index) => (
                        <option key={index} value={index} disabled={!orderMode && index === nameIndex}>
                          {columnOptionLabel(table, index)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="checkbox view-notes-import-check">
                    <input
                      type="checkbox"
                      checked={orderMode}
                      onChange={(event) => changeOrderMode(event.target.checked)}
                      data-action="view-notes-order-mode"
                    />
                    按视图列顺序依次填入（忽略列名）
                  </label>
                </>
              ) : (
                <span className="view-notes-import-single">只识别到一列内容，按视图的列顺序依次填入</span>
              )}
              <label className="checkbox view-notes-import-check">
                <input
                  type="checkbox"
                  checked={fillOnlyEmpty}
                  onChange={(event) => setFillOnlyEmpty(event.target.checked)}
                  data-action="view-notes-fill-empty"
                />
                只填空的列（保留已有私有注释）
              </label>
            </div>

            <div className="view-notes-import-summary" data-action="view-notes-plan-summary">
              <span className="view-notes-import-count ok">写入 {plan.updates.length} 列</span>
              {plan.unmatched.length ? (
                <span className="view-notes-import-count warn">未匹配 {plan.unmatched.length} 行</span>
              ) : null}
              {plan.blank ? <span className="view-notes-import-count dim">空注释 {plan.blank} 列</span> : null}
              {plan.skippedExisting ? (
                <span className="view-notes-import-count dim">保留已有 {plan.skippedExisting} 列</span>
              ) : null}
              {plan.unchanged ? (
                <span className="view-notes-import-count dim">未变化 {plan.unchanged} 列</span>
              ) : null}
            </div>

            {plan.unmatched.length ? (
              <div
                className="view-notes-import-unmatched"
                title={plan.unmatched.map((item) => `第 ${item.line} 行：${item.value}`).join('\n')}
              >
                未匹配：
                {plan.unmatched
                  .slice(0, 8)
                  .map((item) => item.value)
                  .join('、')}
                {plan.unmatched.length > 8 ? ` 等 ${plan.unmatched.length} 行` : ''}
              </div>
            ) : null}

            {plan.updates.length ? (
              <div className="view-notes-import-preview" data-view-notes-preview>
                {plan.updates.slice(0, 120).map((update) => (
                  <div
                    className="view-notes-import-row"
                    key={update.column}
                    data-notes-column={update.column}
                  >
                    <span className="view-notes-import-col">{update.column}</span>
                    <span className="view-notes-import-arrow">→</span>
                    <span className="view-notes-import-note" title={update.note}>
                      {update.note}
                    </span>
                    {update.previous ? (
                      <span className="view-notes-import-old" title={`原注释：${update.previous}`}>
                        覆盖
                      </span>
                    ) : null}
                  </div>
                ))}
                {plan.updates.length > 120 ? (
                  <div className="view-notes-import-more">…还有 {plan.updates.length - 120} 列</div>
                ) : null}
              </div>
            ) : (
              <div className="view-notes-import-empty">没有可写入的注释，请检查列名是否与视图列一致</div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
