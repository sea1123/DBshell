# macOS 版打包说明

## 最快：双击「打包mac版.command」

源码包根目录里有一个 **`打包mac版.command`**（macOS 双击运行的脚本）。解压后：

1. 在 Finder 里双击它；
2. 按提示回车（会问是否用国内镜像，默认 Y）；
3. 等它跑完（自动 `npm ci` → `npm run dist:mac`），最后自动打开 `release` 目录；
4. 结束时按回车关闭窗口。

整个过程会写进同目录的 `build-mac.log`；如果失败，把这个文件发回来就能定位。

> 双击提示「无法打开，因为没有权限」：终端里执行一次
> `chmod +x 打包mac版.command` 再双击；或者直接 `bash 打包mac版.command`。
>
> 如果文件是从浏览器/网盘下载的，可能带隔离标记：右键 → 打开，或执行
> `xattr -d com.apple.quarantine 打包mac版.command`。

脚本做的事：检查 Node ≥ 20.19 → 选下载源 → `npm ci` → `npm run dist:mac` → 打开 `release`。
不想用脚本也可以照下面的「两条命令」手动来。

## 在 Mac 上打包（两条命令）

前置：macOS 10.15+，Node.js **20.19 或更高**（`node -v` 确认），项目源码目录。

```bash
# 1. 第一次装依赖（node_modules 不要从 Windows 拷过去，里面有平台相关文件）
npm ci

# 2. 打包（会先 npm run build，再出 dmg + zip）
npm run dist:mac
```

国内网络如果下载 Electron 慢，加上镜像：

```bash
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" npm run dist:mac
```

产物在 `release/`：

```
DBShell-0.4.4-x64.dmg        Intel Mac
DBShell-0.4.4-arm64.dmg      Apple 芯片（M1/M2/M3/M4）
DBShell-0.4.4-x64.zip
DBShell-0.4.4-arm64.zip
```

只验证能不能跑（不生成 dmg，快很多）：

```bash
npm run dist:mac:dir
open release/mac-arm64/DBShell.app   # Intel 机器用 release/mac/DBShell.app
```

### 0. 先看机型

苹果菜单 → 关于本机：芯片是 **Apple M 系列**就装 `arm64` 包，**Intel** 就装 `x64` 包。
两个包都会打出来，安装时选对就行。

### 1. 装 Node.js（20.19 或更高）

- 最省事：打开 <https://nodejs.org/> 下载 **macOS Installer (.pkg)**，双击安装（要输 Mac 密码）；
- 装完打开「终端」（Launchpad 搜 Terminal），输入：

```bash
node -v
```

显示 `v22.x` / `v24.x` 这类就可以；低于 `v20.19` 要重装。
- 不想往系统目录装东西的，可以用 nvm（装在自己家目录，需要能访问 GitHub）：

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
# 关掉终端重新打开，再执行：
nvm install 22
```

### 2. 把源码放上去

把 `DBShell-0.4.4-mac-source.zip`（约 762 KB）用 AirDrop / U 盘 / 网盘 / 微信传到 Mac，
双击解压得到一个文件夹。

解压后文件夹里应该能看到 `package.json`、`desktop/`、`server/`、`web/` 这几项。

### 3. 打开终端，进到项目目录

打开「终端」，输入 `cd `（cd 后面带一个空格），然后把解压出来的文件夹**直接拖进终端窗口**，回车。
再用 `ls` 确认能看到 `package.json`：

```bash
ls package.json
```

### 4. 装依赖

```bash
npm ci
```

国内网络建议先设镜像（只对当前终端窗口生效），再装：

```bash
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
export npm_config_registry="https://registry.npmmirror.com"
npm ci
```

第一次会下载 Electron（约 100 MB）和依赖，通常 3～10 分钟。

### 5. 打包

```bash
npm run dist:mac
```

会自动：前端构建 → 下载 x64 / arm64 的 Electron → 生成 dmg + zip → ad-hoc 签名。
第一次通常 5～15 分钟（看网速）。

### 6. 确认产物

```bash
ls -lh release/*.dmg release/*.zip
open release
```

应该看到 4 个文件（x64 / arm64 各一个 dmg + zip）：

```
DBShell-0.4.4-x64.dmg
DBShell-0.4.4-arm64.dmg
DBShell-0.4.4-x64.zip
DBShell-0.4.4-arm64.zip
```

### 7. 在本机试装

1. 双击对应架构的 dmg；
2. 把 DBShell 拖进「应用程序」；
3. 第一次打开：右键 → 打开 → 再点「打开」（或终端执行 `xattr -cr /Applications/DBShell.app`）；
4. 简单验收：
   - 能启动、能新建 MySQL / PostgreSQL 连接；
   - 帮助 → 关于 DBShell：版本显示 `0.4.4`，没有更新检查按钮；
   - 视图 → 放大（⌘=）能放大界面；
   - 数据目录已生成：`~/Library/Application Support/DBShell/dbshell-data`。

### 8. 把产物拷回来

dmg / zip 用 AirDrop、U 盘或网盘中转回 Windows 即可（或直接留在 Mac 上用）。

## 首次打开（未签名 / 未公证）

默认是 **ad-hoc 签名**，不是 Apple 公证过的版本，所以从 dmg 拖到「应用程序」后
第一次打开会被 Gatekeeper 拦。任选一种：

1. 在「应用程序」里**右键 → 打开**，弹窗里再点「打开」；
2. 或者终端里去掉隔离标记：

```bash
xattr -cr /Applications/DBShell.app
open /Applications/DBShell.app
```

如果双击提示「已损坏，无法打开」（多见于从网上下载的包），执行上面的 `xattr -cr` 即可。
自用没问题；**不要直接把未签名的包分发给别人**。

## 正式签名 / 公证（要分发给别人时）

需要 Apple Developer 账号（Developer ID Application 证书）：

1. 改 `package.json` 的 `build.mac`：
   - `"identity": "-"` → 改成证书名，或删掉这一行让 electron-builder 自动找；
   - `"hardenedRuntime": false` → 改成 `true`（公证要求）。
2. 用环境变量提供证书和公证凭据：

```bash
export CSC_LINK=/path/to/developer-id.p12
export CSC_KEY_PASSWORD=证书密码
export APPLE_ID=你的 Apple ID
export APPLE_APP_SPECIFIC_PASSWORD=App 专用密码
export APPLE_TEAM_ID=团队 ID
npm run dist:mac
```

electron-builder 会签名并在配置了上面几个环境变量时自动公证。

## 数据和排错

- 数据目录：`~/Library/Application Support/DBShell/dbshell-data`
  （`connections.json`、`key.bin`、`update.json` 等都在这里；换 Mac 时拷这个目录）。
- 从 Windows 迁过来：把 Windows 的 `DBdata` 目录整个拷到上面的路径即可。
- Apple 芯片的 Mac 不要用手上的 x64 包（会走 Rosetta，慢）；用 `arm64`。
- `npm ci` 报 Node 版本不够：`engines` 要求 `>=20.19`，用 Homebrew/nvm 升级。
- 打包时报 `Cannot find module 'dmg-builder'`：`npm ci` 没装全，删掉 `node_modules` 重装。
- 打包时报签名错误：确认没有在 `mac.identity` 里写一个本机不存在的证书名；
  只想自用就保持 `"-"`。
- 打包时提示 `xcrun: error` / `codesign` 不可用：装一下 Xcode 命令行工具
  `xcode-select --install`（ad-hoc 签名一般不需要，报错再装）。
- 打出来的 app 在最新 macOS 上起不来 / 闪退：项目用的 Electron 22 偏老（2023 年的），
  新系统可能不兼容；把终端里的报错发回来，可以只把 **mac 包**换成新版本 Electron 重打
  （Windows 版继续用 22，保 Win7 兼容）。
