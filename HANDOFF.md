# DBShell 会话交接摘要

- 日期：2026-12-20
- 当前版本：**0.5.7**（重打见「本次改动（五十四）」）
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
- 新增**导入文件转换**（顶栏「导入转换」，已打进 2026-12-17 20:31 重打的 0.5.5，见本次改动（三十二））：
  xlsx/xls/csv/tsv/json 选工作表与表头后**只转成 SQL**；先选目标连接/库/表，按目标表列映射
  文件列或填写固定值（必填列必须给值），再直接导入已有表、生成 .sql 文件（先弹保存框）或
  生成可复制插入语句；详见「本次改动（三十三）」
- 导入文件转换交互更新（未发版，见本次改动（三十五））：**所有下拉框顶部带搜索栏**；列映射
  右侧输入框直接填固定值（下拉去掉「固定值」选项）；必填时间列留空默认使用当前时间
- 单表导出向导新增**导出列选择**（未发版，见本次改动（三十六））：默认全选，可按列名筛选 /
  全选 / 清空；只导出所选列（CSV / JSON / SQL INSERT 等），SQL 表结构仍完整导出
- 设置 → **数据存储改为只读展示**：数据目录 + 关键文件路径（connections.json / key.bin /
  sql-history.json / audit-log.json / update.json / drivers/ / dbshell-location.json）+
  「打开目录」「复制路径」，不再提供「选择目录 / 保存 / 恢复默认位置」；
  同时修掉侧栏空状态「＋ 新建连接」加号偏上的问题（见「本次改动（十四）」，本次改动，未发版）
- 新增**新建连接类型选择页**：先选 MySQL / PostgreSQL（驱动图标 + 默认端口），再填连接信息；
  编辑连接仍直达表单（本次改动，未发版）
- 新增**多数据库支持**：MySQL / MariaDB / TiDB / PostgreSQL / SQL Server / Oracle /
  SQLite / 达梦 DM8（达梦驱动由用户自装）；新增设置 → 数据库驱动页；
  SQL Server / Oracle / SQLite / 达梦已支持数据编辑、建表改表、单表导出、索引设计、整库导出，
  以及（SQLite 除外）诊断与用户管理（本次改动，未发版）
- 新增**自动回滚按库实现**：MySQL/MariaDB 用 binlog，Oracle 用 LogMiner，达梦用闪回/LogMiner，
  SQL Server 用 CDC，SQLite 用 `.bak` 整库恢复，PG/TiDB 显示不可用原因与替代方案（本次改动，未发版）
- 安装包产物：`release/DBShell-0.5.7-setup.exe`（83,714,269 字节，sha256
  `d3de31c62a46c05bf5900c261ea821958830e52a5118f8eb4f25dd4271b13e28`）+ `.blockmap`（88,943 字节，
  sha256 `182fc97a348849451c42151c1225fa5881341666179b77e06019b52d8f317d27`）；
  2026-12-20 18:15 重打，含驱动右键菜单按驱动显示、视图私有注释批量导入、Oracle 取列修复、
  达梦新建用户密码双引号修复、达梦模式列表改为真实 schema（保留大小写）、达梦单独新建 / 删除模式、
  达梦列注释改用 DBA_COL_COMMENTS、达梦结果集表头类型 / 注释补全、SQLite 空表表头类型，
  以及此前全部功能；0.5.6 / 0.5.5 / 0.5.4 安装包仍在 `release/`
- 版本号已同步：`package.json` / `package-lock.json` = 0.5.7；关于弹窗兜底文案 = 0.5.7
- 更新源已接真实仓库：`https://gitee.com/shallowdream301/dbshell/raw/master/release/latest.json`
  （0.4.1 / 0.4.2 已发布；0.4.3 未发布，直接打成 0.4.4）
- **本机 `D:\DBshell` 现装 0.5.2**（0.5.5 安装包已产出，待安装/发布）
  （历史：0.3.1 → 0.4.0 → 0.4.1 → …；要回旧版装 `release/DBShell-0.3.1-setup.exe`，
  不想留就运行 `D:\DBshell\Uninstall DBShell.exe`）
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

### 修复：点侧栏连接不切换当前连接（未发版）

- 现象：当前开着 SQL Server 的标签时，点侧栏的达梦连接行，高亮、状态栏和之后的「新建查询」
  仍然停在 SQL Server；之前选中的别的库（如 Oracle 的 ANONYMOUS）还留在搜索框里。
- 原因：`App.tsx` 的 `activeConnection` 和传给侧栏的 `activeConnId` 都以「当前标签的连接」优先，
  侧栏点连接只改了 `activeConnId`；`treeSelection` / Sidebar 内部的 `selectedDb` 也没跟着清。
- 修复：
  - `activeConnection` 改为 `activeConnId` 优先；点回标签时 `focusConnection()` 让 activeConnId 跟着标签走；
  - 新增 `focusConnection(connId)`：切连接时同时清掉属于别的连接的 `treeSelection`；
    侧栏点连接/点标签/打开表/编辑器里切换连接/执行 SQL 都走它；
  - Sidebar 在 `activeConnId` 变化或点连接行时清掉别的连接的选库/选表与搜索关键词；
  - 顶栏「历史 / 审计 / 诊断」的库按当前连接取（不再拿别的前台标签的库），
    同类工具标签重复点击时把面板切到新连接；
  - 状态栏的「库」跟当前连接走。
- 验证：`node scripts/verify-connection-activate.mjs`（自带临时服务 + 两个 SQLite 连接，不碰真实配置）
  修复前 4 项红、修复后全绿；另跑 `npx tsc --noEmit` + `npm run build`。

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

### 修复：升级后连接被清空、达梦驱动丢失（0.5.2）

- 现象：从旧版本升级到 0.5.0/0.5.1 后，连接只剩一条 MySQL，之前装的 dmdb 驱动也没了。
- 原因：Windows 默认数据目录是「安装目录\DBdata」，而 electron-builder 的 NSIS
  在升级时会执行 `RMDir /r $INSTDIR`，把 `connections.json`、`key.bin`、`drivers/` 一起删掉。
  首启迁移又是「目标已有 connections.json 就跳过」，于是只剩 `%APPDATA%\DBShell\dbshell-data`
  里 0.4.x 的老配置（一条 MySQL），且迁移只复制顶层文件、不复制 `drivers/`。
- 修复（三处）：
  1. **默认数据目录改到用户目录** `%APPDATA%\DBShell\dbshell-data`（`desktop/data-dir.cjs`），
     安装/升级/卸载都不再碰它；
  2. **首启迁移整目录**：从「安装目录\DBdata」搬到用户目录，含 `drivers/` 子目录；
     两边都有配置时按文件 mtime 取新、覆盖前把旧文件备份成 `*.before-migrate`，
     `connections.json` 被替换时 `key.bin` 跟着换（否则密码解不开）；
  3. **安装包兜底**：`build/nsis-dbdata.nsh` 在升级时先把 `$INSTDIR\DBdata` 备份到 `%TEMP%`，
     装完再还原（`nsis.include` 已挂到 package.json），覆盖「用户自定义安装目录里的 DBdata」场景。
- 验证：
  - `scripts/test-data-dir-migration.mjs`（9 项）覆盖路径规则、整目录搬运、覆盖/备份/不倒退；
  - 真机升级实测：静默装 0.5.1 → 写入 3 条连接 + dmdb → 静默升级到 0.5.2 →
    `DBdata` 里连接与驱动都在 → 首启后迁移到用户目录，连接与 dmdb 均在；
  - `verify-packaged-multi-db.mjs` 调整为「空数据目录也算加载完成」。

### 修复：自定义数据目录落在安装目录，升级后连接丢失（0.5.2 用户反馈）

- 现象：安装/升级后连接列表空了；设置里「实际使用」显示 `D:\DBshell`（安装目录本身），
  旧数据在 `D:\DBshell\DBdata`，被 NSIS 升级清掉。
- 原因：用户在设置里把自定义数据目录选成了安装目录（或它的子目录），
  之前 `resolveDataDir()` 只检查「目录能建」，不检查位置，于是数据写在会被升级删除的目录里；
  一旦选了自定义位置，首启迁移也被跳过，旧 DBdata 不会搬过来。
- 修复：
  - `desktop/data-dir.cjs` 新增 `isInsideInstallDir` / `pickDataDir`：Windows 下安装目录及子目录
    一律视为不安全；
  - `desktop/main.cjs`：保存的位置在安装目录里就忽略并回退默认目录；设置页返回 `warning`，
    界面上直接说明「为什么被改回默认」；`set-data-dir` 拒绝保存安装目录；
  - 回退默认目录时仍执行老数据迁移，新增来源 `%APPDATA%\Electron\dbshell-data`
    （开发模式 `npm run desktop` 的旧数据），可以把 oo 等连接捞回默认目录；
  - 设置页新增警告条（`data-settings-warning`）。
- 验证：
  - `scripts/test-data-dir-migration.mjs` 11 项（新增安装目录判定、回退选择）；
  - 打包版端到端：把 location 临时指向 `release/win-unpacked`，启动后实际目录回退到
    `%APPDATA%\DBShell\dbshell-data`、设置页出现警告、Electron 开发目录的 `oo` 连接被迁进来；
  - 测试后已恢复原 location 与数据目录。
- 遗留：用户原来那 4 条连接（MySQL/Oracle/DM/SQL Server）没找到可恢复副本——旧位置在安装目录，
  升级时被 NSIS 删除；本机只在 `%APPDATA%\Electron\dbshell-data` 找到 `测试` 和 `oo` 两条，
  已通过迁移逻辑找回。

### 修复：Oracle 查询标签把服务名当 schema（ORA-01435 用户不存在）

- 现象：Oracle 连接里新建查询/打开诊断，右下角连续弹 `ORA-01435: 用户不存在`；
  状态栏显示「库 FREEPDB1」。
- 原因：Oracle 连接的 `conn.database` 字段是「服务名 / SID」（FREEPDB1/ORCL）；
  前端拿它填 `tab.database`，服务端 `ownerOf()` 又把它当 schema 执行
  `ALTER SESSION SET CURRENT_SCHEMA = "FREEPDB1"`，于是每个请求都 ORA-01435。
  之前只在「从侧栏点表/库」时带真实 schema，所以没暴露。
- 修复：
  - 驱动 `ownerOf()`：传入的 database 等于连接的服务名（或为空）时，回退到登录用户同名 schema；
  - 前端新增 `defaultDatabaseOf(conn)`：Oracle 新建标签默认用登录用户 schema，不再用服务名；
  - `safeEditContext` 改用 ownerOf 解析。
- 验证：
  - `scripts/test-oracle-driver.mjs` 13 项（新增服务名/schema 回退断言）；
  - 真 Oracle：`database: FREEPDB1` 调 `/api/query` 成功且 `CURRENT_SCHEMA=SYSTEM`；
  - 浏览器打开 Oracle → 新建查询默认库为 `SYSTEM`，诊断页无 ORA-01435。

## 本次改动（十三，未发版）：把自动回滚扩展到所有支持的数据库类型

需求：现有「自动回滚」只对 MySQL 系开放（binlog + mysqlbinlog）。这次把能力位、路由和诊断页面泛化，
按每个库实际能拿到的东西实现；拿不到的（PG / TiDB）明确给出原因和替代方案，不再让页签直接消失。

### 能力 matrix

| 类型 | 回滚来源 | 状态 |
| --- | --- | --- |
| MySQL / MariaDB | binlog + `mysqlbinlog`（MariaDB 也认 `mariadb-binlog`） | 原有，接入通用接口 |
| TiDB | 没有本地 binlog；提示用 TiCDC / 旧版 TiDB Binlog | 只给说明 |
| Oracle | LogMiner `V$LOGMNR_CONTENTS.SQL_UNDO`（联机 / 归档 redo） | 新增 |
| 达梦 DM8 | 优先 `V$FLASHBACK_TRX_INFO.UNDO_SQL`；退了用 LogMiner `SQL_UNDO` | 新增 |
| SQL Server | CDC 变更表前像 / 后像；Express 不支持 CDC，给快照/备份替代说明 | 新增 |
| SQLite | 首次写入前自动生成的 `<file>.bak` 整库恢复（恢复前再留 `.before-restore-*`） | 新增 |
| PostgreSQL | 没有可回溯的行级日志；逻辑解码只能读建槽之后，PITR 是整库恢复 | 只给说明 |

### 实现点

- **能力位**：`CAPABILITY.ROLLBACK`（`server/drivers/meta.js`），8 个驱动都声明；前端诊断按钮的
  可用条件从「有 diagnose」改为「有 diagnose 或 rollback」，SQLite 因此也能进诊断页（只有自动回滚页签）。
- **通用路由**（`server/routes/insight.js`）：
  - `POST /api/rollback/info` → 当前连接的回滚来源、可用性、配置、开启步骤；
  - `POST /api/rollback/preview` → 生成逆向 SQL（MySQL 不传 file 时自动用最新 binlog）；
  - `POST /api/rollback/execute` → 整体事务执行；只允许 INSERT/UPDATE/DELETE/MERGE（防被改成 DDL）；
  - `POST /api/rollback/restore` → SQLite 的 `.bak` 整库恢复；
  - 旧的 `/api/binlog/rollback/*` 保留兼容。
- **整体事务**：`server/sql/transaction.js` 统一 BEGIN/逐条/COMMIT/ROLLBACK 的执行与错误信息；
  mssql / oracle / dameng / sqlite / postgres 都补了 `runTransaction`（MySQL 原有）。
- **MySQL 系**（`server/drivers/mysql.js`）：`rollbackInfo` / `rollbackPreview`；TiDB 通过别名或
  `VERSION()` 识别，直接返回「没有本地 binlog，用 TiCDC」。
- **Oracle**（`server/drivers/oracle.js`）：`collectLogminerInfo` 检查 `V$DATABASE.LOG_MODE`、
  容器、`V$LOGMNR_CONTENTS` 权限、联机/归档日志；`rollbackPreview` 按 GROUP 只加一个 member，
  `START_LOGMNR` 带 `DICT_FROM_ONLINE_CATALOG + COMMITTED_DATA_ONLY + SKIP_CORRUPTION`，
  查询 `SQL_UNDO`、拼接 `CSF=1` 续行、按 `SCN/RS_ID/SSN` 倒序，`finally END_LOGMNR`。
  NOARCHIVELOG 只能挖联机日志、PDB 连接可能需要在 CDB$ROOT 执行，都会在 warnings 里提示。
- **达梦**（`server/drivers/dameng.js`）：`collectDmRollbackInfo` 读 `V$DM_INI`（ENABLE_FLASHBACK /
  ARCH_INI / RLOG_APPEND_LOGIC / UNDO_RETENTION）；闪回可用时按 `COMMIT_TIMESTAMP` 查
  `V$FLASHBACK_TRX_INFO` 的 `UNDO_SQL`；否则在归档 + `RLOG_APPEND_LOGIC=2` 时走 `DBMS_LOGMNR`
  的 `SQL_UNDO`；两条都不可用时返回 `available:false` + dm.ini 开启步骤。
- **SQL Server**（`server/drivers/mssql.js`）：`collectCdcInfo` 检测 Edition / `is_cdc_enabled` /
  `cdc.change_tables`；预览用 `fn_cdc_map_time_to_lsn` 映射时间窗，再读
  `cdc.<capture_instance>_CT`（比走 gated function 更容易按 `__$seqval` 配对前后像）。
  1=删→插回、2=插→删除、3+4=更新→写回前像；自增列不恢复原值并提示，无主键用全列定位。
  Express 直接返回「不支持 CDC」+ 快照/备份替代说明。
- **SQLite**（`server/drivers/sqlite.js`）：`rollbackInfo` 检测 `<file>.bak`；`restoreBackup`
  先关缓存 → 当前文件另存 `.before-restore-<时间戳>` → 临时文件再改名，恢复前有反悔副本。
- **前端**（`web/src/panels/RollbackSection.tsx` / `DiagnosePanel.tsx` / `api.ts` / `types.ts`）：
  按 `source` 显示不同表单与说明；MySQL 保留 binlog 文件下拉；Oracle/DM/SQL Server 只需时间窗 + 表过滤；
  SQLite 显示备份/当前文件信息和「从 .bak 恢复」；不可用时显示 reason / hint / 可复制的开启步骤。
  DiagnosePanel 现在按 `canDiagnose` / `canBinlog` / `canRollback` 三个能力分别过滤页签，
  SQLite 只显示自动回滚页签。

### 测试与验证

```bash
node scripts/test-rollback-core.mjs      # 5 项：事务执行/失败回滚/空列表
node scripts/test-rollback-mysql.mjs     # 3 项：TiDB 识别 / MySQL-MariaDB 不误判
node scripts/test-rollback-oracle.mjs    # 4 项：LogMiner 探测 / SQL_UNDO 映射 / CSF
node scripts/test-rollback-dameng.mjs    # 5 项：闪回 / LogMiner / UNDO_SQL 映射
node scripts/test-rollback-mssql.mjs     # 7 项：CDC 状态 / 三操作逆向 / 自增列 / 无主键
node scripts/test-rollback-sqlite.mjs    # 4 项：真 sql.js 文件 / .bak / 恢复 / 安全副本
node scripts/verify-rollback-ui.mjs      # 无头 Chrome：MySQL / 假不可用页 / SQLite / .bak 恢复
node scripts/verify-real-rollback.mjs    # 真库：MySQL + SQLite 已通过；Oracle/DM/MSSQL 读环境变量
```

- 本机实跑已过（2026-12-12）：
  - **MySQL**：`cloud.zz_ui_verify_tmp` 临时表 UPDATE + DELETE → 生成 2 条 → 执行 → 数据回到 alpha/gamma；
  - **SQLite**：真实临时文件写入 → `.bak` → 恢复 → 回到 1 行，`.before-restore-*` 存在；
  - **Oracle 23ai Free / SYSTEM / FREEPDB1**：临时开启最小补充日志后，用 Per-PDB LogMiner 生成
    `INSERT` + `UPDATE ... WHERE ROWID`，执行后数据回到 alpha/gamma；验证完已关闭补充日志。
    未开补充日志时，`rollbackInfo` 会返回 `available:false` + `ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;` 步骤；
  - **达梦 DM8 / SYSDBA**：临时 `SP_SET_PARA_VALUE(1,'ENABLE_FLASHBACK',1)` 后走
    `V$FLASHBACK_TRX_INFO.UNDO_SQL`，执行后数据回到 alpha/gamma；验证完已恢复 `ENABLE_FLASHBACK=0`。
    LogMiner 路径（归档 + `RLOG_APPEND_LOGIC=2`）需要改 dm.ini 重启，本机没验；
  - **SQL Server 2025 Express**：CDC 本身不支持（预期），`rollbackInfo` 返回 Express 说明；
    额外验证了新加的 `runTransaction`：两条 INSERT 第二条主键冲突 → 整体回滚后表里 0 行。
- 新增截图：`shots/verify-rollback-01-mysql.png`、`verify-rollback-02-unavailable.png`、
  `verify-rollback-03-sqlite.png`。
- 真库脚本：`node scripts/verify-real-rollback.mjs`（MySQL/SQLite 免密；Oracle/DM/MSSQL 读
  `ORA_PASSWORD` / `DM_PASSWORD` / `MSSQL_PASSWORD`，SQL Server 账号可用 `MSSQL_USER=sa`）。

### 已知限制

- Oracle 必须先开最小补充日志（`ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;`，CDB 级设置），
  否则用户表 DML 不会出现在 `V$LOGMNR_CONTENTS` 里；PDB 连接走 Per-PDB LogMiner（19c RU10+），
  不需要 ADD_LOGFILE；CDB$ROOT 才走「加联机/归档日志」的传统方式。
- Oracle LogMiner 对 LOB/CLOB、DDL、链式行、部分长标识符没有 `SQL_UNDO`；NOARCHIVELOG 只能挖联机日志。
- 达梦闪回受 `UNDO_RETENTION` 限制（本机默认 90 秒），LogMiner 要求归档 + `RLOG_APPEND_LOGIC=2`，
  都要改 dm.ini 重启；本机只验证了闪回路径。
- SQL Server CDC 的 Express 版不支持；自增列「找回删除」不恢复原值；CDC 默认只留 3 天。
  本机是 Express，CDC 真实回滚没跑，只验证了不支持提示和整体事务回滚。
- SQLite 是整库恢复，不是行级/时间窗回滚；`.bak` 只在本应用首次写入前生成一次。
- PG 没有「事后读日志生成逆向 SQL」的官方接口，本工具只给说明；要覆盖得自己装审计触发器。
- TiDB 的变更捕获在 TiCDC / TiDB Binlog，不在数据库连接里。
- `scripts/ui-smoke.mjs` 仍是旧交互断言（历史遗留），没有随这次改动更新。

### 改进：Oracle 补充日志开启步骤说清「在哪里执行」（未发版）

- 现象：Oracle 自动回滚页只写「请让 DBA 在 CDB$ROOT 执行 ALTER DATABASE …」，
  用户不知道在 DBShell 里该点哪里；同一页的黄色提示又写着「不要切到 CDB$ROOT」，容易误解。
- 改动：
  - `server/drivers/oracle.js`：PDB 连接的 `hint` 改成「顶栏『新建查询』→ 粘贴整段 → 执行 → 回本页『刷新』」，
    并说明需要 SYSDBA / DBA 公共用户（SYSTEM 即可）；没有 CDB 权限时改用 CDB 根服务另建连接。
  - `setupSql` 改成可直接执行的整段脚本：
    `ALTER SESSION SET CONTAINER = CDB$ROOT;` → `ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;` →
    `ALTER SESSION SET CONTAINER = "<当前 PDB>";`（切回 PDB 很重要，LogMiner 回滚必须在 PDB 里挖）；
    CDB$ROOT 连接只给 `ALTER DATABASE` 一句。
  - PDB 黄色提示改成「挖日志留在 PDB；只有开启补充日志需要切到 CDB$ROOT，执行完切回来」。
  - `RollbackSection.tsx` 新增「在查询页打开」按钮（`data-action="load-rollback-setup"`），
    直接把整段 SQL 放进新查询页；DiagnosePanel 把现有的 `onLoadSql` 透传下来。
- 验证：`test-rollback-oracle.mjs` 6 项（新增 CDB$ROOT 只给一句、PDB 脚本包含切回语句）；
  `verify-rollback-ui.mjs` 全过（新增 hint 文案、切容器脚本、按钮打开查询页三项断言）。
- 说明：本机 Oracle 23ai Free 当前 `SUPPLEMENTAL_LOG_DATA_MIN=NO`；已查字典确认 SYSTEM 的 DBA 角色带
  `SET CONTAINER` / `ALTER DATABASE` 权限，没有实际改用户库的补充日志开关。

## 本次改动（十四，未发版）：侧栏「＋」对齐 + 设置数据存储改只读展示

用户反馈两处（截图 2026-12-13）：

1. 侧栏空状态的「＋ 新建连接」里，加号明显比文字高，像没对齐。
   - 根因：`web/src/styles.css` 的 `.empty-side .icon { margin: 0 auto 10px; color: var(--border-strong) }`
     也命中了按钮里的小图标（空状态自己的大图标才是直接子元素）：`margin-bottom: 10px` 让图标在
     24px 按钮里被往上顶 5px，颜色也从白色变成灰的。无头浏览器实测偏差正好 5.00px。
   - 修法：选择器改成 `.empty-side > .icon`，只作用于空状态自己的大图标。
   - 验证：`scripts/verify-align-and-storage.mjs` 第 1 组——注入旧规则能复现 5px 偏移，修复后偏差 0.00px，
     图标与文字同色、且都在按钮垂直中心上（截图 `shots/align-empty-sidebar.png`）。

2. 设置 → 数据存储：既然数据目录由程序自动管理、不该手动换，就把更换入口去掉，改成展示关键文件位置。
   - `web/src/components/SettingsDialog.tsx`：删掉「数据目录输入框 + 选择目录 + 保存 + 恢复默认位置」
     与弹窗底部的「保存」按钮；改为只读 `code` 显示当前目录 +「打开目录」「复制路径」，
     下面「关键文件」列表：连接配置 / 密码密钥 / SQL 历史 / 审计日志 / 更新设置 / 驱动目录 / 位置记录。
   - 浏览器模式不再整段提示「不能修改数据位置」：照样显示目录和关键文件，只是没有「打开目录」
     （补一句「请到桌面版里点」）。
   - `server/routes/journal.js` 的 `/api/journal/data-dir` 增加 `secret`（key.bin）、`update`（update.json）、
     `drivers`（drivers/）三个路径；`web/src/api.ts` 同步返回类型。
   - `desktop/main.cjs`：安装目录里的旧自定义位置那条警告改成「已自动改用默认位置 xxx，旧文件需要的话手动复制」，
     不再要求用户「重新选择」。后端 `choose-dir` / `set-dir` / `reset-dir` IPC 保留，只是界面不调用。
   - `web/src/styles.css` 新增 `.settings-path-value`（只读路径块：浅底、等宽、可选中复制）。
   - 文档：`scripts/gen_manual.py` 第 15.1 节按新界面改写；AGENTS.md 记下「别再加回更换入口」。
   - 验证：`node scripts/verify-align-and-storage.mjs` 第 2、3 组（桌面版 / 浏览器模式），
     断言没有选择目录/保存/恢复默认位置、7 行关键文件路径正确；
     截图 `shots/settings-storage-desktop.png`、`shots/settings-storage-browser.png`。

复验命令：`npm run build && node scripts/verify-align-and-storage.mjs`
（脚本自带临时服务和独立数据目录，不碰真实连接配置）。

## 本次改动（十五，未发版）：删除连接要同步到 connections.json

用户反馈：侧栏「⋯ → 删除连接」之后，本机 `connections.json` 也要同步删掉这条。

- 现有流程本来就是同步写盘：`App.tsx` 的 `confirmDelete()` → `DELETE /api/connections/:id`
  → `store.deleteConnection()` → `writeAll()`（先写 `connections.json.<pid>.tmp` 再 `rename`，原子替换）。
  用界面实测（`scripts/verify-connection-delete.mjs` 第 1 组）：删完文件里立刻少一条、`updatedAt` 刷新。
- **真正的坑：`server/store.js` 里有一份进程内缓存 `cache`**。同一个数据目录被两个进程用时
  （桌面版开了两个窗口、或桌面版 + `node server/index.js` 同时跑），
  A 进程删掉的连接，B 进程缓存里还在；B 之后随便改一条连接，`writeAll()` 就拿带旧连接的列表覆盖文件，
  用户看到的就是「删了连接，文件里又回来了」。
  - 修法：去掉缓存，`readAll()` 每次都从盘上读（文件只有几 KB、增删改是低频操作）。
    `writeAll()` 也不再回写缓存。多进程天然一致。
  - 对照验证：把 `store.js` 退回旧版（`git stash push -- server/store.js`）跑同一脚本，
    第 2 组「另一个实例看到 1 条」会失败（实际 2 条），并报「被删的连接复活」；修复版全过。
- 顺带排查到用户机器上**有两个数据目录**，这也会造成「删了但文件没变」的错觉：
  - 安装版（`D:\DBshell\DBShell.exe`）→ `%APPDATA%\DBShell\dbshell-data`
  - `npm run desktop` 开发版 → `%APPDATA%\Electron\dbshell-data`
    （`electron desktop/main.cjs` 直接跑文件，Electron 的默认 app 名是 `Electron`，
    所以 userData 不是 DBShell；`desktop/main.cjs` 的 `legacyDevDataDir()` 就是按这个写迁移来源的）
  - 设置 → 数据存储 现在会直接列出当前 `connections.json` 的完整路径，对照那个看即可。
  - 没改这个命名（开发版和安装版是否共用一份数据是产品取舍，等用户确认再动）。
- 新增 `scripts/verify-connection-delete.mjs`：临时服务 + 独立数据目录，界面点删除，
  校验文件/接口两个实例视角，含「另一个实例新增连接不能把删掉的写回来」这条回归。

## 本次改动（十六，未发版）：全量回归测试清单

按「编译 → 单元 → 页面（不连库）→ 页面（连 MySQL）→ 真库 → Electron → 打包 → 发布工具」
把仓库里的自检脚本排成一份可重复执行的清单：[docs/测试清单.md](docs/测试清单.md)。
2026-12-13 按这份清单全量跑了一遍，**没有发现新的产品 bug**（此前修掉的连接列表缓存问题除外），
顺手修了几个「测试自己过期」的脚本：

- `scripts/test-mssql-driver.mjs` / `scripts/test-sqlite-driver.mjs`：capabilities 断言缺 `rollback`
  （自动回滚扩展到全驱动后 meta 变了），补上后通过。
- `scripts/verify-driver-form.mjs`：还在断言「提醒面板要求手动下载」，
  而界面早已改成「安装驱动（npm 源下载）/ 复制命令 / 选择驱动文件」三种方式，改成断言新文案。
- `scripts/verify-update-electron.mjs`：假更新版本号写死 `0.5.0`，本机版本 0.5.2 时判定「不是新版」，
  更新弹窗根本不出现（表现为找不到 `[data-action="update-download"]`）。
  现在假版本号 = 当前版本 patch + 1，发版后不用再改测试。
- `release/publisher/` 里只有 0.4.4 的轻量版启动器，`verify-publisher-launcher.mjs` 找不到当前版本；
  用 `node scripts/build-publisher-launcher.mjs` 重新生成了 `DBShell发布工具-0.5.2-轻量版.exe`（53 KB）。

实测覆盖（全部通过）：25 个单元测试；9 个不连库页面自检；5 个 MySQL 页面自检；
MySQL/SQLite 真回滚 + MariaDB/TiDB 别名；Oracle 26ai Free 的建表/编辑/DDL/导出（`verify-real-edit-ddl.mjs oracle`）；
Electron 缩放 / Node16 冒烟 / 静默检查 / 更新端到端（源码与 `release/win-unpacked` 打包版各一遍）；
`npm run dist:dir` + `verify-packaged-multi-db`；发布工具网页端与轻量版启动器。
Oracle 的 `SUPPLEMENTAL_LOG_DATA_MIN=NO`，LogMiner 回滚按设计返回「不可用 + 开启步骤」，不算失败；
达梦（无 dmdb）与 SQL Server（无密码）的真实库测试跳过。

## 本次改动（十七，0.5.3 发布）：打包 0.5.3

- 版本号：`package.json` / `package-lock.json` = 0.5.3（`npm version 0.5.3 --no-git-tag-version`）；
  关于弹窗兜底文案 `AboutDialog.tsx` 的 `FALLBACK_VERSION` 同步成 0.5.3。
- 打包命令（本机 GitHub 不可达，必须带镜像）：

  ```bash
  ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
  ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
  npm run dist:win
  ```

- 产物：`release/DBShell-0.5.3-setup.exe`（82,226,569 字节，sha256
  `8e047d41e2e057cd8dfba90a935543b541d9faa0db6ccd93690b32d7817fc9ff`）+ `.blockmap`，
  2026-12-13 22:11 生成；上一版 `release/DBShell-0.5.2-setup.exe` 保留。
- 打包核对：`release/win-unpacked/resources/app/package.json` = 0.5.3；
  内嵌 `dist/assets` 与本地 `dist` 一致（`index-BkONs-cz.js` / `index-D7v29Uzi.css`）。
- 打包版自检：`node scripts/verify-packaged-multi-db.mjs` 通过；
  `DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs`
  通过（当前 0.5.3 → 假新版本 0.5.4，下载/校验/安装参数/保存模式全过）。
- 发布工具轻量版重新生成为 `release/publisher/DBShell发布工具-0.5.3-轻量版.exe`（53 KB）。
- **还没发 Gitee**：`release/latest.json` 待生成（双击「生成更新清单.bat」或
  `node scripts/publish-update.mjs --interactive`），然后走发布工具上传。

## 本次改动（十八，0.5.3 之后，未发版）：Oracle 用户管理权限降级 + 误授权修复

用户反馈两处报错（截图）：编辑用户时 `ORA-01031: 权限不足`；新建用户时 `ORA-00988`。
后者已先修（密码必须用双引号 quoted identifier，见 `quotePassword`）。这次把「权限不足」
一类问题一起修掉，根因有三个：

1. `listUsers` 读 `DBA_USERS` 失败后**又查了一遍 `DBA_USERS`**（回退无效），普通账号必报 ORA-01031。
2. `getUserGrants` 读 `DBA_SYS_PRIVS` / `DBA_ROLE_PRIVS` 失败直接抛错；前端在权限读不到时
   又拿 MySQL 的 `FALLBACK_SERVER_PRIVILEGES` 兜底，于是界面显示 10 项（含 `SYSDBA`）让人勾选。
3. 编辑用户时表单用「该用户已有权限」初始化，保存时把这些权限**全部重新 GRANT**；
   其中 `GRANT SYSDBA` 普通 DBA 授不了 → 又一条 ORA-01031。

修复：

- `server/drivers/oracle.js`
  - 新增 `loadUsers`：`DBA_USERS`（带 oracle_maintained）→ `DBA_USERS` 全量 → `ALL_USERS` 逐级回退，
    回退成功标记 `permissionLimited` + 原因；`listUsers` 返回 `{ users, permissionLimited, limitedReason }`。
  - 新增 `loadGrants`：`DBA_*` 读不到时，若查的是自己就退回 `USER_SYS_PRIVS` / `USER_ROLE_PRIVS`；
    查别人则返回 `permissionLimited`（`available.server` 为空），不再抛 ORA-01031。
  - 新增 `sessionCapabilities`（读 `SESSION_PRIVS` / `SESSION_ROLES` 判断 `canCreateUser` / `canGrant`）；
    可授予清单固定为 9 项，**不含 SYSDBA**（目标用户已有 SYSDBA 时仍会显示，但不可勾选）。
  - `executeUserStatements`：逐条执行失败时带上 `executed` / `failedSql`，错误信息写明
    「前 N 条已执行（用户可能已创建）」，避免只看到一句权限不足。
- `server/routes/connections.js`：`GET /users` 兼容数组与对象两种返回。
- `web/src/components/UserManager.tsx`
  - 列表页显示权限受限提示；权限页在 `permissionLimited` 时显示「当前账号无法读取该用户的权限」，
    不再渲染勾选框（仍然可以改密码 / 锁定，保存时权限不提交）。
  - 兜底清单按驱动区分（Oracle / SQL Server / 达梦），不再把 MySQL 权限清单套给 Oracle；
    目标用户已有但当前账号不能授予的项显示为禁用（灰色）。
  - `buildPayload` 只提交 `available.server` 里的项，避免每次保存重发 `GRANT SYSDBA`。
- `server/drivers/dameng.js`、`server/drivers/mssql.js`：同类降级——列表读不到完整信息时标记
  `permissionLimited`，权限读不到时 `available.server = []`，前端同样禁用勾选。
- `scripts/test-oracle-driver.mjs`：20 项（新增 5 项：ALL_USERS 回退、DBA_USERS 可读、
  权限详情降级、可授予清单不含 SYSDBA、部分执行失败信息）。

验证：

- 真库 SYSTEM：`listUsers` 读到 2 个用户、不限权；`getUserGrants('SYSTEM')` 读到 10 项权限，
  `canGrant=true`，可授予清单 9 项且不含 SYSDBA。
- 真库低权限账号（临时建 `DBSHELL_VIEWER`，只授 `CREATE SESSION`，验证后已 DROP）：
  列表标记受限并回退 `ALL_USERS`（37 个用户）；UI 权限页显示「无法读取该用户的权限」，
  不再出现 ORA-01031 红条；截图 `shots/oracle-users-permissions.png` / `shots/oracle-users-limited.png`。
- `npx tsc --noEmit`、`npm run build`、`test-oracle-driver`（20）、`test-mssql-driver`（21）、
  `test-dameng-loader`（4）全过。

> 注意：`dist/` 已按此修复重建，但 **0.5.3 安装包（22:11 生成）不含这些改动**，要带上需重新
> `npm run dist:win` 出 0.5.4（或重打 0.5.3）。

## 本次改动（十九，0.5.3 之后，未发版）：大 SQL 导入 / 数据库筛选 / 排序规则下拉

用户反馈三项（含截图）：

1. **数据库 SQL 脚本太大导入不了**（弹窗红条 `request entity too large`）
   - 原因：前端整库导入允许 50MB，但 `server/app.js` 的 `express.json` 上限只有 `4mb`，
     4MB 以上的脚本在进路由前就被 413 拦下。
   - 修复：`express.json({ limit: '128mb' })`（前端限制仍是整库 50MB / 单表 20MB，JSON 转义留余量）；
     413 错误在统一错误处理里转成中文提示「请求内容太大（上限 128MB），请拆分 SQL 脚本或文件后再导入」。

2. **SQL 历史 / 操作审计 / 诊断加数据库筛选**
   - `server/audit.js`：`queryHistory` 补上 `database` 过滤（之前只有路由传参、函数没用）；
     `queryHistory` / `queryAudit` 都返回 `databases`（当前时间/类型/连接范围内出现过的库，去重排序），
     这个候选列表**不受 database/keyword 筛选影响**，切到某个库后其它库仍能选回来。
   - `web/src/panels/HistoryPanel.tsx` / `AuditPanel.tsx`：工具栏新增「数据库」下拉（全部数据库 + 候选库），
     选择后请求带 `database`；操作审计表格新增「数据库」列。
   - `web/src/panels/DiagnosePanel.tsx`：顶部下拉改为带「数据库」标签的筛选，默认当前库，
     可切「全部数据库」；慢 SQL / 锁请求带 `database`，binlog / 自动回滚仍用连接上下文库。
   - `server/routes/insight.js`：`resolve()` 区分「没传 database（回退连接默认库）」和
     「显式传空字符串（不限定数据库，诊断页的『全部数据库』）」。
   - 各驱动按库过滤：MySQL 慢 SQL `AND db = ?`、锁按 PROCESSLIST/INNODB_TRX 的线程库映射过滤；
     PostgreSQL 慢 SQL 关联 `pg_database`、锁关联 `pg_locks.database`；
     SQL Server 慢 SQL 用 `DB_NAME(st.dbid)`、会话取 `DB_NAME(s.database_id)`、锁等待取 `resource_database_id`；
     Oracle 慢 SQL 按 `parsing_schema_name`、锁按会话用户名过滤；
     达梦慢 SQL 用 `V$SESSIONS.CURR_SCH` 映射（读不到会话时保持不筛，避免整页空掉），锁按 `CURR_SCH` 过滤。

3. **新建数据库的排序规则改为下拉框**
   - `server/drivers/mysql.js` 新增 `listCollations()`：查 `information_schema.character_sets` +
     `information_schema.collations`（MySQL / MariaDB / TiDB 共用）；`/api/connections/:id/collations`
     返回 `{ charsets, collations }`，`METHOD_LABELS` 补了 `listCollations`。
   - `web/src/components/DatabaseDialog.tsx`：MySQL 系（mysql / mariadb / tidb）的字符集与排序规则
     都改为下拉；默认项显示当前字符集的默认排序规则（如 `默认（utf8mb4_0900_ai_ci）`），
     切换字符集时清空排序规则并按新字符集重算选项；接口失败退回内置常见列表，不会变回输入框。
     顺手修了 MariaDB / TiDB 之前落到 PostgreSQL 分支（显示编码/Collation 输入框）的问题。

验证：

- `npx tsc --noEmit`、`npm run build`
- 新增 `scripts/test-audit-database-filter.mjs`（6 项）：历史/审计按库过滤 + 候选库稳定
- 新增 `scripts/verify-sql-filters-and-collation.mjs`（自带临时服务 + 假 MySQL 接口拦截）：
  5MB SQL 导入落库、历史/审计/诊断下拉筛选、排序规则下拉与 SQL 预览，共 21 项全过；
  截图 `shots/verify-sqlfilters-01-history.png` ~ `04-collation.png`
- 回归：`test-driver-registry` / `test-driver-aliases` / `test-mssql-driver` / `test-oracle-driver` /
  `test-sqlite-driver` / `test-dameng-loader` / `test-ddl-dialects` / `test-export-tables` /
  `test-index-ddl` / `test-dump-dialects` / `test-rollback-*` 全部通过

> 注意：`dist/` 已重建；这些改动**不在** 0.5.3 安装包里，需要重新打包才会带上。

## 本次改动（二十，0.5.4 发布）：打包 0.5.4

- 版本号：`npm version 0.5.4 --no-git-tag-version`，`package.json` / `package-lock.json` = 0.5.4；
  `AboutDialog.tsx` 的 `FALLBACK_VERSION`、AGENTS.md 当前版本同步成 0.5.4。
- 打包命令（本机 GitHub 不可达，必须带镜像）：

  ```bash
  ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
  ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
  npm run dist:win
  ```

- 产物：`release/DBShell-0.5.4-setup.exe`（82,253,159 字节，sha256
  `b8d4faaf7bdf36a17ef27ce50c042ce46d2c98c8ba8baf7c882e49021cb46ac1`）+ `.blockmap`（87,554 字节），
  2026-12-15 08:41 重新生成（覆盖 2026-12-14 的旧 0.5.4 包）；上一版 `release/DBShell-0.5.3-setup.exe` 保留。
- 打包核对：`release/win-unpacked/resources/app/package.json` = 0.5.4；
  内嵌 `dist/assets` 与本地 `dist` 一致（`index-D988SQXE.js` / `index-CT7f3RuX.css`）；
  新增的 `server/sql/content.js`、`server/sql/filter-file.js`、`server/mysql-cli.js` 都在包内。
- 打包版自检：`node scripts/verify-packaged-multi-db.mjs` 通过；
  `DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs`
  通过（当前 0.5.4 → 假新版本 0.5.5，下载/校验/安装参数/保存模式全过）。
- 发布工具轻量版重新生成为 `release/publisher/DBShell发布工具-0.5.4-轻量版.exe`（53,760 字节）；
  `node scripts/verify-publisher-launcher.mjs` 通过。
- **还没发 Gitee**：`release/latest.json` 仍是旧版本（0.4.2），待生成后按「发布新版本的流程」上传。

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
node scripts/verify-connection-activate.mjs # 点侧栏连接切换当前连接，自带临时服务（不碰真实配置）
node scripts/verify-align-and-storage.mjs # 侧栏「＋新建连接」对齐 + 设置数据存储只读展示，自带临时服务
node scripts/verify-connection-delete.mjs # 删除连接后 connections.json 同步 + 两实例共用数据目录，自带临时服务
node scripts/test-rollback-core.mjs + test-rollback-{mysql,oracle,dameng,mssql,sqlite}.mjs  # 回滚单测
node scripts/verify-rollback-ui.mjs     # 自动回滚页 UI，截图 shots/verify-rollback-*.png（需先 build + 起服务）
node scripts/verify-real-rollback.mjs   # 真库回滚（MySQL/SQLite 免密；Oracle/DM/MSSQL 读环境变量）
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

## 本次改动（二十一，未发版）：导出 / 导入进度、连接范围、300MB 导入上限

用户反馈：
1. 导出没有进度，不知道什么时候能导完；并且希望全部导出完才出现文件。
2. SQL 历史 / 操作审计 / 诊断去掉数据库筛选，窗口右上角用红字显示当前连接。
3. 导入大小上限前后端统一改成 300MB。
4. 第一点再加导入进度显示。

实现：
- **导出任务化**（`server/export-jobs.js`）：新增 `/api/export/jobs` 创建任务、
  `GET /api/export/jobs/:id` 轮询进度、`GET /api/export/jobs/:id/download` 完成后下载。
  导出内容先完整写入 `DATA_DIR/export-jobs/*.part`，写完才标 `done`；页面据此显示进度条、
  当前对象、行数 / 字节数，完成后才触发浏览器保存。整库导出进度按表 / 视图 / 函数 / 触发器计数，
  单表导出按行（有行数估算时显示百分比）。任务 30 分钟后清理临时文件。
  - 前端：`web/src/export-job.ts`（轮询 hook + 下载）、`TransferProgress.tsx` 通用进度组件、
    `ExportDialog` 单表导出向导、`ExportDatabaseDialog` 整库导出弹窗。
  - 老的 `/api/export`、`/api/export/database` 流式接口保留兼容，但界面不再使用。
  - `server/dump.js` 增加 `onProgress`（表数据边读边报行数）。
- **导入进度流**：新增原始文本请求体的 `/api/import/database/stream`、`/api/import/stream`，
  响应是 NDJSON：`phase`（解析）→ `start` → `progress`（整库按语句、单表 CSV/JSON 按批次）→
  `result` / `error`。前端 `api.importDatabaseStream` / `api.importDataStream` 解析进度；
  `ImportDatabaseDialog`、`ImportDialog` 显示进度条并锁定关闭。
- **300MB**：`server/config.js` 的 `MAX_IMPORT_MB=300`、`web/src/limits.ts` 同值；
  `express.json` / `express.text` 上限都是 300MB；老的 JSON 导入接口也一起放宽到 300MB。
  新流程用原始 text body，不再把脚本 JSON 转义一遍，避免大文件再多一层内存。
- **历史/审计/诊断**：HistoryPanel / AuditPanel 按当前连接（`connectionId`）查询，去掉数据库下拉；
  DiagnosePanel 去掉数据库下拉，慢 SQL / 锁显式传 `database: ''`（不限定库），binlog / 回滚仍用连接上下文库；
  三块工具栏右上角都显示 `.tool-connection` 红字「当前连接：xxx」。后端仍保留 `database` 参数（测试不动）。

验证：
- `npx tsc --noEmit`、`npm run build`
- `node scripts/verify-sql-filters-and-collation.mjs`：更新为连接过滤 / 红字 / 无数据库下拉，全过
- `node scripts/test-dump-dialects.mjs`、`test-export-tables.mjs`、`test-audit-database-filter.mjs` 全过
- 临时脚本验证：SQLite 整库导出任务（进度、完成标记、下载）、单表导出任务、
  不存在表的失败任务、整库导入进度流、单表 SQL 导入流；MySQL 上验证 1200 行 CSV 分批进度导入 +
  单表导出任务；浏览器走通整库导出 / 单表导出 / 导入进度弹窗（含 300MB 提示）。
  - 已固化为 `scripts/test-transfer-jobs.mjs`（导出任务 / 导入进度流 / 300MB 上限）+
    `scripts/verify-transfer-progress.mjs`（进度弹窗 UI 自检，截图 `shots/verify-transfer-*.png`）。

## 本次改动（二十二，未发版）：导入上限 500MB + 超大 .sql 自动走本机 mysql 命令

用户需求：
1. 导入大小上限前后端改成 500MB；
2. 超过 500MB 的导入自动执行 `mysql -u用户名 -p 数据库名 < file.sql`。

结论：**可行，已按这个做**。但有明确边界（不是所有驱动/格式都能走）：

- 只对 **MySQL 协议家族（mysql / mariadb / tidb）** 生效，只支持 **.sql 脚本**；
  PostgreSQL / SQL Server / Oracle / SQLite / 达梦超限仍只能拆分，CSV / JSON 超限也只能拆分
  （mysql 命令的 `< file.sql` 导入不了 CSV / JSON）。
- 文件路径必须是**运行 DBShell 这台机器上的本地绝对路径**：打包后的桌面版（Electron 22）用
  `<input type=file>` 的 `File.path` 自动带出；浏览器模式（`node server/index.js` + 浏览器）拿不到
  本地路径，弹窗会出现「本机 SQL 文件路径」输入框让用户手工填绝对路径。
- 需要这台机器上有 **mysql 命令行客户端**（PATH 里找得到；Windows 还会去 `Program Files` 下
  MySQL/MariaDB 常见安装目录找；可用 `DBSHELL_MYSQL_CLI` 指定 mysql.exe）。找不到时界面给中文提示。
- `-p` 是交互式输入密码，批处理里不能这么用（会卡住），所以密码写进临时
  `--defaults-extra-file`（`[client] password="..."`，导入结束/失败后删除），
  命令行只带 `--host/--port/--user/--database`，不把密码放进进程参数。
- 桌面版/本地服务是同一台机器，所以路径和 mysql 客户端都满足；如果把服务放到别的机器上用浏览器访问，
  路径和客户端就变成服务端机器的，不属于这个工具的常规用法。
- 命令行导入没有逐条失败清单；失败时把 mysql 的 stderr（最多 4KB）显示在错误框。

实现：
- **上限 500MB**：`server/config.js` 的 `MAX_IMPORT_MB=500`、`web/src/limits.ts` 同值；
  `server/app.js` 的 JSON/text body 上限（`IMPORT_BODY_LIMIT`）跟着变 500MB。
- **新模块 `server/mysql-cli.js`**：
  - `supportsMysqlCliDriver()`、`buildMysqlCliArgs()`、`mysqlDefaultsFileContent()` 可单测；
  - `runMysqlCliImport({ conn, database, filePath, stopOnError, onProgress, signal })`：
    用 `spawn` 直接起 mysql（`shell:false`，Windows `windowsHide`），把文件流 pipe 到 stdin；
    固定 `--protocol=TCP`、`--default-character-set=utf8mb4`；`stopOnError=false` 时加 `--force`
    （和整库导入默认「遇错继续」一致），true 时不加（mysql 默认遇错即停）；
    配置了 SSH 隧道时先 `resolveTarget()` 走本地转发端口；
    页面断开（`res` 的 close 且响应没结束）时 abort 并 kill 子进程；
    进度按已喂进 mysql 的字节数报，`percent` 到 99% 封顶，进程退出才算完成；
    超时不做限制（大文件导入可能几十分钟）。
  - **坑**：在 `--force` 模式下 mysql 有语句报错也会以 0 退出，只在 stderr 打
    `ERROR nnnn (xxxxx) at line N: ...`。所以 `runMysqlCliImport()` 同时检查退出码和
    `mysqlStderrErrorCount(stderr)`，不能只看退出码；否则会把半截失败脚本当成功。
    错误文案会区分「mysql 命令行导入失败（退出码 N）」和「报告了 SQL 错误（已按「遇错继续」执行后续语句）」。
  - 临时选项文件放在 `os.tmpdir()/dbshell-mysql-*`，权限 0600，成功/失败/提前退出后都 `rmSync` 删除。
- **新接口 `POST /api/import/database/cli`**（`server/routes/transfer.js`）：
  JSON 请求体 `{ connectionId, database?, filePath, stopOnError? }`；校验 connection / 驱动 /
  `path.isAbsolute` / 文件存在且是普通文件；响应仍是 NDJSON 进度流
  （`phase` → `start`（totalBytes）→ `progress`（bytes/totalBytes/percent/elapsedMs）→ `result`/`error`），
  最终 result 带 `mode:'cli', exitCode, bytes, durationMs, database`。
- **前端**：
  - `web/src/limits.ts`：500MB + `supportsMysqlCliImport(driver)` / `nativeFilePath(file)` /
    `formatBytes` / `formatDuration`；
  - `web/src/api.ts`：抽了 `streamNdjson()`，`streamImport()` 复用它，新增 `importDatabaseCli()`；
  - `ImportDatabaseDialog`：选文件时先看 `file.size > 500MB`，不读 `file.text()`；
    MySQL 家族显示 mysql 命令行提示 + 路径输入框（Electron 自动带 `File.path`，浏览器提示手工填），
    提交走 `/api/import/database/cli`；非 MySQL 家族直接提示拆分；结果显示「用时 / 文件大小」；
  - `ImportDialog`（单表）：同样的 500MB 分支；只有 `.sql` 能走命令行（以 `stopOnError: true` 提交，
    保持原本遇错即停）；CSV / JSON 大文件直接提示拆分；
  - `styles.css`：`.test-result.err span` 加 `white-space: pre-wrap`，mysql stderr 里的多行错误能换行显示。
- 文档：AGENTS.md 的 300MB 约定替换为 500MB + mysql 命令行边界说明；docs/测试清单.md 同步。

验证（2026-12-15）：
- `npx tsc --noEmit`、`npm run build`
- `node scripts/test-transfer-jobs.mjs`：500MB 上限断言通过
- `node scripts/verify-transfer-progress.mjs`：弹窗显示 500MB，整库导入进度/结果正常
- `node scripts/verify-cli-import-ui.mjs`（新增，自带临时服务 + 假 MySQL 连接 + 501MB 稀疏文件）：
  大文件不读内容直接切 mysql 命令行、浏览器模式手工填路径、提交 JSON 请求、进度/完成页显示正常；
  SQLite 连接大文件提示拆分 —— 全过，截图 `shots/verify-cli-import-*.png`
- `DBSHELL_TEST_DATA=%APPDATA%\DBShell\dbshell-data node scripts/test-mysql-cli-import.mjs`（新增）：
  用已保存的本机 MySQL 连接真跑 `cloud.zz_ui_verify_tmp`（临时建表，结束 DROP）：
  mysql 客户端导入成功、进度事件/结果事件、`stopOnError` 失败报错、`--force` 下出错仍返回 error 且后续语句确实执行、
  缺失文件/相对路径/非 MySQL 驱动返回 400 —— 全过。
- 本机 `mysql` 在 PATH（`D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe`）。
- 未做：没有超过 500MB 的真实 SQL 文件实跑（用 501MB 稀疏文件验证 UI 分支，用真实小文件 +
  本机 MySQL 验证执行链路）；本机 Electron 22 单独验证过 `File.path` 在 `http://127.0.0.1` 页面可用
  （`contextIsolation:true` 下 `input[type=file].files[0].path` 返回真实路径）。
- **未重新打安装包、未发版**；版本号仍是 0.5.4。

## 本次改动（二十三，未发版）：100MB 上限、导入导出提速、表结构/数据选择

用户需求：
1. 导入上限从 500MB 改成 100MB；
2. 按上一轮建议做提速（选定 1+2+3）；
3. 导出和导入 SQL 文件时可以只选表结构、只选数据、或两者都选，加对应的选择按钮。

实现：
- **100MB**：`server/config.js` 的 `MAX_IMPORT_MB=100`、`web/src/limits.ts` 同值；
  >100MB 的 MySQL 系 `.sql` 仍自动走本机 mysql 客户端；≤100MB 的 `.sql` 在 MySQL 系连接上
  也多了一个「用本机 mysql 客户端导入（更快）」开关（默认关）。
- **内容选择（结构 / 数据 / 全部）**：
  - 前端新组件 `web/src/components/ContentModePicker.tsx`（三选一按钮，`all|schema|data`），
    放在整库导出、单表 SQL 导出、整库导入、单表 SQL 导入四个弹窗；
  - `web/src/types.ts` 新增 `ContentMode`；`api.ts` 的导入/导出参数都带 `contentMode`。
  - 服务端 `server/sql/content.js`：`normalizeContentMode` / `classifyStatement` / `filterStatements`。
    分类：数据=INSERT/REPLACE/UPDATE/DELETE/MERGE/LOAD/COPY/TRUNCATE/CALL；
    结构=CREATE/ALTER/DROP/RENAME/COMMENT/GRANT/REVOKE/DECLARE（Oracle/达梦的
    `BEGIN ... EXECUTE IMMEDIATE` 匿名块算结构）；SET/USE/事务/LOCK/SELECT 等上下文两种模式都保留；
    MySQL `/*!...*/` 可执行注释会拆开按里面关键字分类。
  - 顺手修了 `server/sql/split.js` 的 `isBlankSql`：原来把 `/*!40101 SET ... */` 这种只有可执行注释的
    语句判成空白丢掉，现在 MySQL 可执行注释算非空（mysqldump 的 SET 不再丢）。
  - 导出：`dumpDatabase(..., { contentMode })` 和单表 `writeTableExport(..., contentMode)`；
    只表结构只写 DROP/CREATE/视图/函数/触发器；只数据只写 INSERT（MySQL 只保留 `USE`，不写 CREATE DATABASE）；
    单表结构用 `buildTableExportSchema()`。
  - 导入：页面内用 `filterStatements`；mysql 客户端路径非 all 时用 `filterSqlFile` 流式过滤成临时 SQL，
    再交给 mysql（临时文件导入结束删除，进度按原始文件大小换算）。
    `filterSqlFile` 基于 `createSqlLineSplitter`（逐行增量拆分，支持 DELIMITER / 引号 / 注释 / PG $tag$，
    不把整份大文件读进内存；语句和分隔符分行输出，避免行尾 `--` 注释吃掉分隔符）。
- **导出 SQL 多行 INSERT**：`server/transfer.js` 的 `createWriter('sql').rows()`；
  MySQL/PG/MSSQL/SQLite 合并成多行 `INSERT`（每批默认 500 行），Oracle/达梦保持单行；
  表名和列清单在 writer 创建时预计算（原来每行重拼两次）；整库/单表导出都用 `writer.rows()`。
  `test-sql-content.mjs` 锁住。
- **整体事务开关**：两个导入弹窗的 SQL 模式都有（默认关）；整体事务下遇错即停并回滚。
  - 页面内：`executeImportStatements({ transaction:true })` 用 BEGIN/COMMIT/ROLLBACK，任一失败回滚，
    结果带 `rolledBack` / `committed`；
  - mysql 客户端：`--init-command=SET autocommit=0` + 文件末尾追加 `DELIMITER ;` / `COMMIT;`，
    不加 `--force`；失败时 mysql 退出、连接关闭回滚未提交事务（错误提示带「整体事务未提交…」）。
    实测过 START TRANSACTION 在 DDL 隐式提交后会让 DDL 之后的 INSERT 也变成自动提交，
    所以改成 session 级 `SET autocommit=0`：DDL 本身回滚不了，但 DDL 之后的 DML 仍能回滚。
  - 界面提示：MySQL 系 DDL 会隐式提交，脚本里自带 COMMIT/ROLLBACK 会打断事务。
- **其他小修**：
  - 导出弹窗 `ExportDatabaseDialog` 不再打开即自动开始，先选内容再点「开始导出」；
  - 单表导出向导选 SQL 格式时显示内容选择；单表 SQL 导入向导也显示内容选择和整体事务；
  - mysql 客户端导入会跳过 UTF-8 BOM（读取时从第 3 字节开始，否则 mysql 可能把 BOM 当 SQL）；
  - `server/routes/transfer.js` 的 `/import`、`/import/database`、`/import/database/stream`、`/import/stream`
    都接 `contentMode` / `transaction`（legacy 接口不传时默认 all / false）；
  - 测试相关：`test-transfer-jobs` 增加导出/导入内容模式、整体事务；`test-mysql-cli-import` 增加
    CLI 内容过滤、整体事务、BOM；新增 `test-sql-content`；新增/更新 `verify-cli-import-ui` 与
    `verify-transfer-progress` 的 UI 断言；`test-dump-dialects` 增加内容模式和单表结构用例。

验证（2026-12-15）：
- `npx tsc --noEmit`、`npm run build`
- `node scripts/test-sql-content.mjs`（11 项）；`node scripts/test-dump-dialects.mjs`（10 项）；
  `node scripts/test-export-tables.mjs`（7 项）；`node scripts/split-test.mjs`（8 项）
- `node scripts/test-transfer-jobs.mjs`（导出内容 / 导入内容 / 整体事务 / 100MB 上限）
- `DBSHELL_TEST_DATA=%APPDATA%\DBShell\dbshell-data node scripts/test-mysql-cli-import.mjs`：
  用已保存的本机 MySQL 连接（`cloud.zz_ui_verify_tmp` 临时表，结束 DROP）跑真 mysql 客户端：
  含只表结构/只数据过滤、整体事务失败回滚/成功提交、BOM 文件；全部通过。
- `node scripts/verify-transfer-progress.mjs`、`node scripts/verify-cli-import-ui.mjs`：
  导出弹窗先选后导、内容选择、101MB 稀疏文件自动 CLI、小文件手动勾选 CLI、整体事务勾选、SQLite 提示；全部通过。
- `node scripts/verify-sql-filters-and-collation.mjs`：legacy 导入接口回归通过。
- 2026-12-15 08:41 重新打包为 `release/DBShell-0.5.4-setup.exe`（82,253,159 字节，sha256
  `b8d4faaf7bdf36a17ef27ce50c042ce46d2c98c8ba8baf7c882e49021cb46ac1`）+ `.blockmap`（87,554 字节），
  覆盖旧 0.5.4 包；版本号仍是 0.5.4。打包版自检 `verify-packaged-multi-db.mjs` 通过；
  `DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs` 通过。
  `release/latest.json` 没动（仍是旧版本），未发版。
- 已知边界：Oracle/达梦多行 INSERT 仍按单行；`--force` + 整体事务不可组合（整体事务强制遇错即停）；
  命令行导入的失败明细仍只有 stderr；100MB 以内的页面内导入仍会把文件读进内存。

## 本次改动（二十四，未发版）：侧栏自动加载 / 右键连接菜单 / 搜索刷新 / 复制到表中

用户需求：
1. 每次进入都要手动点「刷新库列表」才出现数据库和表；
2. 右击数据库连接也要显示「…」按钮那份菜单；
3. 搜索表之后，删除表、新增表等操作左边列表不会更新；
4. 表编辑按钮那一行加「复制到表中」按钮：选目标表，把选中的行复制进去；删掉最右边的 CSV 按钮。

实现：
- **侧栏自动加载**（`web/src/components/Sidebar.tsx`）：原来只在 `activeConnId` 变化时读库列表，
  点开别的连接的箭头会永远停在「正在读取数据库列表…」。现在把所有已展开的连接收集成
  `openConnIds`，用 effect 逐个 `onLoadDatabases(id)`（已加载/加载中会被 App 里的 guard 跳过）；
  展开库后自动读表是原有逻辑，未动。
- **右键连接菜单**：`openConnMenu(conn, x, y)` 改成收坐标；`…` 按钮用按钮矩形算位置，
  连接行 `onContextMenu` 用鼠标坐标，右键与按钮菜单项完全一致。
- **搜索结果刷新**：
  - 搜索 effect 的依赖加上 `refreshSignal`，建表/删表/复制表/索引/清空/改连接/导入 SQL 后重查；
  - `App.tsx` 新增 `isDdlSql()`：在 SQL 编辑器里执行成功 DDL（CREATE/ALTER/DROP/RENAME/TRUNCATE，
    整体事务回滚则不算）时 `setRefreshSignal(+1)` + `loadDatabases(connId, true)`；
  - `ImportDatabaseDialog` 的 `onDone` 也 bump `refreshSignal`（SQL 导入可能建表/删表）。
- **复制到表中**：
  - 后端 `POST /api/rows/insert-many`（`server/routes/rows.js`）：`{ connectionId, database, schema,
    table, columns, rows }`，columns 与每行值一一对应、值全走绑定参数；上限 5000 行；
    实际导出了 `bulkInsert` 的驱动（MySQL / MariaDB / TiDB / PostgreSQL）走一个事务的多值 INSERT，
    其它驱动逐行走 `driver.insertRow`。注意 `getDriver()` 的 Proxy 会把没实现的方法补成 501 兜底，
    所以用 `hasOwnProperty(driver, 'bulkInsert')` 判断（`typeof` 永远是真）。失败时中文报错带
    「第 N 行插入失败（前 M 行已写入）」，并写审计 `op: insert`（只留前 3 行 sample）。
  - 前端新组件 `web/src/components/CopyRowsDialog.tsx`：Modal 里选当前库的表（过滤掉视图，
    可搜索/刷新），选中后读目标表列，按列名（先精确再大小写不敏感）匹配来源列，显示将写入/忽略的列；
    无同名/无目标表时禁用「复制 N 行」。
  - `ResultPane.tsx`：`resultButtons` 删掉 CSV 按钮（`exportRows` / `downloadCsv` 引用一并删掉），
    新增「复制到表中」按钮（有选中的行就只用选中的，没选就是全部行；选中的只有未保存新行时 toast 提示）；
    新增可选 prop `onRowsCopied`。
  - `App.tsx`：`onRowsCopied` 里 bump `refreshSignal`，并重跑已打开的目标表标签（马上看到新行）。
  - 样式：`styles.css` 末尾 `.copy-rows-summary` / `.copy-target-*` / `.copy-map*`（弹窗宽 560）。
- 测试：新增 `scripts/verify-sidebar-copy-rows.mjs`（自带临时服务 + 两个 SQLite 连接）——
  非当前连接点箭头自动出库/表、右键连接菜单 6 项、搜索中 CREATE 后结果出现新表、右键删表后结果消失、
  CSV 按钮不存在、复制到表中（选中 2 行 → 列名映射 → 写入 dst_a 且忽略多余列）、目标表标签自动刷新。

验证（2026-12-15）：
- `npx tsc --noEmit`、`npm run build`
- `node scripts/verify-sidebar-copy-rows.mjs`（新增，全过，截图 `shots/verify-sidebar-copy-rows*.png`）
- `node scripts/verify-connection-activate.mjs`、`node scripts/verify-align-and-storage.mjs`、
  `node scripts/verify-sqlite-ui.mjs`、`node scripts/verify-table-filter.mjs`（全过）
- 用本机 MySQL 临时表 `cloud.zz_ui_verify_tmp` 单独调过 `/api/rows/insert-many`：
  3 行多值 INSERT 成功；重复主键整批回滚（count 不变）；行值个数不对返回 400；结束已 DROP。
- **未重新打安装包、未发版**；版本号仍是 0.5.4。

## 本次改动（二十五，未发版）：表数据页去掉 200 行预览限制

用户反馈：把 `检验子项.csv` 转成的 SQL 导入后（青山体检 / `lyhms` / `hm_tgt`，新增 246 行，
id 100305–100550，整表 926 行），DBShell 里看不到新数据；原因是表「数据」页固定
`SELECT ... LIMIT 200`（无 ORDER BY，按主键顺序取前 200 行），新数据 id 很大排在后面。
用户要求：不要这个限制，直接显示所有数据。

实现：
- `web/src/api.ts` 的 `buildPreviewSql`：`limit` 参数改为可选，不传/传 0 就不拼
  LIMIT（MySQL/SQLite/PG 等）、`TOP n`（SQL Server）或 `ROWNUM <= n` 外壳（Oracle/达梦）；
  传了正数仍按原样加限制（保留给后续分页用）。
- `web/src/App.tsx`：表标签的打开 / 刷新 / 过滤查询都不再传 `200`；
  `openTableTab` 的 `buildPreviewSql(...)` 调用本来就没传 limit，现在直接变成取全表。
- 服务端没有任何改动：表数据页现在走普通 `SELECT *`，仍受全局单次查询行数保护
  （`server/config.js` 的 `MAX_ROWS` 默认 5000，`DBSHELL_MAX_ROWS` 可调，最大 50000；
  `routes/query.js` 的 `MAX_TOTAL_ROWS=20000` 封顶），超过时仍是原有的截断提示条。
  hm_tgt 的 926 行、一般字典表都能完整显示。
- 新增 `scripts/verify-table-all-rows.mjs`（自带临时服务 + 350 行 SQLite 表）：
  请求里表预览 SQL 不含 LIMIT、状态栏 350 行、滚到底能看到第 350 行、过滤栏仍能筛出 10 行。

验证（2026-12-15）：
- `npx tsc --noEmit`、`npm run build`
- `node scripts/verify-table-all-rows.mjs`（新增，全过）
- `node scripts/verify-sidebar-copy-rows.mjs`、`node scripts/verify-table-filter.mjs` 回归通过
- 用真实数据（青山体检 / `lyhms` / `hm_tgt`，926 行）打开表数据页确认整表加载、滚到第 926 行、无截断提示。
- 2026-12-15 13:35 用 `npm run dist:win`（带 npmmirror 镜像）打成
  `release/DBShell-0.5.4-setup.exe`（82,255,664 字节，sha256
  `24b46dad9525ffc0725b05a4871917db100f097b1d431ff495aacf3f622770ef`）+ `.blockmap`（87,611 字节）；
  `release/win-unpacked/resources/app/package.json` 版本 0.5.4，打包内 dist 哈希与工作区 dist 一致；
  `node scripts/verify-packaged-multi-db.mjs` 通过。**未发版**（`release/latest.json` 没动）。

## 本次改动（二十六，未发版）：「复制到表中」可切换目标库

用户反馈：希望把 `lyhms` 库里选中的行复制到同一个连接里 `lyqms` 库的表里。

- 后端 `POST /api/rows/insert-many` 本来就收 `database` + `schema`，`resolveTarget` 直接透传，
  MySQL / PostgreSQL 的 `bulkInsert` / `insertRow` 都按 `body.database` 取连接池，
  所以缺的只是前端入口。
- `web/src/components/CopyRowsDialog.tsx`：
  - 新增「目标库」下拉（`data-action="copy-target-database"`）：进弹窗时用
    `api.listDatabases(connectionId)` 读取同一个连接里的库，默认当前库（来源库）；当前库不在返回里
    也会补进去；读库列表失败时退回只显示当前库，并在旁边给出提示。
  - 目标表列表、目标表列读取、`insert-many` 的 `database` 全部改用目标库；切换目标库会清掉
    已选中的目标表和列映射。
  - `onDone` 增加 `database`；`web/src/components/ResultPane.tsx` 把目标库透传给 `onRowsCopied`，
    App 里「已打开的目标表标签自动刷新」按 `connectionId + 目标库 + 表名` 匹配。
  - 跨库时 toast 显示 `目标库.表名`；样式在 `web/src/styles.css` 的 `.copy-target-database*`。
- 验证：`scripts/verify-sidebar-copy-rows.mjs` 增加第 5 组。SQLite 没有多库，测试里拦截
  `/api/connections/:id/databases` 的响应补一个假库 `other`，验证下拉出现它、切库后
  `/tables` 请求带 `database=other`、`insert-many` 的 body 里 `database` 也是 `other`、
  行仍按列名写进目标表（临时 SQLite 文件，不碰真实库）。截图见
  `shots/verify-sidebar-copy-rows-dialog.png`。
- 验证命令：`npx tsc --noEmit`、`npm run build`、`node scripts/verify-sidebar-copy-rows.mjs`（全过）。
- **未重新打安装包、未发版**；版本号仍是 0.5.4。

## 本次改动（二十七，未发版）：启动不自动打开第一个连接

用户要求：1）「复制到表中」的目标库默认为当前库；2）软件打开时不要默认打开第一个连接。

- 第 1 点本来就按这个实现：`CopyRowsDialog` 的 `targetDatabase` 初始值是来源标签页的
  `database`（当前库），每次重新打开弹窗都会重新按当前库初始化；切换目标库后只是本次会话内生效。
  `verify-sidebar-copy-rows.mjs` 的第 5 组断言了「目标库默认是来源库 main」，也是在前一次弹窗
  关掉后重新打开时验证的。
- 第 2 点改 `web/src/App.tsx` 的 `loadConnections`：原来 `activeConnId` 为空时会兜底选
  `connections[0]`，而 Sidebar 的 effect 又会在 `activeConnId` 变化时自动展开该连接并读库，
  所以一启动就打开第一条连接。现在只在「之前选中的连接还存在」时才保留 `activeConnId`，
  否则保持 `null`：启动时侧栏所有连接都折叠、没有高亮连接、不读库；点连接/标签后才成为当前连接。
  `handleSaved` 新建/编辑连接后仍然会主动 `focusConnection`，不受影响。
- 测试同步：
  - `scripts/verify-sidebar-copy-rows.mjs` 新增第 0 组：启动时没有 `.conn-row.active`、
    树里没有任何 `db` 节点；随后显式点连接 A 再验证自动加载/展开逻辑。
  - `scripts/verify-table-all-rows.mjs` 等测试原来依赖「启动自动展开第一条连接」，改成先
    `click('.conn-row')` 再展开库。
  - `verify-connection-activate.mjs` 本来就先点连接，无需改。
- 验证：`npx tsc --noEmit`、`npm run build`、
  `node scripts/verify-sidebar-copy-rows.mjs`、`node scripts/verify-table-all-rows.mjs`、
  `node scripts/verify-connection-activate.mjs`（全过）。
- **未重新打安装包、未发版**；版本号仍是 0.5.4。

## 本次改动（二十八，0.5.5 打包）：打包 0.5.5

- 版本号：`npm version 0.5.5 --no-git-tag-version`，`package.json` / `package-lock.json` = 0.5.5；
  `AboutDialog.tsx` 的 `FALLBACK_VERSION`、AGENTS.md 当前版本同步成 0.5.5。
- 打包命令（带 npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`、
  `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`、`npm run dist:win`。
- 产物：`release/DBShell-0.5.5-setup.exe`（82,256,030 字节，sha256
  `0521b17aa89e270526ebbe8cc47b2a9afcfacaa04b049e4fccc2bda3f27e90df`）+
  `release/DBShell-0.5.5-setup.exe.blockmap`（87,469 字节）；旧的 0.5.4 安装包保留。
- 含 0.5.4 之后的改动：
  - 「复制到表中」可选择同一连接里的其它目标库（默认当前库）；
  - 启动不再默认选中/展开第一条连接；
  - 上一版 0.5.4 的所有内容（目标库切换依赖的 `insert-many` 接口、侧栏自动加载、表数据页整表显示等）。
- 打包核对：`release/win-unpacked/resources/app/package.json` 版本 0.5.5；打包内
  `dist/assets/index-DK58LntW.js`（944,937 字节）与 `index-DthjM-Dy.css`（74,857 字节）
  与工作区 `dist/assets` 一致；`node scripts/verify-packaged-multi-db.mjs` 通过。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；打包前跑过
  `verify-sidebar-copy-rows.mjs`、`verify-table-all-rows.mjs`、`verify-connection-activate.mjs` 全过。
- **未发 Gitee**：`release/latest.json` 尚未生成（`npm run publish-update` / 发布工具待用）。

## 本次改动（二十九，未发版）：结构列区可调 / 视图私有注释 / 标签栏溢出

用户反馈三点：结构页「列」不要固定高度；视图要能加本机私有注释列和视图注释名并在侧栏显示；
标签开太多时后面内容完全看不到。

- 结构页列区（`StructurePanel.tsx`、`styles.css`）：
  - `.struct-columns-wrap` 不再固定 `max-height: 360px`，默认高度随内容完整展开；也可拖底部
    `.struct-height-resizer`（`data-action="resize-structure-columns"`）在 120–4000 之间调整；
    拖动的高度按对象存
    `localStorage` 的 `dbshell.structure-columns-height.v1:<conn>:<db>:<schema>:<table>`；
    双击手柄清除记录恢复自动高度。列宽拖动保留，视图的「私有注释」列也可拖宽。
- 视图私有注释（`web/src/view-annotations.ts`、`StructurePanel.tsx`、`Sidebar.tsx`）：
  - 只对本机可见、不写数据库：桌面版存 `DBSHELL_DATA/view-annotations.json`
    （`desktop/main.cjs` 的 `dbshell:view-annotations:get/set` IPC + `desktop/preload.cjs` 暴露
    `getViewAnnotations` / `setViewAnnotation`），浏览器版存 `localStorage`
    `dbshell.view-annotations.v1`。键 = `JSON.stringify([connectionId, database, schema, view])`。
  - 结构页视图属性有「视图注释名」输入框（`data-action="view-private-alias"`），
    列列表最后新增「私有注释」列（`data-view-column-note="列名"`）；只有 `detail.type === 'view'`
    才显示。侧栏视图名后显示 `tree-private-alias`。旧版 preload / 测试桩没有注释接口时自动回退
    到浏览器本地存储（`annotationDesktopApi()`），不会让界面崩。
  - 设置 → 数据存储的关键文件新增桌面版 `view-annotations.json`（`server/routes/journal.js`、
    `SettingsDialog.tsx`）。
- 标签栏（`App.tsx`、`styles.css`）：
  - `.tabbar-scroll` 横向溢出时（ResizeObserver + 窗口 resize 检测）右侧显示左右翻页和「全部标签」
    菜单（`Menu` 列出全部 tab，点击切换）；当前激活标签切换/新建标签后自动滚入视野。
  - `.tab-plus` 从滚动区移到 `.tabbar-actions`，标签多时「新建查询」不会被挤出视野。
  - 标签溢出时隐藏滚动条但仍可横向滚动；右键关闭、拖拽排序、关闭全部行为保持原样。
- 自检：
  - `scripts/verify-sidebar-copy-rows.mjs` 第 6、7 组新增：列区拖动高度、视图私有注释写入
    localStorage/侧栏显示/刷新后仍在、标签溢出控件和全部标签菜单、激活标签可见；
    截图 `shots/verify-view-private-annotation.png`、`shots/verify-sidebar-copy-rows.png`。
  - 新增 `scripts/verify-view-annotations-desktop.mjs`：真实 Electron 临时数据目录 → preload
    写入 → 检查 `view-annotations.json` → 杀掉进程重启 → 再读回，验证随机端口/重启后不丢。
  - 验证：`npx tsc --noEmit`、`npm run build`、上述两个验证脚本、
    `node scripts/verify-align-and-storage.mjs` 全过。
- 这三项改动已在 2026-12-17 16:35 重新打包进 0.5.5（覆盖 15:14 的旧 0.5.5 包，见「本次改动（三十）」）；
  版本号仍是 0.5.5。

## 本次改动（三十，0.5.5 重打包）：把结构 / 视图注释 / 标签栏改动打进 0.5.5
- 版本号保持 0.5.5（用户要求按 0.5.5 重新打包）；`package.json` / `package-lock.json` 未改动。
- 打包命令（npmmirror 镜像）：`npm run dist:win`。
- 产物：`release/DBShell-0.5.5-setup.exe`（82,258,109 字节，sha256
  `57f134a82d58a8d24d8b672d92f37f95c62b9da8a4b08ae48c75e4a50a033950`）+
  `.blockmap`（87,474 字节），覆盖了 2026-12-17 15:14 的旧 0.5.5 包；`release/latest.yml` 已自动更新为 0.5.5。
- 包含本次 0.5.5 重打前的全部改动：目标库切换、启动不自动打开第一条连接、结构列区自动/可调高度、
  视图私有注释（桌面版 `view-annotations.json` / 浏览器 localStorage，不写数据库）、
  标签栏溢出导航（左右翻页、全部标签菜单、激活标签自动可见、「+」固定在操作区）、
  `verify-sidebar-copy-rows` 新增的列区/注释/标签断言。
- 打包核对：`release/win-unpacked/resources/app/package.json` 版本 0.5.5；打包内
  `dist/assets/index-BTo0MWFH.js`（951,457 字节）与 `index-DBPwpiB4.css`（76,086 字节）与工作区一致；
  `node scripts/verify-packaged-multi-db.mjs` 通过。
- 验证：`npx tsc --noEmit`、`npm run build`、`verify-sidebar-copy-rows.mjs`（新增「+」不被挤掉断言）、
  `verify-align-and-storage.mjs`、`verify-view-annotations-desktop.mjs` 全过。
- **未发 Gitee**：`release/latest.json` 尚未生成；本次只重打了 Windows 安装包，未改版本号。

## 本次改动（三十一，未发版）：导入文件转换

需求：顶栏加「导入文件转换」，传入类似 `病理部位.xlsx` 的文件，按所选工作表和转换类型生成对应文件。
用户确认：先做 SQL / CSV / JSON / Excel 四种；处理方式三选一——生成后直接导入数据库、生成文件、
生成可复制数据库插入语句——**SQL 目标显示三种，其他目标只显示前两种**；生成文件时弹保存框；
兼容 `.xls`；直接导入**只写已有表**，不自动建表。

实现：
- 顶栏（`web/src/App.tsx`）新增常驻入口 `data-action="open-convert"`，不依赖连接/能力；
  弹窗 `web/src/components/ConvertDialog.tsx` 一次完成：选文件（`.xlsx/.xls/.xlsm/.csv/.tsv/.json`，
  单文件 50MB）→ 选工作表 / 表头行（自动识别，可手动改 / 无表头）→ 列（改列名、勾选、类型自动/文本/
  数字/日期；无表头列默认不勾选）→ 前 20 行预览 → 目标格式 → 处理方式。
- 服务端 `server/convert.js`：解析与输出核心。xls/xlsx/xlsm 用 SheetJS CE 0.20.3 读
  （`package.json` 的 `xlsx` 是官方 tarball `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`，
  不用 npm 上的 0.18.5）；CSV/TSV 用 `parseCsv`、JSON 用 `parseJson`（要求对象数组或 `{ rows }`）；
  输出复用 `transfer.js` 的 `createWriter`（SQL 方言、CSV 引号与 BOM、JSON、XLSX）。
  日期按 SheetJS 的 UTC 字段格式化（`formatDateValue`）；`048` 这类前导零数值/文本保留为字符串；
  空行过滤、无表头列名 `col_N`、重名列按 `名字_2` 去重；表头行以上忽略；空工作表标记为空。
  单表有效数据上限 10 万行、500 列；支持 `auto/text/number/date` 列类型覆盖。
- 路由 `server/routes/convert.js`（挂在 `/api`）：
  - `POST /api/convert/uploads?fileName=...`（`application/octet-stream` 原始二进制，50MB 上限）；
    只在内存里缓存解析后的工作簿 30 分钟（最多 8 个），不往数据目录写副本。
  - `POST /api/convert/preview`：`{ uploadId, sheet, headerRow }` → 列定义、前 20 行、行数。
  - `POST /api/convert/run`：`delivery=file` 返回文件字节（`Content-Disposition`），
    `delivery=content` 返回 SQL 文本（复制用，xlsx 不支持），`delivery=rows` 返回规范化列名与值。
  - `server/app.js` 挂路由；413 对 `/api/convert` 给「文件太大（上限 50MB），请拆分后再转换」。
- 处理方式：
  - **生成文件**：点击「转换并保存…」先在用户手势里弹保存框——桌面走新增 IPC
    `desktop/main.cjs` `dbshell:convert:choose-save-path`（系统保存框，返回一次性 token，
    10 分钟过期）/ `dbshell:convert:write-save-file`（只允许写 token 对应路径，base64 内容写入）；
    preload 暴露 `chooseConvertSavePath` / `writeConvertFile`（`desktop/preload.cjs`、
    `web/src/desktop-api.ts`）。浏览器用 `showSaveFilePicker`（`web/src/convert-save.ts`），
    不支持时退回浏览器下载。默认文件名 `<源文件名>_<工作表>.<ext>`，默认目录为源文件所在目录（桌面）。
    取消保存框直接返回，不发起转换；同名覆盖由系统保存框确认。
  - **生成后直接导入数据库**：目标选连接 / 数据库 / 已有表（`listDatabases` / `listTables` /
    `listColumns`），按列名匹配目标表列并给出 ok/warn 标记；直接导入走
    `POST /api/rows/insert-many`（每批 5000 行，`api.insertManyRows`；MySQL/PG 走 bulkInsert，
    其他驱动逐行 insertRow）。PostgreSQL / Oracle / 达梦按大小写敏感匹配目标列名，其余不区分。
    不建表；不保存文件；导入中显示进度，成功后刷已打开的目标表标签（`App.tsx` 的 `onImported`）。
  - **生成可复制数据库插入语句**：仅 SQL 目标显示；生成后弹「数据库插入语句」窗口显示完整 SQL，
    「复制全部」写入剪贴板；支持选择方言（MySQL/MariaDB/TiDB、PostgreSQL、SQL Server、Oracle、
    达梦、SQLite）和表名；只生成 INSERT（不推导 CREATE TABLE）。
- 其他：`web/src/types.ts` 新增转换类型；`api.ts` 新增 5 个转换方法；`limits.ts` 加 50MB 常量；
  `styles.css` 加 `.convert-*` 样式。

验证（2026-12-17）：
- `npx tsc --noEmit`、`npm run build` 通过。
- 新增 `scripts/test-file-convert.mjs`：74 项检查全过（核心 + 接口）；覆盖 xlsx/xls 读取、
  CSV/JSON 输入、表头自动识别（标题行后第 2 行）、首列无表头、`048` 前导零、日期/引号/换行、
  MySQL/PG/SQL Server/Oracle 方言 SQL、CSV BOM/转义、JSON、XLSX 往返、列类型覆盖、
  错误路径；接口上传/预览/文件/文本/rows 与 SQLite 直接导入 100 行（含 048 校验）。
- 新增 `scripts/verify-file-convert-ui.mjs`（无头 Chrome、自带临时服务 + 临时 SQLite）：
  无连接入口可用、SQL 三种/CSV 两种处理方式、无连接禁用直接导入、xlsx 与 xls 上传、工作表切换、
  表头自动识别、无表头列默认不勾选、预览 048、直接导入已有表（查库 100 行、048 存在）、
  PostgreSQL 方言复制 SQL（剪贴板）、模拟保存框保存 SQL/CSV 与取消保存——37 项全过；
  截图 `shots/verify-file-convert-*.png`。
- 新增 `scripts/verify-file-convert-desktop.mjs`（真 Electron + 临时数据目录）：
  preload 暴露两个保存接口、无效 token 的 IPC 写入返回失败、桌面页面有入口——5 项全过。
- `scripts/compat-node16.cjs` 增加转换冒烟：Electron 22 / Node 16 下 xlsx 与 xls 都能解析并生成 SQL。
- 用本机真实文件抽查表头识别：`病理部位.xlsx`（病理部位 / 国家 / 数坤套餐等）自动识别结果正确：
  `病理部位.xlsx` Sheet1 为 100 行（首列无表头）、Sheet2 为空；带标题行的工作表识别到第 2 或第 4 行表头。
- 该功能已在 2026-12-17 20:31 重打进 0.5.5 安装包（见本次改动（三十二））；仍未发版、未更新 Gitee。

已知限制：xls 只读不写；一次只处理一个工作表（多表请逐个转换）；不生成 CREATE TABLE；
直接导入目标表必须已存在；JSON 输入只支持对象数组或 `{ rows }`；浏览器没有
File System Access API 时只能用浏览器下载（桌面版始终走系统保存框）。
`xlsx` 依赖指向 SheetJS 官方 CDN 的 tarball，重新 `npm install` / `npm ci` 时需要能访问
`https://cdn.sheetjs.com`；离线环境需保留 npm 缓存或把该包 vendoring。

## 本次改动（三十二，0.5.5 重打包）：把导入文件转换打进 0.5.5

用户要求「打包成 0.5.5」：版本号保持 0.5.5，不升版本、不改 package.json / package-lock.json 的版本字段；
把当前工作区（含导入文件转换）重新打成安装包，覆盖 16:35 的旧 0.5.5 包。

- 打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`
  `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` `npm run dist:win`
  （`npm run build` + `electron-builder --win nsis`）。
- 产物：`release/DBShell-0.5.5-setup.exe`（83,563,903 字节，sha256
  `f2d2e7be9fa36262174c23cba2f7ac3fdcde83e19fb4b8df893e0728f6c00c90`）+
  `release/DBShell-0.5.5-setup.exe.blockmap`（88,753 字节，sha256
  `51f769cc32e7588e8fff7d0228a03fdd918149c47f2bac5fd39d3c0a9ed9730e`）；
  2026-12-17 20:31 生成，覆盖 16:35 的旧 0.5.5 包。
- 包含内容：导入文件转换（`server/convert.js` / `server/routes/convert.js` / `ConvertDialog.tsx`、
  桌面保存框 IPC、`xlsx` 依赖）以及此前 16:35 包里的目标库切换、启动不自动打开第一条连接、
  结构列区可调高度、视图私有注释、标签栏溢出导航与「+」固定等。
- 打包核对：`release/win-unpacked/resources/app/package.json` 版本 0.5.5 且依赖含 `xlsx`；
  包内 `node_modules/xlsx`、`server/convert.js`、`server/routes/convert.js` 都存在；
  包内 `dist/assets/index-BN9gOO6j.css`（79,038 字节）与 `index-Cy72PAp1.js`（976,926 字节）
  和工作区 `dist/assets` 一致。
- 验证：
  - `node scripts/verify-packaged-multi-db.mjs` 全部通过（打包版 8 种类型页、达梦入口）。
  - 新增 `scripts/verify-packaged-convert.mjs`：启动 `release/win-unpacked/DBShell.exe`（临时数据目录），
    通过打包版内部服务上传 xlsx → 预览（100 行、保留 `048`）→ 生成 SQL，并通过 CDP 确认页面有
    「导入转换」入口、能打开弹窗、preload 保存桥存在、无效 token 的写入 IPC 返回失败——7 项全过。
  - 开发版回归（打包前）：`npx tsc --noEmit`、`npm run build`、`test-file-convert.mjs`（74 项）、
    `verify-file-convert-ui.mjs`（37 项）、`verify-file-convert-desktop.mjs`（5 项）、
    `test-transfer-jobs.mjs`、`verify-transfer-progress.mjs`、`verify-sidebar-copy-rows.mjs`、
    `verify-align-and-storage.mjs`、`scripts/compat-node16.cjs` 全部通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成；版本号仍是 0.5.5。

## 本次改动（三十三，未发版）：导入文件转换只出 SQL + 目标表列映射

需求（2026-12-18）：
- 只保留其他类型文件（xlsx / xls / xlsm / csv / tsv / json）转换为 SQL，不再输出 CSV / JSON / Excel。
- 先选目标连接 → 数据库 → 已有表；出现所选表的列映射行，文件列对应目标表列，缺少的必填列可填固定值，
  其余列可省略（用数据库默认值 / NULL）。最终保留三种处理方式：直接导入、生成 SQL 文件、可复制 SQL 语句。
- 起因：原先生成 INSERT 只带文件列，目标表 `user_id` 这类无默认值的必填列会报
  `ER_NO_DEFAULT_FOR_FIELD`，SQL 不能直接导入所选表。

实现：
- `server/convert.js`：`CONVERT_FORMATS` 只留 `sql`；新增 `isGeneratedTargetColumn` / `isRequiredTargetColumn`；
  `prepareMappedRows` 校验 `mapping`（`target / mode / sourceIndex / value`）：
  - 必填列（非空、无默认值、非自增/identity/生成列）没有映射或固定值为空 → 抛 `ConvertError`；
  - 生成列 / `GENERATED ALWAYS AS IDENTITY` 不允许写值；
  - 非空列在任意一行算出 NULL → 拒绝并报行号；省略的列不进 INSERT 列清单（数据库用默认值 / NULL）；
  - 固定值：整数类型在安全范围转 number；MySQL `tinyint(1)` / bit / 非 PG 的 boolean 转 1/0，
    PostgreSQL 的 boolean 保留 `'true'`/`'false'` 字符串（PG 不接受整数 1/0 作为 boolean 字面量）；
    其余存字符串（SQL 字面量转义仍交给 writer）；
  - 源文件列只保留 `{ index, type }`（auto/text/number/date），输出列名 / 顺序以目标表为准；
  - SQL 表名带库/模式限定（`quoteSqlIdent`）；`convertRowsForImport` 与 `runConversion` 共用同一份映射结果。
- `server/routes/convert.js`：`/api/convert/run` 改为 async，新增 `resolveRunTarget`：读连接 → 驱动 →
  `driver.listColumns(conn, database, schema, table)`，SQL 方言取 `conn.driver`；content 响应带
  `dialect / table / schema`；file / content / rows 三路都要求 `body.target`。
- `server/transfer.js`：`createWriter` 支持传入预拼好的 `tableRef`，导出 `quoteSqlIdent`。
- 驱动列元数据：
  - sqlite `listColumns`：单列 `INTEGER PRIMARY KEY` 标 `extra='auto_increment'`；
  - postgres `listColumns`：查询 `attidentity / attgenerated` → `identity_always / identity / generated`；
  - mssql `fetchColumns`：`COLUMNPROPERTY(IsIdentity / IsComputed)` → `identity / generated`；
  - oracle `fetchColumns`：查询 `identity_column / virtual_column` → `identity / generated`。
    MySQL 的 `DEFAULT_GENERATED` 时间默认列不是生成列（`\bgenerated\b` 不匹配下划线单词）。
- `web/src/components/ConvertDialog.tsx` 重做：目标表区块前移并自动加载库/表/列（不再只在「直接导入」时加载）；
  去掉输出格式、方言、手填表名；处理方式固定三种；文件列只留读取类型；新增「列映射」列表
  （每行一个目标列：必填 / 可省略 / 默认值 / 自动生成标记；可选不提供 / 固定值 / 文件列 #N），
  同名列自动映射，必填列缺失时行标黄并禁用按钮；三种处理方式共用同一份 `target + mapping`。
- `web/src/types.ts`：`ConvertFormat` 只剩 `sql`；`ConvertColumnSetting` 改为 `{ index, type }`；
  新增 `ConvertColumnMapping` / `ConvertTarget`；`ConvertRunPayload` 带 `target + mapping`。
- `web/src/styles.css`：`.convert-column` 改为 下标 + 列名 + 类型；新增 `.convert-mapping` /
  `.convert-map-*` / `.convert-flag` 样式。
- 测试脚本同步：`test-file-convert.mjs`、`verify-file-convert-ui.mjs` 按新交互重写；
  `verify-packaged-convert.mjs` 改为先建临时 SQLite 目标连接再生成并执行 SQL；`compat-node16.cjs` 传新映射参数。

验证（2026-12-18）：
- `npx tsc --noEmit`、`npm run build` 通过。
- `node scripts/test-file-convert.mjs` 全部通过：xlsx / xls / csv / json 解析、目标表列映射多方言 SQL、
  固定值与省略列、必填列 / 生成列 / 非空列 NULL 行校验、接口 content / file / rows、
  生成的 SQL 在 SQLite 上直接执行写回目标表（100 行、固定值、默认值、前导零）、错误路径。
- `node scripts/verify-file-convert-ui.mjs` 全部通过：无连接 / 仅 SQL / 无格式与手填方言入口、
  目标表列映射（必填标出、同名列自动映射、固定值 7 后按钮可用）、直接导入 100 行
  （`user_id=7`、`created_at` 默认值、`048` 保留）、复制 SQL 再执行 100 行、模拟保存 .sql 与取消。
- 相关回归：`test-sqlite-driver.mjs` / `test-sql-content.mjs` / `test-mssql-driver.mjs` /
  `test-oracle-driver.mjs` / `test-pg-column-comments.mjs` 全过；
  `ELECTRON_RUN_AS_NODE=1 electron scripts/compat-node16.cjs` → `NODE16-OK`。
- 未重新打包、未发 Gitee；`release/latest.json` 未更新。

## 本次改动（三十四，0.5.6 打包）：打 0.5.6 安装包

用户要求「打包成 0.5.6」：
- 版本号同步：`package.json` / `package-lock.json` → 0.5.6；`AboutDialog.tsx` 的
  `FALLBACK_VERSION` → `0.5.6`。
- 打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`
  （`npm run build` + `electron-builder --win nsis`）。
- 产物（2026-12-18 00:29）：
  - `release/DBShell-0.5.6-setup.exe`（83,566,926 字节，sha256
    `f70a3758c7e811f8a7f3f862744e094b9dbb38ebff575b62e36cee654d9aa707`）
  - `release/DBShell-0.5.6-setup.exe.blockmap`（88,741 字节，sha256
    `e293058df52e3122ecedc6aa379bf1b6f7a8c8cc9fdb9ffdd68774b9a7bd7962`）
- 打包核对：`release/win-unpacked/resources/app/package.json` 版本 0.5.6；包内
  `dist/assets/index-BhKdFkIB.js`（976,900 字节）与 `index-DWRpPSks.css`（80,224 字节）和工作区一致；
  包内 `server/convert.js` 含新的目标表映射校验代码，`node_modules/xlsx` 存在。
- 验证：
  - `node scripts/verify-packaged-convert.mjs`：9 项全过（打包版服务创建临时 SQLite 目标连接、
    上传/预览 xlsx、按目标表列映射生成 SQL、生成的 SQL 直接执行进目标表、页面入口/弹窗/preload 保存桥）。
  - `node scripts/verify-packaged-multi-db.mjs`：11 项全过。
  - 打包前已跑过 `npx tsc --noEmit`、`npm run build`、`test-file-convert.mjs`、
    `verify-file-convert-ui.mjs`（见本次改动（三十三））。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成；版本号已更新到 0.5.6。

## 本次改动（三十五，未发版）：导入转换下拉搜索 + 列映射直接填写 / 时间默认当前时间

需求（2026-12-18）：
- 导入转换里的所有选择下拉框顶部加搜索栏，数据太多时不好找。
- 列映射去掉下拉框里的「固定值」选项，右侧输入框可直接填写；不填用默认值；必填项不能为空；
  时间列不填默认使用当前时间。

实现：
- 新增 `web/src/components/SearchableSelect.tsx`：触发器按钮 + portal 到 body 的菜单，菜单顶部是
  搜索框（「请输入关键字查询」，按关键字过滤选项），支持键盘 ↑↓ / Enter、Esc 只关下拉框不关弹窗、
  点击外部关闭、滚动 / 缩放重新定位、空间不够时向上展开；触发器带 `data-value`，菜单 / 搜索框 /
  选项分别带 `data-action` 的 `-menu` / `-search` / `-option`（测试用）。
  `web/src/styles.css` 新增 `.searchable-select-*` 样式和 `.convert-flag.time`。
- `web/src/components/ConvertDialog.tsx`：目标连接 / 数据库 / 表、工作表、表头行、文件列读取类型、
  列映射来源这些 `<select>` 全部换成 `SearchableSelect`。
- 列映射交互：下拉框只剩「不提供（默认值 / NULL）/ 文件列」；右侧 input 始终可填（自动生成列除外），
  填值即 `mode:'fixed'`（覆盖文件列），清空回到 `omit`；选文件列会清掉填写值。必填列仍缺值时标黄、
  禁用开始按钮，服务端仍返回 400；必填时间列留空不算缺失，显示「留空用当前时间」标记、下拉显示
  「不提供（默认使用当前时间）」。提示文案改为「请选择文件列或直接填写值」。
- `server/convert.js`：新增 `isTemporalTargetColumn` / `isAutoNowTargetColumn` / `currentTimeText`；
  `prepareMappedRows` 对必填时间列（omit 或 fixed 空白）自动填当前时间：date 只给日期、time 只给时间、
  其余给 `YYYY-MM-DD HH:MM:SS`；SQL 生成与 `convertRowsForImport` 共用同一份结果。有默认值的非必填
  时间列仍可省略（保留 DB 默认值）。接口参数不变，`mode:'fixed'` 继续兼容。
- 测试：
  - `scripts/test-file-convert.mjs` 增加必填时间列自动当前时间（SQL / rows）与时间类型识别用例。
  - `scripts/verify-file-convert-ui.mjs` 改用 SearchableSelect 交互，临时 SQLite 加 12 张额外表和必填
    `synced_at DATETIME` 列；覆盖工作表 / 目标表 / 列映射搜索、所有下拉都有搜索栏、Esc 不关弹窗、
    映射下拉没有「固定值」选项、必填列清空后重新标黄、必填时间列留空自动写入当前时间
    （直接导入 / 复制 SQL / 保存文件均校验）。

验证（2026-12-18）：
- `npx tsc --noEmit`、`npm run build` 通过。
- `node scripts/test-file-convert.mjs` 全部通过。
- `node scripts/verify-file-convert-ui.mjs` 全部通过（截图 `shots/verify-file-convert-*.png`）。
- `node scripts/test-sql-content.mjs` 通过（11 项）；`compat-node16.cjs` → `NODE16-OK`。
- **未重新打包、未发 Gitee**：`release/latest.json` 未更新，版本号仍 0.5.6。

## 本次改动（三十六，未发版）：单表导出向导「导出列」选择

需求（2026-12-18）：导出表数据时可以指定导出哪些列。

实现：
- `web/src/components/SearchableMultiSelect.tsx`（新增）：可搜索多选下拉。触发器（`.searchable-multi-trigger`）
  显示已选列标签（带 × 移除，最多显示 2 个、其余 +N），下拉菜单 portal 到 body，顶部「请输入关键字查询」
  搜索栏，选项右侧显示类型 + 勾选标记，点击选项切换勾选且不收起，支持键盘 ↑↓ / Enter；
  Esc 在捕获阶段只关下拉框、不关弹窗；`data-action` 派生 `-menu` / `-search` / `-option`，触发器 `data-value`
  为逗号分隔的已选值。
- `web/src/components/ExportDialog.tsx`：新增「导出列」区块（`.export-columns-section`）。
  打开弹窗时走 `api.listColumns` 读取目标表列（带 loading / 失败重试，失败时提示按全部列导出）；
  默认全选，导出列用多选下拉框，右侧保留「全选」「清空」按钮，标题旁显示已选 N / M 列计数；
  触发器内不再放筛选输入框 / 放大镜图标；一列都没选时提示「至少选择一列导出」并禁用开始导出按钮；
  导出中 / 任务锁定后控件禁用。
  仅当导出数据时生效（`format !== 'sql' || contentMode !== 'schema'`），只导出部分列时
  `POST /api/export/jobs` 带 `columns: string[]`；全选或列读取失败时不带（后端 `SELECT *`）。
  SQL「只表结构」模式显示说明「列选择不生效（表结构仍按完整列导出）」；「表结构 + 数据」模式
  只按所选列导出 INSERT，表结构部分仍导出完整 CREATE / DROP。
- `server/routes/transfer.js`：
  - `buildExportSelect({ ..., columns })` 支持列清单：按方言（MySQL 反引号 / PG 与 Oracle 双引号 /
    MSSQL 方括号 / SQLite 双引号）引用所选列并保持传入顺序；未传 / 空数组回退 `SELECT *`；
    MSSQL 的 `TOP` 仍在列清单之前，Oracle / 达梦 ROWNUM 逻辑不变。
  - 新增 `normalizeExportColumns`（去空去重，空数组 400）、`resolveExportColumns`（用
    `driver.listColumns` 校验列都在目标表里，不存在的列返回 400）；
    `POST /api/export/jobs`（单表任务）与旧 `GET /api/export?columns=JSON数组或逗号分隔`
    都支持指定列。
- `web/src/api.ts`：`startExportJob` 载荷加 `columns?: string[]`；`exportUrl` 也支持 `columns`。
- `web/src/styles.css`：新增 `.searchable-multi-*` 样式（标签、移除按钮、下拉选项勾选 / 类型）和
  `.export-columns-picker-row` 行布局；移除旧的导出列网格 / 筛选栏样式。
- 测试：
  - `scripts/test-export-tables.mjs`：新增 7 项指定列 SQL 生成测试（6 种方言、引号转义、回退 `*`）。
  - `scripts/test-transfer-jobs.mjs`：新增指定列 CSV / SQL（表结构完整 + INSERT 只含所选列）、
    不存在列 400、空数组 400、旧 GET 接口指定列。
  - `scripts/verify-transfer-progress.mjs`：单表导出向导验证多选下拉触发器显示已选列标签、默认全选、
    打开下拉有搜索栏且可筛选、点选项切换勾选不收起、标签 × 移除、清空列禁用开始导出、全选、
    只表结构模式提示、请求体带 `columns:['name']`；截图 `shots/verify-export-columns.png` /
    `shots/verify-export-columns-menu.png`。

验证（2026-12-18）：
- `npx tsc --noEmit`、`npm run build` 通过。
- `node scripts/test-export-tables.mjs` 全部通过（14 项）。
- `node scripts/test-transfer-jobs.mjs` 全部通过。
- `node scripts/verify-transfer-progress.mjs` 全部通过。
- **未重新打包、未发 Gitee**：`release/latest.json` 未更新，版本号仍 0.5.6。

## 本次改动（三十七，0.5.6 重打包）：重打 0.5.6 安装包

用户要求「打包成 0.5.6」：
- 版本号保持 0.5.6（`package.json` / `package-lock.json` / `AboutDialog.tsx` 兜底文案已是 0.5.6）。
- 打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`
  （`npm run build` + `electron-builder --win nsis`）。
- 产物（2026-12-18 12:38）：
  - `release/DBShell-0.5.6-setup.exe`（83,571,016 字节，sha256
    `7c299102ca6cf91ce9a4702b120eb261832ca7762e11bbd402ddd1ba7007ab98`）
  - `release/DBShell-0.5.6-setup.exe.blockmap`（88,818 字节，sha256
    `25ab52d5bd79e0222d81a3fb633f414b984ccd78da3aea06acf9c0b2c2f83cb1`）
  - `release/latest.yml` 由 electron-builder 更新到 0.5.6（size 83,571,016）。
- 核对：包内 `resources/app/package.json` 版本 0.5.6；内嵌
  `dist/assets/index-CIr65qY4.css` / `index-DjgQ99R3.js` 与工作区 `dist/` 哈希一致；
  包内 `server/routes/transfer.js` 含 `normalizeExportColumns` / `resolveExportColumns`，
  打包 JS 含 `SearchableMultiSelect` 文案与 `searchable-multi-chip` 样式。
- 验证：`node scripts/verify-packaged-convert.mjs` 9 项通过；
  `node scripts/verify-packaged-multi-db.mjs` 11 项通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成；版本号仍 0.5.6。

## 本次改动（三十八，未发版）：排序编辑修复 + 已保存查询 + 更窄列宽

需求（2026-12-18 晚）：
1. 修复「SQL 导进来的数据有值，双击修改却变成 0」；
2. 查询页新增「保存查询」按钮和「已保存查询」查看 / 选择入口；
3. 数据表列宽允许缩得更小，同时保留放大的空间。

1. **排序后双击编辑取错行（修复 bug 的根因）**
   - 复现：表头按 `ctime` 降序排序后，显示行位置和原始行下标不同；`ResultGrid.beginEdit` 用
     `sourceRow`（原始行下标）去索引已排序的 `rows`，于是双击第 N 行编辑时输入框里预填的是
     另一行的值（截图里是旧行的 `0`）；保存时的乐观锁旧值也拿错。
   - 修复：`ResultGrid` 的编辑状态新增 `displayRow`（显示行位置，取原值/旧值用它），
     `rowIndex`/`sourceRow` 继续只做行身份（选中、暂存 key、写回定位）。`beginEdit(displayRowIndex,
     rowIndex, colIndex)`，`commitEdit` 的 original 改用 `rows[editing.displayRow]`。
   - 测试：新增 `scripts/verify-grid-edit-sort.mjs`（临时 SQLite，3 行数据按 ctime 降序后顺序反转，
     双击第 1 行输入框必须是本行 `code-3` 而不是第 3 行的 `0`，改完保存写回 id=3）。

2. **查询页保存 / 已保存查询**
   - 服务端新增 `server/saved-queries.js`（数据目录 `saved-queries.json`，纯本机文件，不放业务库）+
     `server/routes/saved-queries.js`（挂 `/api`）：`GET /api/saved-queries`、`POST /api/saved-queries`
     （`{ name, sql, overwrite? }`，同名不带 overwrite 返回 409 + `code:'SAVED_QUERY_EXISTS'`）、
     `DELETE /api/saved-queries/:id`；名称最长 100 字、SQL 不能为空、最多留 500 条。
     `server/routes/journal.js` 的 `/api/data-dir` 关键文件加 `savedQueries`，设置 → 数据存储列出该文件。
   - 前端 `web/src/components/SavedQueriesDialogs.tsx`：
     - `SaveQueryDialog`：输入名称保存当前 SQL；输入同名时提示并显示「覆盖保存」；显示当前 SQL 预览；
     - `SavedQueriesDialog`：搜索名称/SQL、查看列表（名称、SQL 预览、更新时间/行数）、载入、删除（确认）。
     - `App.tsx` 查询页工具栏新增「保存查询」「已保存查询」按钮（空 SQL 禁用保存）；保存/载入后
       标签标题改成查询名。
   - `web/src/types.ts` 新增 `SavedQuery`；`api.ts` 新增三个接口；`styles.css` 新增 `.saved-query-*` 样式。
   - 测试：新增 `scripts/verify-saved-queries.mjs`（保存、同名覆盖、搜索、载入回编辑器、删除、刷新后仍在）。

3. **列宽最小 24px**
   - `ResultGrid` 的 `useColumnResize` 由 `min:56` 改为 `min:24`（max 仍 900）；同时发现只改 min
     实际缩不动：`.grid` 的 `width:max-content` 会被表头文字的最小宽度撑住。现在 `<table>` 显式设置
     `style={{ width: tableWidth }}`（52 + 各行号列宽之和），`min-width:100%` 仍由 CSS 负责，
     末尾填充列吃掉剩余宽度；列头/单元格都能真正缩到 24px，拉宽上限不变，双击仍恢复自动宽度。
   - 测试：新增 `scripts/verify-column-min-width.mjs`（往左拖到 24px、表头/单元格同步 24px、
     往右拖到 900px、双击恢复 92px）。

验证（2026-12-18）：
- `npx tsc --noEmit`、`npm run build` 通过（构建产物 `index-Cvec0y1h.js` / `index-BaEeU8jG.css`）。
- `node scripts/verify-grid-edit-sort.mjs`、`verify-saved-queries.mjs`、`verify-column-min-width.mjs`、
  `verify-table-all-rows.mjs`、`verify-align-and-storage.mjs` 全部通过。
- 已重打包进 0.5.6 安装包（见本次改动（三十九））；仍未发 Gitee，`release/latest.json` 未更新。

## 本次改动（三十九，0.5.6 重打包）：把本次改动打进 0.5.6

用户要求「打包0.5.6」：
- 版本号保持 0.5.6；打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-18 20:45）：
  - `release/DBShell-0.5.6-setup.exe`（83,574,469 字节，sha256
    `2775fc1e02dd7a17bd309643a83973a13b755c9d5b3873f433b28c93ce15e2e7`）
  - `release/DBShell-0.5.6-setup.exe.blockmap`（88,819 字节，sha256
    `e6ba3c4b27e825fcb68dab59a7e3a23c26ed39a1f21f1496d7800a364e4ac8b5`）
  - `release/latest.yml` 更新为 0.5.6（size 83,574,469）。
- 核对：包内 `resources/app/package.json` 版本 0.5.6；内嵌
  `dist/assets/index-BaEeU8jG.css` / `index-Cvec0y1h.js` 与工作区 `dist/` 一致；
  包内含 `server/routes/saved-queries.js` 与 `server/app.js` 的 saved-queries 路由。
- 包含内容：本次改动（三十八）的排序后编辑取值修复、查询页「保存查询 / 已保存查询」、
  数据表列宽最小 24px，以及此前 0.5.6 的全部功能（各三十五~三十七）。
- 验证：`node scripts/verify-packaged-multi-db.mjs` 11 项通过、
  `node scripts/verify-packaged-convert.mjs` 9 项通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（四十六，0.5.7 打包）：打包 0.5.7

用户要求「打包为0.5.7」：
- 版本号同步：`package.json` / `package-lock.json` → 0.5.7；`AboutDialog.tsx` 的
  `FALLBACK_VERSION` → `0.5.7`；`AGENTS.md` 当前版本 → 0.5.7。打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-20 15:47）：
  - `release/DBShell-0.5.7-setup.exe`（83,712,405 字节，sha256
    `fdb6bc7a04b5c4eea6bdc7a185a9a71ba8878ac20fac470a10c91ec001ba84c1`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,846 字节，sha256
    `914e1ab8106ed3acf83ec904a4062bde20e29b998633c4a17aaeb55ad0791c0f`）
  - `release/latest.yml` 更新为 0.5.7（size 83,712,405，releaseDate 2026-12-20T07:47:23.419Z）。
- 核对：包内 `resources/app/package.json` 版本 0.5.7；内嵌
  `dist/assets/index-D7U-1n7z.js` / `index-eUjbOvJ7.css` / `xlsx-BN1j4uYL.js` 与工作区 `dist/` 一致；
  包内 `server/drivers/oracle.js` 含 `all_tab_cols` 修复、`server/drivers/meta.js` 含 `CREATE_DATABASE`，
  JS 含视图私有注释导入入口。
- 包含内容：驱动右键菜单按驱动显示（达梦 / Oracle / TiDB，本次改动四十四）、视图私有注释批量导入
  （四十二）、Oracle `all_tab_columns.virtual_column` 取列修复（四十五），以及此前 0.5.6 的全部功能。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；`node scripts/verify-packaged-multi-db.mjs` 11 项通过、
  `node scripts/verify-packaged-convert.mjs` 9 项通过、
  `DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs` 通过。
- 同步重建发布工具 0.5.7：`release/publisher/DBShell发布工具-0.5.7-轻量版.exe`（53,760 字节）与
  `release/publisher/DBShell发布工具-0.5.7.exe`；`verify-publisher-launcher.mjs` / `verify-publisher-exe.mjs` 通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成（仍为旧版本，待发版时生成）。

## 本次改动（四十，未发版）：表格单元格拖选 + 复制选区

需求（2026-12-19）：像 Navicat 一样，在数据格上按住鼠标拖动可以多选方格（现在只能选中文字）；
多选后 `Ctrl+C` 复制选中的内容，点表右上角「复制」按钮复制带列名的内容。

- `ResultGrid.tsx`：
  - 新增 `CellSelection`（`anchorRow/anchorCol/focusRow/focusCol`，按当前显示顺序的行列下标）+
    `cellSelectionBounds`；鼠标按下数据格开始拖选、经过其它格实时更新矩形，`Shift+点击` 从已有锚点扩大选区；
    点行号选整行时清掉单元格选区、开始选方格时清掉整行选中，两套高亮不并存。
  - 单元格 `mousedown` 调用 `preventDefault()`，CSS 给 `.grid tbody td` 设 `user-select:none`
    （`.editing-cell` 保留文本选择），拖动不再触发浏览器文字选择。
  - 单元格增加 `cell-selected` 蓝底高亮（覆盖 hover / 暂存 / 待插入行底色，待删除行仍按原优先级）；
    同时给 `td` 加 `data-row-index` / `data-col-index` 方便测试。
  - 新增导出 `getCellSelectionText(...)`：把选区格式化为 TSV，按显示行取 `rows`、用 `rowOrder` 找暂存
    `pendingMap` 的原始行 key，末尾待插入行取 `pendingInserts`；`includeHeader` 控制第一行是否带所选列的列名。
  - 表格 `Ctrl+C` 改为复制选区（不带列名）；没有选区时仍回退到当前焦点格（并修正排序后取错行的问题）。
- `ResultPane.tsx`：
  - 新增 `cellSelection` 状态并传给 `ResultGrid`，切结果 / 换结果页签时清空。
  - 右上角「复制」按钮（新增 `data-action="copy-result"`）：有多选方格时只复制选中区域并带所选列列名；
    没选方格时保持原逻辑（选中的行 / 全部行，带全部列名）。提示文案区分「带列名」。
- `styles.css`：新增 `.grid tbody td` 的 `user-select:none`、`.cell-selected` / hover / pending / 待插入行组合样式。
- 测试：新增 `scripts/verify-cell-selection.mjs`（临时 SQLite + 临时服务）：拖选 3×2、无文字选区、蓝色底色、
  Ctrl+C 不带列名、按钮复制带列名、单击 / Shift 扩选、点行号互斥、排序后按显示行复制。

验证（2026-12-19）：
- `npx tsc --noEmit`、`npm run build` 通过（`index-C00h_5_r.js` / `index-BU1AEv3t.css`）。
- `node scripts/verify-cell-selection.mjs`、`verify-grid-edit-sort.mjs`、`verify-column-min-width.mjs` 通过。
- 已重新打包进 0.5.6（见本次改动（四十一））；`release/latest.json` 未更新。

## 本次改动（四十一，0.5.6 重打包）：把单元格拖选打进 0.5.6

用户要求「打包0.5.6」：
- 版本号保持 0.5.6；打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-19 09:52）：
  - `release/DBShell-0.5.6-setup.exe`（83,575,345 字节，sha256
    `2849118b276d322be59273bd44d2310fb2246b024fe1ba092ef7a4875eebacb6`）
  - `release/DBShell-0.5.6-setup.exe.blockmap`（88,821 字节，sha256
    `ae477de857975aa9f11c296c60e7e969071853a1e04c4cadc45a60c93299cdc0`）
  - `release/latest.yml` 更新为 0.5.6（size 83,575,345）。
- 核对：包内 `resources/app/package.json` 版本 0.5.6；内嵌
  `dist/assets/index-BU1AEv3t.css` / `index-C00h_5_r.js` 与工作区 `dist/` 一致；
  打包 JS 含 `cell-selected`。
- 包含内容：本次改动（四十）的表格单元格拖选 / Ctrl+C / 带列名复制，以及此前 0.5.6 的全部功能。
- 验证：`node scripts/verify-packaged-multi-db.mjs` 11 项通过、
  `node scripts/verify-packaged-convert.mjs` 9 项通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（四十二，未发版）：视图私有注释批量导入

需求（2026-12-19）：视图列很多（用户示例 40 列），私有注释原来只能在结构页一格格手输，
想从 Excel / 数据字典快捷粘贴或导入。

- 入口：视图结构页「列」标题右侧新增「批量导入注释」按钮（`data-action="open-view-notes-import"`），
  基础表不显示（`StructurePanel.tsx`）；弹窗 `ViewNotesImportDialog.tsx`：
  粘贴框 `data-action="view-notes-import-text"`、选文件 `view-notes-import-file`（CSV / TXT / xlsx）、
  应用 `view-notes-import-apply`，预览后才写入。
- 解析（`web/src/view-annotations-import.ts`，纯函数）：
  - 粘贴支持 Tab（Excel 直接复制多列）/ 逗号 CSV / 单列，引号转义与引号内换行都处理；
    首行像表头（列名 / 数据元标识 / 约束 / 定义…）自动跳过。
  - 自动认列：列名优先选「值命中视图真实列名最多」的列，其次按表头关键字，最后第 1 列；
    注释列按表头优先级（注释 → 数据元名称 → 定义），没表头取列名右边一列；
    弹窗里可手改「列名所在列 / 注释所在列」，两列不会选到同一列。
  - 只粘一列时自动按视图列顺序填入；多列也可勾「按视图列顺序依次填入（忽略列名）」。
  - 列名匹配先精确再忽略大小写，去掉反引号 / 引号 / 方括号；未匹配行在预览下逐个列出（tooltip 带行号）。
  - 空注释跳过、不清空已有注释；已有不同注释在预览里标「覆盖」；勾「只填空的列（保留已有私有注释）」
    保留已有值；相同的注释计入「未变化」。
  - 文件：CSV / TSV / TXT 支持 UTF-8 / UTF-16 BOM，UTF-8 解出替换符时按 GB18030 重试（Excel 另存的 CSV）；
    xlsx / xls / xlsm 走动态 `import('xlsx')`（Vite 单独切出 `xlsx-*.js`，不进首屏），多工作表可切换，
    工作表转 TSV 后同样走预览流程；只取前 5000 行 / 200 列，超过 30MB 的文件直接拒绝并提示。
- 写入仍走现有 `writeViewAnnotation(annotationKey, { columns })`：桌面版写
  `view-annotations.json`、浏览器版写 `localStorage` 的 `dbshell.view-annotations.v1`，
  **不写数据库**；写完结构页输入框和侧栏视图注释名同步刷新。
- 样式：`styles.css` 新增 `.view-notes-import*` 一组（弹窗内提示条、预览列表、覆盖标记、摘要标签）。
- 测试：新增 `scripts/verify-view-notes-import.mjs`（自带临时服务 + SQLite 视图 `v_dict`）：
  两列粘贴匹配与未匹配提示 / 整张数据字典自动认列 + 覆盖提示 / 单列按顺序 / 多列切顺序 /
  CSV 文件 / 多工作表 xlsx + 只填空 / 基础表无入口 / 无控制台报错，全部通过。
- 验证（2026-12-19）：`npx tsc --noEmit`、`npm run build` 通过；
  `node scripts/verify-view-notes-import.mjs`、`node scripts/verify-sidebar-copy-rows.mjs` 通过。
- **已打包进 0.5.6**（2026-12-19 11:13 重打，见本次改动（四十三））；未发 Gitee。

## 本次改动（四十三，0.5.6 重打包）：把视图私有注释批量导入打进 0.5.6

用户要求「打包0.5.6」：
- 版本号保持 0.5.6；打包命令（npmmirror 镜像）：
  `ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-19 11:13）：
  - `release/DBShell-0.5.6-setup.exe`（83,711,503 字节，sha256
    `4a534ba1f62fab9918515f11079c83dbbc0d6f029197c31c8552a164f294ee4c`）
  - `release/DBShell-0.5.6-setup.exe.blockmap`（88,943 字节，sha256
    `0c939bdc8679c2eb4c13c96d74568c1da3b40ffd782deabbd0509363e9ea6ba8`）
  - `release/latest.yml` 更新为 0.5.6（size 83,711,503，releaseDate 2026-12-19T03:13:39.916Z）。
- 核对：包内 `resources/app/package.json` 版本 0.5.6；内嵌
  `dist/assets/index-BV_YjMfV.js` / `index-eUjbOvJ7.css` / `xlsx-BN1j4uYL.js` 与工作区 `dist/` 一致；
  打包 JS 含 `open-view-notes-import` / `view-notes-import-apply`，xlsx 动态 chunk 已打进包。
- 包含内容：本次改动（四十二）的视图私有注释批量导入（粘贴两列 / 整张数据字典自动认列 /
  按列顺序 / CSV / 多工作表 xlsx / 只填空），以及此前 0.5.6 的全部功能。
- 验证：`node scripts/verify-packaged-multi-db.mjs` 11 项通过、
  `node scripts/verify-packaged-convert.mjs` 9 项通过。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（四十四，未发版）：侧栏右键菜单按驱动显示（达梦 / Oracle / TiDB）

需求（2026-12-20）：达梦没有「数据库」概念，但连接右键菜单仍显示「新建数据库…」，点创建后才由
后端 501 报「当前连接类型『达梦 DM8』暂不支持新建数据库」；所有驱动共用一套右键菜单不合理。
用户确认：TiDB 隐藏「用户管理」；Oracle / 达梦侧栏文案统一叫「模式」。

- 驱动 meta（单一来源）：
  - `server/drivers/meta.js` 的 `CAPABILITY` 新增 `CREATE_DATABASE`（`createDatabase`）/
    `DROP_DATABASE`（`dropDatabase`）。
  - `mysql.js`（MariaDB / TiDB 复用）与 `postgres.js` 声明这两个能力；`mssql.js` / `oracle.js` /
    `dameng.js` / `sqlite.js` 不声明。
  - `server/drivers/index.js` 的 `tidbMeta.capabilities` 去掉 `users`（TiDB 不支持资源限制等
    MySQL 账号属性，顶栏「用户管理」按钮随之禁用）。
  - `oracle.js` / `dameng.js` 的 meta 新增 `databaseNoun: '模式'`（其它驱动缺省「数据库」）。
- 前端：
  - 新增 `web/src/driver-menus.ts`：`buildConnectionMenu()` / `buildDatabaseMenu()`（纯函数）按
    `capabilities` 决定菜单项是否出现、按 `databaseNoun` 生成文案；没有的能力项直接不显示，
    「新建表 / 导出」等仍保留原来的 `disabled: !can(...)` 行为。
  - `Sidebar.tsx` 新增 `drivers` prop，`openConnMenu` / `openDatabaseMenu` 改为映射上面的条目；
    侧栏里与节点直接相关的文案按 `databaseNoun` 走：`刷新模式列表`、`复制模式名`、
    `正在读取模式列表…`、`没有可见的模式`、`N 个模式`、`系统模式`、搜索占位「先在下面选中一个模式再搜索」。
  - `App.tsx` 把 `drivers` 传给 `Sidebar`；`types.ts` 的 `DriverMeta` 新增 `databaseNoun?: string`、
    capabilities 注释补 `createDatabase/dropDatabase`。
- 结果：达梦 / Oracle 连接菜单为「用户管理… / 刷新模式列表 / 编辑 / 测试 / 删除」，库节点菜单为
  「刷新 / 新建表… / 导出 / 导入 / 复制模式名」（都没有新建 / 删除数据库）；TiDB 保留新建 / 删除数据库、
  没有用户管理；MySQL / MariaDB / PostgreSQL 菜单不变；SQL Server 没有新建 / 删除数据库；
  SQLite 没有新建 / 删除数据库、也没有用户管理。
- 测试：
  - 新增 `scripts/verify-driver-menus.mjs`（自带临时服务 + 请求拦截 8 种驱动的假连接，不连真库）：
    连接菜单、节点菜单、tooltip / 搜索占位 / 加载与空列表文案、TiDB 顶栏用户管理禁用、
    模拟只读（MySQL capabilities 只留 query/browse）时菜单项隐藏与禁用状态，全部通过。
  - 更新 `scripts/test-driver-aliases.mjs`（MariaDB 同 MySQL；TiDB 不带 users；新能力与 databaseNoun）、
    `scripts/verify-sidebar-copy-rows.mjs`（SQLite 连接菜单不再出现新建数据库 / 用户管理）、
    `scripts/verify-capability-gating.mjs`（被裁掉能力的菜单项从「禁用」改为「不出现」）。
- 验证（2026-12-20）：`npx tsc --noEmit`、`npm run build` 通过；
  `test-driver-aliases.mjs`（11 项）、`test-driver-registry.mjs`（11 项）、`verify-driver-menus.mjs`、
  `verify-sidebar-copy-rows.mjs`、`verify-sql-filters-and-collation.mjs` 通过。
  本机没有可用的 MySQL 密码，`verify-capability-gating.mjs` 只改了断言没有实跑（菜单部分由
  `verify-driver-menus.mjs` 的「能力裁剪」一组覆盖）。
- 文档：`AGENTS.md`（菜单规则 / meta 单一来源 / TiDB 无用户管理 / 新验证命令）、
  `docs/测试清单.md` 补 `verify-driver-menus`。
- **未打包、未发版**：0.5.6 安装包（2026-12-19 11:13 那版）不含此改动。

## 本次改动（四十五，未发版）：全量回归 + Oracle 取列修复 + 旧页面测试同步

需求（2026-12-20）：用户要求「全部跑一遍测试」；密码在 `release/数据库账号.txt`（不进回答/日志），
测试用临时复制的数据目录跑 3001 服务，没碰 `%APPDATA%\DBShell\dbshell-data` 原件，临时目录跑完已删。

- 测试跑出来的问题（已修）：
  - Oracle `fetchColumns` 引用 `all_tab_columns.virtual_column` 在 Oracle 23.26.4.0.0 报
    `ORA-00904: "C"."VIRTUAL_COLUMN": 标识符无效`（`ALL_TAB_COLUMNS` 没有该列，`ALL_TAB_COLS` 才有）：
    改成 `LEFT JOIN all_tab_cols`（限 `hidden_column = 'NO'`）取 `vc.virtual_column`；
    `verify-real-edit-ddl.mjs oracle` 由失败转通过，`test-oracle-driver.mjs` 回归通过。
  - `verify-ui-changes.mjs` / `verify-table-filter.mjs` / `verify-column-comments.mjs` 还在等启动就出现的
    `.tree-row` 并点 `.tree-row[data-node="conn"]`；启动不自动展开连接后连接行是 `.conn-row`，改成等/点
    `.conn-row` 后三份测试通过。
- 全量回归（2026-12-20）：
  - 编译：`npx tsc --noEmit`、`npm run build` 通过。
  - 单元测试：30 个 `test-*.mjs` 全过；`test-driver-alias-live`（MariaDB / TiDB 别名连本机 MySQL）通过。
  - 页面（不连库、自带临时服务）：15 个 verify 脚本全过（含新 `verify-driver-menus` / `verify-view-notes-import`）。
  - 页面（3001）：connection-picker / driver-form / driver-manager / sqlite-ui / update-ui / settings-layout /
    ui-tweaks / column-comments / ui-changes / table-filter / capability-gating / rollback-ui 全过；
    `verify-new-query-target` 用临时 MySQL 连接名「验证 MySQL」+ 达梦连接跑通。
  - 真实库：`verify-real-rollback` 的 MySQL binlog / Oracle LogMiner / SQLite `.bak` 通过；达梦回滚因本机
    ENABLE_FLASHBACK=0 跳过、SQL Server 无密码跳过；`verify-real-edit-ddl oracle` / `dameng` 通过；
    SQL Server 相关（无实例密码）跳过；`verify-real-oracle-dameng` 仍按旧版只读断言编写且缺
    SYSTEM.DBSHELL_ORACLE_TEST / SYSDBA.DBSHELL_DM_TEST 测试表，未跑。
  - Electron：view-annotations-desktop / file-convert-desktop / update-silent / update-electron /
    zoom-shortcuts / compat-node16 全过。
  - 打包：`npm run dist:dir` 通过；verify-packaged-multi-db / verify-packaged-convert /
    `DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe verify-update-electron` 全过。
  - 发布工具：`node scripts/build-publisher-launcher.mjs` + verify-publisher-ui / verify-publisher-launcher
    通过；`npm run dist:publisher` 后 verify-publisher-exe 通过。
  - 数据库测试表清理核对：MySQL cloud、Oracle SYSTEM、达梦 SYSDBA 无遗留测试表；3001 临时数据目录已删。
- 产物：`release/win-unpacked` 已用 `dist:dir` 重建为最新代码；`release/publisher` 新增 0.5.6 轻量版 exe
  和 0.5.6 Electron 发布工具 exe。**0.5.6 安装包仍是 2026-12-19 11:13 那版**，不含驱动菜单改动与本次
  Oracle 修复；需要的话再 `npm run dist:win`。
- 文档：`docs/测试清单.md` 更新「最近一次全量结果」与跳过项；`AGENTS.md` 补 Oracle `all_tab_cols` 约束。

## 本次改动（四十七，未发版）：达梦新建用户密码改用双引号

问题（2026-12-20，用户截图）：达梦「新建用户」点创建报
`[-2007] 第 1 行, 第 62 列[']附近出现错误: 语法分析出错`。
原因：`server/drivers/dameng.js` 的 `buildUserSql` 用 `quoteString(password)` 生成
`IDENTIFIED BY '123456'`；达梦（和 Oracle 一样）的密码不是字符串字面量，必须写成 quoted identifier：
`IDENTIFIED BY "123456"`。Oracle 驱动已有 `quotePassword = quoteIdent`，达梦漏了。

- 修复：`dameng.js` 新增 `quotePassword()`（复用 `quoteIdent`，内部 `"` 双写），CREATE USER / ALTER USER
  改用它；顺手去掉不再使用的 `quoteString` 导入。
- 测试：`scripts/_dameng-fake-child.mjs` 增加 SQL 断言（单引号 / 双引号密码都按 quoted identifier 转义）；
  `node scripts/test-dameng-loader.mjs` 通过；真机 DM8（SYSDBA@127.0.0.1:5236）API 建用户 / 改密码 + 锁定 / 删除都通过；
  Puppeteer 走 UI「用户管理 → 新建用户」实际创建成功并清理；测试用户已删除，无 `DSH_%` 残留。
- 验证用的 3001 临时服务 / 临时数据目录已停掉并删除，用户原数据目录没动。
- **已打包进 0.5.7**（2026-12-20 15:59 重打，见本次改动（四十八））。

## 本次改动（四十八，0.5.7 重打包）：把达梦建用户密码修复打进 0.5.7

用户要求「打包成0.5.7」（版本号保持 0.5.7）：
- 打包命令（npmmirror 镜像）：`ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-20 15:59）：
  - `release/DBShell-0.5.7-setup.exe`（83,712,457 字节，sha256
    `e279e4854fb7b96281fd83c8ead81e489149aefce16911eca7e2c96dd0d91a29`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,813 字节，sha256
    `d3b4152c2c41240dcfcd7d7edb5221aba214e2e90f5780b43a78fda5cb280391`）
  - `release/latest.yml` 更新为 0.5.7（size 83,712,457，releaseDate 2026-12-20T07:59:32.699Z）。
- 核对：包内 `resources/app/package.json` 版本 0.5.7；内嵌 `dist/assets/index-D7U-1n7z.js` /
  `index-eUjbOvJ7.css` / `xlsx-BN1j4uYL.js` 与工作区一致；包内 `server/drivers/dameng.js` 含
  `quotePassword`（`CREATE USER / ALTER USER ... IDENTIFIED BY "..."`），不再有 `quoteString(password)`。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；`verify-packaged-multi-db.mjs` 11 项、
  `verify-packaged-convert.mjs` 9 项、`DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe verify-update-electron.mjs`
  通过。修复本身的验证见本次改动（四十七）。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（四十九，未发版）：达梦模式列表改为真实 schema + 保留大小写

问题（2026-12-20，用户截图/提问）：达梦侧栏只显示 SYS / SYSAUDITOR / SYSDBA / SYSSSO / TEST，
TEST 下面「表 0 / 没有表」；用户问「达梦数据库里有小写的 test 模式吗，里面有表吗」。

排查（真库 SYSDBA@127.0.0.1:5236，只读查询）：
- 有。ALL_OBJECTS 里 OBJECT_TYPE='SCH' 的模式有 HMT_TEST / OTHER / PERSON / PRODUCTION / PURCHASING /
  RESOURCES / SALES / TEST（大写）/ test（小写）等；小写 `test` 模式属于 SYSDBA，下面有 8 张表：
  download_record / file_chunk / file_chunk_copy / file_info / file_share / recycle_bin /
  share_receive_record / sys_user；`download_record` 查出来 20 行。
- 原驱动 `listDatabases` 查的是 `all_users`（用户列表），所以只出现用户 TEST；
  且 `ownerOf()` 把模式名强制转大写，按 `owner='TEST'` 去查表自然 0 张，小写 `test` 模式整个看不到。

修复：
- `server/drivers/dameng.js`：
  - `listDatabases` 改为查 `all_objects WHERE object_type='SCH'` 的 `object_name`（保留大小写；
    查不到/权限不足才回退 `all_users`），系统模式标记仍按大写名判断。
  - `ownerOf(conn, database)`：传了模式名就原样返回（不再 toUpperCase）；只有没选模式时才用登录用户并转大写。
  - `safeEditContext` 不再把 target.schema 转大写（否则小写模式里的表只读/无法编辑）；
    慢 SQL / 锁会话的模式筛选比较统一用大写比较，保持原行为。
- `web/src/App.tsx` 的 `defaultDatabaseOf`：达梦连接「模式（可选）」留空时按登录用户同名模式，
  不会再从模式列表里随便挑第一个（`test` / `HMT_TEST` 等）。
- 测试：`scripts/test-dameng-loader.mjs` 的假 dmdb 支持模式查询并返回 `test`（小写），
  `scripts/_dameng-fake-child.mjs` 断言模式名保留大小写、`test` 不标系统模式；`test-dameng-loader` 通过。
- 真库验证：API 列表返回 14 个模式（含 uppercase TEST 和 lowercase test）；`test` 的 8 张表、
  `download_record` 列信息、`SELECT COUNT(*)`（20 行）都正确；Puppeteer 走 UI 侧栏也能展开 `test` 看到 8 张表；
  `verify-real-edit-ddl.mjs dameng` 通过（SYSDBA 下建表/编辑/加列/导出/清理仍正常）。
- **已打包进 0.5.7**（2026-12-20 16:59 重打，见本次改动（五十一））。

## 本次改动（五十，未发版）：达梦支持单独新建 / 删除模式

用户问：「现在只能通过新建用户来创建新的模式，可不可以单独只创建模式呢？」

真库验证（DM8）：支持 `CREATE SCHEMA "名" AUTHORIZATION "用户"`（也可省略 AUTHORIZATION，默认当前用户），
不需要先建同名用户；`CREATE SCHEMA "Test"` 的大小写会保留。`DROP SCHEMA "名"` 对非空模式会报
「模式不为空」，必须 `DROP SCHEMA "名" CASCADE`。

实现：
- `server/drivers/dameng.js`：meta capabilities 增加 `createDatabase` / `dropDatabase`（达梦对应模式）；
  新增 `createDatabase`（`CREATE SCHEMA "..." AUTHORIZATION "所属用户"`，`owner` 默认 `conn.user`）
  和 `dropDatabase`（`DROP SCHEMA "..." CASCADE`；`confirmName` 必须等于模式名；系统模式
  SYS / SYSDBA / SYSAUDITOR / SYSSSO / SYSJOB / CTISYS / SYSTEM 直接拒绝）；成功后 `clearCaches()`。
- `server/routes/connections.js` 的新建库接口把 `owner` 透传给驱动；`web/src/api.ts` 的
  `createDatabase` 支持 `owner`。
- `web/src/components/DatabaseDialog.tsx`：达梦分支标题「新建模式 / 删除模式」，字段「模式名 / 所属用户
  （默认当前登录用户）」，隐藏字符集 / 排序规则，SQL 预览 `CREATE SCHEMA ... AUTHORIZATION ...`；
  删除提示会执行 `DROP SCHEMA ... CASCADE` 并说明系统模式不可删；toast 用「模式」。
- 菜单自动生效（driver-menus.ts 不用改逻辑）：达梦连接菜单和模式节点菜单出现「新建模式…」「删除模式…」。
- 测试：`scripts/test-driver-aliases.mjs` 改为 MySQL 系 / PostgreSQL / 达梦都有 createDatabase/dropDatabase
  （达梦对应模式），Oracle / SQL Server / SQLite 仍没有；`scripts/verify-driver-menus.mjs` 的达梦期望菜单
  补上「新建模式…」「删除模式…」；两个脚本都通过。
- 真库验证：API POST /databases 新建模式成功并出现在模式列表，能在新模式里建表；DELETE 成功删除（CASCADE）；
  删除 SYS 返回 400「不允许删除系统模式」；Puppeteer 走 UI（连接菜单「新建模式…」→ 创建；模式节点菜单
  「删除模式…」→ 输入确认名 → 删除）全部通过；临时模式已清理，无 `DSH_SCHEMA_*` 残留。
- **已打包进 0.5.7**（2026-12-20 16:59 重打，见本次改动（五十一））。

## 本次改动（五十一，0.5.7 重打包）：把达梦模式列表和新建 / 删除模式打进 0.5.7

用户要求「打包成0.5.7」（版本号保持 0.5.7）：
- 打包命令（npmmirror 镜像）：`ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-20 16:59）：
  - `release/DBShell-0.5.7-setup.exe`（83,713,249 字节，sha256
    `fd1a828b59549657eec8096837573245fcea27761aad99aea75bbdb59ba94d73`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,954 字节，sha256
    `fae1a6ac8d9f82cebf974d0a8624578e55d655b2412f609d526bdad2f664caa5`）
  - `release/latest.yml` 更新为 0.5.7（size 83,713,249，releaseDate 2026-12-20T08:59:30.193Z）。
- 核对：包内 `resources/app/package.json` 版本 0.5.7；内嵌 `dist/assets/index-pcl6kH8v.js`（1,017,814 字节）/
  `index-eUjbOvJ7.css` / `xlsx-BN1j4uYL.js` 与工作区一致；包内 `server/drivers/dameng.js` 含
  `all_objects WHERE object_type = 'SCH'`、`quotePassword`、`createDatabase`、`dropDatabase`；
  `server/routes/connections.js` 已透传 `owner`。
- 包含内容：本次（四十九）达梦模式列表改为真实 schema + 保留大小写、本次（五十）达梦单独新建 / 删除模式
  （CREATE SCHEMA / DROP SCHEMA CASCADE），以及（四十八）之前的所有功能。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；`verify-packaged-multi-db.mjs` 11 项、
  `verify-packaged-convert.mjs` 9 项、`DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe verify-update-electron.mjs`
  通过。功能本身的验证见本次改动（四十九）（五十）。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（五十二，未发版）：达梦列注释不显示修复

问题（2026-12-20，用户截图）：达梦表结构页「列」的注释列是空的，但表描述能正常显示。
用户给的表是 `hms.peis_occ_require_projects`。

排查（真库 SYSDBA@127.0.0.1:5236）：
- 列注释实际存在：`all_col_comments` 里是「唯一标识 / 职业病体检类型 / 职业病危害因素 / 职业病项目」，
  但它的 `OWNER` 记录成了 `SYSDBA`，而 `all_tab_columns` / `all_tables` 的 owner 是 `hms`。
  原查询 `cc.owner = c.owner` 关联不到，注释就变成 null；表注释在 `all_tab_comments` 里 owner 正确，所以不空。
- 复现：SYSDBA 下新建 schema + table 再 `COMMENT ON COLUMN`，`ALL_COL_COMMENTS.OWNER` 同样错记 SYSDBA；
  `DBA_COL_COMMENTS.OWNER` 正确（是新 schema）。
- 结论：这不是注释没写，而是达梦 `ALL_COL_COMMENTS` 的 owner 字段有问题，应该查 `DBA_COL_COMMENTS`。

修复：
- `server/drivers/dameng.js` 的 `fetchColumns`：注释关联视图改为先查 `dba_col_comments`（owner 正确），
  查询失败（普通用户权限不足）时回退 `all_col_comments`；其他列元数据查询不变。

验证：
- API `listColumns` / `table-detail` 对该表返回列注释：ID=唯一标识、ZYB_DANGER_FACTOR=职业病体检类型、
  ZYB_PETYPE=职业病危害因素、ZYB_PROJECT_ID=职业病项目。
- Puppeteer 打开 `hms.peis_occ_require_projects` 结构页，注释列显示上述 4 条注释（截图存 `shots/dm-column-comments.png`）。
- `node scripts/test-dameng-loader.mjs` 通过；临时测试 schema 已清理。
- **已打包进 0.5.7**（2026-12-20 18:00 重打，见本次改动（五十三））。

## 本次改动（五十三，0.5.7 重打包）：把达梦列注释修复打进 0.5.7

用户要求「重打为0.5.7」（版本号保持 0.5.7）：
- 打包命令（npmmirror 镜像）：`ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'`
  `ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'` `npm run dist:win`。
- 产物（2026-12-20 18:00）：
  - `release/DBShell-0.5.7-setup.exe`（83,713,500 字节，sha256
    `1d898bd89943a640e70e99dac33c6313f6f2169ed835e9ed64340227c5e0d755`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,982 字节，sha256
    `9efd61c71acbe34789f3fe9ef485af3880b5ebfcba686c342767257673088855`）
  - `release/latest.yml` 更新为 0.5.7（size 83,713,500，releaseDate 2026-12-20T10:00:40.109Z）。
- 核对：包内 `resources/app/package.json` 版本 0.5.7；内嵌 `dist/assets/index-pcl6kH8v.js`（1,017,814 字节）/
  `index-eUjbOvJ7.css` / `xlsx-BN1j4uYL.js` 与工作区一致；包内 `server/drivers/dameng.js` 含
  `dba_col_comments` 的 `fetchColumns`（DBA 视图优先，回退 ALL）。
- 包含内容：本次（五十二）达梦列注释修复，以及（五十一）之前的所有功能。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；`verify-packaged-multi-db.mjs` 11 项、
  `verify-packaged-convert.mjs` 9 项、`DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe verify-update-electron.mjs`
  通过。修复本身的验证见本次改动（五十二）。
- **未安装到 `D:\DBshell`、未发 Gitee**：`release/latest.json` 未重新生成。

## 本次改动（五十四，0.5.7 重打包）：统一修复达梦列类型 / 注释元数据 + SQLite 空表表头

用户要求「先指定修改计划，包含这些内容的都要改……同一类有关系问题都改了，修改完打包成 0.5.7」。
这次不再只修单个点，而是把结果集列元数据这一类一次补齐：

计划与实现：
1. **DM 结果集列类型**：`dameng.js` 的 `runStatement` 给 dmdb 传 `extendedMetaData: true`，
   空结果 / 全 NULL 表 / 任意 SELECT 都能拿到真实类型（之前 dmdb 的 metaData 只有列名，没行可推断就显示 UNKNOWN）。
   覆盖表数据页、过滤查询、查询页、`streamRows`。
2. **DM 表 / 视图数据页表头**：带 target 时先用 `fetchColumns` 查表结构（完整类型如 `VARCHAR(80)` + 列注释），
   按列名补到结果列；空表、无主键只读表、视图、过滤结果都生效；同一份列元数据传给
   `safeEditContext` / `resolveEditContext`，不重复查。任意 SQL 没有 target 时只保证类型名。
3. **DM 列注释来源统一**：结构页、数据表头、侧栏搜索都先查 `DBA_COL_COMMENTS`，权限不足再回退
   `ALL_COL_COMMENTS`（修掉 SYSDBA 下 owner 错记成 SYSDBA 导致的注释丢失）。
4. **DM 侧栏搜索**：`searchObjects` 补上列注释搜索（表名 / 列名 / 表注释 / 列注释），
   返回 `comment`；表注释放 `comment`、列类型放 `sub`，与侧栏占位「搜表名/列名/注释」一致。
5. **同类审计**：SQLite 的空表 / 全 NULL 表表头同样会显示 UNKNOWN，且 sql.js 的 `db.exec` 在 0 行时
   根本不返回 sets；`sqlite.js` 的 `runStatement` 带 target 时用 `PRAGMA table_info` 的声明类型，
   0 行时也返回带列头的 rows 结果集。MySQL / PG / MSSQL / Oracle 空结果类型来自驱动元数据，不受影响；
   SQLite 没有列注释概念。
6. 测试补充：`test-dameng-loader.mjs` 的假 dmdb 现在只在 `extendedMetaData` 时返回 `dbTypeName`，
   并模拟 `DBA_COL_COMMENTS` 注释；`_dameng-fake-child.mjs` 断言空结果类型与列注释来源；
   `test-sqlite-driver.mjs` 新增「空表带 target」用例。
7. 真库 / UI 回归：
   - API（真达梦 hms.peis_occ_dic_match，0 行）：带 target 的列 = `VARCHAR(80)`…`SMALLINT` + 8 条注释，
     edit 上下文仍在（无主键 → 只读）；不带 target 只有类型名；`SELECT 1... WHERE 1=0` 也有类型；
     `peis_occ_require_projects` 的编辑上下文主键 / columnMeta 正常。
   - 侧栏搜索「唯一标识」「机构编码」「职业病字典」分别命中列注释、表注释，结果带 comment。
   - Puppeteer 打开表数据页：表头显示 `VARCHAR(80) / 机构编码` 等 8 组，无 UNKNOWN；侧栏按注释搜索正常；
     截图 `shots/dm-meta-complete.png`。
   - 单元 / 回归：`test-dameng-loader`、`test-sqlite-driver`（28 项）、`test-driver-aliases`、
     `test-driver-registry`、`test-oracle-driver`、`test-mssql-driver`、`test-rollback-dameng`、
     `verify-sidebar-copy-rows`、`verify-driver-menus`、真库 `verify-real-edit-ddl dameng` 全部通过。
8. 打包 0.5.7（2026-12-20 18:15）：
   - `release/DBShell-0.5.7-setup.exe`（83,714,269 字节，sha256
     `d3de31c62a46c05bf5900c261ea821958830e52a5118f8eb4f25dd4271b13e28`）
   - `release/DBShell-0.5.7-setup.exe.blockmap`（88,943 字节，sha256
     `182fc97a348849451c42151c1225fa5881341666179b77e06019b52d8f317d27`）
   - `release/latest.yml` size 83,714,269，releaseDate 2026-12-20T10:15:25.503Z；
     包内版本 0.5.7，dist 资源与工作区一致；打包冒烟（multi-db / convert / 打包版 update-electron）通过。
   - **未安装到 `D:\DBshell`、未发 Gitee**，`release/latest.json` 未重新生成。

## 本次改动（五十五，0.5.7 重打包）：成功消息/失败汇总折叠 + 编辑器点选整条语句 + 过滤栏字段联想

需求（2026-12-23，用户四条 + 打包 0.5.7）：
1. 多条成功的消息（消息 N）和图二失败消息一样，默认只显示摘要，点击展开详细信息；
2. 去掉图二中蓝框那一行（失败汇总顶部的页签栏），只显示红框里的分栏内容；成功消息统一成右边一样，
   默认摘要、点击展开详细信息；
3. SQL 编辑器鼠标点进一条语句默认选中整条，按 Ctrl+Enter 或上方「运行」只执行这一条；
4. 表过滤栏输入过滤条件时自动出现字段联想（如输入 `fi` 出现 `file_id`、`file_name` 等）。

实现：
- `web/src/components/ResultPane.tsx`：
  - 成功语句统一成 `.success-item` / `.success-summary` / `.success-detail`（data-action
    `success-item` / `toggle-success`），默认折叠（摘要含「第 N 条语句执行成功」、影响或返回行数、耗时），
    点击展开 SQL、影响行数 / 自增 ID / 服务器消息 / 返回行列数；新增 `successes` / `successCount`。
  - 「消息 N」页（`statement.kind === 'command'`）也用同一个可折叠成功项，不再显示整张展开的 msg-card。
  - 失败汇总页左栏从「OK 简单文字」改成成功语句列表，和右栏失败项一样的摘要/展开交互；
    分栏左头保留「共 N 条语句 · 查询时间 Xms」，没有成功语句时显示 `.success-empty`。
  - `hideResultHead = !headStart && showFailures && !hasRowResults`：没有数据结果时（图二场景）
    失败页不渲染顶部 `.result-head`；有「结果 N」数据结果时仍保留页签栏方便切回，表标签的 `headStart` 永不隐藏。
  - `expandedSuccess` / `expandedFailure` 随 `runSeq` 重置；保留原失败项类名/交互不变。
- `web/src/styles.css`：新增 `.success-items` / `.success-item` / `.success-summary` / `.success-detail` /
  `.exec-side-meta` / `.exec-empty` 样式（绿色系，与失败红色系对应）；去掉不再使用的 `.exec-success-*` 旧样式。
- `web/src/sql-statements.ts`（新增）：前端版语句切分 `splitSqlRanges` / `statementRangeAt` / `isBlankSql`，
  规则对齐 `server/sql/split.js`（引号、注释、MySQL `DELIMITER`、PG `$tag$`、MySQL `#` 注释），返回字符下标。
- `web/src/components/SqlEditor.tsx`：
  - `EditorView.domEventHandlers` 的 `mousedown` 记录点前选区、`mouseup` 单次点击且无选区时按
    `statementRangeAt` 选中光标所在整条语句（范围含结尾分号/自定义分隔符，必要时带上 `DELIMITER` 指令）；
    拖选文字、双击/三击保持原行为；对同一条已选中语句再点一次回到普通光标，方便编辑。
  - Ctrl+Enter 与工具栏「运行」（`runHandleRef`）继续共用 `runCurrent`：有选区只执行选区，没选区仍执行整段
    （保留原行为，粘贴多语句脚本直接运行不受影响）。
  - 选区状态写进 `.editor-host` 的 `data-selection-*`（含 `data-selection-text`，供自动化测试读取）。
- `web/src/components/TableFilterInput.tsx`（新增）：过滤输入框封装，输入标识符前缀时按当前表列名做前缀匹配
  （不区分大小写，精确匹配优先），候选显示列名 / 类型 / 注释；支持 `↑↓`、Enter/Tab 选中、鼠标点击、
  Esc 关闭；字符串字面量内不弹候选；无候选时 Enter 仍执行过滤（兼容旧行为）。`data-action`：
  `table-filter-input` / `table-filter-suggestions` / `table-filter-suggestion`（`data-column`）。
- `web/src/App.tsx`：过滤栏改用 `TableFilterInput`，候选来自当前表数据结果 `statement.columns`
  （缺失时退回 `edit.columns`，不额外请求）；替换原 `input` 时保持 `.table-filter-bar` 结构。
- 测试：
  - 新增 `scripts/verify-sql-ux.mjs`（自带临时服务 + SQLite）覆盖四条需求：过滤栏前缀联想（键盘/鼠标/
    字符串内不弹/回车执行）、点选整条语句后运行按钮/Ctrl+Enter 只执行这条、字符串内分号不切断、
    再点一次回普通光标、3 个消息页签默认折叠/点击展开、失败汇总隐藏顶部页签栏且成功项逐条摘要/展开。
  - 更新 `scripts/verify-ui-changes.mjs`（成功头/成功项/失败页隐藏头部等新断言）、
    `scripts/verify-table-filter.mjs`（增加输入 `na` 联想 `name`、Enter 选中、清空关闭候选）。
- 文档：`AGENTS.md` 增加三项交互约定与 `verify-sql-ux.mjs` 命令，更新 0.5.7 安装包信息。

验证（2026-12-23）：
- `npx tsc --noEmit`、`npm run build` 通过。
- `node scripts/verify-sql-ux.mjs` 全部通过（截图 `shots/verify-sql-ux-*.png`）。
- 自带临时服务的页面回归：`verify-saved-queries` / `verify-sidebar-copy-rows` / `verify-table-all-rows` 通过。
- 临时复制数据目录起 3001 服务（未动原 `%APPDATA%\DBShell\dbshell-data`，脚本结束后停服并删除临时目录）：
  `verify-ui-changes` / `verify-table-filter` 通过（MySQL `cloud`，临时表 `zz_ui_verify_tmp` 已清理）。
- 打包 0.5.7（2026-12-23 20:02，npmmirror 镜像 `npm run dist:win`）：
  - `release/DBShell-0.5.7-setup.exe`（83,715,962 字节，sha256
    `62f00c4744582086a68918285fe3f408b903e8b2f0678cce2450164630e0092f`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,936 字节，sha256
    `5e89cc727dc253dee6d8d3ed10462dfafcc903f71b845d30aa9950813da56dcd`）
  - `release/latest.yml` size 83,715,962，releaseDate 2026-12-23T12:02:07.048Z；
    包内 `resources/app/package.json` 版本 0.5.7，内嵌 `dist/assets/index-CvE6agb3.js`（1,023,594 字节）/
    `index-BMa7tX7Q.css`（91,554 字节）/ `xlsx-BN1j4uYL.js`（488,379 字节）与工作区一致。
  - 打包冒烟：`verify-packaged-multi-db.mjs` 11 项、`verify-packaged-convert.mjs` 9 项通过。
  - **未安装到 `D:\DBshell`、未发 Gitee**，`release/latest.json` 未重新生成。

## 本次改动（五十六，0.5.7 重打包）：单边结果占满窗口 + 「新建查询」按钮后移

需求（2026-12-23，用户三条 + 打包 0.5.7）：
1. 如果只有成功或者只有失败，整个窗口就只显示成功或者失败的消息；
2. 「新建查询」按钮放到「诊断」按钮后面，方便点击；
3. 所有类型的数据库都要同步这次修改。

实现：
- `web/src/components/ResultPane.tsx`：
  - 失败汇总分栏按实际内容渲染：`showSuccessSide = successCount > 0`、`showFailureSide = failures.length > 0`，
    只有一边有内容时不再渲染空的另一边；`.exec-split` 加 `single` 类（单栏占满窗口）。
  - 单栏为失败时，失败栏头部补上「共 N 条语句 · 查询时间 Xms」；双向都有内容时仍在成功栏头部显示。
  - 成功 / 失败项的默认摘要、点击展开、无数据结果时隐藏顶部页签栏等上一轮行为保持不变。
- `web/src/styles.css`：`.exec-split.single { grid-template-columns: minmax(0, 1fr); }`。
- `web/src/App.tsx`：顶栏按钮顺序调整为
  新建连接 / 导入转换 / 用户管理 / SQL 历史 / 操作审计 / 诊断 / 新建查询；
  「新建查询」按钮加 `data-action="new-query"`，其余逻辑（跟随侧栏选中连接、禁用条件）未变。
- 所有数据库类型：结果区 `ResultPane`、顶栏 `App` 和过滤栏 `TableFilterInput` 都是共享组件，
  没有按驱动分支，8 种数据库连接共用同一套界面。
- 测试：
  - `scripts/verify-sql-ux.mjs` 增加顶栏按钮顺序断言、只有成功时不显示失败栏、
    只有失败时 `.exec-split.single` 单栏且无成功栏、宽度占满 `.result-body`。
  - `scripts/verify-ui-changes.mjs` 同步顶栏顺序断言与全部失败时单栏断言。

验证（2026-12-23）：
- `npx tsc --noEmit`、`npm run build` 通过。
- `node scripts/verify-sql-ux.mjs` 全部通过（截图 `shots/verify-sql-ux-only-failure.png` 等）。
- 临时复制数据目录起 3001 服务后 `node scripts/verify-ui-changes.mjs` 全部通过（未动原数据目录，临时表已清理）。
- 打包 0.5.7（2026-12-23 20:22，npmmirror 镜像 `npm run dist:win`）：
  - `release/DBShell-0.5.7-setup.exe`（83,715,924 字节，sha256
    `cad254892e4367ad3155443d8424040483da5318dfe3e35a4374e64b72c1baaa`）
  - `release/DBShell-0.5.7-setup.exe.blockmap`（88,904 字节，sha256
    `38731d5ddf8a4a5bc7c81ddefba70ca2a99435f0de5c2f357de241d3f12a5455`）
  - `release/latest.yml` size 83,715,924，releaseDate 2026-12-23T12:22:46.910Z；
    包内 `resources/app/package.json` 版本 0.5.7，内嵌 `dist/assets/index-CrhwOi7o.js`（1,023,709 字节）/
    `index-Bietg5HL.css`（91,609 字节）/ `xlsx-BN1j4uYL.js`（488,379 字节）与工作区一致。
  - 打包冒烟：`verify-packaged-multi-db.mjs` 11 项、`verify-packaged-convert.mjs` 9 项通过。
  - **未安装到 `D:\DBshell`、未发 Gitee**，`release/latest.json` 未重新生成。
