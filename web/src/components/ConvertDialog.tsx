import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ColumnInfo,
  Connection,
  ConvertColumnSetting,
  ConvertColumnSettingType,
  ConvertColumnType,
  ConvertFormat,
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

interface FormatInfo {
  value: ConvertFormat
  label: string
  ext: string
  hint: string
}

const FORMATS: FormatInfo[] = [
  { value: 'sql', label: 'SQL 脚本', ext: 'sql', hint: '生成 INSERT 插入语句（不包含建表语句）' },
  { value: 'csv', label: 'CSV', ext: 'csv', hint: 'UTF-8（带 BOM），逗号分隔' },
  { value: 'json', label: 'JSON', ext: 'json', hint: '对象数组，一行一条记录' },
  { value: 'xlsx', label: 'Excel', ext: 'xlsx', hint: '单工作表的 .xlsx 文件' },
]

const DIALECTS = [
  { value: 'mysql', label: 'MySQL / MariaDB / TiDB' },
  { value: 'postgres', label: 'PostgreSQL' },
  { value: 'mssql', label: 'SQL Server' },
  { value: 'oracle', label: 'Oracle' },
  { value: 'dameng', label: '达梦 DM8' },
  { value: 'sqlite', label: 'SQLite' },
]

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

function defaultTableName(fileName: string) {
  const base = fileName.replace(/\.[^.]+$/, '').trim()
  return base || 'table_name'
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
  const [columns, setColumns] = useState<ConvertColumnSetting[]>([])
  const [format, setFormat] = useState<ConvertFormat>('sql')
  const [mode, setMode] = useState<Mode>('file')
  const [dialect, setDialect] = useState('mysql')
  const [tableName, setTableName] = useState('')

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

  /* 直接导入用的目标（连接 → 库 → 表） */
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

  // 可复制插入语句只对 SQL 目标有意义；没有连接时「直接导入」不可用
  useEffect(() => {
    if (format !== 'sql' && mode === 'copy') setMode('file')
  }, [format, mode])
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
        const hasAnyHeader = result.columns.some((column) => column.hasHeader)
        setColumns(
          result.columns.map((column) => ({
            index: column.index,
            name: column.name,
            type: 'auto',
            include: hasAnyHeader ? column.hasHeader : true,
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

  /* ---------------- 直接导入：库列表、表列表、列 ---------------- */

  useEffect(() => {
    if (mode !== 'import' || !targetConnId) return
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
  }, [mode, targetConnId, connections])

  useEffect(() => {
    if (mode !== 'import' || !targetConnId || !targetDatabase) return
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
  }, [mode, targetConnId, targetDatabase])

  useEffect(() => {
    if (mode !== 'import' || !targetConnId || !targetDatabase || !targetTableKey) {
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
  }, [mode, targetConnId, targetDatabase, targetTableKey, targetTables])

  /* ---------------- 校验 ---------------- */

  const includedColumns = columns.filter((column) => column.include)

  let columnIssue = ''
  if (upload && preview) {
    if (!includedColumns.length) columnIssue = '至少勾选一列才能转换'
    else if (includedColumns.some((column) => !column.name.trim())) columnIssue = '列名不能为空，请填写要输出的列名'
    else {
      const seen = new Map<string, string>()
      for (const column of includedColumns) {
        const name = column.name.trim()
        const key = name.toLowerCase()
        if (seen.has(key)) {
          columnIssue = `列名不能重复：「${seen.get(key)}」和「${name}」`
          break
        }
        seen.set(key, name)
      }
    }
    if (!columnIssue && preview.totalRows === 0) columnIssue = '当前选择没有数据行，无法转换'
  }

  // PostgreSQL / Oracle / 达梦 的标识符是区分大小写的（驱动会加引号）；其余数据库按不区分大小写匹配
  const targetCaseSensitive = ['postgres', 'oracle', 'dameng'].includes(String(targetConn?.driver || ''))
  const sameTargetColumn = (left: string, right: string) =>
    targetCaseSensitive ? left === right : left.toLowerCase() === right.toLowerCase()

  const missingTargetColumns = useMemo(() => {
    if (!targetColumns) return [] as string[]
    return includedColumns
      .map((column) => column.name.trim())
      .filter(
        (name) =>
          name &&
          !targetColumns.some((column) =>
            ['postgres', 'oracle', 'dameng'].includes(String(targetConn?.driver || ''))
              ? column.name === name
              : column.name.toLowerCase() === name.toLowerCase(),
          ),
      )
  }, [targetColumns, columns, targetConn?.driver])

  let importIssue = ''
  if (mode === 'import') {
    if (!connections.length) importIssue = '还没有数据库连接，请先在左侧新建连接'
    else if (!targetConn) importIssue = '请选择目标连接'
    else if (targetDbLoading) importIssue = '正在读取数据库列表…'
    else if (targetDbError) importIssue = targetDbError
    else if (!targetDatabase) importIssue = '请选择目标数据库'
    else if (targetTablesLoading) importIssue = '正在读取目标表列表…'
    else if (targetTablesError) importIssue = targetTablesError
    else if (!targetTable) importIssue = '请选择要导入的目标表'
    else if (targetColumnsLoading) importIssue = '正在读取目标表的列…'
    else if (targetColumnsError) importIssue = targetColumnsError
    else if (!targetColumns) importIssue = '目标表的列还没有读取完成'
    else if (missingTargetColumns.length) importIssue = `目标表没有这些列：${missingTargetColumns.join('、')}`
  }

  let startIssue = ''
  if (!fileMeta || !upload) startIssue = '请先选择要转换的文件'
  else if (uploading) startIssue = '正在解析文件…'
  else if (previewLoading) startIssue = '正在读取预览…'
  else if (!preview || !sheetName) startIssue = '请选择工作表和表头'
  else if (columnIssue) startIssue = columnIssue
  else if (mode === 'import' && importIssue) startIssue = importIssue
  else if (mode !== 'import' && format === 'sql' && !tableName.trim()) startIssue = '请填写 SQL 插入语句使用的表名'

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
    setSheetName('')
    setHeaderChoice('auto')
    try {
      const info = await api.convertUpload(file)
      const preferred = info.sheets.find((sheet) => !sheet.empty) || info.sheets[0]
      setUpload(info)
      setFileMeta({ name: file.name, size: file.size, sourceDir: sourceDirOf(file) })
      setSheetName(preferred?.name || '')
      setHeaderChoice('auto')
      setTableName(defaultTableName(info.fileName))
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
    columns: columns.map((column) => ({ ...column, name: column.name.trim() })),
    format,
    dialect,
    table: tableName.trim() || undefined,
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
        const result = await api.convertContent({ ...payloadBase(), format: 'sql', table: tableName.trim() })
        setSqlResult({
          content: result.content,
          fileName: result.fileName,
          rowCount: result.rowCount,
          table: tableName.trim(),
          dialect,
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
      const info = FORMATS.find((item) => item.value === format)!
      const fileName = `${preview.fileNameBase || 'converted'}.${info.ext}`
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
          toast.ok('已开始下载转换后的文件')
        } else {
          setSavedInfo(saved ? `已保存：${saved}` : '文件已保存')
          toast.ok('转换完成，文件已保存')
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
      const data = await api.convertRows({ ...payloadBase(), table: undefined, format: 'json' })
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
  const formatInfo = FORMATS.find((item) => item.value === format)!
  const hasTargetColumns = Boolean(targetColumns)
  const modeOptions: { value: Mode; title: string; hint: string; disabled?: boolean }[] = [
    {
      value: 'import',
      title: '生成后直接导入数据库',
      hint: connections.length ? '不保存文件，写入已有表' : '还没有连接，请先在左侧新建连接',
      disabled: !connections.length,
    },
    { value: 'file', title: '生成文件', hint: '弹出保存框，另存为文件' },
  ]
  if (format === 'sql') {
    modeOptions.push({ value: 'copy', title: '生成可复制数据库插入语句', hint: '不保存文件，生成后可直接复制 SQL' })
  }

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
        subtitle={`把 Excel / CSV / JSON 转成 SQL、CSV、JSON 或 Excel · 单文件不超过 ${MAX_CONVERT_MB}MB`}
        width={860}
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
          {upload ? (
            <div className="wizard-section">
              <div className="wizard-title">工作表与表头</div>
              <div className="convert-sheet-row">
                <div className="field">
                  <label>工作表</label>
                  {upload.sheets.length > 1 ? (
                    <select
                      className="select"
                      data-action="convert-sheet"
                      value={sheetName}
                      onChange={(event) => {
                        clearResult()
                        setSheetName(event.target.value)
                        setHeaderChoice('auto')
                        setPreview(null)
                        setColumns([])
                      }}
                    >
                      {upload.sheets.map((sheet) => (
                        <option key={sheet.name} value={sheet.name} disabled={sheet.empty}>
                          {sheet.name}
                          {sheet.empty ? '（空表）' : `（${sheet.rowCount} 行 × ${sheet.colCount} 列）`}
                        </option>
                      ))}
                    </select>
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
                    <select
                      className="select"
                      data-action="convert-header-row"
                      value={String(headerChoice)}
                      disabled={!uploadSheet || uploadSheet.empty}
                      onChange={(event) => {
                        clearResult()
                        const value = event.target.value
                        setHeaderChoice(value === 'auto' ? 'auto' : Number(value))
                        setPreview(null)
                        setColumns([])
                      }}
                    >
                      <option value="auto">
                        自动识别
                        {uploadSheet
                          ? uploadSheet.suggestedHeaderRow > 0
                            ? `（第 ${uploadSheet.suggestedHeaderRow} 行）`
                            : '（无表头）'
                          : ''}
                      </option>
                      <option value="0">无表头（第一行也算数据）</option>
                      {Array.from({ length: sheetHeaderLimit }, (_, index) => index + 1).map((rowNumber) => (
                        <option key={rowNumber} value={String(rowNumber)}>
                          第 {rowNumber} 行
                        </option>
                      ))}
                    </select>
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
              <div className="wizard-title">列与预览</div>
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
                            <div className={`convert-column ${setting.include ? '' : 'off'}`} key={column.index}>
                              <label
                                className="checkbox convert-col-include"
                                title={column.hasHeader ? '勾选后输出这一列' : '这一列没有表头，默认不勾选；勾选后请填写列名'}
                              >
                                <input
                                  type="checkbox"
                                  data-action={`convert-column-include-${column.index}`}
                                  checked={setting.include}
                                  onChange={(event) => {
                                    const include = event.target.checked
                                    setColumns((previous) =>
                                      previous.map((item) => (item.index === column.index ? { ...item, include } : item)),
                                    )
                                  }}
                                />
                                <span>{column.hasHeader ? `#${column.index + 1}` : '无表头'}</span>
                              </label>
                              <input
                                className="input"
                                data-action={`convert-column-name-${column.index}`}
                                value={setting.name}
                                placeholder={`col_${column.index + 1}`}
                                title={column.hasHeader ? `原表头：${column.sourceName}` : '这一列没有表头'}
                                onChange={(event) => {
                                  const name = event.target.value
                                  setColumns((previous) =>
                                    previous.map((item) => (item.index === column.index ? { ...item, name } : item)),
                                  )
                                }}
                              />
                              <select
                                className="select"
                                data-action={`convert-column-type-${column.index}`}
                                value={setting.type}
                                title="这一列在输出时按什么类型处理"
                                onChange={(event) => {
                                  const type = event.target.value as ConvertColumnSettingType
                                  setColumns((previous) =>
                                    previous.map((item) => (item.index === column.index ? { ...item, type } : item)),
                                  )
                                }}
                              >
                                {COLUMN_TYPES.map((type) => (
                                  <option key={type.value} value={type.value}>
                                    {type.value === 'auto' ? `自动（${TYPE_LABELS[column.inferredType]}）` : type.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )
                        })}
                      </div>
                      <div className="designer-hint">
                        无表头的列（例如序号列）默认不勾选；勾选后列名用于 SQL 列名 / 表头 / JSON 字段名。改动列名会立即生效。
                      </div>
                      {columnIssue ? <div className="convert-issue">{columnIssue}</div> : null}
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
                              {preview.columns.map((column) => {
                                const setting = columns.find((item) => item.index === column.index)
                                return (
                                  <th key={column.index} className={setting && !setting.include ? 'off' : undefined}>
                                    {setting?.name || column.name}
                                  </th>
                                )
                              })}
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
              <div className="wizard-title">目标格式</div>
              <div className="format-list">
                {FORMATS.map((item) => (
                  <button
                    type="button"
                    key={item.value}
                    data-action={`convert-format-${item.value}`}
                    className={`format-item ${format === item.value ? 'active' : ''}`}
                    onClick={() => {
                      clearResult()
                      setFormat(item.value)
                    }}
                  >
                    {item.label}
                    <span className="format-ext">.{item.ext}</span>
                  </button>
                ))}
              </div>
              <div className="designer-hint">{formatInfo.hint}</div>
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
                {format === 'sql'
                  ? 'SQL 目标有三种处理方式；生成后可复制的插入语句只在 SQL 目标下出现。'
                  : '其他目标格式只提供「直接导入数据库」和「生成文件」两种处理方式。'}
              </div>
            </div>
          ) : null}

          {upload && format === 'sql' && mode !== 'import' ? (
            <div className="wizard-section">
              <div className="wizard-title">SQL 选项</div>
              <div className="form-grid">
                <div className="field">
                  <label>SQL 方言</label>
                  <select
                    className="select"
                    data-action="convert-dialect"
                    value={dialect}
                    onChange={(event) => setDialect(event.target.value)}
                  >
                    {DIALECTS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>表名</label>
                  <input
                    className="input"
                    data-action="convert-table-name"
                    value={tableName}
                    placeholder="例如 exam_body_part"
                    onChange={(event) => setTableName(event.target.value)}
                  />
                </div>
              </div>
              <div className="designer-hint">
                只生成 INSERT 语句，不会自动建表；表名和列名会按所选方言自动加引号。
              </div>
            </div>
          ) : null}

          {upload && mode === 'import' ? (
            <div className="wizard-section">
              <div className="wizard-title">导入到已有表</div>
              {!connections.length ? (
                <div className="designer-hint">还没有数据库连接。请先在左侧新建连接，再回来使用直接导入。</div>
              ) : (
                <>
                  <div className="form-grid">
                    <div className="field">
                      <label>连接</label>
                      <select
                        className="select"
                        data-action="convert-target-connection"
                        value={targetConnId}
                        onChange={(event) => setTargetConnId(event.target.value)}
                      >
                        {connections.map((conn) => (
                          <option key={conn.id} value={conn.id}>
                            {conn.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>数据库</label>
                      <select
                        className="select"
                        data-action="convert-target-database"
                        value={targetDatabase}
                        disabled={targetDbLoading || !targetDatabases.length}
                        onChange={(event) => setTargetDatabase(event.target.value)}
                      >
                        {!targetDatabases.length ? (
                          <option value="">{targetDbLoading ? '正在读取…' : '没有可选的数据库'}</option>
                        ) : null}
                        {targetDatabases.map((database) => (
                          <option key={database.name} value={database.name}>
                            {database.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field span-2">
                      <label>表</label>
                      <select
                        className="select"
                        data-action="convert-target-table"
                        value={targetTableKey}
                        disabled={targetTablesLoading || !targetTables.length}
                        onChange={(event) => setTargetTableKey(event.target.value)}
                      >
                        <option value="">
                          {targetTablesLoading ? '正在读取目标表…' : targetTables.length ? '请选择已有表' : '这个数据库里没有表'}
                        </option>
                        {targetTables.map((table) => (
                          <option key={tableKey(table)} value={tableKey(table)}>
                            {table.schema && table.schema !== targetDatabase ? `${table.schema}.${table.name}` : table.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {targetDbError ? <div className="convert-issue">{targetDbError}</div> : null}
                  {targetTablesError ? <div className="convert-issue">{targetTablesError}</div> : null}
                  {targetColumnsError ? <div className="convert-issue">{targetColumnsError}</div> : null}
                  {targetTable ? (
                    <div className="convert-target-info">
                      {targetColumnsLoading ? (
                        <span className="designer-hint">正在读取目标表的列…</span>
                      ) : hasTargetColumns && targetColumns ? (
                        <>
                          <div className="import-columns">
                            {includedColumns.length === 0 ? (
                              <span className="designer-hint">还没有勾选要导入的列。</span>
                            ) : (
                              includedColumns.map((column) => {
                                const name = column.name.trim()
                                const exists = targetColumns.some((item) => sameTargetColumn(item.name, name))
                                return (
                                  <span
                                    className={`import-col ${exists ? 'ok' : 'warn'}`}
                                    key={column.index}
                                    title={exists ? '目标表里有这一列' : '目标表里没有这一列，导入前请在上面的列设置里改名'}
                                  >
                                    {name || '（空）'}
                                    {exists ? null : <Icon name="warning" size={10} />}
                                  </span>
                                )
                              })
                            )}
                          </div>
                          <div className="designer-hint">
                            会按上方列名写入所选表；目标表必须已存在，且标黄的列需要先改名。不会自动建表。
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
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
