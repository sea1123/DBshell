/**
 * 极简 HTTP 客户端（只用 node:http / node:https）。
 *
 * 为什么不用全局 fetch：发布工具的桌面版跑在 Electron 22（内置 Node 16），
 * 没有全局 fetch/FormData，装 undici 又会给打包添麻烦。
 * 这三个函数够发版流程用了：自动跟随重定向、超时、流式读响应。
 */
import http from 'node:http'
import https from 'node:https'

const USER_AGENT = 'DBShell-Publisher/1.0'

/**
 * 发请求，返回 { status, headers, stream }（stream 未消费，调用方决定怎么读）。
 * 3xx 会自动跟随（最多 5 次）；301/302/303 会把 POST 降级成 GET。
 */
export function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 60000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error(`地址无效：${url}`))
      return
    }
    const client = parsed.protocol === 'https:' ? https : http
    const req = client.request(
      parsed,
      { method, headers: { 'User-Agent': USER_AGENT, ...headers } },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location && redirects < 5) {
          res.resume()
          const next = new URL(res.headers.location, url).toString()
          const nextMethod = status === 301 || status === 302 || status === 303 ? 'GET' : method
          resolve(request(next, { method: nextMethod, headers, body: nextMethod === 'GET' ? null : body, timeoutMs, redirects: redirects + 1 }))
          return
        }
        resolve({ status, headers: res.headers, stream: res })
      },
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    if (body != null) req.write(body)
    req.end()
  })
}

/** 读完整个响应体，返回 { status, headers, text } */
export async function requestText(url, options = {}) {
  const response = await request(url, options)
  const chunks = []
  for await (const chunk of response.stream) chunks.push(Buffer.from(chunk))
  return { status: response.status, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }
}

/** 读完并尝试 JSON.parse；解析失败时 raw 字段保留原文 */
export async function requestJson(url, options = {}) {
  const { status, headers, text } = await requestText(url, options)
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status, headers, text, body }
}
