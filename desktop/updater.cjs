/**
 * 自动更新（主进程）。
 *
 * 流程：启动后静默查一次 latest.json → 比版本 → 前端弹窗让用户选
 * 「立即更新 / 稍后 / 跳过此版本」→ 下载到临时目录 → 校验 sha256 →
 * 拉起 NSIS 安装包（/S 静默 + --updated 表示升级 + --force-run 装完自动启动）→ 退出本进程。
 *
 * 另有「获取最新版本安装包」（帮助菜单）：只把最新版安装包存到系统下载目录，
 * 不安装、不退出，方便留档或拷到别的电脑装。两种流程共用同一个下载器。
 *
 * 为什么自己写而不用 electron-updater：
 *  - 更新源是 Gitee（静态 latest.json + Release 附件直链），不需要 differential/blockmap；
 *  - 弹窗要长成应用自己的样子，不想用系统对话框；
 *  - 依赖更少，出错信息可控。
 *
 * NSIS 参数契约（已核对 app-builder-lib 的模板）：
 *  - /S              静默安装
 *  - --updated       升级模式：先等待旧进程退出再覆盖文件，且保留用户数据
 *  - --force-run     silent 时装完自动启动应用
 * 安装目录不用传 /D=，静默安装会从注册表 InstallLocation 取上一次的安装位置。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const crypto = require('node:crypto')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { spawn } = require('node:child_process')
const { app, ipcMain, shell } = require('electron')
const core = require('./update-core.cjs')

const EVENT_CHANNEL = 'dbshell:update:event'
const MANIFEST_LIMIT = 512 * 1024
const TIMEOUT_MS = 20000
const STORE_NAME = 'update.json'
/**
 * 自动更新只支持 Windows：清单里是 NSIS 安装包，靠 /S --updated --force-run 静默升级。
 * macOS 上还没有对应的安装链路，版本检查/下载全部关掉，免得下载一个装不了的 exe。
 */
const SUPPORTED = process.platform === 'win32'

const log = (message) => {
  if (process.env.DBSHELL_DESKTOP_LOG === '1') process.stdout.write(`[dbshell][update] ${message}\n`)
}

/** 当前版本：打包后读 app 元数据；开发时 app.getVersion() 给的是 Electron 版本，只能读 package.json */
function currentVersion() {
  try {
    if (app.isPackaged) return app.getVersion()
    return String(require('../package.json').version || '0.0.0')
  } catch {
    return app.getVersion()
  }
}

function dataDir() {
  return process.env.DBSHELL_DATA || app.getPath('userData')
}

function storePath() {
  return path.join(dataDir(), STORE_NAME)
}

/** update.json：自动检查开关、自定义更新源、跳过/稍后的记录 */
function readStore() {
  const fallback = {
    autoCheck: true,
    feedUrl: '',
    skippedVersion: '',
    snoozeUntil: 0,
    lastCheckAt: 0,
    lastResult: '',
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath(), 'utf8'))
    return { ...fallback, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
  } catch {
    return fallback
  }
}

function writeStore(patch) {
  const next = { ...readStore(), ...patch }
  try {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    fs.writeFileSync(storePath(), JSON.stringify(next, null, 2), 'utf8')
  } catch (err) {
    log(`写 update.json 失败：${err.message}`)
  }
  return next
}

/** package.json 里内置的默认更新源（打包后就是 resources/app/package.json） */
function bakedFeedUrl() {
  try {
    const pkg = require('../package.json')
    return String(pkg.dbshellUpdate?.feedUrl || '')
  } catch {
    return ''
  }
}

/** 更新源优先级：环境变量 > 设置里保存的 > 内置默认 */
function resolveFeedUrl() {
  const fromEnv = String(process.env.DBSHELL_UPDATE_URL || '').trim()
  if (fromEnv) return fromEnv
  const stored = String(readStore().feedUrl || '').trim()
  if (stored) return stored
  return bakedFeedUrl().trim()
}

function bakedHomepage() {
  try {
    return String(require('../package.json').dbshellUpdate?.homepage || '')
  } catch {
    return ''
  }
}

/**
 * 安装包的默认保存目录：系统「下载」目录（Windows 里用户可以在资源管理器里改它的位置）。
 * 测试/自动化可以先用 DBSHELL_DOWNLOAD_DIR 指到临时目录，免得往真实下载目录里丢文件。
 */
function downloadsDir() {
  const override = String(process.env.DBSHELL_DOWNLOAD_DIR || '').trim()
  if (override) return override
  try {
    return app.getPath('downloads')
  } catch {
    return path.join(os.homedir(), 'Downloads')
  }
}

/* ---------------- 网络 ---------------- */

/** GET 并自动跟随重定向（Gitee raw/附件都会 302）；onRequest 拿到底层请求，供「取消下载」中断 */
function requestStream(url, { timeoutMs = TIMEOUT_MS, redirects = 0, onRequest } = {}) {
  return new Promise((resolve, reject) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error(`更新源地址无效：${url}`))
      return
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      reject(new Error('更新源只支持 http/https'))
      return
    }

    const client = parsed.protocol === 'https:' ? https : http
    const request = client.get(
      url,
      {
        headers: {
          'User-Agent': `DBShell/${currentVersion()} (Windows)`,
          Accept: 'application/json, application/octet-stream, */*',
          'Cache-Control': 'no-cache',
        },
      },
      (response) => {
        const status = response.statusCode || 0
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume()
          if (redirects >= 5) {
            reject(new Error('更新源重定向次数过多'))
            return
          }
          const next = new URL(response.headers.location, url).toString()
          resolve(requestStream(next, { timeoutMs, redirects: redirects + 1, onRequest }))
          return
        }
        if (status !== 200) {
          response.resume()
          reject(new Error(`更新源返回 HTTP ${status}`))
          return
        }
        resolve(response)
      },
    )
    if (onRequest) onRequest(request)
    request.setTimeout(timeoutMs, () => request.destroy(new Error('连接更新源超时，请检查网络')))
    request.on('error', (err) => reject(err))
  })
}

async function fetchManifest(url) {
  const response = await requestStream(url)
  const chunks = []
  let received = 0
  for await (const chunk of response) {
    received += chunk.length
    if (received > MANIFEST_LIMIT) throw new Error('更新清单异常大，已停止下载')
    chunks.push(Buffer.from(chunk))
  }
  return core.parseManifest(Buffer.concat(chunks).toString('utf8'))
}

/* ---------------- 更新器 ---------------- */

function createUpdater() {
  const version = currentVersion()
  const canInstall = app.isPackaged || process.env.DBSHELL_UPDATE_ALLOW_DEV === '1'

  const state = {
    phase: 'idle', // idle | checking | available | downloading | ready | installing | uptodate | error
    /**
     * 本次弹窗的目的：
     *  - install：常规自动更新，下载到临时目录后原地安装；
     *  - save：「获取最新版本安装包」，只把文件存进下载目录，不动当前安装。
     */
    mode: 'install',
    currentVersion: version,
    latest: null,
    progress: null,
    error: null,
    canInstall,
    /** 当前平台是否支持自动更新（Windows 才有 NSIS 静默安装链路） */
    supported: SUPPORTED,
    feedConfigured: !core.isUnconfiguredFeed(resolveFeedUrl()),
    autoCheck: readStore().autoCheck !== false,
    checkedAt: 0,
    homepage: '',
    /** save 模式专用：下载目录、最终文件、是否复用了已有文件 */
    saveDir: downloadsDir(),
    savedPath: '',
    savedSize: 0,
    reused: false,
  }
  let installerPath = ''
  let busy = false
  /** 「获取安装包」下载中：abort 中断底层请求；cancelRequested 兜住「取消早于 abort 注册」的窗口 */
  let cancelActive = null
  let cancelRequested = false
  let windows = new Set()

  function snapshot() {
    return {
      ...state,
      feedConfigured: !core.isUnconfiguredFeed(resolveFeedUrl()),
      autoCheck: readStore().autoCheck !== false,
    }
  }

  function emit() {
    const payload = snapshot()
    for (const win of windows) {
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send(EVENT_CHANNEL, payload)
      }
    }
    return payload
  }

  function setPhase(phase, patch = {}) {
    state.phase = phase
    Object.assign(state, patch)
    log(`状态 -> ${phase}${state.error ? `（${state.error.message}）` : ''}`)
    return emit()
  }

  function attach(win) {
    if (!win) return
    windows.add(win)
    win.on('closed', () => windows.delete(win))
  }

  /** 检查更新；manual=true 时用户主动点，错误要显示出来 */
  async function check({ manual = false } = {}) {
    if (!SUPPORTED) return snapshot()
    if (busy || state.phase === 'downloading' || state.phase === 'installing') {
      return snapshot()
    }
    const feed = resolveFeedUrl()
    if (core.isUnconfiguredFeed(feed)) {
      if (manual) {
        setPhase('error', {
          error: { code: 'feed', message: '还没有配置更新源地址' },
          latest: null,
        })
      }
      return snapshot()
    }

    busy = true
    state.error = null
    // 常规检查更新属于「下载后安装」，顺手清掉上一次「获取安装包」留下的痕迹
    state.mode = 'install'
    state.savedPath = ''
    state.savedSize = 0
    state.reused = false
    /**
     * 自动检查（启动时）必须静默：不进入 checking 状态，界面就不会弹「正在检查更新」的转圈框。
     * 只有用户主动点「检查更新」才需要可见的进度反馈。
     */
    setPhase(manual ? 'checking' : 'idle', { latest: null, progress: null })

    try {
      const manifest = await fetchManifest(feed)
      state.checkedAt = Date.now()
      writeStore({ lastCheckAt: state.checkedAt })

      const newer = core.isNewer(manifest.version, version)
      log(`检查完成：本地 ${version} / 远端 ${manifest.version} newer=${newer}`)
      if (!newer) {
        state.checkedAt = Date.now()
        if (manual) setPhase('uptodate', { latest: manifest })
        else setPhase('idle', { latest: null })
        busy = false
        return snapshot()
      }

      const store = readStore()
      if (store.skippedVersion && store.skippedVersion === manifest.version) {
        log(`版本 ${manifest.version} 已被用户跳过`)
        setPhase(manual ? 'uptodate' : 'idle', { latest: null })
        busy = false
        return snapshot()
      }
      if (!manual && Number(store.snoozeUntil) > Date.now()) {
        log('用户选了「稍后」，本次启动不再提示')
        setPhase('idle', { latest: null })
        busy = false
        return snapshot()
      }

      setPhase('available', {
        mode: 'install',
        latest: manifest,
        homepage: manifest.homepage || bakedHomepage(),
        progress: null,
        error: null,
      })
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      log(`检查失败：${message}`)
      writeStore({ lastResult: `检查失败：${message}` })
      if (manual) setPhase('error', { error: { code: 'network', message }, latest: null })
      else setPhase('idle', { latest: null })
    } finally {
      busy = false
    }
    return snapshot()
  }

  function tempDir() {
    return path.join(os.tmpdir(), 'dbshell-update')
  }

  /**
   * 把安装包流式下载到 dir：先写 .part，边下边算 sha256、边回报进度，
   * 校验通过才 rename 成正式文件名；失败会删掉 .part，不留半截文件。
   * 更新下载与「获取安装包」共用这一段，避免两份类似代码慢慢跑偏。
   */
  async function downloadInstallerTo(dir, manifest, onProgress, { onAbort } = {}) {
    const target = core.uniqueFilePath(dir, core.installerFileName(manifest.version))
    const partial = `${target}.part`
    let received = 0
    let lastEmit = 0
    const startedAt = Date.now()
    const hash = crypto.createHash('sha256')
    let activeRequest = null
    let aborted = false
    const makeCancelled = () => {
      const err = new Error('已取消下载')
      err.code = 'cancelled'
      return err
    }
    /** 中断 HTTP 请求，pipeline 会立刻失败，下面的 catch 负责删 .part */
    const abort = () => {
      aborted = true
      try {
        if (activeRequest) activeRequest.destroy()
      } catch {
        /* 请求已经结束了 */
      }
    }
    if (onAbort) onAbort(abort)

    fs.mkdirSync(dir, { recursive: true })
    try {
      if (cancelRequested) throw makeCancelled()
      const response = await requestStream(manifest.url, {
        timeoutMs: 60000,
        onRequest: (request) => {
          activeRequest = request
        },
      })
      if (aborted) throw makeCancelled()
      const declared = Number(response.headers['content-length'] || 0)
      const total = manifest.size || declared || 0

      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length
          hash.update(chunk)
          const now = Date.now()
          if (now - lastEmit > 150) {
            lastEmit = now
            const elapsed = Math.max((now - startedAt) / 1000, 0.001)
            onProgress({
              received,
              total,
              percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
              bytesPerSecond: Math.round(received / elapsed),
            })
          }
          callback(null, chunk)
        },
      })

      await pipeline(response, meter, fs.createWriteStream(partial))
      if (aborted) throw makeCancelled()

      const actualSha = hash.digest('hex')
      if (manifest.sha256 && actualSha !== manifest.sha256) {
        throw new Error(`安装包校验失败（sha256 不一致），请重新下载`)
      }
      if (manifest.size && received !== manifest.size) {
        throw new Error(`安装包大小不符（期望 ${manifest.size} 字节，实际 ${received} 字节）`)
      }

      fs.renameSync(partial, target)
      return { path: target, bytes: received }
    } catch (err) {
      try {
        fs.rmSync(partial, { force: true })
      } catch {
        /* 临时文件删不掉不影响主流程 */
      }
      throw aborted || cancelRequested ? makeCancelled() : err
    } finally {
      if (onAbort) onAbort(null)
    }
  }

  /** 下载目录里已有的安装包是不是就是这一版：有 sha256 比 sha256，没有就比大小 */
  async function isIntactInstaller(filePath, manifest) {
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile() || stat.size <= 0) return false
      if (manifest.sha256) return (await core.sha256File(filePath)) === manifest.sha256
      return manifest.size > 0 && stat.size === manifest.size
    } catch {
      return false
    }
  }

  /**
   * 在目录里找这一版已经下好的安装包（包括上次留下的「名字 (2).exe」这类副本）。
   * 找到就复用，省得同一版本反复下载 70 多 MB；找不到返回空串。
   */
  async function findIntactInstaller(dir, manifest) {
    const stem = core.installerFileName(manifest.version).replace(/\.exe$/i, '')
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      return ''
    }
    const candidates = names
      .filter((name) => /\.exe$/i.test(name))
      .filter((name) => {
        const fileStem = name.replace(/\.exe$/i, '')
        return fileStem === stem || fileStem.startsWith(`${stem} (`) || fileStem.startsWith(`${stem}-`)
      })
    for (const name of candidates) {
      const filePath = path.join(dir, name)
      if (await isIntactInstaller(filePath, manifest)) return filePath
    }
    return ''
  }

  /** 下载安装包到临时目录，边下边发进度 */
  async function download() {
    if (!SUPPORTED) return snapshot()
    if (busy) return snapshot()
    if (!state.latest) {
      return setPhase('error', { error: { code: 'state', message: '还没有可用的更新信息' } })
    }
    const latest = state.latest
    busy = true
    setPhase('downloading', {
      mode: 'install',
      error: null,
      savedPath: '',
      savedSize: 0,
      reused: false,
      progress: { received: 0, total: latest.size || 0, percent: 0, bytesPerSecond: 0 },
    })

    try {
      const result = await downloadInstallerTo(path.join(tempDir(), latest.version), latest, (progress) => {
        state.progress = progress
        emit()
      })
      installerPath = result.path
      log(`下载完成 ${result.path}（${core.formatBytes(result.bytes)}）`)
      writeStore({ lastResult: `已下载 ${latest.version}` })
      setPhase('ready', {
        progress: { received: result.bytes, total: result.bytes, percent: 100, bytesPerSecond: 0 },
      })
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      log(`下载失败：${message}`)
      setPhase('error', { error: { code: 'download', message }, progress: null })
    } finally {
      busy = false
    }
    return snapshot()
  }

  /**
   * 「获取最新版本安装包」第一步：只弹确认框，不联网。
   * 用户点「确认下载」后才调 saveInstaller()，避免点一下菜单就开始下 70 多 MB。
   */
  function prepareSave() {
    if (!SUPPORTED) return snapshot()
    if (busy) return snapshot()
    return setPhase('confirm', {
      mode: 'save',
      latest: null,
      progress: null,
      error: null,
      savedPath: '',
      savedSize: 0,
      reused: false,
      saveDir: downloadsDir(),
    })
  }

  /** 下载中取消（只针对「获取安装包」；常规更新下载仍保持不可误取消） */
  function cancel() {
    if (state.mode !== 'save' || state.phase !== 'downloading') return snapshot()
    cancelRequested = true
    const abort = cancelActive
    cancelActive = null
    if (abort) abort()
    log('用户取消下载，正在清理临时文件')
    return setPhase('idle', {
      latest: null,
      progress: null,
      error: null,
      mode: 'install',
      savedPath: '',
      savedSize: 0,
      reused: false,
    })
  }

  /**
   * 「获取最新版本安装包」：重新读一次更新源，把最新版安装包存到系统下载目录。
   * 不安装、不重启；下载目录里已有同版本且校验通过的文件时直接复用，不重复下载 70 多 MB。
   */
  async function saveInstaller() {
    if (!SUPPORTED) return snapshot()
    if (busy) return snapshot()
    busy = true
    cancelRequested = false
    cancelActive = null
    state.error = null
    state.savedPath = ''
    state.savedSize = 0
    state.reused = false
    state.latest = null
    const dir = downloadsDir()
    state.saveDir = dir
    setPhase('checking', { mode: 'save', latest: null, progress: null })

    try {
      const feed = resolveFeedUrl()
      if (core.isUnconfiguredFeed(feed)) {
        const err = new Error('还没有配置更新源地址')
        err.code = 'feed'
        throw err
      }
      const manifest = await fetchManifest(feed)
      state.checkedAt = Date.now()
      state.latest = manifest
      log(`获取安装包：远端 ${manifest.version} → ${dir}`)

      // 同一版本已经下过就复用（校验通过才复用，避免拿到上次的坏文件）
      const existing = await findIntactInstaller(dir, manifest)
      if (existing) {
        state.savedPath = existing
        state.savedSize = fs.statSync(existing).size
        state.reused = true
        log(`复用下载目录里已有的安装包 ${existing}`)
        writeStore({ lastResult: `安装包已在 ${dir}` })
        setPhase('ready', {
          mode: 'save',
          savedPath: existing,
          savedSize: state.savedSize,
          reused: true,
          progress: { received: state.savedSize, total: state.savedSize, percent: 100, bytesPerSecond: 0 },
        })
        return snapshot()
      }

      setPhase('downloading', {
        mode: 'save',
        progress: { received: 0, total: manifest.size || 0, percent: 0, bytesPerSecond: 0 },
      })
      const result = await downloadInstallerTo(
        dir,
        manifest,
        (progress) => {
          state.progress = progress
          emit()
        },
        {
          onAbort: (abort) => {
            cancelActive = abort
          },
        },
      )
      state.savedPath = result.path
      state.savedSize = result.bytes
      log(`安装包已保存 ${result.path}（${core.formatBytes(result.bytes)}）`)
      writeStore({ lastResult: `已保存安装包 ${manifest.version}` })
      setPhase('ready', {
        mode: 'save',
        savedPath: result.path,
        savedSize: result.bytes,
        reused: false,
        progress: { received: result.bytes, total: result.bytes, percent: 100, bytesPerSecond: 0 },
      })
    } catch (err) {
      if (err && err.code === 'cancelled') {
        // 用户点了 × / 取消下载：状态已经回到 idle，这里只清理，不弹错误
        log('已取消下载')
        if (state.phase === 'downloading') {
          setPhase('idle', { latest: null, progress: null, error: null, mode: 'install' })
        }
        return snapshot()
      }
      const message = err && err.message ? err.message : String(err)
      log(`获取安装包失败：${message}`)
      setPhase('error', {
        mode: 'save',
        error: { code: err && err.code === 'feed' ? 'feed' : 'download', message },
        progress: null,
      })
    } finally {
      busy = false
      cancelActive = null
      cancelRequested = false
    }
    return snapshot()
  }

  /** 在资源管理器里定位保存好的安装包；文件没了就退而打开下载目录 */
  async function showSaved() {
    const target = state.savedPath
    if (target && fs.existsSync(target)) {
      shell.showItemInFolder(target)
      return { ok: true }
    }
    const dir = downloadsDir()
    const message = await shell.openPath(dir)
    return { ok: !message, message }
  }

  /** 拉起安装包并退出：NSIS 会等旧进程退出、覆盖文件，再自动启动新版本 */
  async function install() {
    if (!SUPPORTED) return snapshot()
    if (!canInstall) {
      return setPhase('error', {
        error: { code: 'dev', message: '当前是开发模式，自动安装只在安装版里生效' },
      })
    }
    if (!state.latest || !installerPath) {
      return setPhase('error', { error: { code: 'state', message: '安装包还没下载好' } })
    }
    if (!fs.existsSync(installerPath)) {
      return setPhase('error', { error: { code: 'state', message: '安装包已不存在，请重新下载' } })
    }

    setPhase('installing', { error: null, mode: 'install' })
    writeStore({ lastResult: `开始安装 ${state.latest.version}` })

    // 测试用：只看流程，不真的拉起安装程序
    if (process.env.DBSHELL_UPDATE_DRY_RUN === '1') {
      log(`[dry-run] 本应执行：${installerPath} /S --updated --force-run`)
      return snapshot()
    }

    try {
      const child = spawn(installerPath, ['/S', '--updated', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      child.unref()
      // 给安装程序一点启动时间，再退出，避免同时抢文件
      setTimeout(() => {
        log('退出应用，交给安装程序')
        app.quit()
      }, 800)
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      log(`拉起安装程序失败：${message}`)
      setPhase('error', { error: { code: 'spawn', message: `无法启动安装程序：${message}` } })
      return snapshot()
    }
    return snapshot()
  }

  /** 「继续使用旧版本」：本次不再打扰，24 小时后再提示 */
  function dismiss() {
    writeStore({ snoozeUntil: Date.now() + 24 * 60 * 60 * 1000 })
    return setPhase('idle', { latest: null, progress: null, error: null, mode: 'install', savedPath: '', savedSize: 0, reused: false })
  }

  /** 「跳过此版本」：这个版本以后都不提示，直到下个版本 */
  function skipVersion() {
    const skipped = state.latest ? state.latest.version : ''
    if (skipped) writeStore({ skippedVersion: skipped, snoozeUntil: 0 })
    log(`跳过版本 ${skipped}`)
    return setPhase('idle', { latest: null, progress: null, error: null, mode: 'install', savedPath: '', savedSize: 0, reused: false })
  }

  function closeDialog() {
    /**
     * 只是关掉弹窗，状态回到 idle（不影响 snooze/skip 记录）。
     * 安装流程保留已下载的 latest（下次还能直接装）；「获取安装包」用完就清干净。
     */
    const keepLatest = state.mode === 'install' && state.phase !== 'available'
    return setPhase('idle', {
      latest: keepLatest ? state.latest : null,
      progress: null,
      error: null,
      mode: 'install',
      savedPath: '',
      savedSize: 0,
      reused: false,
    })
  }

  function getConfig() {
    const feed = resolveFeedUrl()
    return {
      currentVersion: version,
      feedUrl: readStore().feedUrl || '',
      effectiveFeedUrl: feed,
      defaultFeedUrl: bakedFeedUrl(),
      configured: !core.isUnconfiguredFeed(feed),
      autoCheck: readStore().autoCheck !== false,
      canInstall,
      supported: SUPPORTED,
      skippedVersion: readStore().skippedVersion || '',
      homepage: bakedHomepage() || state.latest?.homepage || '',
    }
  }

  function setConfig(patch = {}) {
    const next = {}
    if (typeof patch.autoCheck === 'boolean') next.autoCheck = patch.autoCheck
    if (typeof patch.feedUrl === 'string') next.feedUrl = patch.feedUrl.trim()
    const store = writeStore(next)
    state.autoCheck = store.autoCheck !== false
    return { ok: true, config: getConfig() }
  }

  async function openHomepage() {
    const url = bakedHomepage() || state.latest?.homepage || ''
    if (!url) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  }

  function registerIpc() {
    ipcMain.handle('dbshell:update:state', () => snapshot())
    ipcMain.handle('dbshell:update:check', async (_event, options) => {
      await check({ manual: Boolean(options && options.manual) })
      return snapshot()
    })
    ipcMain.handle('dbshell:update:download', async () => {
      await download()
      return snapshot()
    })
    ipcMain.handle('dbshell:update:prepare-save', () => prepareSave())
    ipcMain.handle('dbshell:update:save-installer', async () => {
      await saveInstaller()
      return snapshot()
    })
    ipcMain.handle('dbshell:update:cancel', () => cancel())
    ipcMain.handle('dbshell:update:show-saved', () => showSaved())
    ipcMain.handle('dbshell:update:install', async () => {
      await install()
      return snapshot()
    })
    ipcMain.handle('dbshell:update:dismiss', () => dismiss())
    ipcMain.handle('dbshell:update:skip', () => skipVersion())
    ipcMain.handle('dbshell:update:close', () => closeDialog())
    ipcMain.handle('dbshell:update:get-config', () => getConfig())
    ipcMain.handle('dbshell:update:set-config', (_event, patch) => setConfig(patch || {}))
    ipcMain.handle('dbshell:update:open-homepage', () => openHomepage())
  }

  /**
   * 启动后静默检查一次。
   * 延迟很短：清单只有几 KB，不会和首屏抢带宽；早点查，页面挂载时结果通常已经在了，
   * 弹窗不会等好几秒才冒出来（以前是页面加载完再等 2.5 秒）。
   */
  function scheduleAutoCheck(delayMs = 300) {
    if (!SUPPORTED) {
      log('当前平台不支持自动更新，跳过')
      return
    }
    // 每次都从磁盘读，避免用构造时的旧值（设置页可能刚把开关关掉）
    if (readStore().autoCheck === false) {
      log('用户关闭了自动检查，跳过')
      return
    }
    if (core.isUnconfiguredFeed(resolveFeedUrl())) {
      log('没有配置更新源，跳过自动检查')
      return
    }
    setTimeout(() => {
      if (!windows.size) return
      check({ manual: false }).catch(() => {
        /* 后台检查失败不打扰用户 */
      })
    }, delayMs).unref?.()
  }

  return {
    attach,
    registerIpc,
    scheduleAutoCheck,
    check,
    download,
    install,
    prepareSave,
    saveInstaller,
    cancel,
    showSaved,
    getConfig,
    setConfig,
    snapshot,
  }
}

module.exports = { createUpdater, currentVersion }