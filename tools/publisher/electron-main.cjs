/**
 * 发布更新工具（桌面版入口）。
 *
 * 和 node 版共用同一个本机服务（server.mjs），这里只做三件事：
 *   1. 决定配置文件放哪（portable 版放 exe 旁边，普通版放用户数据目录）
 *   2. 在 Electron 里启动本机服务
 *   3. 开一个窗口显示页面（不弹浏览器、不闪黑窗口）
 *
 * 打包：npm run dist:publisher → release/publisher/DBShell发布工具-<版本>.exe
 */
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { app, BrowserWindow, Menu, dialog, shell } = require('electron')

/** 只留「编辑」菜单，保证输入框里的复制粘贴快捷键可用 */
function buildMinimalMenu() {
  const template = [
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
        { label: '重新加载', role: 'reload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '实际大小', role: 'resetZoom' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * 配置文件位置：
 *   - 开发/命令行：tools/publisher/config.local.json
 *   - portable exe：exe 同目录的 publisher-config.local.json（PORTABLE_EXECUTABLE_DIR）
 *   - 都不行就退到用户数据目录
 */
function ensureConfigFile() {
  const example = path.join(__dirname, 'config.example.json')
  const candidates = []
  if (!app.isPackaged) {
    candidates.push(path.join(__dirname, 'config.local.json'))
  } else if (process.env.PORTABLE_EXECUTABLE_DIR) {
    candidates.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'publisher-config.local.json'))
  }
  candidates.push(path.join(app.getPath('userData'), 'publisher-config.local.json'))

  for (const target of candidates) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      if (!fs.existsSync(target)) fs.copyFileSync(example, target)
      return target
    } catch {
      /* 这个位置不可写，试下一个 */
    }
  }
  return ''
}

const gotLock = app.requestSingleInstanceLock()
let mainWindow = null
let serverHandle = null

if (!gotLock) {
  app.quit()
} else {
  // 别和 DBShell 主程序共用 userData 目录（打包出来的 package.json 里 productName 是 DBShell）
  app.setName('DBShell发布工具')

  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  if (process.platform === 'win32') app.setAppUserModelId('com.dbshell.publisher')

  app.whenReady().then(async () => {
    console.error('[publisher] whenReady')
    // 显式设了 PUBLISHER_CONFIG 就按它来（测试/高级用法），否则自动找位置并生成模板
    const presetConfig = String(process.env.PUBLISHER_CONFIG || '').trim()
    const configFile = presetConfig ? path.resolve(presetConfig) : ensureConfigFile()
    if (configFile) process.env.PUBLISHER_CONFIG = configFile
    // 打包版里默认去 exe 所在目录找安装包；开发时用仓库 release/
    if (!process.env.PUBLISHER_INITIAL_DIR) {
      process.env.PUBLISHER_INITIAL_DIR = app.isPackaged
        ? path.dirname(app.getPath('exe'))
        : path.join(process.cwd(), 'release')
    }
    console.error('[publisher] config =', configFile || '(none)')

    buildMinimalMenu()

    // 动态 import：上面已经把 PUBLISHER_CONFIG 设好，服务端读到的就是正确配置
    const { startPublisherServer } = await import('./server.mjs')
    serverHandle = await startPublisherServer({ port: Number(process.env.PUBLISHER_PORT || 0) })
    console.error('[publisher] server =', serverHandle.url)

    mainWindow = new BrowserWindow({
      width: 1180,
      height: 920,
      minWidth: 960,
      minHeight: 680,
      title: 'DBShell 发布更新',
      backgroundColor: '#eef2f8',
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    })

    mainWindow.once('ready-to-show', () => mainWindow.show())
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url)
      return { action: 'deny' }
    })
    mainWindow.on('closed', () => {
      mainWindow = null
    })

    await mainWindow.loadURL(serverHandle.url)
  }).catch((err) => {
    const detail = String(err && err.stack ? err.stack : err)
    console.error('[publisher] ERROR', detail)
    try {
      fs.appendFileSync(path.join(app.getPath('temp'), 'dbshell-publisher-error.log'), `${detail}\n`)
    } catch {
      /* 写不了日志就只弹框 */
    }
    dialog.showErrorBox('发布工具启动失败', detail)
    app.quit()
  })

  app.on('window-all-closed', () => app.quit())

  app.on('before-quit', () => {
    try {
      serverHandle?.server?.close()
    } catch {
      /* 退出时关不掉也不影响 */
    }
    serverHandle = null
  })
}
