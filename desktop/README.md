# 打包成桌面程序

这一层刻意做得很薄：**服务端本身就是可内嵌的模块**，桌面壳只是它的一个消费者。

## 现在的结构

```
server/app.js      createApp() / startServer({ port, webDir, openBrowser })  ← 唯一入口
server/index.js    命令行外壳（起服务 + 开浏览器 + 信号处理）
desktop/main.cjs   Electron 外壳（起服务 + 开窗口）
release/           打包产物
```

`startServer()` 返回 `{ url, port, close() }`，`close()` 会一并关掉连接池和 SSH 隧道。

## 一键打包

```bash
npm install
npm run dist:win        # 出 NSIS 安装包 → release/DBShell-0.4.3-setup.exe
```

其他产物：

```bash
npm run dist:portable   # 单文件便携版（注意下面的杀软提醒）
npm run dist:dir        # 只解包不打包，产物在 release/win-unpacked/，调试用最快
```

## 已验证的结果（v0.1.0）

| 项目 | 结果 |
| --- | --- |
| 安装包 | `release/DBShell-0.1.0-setup.exe`，**117 MB** |
| 静默安装 | `DBShell-0.1.0-setup.exe /S /D=<目录>` 退出码 0，文件齐全 |
| 启动 | 4 个进程（主 + GPU + 渲染等） |
| 内置服务 | 随机端口监听，`/api/health` 返回 `{"ok":true,"connections":0}` |
| 前端渲染 | 标题、topbar、sidebar、主区齐全，静态资源加载，**控制台零错误** |
| 数据隔离 | 干净环境启动显示「还没有配置数据库连接」，不读开发时的配置 |

## 打包配置要点（`package.json` 的 `build` 字段）

```json
{
  "main": "desktop/main.cjs",
  "build": {
    "appId": "com.dbshell.app",
    "productName": "DBShell",
    "asar": false,
    "files": ["desktop/**/*", "server/**/*", "dist/**/*", "package.json"],
    "win": { "target": ["nsis"] }
  }
}
```

- **`asar: false` 是有意为之**：服务端是 ESM，桌面壳用动态 `import()` 加载它；
  asar 内的 ESM import 依赖 Electron 的 fs 补丁，行为不稳。关掉 asar 后文件是普通目录，
  `import()` 一定成功。代价只是安装目录里文件多了一些（builder 会打警告，属预期）。
- **前端依赖已挪到 `devDependencies`**：`react` / `codemirror` 等被 Vite 打进 `dist/`，
  不需要进安装包；只有服务端运行时依赖（`express` `mysql2` `pg` `ssh2`）留在 `dependencies`。
- **数据目录**：桌面版默认用 Electron 的 `userData/dbshell-data`，
  卸载不会丢连接配置；仍可用 `DBSHELL_DATA` 覆盖（做成绿色便携版）。

## 自动更新

主进程 `desktop/updater.cjs` 负责检查/下载/安装，纯逻辑在 `desktop/update-core.cjs`；
渲染进程只有 `UpdateDialog.tsx` 一个弹窗，通过 preload 暴露的 `window.dbshell.updates` 通信。

流程：启动约 2.5 秒后静默拉 `latest.json` → 版本比较 → 有新版本推给界面弹窗 →
用户点「立即更新」→ 下载到 `%TEMP%\dbshell-update\<版本>\` → 校验 sha256 →
`spawn(安装包, ['/S','--updated','--force-run'])` → 退出 → NSIS 静默覆盖安装 → 自动启动新版。

几个关键约定（改之前先看 `app-builder-lib/templates/nsis` 里的宏）：

- `/S` 静默、`--updated` 升级模式（等旧进程退出、保留用户数据）、`--force-run` 装完自动启动。
- 安装目录不用传 `/D=`：静默安装会从注册表 `InstallLocation` 取上次的安装位置。
- 开发模式下 `app.getVersion()` 返回的是 Electron 版本，所以 `desktop/updater.cjs`
  在未打包时改读 `package.json` 的版本。

测试用环境变量：

| 变量 | 作用 |
| --- | --- |
| `DBSHELL_UPDATE_URL` | 覆盖更新源（优先级最高） |
| `DBSHELL_UPDATE_DRY_RUN=1` | 只走流程，不真的拉起安装程序 |
| `DBSHELL_UPDATE_ALLOW_DEV=1` | 开发模式下允许点安装（配合 DRY_RUN） |

## 运行时的几个细节

- 服务端口传 `0`（系统随机分配），避免和开发时的 3001 冲突，也不受用户机器端口占用影响。
- `DBSHELL_NO_OPEN=1`，桌面版不会额外去开系统浏览器。
- 窗口内 `nodeIntegration: false` + `contextIsolation: true`，界面完全跑在本地 HTTP 服务上。
- 外部链接走 `shell.openExternal`，不在应用内打开。
- 关窗口时 `serverHandle.close()` 回收连接池与 SSH 隧道。

## 排查

打包后的应用没有控制台。想看启动日志（命令行启动时）：

```bash
set DBSHELL_DESKTOP_LOG=1
release\win-unpacked\DBShell.exe
```

会打印：

```
[dbshell] boot 开始
[dbshell] 导入服务端 …\resources\app\server\app.js
[dbshell] 服务端模块已加载，开始监听
[dbshell] 内置服务已就绪 http://127.0.0.1:xxxxx · 数据目录 …\dbshell-data
```

### 命令行调试时 `require('electron')` 返回 undefined

检查环境里是否有 **`ELECTRON_RUN_AS_NODE=1`**。它会让 Electron 以纯 Node 模式运行，
于是 `require('electron')` 退化成「可执行文件路径字符串」，`app` 就是 `undefined`，
报错形如 `Cannot read properties of undefined (reading 'whenReady')`。

```powershell
Remove-Item env:ELECTRON_RUN_AS_NODE
```

打包产物不受这个变量影响，只在命令行调试 Electron 时会踩到。

### 便携版 exe 消失 / `Access is denied`

`portable` target 生成的是**自解压单文件 exe**，特征上很像打包器，
部分环境的 Windows Defender 会直接隔离它（构建完几秒内文件消失，删除记录也可能查不到）。

这不是打包配置错误。三种应对：

1. 用安装包（`nsis`）——本机实测不受影响；
2. 给 `release` 目录加 Defender 排除（需要管理员）：
   `Add-MpPreference -ExclusionPath "D:\tool\数据库\release"`；
3. 交付时把便携版连同说明一起给，由使用者自己放行。

## 已知限制

- 只配了 `win x64`。要出 macOS / Linux 包需要对应平台或 CI，在 `build` 里加 `mac` / `linux` 段。
- **没有代码签名**：Windows SmartScreen 会提示「未知发布者」，需要点「更多信息 → 仍要运行」。
- **没有自定义图标**：现在用的是 Electron 默认图标。放一个 `desktop/icon.ico`（256×256），
  并在 `build.win` 里加 `"icon": "desktop/icon.ico"` 即可。
- 安装包 117 MB，主要是 Electron 运行时（Chromium + Node）。想更小可以试
  `electron-builder` 的 `--dir` + 外部 7z 分包，或者换 Tauri（但服务端是 Node，要重写）。