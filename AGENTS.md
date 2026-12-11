# DBShell 项目说明（AGENTS.md）

轻量数据库客户端：Electron 22（Chromium 108）+ React 19 + Vite + Node/Express。
支持 MySQL / MariaDB / TiDB / PostgreSQL / SQL Server / Oracle / SQLite / 达梦 DM8
（后四种支持连接、SQL、表/列浏览、数据编辑、建表改表、索引设计、单表与整库导出；
SQL Server / Oracle / 达梦另有诊断与用户管理，达梦驱动需用户自装）。
工作目录 `D:\tool\数据库`，当前版本 **0.5.0**。

## 开工前

- 先读 [HANDOFF.md](HANDOFF.md)：里面是已完成改动、关键实现点、验证命令和遗留问题。
- 别动用户数据：本机 MySQL（127.0.0.1:3306，root）里 `cloud` / `studywords` 等是测试数据，
  验证脚本只允许临时建/删 `cloud.zz_ui_verify_tmp`，结束后必须清掉。

## 常用命令

```bash
npx tsc --noEmit                      # 类型检查
npm run build                         # 构建到 dist/
node server/index.js                  # 起服务，http://127.0.0.1:3001
node scripts/verify-ui-changes.mjs    # 无头 Chrome 自检（7 组），需先 build + 起服务
node scripts/test-update-core.mjs     # 更新逻辑单元测试（不依赖 electron）
node scripts/test-publish-update.mjs  # 生成 latest.json 的脚本测试（纯函数 + CLI 实跑）
node scripts/publish-update.mjs       # 生成 release/latest.json（--interactive 走向导；也可双击「生成更新清单.bat」）
node scripts/test-publisher.mjs       # 发布更新工具测试（假 Gitee，不联网）
node scripts/test-publisher-pick-path.mjs  # 「浏览…」中文路径编码（真跑 PowerShell）
node scripts/verify-publisher-ui.mjs  # 发布更新工具网页端自检（假 Gitee + 无头浏览器）
npm run publisher                     # 打开发布更新工具（本地网页；也可双击「发布更新.bat」）
npm run dist:publisher                # Electron 版 exe（65 MB，零依赖）→ release/publisher/
npm run dist:publisher:light          # 轻量版 exe（约 48 KB，需要本机 Node）→ release/publisher/
node scripts/verify-publisher-launcher.mjs  # 验证轻量版启动器（真实拉起 + 关闭接口）
node scripts/verify-publisher-exe.mjs # 验证打包好的 exe（假 Gitee + CDP 驱动窗口）
node scripts/verify-update-ui.mjs     # 更新弹窗 UI 自检，需先 build + 起服务
node scripts/verify-update-electron.mjs  # 真 Electron 端到端更新流程（含静默安装参数校验）
env -u ELECTRON_RUN_AS_NODE npx electron scripts/verify-zoom-shortcuts.cjs  # 视图缩放快捷键（Ctrl+= / Ctrl+- / Ctrl+0）
DBSHELL_E2E_BIN=release/win-unpacked/DBShell.exe node scripts/verify-update-electron.mjs  # 同上，但测打包版本身
node scripts/test-pg-column-comments.mjs # PG 列注释解析（假 client，无需 PG 服务）
node scripts/verify-column-comments.mjs  # 列注释显示自检，需先 build + 起服务
node scripts/test-binlog-config-path.mjs # binlog 未开启时 my.ini / my.cnf 完整路径推导
node scripts/verify-ui-tweaks.mjs        # 欢迎页图标/空结果/binlog 提示（0.4.4），需先 build + 起服务
node scripts/verify-table-filter.mjs     # 表视图 WHERE 过滤栏（0.4.3+），需先 build + 起服务
node scripts/verify-connection-picker.mjs # 新建连接类型选择页（8 种类型），需先 build + 起服务
node scripts/test-driver-registry.mjs    # 驱动注册表 / 501 兜底 / meta 校验
node scripts/test-driver-aliases.mjs     # MariaDB / TiDB 别名
node scripts/test-driver-alias-live.mjs  # 别名连本机 MySQL（只读）
node scripts/test-connection-store-file.mjs # 文件型连接保存（临时数据目录）
node scripts/test-mssql-driver.mjs       # SQL Server 驱动（假客户端 + 错误路径 + edit 上下文）
node scripts/test-oracle-driver.mjs      # Oracle 驱动（假客户端 + 错误路径 + edit 上下文）
node scripts/test-sqlite-driver.mjs      # SQLite 驱动（真 sql.js + 临时库 + 写入/DDL/备份）
node scripts/test-dameng-loader.mjs      # 达梦 dmdb 加载器（假模块）
node scripts/test-driver-install.mjs     # 达梦驱动下载/压缩包导入（假 registry，不联网）
node scripts/test-ddl-dialects.mjs       # 五种方言的建表/改表/复制表 SQL 生成
node scripts/test-export-tables.mjs      # 单表导出 SQL 按方言生成
node scripts/test-index-ddl.mjs          # 索引设计 SQL（四驱动 dryRun）
node scripts/test-dump-dialects.mjs      # 整库导出脚本按方言生成
node scripts/verify-driver-form.mjs      # 连接表单按 meta 渲染，需先 build + 起服务
node scripts/verify-driver-manager.mjs   # 设置 → 数据库驱动页，需先 build + 起服务
node scripts/verify-sqlite-ui.mjs        # SQLite 真文件端到端，需先 build + 起服务
node scripts/verify-capability-gating.mjs # 能力门控，需先 build + 起服务 + 本机 MySQL
node scripts/verify-packaged-multi-db.mjs # 打包版类型页冒烟（需先 npm run dist:dir）
node scripts/verify-real-oracle-dameng.mjs # 真 Oracle / 达梦（ORA_PASSWORD / DM_PASSWORD 环境变量）
node scripts/verify-real-edit-ddl.mjs mssql # 真库编辑 + DDL 实测（oracle / dameng 换参数；密码走环境变量或 .secrets/db-passwords.json）
MSSQL_PASSWORD=... node scripts/verify-real-mssql.mjs # 真 SQL Server（测试库/账号需自备）
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/compat-node16.cjs # Electron 22/Node16 冒烟
npm run desktop                       # Electron 窗口（用本地 dist）
npm run dist:mac                      # macOS 安装包（dmg+zip，x64/arm64）；⚠️ 只能在 macOS 上跑
npm run dist:mac:dir                  # 同上只出 .app，验证用；同样只能在 macOS 上跑
```

## 打包（GitHub 在本机不可达，必须带镜像）

```bash
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
npm run dist:win
```

产物在 `release/DBShell-<version>-setup.exe`；打包后核对
`release/win-unpacked/resources/app/package.json` 的版本与内嵌 `dist/assets` 哈希。

macOS 包只能在 macOS 上打（Windows 上 electron-builder 直接报
`Build for macOS is supported only on macOS`），命令是 `npm run dist:mac`，
详见 [docs/mac打包说明.md](docs/mac打包说明.md)。Mac 上也可以直接双击根目录的
`打包mac版.command`（自动检查 Node、npm ci、dist:mac）；重新生成 Mac 源码包用
`python scripts/pack-mac-source.py`（会保留 `.command` 的可执行权限）。

代码在 GitHub 时也可以用 CI：`.github/workflows/build-mac.yml`（Actions → Build macOS →
Run workflow，macOS 运行器出 dmg/zip），步骤和计费说明见
[docs/GitHub-Actions打包mac.md](docs/GitHub-Actions打包mac.md)。

## 当前交互约定（别无意改回去）

- 表标签页只显示数据：不渲染 SQL 编辑器/预览 SQL，`runQuery` 传 `skipHistory`，不写 SQL 历史。
- 表格编辑没有「编辑」开关：双击单元格即编辑，失焦自动暂存（不用回车），保存/删除都要显式点「保存」。
- 刷新只在标签栏右侧；表视图工具栏（数据/结构）与编辑按钮同一行，按钮靠右。
- 运行报错：失败页左右分栏，左「成功」简单文字、右「失败」概述可展开；数据结果仍走「结果 N」页签。
- 自动回滚：binlog 文件用下拉选择全部文件（不再固定最新 6 个）。
- 表头显示列注释：列名 / 类型 / 中文注释三行；没有注释的表仍保持 42px 表头。
- 「新建查询」跟随侧栏当前选中的连接：选中库/表后新建查询用该连接/库，没选中才用当前标签的连接
  （`App.tsx` 的 `newQueryTarget` / `createQueryTab`，四个入口共用，别改回只看 activeConnection）。
- 新建连接分两步：先选数据库类型（8 种，卡片来自 `/api/meta` 的 meta.form），点一下进表单；
  编辑连接直达表单，不经过类型页。类型图标在 `DriverLogo.tsx`，新增驱动时在那里补。
- 驱动 meta（`server/drivers/meta.js` 的 form / capabilities / install）是单一来源：
  按驱动实际实现声明能力，前端按 capabilities 隐藏/放开编辑、建表、索引、用户、诊断、导出入口，
  后端缺失方法由 `getDriver()` 统一返回 501，别在路由里各写一套。
- SQL Server / Oracle / SQLite / 达梦支持**编辑 + 建表改表 + 单表导出 + 索引设计 + 整库导出**；
  SQL Server / Oracle / 达梦另有**诊断**（执行计划 / 慢 SQL / 锁 / KILL）与**用户管理**，
  SQLite 没有用户/诊断概念（能力里不含 users / diagnose）。
- SQLite 是**可写**的：写语句成功后自动写回 `.db` 文件，首次写入前备份成 `<file>.bak`；
  写前会比对文件 mtime，被别的程序改过就拒绝写入（409）。改列类型/默认值仍不支持（SQLite 语法限制，
  会给出明确中文提示）。
- 表预览 SQL 与导出 SQL 都按驱动拼（SQL Server `TOP`、Oracle/达梦 `ROWNUM`、SQLite `LIMIT`）；
  单表导出（CSV / JSON / XLSX）与整库 SQL 脚本四种新驱动都支持（见 `server/dump.js` 的方言分支）。
- 索引设计器通过 `CAPABILITY.INDEX` 判断：MySQL / PostgreSQL / SQL Server / Oracle / 达梦 / SQLite 都支持，
  主键索引不允许在索引设计器里改（SQL Server 主键是约束、SQLite 自动索引）。
- 诊断面板（`web/src/panels/DiagnosePanel.tsx`）按驱动隐藏 binlog / 自动回滚页签与 MySQL 专属开关；
  新增诊断能力时记得验证「非 MySQL 驱动不显示这些入口」。
- 用户管理对新驱动是简化版：SQL Server 管服务器级 LOGIN，Oracle/达梦按角色与系统权限 GRANT；
  host / 资源限制 / 库级权限页签只对 MySQL / PostgreSQL 显示。
- 达梦 `dmdb` **不要**加进 package.json 依赖或安装包（许可证禁止二次分发）；
  加载路径见 `server/drivers/dameng.js`，默认 `%DBSHELL_DATA%\\drivers\\dmdb`。
- 设置 → **数据库驱动** 是常驻页：列安装状态 + 打开驱动目录；别删掉。
- 设置对话框内容区固定高度（`.settings-layout` 540px + `.settings-body` 滚动），切换分类窗口不跳动；
  别改回按内容自适应高度。关于弹窗副标题只有「轻量数据库客户端」，不要再加数据库列表。
- 帮助菜单：「检查更新…」下载后原地升级；「获取最新版本安装包」只把最新版存到系统
  「下载」目录（不安装、不重启），下载目录里已有同版本校验通过的文件会复用；
  「关于 DBShell」是界面弹窗（`AboutDialog`），显示版本 + 自动检查开关 + 检查更新按钮。
- 设置里**没有**「关于」分类（已挪到帮助菜单，别加回去）；设置分类 = 数据存储 + 数据库驱动 + 两个「待接入」占位。
- 帮助 → 关于只显示程序版本 + 自动检查开关 + 检查更新按钮：不显示 Electron/Chromium/Node，
  也不显示更新源输入框（更新源固定在 `package.json`，测试用 `DBSHELL_UPDATE_URL`）。
- 视图菜单缩放走 `desktop/zoom.cjs` 的 `before-input-event`（Ctrl+= / Ctrl+Shift+= / Ctrl+- / Ctrl+0），
  别改回 `role: zoomIn/zoomOut`：role 的默认加速度只认小键盘 +，普通键盘按 Ctrl+= 会没反应。
- **macOS 差异**：数据目录用 `~/Library/Application Support/DBShell/dbshell-data`（`.app` 只读，
  不再写 exe 旁的 `DBdata`）；菜单有标准应用菜单；**自动更新只支持 Windows**
  （`updater.cjs` 的 `SUPPORTED` 判断，mac 不检查、不下载，帮助菜单也不显示更新入口）；
  图标是 `desktop/icon.icns`（`scripts/make-icns.py` 生成）。
- `scripts/**`、`tools/**` 和根目录 `*.bat`（含「生成更新清单.bat」「发布更新.bat」）**不进安装包**，
  只在仓库里给开发者用；`package.json` 的 `build.files` 已显式排除，别去掉。

## 已知遗留

- SQL Server 2025 Express / Oracle 23ai Free / 达梦 DM8 都已用本机实例实测；临时库表已清理。
  SQL Server 目前只支持 SQL 账号（Windows 集成认证未实现），且需要 TCP 端口；命名实例先固定端口。
- SQLite 可写（写语句成功后写回文件 + 首次写入前 `.bak` 备份）；SQL Server / Oracle / 达梦也支持
  数据编辑、建表改表、单表导出、索引设计、整库导出，以及诊断与用户管理（简化版）。
  SQLite 没有用户/诊断（能力里不含 users / diagnose）。
- SQL Server 改列**默认值**暂不自动生成（默认约束是具名对象，会提示手写 SQL）；SQLite 不支持直接改列类型。
- 整库导出不处理外键顺序、自增/序列、用户权限；Oracle/达梦的对象级权限只读展示。
- Oracle 的索引、诊断、用户管理**需要实例密码复验**（SQL Server / 达梦已实测）。
- 达梦驱动**不随安装包分发**（LICENSE 禁止二次分发）：未装时连接对话框给「因版权限制」说明 + 三个入口：
  「安装驱动」（`POST /api/drivers/:id/install`，后端从 npm 官方源下载 dmdb + 依赖 iconv-lite/safer-buffer
  到 `<数据目录>/drivers`，校验 integrity，自动 reload）、复制 npm 命令、「选择驱动文件」
  （`POST /api/drivers/:id/import-archive`，只解压用户选的 zip/tgz）。**别把驱动包打进安装包**。
  手动装完点「重新检测」走 `POST /api/drivers/dmdb/reload`，不用重启。
- Db2 / DuckDB / Apache Hive / Drill / Calcite Avatica 还没接入；Db2/Drill/Calcite 只有 JDBC，后续要做 JDBC 桥。
- 达梦 dmdb 需用户自备；内置要先把授权谈下来，不能直接打包。
- 0.5.0 安装包已打：`release/DBShell-0.5.0-setup.exe`（82 MB）+ `.blockmap`；
  打包版冒烟（`verify-packaged-multi-db.mjs`）通过；**还没发 Gitee**（latest.json 待生成）。
- `scripts/ui-smoke.mjs` 还是旧交互断言（「编辑」按钮、6 个 binlog 方块），`npm run smoke` 会失败。
- `DBShell操作手册.docx` 未按 0.3.1 重新生成（生成脚本 `scripts/gen_manual.py` 已更新）。
- **macOS 版打包配置已就绪，但没在 Mac 实机上打过包**：`npm run dist:mac` 需要在 macOS 上第一次实跑，
  ad-hoc 签名在 Apple 芯片上的首次启动也要真机确认。
- 发版时记得同步 `package.json` / `package-lock.json` 的版本号。