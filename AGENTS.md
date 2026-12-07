# DBShell 项目说明（AGENTS.md）

轻量数据库客户端：Electron 22（Chromium 108）+ React 19 + Vite + Node/Express，
支持 MySQL / PostgreSQL。工作目录 `D:\tool\数据库`，当前版本 **0.4.4**。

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
- 帮助菜单：「检查更新…」下载后原地升级；「获取最新版本安装包」只把最新版存到系统
  「下载」目录（不安装、不重启），下载目录里已有同版本校验通过的文件会复用；
  「关于 DBShell」是界面弹窗（`AboutDialog`），显示版本 + 自动检查开关 + 检查更新按钮。
- 设置里**没有**「关于」分类（已挪到帮助菜单，别加回去）；设置只剩数据存储 + 两个「待接入」占位。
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

- `scripts/ui-smoke.mjs` 还是旧交互断言（「编辑」按钮、6 个 binlog 方块），`npm run smoke` 会失败。
- `DBShell操作手册.docx` 未按 0.3.1 重新生成（生成脚本 `scripts/gen_manual.py` 已更新）。
- **macOS 版打包配置已就绪，但没在 Mac 实机上打过包**：`npm run dist:mac` 需要在 macOS 上第一次实跑，
  ad-hoc 签名在 Apple 芯片上的首次启动也要真机确认。
- 发版时记得同步 `package.json` / `package-lock.json` 的版本号。