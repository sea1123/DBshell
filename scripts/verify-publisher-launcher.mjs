/**
 * 轻量版启动器验证：真的双击运行那个 ~48 KB 的 exe。
 *
 * 检查：
 *   1. 启动器解压内嵌文件、拉起 Node 服务、把地址写进 last-url.txt
 *   2. 页面能打开、配置接口正常
 *   3. 「关闭工具」接口能把服务停掉
 *   4. 第一次启动会在启动器目录生成配置模板
 *
 * 用假 Gitee + 临时目录，不联网、不弹浏览器、不污染真实配置。
 * 用法：node scripts/verify-publisher-launcher.mjs
 * 前置：node scripts/build-publisher-launcher.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startMockGitee } from './mock-gitee.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const exePath = path.join(root, 'release', 'publisher', `DBShell发布工具-${pkg.version}-轻量版.exe`)

const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function check(condition, message) {
  if (condition) {
    console.log(`   ✓ ${message}`)
  } else {
    failures.push(message)
    console.log(`   ✗ ${message}`)
  }
}

function httpGet(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const request = http.get(url, { timeout: timeoutMs }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      response.on('end', () =>
        resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
      )
    })
    request.on('error', () => resolve(null))
    request.on('timeout', () => {
      request.destroy()
      resolve(null)
    })
  })
}

function httpPost(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const request = http.request(url, { method: 'POST', timeout: timeoutMs }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      response.on('end', () =>
        resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
      )
    })
    request.on('error', () => resolve(null))
    request.on('timeout', () => {
      request.destroy()
      resolve(null)
    })
    request.end()
  })
}

function httpPostJson(url, payload, timeoutMs = 5000) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8')
  return new Promise((resolve) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        response.on('end', () =>
          resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
        )
      },
    )
    request.on('error', () => resolve(null))
    request.on('timeout', () => {
      request.destroy()
      resolve(null)
    })
    request.write(data)
    request.end()
  })
}

async function waitFor(fn, timeoutMs, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await sleep(intervalMs)
  }
  return null
}

function killTree(pid) {
  if (!pid) return
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    /* 已经退出 */
  }
}

async function main() {
  if (!fs.existsSync(exePath)) {
    console.error(`找不到 ${exePath}\n先执行：node scripts/build-publisher-launcher.mjs`)
    process.exit(1)
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-launcher-test-'))
  const launcherDir = path.join(tmp, 'launcher')
  const configFile = path.join(tmp, 'config.local.json')
  const mock = await startMockGitee({ assetDir: tmp })
  fs.writeFileSync(
    configFile,
    JSON.stringify(
      {
        token: 'test-token',
        owner: 'me',
        repo: 'demo',
        branch: 'master',
        feedPath: 'release/latest.json',
        apiBase: mock.apiBase,
        feedUrl: mock.feedUrl('master', 'release/latest.json'),
        localFeedPath: path.join(tmp, 'release', 'latest.json'),
      },
      null,
      2,
    ),
    'utf8',
  )

  let child = null
  try {
    console.log(`启动轻量版：${path.relative(root, exePath)}`)
    child = spawn(exePath, [], {
      cwd: root,
      env: {
        ...process.env,
        PUBLISHER_LAUNCHER_DIR: launcherDir,
        PUBLISHER_CONFIG: configFile,
        PUBLISHER_LAUNCHER_NO_BROWSER: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', () => {})
    child.stderr.on('data', () => {})

    const urlFile = path.join(launcherDir, 'last-url.txt')
    const url = await waitFor(
      () => (fs.existsSync(urlFile) ? fs.readFileSync(urlFile, 'utf8').trim() : ''),
      40000,
    )
    check(Boolean(url), `启动器写出了服务地址（${url || '超时'}）`)
    if (!url) throw new Error('启动器没有写出地址')

    const health = await waitFor(async () => {
      const response = await httpGet(`${url}api/health`)
      return response && response.status === 200 ? response : null
    }, 10000)
    check(Boolean(health), 'Node 服务已就绪')

    const page = await httpGet(`${url}`)
    check(page && page.status === 200, '页面可访问')
    check(page && page.text.includes('DBShell 发布更新'), '页面是发布工具界面')

    const config = await waitFor(async () => {
      const response = await httpGet(`${url}api/config`)
      if (!response || response.status !== 200) return null
      return JSON.parse(response.text)
    }, 10000)
    check(Boolean(config && config.tokenConfigured), '配置读到了（token 已配置）')
    check(Boolean(config && config.canShutdown), '通过启动器打开时允许「关闭工具」')

    console.log('2. 「关闭工具」停掉服务')
    const shutdown = await httpPost(`${url}api/shutdown`)
    check(Boolean(shutdown && shutdown.status === 200), '关闭接口返回成功')
    const dead = await waitFor(async () => {
      const response = await httpGet(`${url}api/health`, 600)
      return response ? null : true
    }, 10000)
    check(Boolean(dead), '服务已停止')
  } finally {
    killTree(child && child.pid)
    await mock.close()
  }

  // 3. 第一次启动生成配置模板（不传 PUBLISHER_CONFIG）
  const freshDir = path.join(tmp, 'launcher-fresh')
  let second = null
  try {
    console.log('3. 第一次启动自动生成配置模板')
    second = spawn(exePath, [], {
      cwd: root,
      env: {
        ...process.env,
        PUBLISHER_LAUNCHER_DIR: freshDir,
        PUBLISHER_CONFIG: '',
        PUBLISHER_LAUNCHER_NO_BROWSER: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    second.stdout.on('data', () => {})
    second.stderr.on('data', () => {})

    const urlFile = path.join(freshDir, 'last-url.txt')
    const url = await waitFor(
      () => (fs.existsSync(urlFile) ? fs.readFileSync(urlFile, 'utf8').trim() : ''),
      40000,
    )
    const template = path.join(freshDir, 'publisher-config.local.json')
    check(fs.existsSync(template), '生成了 publisher-config.local.json')
    if (fs.existsSync(template)) {
      const parsed = JSON.parse(fs.readFileSync(template, 'utf8'))
      check(parsed.token === '', '模板里 token 为空（等待填写）')
      check(String(parsed._说明 || '').includes('私人令牌'), '模板里有填写说明')
    }
    if (url) {
      const before = await httpGet(`${url}api/config`)
      check(
        Boolean(before && JSON.parse(before.text).tokenConfigured === false),
        '新配置一开始是「未配置」',
      )

      const rejected = await httpPostJson(`${url}api/config/token`, {
        token: '在这里填 Gitee 私人令牌：https://gitee.com/profile/personal_access_tokens',
      })
      check(Boolean(rejected && rejected.status === 400), '占位文字不会被当成 Token 保存')

      const saved = await httpPostJson(`${url}api/config/token`, { token: 'test-token-from-page' })
      check(Boolean(saved && saved.status === 200), '页面保存 Token 成功')

      const after = await httpGet(`${url}api/config`)
      check(
        Boolean(after && JSON.parse(after.text).tokenConfigured === true),
        '保存后配置显示「已配置」',
      )
      const stored = JSON.parse(fs.readFileSync(template, 'utf8'))
      check(stored.token === 'test-token-from-page', 'Token 写进了本地配置文件')

      await httpPost(`${url}api/shutdown`)
      await waitFor(async () => {
        const response = await httpGet(`${url}api/health`, 600)
        return response ? null : true
      }, 8000)
    }
  } finally {
    killTree(second && second.pid)
    // 刚关掉服务时 node 可能还没释放目录，删不掉就算了（临时目录）
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch {
      /* 临时目录残留不影响验证结果 */
    }
  }

  // 4. 旧版本服务还在跑：双击新 exe 应该自动重启，而不是继续开旧页面
  console.log('4. 正在跑旧版本服务时自动重启')
  const staleTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-launcher-stale-'))
  const staleDir = path.join(staleTmp, 'launcher')
  const staleConfig = path.join(staleTmp, 'config.local.json')
  fs.writeFileSync(
    staleConfig,
    JSON.stringify(
      {
        token: 'test-token',
        owner: 'me',
        repo: 'demo',
        branch: 'master',
        feedPath: 'release/latest.json',
        apiBase: 'http://127.0.0.1:9/api/v5',
      },
      null,
      2,
    ),
    'utf8',
  )
  let oldServer = null
  let third = null
  let activeUrl = ''
  try {
    fs.mkdirSync(staleDir, { recursive: true })
    const oldUrlFile = path.join(staleDir, 'old-url.txt')
    oldServer = spawn(
      process.execPath,
      [
        path.join(root, 'tools/publisher/server.mjs'),
        '--no-open',
        '--allow-shutdown',
        '--url-file',
        oldUrlFile,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PUBLISHER_CONFIG: staleConfig,
          PUBLISHER_PORT: '0',
          PUBLISHER_APP_BUILD: 'old-build-0001',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    oldServer.stdout.on('data', () => {})
    oldServer.stderr.on('data', () => {})

    const oldUrl = await waitFor(
      () => (fs.existsSync(oldUrlFile) ? fs.readFileSync(oldUrlFile, 'utf8').trim() : ''),
      20000,
    )
    check(Boolean(oldUrl), `旧版本服务已启动（${oldUrl || '超时'}）`)
    if (oldUrl) {
      const oldHealth = await waitFor(async () => {
        const response = await httpGet(`${oldUrl}api/health`)
        return response && response.status === 200 ? JSON.parse(response.text) : null
      }, 10000)
      check(Boolean(oldHealth && oldHealth.build === 'old-build-0001'), '旧服务报告的是旧构建指纹')

      fs.writeFileSync(path.join(staleDir, 'last-url.txt'), oldUrl + '\n', 'utf8')
      third = spawn(exePath, [], {
        cwd: root,
        env: {
          ...process.env,
          PUBLISHER_LAUNCHER_DIR: staleDir,
          PUBLISHER_CONFIG: staleConfig,
          PUBLISHER_LAUNCHER_NO_BROWSER: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      third.stdout.on('data', () => {})
      third.stderr.on('data', () => {})

      const newUrl = await waitFor(async () => {
        const text = fs.existsSync(path.join(staleDir, 'last-url.txt'))
          ? fs.readFileSync(path.join(staleDir, 'last-url.txt'), 'utf8').trim()
          : ''
        if (!text || text === oldUrl) return null
        const response = await httpGet(`${text}api/health`)
        return response && response.status === 200 ? text : null
      }, 40000)
      check(Boolean(newUrl), `启动器换成了新服务（${newUrl || '超时'}）`)

      if (newUrl) {
        activeUrl = newUrl
        const newHealth = JSON.parse((await httpGet(`${newUrl}api/health`)).text)
        check(Boolean(newHealth.build) && newHealth.build !== 'old-build-0001', '新服务带着这次打包的指纹')
        check(newHealth.pid !== oldHealth.pid, '换成了新的进程')
        const oldGone = await waitFor(
          async () => ((await httpGet(`${oldUrl}api/health`, 600)) ? null : true),
          8000,
        )
        check(Boolean(oldGone), '旧服务已经停掉')

        // 同一个版本再双击：直接打开现有页面，不要重启
        const again = spawn(exePath, [], {
          cwd: root,
          env: {
            ...process.env,
            PUBLISHER_LAUNCHER_DIR: staleDir,
            PUBLISHER_CONFIG: staleConfig,
            PUBLISHER_LAUNCHER_NO_BROWSER: '1',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        again.stdout.on('data', () => {})
        again.stderr.on('data', () => {})
        await sleep(2500)
        const stillThere = await httpGet(`${newUrl}api/health`)
        const afterHealth = stillThere ? JSON.parse(stillThere.text) : null
        check(Boolean(afterHealth && afterHealth.pid === newHealth.pid), '同版本再双击不会重启服务')
        killTree(again.pid)
      }
    }
  } finally {
    // 启动器起的 node 不是本脚本的子进程，得走关闭接口收掉，否则会一直占着管道
    if (activeUrl) {
      await httpPost(`${activeUrl}api/shutdown`)
      await waitFor(
        async () => ((await httpGet(`${activeUrl}api/health`, 600)) ? null : true),
        8000,
      )
    }
    killTree(oldServer && oldServer.pid)
    killTree(third && third.pid)
    try {
      fs.rmSync(staleTmp, { recursive: true, force: true })
    } catch {
      /* 临时目录残留不影响验证结果 */
    }
  }

  console.log('')
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：`)
    for (const item of failures) console.error(`  - ${item}`)
    process.exit(1)
  }
  console.log('轻量版启动器验证通过')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
