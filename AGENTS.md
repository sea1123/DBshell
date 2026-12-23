# DBShell 项目说明（AGENTS.md）

轻量数据库客户端：Electron 22（Chromium 108）+ React 19 + Vite + Node/Express。
支持 MySQL / MariaDB / TiDB / PostgreSQL / SQL Server / Oracle / SQLite / 达梦 DM8
（后四种支持连接、SQL、表/列浏览、数据编辑、建表改表、索引设计、单表与整库导出；
SQL Server / Oracle / 达梦另有诊断与用户管理；自动回滚按库实现：MySQL/MariaDB 用 binlog，
Oracle 用 LogMiner，达梦用闪回/LogMiner，SQL Server 用 CDC，SQLite 用 `.bak` 整库恢复，
PG/TiDB 只给说明；达梦驱动需用户自装）。
工作目录 `D:\tool\数据库`，当前版本 **0.5.7**。

## 开工前

- 先读 [HANDOFF.md](HANDOFF.md)：里面是已完成改动、关键实现点、验证命令和遗留问题。
- 全量回归按 [docs/测试清单.md](docs/测试清单.md) 的顺序跑：编译 → 单元 → 页面（不连库）→
  页面（连 MySQL）→ 真库 → Electron → 打包 → 发布工具；发版前至少跑完前 6 层。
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
node scripts/verify-align-and-storage.mjs # 侧栏「＋新建连接」对齐 + 设置数据存储只读展示（自带临时服务）
node scripts/verify-connection-delete.mjs # 删除连接后 connections.json 同步（含两个实例共用一个数据目录）
node scripts/verify-table-filter.mjs     # 表视图 WHERE 过滤栏（0.4.3+），需先 build + 起服务
node scripts/verify-sql-ux.mjs           # 成功消息折叠 / 失败汇总 / 编辑器点选整条语句 / 过滤栏字段联想（自带临时服务 + SQLite）
node scripts/verify-connection-picker.mjs # 新建连接类型选择页（8 种类型），需先 build + 起服务
node scripts/verify-connection-activate.mjs # 点侧栏连接切换当前连接（自带临时服务 + SQLite 连接）
node scripts/verify-sidebar-copy-rows.mjs # 启动不自动打开连接、侧栏展开自动加载库/表、右键连接菜单、搜索结果随 DDL 刷新、复制到表 + 切目标库（自带临时服务 + SQLite）
node scripts/verify-driver-menus.mjs # 侧栏连接 / 库（模式）右键菜单按驱动能力显示（达梦 / Oracle / TiDB / MySQL 系 / PG / SQL Server / SQLite，自带临时服务 + 假连接）
node scripts/verify-view-annotations-desktop.mjs # 桌面版本机私有视图注释写入 / 数据目录持久化 / 重启后读回（真实 Electron + 临时数据目录）
node scripts/verify-view-notes-import.mjs # 视图私有注释批量导入：两列粘贴 / 整张数据字典自动认列 / 按列顺序 / CSV / 多工作表 xlsx / 只填空（自带临时服务 + SQLite）
node scripts/verify-table-all-rows.mjs # 表数据页不再 LIMIT 200：整表 350 行都显示、预览 SQL 无 LIMIT、过滤栏仍可用（自带临时服务 + SQLite）
node scripts/verify-sql-filters-and-collation.mjs # 5MB SQL 导入 / 历史、审计、诊断跟随当前连接 / 排序规则下拉（自带服务）
node scripts/verify-transfer-progress.mjs # 导出 / 导入进度弹窗 + 100MB 提示 + 内容选择 + 导出先选后导（自带临时服务 + SQLite）
node scripts/verify-cli-import-ui.mjs # 超过 100MB 的 .sql 自动切 mysql 命令行 + 小文件手动勾选 + 内容选择（自带临时服务 + 假 MySQL 连接）
node scripts/test-file-convert.mjs      # 导入文件转换核心 / 接口：xlsx/xls/csv/json 解析、目标表列映射生成 SQL、直接导入已有表（自带临时服务 + SQLite）
node scripts/verify-file-convert-ui.mjs # 导入转换弹窗：目标表列映射、三种处理方式、xls、直接导入、复制 SQL、模拟保存框（自带临时服务 + SQLite），需先 build
node scripts/verify-file-convert-desktop.mjs # 桌面版转换保存桥冒烟（preload 接口 / IPC 一次性 token），需先 build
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
node scripts/test-sql-content.mjs       # SQL 内容分类 / 多行 INSERT writer / 大文件流式筛选（纯单元）
node scripts/test-transfer-jobs.mjs      # 导出任务 / 导入进度流 / 100MB 上限 / 内容筛选 / 整体事务（自带临时 SQLite 服务）
node scripts/test-mysql-cli-import.mjs   # mysql 命令行导入（参数 / 密码选项文件 / 接口；有本地 MySQL 或 MYSQL_PASSWORD 才跑集成部分）
node scripts/test-index-ddl.mjs          # 索引设计 SQL（四驱动 dryRun）
node scripts/test-dump-dialects.mjs      # 整库导出脚本按方言生成 + 只表结构/只数据 + 单表结构
node scripts/test-rollback-core.mjs      # 回滚事务执行器（假 client）
node scripts/test-rollback-mysql.mjs     # MySQL 系回滚 / TiDB 识别
node scripts/test-rollback-oracle.mjs    # Oracle LogMiner SQL_UNDO 解析（假 client）
node scripts/test-rollback-dameng.mjs    # 达梦闪回 / LogMiner UNDO 解析（假 client）
node scripts/test-rollback-mssql.mjs     # SQL Server CDC 逆向 SQL（假 client）
node scripts/test-rollback-sqlite.mjs    # SQLite .bak 恢复（真 sql.js + 临时文件）
node scripts/test-audit-database-filter.mjs # SQL 历史 / 审计按数据库过滤 + 候选库
node scripts/verify-rollback-ui.mjs      # 自动回滚页 UI 自检（MySQL / 不可用页 / SQLite），需先 build + 起服务
node scripts/verify-real-rollback.mjs    # 真库回滚演练（MySQL/SQLite 免密；Oracle/DM/MSSQL 读环境变量）
node scripts/verify-driver-form.mjs      # 连接表单按 meta 渲染，需先 build + 起服务
node scripts/verify-driver-manager.mjs   # 设置 → 数据库驱动页，需先 build + 起服务
node scripts/verify-sqlite-ui.mjs        # SQLite 真文件端到端，需先 build + 起服务
node scripts/verify-capability-gating.mjs # 能力门控，需先 build + 起服务 + 本机 MySQL
node scripts/verify-packaged-multi-db.mjs # 打包版类型页冒烟（需先 npm run dist:dir）
node scripts/verify-packaged-convert.mjs # 打包版导入转换冒烟（内部服务上传/预览/SQL + 页面入口/保存桥，需先打包）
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
- 表「数据」页的预览 SQL 不再加 `LIMIT 200`（用户反馈：新导入的高 id 行排在 200 行之后看不到）：
  `web/src/api.ts` 的 `buildPreviewSql` 不传 `limit`/传 0 就不拼 LIMIT/TOP/ROWNUM，
  `App.tsx` 的表标签打开、刷新、过滤查询都不传 limit。别把 200 加回来。
  服务端仍保留全局单次查询行数保护（`server/config.js` 的 `MAX_ROWS`，默认 5000，
  `DBSHELL_MAX_ROWS` 可调，查询路由 `MAX_TOTAL_ROWS=20000` 封顶），超过时照旧在表格上方提示截断。
- 表格工具行没有 CSV 下载按钮（已删除，导出走右键「导出数据…」/导出向导）；同一行有
  「复制到表中」：把选中的行（没选就是全部行）写进选择的另一张表，按列名匹配，
  目标表没有的来源列忽略、目标表多出的列用默认值/NULL。接口是 `POST /api/rows/insert-many`
  （`server/routes/rows.js`：MySQL/PG 系走 `driver.bulkInsert` 事务多值 INSERT，其它驱动逐行
  `insertRow`）。前端 `CopyRowsDialog.tsx`，入口在 `ResultPane.tsx` 的 `resultButtons`。
  弹窗顶部有「目标库」下拉（`data-action="copy-target-database"`），默认当前库（来源库），
  可选**同一个连接里的其它库**（MySQL 的 database、PG 的 database、Oracle/达梦的 schema 等）：
  目标表列表、列映射和 `insert-many` 的 `database` 都跟着目标库走；`onDone` 带 `database`，
  App 按目标库刷新已打开的目标表标签。
- 结构页「列」区域（`.struct-columns-wrap`）默认高度随内容完整展开，底部 `.struct-height-resizer`
  （`data-action="resize-structure-columns"`）可拖动调整（120–4000）并记住，双击恢复自动高度；别改回固定
  `max-height: 360px`。列宽拖动仍保留，视图多出的「私有注释」列也可以拖宽。
- 视图私有注释只存本机，**不写入数据库**：桌面版存
  `%DBSHELL_DATA%/view-annotations.json`（preload 的 `getViewAnnotations` / `setViewAnnotation`），
  浏览器版存 `localStorage` 的 `dbshell.view-annotations.v1`；键 = connectionId/database/schema/view。
  结构页视图属性和列列表最后有可编辑的「视图注释名 / 私有注释」，
  侧栏视图名后显示注释名。设置 → 数据存储的「关键文件」里列出该文件（桌面版）。
  视图结构页「列」标题右侧有「批量导入注释」（`ViewNotesImportDialog.tsx` + `view-annotations-import.ts`，
  `data-action="open-view-notes-import"`）：可粘贴 Excel 的「列名 + 注释」两列或整张带表头的数据字典
  （自动认「列名所在列 / 注释所在列」并允许手动改；按真实列名精确/忽略大小写匹配），只粘一列或勾选
  时按视图的列顺序依次填入；也可选 CSV / TXT / xlsx（xlsx 走动态 `import('xlsx')`，多工作表可切换），
  预览确认后才写入，勾「只填空的列」保留已有注释、空注释跳过不清空。仍只写本机私有注释（走
  `writeViewAnnotation`），**不写数据库**；基础表不显示这个入口。
- 标签栏标签过多时 `.tabbar-scroll` 横向浏览：右侧出现左右翻页按钮和「全部标签」菜单，
  当前激活标签自动滚入视野；`.tab-plus` 固定在 `.tabbar-actions`，不要放回滚动区。
- 侧栏展开**任意**连接都会自动加载它的库列表（不只当前连接）；连接行右键 = 「…」按钮同一份菜单。
  菜单按驱动 meta 生成（`web/src/driver-menus.ts`）：`createDatabase` / `dropDatabase` 能力决定
  「新建 / 删除数据库（模式）」是否出现（MySQL / MariaDB / TiDB / PostgreSQL 有；达梦也有，但对应
  `CREATE SCHEMA ... AUTHORIZATION` / `DROP SCHEMA ... CASCADE`，菜单文案是「新建模式… / 删除模式…」；
  Oracle / SQL Server / SQLite 没有）；`users` 决定「用户管理…」（TiDB、SQLite 没有；顶栏用户管理按钮同样按它禁用）；
  没有的能力项直接不显示，别在 Sidebar 里重新写死成所有驱动共用一套。Oracle / 达梦的
  `meta.databaseNoun = '模式'`：侧栏的「刷新模式列表 / 复制模式名 / 正在读取模式列表… / 没有可见的模式 /
  N 个模式 / 搜索占位」都用「模式」；Oracle 的节点菜单没有新建 / 删除模式（Oracle 模式=用户），
  达梦可以单独新建 / 删除模式。
- 侧栏搜索结果在 `refreshSignal` 变化（建表/删表/复制表/索引/清空/导入 SQL/连接改过）时重查；
  在编辑器里执行 DDL（CREATE/ALTER/DROP/RENAME/TRUNCATE）也会自动刷新侧栏（`App.tsx` 的
  `isDdlSql`），别改回只在展开树节点时才刷新。
- 运行报错：失败页左右分栏，左「成功」、右「失败」都按「默认摘要、点击展开详情」列出
  （成功项 `.success-item` / `.success-summary` / `.success-detail`，失败项 `.failure-item` 等）；
  只有成功或只有失败时不渲染空的一栏（`.exec-split.single` 占满整个窗口，单栏头部带「共 N 条语句 · 查询时间」）；
  没有数据结果时失败页隐藏顶部页签栏（`.result-head`），只显示左右分栏，分栏头保留「共 N 条语句 · 查询时间」；
  有数据结果时仍保留「结果 N」页签（数据结果走「结果 N」页签）。「消息 N」页里的成功卡片同样默认摘要、点击展开。
- SQL 编辑器（`web/src/components/SqlEditor.tsx` + `web/src/sql-statements.ts`）：鼠标点进一条语句默认选中整条
  （再点一次同一条语句回到普通光标，方便编辑），Ctrl+Enter / 运行按钮有选区只执行选区；没选区时仍执行整段。
  语句切分与服务端 `server/sql/split.js` 同规则（引号 / 注释 / `DELIMITER` / PG `$tag$`），别换成简单按分号切。
- 表「数据」页 WHERE 过滤栏（`TableFilterInput.tsx`）：输入字段开头时按当前表列名做前缀联想
  （`data-action="table-filter-suggestions"` / `table-filter-suggestion`），Enter/Tab/点击选中，字符串字面量内不弹；
  没有候选时 Enter 执行过滤；列名/类型/注释来自当前表数据结果的列元数据。
- 自动回滚：MySQL 的 binlog 文件用下拉选择全部文件（不再固定最新 6 个）；
  回滚页按驱动显示来源（MySQL binlog / Oracle LogMiner / 达梦闪回 / SQL Server CDC / SQLite `.bak`），
  PG/TiDB 显示「不可用 + 替代方案」，不要再按 `isMysql` 把整个页签隐藏。
- 表头显示列注释：列名 / 类型 / 中文注释三行；没有注释的表仍保持 42px 表头。
- 表格排序后双击编辑仍取**本行**原值：`ResultGrid` 里 `rowIndex` 是原始行下标（行身份，用于选中/暂存/写回），
  但 `rows` 是当前显示顺序，取编辑初值和乐观锁旧值必须用 `editing.displayRow`（显示位置），
  别把 `sourceRow` 直接当 `rows` 的下标——否则排序后会读到别的行（历史 bug：双击修改输入框变成 0）。
- 数据表列宽可以拖到 **24px**（`ResultGrid` 的 `useColumnResize` min:24 / max:900，别改回 56）；
  `.grid` 的 `<table>` 宽度由 `ResultGrid` 显式设置成 `52 + 各列宽度之和`（`min-width:100%` 仍由 CSS 管），
  不能只靠 CSS `width:max-content`，否则表头文字的最小宽度会把列撑住，列宽缩不下去。
- 数据表支持**单元格拖选**（`ResultGrid` 的 `CellSelection` / `.cell-selected`）：鼠标在数据格上按住拖动框选
  矩形方格，格子设 `user-select:none` 防止误选文字（编辑中的输入框仍可正常选文字）；点行号选整行和拖选方格
  互斥。`Ctrl+C` 复制选中区域 TSV（**不带列名**），右上角「复制」按钮（`data-action="copy-result"`）
  复制选中区域并**带所选列列名**（没选方格时保持原来的行选中 / 全部行复制）。复制内容用 `getCellSelectionText`
  统一生成，包含暂存修改与待插入行；选区存的是当前显示顺序下标，排序后按显示行复制。
  新增验证脚本 `scripts/verify-cell-selection.mjs`，别改回只能选中文字。
- 查询页工具栏（`App.tsx` 的查询编辑器区）有「保存查询」「已保存查询」两个入口（`data-action="save-query"` /
  `open-saved-queries`，弹窗在 `SavedQueriesDialogs.tsx`）：已保存查询存数据目录
  `saved-queries.json`（`server/saved-queries.js` + `/api/saved-queries` GET/POST/DELETE），
  **不要放 localStorage**（桌面版服务端口随机，换端口就丢）；同名保存弹窗会提示并显示「覆盖保存」，
  载入会把 SQL 写回当前查询编辑器并把标签标题改成查询名。设置 → 数据存储的关键文件也列这个文件。
- 「新建查询」跟随侧栏当前选中的连接：选中库/表后新建查询用该连接/库，没选中才用当前连接
  （`App.tsx` 的 `newQueryTarget` / `createQueryTab`，四个入口共用，别改回只看 activeConnection）。
  顶栏「新建查询」按钮（`data-action="new-query"`）排在「诊断」按钮后面：
  新建连接 / 导入转换 / 用户管理 / SQL 历史 / 操作审计 / 诊断 / 新建查询，别挪回前面。
  结果区（`ResultPane`）与顶栏都是所有数据库类型共用的组件，不要按驱动分支。
- 点侧栏连接行 = 切换当前连接：高亮、状态栏、顶栏按钮都跟它走；点标签页时当前连接跟回该标签
  （`App.tsx` 的 `focusConnection`），属于别的连接的选库/搜索会被清掉，别改回「标签连接优先」。
  **启动时不自动选中/展开第一条连接**：`loadConnections` 只在原来选中的连接还存在时才保留
  `activeConnId`，否则保持 `null`（不读库、不展开树）；别改回 `connections[0]` 兜底。
- 新建连接分两步：先选数据库类型（8 种，卡片来自 `/api/meta` 的 meta.form），点一下进表单；
  编辑连接直达表单，不经过类型页。类型图标在 `DriverLogo.tsx`，新增驱动时在那里补。
- 驱动 meta（`server/drivers/meta.js` 的 form / capabilities / install / databaseNoun）是单一来源：
  按驱动实际实现声明能力（含 `createDatabase` / `dropDatabase`），前端按 capabilities 隐藏/放开编辑、
  建表、索引、用户、诊断、导出入口，后端缺失方法由 `getDriver()` 统一返回 501，别在路由里各写一套。
  `databaseNoun` 只有 Oracle / 达梦设成 `'模式'`，其它驱动不写（前端缺省叫「数据库」）。
- SQL Server / Oracle / SQLite / 达梦支持**编辑 + 建表改表 + 单表导出 + 索引设计 + 整库导出**；
  SQL Server / Oracle / 达梦另有**诊断**（执行计划 / 慢 SQL / 锁 / KILL）与**用户管理**，
  SQLite 没有用户/诊断概念（能力里不含 users / diagnose）；TiDB 没有 DBShell 这套 MySQL 账号式
  用户管理（`tidbMeta.capabilities` 不含 users；TiDB 不支持的资源限制等属性不适合照搬 MySQL 表单）。
- SQLite 是**可写**的：写语句成功后自动写回 `.db` 文件，首次写入前备份成 `<file>.bak`；
  写前会比对文件 mtime，被别的程序改过就拒绝写入（409）。改列类型/默认值仍不支持（SQLite 语法限制，
  会给出明确中文提示）。
- 表预览 SQL 与导出 SQL 都按驱动拼（SQL Server `TOP`、Oracle/达梦 `ROWNUM`、SQLite `LIMIT`）；
  单表导出（CSV / JSON / XLSX）与整库 SQL 脚本四种新驱动都支持（见 `server/dump.js` 的方言分支）。
- 索引设计器通过 `CAPABILITY.INDEX` 判断：MySQL / PostgreSQL / SQL Server / Oracle / 达梦 / SQLite 都支持，
  主键索引不允许在索引设计器里改（SQL Server 主键是约束、SQLite 自动索引）。
- 诊断面板（`web/src/panels/DiagnosePanel.tsx`）按驱动能力过滤页签：`binlog` 只看 `canBinlog`，
  自动回滚只看 `canRollback`，慢 SQL / 锁只看 `canDiagnose`；SQLite 只有自动回滚页签，
  MySQL 专属开关（slow_query_log、InnoDB 设置）仍只对 MySQL 系显示。
  新增诊断能力时记得验证「非 MySQL 驱动不显示这些入口」。
- SQL 历史 / 操作审计 / 诊断都**没有数据库筛选**：历史与审计只显示当前连接（`connectionId`）的记录
  （后端仍保留 `database` 过滤参数与测试，界面不再使用）；诊断把 `database` 显式传空字符串，
  不限定库；这三块工具栏右上角用红字显示当前连接名（`.tool-connection`）。审计表保留「数据库」列。
- 新建数据库（MySQL / MariaDB / TiDB）的字符集与**排序规则是下拉框**，选项来自
  `GET /api/connections/:id/collations`；接口失败用内置兜底列表，不要改回输入框。
- 导入 SQL 脚本 / 数据的前后端上限统一为 **100MB**（`server/config.js` 的 `MAX_IMPORT_MB` 与
  `web/src/limits.ts` 一致）；`server/app.js` 的 JSON body 上限也是 100MB，流式导入走原始 text body
  （`/import/database/stream`、`/import/stream`）。超过上限返回中文 413 提示。
- **超过 100MB 的 .sql 自动改用本机 mysql 命令行客户端**，上限以内的 .sql 在 MySQL 系连接上也可以
  手动勾选「用本机 mysql 客户端导入（更快）」（`server/mysql-cli.js` + `POST /api/import/database/cli`，
  界面在 `ImportDatabaseDialog` / `ImportDialog` 里切换）：
  只支持 `mysql` / `mariadb` / `tidb` 连接和 `.sql` 脚本；CSV / JSON 超限仍要求拆分。
  等价命令是 `mysql -u用户名 -p 数据库名 < 文件.sql`，但批处理不能交互输入密码，所以密码写进
  `--defaults-extra-file` 临时选项文件（`[client] password=...`，导入结束即删，命令行里不出现密码），
  用户 / 主机 / 端口 / 目标库走参数，固定 `--protocol=TCP`、`--default-character-set=utf8mb4`，
  `stopOnError=false` 时加 `--force`（遇错继续，和整库导入默认一致）；配置了 SSH 隧道时先经
  `resolveTarget` 走本地转发端口。**注意**：`--force` 模式下 mysql 有语句出错仍可能以 0 退出、
  只在 stderr 打 `ERROR nnnn`，所以模块同时检查退出码和 stderr 的 `ERROR` 行，不能只看退出码。
  文件路径必须是运行 DBShell 这台机器上的绝对路径：桌面版 Electron 22 直接读 `File.path` 自动带出，
  浏览器模式拿不到本地路径，弹窗要求手工填写绝对路径；`mysql` 客户端要在这台机器的 PATH 里，
  找不到时可用 `DBSHELL_MYSQL_CLI` 指定 mysql.exe。命令行导入没有逐条失败清单，失败时把
  mysql 的 stderr（最多 4KB）显示在错误框；进度按已喂给客户端的字节数计算、到 99% 封顶，进程退出才算完成。
- **SQL 内容选择**（`ContentModePicker.tsx` + `server/sql/content.js`，模式 `all | schema | data`）：
  整库导出、单表 SQL 导出、整库导入、单表 SQL 导入四个弹窗都能选「表结构 + 数据 / 只表结构 / 只数据」。
  分类规则：数据 = INSERT / REPLACE / UPDATE / DELETE / MERGE / LOAD / COPY / TRUNCATE / CALL；
  结构 = CREATE / ALTER / DROP / RENAME / COMMENT / GRANT / REVOKE / DECLARE（Oracle / 达梦的
  `BEGIN ... EXECUTE IMMEDIATE ...` 匿名块也算结构）；SET / USE / 事务 / LOCK / SELECT 等上下文语句
  两种模式都保留；MySQL 的 `/*!...*/` 可执行注释会拆开看里面的关键字，`isBlankSql` 也把可执行注释当非空
  （否则 mysqldump 里的 `/*!40101 SET ... */` 会被整条丢掉）。
  导出：`dumpDatabase(..., { contentMode })` / `buildTableExportSchema()`；只数据不写 CREATE TABLE、
  视图/函数/触发器，也不写 `CREATE DATABASE`（只保留 USE），只写 INSERT；只表结构不写数据。
  导入：页面内用 `filterStatements()`；mysql 客户端路径用 `filterSqlFile()` 先流式过滤成临时 SQL 文件
  （逐行增量拆分，支持 DELIMITER / 引号 / 注释 / PG $tag$，不把整份大文件读进内存），再交给 mysql。
- **SQL 导出多行 INSERT**：`createWriter('sql').rows()` 把一批行合并成一条
  `INSERT INTO ... VALUES (...), (...)`；MySQL / PostgreSQL / SQL Server / SQLite 支持，Oracle / 达梦保持单行。
  表名和列清单在 writer 创建时预计算，不再每行重拼。整库导出每批 500 行一条，单表导出 writer 默认 500 行/批。
  单表导出的 SQL 现在也支持只表结构 / 只数据 / 两者（`ExportDialog` 选 SQL 格式时出现内容选择）。
- **单表导出「导出列」选择**（`ExportDialog.tsx` 的 `.export-columns-section` +
  `SearchableMultiSelect.tsx`）：列列表走 `api.listColumns`，默认全选，多选下拉框的触发器显示
  已选列标签（带 × 移除，超过 2 个显示 +N），下拉菜单顶部是同款「请输入关键字查询」搜索栏、
  选项带勾选标记且点击不收起（Esc 只关下拉框），触发器里不再放筛选框 / 放大镜；
  右侧保留「全选」「清空」按钮；至少选一列（否则禁用开始导出）；
  只导出所选列时请求带 `columns: string[]`，不传表示全部列（`SELECT *`）。
  `POST /api/export/jobs` 与旧 `GET /api/export?columns=...` 都会用 `driver.listColumns` 校验列名
  （不存在的列 400、空数组 400），`buildExportSelect({..., columns})` 按方言引用列；
  SQL「只表结构」模式不导出数据、忽略列选择（表结构始终完整导出），列列表读取失败时按全部列导出。
- **SQL 导入「整体事务」开关**（两个导入弹窗的 SQL 模式都有，默认关）：
  页面内用 `executeImportStatements({ transaction: true })`：BEGIN / 逐条 / 有失败就 ROLLBACK，成功后 COMMIT；
  整体事务下遇错立即停止（不管「遇错继续」勾选状态）。mysql 客户端路径用
  `--init-command=SET autocommit=0`，文件读完追加 `DELIMITER ;` 和 `COMMIT;`，且不加 `--force`；
  出错时 mysql 退出、连接关闭自动回滚未提交事务（MySQL 系 DDL 会隐式提交，DDL 本身回滚不了，
  但 DDL 之后的 DML 仍在新事务里能回滚）。脚本自带的 COMMIT/ROLLBACK 会打断事务，
  界面已提示；CLI 路径整体事务下 `stopOnError` 强制按 true 处理。
- **导入 / 导出都要显示进度**：整库导入流按语句回报、单表 CSV/JSON 按批次回报、导出走异步任务
  （`server/export-jobs.js` + `/api/export/jobs` 轮询），导出文件全部写完后才触发下载；
  不要再改回点击就 GET `/api/export/database` 边下边出，否则会出现半截脚本。
- 用户管理对新驱动是简化版：SQL Server 管服务器级 LOGIN，Oracle/达梦按角色与系统权限 GRANT；
  host / 资源限制 / 库级权限页签只对 MySQL / PostgreSQL 显示。
  **权限读不到时必须降级**：Oracle / 达梦 / SQL Server 读不到 DBA_* 或 sys 视图时返回
  `permissionLimited`，前端显示原因、禁用勾选、保存时不提交权限；不要再用 MySQL 权限清单兜底。
  Oracle 可授予清单固定 9 项、不含 SYSDBA；目标用户已有但当前账号不能授予的项显示为灰色，
  保存时只提交 `available.server` 里的项，避免每次保存重发 `GRANT SYSDBA`。
- 达梦 `dmdb` **不要**加进 package.json 依赖或安装包（许可证禁止二次分发）；
  加载路径见 `server/drivers/dameng.js`，默认 `%DBSHELL_DATA%\\drivers\\dmdb`。
- **Windows 数据目录是 `%APPDATA%\DBShell\dbshell-data`**（`desktop/data-dir.cjs`），不要再放回安装目录：
  0.5.1 及以前放在 `安装目录\DBdata`，NSIS 升级时会被 `RMDir /r $INSTDIR` 删掉，导致连接与 dmdb 丢失。
  老位置的数据在首启时整目录迁移（含 `drivers/`），覆盖前留 `*.before-migrate` 备份；
  安装包另有 `build/nsis-dbdata.nsh` 在升级时备份/还原 DBdata。
  自定义位置**不能选安装目录或它的子目录**：`data-dir.cjs` 的 `isInsideInstallDir` / `pickDataDir`
  会忽略这种位置并回退默认目录，设置页会显示警告；别把这条限制去掉。
- 设置 → **数据存储** 现在**只读展示**（用户要求，别再加回更换入口）：显示当前数据目录 +
  「关键文件」列表（connections.json / key.bin / sql-history.json / audit-log.json / update.json /
  saved-queries.json / drivers/ / view-annotations.json / dbshell-location.json）+「打开目录」「复制路径」。
  **不要**再放「选择目录 / 保存 / 恢复默认位置」按钮或可编辑输入框；
  后端 `choose-dir` / `set-dir` / `reset-dir` IPC 保留没删，只是界面不再调用。
  浏览器模式（没有 `window.dbshell`）也照样显示路径，只是没有「打开目录」。
- 设置 → **数据库驱动** 是常驻页：列安装状态 + 打开驱动目录；别删掉。
- 设置对话框内容区固定高度（`.settings-layout` 540px + `.settings-body` 滚动），切换分类窗口不跳动；
  别改回按内容自适应高度。关于弹窗副标题只有「轻量数据库客户端」，不要再加数据库列表。
- 帮助菜单：「检查更新…」下载后原地升级；「获取最新版本安装包」只把最新版存到系统
  「下载」目录（不安装、不重启），下载目录里已有同版本校验通过的文件会复用；
  「关于 DBShell」是界面弹窗（`AboutDialog`），显示版本 + 自动检查开关 + 检查更新按钮。
- 设置里**没有**「关于」分类（已挪到帮助菜单，别加回去）；设置分类 = 数据存储 + 数据库驱动 + 两个「待接入」占位。
- 帮助 → 关于只显示程序版本 + 自动检查开关 + 检查更新按钮：不显示 Electron/Chromium/Node，
  也不显示更新源输入框（更新源固定在 `package.json`，测试用 `DBSHELL_UPDATE_URL`）。
- **导入文件转换**（顶栏「导入转换」→ `ConvertDialog.tsx`，服务端 `server/convert.js` +
  `server/routes/convert.js`）：入口始终可点，但生成内容必须先选**目标连接 / 数据库 / 已有表**
  （只写已有表，不自动建表）。输入 `.xlsx / .xls / .xlsm / .csv / .tsv / .json`
  （单文件 50MB；xls / xlsx 用 SheetJS CE 0.20.3 官方 tarball 的 `xlsx` 包读取，**不要换回 npm 上的 0.18.5**），
  可选工作表，表头行自动识别且可手动改，预览前 20 行。**输出只保留 SQL**（CSV / JSON / Excel 输出已移除）。
  文件列只用来设置读取类型（auto/text/number/date）；**按目标表列做映射**：同名列自动映射文件列，
  每列下拉可选「不提供（默认值 / NULL）/ 文件列」，右侧输入框可直接填写固定值（填值后不再使用文件列；
  下拉框里不再有「固定值」选项，但服务端 `mode:'fixed'` 仍保留）；留空的列不进 INSERT 列清单
  （用数据库默认值 / NULL）；必填列（非空、无默认值、非自增/identity/生成列）没有来源也没填写值时，
  前端禁用按钮、后端返回 400；**必填的时间类型列（date / datetime / timestamp / time 等）留空时默认
  使用当前时间**（`server/convert.js` 的 `isTemporalTargetColumn` / `isAutoNowTargetColumn`；date 只给
  日期、time 只给时间；SQL 与直接导入一致）；
  非空列算出 NULL、或映射到自动生成列同样拒绝。目标表列由服务端 `listColumns` 实时读取，
  SQL 方言取 `conn.driver`，表名带库/模式限定（`quoteSqlIdent`），列名就是目标表列名——
  生成 SQL / 复制 SQL / 直接导入三处用同一份映射结果。三种处理方式：生成后直接导入数据库
  （复用 `/api/rows/insert-many`，每批 5000 行）、生成 SQL 文件、生成可复制 SQL 语句。
  生成文件必须先弹保存框：桌面走 `desktop/main.cjs` 的 `dbshell:convert:choose-save-path` 拿一次性 token，
  再 `dbshell:convert:write-save-file` 写入；浏览器走 `showSaveFilePicker`，不支持时退回下载；
  取消保存框不发起转换。SQLite 单列 INTEGER PRIMARY KEY、PG 的 identity/generated、MSSQL 的
  identity/computed、Oracle 的 identity/virtual 会在 `listColumns` 标成 `extra`
  （`auto_increment` / `identity` / `generated`）；MySQL 的 `DEFAULT_GENERATED` 时间默认列不是生成列。
  SheetJS 的日期按 UTC 字段格式化（`formatDateValue`，改回本地时区字段在东八区会多 8 小时）；
  单表有效数据上限 10 万行 / 500 列；SQL 只生成 INSERT，不推导 CREATE TABLE。
  导入转换里的**所有选择下拉框都用 `web/src/components/SearchableSelect.tsx`**（顶部搜索栏
  「请输入关键字查询」，菜单 portal 到 body，支持键盘 ↑↓/Enter；Esc 只关下拉框不关弹窗），
  别改回原生 `<select>`；测试选择项走 `data-action` 的 `-search` / `-option` / `-value`。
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
- Oracle 取列信息的 `virtual_column` 只能从 `all_tab_cols` 取（`all_tab_columns` 没有该列，会报
  ORA-00904）；现在用 `LEFT JOIN all_tab_cols`（限 `hidden_column = 'NO'`）拿，别改回去。
- Oracle / 达梦建用户、改密码的密码不是字符串字面量，必须写成 quoted identifier：
  `IDENTIFIED BY "密码"`（内部 `"` 双写），不能用单引号；`dameng.js` 的 `quotePassword` 别改回 `quoteString`
  （否则达梦报 `[-2007] ... ['` 语法分析出错）。
- 达梦侧栏第二层是**模式（schema）不是用户**：`listDatabases` 查
  `all_objects WHERE object_type='SCH'` 的 `object_name`（查不到才回退 `all_users`），名字保留原始大小写
  （大小写敏感下 `test` 和 `TEST` 是两个不同模式）；`ownerOf` 传了模式名时不要转大写，
  `safeEditContext` 的 target.schema 同理；只有没选模式时才用登录用户同名模式（转大写）。
  `App.tsx` 的 `defaultDatabaseOf` 对达梦同样在「模式（可选）」留空时用登录用户同名模式。
  达梦声明了 `createDatabase` / `dropDatabase`：`dameng.js` 用
  `CREATE SCHEMA "名" AUTHORIZATION "所属用户"`（默认当前登录用户）和 `DROP SCHEMA "名" CASCADE`
  实现；删除要求输入完整模式名，SYS / SYSDBA 等系统模式直接拒绝。`DatabaseDialog` 对达梦隐藏字符集 /
  排序规则，显示「所属用户」字段；别把达梦的新建模式入口改回只能靠新建用户。
- 达梦列注释必须优先查 `DBA_COL_COMMENTS`：`ALL_COL_COMMENTS` 在 SYSDBA 连接下会把 `OWNER` 错记成
  SYSDBA，按 owner 关联就查不到注释（表注释用的 `ALL_TAB_COMMENTS` 没有这个问题）；
  `dameng.js` 的 `fetchColumns` 先查 DBA 视图，权限不足再回退 ALL，别改回只用 `ALL_COL_COMMENTS`。
- 达梦结果集元数据（列类型 / 注释）：`runStatement` 必须给 dmdb 传 `extendedMetaData: true`，否则
  dmdb 的 metaData 只有列名，空结果 / 全 NULL 表的表头会显示 `UNKNOWN`；表 / 视图数据页带 `target` 时
  用 `fetchColumns` 补完整类型（如 `VARCHAR(80)`）和列注释，同一份列元数据复用给 `safeEditContext`；
  任意 SQL 没有 target 时只能给类型名，注释无从解析。侧栏 `searchObjects` 也要搜列注释并返回 `comment`
  （DBA 视图优先、回退 ALL），表注释放 `comment`、列类型放 `sub`。
- SQLite 表数据页带 target 时，`runStatement` 用 `PRAGMA table_info` 的声明类型补列头（空表 / 全 NULL 表
  不再是 `UNKNOWN`）；sql.js 的 `db.exec` 在 0 行结果时不给 sets，要用 target 的表结构返回 0 行列头。
- **自动回滚真库验证状态**：MySQL / SQLite / Oracle / 达梦已实测通过，SQL Server 因本机是 Express
  只能验证「不支持 CDC」提示和整体事务回滚。Oracle 需要先开最小补充日志
  （`ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;`，PDB 连接走 Per-PDB LogMiner，19c RU10+）；
  达梦需要 `ENABLE_FLASHBACK=1`（本机用 `SP_SET_PARA_VALUE(1,...)` 临时开启后已恢复）。
  复验命令：`ORA_PASSWORD=... DM_PASSWORD=... MSSQL_PASSWORD=... MSSQL_USER=sa node scripts/verify-real-rollback.mjs`。
- PG 没有可回溯的行级变更日志（只给说明），TiDB 的变更在 TiCDC，SQLite 只能 `.bak` 整库恢复；
  这些是能力边界，不是没做完，别在 UI 上假装支持。
- SQL Server CDC 的「找回删除」不恢复自增列原值（会重新生成），代码里已给 warning；CDC 默认保留 3 天。
- 整库导出不处理外键顺序、自增/序列、用户权限；Oracle/达梦的对象级权限只读展示。
- Oracle 的索引、诊断、用户管理**需要实例密码复验**（SQL Server / 达梦已实测）。
- 达梦驱动**不随安装包分发**（LICENSE 禁止二次分发）：未装时连接对话框给「因版权限制」说明 + 三个入口：
  「安装驱动」（`POST /api/drivers/:id/install`，后端从 npm 官方源下载 dmdb + 依赖 iconv-lite/safer-buffer
  到 `<数据目录>/drivers`，校验 integrity，自动 reload）、复制 npm 命令、「选择驱动文件」
  （`POST /api/drivers/:id/import-archive`，只解压用户选的 zip/tgz）。**别把驱动包打进安装包**。
  手动装完点「重新检测」走 `POST /api/drivers/dmdb/reload`，不用重启。
- Db2 / DuckDB / Apache Hive / Drill / Calcite Avatica 还没接入；Db2/Drill/Calcite 只有 JDBC，后续要做 JDBC 桥。
- 达梦 dmdb 需用户自备；内置要先把授权谈下来，不能直接打包。
- 0.5.7 安装包已重打（2026-12-23 20:22）：`release/DBShell-0.5.7-setup.exe`
  （83,715,924 字节，sha256 `cad254892e4367ad3155443d8424040483da5318dfe3e35a4374e64b72c1baaa`）+
  `.blockmap`（88,904 字节，sha256 `38731d5ddf8a4a5bc7c81ddefba70ca2a99435f0de5c2f357de241d3f12a5455`）；
  含本次新交互：成功消息/失败页成功项默认摘要、点击展开；失败汇总无数据结果时去掉顶部页签栏；
  只有成功或只有失败时单栏占满窗口（`.exec-split.single`）；顶栏「新建查询」移到「诊断」后面；
  SQL 编辑器鼠标点进语句自动选中整条、运行/ Ctrl+Enter 只执行选区；表过滤栏字段前缀联想；
  结果区与顶栏为所有数据库类型共用；
  以及此前 0.5.7 的全部功能（达梦模式 / 列注释 / 结果集元数据、Oracle 取列修复、视图私有注释导入等）；
  打包内 `dist/assets/index-CrhwOi7o.js`（1,023,709 字节）/ `index-Bietg5HL.css`（91,609 字节）/
  `xlsx-BN1j4uYL.js`（488,379 字节）与工作区一致；
  `verify-packaged-multi-db.mjs` / `verify-packaged-convert.mjs` 通过；
  **未安装到 `D:\DBshell`、未发 Gitee**（`release/latest.json` 未重新生成）。
- 0.5.6 安装包已重打（2026-12-19 11:13，覆盖 09:52 的包）：`release/DBShell-0.5.6-setup.exe`
  （83,711,503 字节，sha256 `4a534ba1f62fab9918515f11079c83dbbc0d6f029197c31c8552a164f294ee4c`）+
  `.blockmap`（88,943 字节，sha256 `0c939bdc8679c2eb4c13c96d74568c1da3b40ffd782deabbd0509363e9ea6ba8`）；
  含视图私有注释批量导入（粘贴 / 整张数据字典自动认列 / 按列顺序 / CSV / 多工作表 xlsx / 只填空）、
  表格单元格拖选 / Ctrl+C / 带列名复制、排序后编辑取值修复、查询页「保存查询 / 已保存查询」、
  数据表列宽最小 24px，以及导入文件转换
  「只出 SQL + 目标表列映射 + 全部下拉搜索 + 列映射直接填写 + 必填时间列默认当前时间」、
  单表导出向导「导出列」多选下拉（`SearchableMultiSelect`）
  （见 HANDOFF 本次改动（三十五）~（四十三））；
  `node scripts/verify-packaged-convert.mjs` 与 `node scripts/verify-packaged-multi-db.mjs` 通过；
  **未安装到 `D:\DBshell`、未发 Gitee**（`release/latest.json` 待生成）。
- 0.5.5 安装包已重打（2026-12-17 20:31，覆盖 16:35 的包）：`release/DBShell-0.5.5-setup.exe`
  （83,563,903 字节，sha256 `f2d2e7be9fa36262174c23cba2f7ac3fdcde83e19fb4b8df893e0728f6c00c90`）+
  `.blockmap`（88,753 字节）；含**导入文件转换**（xlsx/xls 读取依赖 `xlsx` 已打进包）、
  「复制到表中」目标库切换、启动不自动打开第一条连接、结构列区高度可调、视图私有注释、
  标签栏溢出导航和「+」固定；
  `release/win-unpacked/resources/app/package.json` 版本 0.5.5，打包内 dist 与工作区一致；
  `node scripts/verify-packaged-multi-db.mjs` 与 `node scripts/verify-packaged-convert.mjs` 通过；
  **未发 Gitee**（`release/latest.json` 待生成）。
- 0.5.4 安装包已打：`release/DBShell-0.5.4-setup.exe`（82,255,664 字节，sha256
  `24b46dad9525ffc0725b05a4871917db100f097b1d431ff495aacf3f622770ef`）+ `.blockmap`（87,611 字节），
  2026-12-15 13:35 重新打包（覆盖 08:41 的旧 0.5.4 包）；在 08:41 那版基础上又含侧栏展开任意连接自动加载库/表、
  右键连接菜单、搜索结果随 DDL 刷新、删除表格工具行 CSV 按钮、新增「复制到表中」、表数据页去掉 200 行预览限制；
  更早的 Oracle 用户管理修复、100MB 导入上限、导入导出提速（多行 INSERT / 本机 mysql 客户端 / 整体事务）、
  表结构/数据选择、历史/审计/诊断数据库筛选、新建数据库排序规则下拉仍在；**还没发 Gitee**（latest.json 待生成）。
- 0.5.3 安装包已打：`release/DBShell-0.5.3-setup.exe`（82,226,569 字节，sha256
  `8e047d41e2e057cd8dfba90a935543b541d9faa0db6ccd93690b32d7817fc9ff`）+ `.blockmap`，
  2026-12-13 22:11 生成（含侧栏＋号对齐、设置数据存储只读、删除连接同步 connections.json、
  连接列表缓存移除、全量回归测试）；打包版冒烟与更新 e2e 通过；**还没发 Gitee**（latest.json 待生成）。
- `scripts/ui-smoke.mjs` 还是旧交互断言（「编辑」按钮、6 个 binlog 方块），`npm run smoke` 会失败。
- `DBShell操作手册.docx` 未按 0.3.1 重新生成（生成脚本 `scripts/gen_manual.py` 已更新）。
- **macOS 版打包配置已就绪，但没在 Mac 实机上打过包**：`npm run dist:mac` 需要在 macOS 上第一次实跑，
  ad-hoc 签名在 Apple 芯片上的首次启动也要真机确认。
- 发版时记得同步 `package.json` / `package-lock.json` 的版本号。
