/**
 * Electron 主进程骨架 —— 装了 electron 之后即可用。
 *
 * 设计要点：
 *  1. 服务端不再起子进程，直接 import('../server/app.js') 在同一个进程里启动，
 *     端口传 0 让系统分配，避免和开发时的 3001 端口冲突。
 *  2. 数据目录指向 Electron 的 userData，卸载应用不会丢连接配置
 *     （也可以用 DBSHELL_DATA 覆盖）。
 *  3. 前端静态文件用 DBSHELL_WEB_DIR 指到打包后的 dist，asar 里同样能读。
 *
 * 用法：
 *   npm i -D electron
 *   npx electron desktop/main.cjs
 * 打包（示例，需自行配置 electron-builder）：
 *   npx electron-builder --dir
 */
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, dialog, shell, Menu, ipcMain } = require('electron')
const { createUpdater } = require('./updater.cjs')
const { attachZoomShortcuts, zoomIn, zoomOut, resetZoom } = require('./zoom.cjs')
const dataDirTools = require('./data-dir.cjs')

let serverHandle = null
/** 自动更新器：在 boot() 里 attach 窗口后开始静默检查 */
let updater = null

/* ---------------- 数据目录设置 ---------------- */

/**
 * 自定义数据目录存在 userData 根下的小文件里（不能放数据目录内，否则改位置后找不到自己）。
 */
function locationFile() {
  return path.join(app.getPath('userData'), 'dbshell-location.json')
}

function readCustomDataDir() {
  try {
    const raw = fs.readFileSync(locationFile(), 'utf8')
    const parsed = JSON.parse(raw)
    const dir = String(parsed?.dataDir || '').trim()
    return dir || null
  } catch {
    return null
  }
}

function writeCustomDataDir(dir) {
  const target = locationFile()
  const payload = dir ? { dataDir: dir } : {}
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify(payload, null, 2), 'utf8')
}

/** 目录是否可写（能建目录 + 能写探针文件） */
function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, '.dbshell-write-test')
    fs.writeFileSync(probe, 'ok')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/** 数据目录不能放安装目录里：NSIS 升级/卸载会整目录删掉 */
function isUnsafeDataDir(dir) {
  return Boolean(dir) && dataDirTools.isInsideInstallDir(dir, app.getPath('exe'))
}

/** 开发模式（`npm run desktop`）的旧数据目录：electron 默认 app 名是 Electron */
function legacyDevDataDir() {
  try {
    return path.join(app.getPath('appData'), 'Electron', 'dbshell-data')
  } catch {
    return null
  }
}

/** 旧默认位置：安装目录下的 DBdata（升级会被 NSIS 删掉，只用于迁移） */
function legacyInstallDataDir() {
  return dataDirTools.installDataDir(app.getPath('exe'))
}

/**
 * 默认数据目录：用户目录（Electron userData）。
 *
 * 以前放在「安装目录\DBdata」，但 electron-builder 的 NSIS 卸载器在升级时会
 * `RMDir /r $INSTDIR`，把连接配置和用户自装的驱动（drivers/）一起删掉——
 * 0.5.1 之前的用户升级后连接全丢就是这个原因。现在一律放用户目录。
 */
function defaultDataDir() {
  return dataDirTools.defaultDataDir(app.getPath('userData'))
}

/**
 * 一次性迁移：把老位置（安装目录\DBdata，以及更早的 userData/dbshell-data）的数据
 * 整目录搬到新的默认位置。目标已有 connections.json 就不动。
 */
function migrateLegacyData(target) {
  try {
    const migrated = dataDirTools.migrateData(target, [legacyInstallDataDir(), legacyDevDataDir()])
    if (migrated && process.env.DBSHELL_DESKTOP_LOG === '1') {
      process.stdout.write(`[dbshell] 已从 ${migrated} 迁移数据到 ${target}\n`)
    }
  } catch {
    /* 迁移失败不影响启动，用户还能在新目录里重新添加 */
  }
}

/** 生效的数据目录：自定义优先，否则默认；安装目录里的自定义位置直接忽略 */
function resolveDataDir() {
  const custom = readCustomDataDir()
  const fallback = defaultDataDir()
  const preferred = dataDirTools.pickDataDir({
    customDir: custom,
    exePath: app.getPath('exe'),
    defaultDir: fallback,
  })
  try {
    fs.mkdirSync(preferred, { recursive: true })
    return preferred
  } catch {
    // 自定义目录被删/无权限：退回默认；默认也建不了就让服务端报错
    return fallback
  }
}

function registerSettingsIpc() {
  const readViewAnnotations = () => {
    const file = path.join(process.env.DBSHELL_DATA || defaultDataDir(), 'view-annotations.json')
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'))
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch {
      return {}
    }
  }
  ipcMain.handle('dbshell:view-annotations:get', () => readViewAnnotations())
  ipcMain.handle('dbshell:view-annotations:set', (_event, key, patch) => {
    const all = readViewAnnotations()
    const previous = all[String(key)] || {}
    const next = { ...previous, ...(patch && typeof patch === 'object' ? patch : {}) }
    if (!next.alias && !Object.keys(next.columns || {}).length) delete all[String(key)]
    else all[String(key)] = next
    const file = path.join(process.env.DBSHELL_DATA || defaultDataDir(), 'view-annotations.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify(all, null, 2), { mode: 0o600 })
    fs.renameSync(temp, file)
    return next
  })

  ipcMain.handle('dbshell:settings:get', () => {
    const active = process.env.DBSHELL_DATA || defaultDataDir()
    const custom = readCustomDataDir()
    const unsafeCustom = Boolean(custom) && isUnsafeDataDir(custom)
    return {
      dataDir: active,
      defaultDir: defaultDataDir(),
      // 安装目录里的自定义位置不可用：不显示成「已使用自定义位置」
      customDir: unsafeCustom ? null : custom,
      ignoredCustomDir: unsafeCustom ? custom : null,
      warning: unsafeCustom
        ? `之前保存的数据位置「${custom}」在安装目录里，升级/卸载会把整个安装目录删掉，已自动改用默认位置 ${defaultDataDir()}。旧位置里的文件需要的话请手动复制过来。`
        : '',
      locationFile: locationFile(),
      /**
       * 只有「保存的目录」和「实际生效的目录」不一致时才需要重启。
       * 自定义目录被清掉、但当前仍在自定义目录上跑，也算待重启。
       */
      pendingRestart: !unsafeCustom && (custom || defaultDataDir()) !== active,
      canChange: true,
    }
  })

  ipcMain.handle('dbshell:settings:choose-dir', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: '选择数据文件存放位置',
      defaultPath: process.env.DBSHELL_DATA || defaultDataDir(),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选这个目录',
    })
    if (result.canceled || !result.filePaths.length) return null
    return result.filePaths[0]
  })

  ipcMain.handle('dbshell:settings:set-data-dir', (event, dir) => {
    const target = String(dir || '').trim()
    if (!target) return { ok: false, message: '目录不能为空' }
    if (isUnsafeDataDir(target)) {
      return {
        ok: false,
        message: '安装目录（及其子目录）不能用来存数据：升级/卸载会把它删掉，请选择安装目录之外的文件夹。',
      }
    }
    try {
      fs.mkdirSync(target, { recursive: true })
      // 可写性检查：写个临时文件再删掉
      const probe = path.join(target, '.dbshell-write-test')
      fs.writeFileSync(probe, 'ok')
      fs.unlinkSync(probe)
    } catch (err) {
      return { ok: false, message: `这个目录不可写：${err.message}` }
    }
    writeCustomDataDir(target)
    return { ok: true, requiresRestart: target !== process.env.DBSHELL_DATA }
  })

  ipcMain.handle('dbshell:settings:reset-data-dir', () => {
    writeCustomDataDir(null)
    return { ok: true, requiresRestart: process.env.DBSHELL_DATA !== defaultDataDir() }
  })

  ipcMain.handle('dbshell:settings:relaunch', () => {
    /**
     * app.relaunch() 启动的新进程会**继承当前进程的环境变量**，
     * 而 boot() 早就把旧目录写进了 process.env.DBSHELL_DATA。
     * 不清掉的话，重启后仍按旧目录启动 —— 这就是「保存了但重启没变」的原因。
     */
    delete process.env.DBSHELL_DATA
    delete process.env.DBSHELL_WEB_DIR
    delete process.env.DBSHELL_NO_OPEN
    app.relaunch()
    app.exit(0)
    return { ok: true }
  })

  ipcMain.handle('dbshell:settings:open-dir', async (event, dir) => {
    const target = String(dir || '').trim()
    if (!target) return { ok: false }
    const result = await shell.openPath(target)
    return { ok: !result, message: result || '' }
  })

  ipcMain.handle('dbshell:settings:versions', () => ({
    app: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  }))
}

/* ---------------- 导入转换：保存框 ---------------- */

/**
 * 只在用户通过系统保存框选中路径后才允许写入，避免渲染进程能写任意路径。
 * 换成 token 而不是直接把路径交回写接口。
 */
const pendingSaveFiles = new Map()

function saveFilterLabel(ext) {
  const map = { sql: 'SQL 脚本', csv: 'CSV 文件', json: 'JSON 文件', xlsx: 'Excel 工作簿' }
  return map[String(ext || '').toLowerCase()] || '文件'
}

function registerConvertIpc() {
  ipcMain.handle('dbshell:convert:choose-save-path', async (event, options) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const rawName = path.basename(String(options?.fileName || 'converted'))
    const fileName = rawName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'converted'
    const requestedDir = typeof options?.defaultDir === 'string' ? options.defaultDir.trim() : ''
    let baseDir = app.getPath('downloads')
    try {
      if (requestedDir && fs.existsSync(requestedDir) && fs.statSync(requestedDir).isDirectory()) {
        baseDir = requestedDir
      }
    } catch {
      /* 默认目录不可用就用下载目录 */
    }
    const ext = path.extname(fileName).replace(/^\./, '').toLowerCase()
    const filters = ext
      ? [
          { name: saveFilterLabel(ext), extensions: [ext] },
          { name: '所有文件', extensions: ['*'] },
        ]
      : [{ name: '所有文件', extensions: ['*'] }]
    const result = await dialog.showSaveDialog(win, {
      title: '保存转换后的文件',
      defaultPath: path.join(baseDir, fileName),
      buttonLabel: '保存',
      filters,
    })
    if (result.canceled || !result.filePath) return null
    let filePath = String(result.filePath)
    if (!path.extname(filePath) && ext) filePath = `${filePath}.${ext}`
    const token = crypto.randomBytes(16).toString('hex')
    const timer = setTimeout(() => pendingSaveFiles.delete(token), 10 * 60 * 1000)
    timer.unref?.()
    pendingSaveFiles.set(token, { path: filePath, timer })
    return { token, path: filePath }
  })

  ipcMain.handle('dbshell:convert:write-save-file', async (_event, token, base64) => {
    const key = String(token || '')
    const entry = pendingSaveFiles.get(key)
    if (!entry) return { ok: false, message: '保存位置已失效，请重新选择保存位置' }
    pendingSaveFiles.delete(key)
    if (entry.timer) clearTimeout(entry.timer)
    try {
      const data = Buffer.from(String(base64 || ''), 'base64')
      await fs.promises.writeFile(entry.path, data)
      return { ok: true, path: entry.path }
    } catch (err) {
      return { ok: false, message: String(err?.message || err) }
    }
  })
}

/**
 * 把菜单动作送到渲染进程。
 * 页面里没有菜单对象，走 executeJavaScript 派发自定义 DOM 事件，
 * 前端用 window.addEventListener('dbshell:menu') 接（设置、关于、更新都这么走）。
 */
function sendMenuAction(win, action) {
  if (!win || win.isDestroyed()) return
  win.webContents
    .executeJavaScript(
      `window.dispatchEvent(new CustomEvent('dbshell:menu', { detail: ${JSON.stringify(action)} }))`,
    )
    .catch(() => {
      /* 页面还没加载完就忽略 */
    })
}

/**
 * 中文菜单。Electron 默认菜单是英文的 File/Edit/View...，
 * 用 role 保留原有快捷键行为，只把 label 换成中文。
 */
function buildMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    // macOS 的菜单栏最左边是应用菜单，惯例把「关于 / 隐藏 / 退出」放这里
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: '关于 DBShell', click: (_item, win) => sendMenuAction(win, 'about') },
              { type: 'separator' },
              { label: '服务', role: 'services', submenu: [] },
              { type: 'separator' },
              { label: '隐藏 DBShell', role: 'hide' },
              { label: '隐藏其他', role: 'hideOthers' },
              { label: '显示全部', role: 'unhide' },
              { type: 'separator' },
              { label: '退出 DBShell', role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '新建连接',
          accelerator: 'CmdOrCtrl+N',
          click: (_item, win) => sendMenuAction(win, 'new-connection'),
        },
        {
          label: '新建查询',
          accelerator: 'CmdOrCtrl+T',
          click: (_item, win) => sendMenuAction(win, 'new-query'),
        },
        { type: 'separator' },
        // mac 的「退出」在应用菜单里，文件菜单不再重复
        ...(isMac ? [] : [{ label: '退出', role: 'quit' }]),
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '设置…',
          accelerator: 'CmdOrCtrl+,',
          click: (_item, win) => sendMenuAction(win, 'settings'),
        },
        { type: 'separator' },
        { label: '重新加载', role: 'reload' },
        { label: '强制重新加载', role: 'forceReload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        /**
         * 缩放不用 role: 'zoomIn'：它的默认加速度只认小键盘 +，
         * 普通键盘按 Ctrl+= 在 Windows 上匹配不上（详见 desktop/zoom.cjs）。
         * 这里 registerAccelerator: false —— 快捷键照常显示，但由 before-input-event 接管。
         */
        {
          label: '实际大小',
          accelerator: 'CmdOrCtrl+0',
          registerAccelerator: false,
          click: (_item, win) => resetZoom(win),
        },
        {
          label: '放大',
          accelerator: 'CmdOrCtrl+=',
          registerAccelerator: false,
          click: (_item, win) => zoomIn(win),
        },
        {
          label: '缩小',
          accelerator: 'CmdOrCtrl+-',
          registerAccelerator: false,
          click: (_item, win) => zoomOut(win),
        },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭', role: 'close' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        /**
         * 自动更新依赖 NSIS 静默安装（Windows 安装包），macOS 版不做检查/下载，
         * 所以只在 Windows 上放这两个入口。
         */
        ...(isMac
          ? []
          : [
              {
                label: '检查更新…',
                click: (_item, win) => sendMenuAction(win, 'check-update'),
              },
              {
                /** 只把最新版安装包存到系统下载目录，不安装：留档或拷到别的电脑用 */
                label: '获取最新版本安装包',
                click: (_item, win) => sendMenuAction(win, 'download-installer'),
              },
              { type: 'separator' },
            ]),
        {
          /**
           * 关于现在是渲染进程里的弹窗（web/src/components/AboutDialog.tsx）：
           * 设置页里的版本、自动检查更新、检查更新按钮都挪到这里。
           * 原生 dialog.showMessageBox 放不下开关和按钮，所以改派事件。
           */
          label: '关于 DBShell',
          click: (_item, win) => sendMenuAction(win, 'about'),
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function boot() {
  const log = (message) => {
    if (process.env.DBSHELL_DESKTOP_LOG === '1') process.stdout.write(`[dbshell] ${message}\n`)
  }
  log('boot 开始')

  // 数据目录：优先用设置里保存的自定义位置，否则 userData/dbshell-data
  const envDataDir = process.env.DBSHELL_DATA
  const savedCustomDir = readCustomDataDir()
  const unsafeCustomDir = Boolean(savedCustomDir) && isUnsafeDataDir(savedCustomDir)
  process.env.DBSHELL_DATA = envDataDir || resolveDataDir()
  /**
   * 实际落在默认位置时才做老数据迁移（安装目录\DBdata、开发模式 Electron 目录）。
   * 自定义位置（且可用）时不搬，避免把用户特意选的新目录又塞满老配置。
   */
  const usingDefaultDataDir =
    !envDataDir && path.resolve(process.env.DBSHELL_DATA) === path.resolve(defaultDataDir())
  if (usingDefaultDataDir) migrateLegacyData(process.env.DBSHELL_DATA)
  if (unsafeCustomDir) {
    log(`已忽略安装目录里的数据位置 ${savedCustomDir}，改用 ${process.env.DBSHELL_DATA}`)
  }
  log(`数据目录 ${process.env.DBSHELL_DATA}`)
  process.env.DBSHELL_WEB_DIR = process.env.DBSHELL_WEB_DIR || path.join(__dirname, '..', 'dist')
  process.env.DBSHELL_NO_OPEN = '1'

  /**
   * 更新器必须在 DBSHELL_DATA 定下来之后再创建：
   * 它要读写 <数据目录>/update.json（自动检查开关、跳过的版本）。
   * 放到 whenReady 里会早于这里，读到的是默认 userData 而不是用户实际选的数据目录。
   */
  updater = createUpdater()
  updater.registerIpc()
  log(`更新器已就绪（版本 ${updater.snapshot().currentVersion}）`)

  // 服务端是 ESM，CommonJS 里用动态 import
  const serverEntry = path.join(__dirname, '..', 'server', 'app.js')
  log(`导入服务端 ${serverEntry}`)
  const { startServer } = await import(pathToFileURL(serverEntry).href)
  log('服务端模块已加载，开始监听')
  serverHandle = await startServer({
    host: '127.0.0.1',
    port: 0, // 随机端口，避免与其他进程冲突
    openBrowser: false,
  })
  log(`内置服务已就绪 ${serverHandle.url} · 数据目录 ${process.env.DBSHELL_DATA}`)

  // 图标：显式解析并记录，便于排查「任务栏还是 Electron 默认图标」
  // 窗口图标：Windows 用 ICO（任务栏/Alt+Tab 都认），其它平台用 PNG
  const iconPath = path.join(
    __dirname,
    process.platform === 'win32' ? 'icon.ico' : 'icons/icon-256.png',
  )
  const iconOk = fs.existsSync(iconPath)
  log(`窗口图标 ${iconPath} 存在=${iconOk}`)

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    title: 'DBShell',
    backgroundColor: '#eaeef5',
    // 窗口/任务栏图标；打包后 exe 自带图标，这里主要保证开发模式和任务栏一致
    icon: iconOk ? iconPath : undefined,
    show: false,
    webPreferences: {
      // 界面完全跑在本地服务里，窗口本身不需要 node 能力
      nodeIntegration: false,
      contextIsolation: true,
      // 只给「设置」用的小接口：选目录、重启、打开文件夹
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  // 显式再设一次：某些 Windows 版本上构造参数里的 icon 不会应用到任务栏大图标
  if (iconOk) {
    try {
      win.setIcon(iconPath)
    } catch (err) {
      log(`设置窗口图标失败 ${err.message}`)
    }
  }

  win.once('ready-to-show', () => win.show())
  // Ctrl+= / Ctrl+Shift+= / Ctrl+- / Ctrl+0 缩放（默认菜单加速度在普通键盘上不生效）
  attachZoomShortcuts(win)
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // 先挂窗口、再并行查更新：结果先存进更新器，页面挂载时 getState() 直接拿到，
  // 不用像以前那样等 loadURL 完成后再数 2.5 秒（那时窗口已经显示，用户要干等）。
  updater.attach(win)
  updater.scheduleAutoCheck()

  await win.loadURL(serverHandle.url)
}

/**
 * Windows 任务栏靠 AppUserModelID 区分应用。
 * 不设置的话，任务栏可能沿用 Node/Electron 的图标分组，导致换成新图标后仍显示旧的。
 */
if (process.platform === 'win32') app.setAppUserModelId('com.dbshell.app')

app.whenReady().then(() => {
  registerSettingsIpc()
  registerConvertIpc()
  buildMenu()
  return boot()
}).catch((err) => {
  dialog.showErrorBox('DBShell 启动失败', String(err && err.stack ? err.stack : err))
  app.quit()
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', () => {
  // 关闭连接池与 SSH 隧道
  if (serverHandle) serverHandle.close().catch(() => {})
  serverHandle = null
})
