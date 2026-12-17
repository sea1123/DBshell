import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { resolveTarget } from './tunnel.js'

/**
 * 超大 SQL 脚本（> MAX_IMPORT_MB）的导入通道：调用本机 mysql 命令行客户端。
 *
 * 等价的命令就是用户手敲的那条：
 *   mysql -u 用户名 -p 数据库名 < 文件.sql
 * 只是批处理里没法交互输入密码，所以密码写进临时选项文件（--defaults-extra-file），
 * 命令行里不出现密码，导入结束（或失败）后立刻删除该文件。
 *
 * 边界：
 *   - 只支持 MySQL 协议家族（mysql / mariadb / tidb），其他驱动返回中文错误；
 *   - 需要运行 DBShell 的这台机器上有 mysql 客户端（PATH 里能找到，或 DBSHELL_MYSQL_CLI 指定）；
 *   - 文件路径是运行 DBShell 这台机器上的本地路径，由界面在桌面版里自动读取（File.path）
 *     或由用户在浏览器模式下手工填写；
 *   - 配了 SSH 隧道的连接，也会像应用内连接一样先走本地转发端口，再由 mysql 客户端连接。
 */

const MYSQL_CLI_DRIVERS = new Set(['mysql', 'mariadb', 'tidb'])
const STDERR_LIMIT = 256 * 1024
const PROGRESS_INTERVAL_MS = 250

export function supportsMysqlCliDriver(driver) {
  return MYSQL_CLI_DRIVERS.has(String(driver || '').toLowerCase())
}

/** 临时选项文件内容：只放密码，用户 / 主机 / 端口 / 库走命令行参数 */
export function mysqlDefaultsFileContent(password) {
  const escaped = String(password ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
  return `[client]\npassword="${escaped}"\n`
}

/** 组装 mysql 客户端参数；密码不能出现在这里，避免进程列表 / 日志泄露 */
export function buildMysqlCliArgs({
  host,
  port,
  user,
  database,
  stopOnError = false,
  transaction = false,
  defaultsFile,
}) {
  const args = []
  // MySQL 要求 --defaults-extra-file 必须是第一个参数
  if (defaultsFile) args.push(`--defaults-extra-file=${defaultsFile}`)
  args.push(
    `--protocol=TCP`,
    `--host=${host}`,
    `--port=${port}`,
    `--user=${user}`,
  )
  if (database) args.push(`--database=${database}`)
  // 整体事务：连接后关闭 autocommit（DDL 隐式提交后，后续 DML 仍会开新事务），
  // 文件读完以后由调用方追加 COMMIT；
  // 失败时不加 --force，mysql 会在出错语句处退出，连接关闭自动回滚未提交部分。
  if (transaction) args.push('--init-command=SET autocommit=0')
  // 与 DBShell 自己的导入保持一致：UTF-8，多字节安全
  args.push('--default-character-set=utf8mb4')
  // mysql 批处理模式默认遇错即停；整库导入默认「遇错继续」，所以默认加 --force
  if (!stopOnError && !transaction) args.push('--force')
  return args
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function windowsMysqlCandidates() {
  if (process.platform !== 'win32') return []
  const roots = new Set(
    [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.ProgramW6432,
      'C:\\Program Files',
      'C:\\Program Files (x86)',
    ].filter(Boolean),
  )
  const out = []
  for (const root of roots) {
    let entries
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^(MySQL|MariaDB)/i.test(entry.name)) continue
      const base = path.join(root, entry.name)
      const direct = path.join(base, 'bin', 'mysql.exe')
      if (isFile(direct)) out.push(direct)
      let subEntries = []
      try {
        subEntries = fs.readdirSync(base, { withFileTypes: true })
      } catch {
        /* 没权限就跳过 */
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory()) continue
        const candidate = path.join(base, sub.name, 'bin', 'mysql.exe')
        if (isFile(candidate)) out.push(candidate)
      }
    }
  }
  return out
}

function unixMysqlCandidates() {
  if (process.platform === 'win32') return []
  return [
    '/usr/local/mysql/bin/mysql',
    '/opt/homebrew/bin/mysql',
    '/usr/local/bin/mysql',
    '/usr/bin/mysql',
    '/opt/local/bin/mysql',
  ].filter(isFile)
}

/** 候选 mysql 客户端：环境变量优先（独占），否则常见安装位置 + PATH 里的 mysql */
export function mysqlCliCandidates() {
  const override = String(process.env.DBSHELL_MYSQL_CLI || '').trim()
  if (override) return [override]
  return [...new Set([...windowsMysqlCandidates(), ...unixMysqlCandidates(), 'mysql'])]
}

function launchMysql(candidate, args) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(candidate, args, {
        // stdout 不需要（批处理模式不会回显语句），stderr 留给失败提示
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
      })
    } catch (err) {
      resolve({ error: err })
      return
    }
    // 子进程提前退出时，往 stdin 写数据会触发 EPIPE，先挂错误处理
    child.stdin.on('error', () => {})
    child.on('error', () => {})
    let closedResolve
    const closed = new Promise((done) => {
      closedResolve = done
    })
    child.once('close', (code, signal) => closedResolve({ code, signal }))
    child.once('error', (err) => {
      // 还没成功启动就报错（最常见是 ENOENT：PATH 里没有 mysql）
      if (child.pid === undefined) resolve({ error: err })
    })
    child.once('spawn', () => resolve({ child, closed, executable: candidate }))
  })
}

async function spawnMysqlCli(args) {
  const candidates = mysqlCliCandidates()
  let lastError = null
  for (const candidate of candidates) {
    const launched = await launchMysql(candidate, args)
    if (launched.child) return launched
    lastError = launched.error
  }
  const tried = candidates.slice(0, 4).join('、')
  const detail = lastError?.code === 'ENOENT' || lastError?.code === 'EACCES'
    ? `没有找到可执行的 mysql 客户端（已尝试：${tried}）`
    : `启动 mysql 客户端失败：${lastError?.message || '未知错误'}（已尝试：${tried}）`
  const error = new Error(
    `${detail}。请安装 MySQL / MariaDB 命令行客户端并加入 PATH，` +
      '或设置环境变量 DBSHELL_MYSQL_CLI 指向 mysql.exe 的完整路径。',
  )
  error.code = 'MYSQL_CLI_NOT_FOUND'
  throw error
}

function createDefaultsFile(password) {
  if (!password) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-mysql-'))
  const file = path.join(dir, 'client.cnf')
  fs.writeFileSync(file, mysqlDefaultsFileContent(password), { mode: 0o600 })
  return { dir, file }
}

function removeDefaultsFile(defaults) {
  if (!defaults) return
  try {
    fs.rmSync(defaults.dir, { recursive: true, force: true })
  } catch {
    /* 临时文件清理失败不影响导入结果 */
  }
}

function isAbortError(err) {
  return Boolean(err) && (err.name === 'AbortError' || err.code === 'ABORT_ERR')
}

/** UTF-8 BOM 要跳过：mysql 客户端会把它当 SQL 文本的一部分报语法错误 */
function utf8BomLength(filePath) {
  let fd = null
  try {
    fd = fs.openSync(filePath, 'r')
    const head = Buffer.alloc(3)
    const read = fs.readSync(fd, head, 0, 3, 0)
    return read === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0
  } catch {
    return 0
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 忽略 */
      }
    }
  }
}

/**
 * mysql 客户端在 --force（遇错继续）模式下即使有语句报错也可能以 0 退出，
 * 只在 stderr 里留下 `ERROR 1064 (42000) at line N: ...`。所以不能只看退出码。
 */
export function mysqlStderrErrorCount(stderr) {
  const matches = String(stderr || '').match(/^ERROR\s+\d+/gm)
  return matches ? matches.length : 0
}

/**
 * 用本机 mysql 客户端导入一个 SQL 文件。
 *
 * @param {object} options
 * @param {object} options.conn 连接（含明文密码，仅服务端使用）
 * @param {string} [options.database] 目标库；允许为空（脚本里自带 CREATE DATABASE / USE 时）
 * @param {string} options.filePath 本机绝对路径
 * @param {boolean} [options.stopOnError] true=遇错即停；false=加 --force 继续
 * @param {boolean} [options.transaction] true=整体事务（失败不提交，成功末尾 COMMIT）
 * @param {(progress: {bytes:number,totalBytes:number,percent:number,elapsedMs:number}) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal] 客户端断开时杀掉子进程
 * @returns {Promise<{ok:boolean, mode:'cli', exitCode:number, bytes:number, durationMs:number, stderr:string}>}
 */
export async function runMysqlCliImport({
  conn,
  database,
  filePath,
  stopOnError = false,
  transaction = false,
  onProgress,
  signal,
} = {}) {
  if (!conn || !supportsMysqlCliDriver(conn.driver)) {
    const error = new Error(
      `当前连接类型「${conn?.driver || '未知'}」不支持用本机 mysql 命令导入，请拆分文件后再导入`,
    )
    error.status = 400
    throw error
  }

  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    const error = new Error(`找不到 SQL 文件：${filePath}`)
    error.status = 400
    throw error
  }
  if (!stat.isFile()) {
    const error = new Error(`路径不是文件：${filePath}`)
    error.status = 400
    throw error
  }

  // 有 SSH 隧道时先起转发，让 mysql 客户端连本机转发端口
  const target = await resolveTarget(conn)
  const defaults = createDefaultsFile(conn.password)
  const args = buildMysqlCliArgs({
    host: target.host,
    port: target.port,
    user: conn.user,
    database,
    stopOnError: stopOnError || transaction,
    transaction,
    defaultsFile: defaults?.file,
  })

  const startedAt = Date.now()
  const bomLength = utf8BomLength(filePath)
  const totalBytes = Math.max(0, stat.size - bomLength)
  let launched
  try {
    launched = await spawnMysqlCli(args)
  } catch (err) {
    removeDefaultsFile(defaults)
    throw err
  }

  const { child, closed } = launched
  const stderrChunks = []
  let stderrBytes = 0
  child.stderr.on('data', (chunk) => {
    if (stderrBytes >= STDERR_LIMIT) return
    const room = STDERR_LIMIT - stderrBytes
    const piece = chunk.length > room ? chunk.subarray(0, room) : chunk
    stderrChunks.push(piece)
    stderrBytes += piece.length
  })

  const abort = () => {
    try {
      child.kill()
    } catch {
      /* 已经退出 */
    }
  }
  if (signal) {
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }

  const source = fs.createReadStream(filePath, bomLength ? { start: bomLength } : undefined)
  let fedBytes = 0
  let readError = null
  let lastReport = 0
  const report = (force = false) => {
    if (!onProgress) return
    const now = Date.now()
    if (!force && now - lastReport < PROGRESS_INTERVAL_MS) return
    lastReport = now
    // 文件发完不等于执行完，进度条到 99% 封顶，等进程退出才算真正完成
    const percent = totalBytes > 0 ? Math.min(99, Math.floor((fedBytes / totalBytes) * 100)) : 99
    try {
      onProgress({ bytes: fedBytes, totalBytes, percent, elapsedMs: now - startedAt })
    } catch {
      /* 进度回调不能影响导入 */
    }
  }

  source.on('data', (chunk) => {
    fedBytes += chunk.length
    report()
  })
  source.on('error', (err) => {
    readError = err
    abort()
  })
  source.on('end', () => {
    report(true)
    if (transaction) {
      // 先重置 DELIMITER（脚本可能以自定义分隔符结尾），再提交；失败时 mysql 不会走到这里
      try {
        child.stdin.write('\nDELIMITER ;\nCOMMIT;\n')
      } catch {
        /* 子进程已退出，交给 close/exitCode 判定 */
      }
      try {
        child.stdin.end()
      } catch {
        /* 忽略 */
      }
    }
  })
  if (transaction) source.pipe(child.stdin, { end: false })
  else source.pipe(child.stdin)

  report(true)
  const { code, signal: exitSignal } = await closed
  source.destroy()
  removeDefaultsFile(defaults)
  if (signal) signal.removeEventListener('abort', abort)

  const stderr = Buffer.concat(stderrChunks).toString('utf8').trim()
  const durationMs = Date.now() - startedAt
  const errorCount = mysqlStderrErrorCount(stderr)

  if (readError && !isAbortError(readError)) {
    const error = new Error(`读取 SQL 文件失败：${readError.message}`)
    error.status = 400
    throw error
  }
  if (code !== 0 || errorCount > 0) {
    const reason = exitSignal ? `被信号 ${exitSignal} 终止` : `退出码 ${code}`
    const error = new Error(`mysql 命令行客户端导入失败（${reason}）`)
    error.code = 'MYSQL_CLI_FAILED'
    error.exitCode = code
    error.stderr = stderr
    error.errorCount = errorCount
    error.continuedAfterError = code === 0 && errorCount > 0
    error.transaction = Boolean(transaction)
    error.rolledBack = Boolean(transaction)
    error.durationMs = durationMs
    throw error
  }

  return {
    ok: true,
    mode: 'cli',
    exitCode: 0,
    bytes: totalBytes,
    durationMs,
    stderr,
  }
}
