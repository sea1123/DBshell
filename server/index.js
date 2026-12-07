import { startServer, describeRuntime } from './app.js'

/**
 * 命令行入口。真正的服务实现都在 app.js，桌面版打包时直接 import 那边即可，
 * 不依赖这个文件里的进程退出、浏览器打开等「命令行行为」。
 */

const isDev = process.argv.includes('--dev')
const noOpen = isDev || process.env.DBSHELL_NO_OPEN === '1'

const runtime = describeRuntime()

const handle = await startServer({
  openBrowser: !noOpen,
  onListen: ({ url }) => {
    console.log(`\n  DBShell 已启动  ${url}`)
    console.log(`  数据目录  ${runtime.dataDir}`)
    console.log(`  配置文件  ${runtime.configFile}`)
    console.log(`  前端目录  ${runtime.webDir}`)
    console.log(`  单语句上限 ${runtime.maxRows} 行 / 超时 ${runtime.timeoutSeconds} 秒${isDev ? '  [dev]' : ''}\n`)
  },
})

let closing = false
async function shutdown(signal) {
  if (closing) return
  closing = true
  console.log(`\n收到 ${signal}，正在关闭连接池…`)
  const timer = setTimeout(() => process.exit(0), 3000)
  timer.unref()
  try {
    await handle.close()
  } catch {}
  process.exit(0)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('unhandledRejection', (reason) => console.error('[dbshell] 未处理的 Promise 拒绝：', reason))

export { handle }