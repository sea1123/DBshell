import { useEffect, useRef, useState } from 'react'
import type {
  ColumnInfo,
  Connection,
  ConvertColumnMapping,
  ConvertColumnSetting,
  ConvertColumnSettingType,
  ConvertColumnType,
  ConvertPreview,
  ConvertRunPayload,
  ConvertUploadInfo,
  DatabaseInfo,
  ImportProgressEvent,
  TableInfo,
} from '../types'
import { api } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { SearchableSelect } from './SearchableSelect'
import { TransferProgress } from './TransferProgress'
import { useToast } from './Toast'
import { MAX_CONVERT_BYTES, MAX_CONVERT_MB, formatBytes, nativeFilePath } from '../limits'
import { chooseSaveTarget, writeSaveTarget } from '../convert-save'

interface Props {
  connections: Connection[]
  activeConnectionId?: string | null
  onClose: () => void
  onImported?: (target: { connectionId: string; database: string; schema: string; table: string }) => void
}

const COLUMN_TYPES: { value: ConvertColumnSettingType; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'text', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'date', label: '日期' },
]

const TYPE_LABELS: Record<ConvertColumnType, string> = { text: '文本', number: '数字', date: '日期' }

const ACCEPT = '.xlsx,.xls,.xlsm,.csv,.tsv,.json'
const ALLOWED_EXTS = ['.xlsx', '.xls', '.xlsm', '.csv', '.tsv', '.json']
/** 与 /api/rows/insert-many 的单次上限一致 */
const IMPORT_CHUNK = 5000

type Mode = 'import' | 'file' | 'copy'

function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

function sourceDirOf(file: File) {
  const filePath = nativeFilePath(file)
  if (!filePath) return ''
  const normalized = filePath.replace(/[\\/]+$/, '')
  const cut = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'))
  return cut > 0 ? normalized.slice(0, cut) : ''
}

function tableKey(table: TableInfo) {
  return `${table.schema}::${table.name}`
}

function progressTitle(event: ImportProgressEvent) {
  if (event.phase === 'parse') return event.message || '正在读取导入内容…'
  if (event.phase === 'insert') return `正在写入数据 ${event.inserted ?? 0} / ${event.total ?? 0} 行`
  if (event.phase === 'sql') {
    return event.index != null ? `正在执行语句 ${event.index} / ${event.total ?? 0}` : `正在执行 ${event.total ?? 0} 条语句…`
  }
  return event.message || '正在导入…'
}

function progressDetail(event: ImportProgressEvent) {
  if (event.phase === 'insert') return event.total ? `已写入 ${event.inserted ?? 0} 行` : ''
  if (event.phase === 'sql') {
    return event.index != null ? `成功 ${event.succeeded ?? 0} · 失败 ${event.failed ?? 0}` : ''
  }
  return event.message || ''
}

/** 数据库自动生成、不能显式写值的列（生成列 / GENERATED ALWAYS AS IDENTITY） */
function isGeneratedTargetColumn(column: ColumnInfo) {
  const extra = String(column.extra || '')
  return /identity_always/i.test(extra) || /\bgenerated\b/i.test(extra) || /(?:virtual|stored)\s+generated/i.test(extra)
}

/** 省略时数据库会自己给值的列（有默认值 / 自增 / identity） */
function hasDatabaseValue(column: ColumnInfo) {
  return column.default != null || /auto_increment|identity/i.test(String(column.extra || ''))
}

/** 必填列：不允许 NULL、没有默认值，也不是自增 / identity / 生成列 */
function isRequiredTargetColumn(column: ColumnInfo) {
  return !column.nullable && !hasDatabaseValue(column) && !isGeneratedTargetColumn(column)
}

const TEMPORAL_TYPE_RE = /^(?:date|datetime|datetime2|smalldatetime|datetimeoffset|timestamp|timestamptz|timetz|time)$/

/** 时间类型的列（date / datetime / timestamp / time 等，含带精度或时区的写法） */
function isTemporalTargetColumn(column: ColumnInfo) {
  const base = String(column.dataType || '').trim().toLowerCase().split(/[\s(]/)[0]
  return TEMPORAL_TYPE_RE.test(base)
}

/** 必填的时间列：留空时默认使用当前时间（由服务端生成，保证 SQL / 导入一致） */
function isAutoNowTargetColumn(column: ColumnInfo) {
  return isRequiredTargetColumn(column) && isTemporalTargetColumn(column)
}

export function ConvertDialog({ connections, activeConnectionId, onClose, onImported }: Props) {
  const toast = useToast()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [fileMeta, setFileMeta] = useState<{ name: string; size: number; sourceDir: string } | null>(null)
  const [upload, setUpload] = useState<ConvertUploadInfo | null>(null)
  const [uploading, setUploading] = useState(false)
  const [sheetName, setSheetName] = useState('')
  const [headerChoice, setHeaderChoice] = useState<'auto' | number>('auto')
  const [preview, setPreview] = useState<ConvertPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  /* 文件列设置：只决定这一列按什么类型读取，输出列名以目标表为准 */
  const [columns, setColumns] = useState<ConvertColumnSetting[]>([])
  /* 列映射：只保存用户改过的目标列；没改过的按列名自动匹配文件列 */
  const [mappingEdits, setMappingEdits] = useState<Record<string, ConvertColumnMapping>>({})
  const [mode, setMode] = useState<Mode>('file')

  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedInfo, setSavedInfo] = useState('')
  const [importedInfo, setImportedInfo] = useState<{ database: string; table: string; inserted: number } | null>(null)
  const [sqlResult, setSqlResult] = useState<{
    content: string
    fileName: string
    rowCount: number
    table: string
    dialect: string
  } | null>(null)

  /* 目标表（连接 → 库 → 表）：生成 SQL / 直接导入都以它为准 */
  const [targetConnId, setTargetConnId] = useState('')
  const [targetDatabases, setTargetDatabases] = useState<DatabaseInfo[]>([])
  const [targetDatabase, setTargetDatabase] = useState('')
  const [targetDbLoading, setTargetDbLoading] = useState(false)
  const [targetDbError, setTargetDbError] = useState<string | null>(null)
  const [targetTables, setTargetTables] = useState<TableInfo[]>([])
  const [targetTablesLoading, setTargetTablesLoading] = useState(false)
  const [targetTablesError, setTargetTablesError] = useState<string | null>(null)
  const [targetTableKey, setTargetTableKey] = useState('')
  const [targetColumns, setTargetColumns] = useState<ColumnInfo[] | null>(null)
  const [targetColumnsLoading, setTargetColumnsLoading] = useState(false)
  const [targetColumnsError, setTargetColumnsError] = useState<string | null>(null)

  const targetConn = connections.find((conn) => conn.id === targetConnId) || null
  const targetTable = targetTables.find((table) => tableKey(table) === targetTableKey) || null
  const uploadSheet = upload?.sheets.find((sheet) => sheet.name === sheetName) || null

  /* ---------------- 目标连接默认值 ---------------- */

  useEffect(() => {
    setTargetConnId((previous) => {
      if (previous && connections.some((conn) => conn.id === previous)) return previous
      return connections.find((conn) => conn.id === activeConnectionId)?.id || connections[0]?.id || ''
    })
  }, [connections, activeConnectionId])

  // 没有连接时「直接导入」不可用
  useEffect(() => {
    if (!connections.length && mode === 'import') setMode('file')
  }, [connections.length, mode])

  /* ---------------- 预览 ---------------- */

  useEffect(() => {
    if (!upload || !sheetName) {
      setPreview(null)
      setColumns([])
      return
    }
    let cancelled = false
    setPreviewLoading(true)
    setPreview(null)
    setColumns([])
    setError(null)
    api
      .convertPreview({ uploadId: upload.id, sheet: sheetName, headerRow: headerChoice })
      .then((result) => {
        if (cancelled) return
        setPreview(result)
        setColumns(
          result.columns.map((column) => ({
            index: column.index,
            type: 'auto',
          })),
        )
      })
      .catch((err) => {
        if (cancelled) return
        setError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [upload, sheetName, headerChoice])

  /* ---------------- 目标表：库列表、表列表、列 ---------------- */

  useEffect(() => {
    if (!targetConnId) return
    let cancelled = false
    setTargetDbLoading(true)
    setTargetDbError(null)
    setTargetDatabases([])
    setTargetDatabase('')
    setTargetTables([])
    setTargetTablesError(null)
    setTargetTableKey('')
    setTargetColumns(null)
    setTargetColumnsError(null)
    api
      .listDatabases(targetConnId)
      .then((result) => {
        if (cancelled) return
        setTargetDatabases(result.databases)
        const conn = connections.find((item) => item.id === targetConnId)
        const names = result.databases.map((item) => item.name)
        const preferred =
          (conn?.database && names.includes(conn.database) ? conn.database : '') ||
          result.databases.find((item) => !item.system)?.name ||
          names[0] ||
          ''
        setTargetDatabase(preferred)
      })
      .catch((err) => {
        if (!cancelled) setTargetDbError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setTargetDbLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [targetConnId, connections])

  useEffect(() => {
    if (!targetConnId || !targetDatabase) return
    let cancelled = false
    setTargetTablesLoading(true)
    setTargetTablesError(null)
    setTargetTables([])
    setTargetTableKey('')
    setTargetColumns(null)
    setTargetColumnsError(null)
    api
      .listTables(targetConnId, targetDatabase)
      .then((result) => {
        if (cancelled) return
        const list = result.tables
          .filter((table) => table.type === 'table')
          .slice()
          .sort((a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name))
        setTargetTables(list)
      })
      .catch((err) => {
        if (!cancelled) setTargetTablesError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setTargetTablesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [targetConnId, targetDatabase])

  useEffect(() => {
    if (!targetConnId || !targetDatabase || !targetTableKey) {
      setTargetColumns(null)
      setTargetColumnsError(null)
      setTargetColumnsLoading(false)
      return
    }
    const table = targetTables.find((item) => tableKey(item) === targetTableKey)
    if (!table) {
      setTargetColumns(null)
      return
    }
    let cancelled = false
    setTargetColumns(null)
    setTargetColumnsError(null)
    setTargetColumnsLoading(true)
    api
      .listColumns(targetConnId, targetDatabase, table.schema, table.name)
      .then((result) => {
        if (!cancelled) setTargetColumns(result.columns)
      })
      .catch((err) => {
        if (!cancelled) setTargetColumnsError(errorText(err))
      })
      .finally(() => {
        if (!cancelled) setTargetColumnsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [targetConnId, targetDatabase, targetTableKey, targetTables])

  /* ---------------- 列映射 ---------------- */

  // 换文件 / 换工作表 / 换表后，之前手改的映射可能指向别的列，直接清空重新自动匹配
  useEffect(() => {
    setMappingEdits({})
  }, [preview, targetColumns])

  // PostgreSQL / Oracle / 达梦 的标识符是区分大小写的（驱动会加引号）；其余数据库按不区分大小写匹配
  const targetCaseSensitive = ['postgres', 'oracle', 'dameng'].includes(String(targetConn?.driver || ''))
  const sameColumnName = (left: string, right: string) =>
    targetCaseSensitive ? left === right : left.toLowerCase() === right.toLowerCase()

  const mappingFor = (column: ColumnInfo): ConvertColumnMapping => {
    const edited = mappingEdits[column.name]
    if (edited) return edited
    if (isGeneratedTargetColumn(column)) return { target: column.name, mode: 'omit' }
    const source = preview?.columns.find((item) => sameColumnName(item.name, column.name))
    return source
      ? { target: column.name, mode: 'source', sourceIndex: source.index }
      : { target: column.name, mode: 'omit' }
  }

  const updateMapping = (targetName: string, next: Omit<ConvertColumnMapping, 'target'>) => {
    setMappingEdits((previous) => ({ ...previous, [targetName]: { ...next, target: targetName } }))
  }

  /* ---------------- 校验 ---------------- */

  let mappingIssue = ''
  if (preview && targetColumns) {
    if (preview.totalRows === 0) {
      mappingIssue = '当前选择没有数据行，无法转换'
    } else {
      const active = targetColumns.filter(
        (column) => mappingFor(column).mode !== 'omit' || isAutoNowTargetColumn(column),
      )
      if (!active.length) {
        mappingIssue = '至少为一列选择文件列或填写固定值'
      } else {
        const missing: string[] = []
        let badSource = ''
        let generatedIssue = ''
        for (const column of targetColumns) {
          const mapping = mappingFor(column)
          if (isGeneratedTargetColumn(column) && mapping.mode !== 'omit') {
            generatedIssue = column.name
            break
          }
          if (mapping.mode === 'source') {
            if (!preview.columns.some((source) => source.index === mapping.sourceIndex)) badSource = column.name
          } else if (mapping.mode === 'fixed') {
            if ((mapping.value ?? '').trim() === '' && isRequiredTargetColumn(column) && !isAutoNowTargetColumn(column)) {
              missing.push(column.name)
            }
          } else if (isRequiredTargetColumn(column) && !isAutoNowTargetColumn(column)) {
            missing.push(column.name)
          }
        }
        if (generatedIssue) mappingIssue = `列「${generatedIssue}」由数据库自动生成，不能写入`
        else if (badSource) mappingIssue = `列「${badSource}」选择的文件列不存在，请重新选择`
        else if (missing.length) {
          mappingIssue = `必填列还没有提供值：${missing.join('、')}（请选择文件列或直接填写值）`
        }
      }
    }
  }

  let targetIssue = ''
  if (!connections.length) targetIssue = '还没有数据库连接，请先在左侧新建连接'
  else if (!targetConn) targetIssue = '请选择目标连接'
  else if (targetDbLoading) targetIssue = '正在读取数据库列表…'
  else if (targetDbError) targetIssue = targetDbError
  else if (!targetDatabase) targetIssue = '请选择目标数据库'
  else if (targetTablesLoading) targetIssue = '正在读取目标表列表…'
  else if (targetTablesError) targetIssue = targetTablesError
  else if (!targetTable) targetIssue = '请选择要写入的目标表'
  else if (targetColumnsLoading) targetIssue = '正在读取目标表的列…'
  else if (targetColumnsError) targetIssue = targetColumnsError
  else if (!targetColumns) targetIssue = '目标表的列还没有读取完成'

  let startIssue = ''
  if (!fileMeta || !upload) startIssue = '请先选择要转换的文件'
  else if (uploading) startIssue = '正在解析文件…'
  else if (previewLoading) startIssue = '正在读取预览…'
  else if (!preview || !sheetName) startIssue = '请选择工作表和表头'
  else if (targetIssue) startIssue = targetIssue
  else if (mappingIssue) startIssue = mappingIssue

  const canStart = !busy && !uploading && !previewLoading && !startIssue
  const actionLabel = mode === 'import' ? '导入数据库' : mode === 'copy' ? '生成插入语句' : '转换并保存…'
  const close = () => {
    if (busy || uploading || sqlResult) return
    onClose()
  }

  /* ---------------- 动作 ---------------- */

  const clearResult = () => {
    setError(null)
    setSavedInfo('')
    setImportedInfo(null)
  }

  const onPickFile = async (file: File) => {
    clearResult()
    setProgress(null)
    setSqlResult(null)
    const ext = file.name.match(/\.[^.]+$/)?.[0]?.toLowerCase() || ''
    if (!ALLOWED_EXTS.includes(ext)) {
      setError(`不支持的文件格式：${ext || '无扩展名'}；请选择 .xlsx / .xls / .xlsm / .csv / .tsv / .json`)
      return
    }
    if (file.size > MAX_CONVERT_BYTES) {
      setError(`文件超过 ${MAX_CONVERT_MB}MB 上限，请拆分成更小的文件后再转换`)
      return
    }
    setUploading(true)
    setBusyLabel('正在解析文件…')
    setUpload(null)
    setFileMeta(null)
    setPreview(null)
    setColumns([])
    setMappingEdits({})
    setSheetName('')
    setHeaderChoice('auto')
    try {
      const info = await api.convertUpload(file)
      const preferred = info.sheets.find((sheet) => !sheet.empty) || info.sheets[0]
      setUpload(info)
      setFileMeta({ name: file.name, size: file.size, sourceDir: sourceDirOf(file) })
      setSheetName(preferred?.name || '')
      setHeaderChoice('auto')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setUploading(false)
    }
  }

  const payloadBase = (): ConvertRunPayload => ({
    uploadId: upload?.id || '',
    sheet: sheetName,
    headerRow: headerChoice,
    columns: columns.map((column) => ({ index: column.index, type: column.type })),
    mapping: (targetColumns || []).map((column) => {
      const mapping = mappingFor(column)
      const entry: ConvertColumnMapping = { target: column.name, mode: mapping.mode }
      if (mapping.mode === 'source') entry.sourceIndex = mapping.sourceIndex
      if (mapping.mode === 'fixed') entry.value = mapping.value ?? ''
      return entry
    }),
    target: {
      connectionId: targetConnId,
      database: targetDatabase,
      schema: targetTable?.schema || '',
      table: targetTable?.name || '',
    },
    format: 'sql',
  })

  const start = async () => {
    if (busy || uploading) return
    if (startIssue) {
      setError(startIssue)
      return
    }
    if (!upload || !preview) return
    clearResult()
    setProgress(null)

    if (mode === 'copy') {
      setBusy(true)
      setBusyLabel('正在生成插入语句…')
      try {
        const result = await api.convertContent(payloadBase())
        setSqlResult({
          content: result.content,
          fileName: result.fileName,
          rowCount: result.rowCount,
          table: result.table || targetTable?.name || '',
          dialect: result.dialect || targetConn?.driver || '',
        })
      } catch (err) {
        setError(errorText(err))
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
      return
    }

    if (mode === 'file') {
      const fileName = `${preview.fileNameBase || 'converted'}.sql`
      let target
      try {
        // 必须先在用户手势里弹保存框；取消就什么都不做
        target = await chooseSaveTarget(fileName, fileMeta?.sourceDir)
      } catch (err) {
        setError(errorText(err) || '无法打开保存框')
        return
      }
      if (!target) return
      setBusy(true)
      setBusyLabel('正在转换…')
      try {
        const blob = await api.convertFile(payloadBase())
        const saved = await writeSaveTarget(target, blob)
        if (target.kind === 'download') {
          setSavedInfo(`已开始下载：${saved}`)
          toast.ok('已开始下载转换后的 SQL 文件')
        } else {
          setSavedInfo(saved ? `已保存：${saved}` : '文件已保存')
          toast.ok('转换完成，SQL 文件已保存')
        }
      } catch (err) {
        setError(errorText(err))
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
      return
    }

    if (!targetConn || !targetDatabase || !targetTable) return
    setBusy(true)
    setBusyLabel('正在准备导入数据…')
    let importedSoFar = 0
    try {
      const data = await api.convertRows(payloadBase())
      const total = data.rows.length
      let inserted = 0
      setProgress({ type: 'progress', phase: 'insert', inserted: 0, total, percent: 0 })
      for (let offset = 0; offset < total; offset += IMPORT_CHUNK) {
        const chunk = data.rows.slice(offset, offset + IMPORT_CHUNK)
        const result = await api.insertManyRows({
          connectionId: targetConn.id,
          database: targetDatabase,
          schema: targetTable.schema,
          table: targetTable.name,
          columns: data.columns,
          rows: chunk,
        })
        inserted += Number(result.inserted) || chunk.length
        setProgress({
          type: 'progress',
          phase: 'insert',
          inserted,
          total,
          percent: total ? Math.floor((inserted / total) * 100) : 100,
        })
        importedSoFar = inserted
      }
      setImportedInfo({ database: targetDatabase, table: targetTable.name, inserted })
      toast.ok(`已导入 ${inserted} 行到 ${targetDatabase}.${targetTable.name}`)
      onImported?.({
        connectionId: targetConn.id,
        database: targetDatabase,
        schema: targetTable.schema,
        table: targetTable.name,
      })
    } catch (err) {
      setError(importedSoFar > 0 ? `已导入 ${importedSoFar} 行，后续导入失败：${errorText(err)}` : errorText(err))
    } finally {
      setBusy(false)
      setBusyLabel('')
      setProgress(null)
    }
  }

  /* ---------------- 派生展示数据 ---------------- */

  const sheetHeaderLimit = Math.min(Math.max(uploadSheet?.rowCount || 1, 1), 30)
  const modeOptions: { value: Mode; title: string; hint: string; disabled?: boolean }[] = [
    {
      value: 'import',
      title: '生成后直接导入数据库',
      hint: connections.length ? '不保存文件，按列映射写入所选目标表' : '还没有连接，请先在左侧新建连接',
      disabled: !connections.length,
    },
    { value: 'file', title: '生成 SQL 文件', hint: '弹出保存框，另存为 .sql 文件' },
    { value: 'copy', title: '生成可复制的 SQL 语句', hint: '不保存文件，生成后可直接复制 SQL' },
  ]

  const copySql = async () => {
    if (!sqlResult) return
    try {
      await navigator.clipboard.writeText(sqlResult.content)
      toast.ok('已复制全部插入语句')
    } catch {
      toast.err('复制失败，请手动选中文本框内容')
    }
  }

  return (
    <>
      <Modal
        title="导入文件转换"
        subtitle={`把 Excel / CSV / JSON 转成 SQL 并写入所选目标表 · 单文件不超过 ${MAX_CONVERT_MB}MB`}
        width={900}
        onClose={close}
        closeOnOverlay={!busy && !uploading}
        footer={
          <>
            <div className="grow" />
            <button className="btn sm" onClick={close} disabled={busy || uploading}>
              取消
            </button>
            <button
              className="btn primary sm"
              data-action="convert-start"
              onClick={() => void start()}
              disabled={!canStart}
              title={startIssue || undefined}
            >
              {busy ? <Icon name="spinner" size={13} className="spin" /> : mode === 'file' ? <Icon name="download" size={13} /> : mode === 'import' ? <Icon name="upload" size={13} /> : <Icon name="copy" size={13} />}
              {busy ? (mode === 'import' ? '导入中…' : '正在转换…') : actionLabel}
            </button>
          </>
        }
      >
        <div className="wizard-section convert-source">
          <div className="wizard-title">源文件</div>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT}
            style={{ display: 'none' }}
            data-action="convert-file-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void onPickFile(file)
            }}
          />
          <div className="file-picker">
            <button
              className="btn sm"
              data-action="convert-choose-file"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || uploading}
            >
              {uploading ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
              {fileMeta ? '重新选择文件' : '选择文件'}
            </button>
            <span className="file-name" title={fileMeta?.name}>
              {uploading
                ? '正在解析文件…'
                : fileMeta
                  ? `${fileMeta.name}（${formatBytes(fileMeta.size)}）`
                  : '支持 .xlsx / .xls / .xlsm / .csv / .tsv / .json'}
            </span>
            {upload ? <span className="panel-count">{upload.kind === 'excel' ? 'Excel' : upload.kind === 'json' ? 'JSON' : 'CSV / TSV'}</span> : null}
          </div>
        </div>

        <fieldset className="convert-fieldset" disabled={busy || uploading}>
          <div className="wizard-section">
            <div className="wizard-title">目标表</div>
            {!connections.length ? (
              <div className="designer-hint">还没有数据库连接。请先在左侧新建连接，再回来选择要写入的数据库和目标表。</div>
            ) : (
              <>
                <div className="form-grid">
                  <div className="field">
                    <label>连接</label>
                    <SearchableSelect
                      dataAction="convert-target-connection"
                      value={targetConnId}
                      options={connections.map((conn) => ({ value: conn.id, label: conn.name }))}
                      disabled={busy || uploading}
                      title="目标连接"
                      ariaLabel="目标连接"
                      onChange={(value) => {
                        clearResult()
                        setTargetConnId(value)
                      }}
                    />
                  </div>
                  <div className="field">
                    <label>数据库</label>
                    <SearchableSelect
                      dataAction="convert-target-database"
                      value={targetDatabase}
                      options={
                        targetDatabases.length
                          ? targetDatabases.map((database) => ({ value: database.name, label: database.name }))
                          : [{ value: '', label: targetDbLoading ? '正在读取…' : '没有可选的数据库' }]
                      }
                      disabled={busy || uploading || targetDbLoading || !targetDatabases.length}
                      title="目标数据库"
                      ariaLabel="目标数据库"
                      onChange={(value) => {
                        clearResult()
                        setTargetDatabase(value)
                      }}
                    />
                  </div>
                  <div className="field span-2">
                    <label>表</label>
                    <SearchableSelect
                      dataAction="convert-target-table"
                      value={targetTableKey}
                      options={[
                        {
                          value: '',
                          label: targetTablesLoading
                            ? '正在读取目标表…'
                            : targetTables.length
                              ? '请选择已有表'
                              : '这个数据库里没有表',
                        },
                        ...targetTables.map((table) => ({
                          value: tableKey(table),
                          label:
                            table.schema && table.schema !== targetDatabase
                              ? `${table.schema}.${table.name}`
                              : table.name,
                        })),
                      ]}
                      disabled={busy || uploading || targetTablesLoading || !targetTables.length}
                      title="目标表"
                      ariaLabel="目标表"
                      onChange={(value) => {
                        clearResult()
                        setTargetTableKey(value)
                      }}
                    />
                  </div>
                </div>
                {targetDbError ? <div className="convert-issue">{targetDbError}</div> : null}
                {targetTablesError ? <div className="convert-issue">{targetTablesError}</div> : null}
                {targetColumnsError ? <div className="convert-issue">{targetColumnsError}</div> : null}
                <div className="designer-hint">
                  {targetTable
                    ? `将写入 ${targetTable.schema && targetTable.schema !== targetDatabase ? `${targetTable.schema}.` : ''}${targetTable.name}；SQL 方言、表名和列名都按这张表生成。`
                    : '只写入已存在的表，不会自动建表；生成的 SQL 也会写到这张表。'}
                </div>
              </>
            )}
          </div>

          {upload ? (
            <div className="wizard-section">
              <div className="wizard-title">工作表与表头</div>
              <div className="convert-sheet-row">
                <div className="field">
                  <label>工作表</label>
                  {upload.sheets.length > 1 ? (
                    <SearchableSelect
                      dataAction="convert-sheet"
                      value={sheetName}
                      options={upload.sheets.map((sheet) => ({
                        value: sheet.name,
                        label: `${sheet.name}${sheet.empty ? '（空表）' : `（${sheet.rowCount} 行 × ${sheet.colCount} 列）`}`,
                        disabled: sheet.empty,
                      }))}
                      disabled={busy || uploading}
                      title="工作表"
                      ariaLabel="工作表"
                      onChange={(value) => {
                        clearResult()
                        setSheetName(value)
                        setHeaderChoice('auto')
                        setPreview(null)
                        setColumns([])
                      }}
                    />
                  ) : (
                    <div className="convert-single-sheet" title={sheetName}>
                      {sheetName || '—'}
                      {uploadSheet?.empty ? '（空表）' : uploadSheet ? `（${uploadSheet.rowCount} 行 × ${uploadSheet.colCount} 列）` : ''}
                    </div>
                  )}
                </div>
                <div className="field">
                  <label>表头行</label>
                  {uploadSheet?.fixedHeaderRow != null ? (
                    <div className="convert-single-sheet">JSON 字段名（固定第一行）</div>
                  ) : (
                    <SearchableSelect
                      dataAction="convert-header-row"
                      value={String(headerChoice)}
                      options={[
                        {
                          value: 'auto',
                          label: `自动识别${
                            uploadSheet
                              ? uploadSheet.suggestedHeaderRow > 0
                                ? `（第 ${uploadSheet.suggestedHeaderRow} 行）`
                                : '（无表头）'
                              : ''
                          }`,
                        },
                        { value: '0', label: '无表头（第一行也算数据）' },
                        ...Array.from({ length: sheetHeaderLimit }, (_, index) => index + 1).map((rowNumber) => ({
                          value: String(rowNumber),
                          label: `第 ${rowNumber} 行`,
                        })),
                      ]}
                      disabled={busy || uploading || !uploadSheet || uploadSheet.empty}
                      title="表头行"
                      ariaLabel="表头行"
                      onChange={(value) => {
                        clearResult()
                        setHeaderChoice(value === 'auto' ? 'auto' : Number(value))
                        setPreview(null)
                        setColumns([])
                      }}
                    />
                  )}
                </div>
              </div>
              <div className="designer-hint">
                {uploadSheet?.fixedHeaderRow != null
                  ? 'JSON 的字段名固定作为列名。'
                  : '表头行自动识别的结果可以手动改；表头行以上的标题行不会进入转换结果。'}
              </div>
            </div>
          ) : null}

          {upload ? (
            <div className="wizard-section">
              <div className="wizard-title">文件列与预览</div>
              {previewLoading ? (
                <div className="convert-busy">
                  <Icon name="spinner" size={13} className="spin" />
                  正在读取工作表…
                </div>
              ) : preview ? (
                <>
                  {preview.columns.length ? (
                    <>
                      <div className="convert-columns" data-action="convert-columns">
                        {preview.columns.map((column) => {
                          const setting = columns.find((item) => item.index === column.index)
                          if (!setting) return null
                          return (
                            <div className="convert-column" key={column.index}>
                              <span className="convert-col-index">{column.hasHeader ? `#${column.index + 1}` : '无表头'}</span>
                              <span
                                className="convert-col-name"
                                title={column.hasHeader ? `原表头：${column.sourceName}` : '这一列没有表头'}
                              >
                                {column.name}
                              </span>
                              <SearchableSelect
                                dataAction={`convert-column-type-${column.index}`}
                                value={setting.type}
                                options={COLUMN_TYPES.map((type) => ({
                                  value: type.value,
                                  label: type.value === 'auto' ? `自动（${TYPE_LABELS[column.inferredType]}）` : type.label,
                                }))}
                                disabled={busy || uploading}
                                title="这一列在写入前按什么类型读取"
                                ariaLabel="文件列读取类型"
                                onChange={(value) => {
                                  const type = value as ConvertColumnSettingType
                                  setColumns((previous) =>
                                    previous.map((item) => (item.index === column.index ? { ...item, type } : item)),
                                  )
                                }}
                              />
                            </div>
                          )
                        })}
                      </div>
                      <div className="designer-hint">
                        这里只决定文件列按什么类型读取；写入的目标列、列名和顺序以目标表为准，在下面「列映射」里设置。
                      </div>
                    </>
                  ) : (
                    <div className="designer-hint">这个工作表是空的，没有可转换的数据。</div>
                  )}

                  {preview.columns.length ? (
                    <>
                      <div className="convert-preview-wrap">
                        <table className="convert-preview">
                          <thead>
                            <tr>
                              {preview.columns.map((column) => (
                                <th key={column.index}>{column.name}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {preview.previewRows.map((row, rowIndex) => (
                              <tr key={rowIndex}>
                                {preview.columns.map((column, columnIndex) => (
                                  <td key={column.index} title={row[columnIndex] ?? ''}>
                                    {row[columnIndex] || ''}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="convert-preview-note">
                        预览前 {Math.min(preview.previewRows.length, 20)} 行，共 {preview.totalRows.toLocaleString()} 行数据
                        {preview.totalRows > preview.previewRows.length ? '（只预览前 20 行）' : ''}
                      </div>
                    </>
                  ) : null}
                </>
              ) : (
                <div className="designer-hint">选择文件后在这里预览数据。</div>
              )}
            </div>
          ) : null}

          {upload ? (
            <div className="wizard-section">
              <div className="wizard-title">列映射</div>
              {!targetTable ? (
                <div className="designer-hint">请先在上方选择目标连接、数据库和表。</div>
              ) : targetColumnsLoading ? (
                <div className="convert-busy">
                  <Icon name="spinner" size={13} className="spin" />
                  正在读取目标表的列…
                </div>
              ) : targetColumnsError ? (
                <div className="convert-issue">{targetColumnsError}</div>
              ) : targetColumns && preview ? (
                <>
                  <div className="convert-mapping" data-action="convert-mapping">
                    {targetColumns.map((column, index) => {
                      const mapping = mappingFor(column)
                      const required = isRequiredTargetColumn(column)
                      const generated = isGeneratedTargetColumn(column)
                      const autoNow = isAutoNowTargetColumn(column)
                      const missingRequired =
                        required &&
                        !autoNow &&
                        (mapping.mode === 'omit' || (mapping.mode === 'fixed' && (mapping.value ?? '').trim() === ''))
                      const selectValue = mapping.mode === 'source' ? `source:${mapping.sourceIndex}` : 'omit'
                      const fixedValue = mapping.mode === 'fixed' ? mapping.value ?? '' : ''
                      return (
                        <div
                          className={`convert-map-row${missingRequired ? ' missing' : ''}`}
                          key={column.name}
                          data-target-column={column.name}
                        >
                          <div className="convert-map-target">
                            <span className="convert-map-name" title={column.name}>
                              {column.name}
                            </span>
                            <span className="convert-map-flags">
                              {required ? (
                                <span className="convert-flag req">必填</span>
                              ) : (
                                <span className="convert-flag">可省略</span>
                              )}
                              {generated ? <span className="convert-flag gen">自动生成，不能写入</span> : null}
                              {column.default != null ? (
                                <span className="convert-flag" title={`默认值：${column.default}`}>
                                  默认 {column.default}
                                </span>
                              ) : null}
                              {autoNow ? (
                                <span className="convert-flag time" title="时间类型的必填列：留空时默认使用当前时间">
                                  留空用当前时间
                                </span>
                              ) : null}
                            </span>
                          </div>
                          <span
                            className="convert-map-type"
                            title={`${column.dataType}${column.comment ? ` · ${column.comment}` : ''}`}
                          >
                            {column.dataType}
                            {column.comment ? ` · ${column.comment}` : ''}
                          </span>
                          <SearchableSelect
                            dataAction={`convert-map-source-${index}`}
                            value={selectValue}
                            options={[
                              {
                                value: 'omit',
                                label: autoNow ? '不提供（默认使用当前时间）' : '不提供（默认值 / NULL）',
                              },
                              ...preview.columns.map((source) => ({
                                value: `source:${source.index}`,
                                label: `文件列 #${source.index + 1} ${source.name}`,
                              })),
                            ]}
                            disabled={busy || generated}
                            title="选择来源文件列；直接在右侧填写值后以填写的值为准"
                            ariaLabel={`列 ${column.name} 的来源`}
                            onChange={(value) => {
                              clearResult()
                              if (value.startsWith('source:')) {
                                updateMapping(column.name, { mode: 'source', sourceIndex: Number(value.slice('source:'.length)) })
                              } else {
                                updateMapping(column.name, { mode: 'omit' })
                              }
                            }}
                          />
                          <input
                            className="input"
                            data-action={`convert-map-fixed-${index}`}
                            data-target-column={column.name}
                            value={fixedValue}
                            disabled={busy || generated}
                            placeholder={
                              generated
                                ? '—'
                                : autoNow
                                  ? '留空使用当前时间'
                                  : required
                                    ? '必填：直接填写或选择文件列'
                                    : '可选：固定值，留空用默认值'
                            }
                            title={
                              generated
                                ? '数据库自动生成，不能写入'
                                : autoNow
                                  ? '时间类型的必填列：留空时默认使用当前时间'
                                  : required
                                    ? '必填列：直接填写固定值，或在左侧选择文件列'
                                    : '直接填写固定值；留空使用数据库默认值 / NULL，或在左侧选择文件列'
                            }
                            onChange={(event) => {
                              clearResult()
                              const text = event.target.value
                              if (text.trim() === '') updateMapping(column.name, { mode: 'omit' })
                              else updateMapping(column.name, { mode: 'fixed', value: text })
                            }}
                          />
                        </div>
                      )
                    })}
                  </div>
                  {mappingIssue ? (
                    <div className="convert-issue" data-action="convert-map-issue">
                      {mappingIssue}
                    </div>
                  ) : null}
                  <div className="designer-hint">
                    每行对应目标表的一列：右侧输入框可直接填写固定值，左侧可选择文件列（填写值后不再使用文件列）；留空的列使用数据库默认值或
                    NULL，时间类型的必填列留空时使用当前时间。「必填」列不能为空；生成 SQL 的表名、列名和方言都取自所选目标表。
                  </div>
                </>
              ) : (
                <div className="designer-hint">选择文件后即可配置列映射。</div>
              )}
            </div>
          ) : null}

          {upload ? (
            <div className="wizard-section">
              <div className="wizard-title">处理方式</div>
              <div className="convert-modes">
                {modeOptions.map((option) => (
                  <label
                    key={option.value}
                    className={`convert-mode ${mode === option.value ? 'active' : ''} ${option.disabled ? 'disabled' : ''}`}
                    title={option.hint}
                  >
                    <input
                      type="radio"
                      name="convert-mode"
                      data-action={`convert-mode-${option.value}`}
                      value={option.value}
                      checked={mode === option.value}
                      disabled={option.disabled}
                      onChange={() => {
                        clearResult()
                        setMode(option.value)
                      }}
                    />
                    <span className="convert-mode-text">
                      <span className="convert-mode-title">{option.title}</span>
                      <span className="convert-mode-hint">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="designer-hint">
                表名、列名和 SQL 方言都取自所选目标表；只生成 INSERT，不会自动建表。三种处理方式使用同一份列映射和值。
              </div>
            </div>
          ) : null}

          {upload && mode === 'file' ? (
            <div className="designer-hint">
              点击「转换并保存…」后先弹系统保存框；取消保存框不会生成文件，也不会发起转换。
            </div>
          ) : null}
        </fieldset>

        {busy ? (
          progress ? (
            <TransferProgress
              title={progressTitle(progress)}
              detail={progressDetail(progress)}
              percent={progress.percent}
            />
          ) : (
            <div className="convert-busy">
              <Icon name="spinner" size={13} className="spin" />
              {busyLabel || '正在处理…'}
            </div>
          )
        ) : null}

        {savedInfo ? (
          <div className="test-result ok" data-action="convert-saved">
            <Icon name="check" size={14} />
            <span>{savedInfo}</span>
          </div>
        ) : null}

        {importedInfo ? (
          <div className="test-result ok" data-action="convert-imported">
            <Icon name="check" size={14} />
            <span>
              已导入 {importedInfo.inserted.toLocaleString()} 行到 {importedInfo.database}.{importedInfo.table}
            </span>
          </div>
        ) : null}

        {error ? (
          <div className="test-result err" data-action="convert-error">
            <Icon name="warning" size={14} />
            <span>{error}</span>
          </div>
        ) : null}
      </Modal>

      {sqlResult ? (
        <Modal
          title="数据库插入语句"
          subtitle={`${sqlResult.table} · ${sqlResult.rowCount.toLocaleString()} 行 · ${sqlResult.dialect.toUpperCase()}`}
          width={820}
          onClose={() => setSqlResult(null)}
          footer={
            <>
              <div className="grow" />
              <button className="btn sm" onClick={() => setSqlResult(null)}>
                关闭
              </button>
              <button className="btn primary sm" data-action="convert-copy-sql" onClick={() => void copySql()}>
                <Icon name="copy" size={13} />
                复制全部
              </button>
            </>
          }
        >
          <pre className="sql-preview convert-sql-preview" data-action="convert-sql-text">
            {sqlResult.content}
          </pre>
          <div className="designer-hint">
            共 {sqlResult.rowCount.toLocaleString()} 行，生成 {sqlResult.fileName}；可以直接粘贴到 SQL 编辑器里执行。
          </div>
        </Modal>
      ) : null}
    </>
  )
}
