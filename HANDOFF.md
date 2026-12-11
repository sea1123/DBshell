# DBShell 会话交接摘要

- 日期：2026-12-11
- 当前版本：**0.5.0**（已打包）
- 工作目录：`D:\tool\数据库`
- 技术栈：Electron 22（Chromium 108）+ React 19 + Vite + Node/Express；MySQL / PostgreSQL
- 本地验证环境：MySQL 8.0.40 @ 127.0.0.1:3306（root），测试库 `cloud` / `studywords`

## 当前状态

- 新增**自动更新**：启动时检查 Gitee 上的 `latest.json`，有新版弹窗让用户选「立即更新 / 稍后 / 跳过此版本」
- 新增**帮助菜单「获取最新版本安装包」**：只把最新版安装包下载到系统「下载」目录，不安装（本次改动，未发版）
- 新增**「生成更新清单.bat」**：双击走向导生成 `release/latest.json`，自动算 sha256/大小、自动认 Gitee 仓库（本次改动，未发版）
- 新增**「发布更新.bat」图形工具**（`tools/publisher/`）：选包 → 写说明 → 传 Release + 更新 latest.json → 自动检测（本次改动，未发版，不进安装包）
- 新增**发布工具轻量版启动器**：`release/publisher/DBShell发布工具-0.4.4-轻量版.exe`（约 52 KB，需本机 Node）；
  Electron 版（65 MB）只保留源码，需要时 `npm run dist:publisher` 重新打包（本次改动，未发版，不进安装包）
- 新增**表头列注释**：列名 / 类型 / 中文注释三行显示
- 新增**新建连接类型选择页**：先选 MySQL / PostgreSQL（驱动图标 + 默认端口），再填连接信息；
  编辑连接仍直达表单（本次改动，未发版）
- 新增**多数据库支持**：MySQL / MariaDB / TiDB / PostgreSQL / SQL Server / Oracle /
  SQLite / 达梦 DM8（达梦驱动由用户自装）；新增设置 → 数据库驱动页；
  SQL Server / Oracle / SQLite / 达梦已支持数据编辑、建表改表、单表导出、索引设计、整库导出，
  以及（SQLite 除外）诊断与用户管理（本次改动，未发版）
- 安装包产物：`release/DBShell-0.5.0-setup.exe`（82,203,330 字节）+ `.blockmap`
- 版本号已同步：`package.json` / `package-lock.json` = 0.5.0；关于弹窗兜底文案 = 0.5.0
- 更新源已接真实仓库：`https://gitee.com/shallowdream301/dbshell/raw/master/release/latest.json`
  （0.4.1 / 0.4.2 已发布；0.4.3 未发布，直接打成 0.4.4）
- **本机 `D:\DBSHELL` 现装 0.4.1**
  （历史：原 0.3.1 → 验证静默升级到 0.4.0 → 再到 0.4.1；要回旧版装
  `release/DBShell-0.3.1-setup.exe`，不想留就运行 `D:\DBSHELL\Uninstall DBShell.exe`）
- 更新逻辑有单元测试 + 浏览器 UI 自检 + 真 Electron 端到端自检 + 静默检查回归四套
- **macOS 版**：代码/打包配置已就绪（`npm run dist:mac`，dmg+zip、x64/arm64、ad-hoc 签名），
  但 Windows 上 electron-builder 禁止构建 mac 目标，**mac 安装包还没实际产出**，需在 Mac 上跑一次；
  详见「本次改动（七）」和 [docs/mac打包说明.md](docs/mac打包说明.md)
- **GitHub Actions 打 mac 包**：`.github/workflows/build-mac.yml` 已就绪（手动触发 / `v*` 标签），
  代码推上 GitHub 就能出 dmg；本地已 `git init` 并提交，等着 push（见「本次改动（八）」）

## 本次改动（0.4.2 之上，未发版）：帮助菜单「获取最新版本安装包」

需求：帮助菜单里加一个按钮，自动把最新版安装包下载到本机「下载」目录（只存文件，不升级）。
下载目录里的文件可直接拷到别的电脑装，也可以留档。

- 菜单：`desktop/main.cjs` 帮助菜单在「检查更新…」下面新增「获取最新版本安装包」，点击派发
  `download-installer` 给渲染进程；「关于 DBShell」前面加了一条分隔线。
- 主进程：`desktop/updater.cjs` 新增 `saveInstaller()`：
  - 每次都重新拉 `latest.json`（**不比对版本**，永远下清单里那一版；已是最新版也能拿安装包）；
  - 落点 = `app.getPath('downloads')`，可用环境变量 `DBSHELL_DOWNLOAD_DIR` 覆盖（测试/自动化用）；
  - 下载目录里已有同版本、sha256（或大小）对得上的文件就复用，不重复下 76 MB；
    校验不过的同名文件**不覆盖**，另存为 `DBShell-<版本>-setup (2).exe`（`core.uniqueFilePath`）；
  - 只写文件，不安装、不退出进程；失败会删掉 `.part`。
- 共用下载器：`downloadInstallerTo(dir, manifest, onProgress)`，常规更新下载与「获取安装包」都走它，
  避免两份流式下载 + sha256 校验代码各改各的。
- IPC / preload：`dbshell:update:save-installer`、`dbshell:update:show-saved`
  （`shell.showItemInFolder` 定位刚保存的包；文件被删了就退而打开下载目录）。
- 前端：`UpdateState` 增加 `mode: 'install' | 'save'` 与 `saveDir` / `savedPath` / `savedSize` / `reused`；
  `UpdateDialog` 按 mode 换标题与按钮——保存模式完成后显示完整路径 + 「打开所在文件夹」，
  没有「立即安装」按钮，下载中也不允许误关；`App.tsx` 接住 `download-installer`；新增 `.update-path` 样式。
- 文档：`docs/发版与自动更新.md` 加了「帮助菜单里的两个入口」对照表 + `DBSHELL_DOWNLOAD_DIR` 用法。

## 本次改动（二，未发版）：生成 latest.json 的工具

需求：每次发版都要生成 `latest.json`（sha256、大小、地址…），以前每次都让 AI 手工算/写，很麻烦。

- 新入口：仓库根目录 **`生成更新清单.bat`**，双击进向导（`chcp 65001` + 暂停，风格同 `启动.bat`）。
- `scripts/publish-update.mjs` 重写为「纯函数 + CLI」两层：
  - 纯函数导出给单测：`parseRepo` / `repoFromPackage` / `splitNotes` /
    `versionFromInstallerName` / `pickNewestInstaller` / `buildManifest`；
  - 向导（`--interactive`，没有 TTY 时也可靠）：问「更新说明（一行一条）」「重要更新」「附件是否已传」；
  - 自动识别：Gitee 仓库从 `package.json` 的 `dbshellUpdate.feedUrl` / `homepage` 里认；
    版本号读 `package.json`，对应安装包不存在时改用 `release/` 里最新的包并纠正版本号（会提示）；
    显式 `--exe` 找不到就报错，不会偷偷换包；
  - `--tag vX` 走 Gitee API 取附件真实地址，失败只警告并退回按规则拼的 URL（不再中断）；
  - 默认输出 `release/latest.json`（原来是 `update/`，跟实际仓库路径不一致，已纠正）；
  - 其它参数照旧：`--notes` / `--mandatory` / `--version` / `--exe` / `--gitee` / `--out` /
    `--base-url`（本地自测）/ `--print` / `--open`。
- 交互实现踩坑：`readline/promises` 的 `question()` 在**管道输入**时会丢后续行并静默退出
  （node 事件循环空了直接 exit 0，连文件都不生成）。改成自己监听 `line` 事件入队列再取答案，
  终端手打和 `printf ... | node ...` 都正常——`scripts/test-publish-update.mjs` 依赖这点。
- 新测试 `scripts/test-publish-update.mjs`（20 项）：纯函数 15 项 + 真跑 CLI 5 项
  （`--base-url` 生成并校验 sha256/size/url、只给 `--notes` 时自动认仓库拼地址、`--exe` 不存在时退出码非 0）。
- 文档：`docs/发版与自动更新.md` 第 4 节改成「双击 bat 为主 + 命令行 + 参数速查」，
  顺手把过时的 `update/latest.json` 全部纠正成 `release/latest.json`；README、AGENTS.md 同步。

## 本次改动（三，未发版）：发布更新工具（tools/publisher，不进安装包）

需求：每次发版都要手动生成 latest.json、传附件、改仓库文件、再验证能不能查到，太零碎；
要一个能选包、自动读信息、写说明、点一下上传并自动检测的简单程序。

- 入口：根目录 **`发布更新.bat`**（或 `npm run publisher`）→ 启动本地网页 `http://127.0.0.1:<随机端口>`，
  自动开浏览器；只监听 127.0.0.1。
- 页面流程：选安装包（调 Windows 文件选择框）→ 自动显示版本/大小/sha256/线上版本 →
  写更新说明（一行一条）→ 右侧实时预览 latest.json、可「保存到本地」→ 点「上传并发布」→
  五步进度 + 日志 + 检测明细；发布成功后本地 `release/latest.json` 也会同步成新内容。
- 后端 `tools/publisher/`：
  - `server.mjs`：`node:http` 服务 + 接口 + 发布任务（任务状态轮询；任务只留最近 20 个）；
    `/api/pick-file` 用 PowerShell `OpenFileDialog` 拿真实路径（不是把 76 MB 传进本地服务）；
  - `publish-core.mjs`：五步编排（本地信息 → Release → 附件 → latest.json → 检测），
    gitee/verify 都可注入，单测用假 Gitee 跑真代码；
  - `gitee.mjs`：Release 查/建、附件删/传（`fs.openAsBlob` + FormData 流式上传）、contents 读写；
    token 放 query 参数，日志与报错里一律打码；
  - `verify.mjs`：检测脚本（清单重试绕 CDN、版本/size/sha、下载地址 HEAD 探测、可选整包 sha），
    也能单独命令行跑；
  - `lib.mjs`：配置合并（config.local.json > 环境变量 > package.json feedUrl 推导）、sha256、格式化。
- 配置：复制 `config.example.json` 为 `config.local.json` 填 token（已加进 `.gitignore`）；
  owner/repo/branch/feedPath 不填就自动从 package.json 的 feedUrl 认；测试可用 `PUBLISHER_CONFIG`
  指到临时配置。
- 安全：页面拿不到 token（`/api/config` 只回 `tokenConfigured`），日志脱敏。
- 打包排除：`build.files` 加 `!tools/**`（`tools/` 本来就不在白名单里）。

## 本次改动（四，未发版）：关于页精简

需求：版本信息只显示程序版本，设置页里不要再显示「更新源」。

- 设置 → 关于：只保留「版本」一行（值仍是程序版本）；删掉 Electron / Chromium / Node 三行；
  删掉「更新源」输入框和下面那两句说明。「自动检查更新」开关、「检查更新」按钮保留。
- 原生「帮助 → 关于 DBShell」对话框：同样只显示程序版本 + 简介 + 兼容说明，去掉了
  `process.versions` 那三行。
- 后端能力都保留（`dbshell:settings:versions` 仍返回运行时版本；`update.json` 的 `feedUrl`
  仍能手工改、`DBSHELL_UPDATE_URL` 仍可覆盖），只是设置页不再给入口。
- `web/src/components/SettingsDialog.tsx` 删掉了 `feedDraft` 状态和 feedUrl 保存逻辑。
- 测试：`scripts/verify-update-ui.mjs` 第 11 组新增三条断言——关于页只显示程序版本、
  没有 Electron/Chromium/Node、没有更新源输入框。

## 本次改动（五，未发版）：发布工具打包成单文件 exe

需求：发布工具（`tools/publisher`）要能双击直接用，不装 Node、不开黑窗口。

- 产物（Electron 版，可选）：`npm run dist:publisher` → `release/publisher/DBShell发布工具-<版本>.exe`
  （单文件 portable，约 68 MB；**当前仓库只保留轻量版，Electron 版产物已删，可随时重新打包**）
- 实现：`tools/publisher/electron-main.cjs` 起本机服务 + 开 Electron 窗口显示页面；
  不弹浏览器、不闪控制台窗口；只保留「编辑 / 视图」两个菜单（保证输入框复制粘贴快捷键）。
- 配置：portable 版第一次启动会在 **exe 旁边**生成 `publisher-config.local.json` 模板
  （读 `PORTABLE_EXECUTABLE_DIR`；目录不可写才退到 `%APPDATA%\DBShell发布工具\`）。
  窗口里 Token 未配置时会直接显示这个路径。改完保存刷新页面即可，不用重启。
- 兼容性坑（都踩过）：
  - Electron 22 内置 **Node 16**：不能从 asar 里 `import()` ESM → 发布工具也用 `asar: false`；
  - Node 16 没有 `node:readline/promises` → 把纯逻辑抽到 `tools/publisher/manifest.mjs`，
    `scripts/publish-update.mjs` 改为从它 re-export，打包时不再包含脚本；
  - Node 16 没有全局 `fetch/FormData/Blob` → 新增零依赖 `tools/publisher/http.mjs`
    （node:http/https + 自动重定向 + 流式读），`gitee.mjs` / `verify.mjs` / `server.mjs`
    全部改用它；上传改成手写 multipart 流式上传，不把 76 MB 读进内存。
- 验证：`node scripts/verify-publisher-exe.mjs`（18 项）真的启动 portable exe，
  用 CDP 驱动它自己的窗口跑完选包 → 写说明 → 发布 → 检测；假 Gitee、临时配置，不联网。
- 打包排除：DBShell 主安装包仍然不含 `tools/`（`build.files` 白名单）。

### 追加：轻量版启动器（约 48 KB）

觉得 Electron 版 65 MB 太大，所以又做了一个轻量版：

- 产物：`release/publisher/DBShell发布工具-0.4.3-轻量版.exe`（48,640 字节）
  ← `npm run dist:publisher:light`（`scripts/build-publisher-launcher.mjs`）
- 原理：`tools/publisher/launcher.cs` 用 Windows 自带的 .NET Framework `csc.exe` 编译（不用装 SDK）；
  内嵌一个约 31 KB 的 zip（`package.json` + `tools/publisher` 的 10 个文件），启动时解到
  `%LOCALAPPDATA%\DBShell发布工具\app`，在 PATH/常见目录里找 `node.exe`，后台启动
  `server.mjs --no-open --allow-shutdown --url-file ...`，读到地址后用默认浏览器打开。
- 配置：`%LOCALAPPDATA%\DBShell发布工具\publisher-config.local.json`（首次自动生成模板）；
  测试可用 `PUBLISHER_LAUNCHER_DIR` / `PUBLISHER_CONFIG` 覆盖。
- 服务端新增：`--url-file` 写地址；`POST /api/shutdown`（只在 `--allow-shutdown` 或
  `PUBLISHER_ALLOW_SHUTDOWN=1` 时开放）；页面右下角「关闭工具」（只有轻量版显示）。
- 细节：图标用 `tools/publisher/launcher.ico`（7.7 KB）；直接用 `desktop/icon.ico` 会多 372 KB。
  内嵌文件是**打包快照**，改完发布工具要重新跑 `npm run dist:publisher:light`。
- 验证：`node scripts/verify-publisher-launcher.mjs`（16 项）——真启动 exe、等地址、
  访问页面、调关闭接口、验证首次生成配置模板、页面保存 Token；仍需要 Node 20+，没有会弹提示；
  Electron 版保留，做零依赖备选。

### 追加修复（实际使用时发现的两个问题）

1. **「浏览…」看起来没反应**：文件选择框其实弹出来了，但没有 owner 窗口，被浏览器压在后面。
   现在用一个 1×1、置顶、屏幕外的隐形窗体当 owner（`ShowDialog($owner)`），对话框会到前台；
   页面同时提示「没看到就粘贴路径按回车」，路径输入框支持回车读取。
2. **Token 显示已配置但其实是模板占位**：模板里那句「在这里填…」被当成真 token。
   现在 `normalizeToken()` 会把占位文字判为空（兼容已经生成的旧模板），
   `config.example.json` 的 token 也改成空字符串 + `_说明`。改成空之后页面会显示
   「Token 未配置」和实际配置文件路径。
3. 文件选择框默认目录改成：exe 所在目录 → 仓库 `release/` → 用户「下载」
   （`PUBLISHER_INITIAL_DIR` 可覆盖），不会再指向不存在的解压目录。
4. **页面直接填 Token**：Token 未配置时标题下会出现密码输入框，
   `POST /api/config/token` 只写本机配置文件、不记日志、不把 token 回传给页面；
   占位文字会被 400 拒绝。这样不用把令牌贴到聊天里，也不用手动改 JSON。
   （启动器测试覆盖：未配置 → 占位被拒 → 保存成功 → 配置变已配置 → 文件里确实有 token）
5. **双击新版 exe 后页面还是旧的（看不到 Token 输入框）**：启动器会复用 `last-url.txt` 里
   还活着的旧服务，而旧服务的页面/代码是上一版解压出来的，于是新功能像没生效。
   现在启动器和页面用构建指纹对暗号：`/api/health` 返回 `build`（打包时按内嵌文件内容算的
   12 位哈希，`build-publisher-launcher.mjs` 生成 `BuildInfo.cs` 并通过 `PUBLISHER_APP_BUILD`
   传给服务），启动器发现不一致就先停掉旧 node（只杀 `node` 进程）、重新解压再启动；
   同一版本再双击只打开现有页面。正在发布（`busy=true`）时不硬重启，只弹提示等这次发布完。
   顺手补了「已配置后右上角 更换 Token」，右侧说明也改成「Token 只写本机配置文件」。
   测试：`verify-publisher-launcher.mjs` 第 4 组（旧服务自动重启 / 同版本不重启），
   `verify-publisher-ui.mjs` 第 6、7 组（未配置出现输入框、保存写盘、可更换）。

### 自动更新弹窗的两个体验问题

1. **弹窗出现慢**：原来 `boot()` 要等 `win.loadURL()` 完成才 `scheduleAutoCheck()`，再等
   2.5 秒才发请求，启动后经常 4 秒以上才弹。现在窗口创建后先 `attach` + `scheduleAutoCheck(300)`
   再 `await loadURL`；检查结果先存进更新器，页面挂载时 `getState()` 直接拿到（事件早于挂载也不丢）。
   `verify-update-electron.mjs` 实测：从进程启动到弹窗约 1.4 秒（假更新源）。
2. **误点弹窗外面就消失**：`UpdateDialog` 传给 `Modal` 的 `closeOnOverlay` 原来是 `closable`，
   点到遮罩会把提示关掉。现在固定为 `false`，只能点右上角 × 或「关闭 / 稍后」。
   测试：`verify-update-ui.mjs` 第 2 组、`verify-update-electron.mjs` 各加一条「误点遮罩不关」。

### 「获取最新安装包」：先确认再下载，下载中可取消

以前菜单点一下就立刻下 70 MB，而且中途停不下来。现在：

1. 菜单只调 `prepareSave()`（主进程新状态 `phase: 'confirm'`，不联网），弹窗显示保存目录和
   「取消 / 确认下载」；点「确认下载」才调 `saveInstaller()`。
2. 下载中右上角 × 和底部「取消下载」都走 `cancel` IPC：`updater.cjs` 里 abort 掉底层 HTTP 请求
   （`requestStream` 新增 `onRequest`），`downloadInstallerTo` 删掉 `.part` 并让状态回 `idle`；
   迟到的进度事件不会再弹回来。只对 save 模式生效，常规更新下载仍然不允许误取消。
3. 测试：`verify-update-ui.mjs` 第 9 / 9.1 组；`verify-update-electron.mjs` 新增「确认后才下」
   与「下载中点 × 取消、不留半截文件」断言（假更新源放慢到每 64KB 25ms，留出点 × 的窗口）。

6. **发布工具「浏览…」选中文路径变乱码**：PowerShell 的标准输出是本地代码页（中文系统 GBK），
   Node 按 UTF-8 读会把 `D:\tool\数据库\...` 读成 `D:\tool\���\...`，页面报「文件不存在」。
   现在 PowerShell 回传 UTF-8 的 Base64，`decodePickedPath()` 在 Node 里解码；
   测试 `scripts/test-publisher-pick-path.mjs`（4 项，真跑一次 PowerShell），
   接口实测返回 `D:\tool\数据库\release\DBShell-0.4.4-setup.exe`。
   重新打包了轻量版 `release/publisher/DBShell发布工具-0.4.4-轻量版.exe`；
   旧的 0.4.3 轻量版 exe 已删（旧启动器会把正在跑的新服务换回旧代码）。

### 表视图过滤栏（只填 WHERE 后面的条件）

- 数据页在「数据 / 结构」这一行下面多一行：`WHERE [输入框] [查询] [清除]`（`.table-filter-bar`）。
- 条件只取 WHERE 后面的部分（自动去掉用户顺手写的 `WHERE` 前缀）；`buildPreviewSql()` 新增 `filter`
  参数，条件插在 `LIMIT` 之前，MySQL / PostgreSQL 都适用。
- 回车或点「查询」执行；表标签的查询继续 `skipHistory`，不写 SQL 历史。
- 条件报错时**不替换当前数据**：错误显示在表格右下角的浮层（`.filter-error-dock`，可点 × 关），
  修好再查即可；标签栏的刷新按钮也会带上过滤条件。
- 条件里不允许写分号（避免被拼成多语句），直接在浮层里提示。
- 测试：新增 `scripts/verify-table-filter.mjs`（过滤栏位置、正常过滤、报错保留数据 + 浮层、
  清除恢复、不写历史）。
- 注意：表标签的 `QueryTab` 新增 `driver` / `filter` / `filterError` 三个字段。

### 0.4.4 收尾（界面三处 + 版本号）

1. 诊断 → binlog 未开启：去掉「为什么不能做成开关」说明框（`.binlog-why` 连同样式删除）；
   后端 `binlogInfo()` 多查 `basedir` / `version`，用 `guessConfigFile()` 拼出完整路径
   （远程：`basedir\my.ini`；本机：先找 basedir 下的文件，再找 Windows 安装器默认的
   `C:\ProgramData\MySQL\MySQL Server X.Y\my.ini`），提示和「复制配置片段」注释都用这个完整路径。
   测试：`scripts/test-binlog-config-path.mjs`（6 项）。
2. 「查询成功，没有返回任何行」去掉灰色的表格图标，只留文字。
3. 欢迎页数据库图标去掉灰色圆角外框（`.placeholder-mark` 不再有 border / 背景）。
4. 版本号 → 0.4.4（`package.json` / `package-lock.json` / AGENTS.md / README / 设置页兜底文案）。
5. 测试：新增 `scripts/verify-ui-tweaks.mjs`（欢迎页图标样式、空结果无图标、伪造 binlog 响应下
   显示完整路径且没有解释框）。

## 本次改动（六，未发版）：关于挪到帮助菜单 + 修复缩放快捷键

需求：设置里的「关于」搬到 **帮助 → 关于 DBShell**（设置里删掉）；视图菜单的「放大」按
Ctrl++ 没反应。改完先**不打包**，等用户的打包指令。

- 新增 `web/src/components/AboutDialog.tsx`：渲染进程弹窗，内容 = 原设置页「关于」的版本号 +
  自动检查更新开关 + 检查更新按钮，另加一行「兼容 Windows 7 / 8.1 / Server 2012 R2 及以上」
  （原生 dialog 里本来就有）。原生 `dialog.showMessageBox` 放不下开关和按钮，所以改成界面弹窗。
- 菜单：帮助 → 关于 DBShell 改成 `sendMenuAction(win, 'about')`；`App.tsx` 接住 `about` 打开弹窗。
- 设置：`SettingsDialog.tsx` 删掉「关于」分类及版本/自动检查/检查更新相关状态，只剩数据存储 +
  两个「待接入」占位；preload 接口类型抽到 `web/src/desktop-api.ts`，设置和关于共用。
- 样式：`.settings-about` / `.settings-logo` 换成 `.about-dialog` / `.about-logo` / `.about-sub` /
  `.about-kv` / `.about-compat`（`.settings-kv` 数据存储页还在用，保留）。
- 缩放：新增 `desktop/zoom.cjs`，不再用 `role: 'zoomIn'`
  （role 的默认加速度是 `CommandOrControl+Plus`，只认小键盘 +；普通键盘 Ctrl+= 在 Windows 上匹配不上，
  这就是「按了没反应」的原因）。现在用 `before-input-event` 自己判断物理键：
  Ctrl+= / Ctrl+Shift+= / 小键盘 + 放大，Ctrl+- 缩小，Ctrl+0 实际大小；档位 0.5–3，两端夹紧。
  菜单项用 `registerAccelerator: false`——快捷键照常显示，但点击和键盘走同一份逻辑，不会按一次放大两档。
- 测试：`scripts/verify-update-ui.mjs` 第 11 组改成「设置里没有关于 + 帮助关于弹窗」；
  `scripts/ui-smoke.mjs` 同步；新增 `scripts/verify-zoom-shortcuts.cjs`（真 Electron 发按键，
  看 `zoomFactor` 是否按档位变化）。命令：
  `env -u ELECTRON_RUN_AS_NODE npx electron scripts/verify-zoom-shortcuts.cjs`
  （本机 shell 带 `ELECTRON_RUN_AS_NODE=1`，不 unset 会当普通 Node 跑，报 `app` undefined）。
- 本次**没有打包**：`dist/` 已重新构建（`index-C9U1HKB7.js` / `index-CCUKn2dK.css`），
  安装包仍是 0.4.4 的旧产物，等用户指令再 `npm run dist:win`。

## 本次改动（七，未发版）：macOS 版支持

需求：做一个 macOS 安装包。

**硬限制（先看这里）**：electron-builder 不允许在 Windows 上构建 mac 目标——
`node_modules/app-builder-lib/out/packager.js` 里判断
`platform === MAC && process.platform === WINDOWS` 就直接抛
`Build for macOS is supported only on macOS`。本机（Windows）实际跑过
`npx electron-builder --mac dir`，确认配置能正常加载、只是平台不让构建。
所以 **dmg / zip 必须在一台 Mac 上执行 `npm run dist:mac` 才会产出**；本次只把 Mac 支持全部做好，
没有产出 mac 安装包，也没有 Mac 实机验证。

- 打包配置：`package.json` 加 `dist:mac` / `dist:mac:dir` 两个脚本；`build.mac` 出 `dmg` + `zip`、
  `x64` + `arm64`、`artifactName` 带架构、`minimumSystemVersion: 10.15.0`、分类为开发者工具；
  默认 **ad-hoc 签名**（`identity: "-"` + `hardenedRuntime: false`），自己用不需要 Apple 开发者账号；
  有 Developer ID 时改这两个字段并配 `CSC_*` / `APPLE_*` 环境变量（见文档）。
- 图标：新增 `scripts/make-icns.py`（Pillow 生成 PNG 压缩 icns，11 档含 1024），产物 `desktop/icon.icns`。
- 数据目录：`installDataDir()` 只在 `win32` 返回 exe 旁的 `DBdata`；mac 走
  `~/Library/Application Support/DBShell/dbshell-data`（`app.getPath('userData')` / `legacyDataDir()`）。
- 菜单：darwin 增加标准应用菜单（关于 / 服务 / 隐藏 / 退出），文件菜单去掉「退出」；
  帮助菜单在 mac 上不显示「检查更新… / 获取最新版本安装包」。
- 自动更新：`desktop/updater.cjs` 加 `SUPPORTED = process.platform === 'win32'`，
  state / snapshot / getConfig 都带 `supported`；非 Windows 不调度自动检查，
  check / download / install / prepareSave / saveInstaller 直接返回当前状态。
  `UpdateConfig` 加 `supported`；关于弹窗在 macOS 上只显示版本 + 兼容系统 +
  一行「自动更新（检查 / 下载 / 安装）目前只在 Windows 版提供」。
- 文档：新增 [docs/mac打包说明.md](docs/mac打包说明.md)（在 Mac 上三步打包、Gatekeeper、
  正式签名/公证、排错）；README 加「macOS 版」一节；AGENTS 加命令和平台差异。
- 一键打包：根目录新增 **`打包mac版.command`**（双击运行）：检查 Node ≥ 20.19 → 问是否用
  npmmirror → `npm ci` → `npm run dist:mac` → 按芯片提示该装哪个 dmg → 打开 `release`；
  日志写 `build-mac.log`，出错会提示把日志发回来；没有权限时 `chmod +x` 或 `bash 打包mac版.command`。
- 源码包：新增 `scripts/pack-mac-source.py`，生成 `release/DBShell-<版本>-mac-source.zip`
  （套一层同名文件夹、排除 `node_modules`/`release`/`shots`/`dist`/`*.bat`，`.command` 在 zip 里带 755；
  137 个文件，约 760 KB）。**改动 Mac 相关文件后记得重新跑一次**。
- 验证：`npx tsc --noEmit`、`npm run build`、`node scripts/verify-update-ui.mjs`（62 项，
  假桥补了 `supported: true`）、`verify-update-electron.mjs`（Windows 端到端不受影响）全过。
  **未验证**：mac 源码首次在 Mac 上构建、dmg 安装、Gatekeeper 首次打开、Apple 芯片实际启动。
- 移交：把 `release/DBShell-0.4.4-mac-source.zip` 拷到 Mac，解压后双击 `打包mac版.command`
  （或手动 `npm ci && npm run dist:mac`）。

## 本次改动（八，未发版）：GitHub Actions 打 mac 包（可选路线）

用户确认能访问 GitHub，所以补一条 CI 路线（本地 Windows 仍然打不了 mac 包）。

- 新增 `.github/workflows/build-mac.yml`：`workflow_dispatch` + `v*` 标签触发；
  `runs-on: macos-15`（Apple Silicon）、Node 22、`npm ci`、`npm run dist:mac`
  （项目配置本身出 x64 + arm64、dmg + zip）、上传 `release/*.dmg` / `*.zip`；
  `CSC_IDENTITY_AUTO_DISCOVERY=false`（走 ad-hoc，不需要证书）。
- 新增 [docs/GitHub-Actions打包mac.md](docs/GitHub-Actions打包mac.md)：建仓库 → push →
  Actions 手动运行 → 下载 Artifacts；含计费说明（私有仓库 2000 分钟/月、macOS ×10 ≈ 200 分钟、
  通常要绑支付方式；公开仓库免费）和签名 secrets 做法。
- 新增 `.gitattributes`：`.command` / `.sh` 固定 LF、`.bat` 固定 CRLF、图片/图标当二进制，
  避免 Windows 提交后脚本在 mac 上跑不了。
- `.gitignore` 补 `nohup.out`。
- 本地已 `git init`（分支 `main`）并提交一次，用户只需在 GitHub 建空仓库后
  `git remote add origin ...` + `git push -u origin main`（或 GitHub Desktop → Publish）。
- 注意：Gitee Go 不能替代 macOS 构建；CI 出的包同样是 ad-hoc 签名，首次打开要右键/`xattr`。
- 验证：workflow YAML 用 js-yaml 解析通过；`.gitignore` 检查过不会提交 `node_modules`/`release`/
  `dist`/`shots`/`*.log`/`nohup.out`。**未验证**：真正在 GitHub 上跑（本机无法触发 Actions）。

## 本次改动（九，未发版）：新建连接先选数据库类型

需求：参考 DBeaver，新建连接时先弹出数据库类型选择界面，选好类型再填连接信息。

- 新增 `web/src/components/DriverLogo.tsx`：MySQL / PostgreSQL 品牌图标（simple-icons，CC0；
  路径内联，品牌色 `#4479a1` / `#4169e1`）；没有配置图标的驱动退回通用数据库图标。
- `ConnectionDialog.tsx`：新建连接分两步（`step: 'driver' | 'form'`）。
  第 1 步是类型卡片（图标 + 名称 + 说明 + 默认端口，点一下进第 2 步）；
  第 2 步沿用原来的表单，底部多一个「上一步」，只在新建时显示。
  编辑连接直接从表单开始，不经过类型页。
- 选类型仍走原来的 `changeDriver()`：端口 / 用户名只在当前值还是已知默认值（3306 / 5432、
  root / postgres）时跟着切，用户手改过的不覆盖；表单里的「数据库类型」下拉保留，可随时改。
- 样式：`styles.css` 末尾「新建连接：选择数据库类型」一节（`.driver-grid` / `.driver-card` /
  `.driver-card-icon` / `.driver-picker-tip`，宽度 ≤640px 时变一列）。
- 测试：新增 `scripts/verify-connection-picker.mjs`（26 项）：类型页内容、两张卡片的图标和默认端口、
  MySQL / PostgreSQL 表单默认值、「上一步」、表单内切类型、编辑连接不经过类型页、控制台无报错；
  截图 `shots/verify-20-connection-picker.png` ~ `verify-23-connection-edit.png`。
  编辑态用临时连接（脚本开始/结束都会清掉），不会动用户的真实连接。
- 验证：`npx tsc --noEmit`、`npm run build`、`node scripts/verify-connection-picker.mjs` 全过。
- 未发版：版本号仍是 0.4.4，安装包未重新打。

## 本次改动（十，未发版）：多数据库支持（第一批）

需求：参考 DBeaver，新增多个数据库的连接；先弄清 DBeaver 怎么兼容很多数据库、达梦怎么接。
调研结论单独写在 [docs/多数据库支持调研.md](docs/多数据库支持调研.md)：DBeaver 是 Eclipse/Java + JDBC，
每个库一个 `ext.*` 插件，没有专属插件的库走 generic JDBC；达梦是自定义 JDBC 驱动（CSDN 教程同一做法）。

本批落地 8 个类型（4 个协议家族 + 2 个别名）：

| 类型 | 驱动实现 | 能力（本次改动（十一）之后） | 说明 |
| --- | --- | --- | --- |
| MySQL | `mysql2`（原有） | 全部 | 标签改为 `MySQL` |
| MariaDB | 复用 `mysql.js` | 全部 | 端口 3306，不复制驱动代码 |
| TiDB | 复用 `mysql.js` | 全部 | 端口 4000，MySQL 协议兼容 |
| PostgreSQL | `pg`（原有） | 全部（无 binlog） | 不变 |
| SQL Server | `mssql@10.0.4`（tedious，纯 JS） | query / browse / edit / ddl / export | 已用 SQL Server 2025 Express 实测 |
| Oracle | `oracledb@6.10.0`（thin，不需要 Client） | query / browse / edit / ddl / export | schema 当库，ALTER SESSION 切模式；已用 Oracle 23ai Free 实测 |
| SQLite | `sql.js@1.17.0`（WASM，纯 JS） | query / browse / edit / ddl / export | 文件型；可写（自动落盘 + `.bak`） |
| 达梦 DM8 | 用户自装 `dmdb`，程序只做加载 | query / browse / edit / ddl / export | 许可证禁止二次分发；已用本机 DM8 实测 |

（这张表记录的是「改动（十）」落幕时确定的框架；四种新驱动的能力在「改动（十一）」里补齐。）

### 驱动框架

- `server/drivers/meta.js`：公共的 `form`（network/file 字段定义）、`capabilities`、`install` 结构。
  每个驱动模块的 `meta` 带这些字段，`/api/meta` 原样返回并附加 `installed`。
- `server/drivers/index.js`：
  - 别名驱动用 `wrapDriver(mysql, meta)` 实现（MariaDB / TiDB 与 MySQL 共用一份实现）；
  - 缺失方法统一返回 501 + 中文提示（如「当前连接类型「SQLite」暂不支持编辑数据」），
    `listRoutines` / `listTriggers` / `searchObjects` / `tableReferencedBy` / `serverVersion` 给空实现；
  - 外部驱动注册表：`registerExternalDriver()` / `hasExternalDriver()` / `isDriverInstalled()`；
  - 达梦在启动时检查 `dmdb` 是否存在，存在才注册，`/api/meta` 的 `installed` 随之为 true。
- `server/store.js`：驱动集合从注册表来；文件型驱动（`meta.form.kind === 'file'`）不再校验 host/port/user，
  保存 `file` 字段；连接名默认取文件名。`buildTempConnection` 同步支持文件型。
- 前端：
  - `ConnectionDialog.tsx` 按 `meta.form.fields` 渲染字段（主机型 / 文件型），
    类型页按 `installed` 置灰并显示「需安装驱动」；新增 `file` 状态与「浏览…」；
  - `DriverLogo.tsx` + `driver-logos.ts`：MySQL / MariaDB / TiDB / PostgreSQL / SQL Server / Oracle /
    SQLite 品牌图标，达梦用「DM」字标；没有图标的驱动退回通用图标；
  - 能力门控（`App.tsx` 的 `can()`）：数据编辑、建表/改表、用户管理、诊断、侧栏相关菜单按 capabilities 禁用；
    `ResultPane` 增加 `readonlyReason`，没有 editContext 的只读结果也会显示「只读」；
  - `StructurePanel` 增加 `readOnly`，驱动不支持 DDL 时列/索引不能双击改；
  - `SqlEditor` 按驱动切方言（MSSQL / PLSQL / SQLite / MariaSQL / MySQL）；
  - 表预览 SQL 按驱动拼：MySQL / PG / SQLite 用 `LIMIT`，SQL Server 用 `SELECT TOP`，
    Oracle / 达梦用 `ROWNUM` 子查询；能力新增 `export`，新驱动暂不显示导出入口；
  - 侧栏连接徽标与副标题：文件型显示文件路径，新增驱动各有缩写和配色。
- 设置 → **数据库驱动**（`SettingsDialog.tsx`）：列出 8 种驱动与「可用 / 需安装驱动」，
  显示驱动目录，桌面版可「打开驱动目录」；浏览器模式按钮置灰并提示手动打开。

### 达梦驱动（`dmdb`）

- 官方 npm 包 `dmdb` 是**纯 JS**（协议实现），Node ≥12 可用；但 LICENSE 明确禁止二次分发。
- 因此仓里**没有** `dmdb` 依赖；加载顺序：
  `DBSHELL_DMDB_PATH` → `%DBSHELL_DATA%\drivers\dmdb` → `%DBSHELL_DATA%\drivers\node_modules\dmdb` → 本地 `node_modules/dmdb`。
- 没装时：类型页置灰、连接页提示安装路径；装好后重启即自动注册（`server/drivers/dameng.js`）。
- `scripts/test-dameng-loader.mjs` 用假 dmdb 模块验证了加载/注册/test/listDatabases。
- 本机实测：Oracle 23ai Free（127.0.0.1:1521 / `FREEPDB1`，SYSTEM）和 DM8（127.0.0.1:5236，SYSDBA）。
  实测覆盖连接、schema 列表、表/列/索引/注释、SELECT、结构页；用了临时表 `DBSHELL_ORACLE_TEST` / `DBSHELL_DM_TEST`，验证后已 DROP。
- 本机 dmdb 测试安装方式：在 `%DBSHELL_DATA%\drivers` 下 `npm install dmdb`（会连带 iconv-lite）；
  这只是本机测试环境，**不要把 dmdb 或 drivers 目录提交进仓库/安装包**。
- SQL Server 2025 Express 实测：为了连上，本机开启了 TCP 1433 和混合认证（`LoginMode=2`）；
  测试用 `dbshell_verify` 登录 + `DBSHELL_SQL_TEST` 库已删除。DBShell 目前只支持 SQL 账号，
  不支持 Windows 集成认证；命名实例需要先把端口固定（如 1433）。

### 依赖与打包

- 新增依赖：`mssql@10.0.4`、`oracledb@6.10.0`、`sql.js@1.17.0`。
- Electron 22 = Node 16.17，三者都能在 Node 16 下加载（`scripts/compat-node16.cjs` 已验证，含 SQLite 真查询）。
- `package.json` 的 `build.files` 做了裁剪：
  - `sql.js` 只保留 `dist/sql-wasm.js` + `dist/sql-wasm.wasm`（31 MB → 约 0.75 MB）；
  - 排除 `oracledb/build/**`（thin 模式不需要原生模块，约 3 MB）；
  - 打包后 `release/win-unpacked/resources/app` 约 43 MB（node_modules 41 MB），
    整个 `win-unpacked` 约 263 MB；**NSIS 安装包没有重新打**，仍是 0.4.4 的旧包。
- 注意：tedious 16 依赖 `@azure/identity` / `@azure/keyvault-keys`，体积较大（@azure + es-abstract 约 22 MB）；
  本次未裁剪，怕影响 SQL Server 加载。

### 验证

```bash
npx tsc --noEmit
npm run build
node scripts/test-driver-registry.mjs
node scripts/test-driver-aliases.mjs
node scripts/test-driver-alias-live.mjs     # 用本机 MySQL 实测 MariaDB/TiDB 别名
node scripts/test-connection-store-file.mjs
node scripts/test-mssql-driver.mjs
node scripts/test-oracle-driver.mjs
node scripts/test-sqlite-driver.mjs
node scripts/test-dameng-loader.mjs
node scripts/verify-driver-form.mjs          # 需 build + 3001
node scripts/verify-connection-picker.mjs    # 需 build + 3001（8 种类型）
node scripts/verify-capability-gating.mjs    # 需 build + 3001 + 本机 MySQL
node scripts/verify-sqlite-ui.mjs            # 需 build + 3001（真 SQLite 文件）
node scripts/verify-driver-manager.mjs       # 需 build + 3001（设置页）
node scripts/verify-packaged-multi-db.mjs    # 需先 dist:dir，启动打包版用 CDP 检查 8 种类型
node scripts/verify-real-oracle-dameng.mjs   # 真 Oracle / 达梦（密码走环境变量）
MSSQL_PASSWORD=... node scripts/verify-real-mssql.mjs # 真 SQL Server（测试库/账号需自备）
node scripts/verify-ui-changes.mjs           # 旧回归
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/compat-node16.cjs
```

- 以上全部通过；截图：`shots/verify-20~25`（类型/表单）、`verify-27`（SQLite 数据）、
  `verify-31~33`（meta 驱动表单）、`verify-34~36`（能力门控）、`verify-37`（驱动管理）、
  `verify-38`（打包版类型页）、`verify-40/41`（真 Oracle / 达梦数据页）、`verify-42`（真 SQL Server 数据页）。
- 打包版冒烟：在 `release/win-unpacked/resources/app` 里用 `ELECTRON_RUN_AS_NODE=1` 跑过
  sql.js/mssql/oracledb 加载 + 驱动注册表 + SQLite 查询，输出 `PKG-NODE16-OK`；
  另外用 `verify-packaged-multi-db.mjs` 启动真 GUI（CDP 直连），确认 8 张类型卡与达梦置灰。

### 已知限制（本批）

- 这批新驱动最初只做「连接 + SQL + 表/列浏览」；本次改动（十一）已补上数据编辑、
  建表改表、单表导出。用户管理、诊断、索引设计仍未实现（能力门控隐藏；直接调接口返回 501）。
- SQLite 现在是**可写**的：写语句成功后写回文件，首次写入前备份 `<file>.bak`，
  文件被外部改过会拒绝写入（409）。改列类型/默认值仍不支持（SQLite 语法限制）。
- SQL Server / Oracle / 达梦均已用本机实例实测；SQL Server 只支持 SQL 账号登录（Windows 集成认证未实现）。
  本次的「真实编辑 + DDL」实测脚本已就绪，需要实例密码后执行。
- Db2 / DuckDB / Apache Hive / Drill / Calcite Avatica 尚未接入；
  Db2/Drill/Calcite 只有 JDBC，后续要么做 JDBC 桥（带/借 JRE），要么继续不承诺。
- 达梦 `dmdb` 许可证仍需用户自行取得；后续如果要内置，必须先拿到书面授权。

## 本次改动（十一，未发版）：新驱动补齐数据编辑 / 建表改表 / 导出

需求：SQL Server / Oracle / SQLite / 达梦此前只做到「连接 + SQL + 表/列浏览」，
现在要把**数据编辑（改/增/删）、建表改表、单表导出**补齐（用户管理 / 诊断 / 索引设计不在本轮）。

### 能力变化

| 类型 | 之前 | 现在 |
| --- | --- | --- |
| SQL Server | query / browse | query / browse / **edit** / **ddl** / **export** |
| Oracle | query / browse | query / browse / **edit** / **ddl** / **export** |
| SQLite | query / browse（只读） | query / browse / **edit** / **ddl** / **export**（可写） |
| 达梦 DM8 | query / browse | query / browse / **edit** / **ddl** / **export** |

索引设计新增能力标记 `CAPABILITY.INDEX`：只有 MySQL / PostgreSQL 声明，
新驱动的索引行在结构页和侧栏按只读展示（不再误用 `ddl` 判断索引入口）。

### 实现点

- `server/ddl.js` 方言化：`quoteIdent` 支持 `[ ]` / `" "` / `` ` ` `；
  `columnDef` 按方言处理自增（MSSQL `IDENTITY(1,1)`、Oracle/达梦 `GENERATED BY DEFAULT AS IDENTITY`、
  SQLite `INTEGER PRIMARY KEY AUTOINCREMENT`）、注释（MSSQL 扩展属性 / Oracle、达梦 `COMMENT ON` / SQLite 不支持）；
  `alterTableSql` 支持 ADD / RENAME / ALTER COLUMN / MODIFY / DROP COLUMN，SQL Server 改默认值给明确提示、
  SQLite 改列类型直接拒绝（语法限制）；`copyTableSql` 按方言出 `SELECT INTO` / `CTAS` / `LIKE`。
- `server/sql/row-edit.js`（新）：主键 + 乐观锁 WHERE 拼装、绑定变量占位符、insert 列拼装。
  四个驱动共用，只传引用符和占位符（`?` / `:1` / `:n` / `@p1`）。
- 四个驱动实现 `updateRow` / `insertRow` / `deleteRows`：
  0 行受影响时再查一次，返回 `reason: unchanged | changed | missing`（前端会分别提示）。
  编辑上下文：表标签页的预览 SELECT 带 `target: { schema, table }`（`/query` 新增字段），
  驱动据此返回 `edit`（主键 + 列元数据），前端才能双击改单元格。
- **SQLite 可写**：`runStatement` 不再拒绝写语句；写成功（或在事务里 COMMIT）后
  `db.export()` 写回文件。首次写入前把原文件备份成 `<file>.bak`；
  写前比对 mtime，被其他程序改过就返回 409「为避免覆盖已取消写入」。
- 导出：`/api/export` 的 SELECT 按方言生成（`server/routes/transfer.js` 的 `buildExportSelect`）——
  MySQL 反引号 + LIMIT、PG 双引号 + LIMIT、SQL Server `TOP (n)`、Oracle/达梦 `ROWNUM`、SQLite 无 schema 前缀；
  SQL 格式导出的 `INSERT` 标识符也按方言转义。整库 SQL 脚本导出仍只支持 MySQL / PostgreSQL（其余返回 400 提示）。
- 前端：`api.runQuery` 增加 `target`；`App.tsx` 只对表标签页传；`TableDesigner` 补 mssql / oracle / sqlite /
  达梦的类型建议与默认自增类型，SQLite 隐藏注释输入（不支持）；结构面板增加 `indexReadOnly`。
- 达梦仍只导出「加载器」：`createDriver()` 返回的对象补了 edit / DDL 方法，能力位随之更新。

### 验证

```bash
npx tsc --noEmit
npm run build
node scripts/test-ddl-dialects.mjs      # 27 项：五种方言建表/改表/复制表 + 行编辑拼装
node scripts/test-export-tables.mjs     # 7 项：单表导出 SQL 生成
node scripts/test-mssql-driver.mjs      # 18 项（含 edit 上下文）
node scripts/test-oracle-driver.mjs     # 10 项（含 edit 上下文）
node scripts/test-sqlite-driver.mjs     # 26 项（真写入/落盘/.bak/DDL/回滚保护）
node scripts/test-dameng-loader.mjs     # 4 项（假 dmdb：编辑 + DDL + edit 上下文）
node scripts/verify-sqlite-ui.mjs       # 真 SQLite 文件：双击改单元格 → 保存 → 落盘 + 备份
node scripts/verify-capability-gating.mjs
node scripts/verify-ui-changes.mjs      # MySQL 编辑/回滚回归
node scripts/verify-driver-form.mjs / verify-connection-picker.mjs / verify-table-filter.mjs
node scripts/verify-real-edit-ddl.mjs mssql   # 真库编辑 + DDL（密码走环境变量，本轮未跑）
```

- 以上全部通过；截图：`shots/verify-27-sqlite-data.png` 等。
- **真库实测已完成（2026-12-11）**，三个库全部通过：
  - `node scripts/verify-real-edit-ddl.mjs oracle`（SYSTEM / FREEPDB1）：建表 → 插 2 行 → 改（乐观锁）→ 删 → 加列 → 导出，全过。
  - `node scripts/verify-real-edit-ddl.mjs dameng`（SYSDBA）：全过。
  - `node scripts/verify-real-edit-ddl.mjs mssql`：全过。本机 `sa` 是禁用状态，脚本用临时 sysadmin 账号
    `dbshell_verify` 跑（跑完已 DROP LOGIN，无残留）。
  - 密码支持环境变量或本机 `.secrets/db-passwords.json`（脚本会去掉 PowerShell 写的 BOM；
    `password` 字段之外还可以带 `user` / `database` / `host` / `port`；环境变量优先）。
- **真库实测抓出并修掉的两个 bug**：
  1. **Oracle 写操作不提交**：`client.execute` 没显式传 `autoCommit`（node-oracledb 6 的 execute 默认 false，
     不会继承 `connection.autoCommit`），INSERT/UPDATE/DELETE 返回成功但没落库。现在按
     `autoCommit: !client.inTransaction` 显式提交，事务内仍不提交。
  2. **Oracle / 达梦的加列语法**：`ALTER TABLE ... ADD COLUMN` 里 `COLUMN` 是 Oracle 保留字（ORA-03050）；
     现在两种方言生成 `ALTER TABLE ... ADD (...)`，SQL Server 用 `ADD`，其余保持 `ADD COLUMN`。
- 临时库清理：`test-sqlite-driver.mjs` / `verify-sqlite-ui.mjs` 都用系统临时目录，结束自动删除；
  MySQL 回归脚本沿用旧流程（`cloud.zz_ui_verify_tmp`）。
  真库实测后用 `sys.tables` / `all_tables` 检查过，没有残留的 `DBSHELL_EDIT_*` 表。

### 已知限制（本轮）

- SQL Server 改列**默认值**不自动生成（默认约束是具名对象，需先 DROP CONSTRAINT，提示手写 SQL）；
  Oracle/达梦/SQLite 改默认值按方言支持。
- SQLite 不支持直接改列类型 / 可空 / 默认值（SQLite 语法限制，给明确中文提示）；新增/改名/删列支持。
- 用户管理、诊断（执行计划/慢 SQL/锁/结束会话）、索引设计、整库 SQL 导出仍未对四种新驱动开放。
- SQL Server 仍只支持 SQL 账号（Windows 集成认证未实现）；达梦 dmdb 仍需用户自装。

## 本次改动（十二，未发版）：新驱动补齐索引 / 诊断 / 用户管理 / 整库导出

需求：在「改动（十一）」补齐编辑/DDL/导出之后，把剩余能力（索引设计、诊断、用户管理、整库 SQL 导出）
也对 SQL Server / Oracle / 达梦 / SQLite 开放。

### 能力变化

| 类型 | 本次新增 | 说明 |
| --- | --- | --- |
| SQL Server | index / diagnose / users | 执行计划、慢 SQL、锁、KILL、LOGIN + 服务器角色 |
| Oracle | index / diagnose / users | EXPLAIN PLAN、v$sql、v$session、CREATE USER / GRANT |
| 达梦 DM8 | index / diagnose / users | EXPLAIN、v$sql、v$session、CREATE USER / GRANT |
| SQLite | index | 索引设计（读 PRAGMA + CREATE/DROP INDEX）；无用户/诊断概念 |

整库 SQL 导出：`/export/database` 不再只限 MySQL / PostgreSQL，四种新驱动都能导出（按方言生成）。

### 实现点

- **索引设计**：四个驱动实现 `tableIndexes` / `applyIndexChanges`（add/drop/modify，dryRun 预览），
  主键索引与 SQLite 自动索引拒绝修改；`CAPABILITY.INDEX` 已加给新驱动，前端结构页/侧栏索引双击自动放开。
- **诊断**：
  - `explain`：SQL Server 用 `SET SHOWPLAN_ALL ON`（必须 `request.batch()`，默认 `query()` 走 RPC 不生效，
    要开 max=1 的临时池保证同一连接）；Oracle 用 `EXPLAIN PLAN FOR` + `DBMS_XPLAN`（没有 PLAN_TABLE 时自动建会话级临时表）；
    达梦用 `EXPLAIN <sql>`。
  - `slowQueries`：SQL Server `sys.dm_exec_query_stats`、Oracle/达梦 `v$sql`。
  - `locks` / `killSession`：SQL Server DMV + KILL；Oracle `v$transaction`/`v$session` + `ALTER SYSTEM KILL SESSION`；
    达梦对应视图 + `SP_CLOSE_SESSION`。
  - `DiagnosePanel` 按驱动隐藏 binlog / 自动回滚页签与 MySQL 专属开关（slow_query_log、InnoDB 设置），
    慢 SQL 来源文案改为读 `config.source`。
- **用户管理**：SQL Server 用 `sys.server_principals` / `CREATE LOGIN` / `ALTER SERVER ROLE`；
  Oracle/达梦用 `dba_users` / `dba_sys_privs` / `dba_role_privs` / `CREATE USER` / `GRANT` / `ALTER USER`。
  `UserManager` 对新驱动隐藏 host / 加密插件 / 密码过期 / 资源限制 / 库级权限页签，权限页显示「角色 / 系统权限」勾选。
- **整库导出**：`server/dump.js` 按方言生成（MySQL/PG 原有路径保持不变）：
  - 表结构：MySQL 用 `SHOW CREATE TABLE`；其余用 `describeTable` + `createTableSql` 重拼；
  - 视图 / 函数 / 触发器：用 `describeObject` 取定义（Oracle/达梦的 ALL_SOURCE 补 `CREATE OR REPLACE` 前缀）；
  - Oracle/达梦的 DROP 用匿名块吞掉「对象不存在」，SQLite 无 schema 前缀；
  - `routes/transfer.js` 白名单放开，Sidebar 的「导出为 SQL 脚本」限制去掉。

### 验证

```bash
node scripts/test-index-ddl.mjs      # 20 项：四驱动索引 SQL（dryRun）
node scripts/test-dump-dialects.mjs  # 6 项：六种方言的整库导出片段
node scripts/test-mssql-driver.mjs / test-oracle-driver.mjs / test-sqlite-driver.mjs / test-dameng-loader.mjs
npx tsc --noEmit && npm run build
node scripts/verify-capability-gating.mjs / verify-sqlite-ui.mjs / verify-ui-changes.mjs
```

- SQL Server 真库扩展实测已过：索引建/读/删、EXPLAIN（SHOWPLAN）、慢 SQL、锁、用户列表、SQL 预览、整库导出；
  用临时 sysadmin 账号 `dbshell_verify` 跑，跑完已 DROP LOGIN，临时表已清理。
- **达梦真库扩展实测已过（2026-12-11）**：索引建/读/删、EXPLAIN、慢 SQL、锁、用户列表、SQL 预览、整库导出。
  实测发现达梦的视图/语法与 Oracle 不同，已按实测修正：
  - 执行计划是 `EXPLAIN FOR <sql>`（不带 `FOR` 会报 -2002「执行未准备SQL语句」）；
  - 会话/事务/等待视图是 **V$SESSIONS / V$TRX / V$TRXWAIT**（没有 V$SESSION）；
  - 慢 SQL 用 **V$LONG_EXEC_SQLS**（没有 V$SQL）。
  - 达梦临时表已 DROP，临时连接已删。
- Oracle 的索引、诊断、用户管理**需要实例密码复验**（本机 Oracle 密码未知）；
  代码路径与 SQL Server / 达梦同构，接口已就绪，建议用 `verify-real-edit-ddl.mjs` 同款思路补跑。

### 已知限制

- SQL Server 用户管理做的是**服务器级登录**（LOGIN + 服务器角色），不做数据库用户映射；
- 用户管理前端对新驱动是简化版：没有 host / 资源限制 / 库级权限勾选，权限按角色与系统权限列表处理；
- Oracle / 达梦的对象级权限（表/视图授权）只读展示，不在界面编辑；
- 整库导出不处理外键顺序、自增/序列、用户与权限；
- 达梦的 explain 文本是「列值拼接」，可读性一般；扫描警告目前只识别 `TBSCAN2` / `FULL SCAN` 这类关键字。

### 达梦驱动安装（0.5.0）

需求：用户没装 dmdb 时，点达梦卡片能直接装好，或者用本地压缩包导入。

- 连接对话框点未安装的达梦卡片 → 安装面板（`ConnectionDialog.tsx` 的 `.driver-install`）：
  - 方式一（推荐）：**一键「安装驱动」**——`POST /api/drivers/:id/install` 让后端从 npm 官方源
    下载 dmdb（校验 `dist.integrity`），解压到 `<DBSHELL_DATA>\drivers\dmdb`，
    并递归安装依赖（iconv-lite、safer-buffer）到 `<DBSHELL_DATA>\drivers\node_modules`，装完自动 reload；
  - 方式二：复制 `npm install dmdb --prefix "<数据目录>\drivers"` 自己执行；
  - 方式三：**「选择驱动文件」**——选本机 .zip / .tgz / .tar.gz，`POST /api/drivers/:id/import-archive`
    解压、校验 package.json（name=dmdb）、替换目录、自动 reload；
  - 「重新检测」→ `POST /api/drivers/:id/reload`，手动装完时用，不用重启服务。
- 合规：驱动包不随安装包分发、不缓存、不中转；只有用户点「安装驱动」才发起下载，直连 npm registry。
  面板里保留「因版权限制，达梦驱动不能随安装包分发」的说明。
- 依赖：`server/driver-install.js` 里带一个简化 semver 选择器（^ / ~ / 精确 / >= / 复合范围），
  只为了把 iconv-lite、safer-buffer 装全；不引入完整 npm 安装器。
- 测试：
  - `scripts/test-driver-install.mjs`（6 项）：tgz/zip 导入、不支持扩展名、包名不对、
    假 registry 下载安装、integrity 失败；
  - 真实 npm 冒烟：安装 dmdb 1.0.52452 + 依赖后 `require(dmdb)` 成功；
  - 3012 临时服务端到端：`POST /drivers/dameng/install` 后 `/api/meta` 的 `installed=true`；
  - `verify-connection-picker.mjs` / `verify-packaged-multi-db.mjs` 断言「安装驱动」「选择驱动文件」按钮。

### 修复：新建查询不跟随侧栏选中的连接（0.5.0）

- 现象：当前激活标签是 A 连接（如达梦）时，在左侧选中 B 连接（如 SQL Server）的库，
  再点「新建查询」，新标签仍然用 A。
- 原因：所有新建查询入口都用 `activeConnection`（当前标签/最近点过的连接），没看 `treeSelection`。
- 修复：`App.tsx` 增加 `newQueryTarget()`（优先侧栏选中的连接，再退回 `activeConnection`）和
  `createQueryTab()`；工具栏、标签栏「+」、欢迎页、中文菜单 `new-query` 四个入口统一走它。
- 验证：`scripts/verify-new-query-target.mjs`——选 MySQL 的库新建查询用 MySQL，
  选达梦的库新建查询改用达梦（之前的 bug 点）。

### 修复：设置窗口尺寸不统一 / 关于副标题（0.5.0）

- 设置对话框各分类高度原来随内容变化（数据存储页矮、数据库驱动页高），切换时窗口跳动。
  现在 `.settings-layout` 固定 `height: 540px`（`flex: none`），内容在 `.settings-body` 内滚动，
  各分类窗口尺寸一致。
- 关于弹窗副标题去掉「· MySQL / PostgreSQL」，只保留「轻量数据库客户端」。
- 验证：`scripts/verify-settings-layout.mjs`（比较两个分类的 offsetHeight + 关于文案）。

### 修复：Oracle 新建表报 ORA-02000（0.5.0）

- 现象：Oracle 新建表时预览 SQL 看起来正常，但点创建报 `ORA-02000: 缺失关键字`。
- 原因：`commentStatements` 给每个列都生成 `COMMENT ON COLUMN ... IS NULL`，而 Oracle 的 COMMENT
  语法只接受字符串，`IS NULL` 非法，导致整条语句解析失败。
- 修复：只对**有注释**的列生成 COMMENT 语句（表注释本来就只在有值时生成）；
  前端预览/复制把多条语句用 `;` 连接，方便复制出去执行。
- 验证：`test-ddl-dialects.mjs` 27 项通过；实际生成 SQL 里不再有 `IS NULL`。

## 本会话完成的改动

1. **自动检查改为静默**（0.4.2）
   - `desktop/updater.cjs`：`check()` 里自动检查不再进 `checking` 状态，界面就不会每次启动
     弹「正在检查更新」的转圈框；只有用户手动点「检查更新」才显示进度。
   - 新增回归测试 `scripts/verify-update-silent.mjs`：构造「远端版本 == 本地版本」，
     断言启动后 9 秒内不出现任何弹窗、日志里没有 `状态 -> checking`。
2. **表头显示列中文注释**（自动更新之后追加）
   - 后端：MySQL 的 `resolveColumnTypes` 改名 `resolveColumnMeta`，顺带取 `column_comment`，
     缓存值从字符串变成 `{type, comment}`；流式与普通两条路径都生效（`server/drivers/mysql.js`）
   - 后端：PostgreSQL 新增 `resolveColumnComments`（`col_description(attrelid, attnum)`）+
     `applyColumnComments`，普通查询与游标流式两条路径都生效（`server/drivers/postgres.js`）
   - 前端：`ColumnMeta` 加 `comment?`；`ResultGrid` 表头渲染第三行 `.col-comment`（带 title 全文）
   - 样式：只有存在注释时 `.grid` 才加 `has-col-comments`，表头 42px → 58px；无注释的表完全不变
   - 测试：`scripts/test-pg-column-comments.mjs`（假 client 跑真实 PG 代码路径）、
     `scripts/verify-column-comments.mjs`（无注释表 42px / 有注释表 58px / 长注释 title / 排序仍可用）
3. **自动更新机制**（新功能）
   - `desktop/update-core.cjs`：纯逻辑（版本比较、清单解析、sha256、大小格式化），不依赖 electron
   - `desktop/updater.cjs`：主进程侧检查/下载/校验/静默安装，IPC 与状态机
   - `desktop/preload.cjs`：暴露 `window.dbshell.updates`
   - `desktop/main.cjs`：`whenReady` 里创建更新器、注册 IPC、窗口 attach 后调度静默检查；
     「帮助」菜单新增「检查更新…」
   - `web/src/components/UpdateDialog.tsx`：弹窗，覆盖 检查中/有新版/下载中/已就绪/安装中/已是最新/失败
   - `web/src/desktop-updates.ts`：前端桥接与类型（浏览器里为 null，自动不渲染）
   - `web/src/App.tsx`：订阅更新事件、渲染弹窗、接住菜单里的 `check-update`
   - `web/src/components/SettingsDialog.tsx`：「关于」页加版本、自动检查开关、更新源、检查更新按钮
   - `web/src/utils.ts`：新增 `formatBytes`（弹窗用）
   - 样式：`web/src/styles.css` 末尾「自动更新弹窗」一节
2. **更新源与发布**
   - `package.json` 新增 `dbshellUpdate.feedUrl` / `homepage`（当前是 `YOUR_GITEE_ID` 占位）
   - `scripts/publish-update.mjs`：根据安装包生成 `latest.json`（sha256/size/notes），打印上传步骤
   - `scripts/serve-updates.mjs`：本地静态更新源，用来不联网验证整套流程
3. **版本**：`package.json` / `package-lock.json` → 0.4.0；README、desktop/README、
   AGENTS.md、设置页版本兜底文案、`scripts/gen_manual.py` 同步
5. **测试**
   - `scripts/test-update-core.mjs`：21 项（版本比较/清单校验/格式/占位符判定）
   - `scripts/verify-update-ui.mjs`：无头 Chrome 驱动真实 React 弹窗（9 组、22 项断言）
   - `scripts/verify-update-electron.mjs`：真 Electron + 本地更新源，验证到「按
     `/S --updated --force-run` 准备安装」为止（DRY_RUN，不真装）

## 关键实现点（续改时先看这里）

- **列注释**：只有「结果列能对上真实基表列」才有注释。
  - MySQL 走 `information_schema.columns.column_comment`，键是 `库.表.列`，走 5 分钟缓存
    （`clearCaches()` 刷新时清空）；带表别名的 SQL（`SELECT a.id FROM t a`）拿不到，
    因为 mysql2 返回的 `field.table` 是别名 —— 这是改动前就有的限制。
  - PostgreSQL 用 `col_description(attrelid, attnum)`，靠 `field.tableID/columnID`，联表也能逐列对上。
  - 表头三行：列名 / 类型 / 注释；`.has-col-comments` 只在有注释时加，表头 42px → 58px。

- **更新源优先级**：`DBSHELL_UPDATE_URL` > `update.json` 里保存的 `feedUrl` > `package.json`
  的 `dbshellUpdate.feedUrl`。设置页已不提供修改入口（0.4.3 起），但后两种方式仍可用；
  占位符（含 `YOUR_GITEE_ID`）会被判定为「未配置」，直接跳过检查。
- **状态文件** `<数据目录>/update.json`：`autoCheck` / `feedUrl` / `skippedVersion` /
  `snoozeUntil` / `lastCheckAt` / `lastResult`。「稍后」写 24 小时，「跳过此版本」写版本号。
- **开发模式版本号**：未打包时 `app.getVersion()` 返回的是 Electron 版本（22.3.27），
  所以 `updater.cjs` 里改成读 `package.json`。这点踩过坑，别改回去。
- **更新器创建时机**：必须在 `boot()` 里 `process.env.DBSHELL_DATA` 定下来之后再
  `createUpdater()`，否则 `update.json` 会读写默认 userData 而不是用户实际的数据目录
  （表现为：关掉自动检查后重启仍会检查）。`scheduleAutoCheck` 里也是每次从磁盘重读开关。
- **NSIS 参数契约**（已核对 `node_modules/app-builder-lib/templates/nsis`）：
  `/S` 静默、`--updated` 升级（先等旧进程退出、保留数据）、`--force-run` 装完自动启动。
  不传 `/D=`，静默安装从注册表 `InstallLocation` 取上次安装目录。
- **下载**：流式写 `<tmp>/dbshell-update/<版本>/DBShell-<版本>-setup.exe.part`，边下边算 sha256，
  校验通过再 rename；进度事件节流 150ms。
- **保存安装包（帮助菜单）**：默认 `app.getPath('downloads')`，`DBSHELL_DOWNLOAD_DIR` 可覆盖
  （端到端测试指到临时目录，别污染真实「下载」）。复用判定在 `findIntactInstaller()`：
  扫描目录里 `DBShell-<版本>-setup*.exe`（含 `(2)` 副本）逐个校验 sha256，命中就复用、不发请求。
  新文件名去重是 `core.uniqueFilePath()`（`名字 (2).exe`），**不覆盖**用户的同名文件。
  保存流程不写 `lastResult` 之外的任何状态，不会影响「稍后/跳过」的记录。
- **为什么不用 electron-updater**：更新源是「静态 latest.json + Release 附件直链」，
  不需要 blockmap 差分；弹窗要是应用自己的样式；少一层依赖和黑盒。曾装上验证过
  （它能正常加载），最后移除，`dependencies` 里没有它。

## 验证

```bash
npx tsc --noEmit
npm run build
node scripts/test-update-core.mjs        # 25 项，无需服务
node scripts/test-publish-update.mjs     # 20 项，无需服务/网络（生成 latest.json 的脚本）
node scripts/test-publisher.mjs          # 14 项，假 Gitee（发布工具的核心流程）
node scripts/verify-publisher-ui.mjs     # 发布工具网页端：假 Gitee + 无头浏览器，截图 shots/publisher-0*.png
node scripts/verify-publisher-exe.mjs    # 打包版 exe：CDP 驱动它自己的窗口跑完整流程，截图 shots/publisher-exe-*.png
node scripts/verify-publisher-launcher.mjs  # 轻量版启动器：真启动、读地址、关服务、生成配置模板
node server/index.js                     # 3001
node scripts/verify-update-ui.mjs        # 62 项，截图 shots/update-0*.png
node scripts/verify-update-electron.mjs  # 真 Electron，30 项，截图 shots/update-1*.png
node scripts/verify-connection-picker.mjs # 新建连接类型选择，25 项，截图 shots/verify-2*.png（需先 build + 起服务）
env -u ELECTRON_RUN_AS_NODE npx electron scripts/verify-zoom-shortcuts.cjs  # 视图缩放快捷键，19 项
# 验证打出来的解包版本身（0.4.3 已跑过，30 项全过）：
DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs
```

- 四套全部通过；Electron 端到端日志里有 `本地 0.4.3 / 远端 0.5.0 newer=true`、
  `[dry-run] ... /S --updated --force-run`、`状态 -> ready`
- 端到端用临时数据目录（`DBSHELL_DATA` 指向 temp），不会碰真实连接配置；
  「获取最新版本安装包」用 `DBSHELL_DOWNLOAD_DIR` 指到临时目录，不会往真实「下载」里丢文件
- 保存流程的断言：文件落在下载目录、大小与 sha256 与清单一致、再次获取会复用同一文件（目录里只有 1 个 exe）
- 手动看一眼：`shots/update-09-saved.png`（浏览器）与 `shots/update-14-electron-saved.png`（真 Electron）

## 打包

```bash
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
npm run dist:win
```

- GitHub 在本机不可达，必须带上面的镜像环境变量；`winCodeSign-2.6.0` 与 Electron 22.3.27 已缓存
- 0.4.3 产物：`release/DBShell-0.4.3-setup.exe`（76,068,725 字节）+ `.blockmap`，另有 `release/win-unpacked/`
- 0.4.3 核对结果：内嵌 `package.json` = 0.4.3；`DBShell.exe` ProductVersion = 0.4.3.0；
  内嵌 `dist/assets` 与源码构建一致（`index-aiFkWd2W.js` / `index-BU7-OwJm.css`）；
  包内只有 `desktop/ dist/ node_modules/ package.json server/`，**没有 `scripts/`、`tools/` 和 `*.bat`**
  （`build.files` 显式排除，生成清单 / 发布工具都只在仓库里用）

## 发布新版本的流程

**完整图文步骤见 [docs/发版与自动更新.md](docs/发版与自动更新.md)**（含 Gitee 建仓库、传附件、排错表）。
0.4.3 的改动说明见 [docs/更新日志-2026-12-06.md](docs/更新日志-2026-12-06.md)，
更早的见 [docs/更新日志-2026-12-05.md](docs/更新日志-2026-12-05.md)。

简要：

1. 改 `package.json` 的 `version`（`feedUrl` 已是真实仓库，换仓库时才改）
2. `npm run dist:win`
3. **双击「生成更新清单.bat」**，按提示填更新说明 / 是否重要更新 / 附件是否已传
   （等价命令：`node scripts/publish-update.mjs --notes "修复 a；新增 b" --tag v<版本>`）
4. 按脚本输出：把安装包传到 Gitee Release（标签 `v<版本>`），把 `release/latest.json`
   提交到仓库（默认路径 `release/latest.json`）
5. 先拿一台装过旧版的机器验证弹窗 → 下载 → 安装 → 自动重启后版本号变了

## 已知遗留 / 注意事项

- **0.1.0 / 0.3.1 等老版本没有更新代码，不会自己弹更新**。必须让用户手动装一次 0.4.0，
  之后才能自动更新。要覆盖老用户只能靠发通知 + 手动重装。
- `package.json` 里 `dbshellUpdate` 已是真实 Gitee 仓库；换仓库/分支时两边（`feedUrl`、`homepage`）都要同步，
  否则客户端会去找旧清单。
- 没有代码签名，静默安装不会触发 UAC（per-user 安装），但 SmartScreen 仍可能提示。
- `scripts/ui-smoke.mjs` 还是旧交互断言，`npm run smoke` 会失败（历史遗留，未处理）。
- `DBShell操作手册.docx` 未按 0.4.0 重新生成（生成脚本已同步版本号）。
- 更新弹窗的「查看更新说明」只在清单里有 `homepage` 时出现。
- **0.4.3 已打包但还没发 Gitee**：`release/DBShell-0.4.3-setup.exe` 里已含「获取最新版本安装包」。
  发版顺序：传安装包到 Release（标签 `v0.4.3`）→ 双击「生成更新清单.bat」→ 提交 `release/latest.json`。
  **附件没传完之前别提交 latest.json**，否则老客户端会弹窗但下载 404。
- 获取安装包时如果包很大又中途断网，下载目录里不会留 `.part`（失败会删），但进程被强杀可能残留一个
  `DBShell-<版本>-setup.exe.part`，手动删掉即可，不影响下次流程。
- **发布工具 exe 打包偶发 EBUSY**：`release/publisher/win-unpacked` 被系统占用时报
  `EBUSY: unlink app.asar`，删掉这个目录（或重启）再跑 `npm run dist:publisher`；
  portable 产物本身可以继续用。这次就是先输出到 `release/publisher-build` 再复制 exe 绕过的。
- **本机 shell 带 `ELECTRON_RUN_AS_NODE=1`**：直接跑 `release/win-unpacked/DBShell.exe`（或 electron）
  会被当成普通 Node 跑，表现为「1 秒内静默退出、无任何日志」。手工验证打包版要
  `env -u ELECTRON_RUN_AS_NODE ./release/win-unpacked/DBShell.exe`；
  `verify-update-electron.mjs` 里已经 delete 掉这个变量，用 `DBSHELL_E2E_BIN` 跑打包版不受影响。

## 下次继续的建议

1. 剩余能力：用户管理、诊断（执行计划 / 慢 SQL / 锁 / 结束会话）、索引设计、整库 SQL 导出，
   目前仍只对 MySQL / PostgreSQL 开放；要补的话按 `CAPABILITY` 逐个声明。
2. 版本号与发版：改动累积了不少，发版前按「发布新版本的流程」走一遍（生成 latest.json + 传安装包）。
3. 找一台 Mac 跑一次 `npm ci && npm run dist:mac`，验证 dmg / ad-hoc 签名 / 首次启动，
   通过后再考虑给 mac 版补自动更新（现在的更新链路只做了 Windows NSIS）。
4. 需要复验真库时：`node scripts/verify-real-edit-ddl.mjs mssql|oracle|dameng`
   （密码走环境变量或 `.secrets/db-passwords.json`，脚本自建临时表并 DROP；2026-12-11 已三个库全过）。