import { useMemo, useRef, useState } from 'react'
import type { ColumnInfo, Connection, ContentMode } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'
import { TransferProgress } from './TransferProgress'
import { ContentModePicker } from './ContentModePicker'
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_MB,
  formatBytes,
  formatDuration,
  nativeFilePath,
  supportsMysqlCliImport,
} from '../limits'
import type { ImportProgressEvent } from '../types'

interface Props {
  conn: Connection
  database: string
  schema?: string
  table: string
  tableColumns: ColumnInfo[]
  onClose: () => void
  onDone: () => void
}

export function ImportDialog({ conn, database, schema, table, tableColumns, onClose, onDone }: Props) {
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [format, setFormat] = useState<'csv' | 'txt' | 'json' | 'sql'>('csv')
  const [fileName, setFileName] = useState('')
  const [content, setContent] = useState('')
  const [selectedFile, setSelectedFile] = useState<{
    name: string
    size: number
    autoPath: boolean
  } | null>(null)
  const [localPath, setLocalPath] = useState('')
  const [useMysqlCli, setUseMysqlCli] = useState(false)
  const [contentMode, setContentMode] = useState<ContentMode>('all')
  const [transaction, setTransaction] = useState(false)
  const [hasHeader, setHasHeader] = useState(true)
  const [delimiter, setDelimiter] = useState(',')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    mode?: string
    inserted?: number
    statements?: number
    message?: string
    durationMs?: number
    bytes?: number
    contentMode?: ContentMode
  } | null>(null)

  const supportsCli = supportsMysqlCliImport(conn.driver)
  const cliRequired = Boolean(
    format === 'sql' && selectedFile && selectedFile.size > MAX_IMPORT_BYTES && supportsCli,
  )
  const cliActive = Boolean(
    format === 'sql' && supportsCli && selectedFile && (cliRequired || useMysqlCli),
  )

  const fileColumns = useMemo(() => {
    if (!content) return [] as string[]
    // 大文件只看开头一小段找表头，避免把几百 MB 的内容整段拆行
    const firstLine = content.slice(0, 64 * 1024).split(/\r?\n/).find((line) => line.trim() !== '')
    if (!firstLine) return []
    if (format === 'json') return []
    if (!hasHeader) return []
    const cells = firstLine.split(delimiter)
    return cells.map((cell) => cell.replace(/^"|"$/g, '').trim())
  }, [content, delimiter, format, hasHeader])

  const changeFormat = (next: 'csv' | 'txt' | 'json' | 'sql') => {
    setFormat(next)
    // 超过上限的大文件只在 SQL + MySQL 系连接上走本机 mysql 客户端；切到别的格式就没法读了
    if (selectedFile && selectedFile.size > MAX_IMPORT_BYTES && next !== 'sql') {
      setSelectedFile(null)
      setFileName('')
      setContent('')
      setLocalPath('')
      setUseMysqlCli(false)
      setError(`文件超过 ${MAX_IMPORT_MB}MB，只能用本机 mysql 命令行导入 .sql 脚本，CSV / JSON 请拆分后再导入`)
    }
  }

  const onPick = async (file: File) => {
    setError(null)
    setResult(null)
    setProgress(null)
    const lower = file.name.toLowerCase()
    const guessedFormat: 'json' | 'sql' | 'txt' | 'csv' = lower.endsWith('.json')
      ? 'json'
      : lower.endsWith('.sql')
        ? 'sql'
        : lower.endsWith('.txt') || lower.endsWith('.tsv')
          ? 'txt'
          : 'csv'
    const autoPath = nativeFilePath(file)
    setSelectedFile({ name: file.name, size: file.size, autoPath: Boolean(autoPath) })
    setLocalPath(autoPath)
    setUseMysqlCli(false)
    setFileName(file.name)
    setContent('')

    if (file.size > MAX_IMPORT_BYTES) {
      if (guessedFormat !== 'sql') {
        setSelectedFile(null)
        setFileName('')
        setLocalPath('')
        setError(
          `文件超过 ${MAX_IMPORT_MB}MB：只有 MySQL / MariaDB / TiDB 的 .sql 脚本可以改用本机 mysql 命令行导入；CSV / JSON 请拆分后再导入`,
        )
        return
      }
      if (!supportsCli) {
        setSelectedFile(null)
        setFileName('')
        setLocalPath('')
        setError(`文件超过 ${MAX_IMPORT_MB}MB：当前连接类型不支持用本机 mysql 命令导入，请拆分后再导入`)
        return
      }
      setFormat('sql')
      return
    }

    // 页面内导入上限以内仍走原有流程
    const text = await file.text()
    setContent(text)
    setFileName(file.name)
    if (lower.endsWith('.json')) setFormat('json')
    else if (lower.endsWith('.sql')) setFormat('sql')
    else if (lower.endsWith('.txt') || lower.endsWith('.tsv')) {
      setFormat('txt')
      setDelimiter('\t')
    } else {
      setFormat('csv')
      setDelimiter(',')
    }
  }

  const submit = async () => {
    if (!selectedFile) {
      setError('还没有选择文件')
      return
    }
    setError(null)

    if (format === 'sql' && cliActive) {
      const filePath = localPath.trim()
      if (!filePath) {
        setError('请填写 SQL 文件在运行 DBShell 这台电脑上的绝对路径')
        return
      }
      setProgress({ type: 'phase', phase: 'cli', message: '正在准备用本机 mysql 客户端导入…' })
      setBusy(true)
      try {
        const response = await api.importDatabaseCli(
          conn.id,
          {
            database,
            // 单表 SQL 导出一向遇错即停；整体事务也要求遇错即停才能回滚
            stopOnError: true,
            filePath,
            contentMode,
            transaction,
          },
          (event) => setProgress(event),
        )
        setResult({
          mode: 'cli',
          durationMs: response.durationMs,
          bytes: response.bytes,
          contentMode: response.contentMode,
        })
        toast.ok(
          response.durationMs
            ? `mysql 命令行导入完成（用时 ${formatDuration(response.durationMs)}）`
            : 'mysql 命令行导入完成',
        )
        onDone()
      } catch (err) {
        setError((err as ApiError).message)
      } finally {
        setBusy(false)
        setProgress(null)
      }
      return
    }

    if (!content.trim()) {
      setError('还没有选择文件')
      return
    }
    setProgress({ type: 'phase', phase: 'parse', message: '正在准备导入…' })
    setBusy(true)
    try {
      const response = await api.importDataStream(
        conn.id,
        {
          database,
          schema,
          table,
          format,
          content,
          columns: format === 'sql' ? undefined : fileColumns.length ? fileColumns : undefined,
          options: { delimiter, hasHeader },
          contentMode: format === 'sql' ? contentMode : undefined,
          transaction: format === 'sql' ? transaction : undefined,
        },
        (event) => setProgress(event),
      )
      setResult(response)
      toast.ok(
        response.mode === 'sql'
          ? `已执行 ${response.statements} 条语句`
          : `已导入 ${response.inserted ?? 0} 行`,
      )
      onDone()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <Modal
      title="导入向导"
      subtitle={`导入到 ${database}${schema && schema !== database ? `.${schema}` : ''}.${table}`}
      onClose={() => {
        if (!busy) onClose()
      }}
      closeOnOverlay={!busy}
      width={720}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button
            className="btn primary sm"
            onClick={submit}
            disabled={busy || (!content && !cliActive)}
          >
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
            {busy ? '导入中…' : '开始导入'}
          </button>
        </>
      }
    >
      <div className="wizard-section">
        <div className="wizard-title">选择文件</div>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,.tsv,.json,.sql"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void onPick(file)
            event.target.value = ''
          }}
        />
        <div className="file-picker">
          <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Icon name="upload" size={13} />
            选择文件
          </button>
          <span className="file-name">
            {fileName ||
              `支持 .csv / .txt / .tsv / .json / .sql，上限 ${MAX_IMPORT_MB}MB${
                supportsCli ? '（更大的 .sql 走本机 mysql 客户端）' : ''
              }`}
          </span>
          {content ? <span className="panel-count">{(content.length / 1024).toFixed(1)} KB</span> : null}
        </div>
        {format === 'sql' && supportsCli && selectedFile ? (
          <div className="field">
            <label className="checkbox">
              <input
                type="checkbox"
                className="cli-import-toggle"
                checked={cliActive}
                disabled={busy || cliRequired}
                onChange={(event) => setUseMysqlCli(event.target.checked)}
              />
              用本机 mysql 客户端导入（更快）
            </label>
            <div className="designer-hint">
              {cliRequired
                ? `文件 ${formatBytes(selectedFile.size)} 超过 ${MAX_IMPORT_MB}MB，已自动改用本机 mysql 客户端。`
                : '跳过浏览器上传和页面内逐条执行，需要本机已安装 mysql 客户端。'}
            </div>
          </div>
        ) : null}
        {cliActive ? (
          <div className="field">
            <label>本机 SQL 文件路径</label>
            <input
              className="input cli-import-path"
              value={localPath}
              disabled={busy}
              onChange={(event) => setLocalPath(event.target.value)}
              placeholder="例如 D:\backup\shop.sql"
            />
            <div className="designer-hint">
              {selectedFile && selectedFile.size > MAX_IMPORT_MB
                ? `文件 ${formatBytes(selectedFile.size)} 超过 ${MAX_IMPORT_MB}MB，将用本机 mysql 命令行客户端导入（等效于 `
                : '将用本机 mysql 命令行客户端导入（等效于 '}
              <code>mysql -u用户名 -p 数据库名 &lt; 文件.sql</code>
              ）。密码通过临时选项文件传递，不会出现在命令行里；需要本机已安装 mysql 客户端并在 PATH 中可用（也可用环境变量
              DBSHELL_MYSQL_CLI 指定 mysql.exe）。
              {selectedFile?.autoPath
                ? ' 文件路径已自动读取。'
                : ' 浏览器模式拿不到本地路径，请填文件在运行 DBShell 这台电脑上的绝对路径。'}
            </div>
          </div>
        ) : null}
      </div>

      <div className="wizard-section">
        <div className="wizard-title">格式</div>
        <div className="format-list">
          {[
            ['csv', 'CSV / 分隔符文本'],
            ['json', 'JSON（对象数组）'],
            ['sql', 'SQL 脚本（逐条执行）'],
          ].map(([value, label]) => (
            <label className={`format-item ${format === value ? 'active' : ''}`} key={value}>
              <input
                type="radio"
                name="import-format"
                value={value}
                checked={format === value}
                disabled={busy}
                onChange={() => changeFormat(value as 'csv' | 'json' | 'sql')}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>

      {format === 'sql' ? (
        <>
          <ContentModePicker
            title="导入内容"
            name="import-table-content-mode"
            value={contentMode}
            onChange={setContentMode}
            disabled={busy}
            hint="只表结构只执行 CREATE / ALTER / DROP 等结构语句；只数据只执行 INSERT / UPDATE / DELETE 等数据语句；SET / USE 等会话语句两种模式都保留。"
          />
          <div className="wizard-section">
            <label className="checkbox">
              <input
                type="checkbox"
                className="import-transaction-toggle"
                checked={transaction}
                disabled={busy}
                onChange={(event) => setTransaction(event.target.checked)}
              />
              整体事务（更快；遇到错误会立即停止并整体回滚）
            </label>
            {transaction ? (
              <div className="designer-hint">
                MySQL / MariaDB / TiDB 的 CREATE / ALTER / DROP 等 DDL 会隐式提交，DDL 本身无法回滚
                （之后的 DML 仍会回滚）；脚本里自带的 COMMIT / ROLLBACK 也会打断整体事务。
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {format === 'csv' || format === 'txt' ? (
        <div className="wizard-section">
          <div className="wizard-title">CSV 选项</div>
          <div className="form-grid">
            <div className="field">
              <label>分隔符</label>
              <select className="input" value={delimiter} onChange={(event) => setDelimiter(event.target.value)}>
                <option value=",">逗号 ,</option>
                <option value={'\t'}>制表符 Tab</option>
                <option value=";">分号 ;</option>
                <option value="|">竖线 |</option>
              </select>
            </div>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <label className="checkbox">
                <input type="checkbox" checked={hasHeader} onChange={(event) => setHasHeader(event.target.checked)} />
                首行是列名
              </label>
            </div>
          </div>
        </div>
      ) : null}

      {format !== 'sql' && fileColumns.length ? (
        <div className="wizard-section">
          <div className="wizard-title">字段</div>
          <div className="import-columns">
            {fileColumns.map((name) => {
              const exists = tableColumns.some((column) => column.name === name)
              return (
                <span className={`import-col ${exists ? 'ok' : 'warn'}`} key={name} title={exists ? '表里有这一列' : '表里没有这一列，导入会失败'}>
                  {name}
                  {exists ? null : <Icon name="warning" size={10} />}
                </span>
              )
            })}
          </div>
          <div className="designer-hint">文件里的列名会直接当作目标列名；标黄的是表里不存在的列，先确认再导入。</div>
        </div>
      ) : null}

      {result ? (
        <div className="test-result ok" style={{ marginTop: 10 }}>
          <Icon name="check" size={14} />
          <span>
            {result.mode === 'cli'
              ? `mysql 命令行导入完成${result.durationMs ? `（用时 ${formatDuration(result.durationMs)}）` : ''}${
                  result.bytes ? `，文件 ${formatBytes(result.bytes)}` : ''
                }${result.contentMode && result.contentMode !== 'all' ? `，内容：${
                  result.contentMode === 'schema' ? '只表结构' : '只数据'
                }` : ''}`
              : result.mode === 'sql'
                ? `已执行 ${result.statements} 条语句`
                : `已导入 ${result.inserted ?? 0} 行${result.message ? ` · ${result.message}` : ''}`}
          </span>
        </div>
      ) : null}

      {busy && progress ? (
        <div style={{ marginTop: 10 }}>
          <TransferProgress
            title={tableImportTitle(progress)}
            detail={tableImportDetail(progress)}
            percent={progress.percent}
          />
        </div>
      ) : null}

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  )
}

function tableImportTitle(event: ImportProgressEvent) {
  if (event.phase === 'parse') return event.message || '正在读取导入内容…'
  if (event.phase === 'insert') {
    return `正在写入数据 ${event.inserted ?? 0} / ${event.total ?? 0} 行`
  }
  if (event.phase === 'sql') {
    return event.index != null
      ? `正在执行语句 ${event.index} / ${event.total ?? 0}`
      : `正在执行 ${event.total ?? 0} 条语句…`
  }
  if (event.phase === 'cli') return event.message || '正在用本机 mysql 客户端导入…'
  return event.message || '正在导入…'
}

function tableImportDetail(event: ImportProgressEvent) {
  if (event.phase === 'insert') {
    return event.total ? `已写入 ${event.inserted ?? 0} 行` : ''
  }
  if (event.phase === 'sql') {
    return event.index != null
      ? `成功 ${event.succeeded ?? 0} · 失败 ${event.failed ?? 0}`
      : 'SQL 脚本按驱动事务规则执行'
  }
  if (event.phase === 'cli') {
    const parts: string[] = []
    if (event.totalBytes) {
      parts.push(`${formatBytes(event.bytes ?? 0)} / ${formatBytes(event.totalBytes)}`)
    }
    if (event.elapsedMs != null) parts.push(`已用时 ${formatDuration(event.elapsedMs)}`)
    return parts.join(' · ')
  }
  return event.message || ''
}
