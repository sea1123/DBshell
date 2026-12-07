import net from 'node:net'
import fs from 'node:fs'
import ssh2 from 'ssh2'

// ssh2 是 CommonJS，命名导入在 ESM 下拿不到，必须走默认导入
const { Client } = ssh2

/**
 * SSH 隧道：在本机随机端口起一个 TCP 转发，把流量经 SSH 送到数据库。
 * 有了它，mysql2 / pg 只要连 127.0.0.1:<port> 就行，不用改驱动。
 *
 * 做成独立模块也方便以后换成「跳板机 / 多跳」实现。
 */

const tunnels = new Map() // connId -> { server, client, port }
let onClosed = null

/** 由 pools 注册：隧道断掉时把相关的连接池一起丢掉，避免拿着死端口重试 */
export function setTunnelClosedHandler(handler) {
  onClosed = handler
}

export function isSshEnabled(conn) {
  return Boolean(conn?.ssh?.enabled && conn.ssh.host && conn.ssh.user)
}

function sshOptions(conn) {
  const ssh = conn.ssh
  const options = {
    host: ssh.host,
    port: Number(ssh.port) || 22,
    username: ssh.user,
    readyTimeout: 20000,
    keepaliveInterval: 15000,
  }

  if (ssh.keyPath) {
    try {
      options.privateKey = fs.readFileSync(ssh.keyPath)
    } catch (err) {
      const error = new Error(`读取 SSH 私钥失败：${ssh.keyPath}（${err.message}）`)
      error.status = 400
      throw error
    }
    if (ssh.passphrase) options.passphrase = ssh.passphrase
  } else {
    options.password = ssh.password || ''
  }
  return options
}

/** 拿到（必要时建立）隧道，返回本地转发端口 */
export async function ensureTunnel(conn) {
  if (!isSshEnabled(conn)) return null

  const existing = tunnels.get(String(conn.id))
  if (existing) return existing.port

  const client = new Client()

  await new Promise((resolve, reject) => {
    const fail = (err) => {
      const error = new Error(`SSH 连接失败：${err.message}`)
      error.status = 400
      reject(error)
    }
    client.once('ready', resolve)
    client.once('error', fail)
    try {
      client.connect(sshOptions(conn))
    } catch (err) {
      fail(err)
    }
  })

  const server = net.createServer((socket) => {
    client.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      conn.host,
      Number(conn.port),
      (err, stream) => {
        if (err) {
          socket.destroy()
          return
        }
        socket.on('error', () => stream.destroy())
        stream.on('error', () => socket.destroy())
        socket.pipe(stream).pipe(socket)
      },
    )
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const { port } = server.address()
  const entry = { server, client, port }
  tunnels.set(String(conn.id), entry)

  const teardown = () => {
    tunnels.delete(String(conn.id))
    try { server.close() } catch {}
    if (onClosed) onClosed(String(conn.id))
  }
  client.on('close', teardown)
  client.on('error', () => {})

  return port
}

/** 数据库实际要连的地址：有隧道就走本地转发 */
export async function resolveTarget(conn) {
  const port = await ensureTunnel(conn)
  if (port) return { host: '127.0.0.1', port, viaSsh: true }
  return { host: conn.host, port: Number(conn.port), viaSsh: false }
}

export async function closeTunnel(connId) {
  const entry = tunnels.get(String(connId))
  if (!entry) return
  tunnels.delete(String(connId))
  try { entry.server.close() } catch {}
  try { entry.client.end() } catch {}
}

export async function closeAllTunnels() {
  const entries = [...tunnels.values()]
  tunnels.clear()
  for (const entry of entries) {
    try { entry.server.close() } catch {}
    try { entry.client.end() } catch {}
  }
}

export function tunnelStats() {
  return {
    tunnels: tunnels.size,
    detail: [...tunnels.entries()].map(([id, entry]) => ({ connId: id, port: entry.port })),
  }
}