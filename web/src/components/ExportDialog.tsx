import { useEffect, useRef, useState } from 'react'
import type { ColumnInfo, Connection, ContentMode, ExportFormat } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { TransferProgress } from './TransferProgress'
import { ContentModePicker } from './ContentModePicker'
import { SearchableMultiSelect } from './SearchableMultiSelect'
import { exportJobDetail, exportJobTitle, triggerJobDownload, useExportJob } from '../export-job'

interface Props {
  conn: Connection
  database: string
  schema?: string
  table: string
  rowCount?: number
  onClose: () => void
}

const FALLBACK: ExportFormat[] = [
  { value: 'csv', ext: 'csv', mime: '', label: 'CSV 文件' },
  { value: 'txt', ext: 'txt', mime: '', label: '文本文件（制表符分隔）' },
  { value: 'sql', ext: 'sql', mime: '', label: 'SQL 脚本文件' },
  { value: 'json', ext: 'json', mime: '', label: 'JSON 文件' },
  { value: 'xml', ext: 'xml', mime: '', label: 'XML 文件' },
  { value: 'html', ext: 'html', mime: '', label: 'HTML 文件' },
  { value: 'xlsx', ext: 'xlsx', mime: '', label: 'Excel 文件' },
]

export function ExportDialog({ conn, database, schema, table, rowCount, onClose }: Props) {
  const [format, setFormat] = useState('csv')
  const [contentMode, setContentMode] = useState<ContentMode>('data')
  const [formats, setFormats] = useState<ExportFormat[]>(FALLBACK)
  const [xlsxLimit, setXlsxLimit] = useState(100000)
  const [where, setWhere] = useState('')
  const [wholeTable, setWholeTable] = useState(true)
  const [limit, setLimit] = useState('')
  const [tableColumns, setTableColumns] = useState<ColumnInfo[] | null>(null)
  const [columnsLoading, setColumnsLoading] = useState(true)
  const [columnsError, setColumnsError] = useState<string | null>(null)
  const [columnsReload, setColumnsReload] = useState(0)
  const [selectedColumns, setSelectedColumns] = useState<string[]>([])
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const { job, pollError } = useExportJob(jobId)
  const downloadedRef = useRef<string | null>(null)

  const running = starting || (Boolean(jobId) && (!job || job.status === 'running'))
  const done = job?.status === 'done'
  const failed = Boolean(startError || pollError || job?.status === 'error')
  const locked = starting || Boolean(jobId)
  const errorText = startError || pollError || job?.error?.message || ''
  const schemaName = schema || (conn.driver === 'postgres' ? 'public' : database)
  const exportsData = format !== 'sql' || contentMode !== 'schema'
  const subsetColumns =
    exportsData && tableColumns && selectedColumns.length > 0 && selectedColumns.length < tableColumns.length
      ? selectedColumns
      : undefined
  const noColumnsSelected =
    exportsData && Boolean(tableColumns && tableColumns.length) && selectedColumns.length === 0
  const columnsBlocking = exportsData && columnsLoading

  useEffect(() => {
    api
      .exportFormats()
      .then((result) => {
        if (result.formats?.length) setFormats(result.formats)
        if (result.xlsxRowLimit) setXlsxLimit(result.xlsxRowLimit)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    setColumnsLoading(true)
    setColumnsError(null)
    setTableColumns(null)
    setSelectedColumns([])
    api
      .listColumns(conn.id, database, schemaName, table)
      .then((result) => {
        if (cancelled) return
        const list = result.columns || []
        setTableColumns(list)
        setSelectedColumns(list.map((column) => column.name))
      })
      .catch((err) => {
        if (!cancelled) setColumnsError((err as ApiError).message || String(err))
      })
      .finally(() => {
        if (!cancelled) setColumnsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [conn.id, database, schemaName, table, columnsReload])

  useEffect(() => {
    if (job?.status === 'done' && downloadedRef.current !== job.id) {
      downloadedRef.current = job.id
      triggerJobDownload(job.id)
    }
  }, [job])

  const close = () => {
    if (running) return
    onClose()
  }

  const setAllColumns = (checked: boolean) => {
    setSelectedColumns(checked && tableColumns ? tableColumns.map((column) => column.name) : [])
  }

  const start = async () => {
    if (running) return
    setStartError(null)
    setJobId(null)
    setStarting(true)
    try {
      const effectiveLimit = !wholeTable && Number(limit) > 0 ? Math.floor(Number(limit)) : undefined
      let estimatedRows = rowCount
      if (where.trim()) estimatedRows = undefined
      if (format === 'xlsx') estimatedRows = Math.min(estimatedRows || xlsxLimit, xlsxLimit)
      if (effectiveLimit != null) estimatedRows = estimatedRows == null ? effectiveLimit : Math.min(estimatedRows, effectiveLimit)
      if (format === 'sql' && contentMode === 'schema') estimatedRows = undefined
      const created = await api.startExportJob({
        kind: 'table',
        connectionId: conn.id,
        database,
        schema,
        table,
        format,
        where: where.trim() || undefined,
        limit: effectiveLimit,
        estimatedRows,
        contentMode: format === 'sql' ? contentMode : undefined,
        columns: subsetColumns,
      })
      setJobId(created.id)
    } catch (err) {
      setStartError((err as ApiError).message)
    } finally {
      setStarting(false)
    }
  }

  return (
    <Modal
      title="导出向导"
      subtitle={`${database}${schema && schema !== database ? `.${schema}` : ''}.${table}${
        rowCount != null ? ` · 约 ${rowCount.toLocaleString()} 行` : ''
      }`}
      onClose={close}
      closeOnOverlay={!running}
      width={600}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={close} disabled={running}>
            {done || failed ? '关闭' : '取消'}
          </button>
          {done && job ? (
            <button className="btn primary sm" onClick={() => triggerJobDownload(job.id)}>
              <Icon name="download" size={13} />
              保存文件
            </button>
          ) : (
            <button
              className="btn primary sm"
              onClick={start}
              disabled={running || (locked && !failed) || columnsBlocking || noColumnsSelected}
              title={columnsBlocking ? '正在读取表列…' : noColumnsSelected ? '至少选择一列导出' : undefined}
            >
              {running ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="download" size={13} />}
              {running ? '导出中…' : failed ? '重新导出' : '开始导出'}
            </button>
          )}
        </>
      }
    >
      <div className="wizard-section">
        <div className="wizard-title">导出格式</div>
        <div className="format-list">
          {formats.map((item) => (
            <label className={`format-item ${format === item.value ? 'active' : ''}`} key={item.value}>
              <input
                type="radio"
                name="export-format"
                value={item.value}
                checked={format === item.value}
                disabled={locked}
                onChange={() => setFormat(item.value)}
              />
              <span>{item.label}</span>
              <span className="format-ext">*.{item.ext}</span>
            </label>
          ))}
        </div>
      </div>

      {format === 'sql' ? (
        <ContentModePicker
          title="导出内容"
          name="export-table-content-mode"
          value={contentMode}
          onChange={setContentMode}
          disabled={locked}
          hint="只表结构只生成这张表的 CREATE / ALTER / DROP 语句（忽略 WHERE 与最多行数）；只数据只生成 INSERT；表结构 + 数据两者都导出。"
        />
      ) : null}

      <div className="wizard-section export-columns-section" data-action="export-columns-section">
        <div className="wizard-title">
          <span>导出列</span>
          {tableColumns && exportsData ? (
            <span className="export-columns-count" data-action="export-columns-count">
              已选 {selectedColumns.length} / {tableColumns.length} 列
            </span>
          ) : null}
        </div>
        {!exportsData ? (
          <div className="designer-hint">
            当前是「只表结构」，不导出表数据，列选择不生效（表结构仍按完整列导出）。切换到「只数据」或
            「表结构 + 数据」后可以选择导出列。
          </div>
        ) : columnsLoading ? (
          <div className="convert-busy">
            <Icon name="spinner" size={13} className="spin" />
            正在读取表列…
          </div>
        ) : columnsError ? (
          <div className="convert-issue export-columns-error">
            <span>读取列列表失败：{columnsError}；将按全部列导出。</span>
            <button
              className="btn xs"
              data-action="export-columns-retry"
              onClick={() => setColumnsReload((value) => value + 1)}
              disabled={locked}
            >
              重试
            </button>
          </div>
        ) : tableColumns && tableColumns.length ? (
          <>
            <div className="export-columns-picker-row">
              <SearchableMultiSelect
                dataAction="export-columns"
                values={selectedColumns}
                options={tableColumns.map((column) => ({
                  value: column.name,
                  label: column.name,
                  hint: column.dataType,
                }))}
                onChange={setSelectedColumns}
                disabled={locked}
                placeholder="请选择要导出的列"
                title="导出列"
                ariaLabel="导出列"
                searchPlaceholder="请输入关键字查询"
              />
              <button
                className="btn xs"
                data-action="export-columns-all"
                onClick={() => setAllColumns(true)}
                disabled={locked || selectedColumns.length === tableColumns.length}
              >
                全选
              </button>
              <button
                className="btn xs"
                data-action="export-columns-none"
                onClick={() => setAllColumns(false)}
                disabled={locked || !selectedColumns.length}
              >
                清空
              </button>
            </div>
            {selectedColumns.length === 0 ? (
              <div className="convert-issue" data-action="export-columns-issue">
                至少选择一列导出
              </div>
            ) : null}
            <div className="designer-hint">
              默认导出全部列；在导出列下拉框里取消勾选后只导出所选列。SQL 的表结构部分始终按完整表结构导出。
            </div>
          </>
        ) : (
          <div className="designer-hint">这张表没有可读取的列。</div>
        )}
      </div>

      <div className="wizard-section">
        <div className="wizard-title">范围</div>
        <div className="form-grid">
          <div className="field span-2">
            <label>WHERE 条件（可选，直接拼进 SELECT 的 WHERE）</label>
            <input
              className="input mono"
              value={where}
              disabled={locked}
              onChange={(event) => setWhere(event.target.value)}
              placeholder="例如 created_at >= '2026-01-01' AND status = 1"
            />
          </div>
          <div className="field">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={wholeTable}
                disabled={locked}
                onChange={(event) => setWholeTable(event.target.checked)}
              />
              导出整表
            </label>
          </div>
          <div className="field">
            <label>最多行数</label>
            <input
              className="input mono"
              value={limit}
              disabled={locked || wholeTable}
              onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ''))}
              placeholder="不填=不限"
            />
          </div>
        </div>
      </div>

      {format === 'xlsx' ? (
        <div className="designer-hint">
          Excel 是打包成 zip 的格式，必须整份生成，所以最多导出 {xlsxLimit.toLocaleString()} 行；
          更大的数据请先导出 CSV。
        </div>
      ) : (
        <div className="designer-hint">导出在服务端流式生成到临时文件，全部写完后才会触发文件下载。</div>
      )}

      {starting || jobId || startError || pollError ? (
        <div style={{ marginTop: 12 }}>
          {starting || (!job && jobId) ? (
            <TransferProgress title={starting ? '正在创建导出任务…' : '正在启动导出任务…'} />
          ) : job ? (
            <TransferProgress
              title={exportJobTitle(job)}
              detail={exportJobDetail(job)}
              percent={job.percent}
              state={job.status === 'done' ? 'done' : job.status === 'error' ? 'error' : 'running'}
            />
          ) : null}
          {errorText ? (
            <div className="test-result err" style={{ marginTop: 8 }}>
              <Icon name="warning" size={14} />
              <span>{errorText}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}
