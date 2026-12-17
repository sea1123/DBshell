/**
 * 预加载脚本：只暴露设置相关的少量能力。
 *
 * 渲染进程是 nodeIntegration:false，拿不到 Node API；
 * 而「选择数据目录」「重启应用」必须走主进程，所以这里用 contextBridge 开一个窄接口。
 * 在浏览器里跑（开发模式）时 window.dbshell 不存在，界面会自动降级。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dbshell', {
  /** 本机私有视图注释；不进入数据库 */
  getViewAnnotations: () => ipcRenderer.invoke('dbshell:view-annotations:get'),
  setViewAnnotation: (key, patch) => ipcRenderer.invoke('dbshell:view-annotations:set', key, patch),
  /** 当前设置：数据目录、配置文件位置、是否可改 */
  getSettings: () => ipcRenderer.invoke('dbshell:settings:get'),
  /** 打开系统目录选择框，返回选中的绝对路径（取消返回 null） */
  chooseDataDir: () => ipcRenderer.invoke('dbshell:settings:choose-dir'),
  /** 保存新的数据目录（写配置文件），需要重启才生效 */
  setDataDir: (dir) => ipcRenderer.invoke('dbshell:settings:set-data-dir', dir),
  /** 清掉自定义目录，回到默认位置 */
  resetDataDir: () => ipcRenderer.invoke('dbshell:settings:reset-data-dir'),
  /** 重启应用（先退出，再启动） */
  relaunch: () => ipcRenderer.invoke('dbshell:settings:relaunch'),
  /** 在资源管理器里打开某个目录 */
  openDir: (dir) => ipcRenderer.invoke('dbshell:settings:open-dir', dir),
  /** 版本信息，用于「关于」 */
  versions: () => ipcRenderer.invoke('dbshell:settings:versions'),

  /** 导入转换：先弹系统保存框拿到一次性 token，再用 token 写入文件 */
  chooseConvertSavePath: (options) => ipcRenderer.invoke('dbshell:convert:choose-save-path', options || {}),
  writeConvertFile: (token, base64) => ipcRenderer.invoke('dbshell:convert:write-save-file', token, base64),

  /** 自动更新：检查 / 下载 / 安装 / 稍后 / 跳过 */
  updates: {
    getState: () => ipcRenderer.invoke('dbshell:update:state'),
    check: (options) => ipcRenderer.invoke('dbshell:update:check', options || {}),
    download: () => ipcRenderer.invoke('dbshell:update:download'),
    /** 只把最新版安装包存到下载目录（不安装）：先弹确认，确认后再真正下载 */
    prepareSave: () => ipcRenderer.invoke('dbshell:update:prepare-save'),
    saveInstaller: () => ipcRenderer.invoke('dbshell:update:save-installer'),
    /** 下载中取消（下次点 × 或「取消下载」） */
    cancel: () => ipcRenderer.invoke('dbshell:update:cancel'),
    /** 在资源管理器里定位刚保存的安装包 */
    showSaved: () => ipcRenderer.invoke('dbshell:update:show-saved'),
    install: () => ipcRenderer.invoke('dbshell:update:install'),
    dismiss: () => ipcRenderer.invoke('dbshell:update:dismiss'),
    skip: () => ipcRenderer.invoke('dbshell:update:skip'),
    close: () => ipcRenderer.invoke('dbshell:update:close'),
    getConfig: () => ipcRenderer.invoke('dbshell:update:get-config'),
    setConfig: (patch) => ipcRenderer.invoke('dbshell:update:set-config', patch || {}),
    openHomepage: () => ipcRenderer.invoke('dbshell:update:open-homepage'),
    /** 主进程推送状态变化，返回取消订阅函数 */
    onEvent: (callback) => {
      const handler = (_event, payload) => callback(payload)
      ipcRenderer.on('dbshell:update:event', handler)
      return () => ipcRenderer.removeListener('dbshell:update:event', handler)
    },
  },
})
