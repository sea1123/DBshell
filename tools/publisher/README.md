# 发布更新工具（自用，不进安装包）

双击仓库根目录的 **`发布更新.bat`**（或运行 `node tools/publisher/server.mjs`），
会自动打开 <http://127.0.0.1:随机端口>。关闭那个黑窗口 = 停止服务。

它做的事：

1. **选择安装包**（调 Windows 文件选择框），自动读出版本号、大小、sha256
2. **填更新说明**（一行一条），右侧实时预览将要提交的 `latest.json`
3. **点「上传并发布」**：
   - 查 `v<版本>` 的 Gitee Release，没有就新建
   - 同名附件先删掉，再上传新安装包
   - 更新仓库里的 `release/latest.json`（自动带当前文件的 sha，避免冲突）
   - 跑检测脚本：清单可访问、版本号对、大小/sha256 对、下载地址可访问
4. 每一步状态、日志、检测明细都显示在页面上

右侧预览旁边还有 **「保存到本地 latest.json」**：不联网也能先把清单文件写好
（发布成功后也会自动同步一份到本地的 `release/latest.json`）。

工具只监听 `127.0.0.1`，Token 只从本目录的 `config.local.json` 或环境变量 `GITEE_TOKEN` 读取，
**不会出现在网页里**，也不会被打进 DBShell 安装包（`build.files` 不收 `tools/`）。

## 打包成 exe（两种，按需选）

### 轻量版（约 48 KB，需要本机 Node）

```bash
npm run dist:publisher:light
# 产物：release/publisher/DBShell发布工具-<版本>-轻量版.exe
```

双击后：启动器把内嵌的页面/逻辑解到 `%LOCALAPPDATA%\DBShell发布工具\app`，
后台用本机 Node 起服务，**自动用默认浏览器打开**。页面右下角有「关闭工具」可以停掉服务。

- 要求本机有 **Node.js 20+**（没有会弹提示并给下载地址）
- 第一次启动会在 `%LOCALAPPDATA%\DBShell发布工具\publisher-config.local.json` 生成配置模板
  （`token` 留空，旁边有 `_说明`）；窗口里 Token 未配置时会显示实际路径
- 点「浏览…」会弹出系统文件选择框（前台显示）；万一没看到，也可以把安装包路径
  直接粘贴到输入框按回车
- 内嵌的是**打包那一刻**的代码：改完发布工具要重新 `npm run dist:publisher:light`
- 验证：`node scripts/verify-publisher-launcher.mjs`

### Electron 版（约 65 MB，零依赖）

```bash
npm run dist:publisher
# 产物：release/publisher/DBShell发布工具-<版本>.exe
```

自带 Chromium + Node，双击开独立窗口，不需要装 Node；体积大、首次启动慢几秒。
第一次启动会在 **exe 旁边**生成 `publisher-config.local.json`（目录不可写时退到
`%APPDATA%\DBShell发布工具\`）。

> 当前仓库只保留轻量版产物；需要零依赖版时随时 `npm run dist:publisher` 重新打包。

> 这两种都不会被塞进 DBShell 安装包，`release/publisher/` 单独放。

## 第一次用：配 Token

1. 打开 <https://gitee.com/profile/personal_access_tokens>（设置 → 私人令牌）
2. 点「生成新令牌」，至少勾 **projects（仓库）** 的读写权限，生成后复制
3. 回到发布工具页面：Token 未配置时，标题下面会直接出现一个输入框，
   把令牌粘贴进去点「保存 Token」即可（只写进本机配置文件，不会显示在页面上，也不会上传）；
   配好之后右上角会出现「更换 Token」，令牌过期时点它重新粘一个就行

不想用页面的话，也可以手动填配置文件：

- 命令行 / `发布更新.bat`：把 `config.example.json` 复制成同目录的 **`config.local.json`**
- 打包版 exe：`%LOCALAPPDATA%\DBShell发布工具\publisher-config.local.json`（首次自动生成）

```json
{
  "token": "你的令牌",
  "owner": "shallowdream301",
  "repo": "dbshell",
  "branch": "master",
  "feedPath": "release/latest.json"
}
```

> `owner` / `repo` / `branch` / `feedPath` 不填也行 —— 会自动从仓库 `package.json` 的
> `dbshellUpdate.feedUrl` 里认出来。换仓库时才需要改。
>
> 配置文件位置：命令行/`发布更新.bat` 用 `tools/publisher/config.local.json`；
> **轻量版 exe** 用 `%LOCALAPPDATA%\DBShell发布工具\publisher-config.local.json`（首次自动生成）；
> **Electron 版 exe** 用 exe 旁边的 `publisher-config.local.json`。
>
> 这些文件是私密的，别发给别人、别提交到公开仓库。

Token 也可以走环境变量（优先级最高）：`set GITEE_TOKEN=xxx` 后再启动。

> 轻量版页面右下角有「关闭工具」：点一下后台 Node 服务就退出（不点的话它会一直在后台待命，
> 下次双击会直接打开同一个页面）。

## 命令行检测（不打开网页）

发布完想单独确认一次：

```bash
node tools/publisher/verify.mjs --feed https://gitee.com/shallowdream301/dbshell/raw/master/release/latest.json --version 0.4.3
```

加 `--sha` 会把安装包整个下载下来对 sha256（76 MB，慢）。退出码 0 = 通过。

## 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 页面提示 Token 未配置 | 直接在页面输入框粘贴保存；也可以手动填 `config.local.json`（占位文字不算 token） |
| 双击了新 exe，页面还是旧的 | 已处理：启动器发现旧服务会自动重启；只有正在发布时才会提示等发布完 |
| 401 | Token 失效/写错，重新生成 |
| 403 | Token 没勾 projects 权限 |
| 404 | owner/repo/分支/标签名不对；或 Release 不存在（工具会自动建，建不了看权限） |
| 422 / 413 | 附件超过 Gitee 100 MB 上限，或参数不对 |
| 检测一直显示旧版本 | Gitee raw 有 CDN 缓存，等几分钟点「重新检测」 |
| 上传很久没反应 | 76 MB 包 + 国内上行带宽，属正常；看日志里“上传附件…”后有没有报错 |

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `server.mjs` | 本地 HTTP 服务 + 页面接口 + 发布任务 |
| `electron-main.cjs` | Electron 版入口（打包成 65 MB 单文件时用） |
| `electron-builder.json` | Electron 版打包配置 |
| `launcher.cs` | 轻量版启动器源码（C#，Windows 自带 csc 编译） |
| `launcher.ico` | 轻量版 exe 图标（小尺寸，避免体积变大） |
| `publish-core.mjs` | 发布编排（可注入假 Gitee，单测用） |
| `gitee.mjs` | Gitee API 封装（Release / 附件 / 文件） |
| `http.mjs` | 零依赖 HTTP 客户端（node:http，兼容 Electron 22 的 Node 16） |
| `manifest.mjs` | latest.json 的纯逻辑（与命令行脚本共用） |
| `verify.mjs` | 检测脚本（也能单独命令行跑） |
| `lib.mjs` | 配置解析、sha256、大小格式化 |
| `public/index.html` | 网页界面 |
| `config.example.json` | 配置模板 |

测试：`node scripts/test-publisher.mjs`（用假 Gitee，不联网、不碰真仓库）。
