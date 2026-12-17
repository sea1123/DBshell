import { useRef, useState } from 'react'
import type { Connection, ContentMode, DatabaseImportResult, ImportProgressEvent } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'
import { inspectDumpScript } from '../dump-check'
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

interface Props {
  conn: Connection
  database?: string
  onClose: () => void
  onDone: () => void
}

/**
 * 整库导入：选一个 .sql 脚本，按语句执行。
 * - 内容可选：只表结构 / 只数据 / 表结构+数据；
 * - MySQL 系连接可走本机 mysql 客户端（>100MB 自动切换）；
 * - 可选整体事务（失败整体回滚；MySQL 的 DDL 会隐式提交）。
 */
export function ImportDatabaseDialog({ conn, database, onClose, onDone }: Props) {
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement | null>(null)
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
  const [dumpCheck, setDumpCheck] = useState(() => inspectDumpScript(''))
  const [allowIncomplete, setAllowIncomplete] = useState(false)
  const [targetDb, setTargetDb] = useState(database || '')
  const [stopOnError, setStopOnError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<DatabaseImportResult | null>(null)

  const supportsCli = supportsMysqlCliImport(conn.driver)
  const cliRequired = Boolean(selectedFile && selectedFile.size > MAX_IMPORT_BYTES)
  const cliActive = Boolean(selectedFile && supportsCli && (cliRequired || useMysqlCli))

  const pickFile = async (file?: File | null) => {
    if (!file) return
    setError(null)
    setResult(null)
    setProgress(null)
    setDumpCheck(inspectDumpScript(''))
    setAllowIncomplete(false)
    const autoPath = nativeFilePath(file)
    setSelectedFile({ name: file.name, size: file.size, autoPath: Boolean(autoPath) })
    setLocalPath(autoPath)
    setUseMysqlCli(false)
    setFileName(file.name)
    setContent('')

    if (file.size > MAX_IMPORT_BYTES) {
      if (!supportsCli) {
        setSelectedFile(null)
        setLocalPath('')
        setFileName('')
        setError(`文件超过 ${MAX_IMPORT_MB}MB，当前连接类型不支持用本机 mysql 命令导入，请拆分后再导入`)
        return
      }
      // 超过上限：不把文件读进浏览器内存，自动走本机 mysql 客户端
      return
    }

    const text = await file.text()
    setContent(text)
    setDumpCheck(inspectDumpScript(text))
    setAllowIncomplete(false)
  }

  const submit = async () => {
    if (!selectedFile) {
      setError('请先选择 .sql 文件')
      return
    }
    if (dumpCheck.incomplete && !allowIncomplete) {
      setError('这个 SQL 脚本不完整，请重新导出后再导入，或勾选下方「仍然继续导入」')
      return
    }
    const effectiveStop = transaction ? true : stopOnError
    setError(null)

    if (cliActive) {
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
            database: targetDb || undefined,
            stopOnError: effectiveStop,
            filePath,
            contentMode,
            transaction,
          },
          (event) => setProgress(event),
        )
        setResult(response)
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
      setError('请先选择 .sql 文件')
      return
    }
    setProgress({ type: 'phase', phase: 'parse', message: '正在准备导入…' })
    setBusy(true)
    try {
      const response = await api.importDatabaseStream(
        conn.id,
        { database: targetDb || undefined, stopOnError: effectiveStop, contentMode, transaction },
        content,
        (event) => setProgress(event),
      )
      setResult(response)
      const rolledBack = response.rolledBack ? '（已整体回滚）' : ''
      if ((response.failed ?? 0) === 0) {
        toast.ok(`导入完成：${response.succeeded ?? 0} 条语句全部执行成功`)
      } else {
        toast.err(`导入完成：${response.succeeded ?? 0} 成功 / ${response.failed ?? 0} 失败${rolledBack}`)
      }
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
      title="导入数据库"
      subtitle={`${conn.name}${targetDb ? ` · ${targetDb}` : ''}`}
      onClose={() => {
        if (!busy) onClose()
      }}
      closeOnOverlay={!busy}
      width={620}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            {result ? '关闭' : '取消'}
          </button>
          <button
            className="btn primary sm"
            onClick={submit}
            disabled={busy || !selectedFile || (dumpCheck.incomplete && !allowIncomplete)}
          >
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="upload" size={13} />}
            {busy ? '导入中…' : '开始导入'}
          </button>
        </>
      }
    >
      <ContentModePicker
        title="导入内容"
        name="import-db-content-mode"
        value={contentMode}
        onChange={setContentMode}
        disabled={busy}
        hint="只表结构只执行 CREATE / ALTER / DROP 等结构语句；只数据只执行 INSERT / UPDATE / DELETE 等数据语句；SET / USE 等会话语句两种模式都保留。"
      />

      <div className="form-grid">
        <div className="field span-2">
          <label>SQL 脚本（.sql，页面内导入上限 {MAX_IMPORT_MB}MB）</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" value={fileName} readOnly placeholder="还没选择文件" style={{ flex: 1 }} />
            <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={busy}>
              选择文件
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".sql,text/plain"
              style={{ display: 'none' }}
              onChange={(event) => {
                void pickFile(event.target.files?.[0])
                event.target.value = ''
              }}
            />
          </div>
        </div>

        {selectedFile && supportsCli ? (
          <div className="field span-2">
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
          <div className="field span-2">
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

        <div className="field span-2">
          <label>目标数据库（脚本自带 CREATE DATABASE / USE 时可留空）</label>
          <input
            className="input"
            value={targetDb}
            disabled={busy}
            onChange={(event) => setTargetDb(event.target.value)}
            placeholder="例如 shop_prod"
          />
        </div>

        <div className="span-full">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={transaction || stopOnError}
              disabled={busy || transaction}
              onChange={(event) => setStopOnError(event.target.checked)}
            />
            遇到错误立即停止（默认继续执行后面的语句，失败项会列在下面）
          </label>
        </div>

        <div className="span-full">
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
      </div>

      <div className="designer-hint" style={{ marginTop: 12 }}>
        脚本按语句逐条执行，支持 <code>DELIMITER</code>、注释、存储过程/触发器定义。按所选内容筛掉不属于结构/数据的语句。
        {supportsCli
          ? ` 超过 ${MAX_IMPORT_MB}MB 的 .sql 会自动改用本机 mysql 客户端导入。`
          : ''}
        {conn.driver === 'postgres' ? ' PostgreSQL 需要目标库已存在，脚本里的 CREATE DATABASE 不会生效。' : ''}
      </div>

      {dumpCheck.incomplete ? (
        <div style={{ marginTop: 10 }}>
          <div className="notice-bar danger" style={{ borderRadius: 7, border: '1px solid #e4e9f2' }}>
            <Icon name="warning" size={13} />
            <span>
              这个 SQL 脚本不完整：{dumpCheck.summary}。继续导入只能得到脚本里实际包含的对象，建议重新导出并等待下载完成。
            </span>
          </div>
          <label className="checkbox" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={allowIncomplete}
              onChange={(event) => {
                setAllowIncomplete(event.target.checked)
                if (event.target.checked) setError(null)
              }}
            />
            我知道脚本不完整，仍然继续导入
          </label>
        </div>
      ) : null}

      {error ? (
        <div className="test-result err" style={{ marginTop: 10 }}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      {busy && progress ? (
        <div style={{ marginTop: 10 }}>
          <TransferProgress
            title={importProgressTitle(progress)}
            detail={importProgressDetail(progress)}
            percent={progress.percent}
          />
        </div>
      ) : null}

      {result ? (
        <div style={{ marginTop: 12 }}>
          <div
            className={`notice-bar ${(result.failed ?? 0) ? 'danger' : 'ok'}`}
            style={{ borderRadius: 7, border: '1px solid #e4e9f2' }}
          >
            <Icon name={(result.failed ?? 0) ? 'warning' : 'check'} size={13} />
            <span>
              {result.mode === 'cli'
                ? `mysql 命令行导入完成${result.durationMs ? `（用时 ${formatDuration(result.durationMs)}）` : ''}${
                    result.bytes ? `，文件 ${formatBytes(result.bytes)}` : ''
                  }${result.contentMode && result.contentMode !== 'all' ? `，内容：${
                    result.contentMode === 'schema' ? '只表结构' : '只数据'
                  }` : ''}`
                : `共 ${result.total ?? 0} 条语句：成功 ${result.succeeded ?? 0}，失败 ${result.failed ?? 0}${
                    result.stoppedEarly ? '（遇错已停止）' : ''
                  }${result.rolledBack ? '（已整体回滚）' : ''}`}
            </span>
          </div>
          {result.failures?.length ? (
            <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 8 }}>
              {result.failures.map((failure) => (
                <div className="msg-card error" key={failure.index} style={{ marginBottom: 8 }}>
                  <div className="msg-head">
                    <Icon name="warning" size={13} />
                    <span>
                      第 {failure.index + 1} 条
                      {failure.error?.code ? <span className="idx">{failure.error.code}</span> : null}
                    </span>
                  </div>
                  <div className="msg-body">{failure.error?.message}</div>
                  {failure.sql ? <pre className="msg-sql">{failure.sql}</pre> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}

function importProgressTitle(event: ImportProgressEvent) {
  if (event.phase === 'parse') return event.message || '正在解析脚本…'
  if (event.phase === 'execute') {
    return `正在执行语句 ${event.index ?? 0} / ${event.total ?? 0}`
  }
  if (event.phase === 'cli') return event.message || '正在用本机 mysql 客户端导入…'
  return event.message || '正在导入…'
}

function importProgressDetail(event: ImportProgressEvent) {
  if (event.phase === 'execute') {
    return `成功 ${event.succeeded ?? 0} · 失败 ${event.failed ?? 0}`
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
