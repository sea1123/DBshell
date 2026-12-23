import express from 'express'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { PORT, HOST, DATA_DIR, MAX_ROWS, QUERY_TIMEOUT_MS, IMPORT_BODY_LIMIT, ensureDataDir } from './config.js'
import { router as connectionsRouter } from './routes/connections.js'
import { router as queryRouter } from './routes/query.js'
import { router as rowsRouter } from './routes/rows.js'
import { router as tablesRouter } from './routes/tables.js'
import { router as transferRouter } from './routes/transfer.js'
import { router as convertRouter } from './routes/convert.js'
import { router as insightRouter } from './routes/insight.js'
import { router as journalRouter } from './routes/journal.js'
import { router as savedQueriesRouter } from './routes/saved-queries.js'
import { closeAllPools } from './pools.js'
import { closeAllTunnels } from './tunnel.js'
import { HttpError, normalizeDbError } from './errors.js'
import { dataFilePath } from './store.js'

/**
 * 服务端被抽成一个可内嵌的模块：
 *   - 命令行：server/index.js 直接调用 startServer()
 *   - 桌面版（Electron / Tauri sidecar）：import { startServer } 后在自己的进程里起服务，
 *     传 openBrowser:false，然后让窗口 loadURL(url)。
 * 这样打包成程序时不需要再起子进程，也不用改这里的任何逻辑。
 */

const here = path.dirname(fileURLToPath(import.meta.url))

/** 前端静态目录：打包后可以用 DBSHELL_WEB_DIR 指到 asar 里或安装目录 */
export function resolveWebDir() {
  if (process.env.DBSHELL_WEB_DIR) return path.resolve(process.env.DBSHELL_WEB_DIR)
  return path.resolve(here, '..', 'dist')
}

export function createApp({ webDir = resolveWebDir() } = {}) {
  ensureDataDir()

  const app = express()
  app.disable('x-powered-by')
  // SQL 脚本 / 数据导入：前端限制 100MB，导入流走原始 text body（不做 JSON 转义），
  // 老接口仍然是 JSON body。这里统一给到 100MB，是页面内上传的文件本身的上限。
  // 超过 100MB 的 .sql 不走这里，而是由 /api/import/database/cli 调本机 mysql 客户端。
  // 这是本机工具，默认只监听 127.0.0.1。
  app.use(express.json({ limit: IMPORT_BODY_LIMIT }))

  // 只允许本机来源访问：防止别的网站偷偷调这些接口读你的数据库
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
      return res.status(403).json({ error: { message: '仅允许本机页面访问' } })
    }
    res.setHeader('Cache-Control', 'no-store')
    next()
  })

  app.use('/api', connectionsRouter)
  app.use('/api', queryRouter)
  app.use('/api', rowsRouter)
  app.use('/api', tablesRouter)
  app.use('/api', transferRouter)
  app.use('/api', convertRouter)
  app.use('/api', insightRouter)
  app.use('/api', journalRouter)
  app.use('/api', savedQueriesRouter)

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { message: `接口不存在：${req.method} ${req.originalUrl}` } })
  })

  if (fs.existsSync(webDir)) {
    app.use(express.static(webDir, { maxAge: '1h', index: false }))
  }

  // 单页应用兜底：非 /api 的 GET 一律返回 index.html
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next()
    const indexFile = path.join(webDir, 'index.html')
    if (!fs.existsSync(indexFile)) {
      return res.status(503).type('text/html').send(
        '<h1>前端还没构建</h1><p>请先执行 <code>npm run build</code>，或使用 <code>npm run dev</code> 开发模式。</p>'
      )
    }
    res.sendFile(indexFile)
  })

  app.use((err, req, res, next) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      const limit = Number(err?.limit)
      const limitText = Number.isFinite(limit) && limit > 0 ? `${Math.round(limit / 1024 / 1024)}MB` : '服务器上限'
      return res.status(413).json({
        error: {
          message: String(req.originalUrl || '').startsWith('/api/convert')
            ? `文件太大（上限 ${limitText}），请拆分后再转换`
            : `请求内容太大（上限 ${limitText}），请拆分 SQL 脚本或文件后再导入`,
        },
      })
    }
    const status = err instanceof HttpError ? err.status : err?.status && Number.isInteger(err.status) ? err.status : 500
    if (status >= 500) console.error('[dbshell]', err)
    const payload = err instanceof HttpError
      ? { error: { message: err.message, ...err.extra } }
      : { error: normalizeDbError(err) }
    res.status(status).json(payload)
  })

  return app
}

export function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
    }
  } catch {
    /* 打不开浏览器就让用户自己点链接 */
  }
}

/**
 * 启动 HTTP 服务。
 * @returns {Promise<{ url: string, port: number, server: import('node:http').Server, close: () => Promise<void> }>}
 */
export async function startServer({
  port = PORT,
  host = HOST,
  webDir = resolveWebDir(),
  openBrowser: shouldOpen = false,
  onListen = null,
} = {}) {
  const app = createApp({ webDir })

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s))
    s.on('error', reject)
  })

  const actualPort = server.address().port
  const url = `http://${host}:${actualPort}`

  if (onListen) onListen({ url, port: actualPort })
  if (shouldOpen) openBrowser(url)

  return {
    url,
    port: actualPort,
    server,
    async close() {
      try {
        await closeAllTunnels()
      } catch {}
      try {
        await closeAllPools()
      } catch {}
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

export function describeRuntime() {
  return {
    dataDir: DATA_DIR,
    configFile: dataFilePath(),
    webDir: resolveWebDir(),
    maxRows: MAX_ROWS,
    timeoutSeconds: Math.round(QUERY_TIMEOUT_MS / 1000),
  }
}
