# 用 GitHub Actions 打 macOS 包

本地 Windows 打不了 mac 包（electron-builder 限制），GitHub 的 macOS 运行器可以。
仓库里已经带好 workflow：`.github/workflows/build-mac.yml`，推上 GitHub 后点一下就能出 dmg。

> 这条路的前提是**代码在 GitHub**。Gitee 仓库不行（Gitee Go 不提供可信的 macOS 构建环境）。

## 费用和前提（先看，避免白忙）

- **公开仓库**：Actions 免费，macOS 运行器不占额度；源码会公开。
- **私有仓库**：每月 2000 分钟，macOS 按 **10 倍**计费 → 约 **200 分钟**；一次打包约 10–20 分钟，
  每月能跑 10 次左右。注意：私有仓库跑 macOS 运行器通常需要**绑定有效支付方式**（信用卡），
  免费额度不等于免绑卡。
- 不需要 Apple 开发者账号：默认 ad-hoc 签名，自己用够了（首次打开要右键 → 打开）。

## 步骤

### 1. 在 GitHub 新建仓库

登录 GitHub → 右上角 `+` → **New repository**：

- 名字随意（比如 `dbshell`）；
- 选 **Private** 或 **Public**（见上面的费用说明）；
- **不要**勾选 “Add a README file”、`.gitignore`、license（保持空仓库）。

### 2. 把本地代码推上去

项目目录里已经初始化好 git 并提交过一次（分支 `main`）。在 `D:\tool\数据库` 打开终端：

```bash
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

第一次 push 会弹浏览器登录 GitHub（Git Credential Manager），按提示授权即可。

> 如果提示 `remote origin already exists`：改用
> `git remote set-url origin https://github.com/<你的用户名>/<仓库名>.git`。

> 如果不想用命令行：装 [GitHub Desktop](https://desktop.github.com/) →
> File → Add local repository → 选 `D:\tool\数据库` → 右上角 **Publish repository**。
> 注意取消勾选 “Keep this code private” 的话仓库就是公开的。

### 3. 运行 workflow

打开仓库页面 → **Actions** 标签 → 左侧 **Build macOS** → 右侧 **Run workflow** → 选 `main` → **Run workflow**。

（如果看不到 Build macOS：确认 `.github/workflows/build-mac.yml` 已经 push 到默认分支，刷新页面。）

### 4. 等结果

大约 10–20 分钟（第一次要下载 Electron，慢一点）。绿勾后点进这次运行，
页面底部 **Artifacts** → 下载 **DBShell-mac**。

解压后是 4 个文件：

```
DBShell-0.4.4-x64.dmg
DBShell-0.4.4-arm64.dmg
DBShell-0.4.4-x64.zip
DBShell-0.4.4-arm64.zip
```

Apple 芯片装 `arm64`，Intel 装 `x64`。

### 5. 首次打开

从 GitHub 下载的 dmg 会带隔离标记，第一次打开被 Gatekeeper 拦是正常的：

- 在「应用程序」里右键 DBShell → **打开**；
- 或终端：`xattr -cr /Applications/DBShell.app`。

## 可选：正式签名 / 公证

有 Apple Developer 账号时：

1. 在仓库 **Settings → Secrets and variables → Actions** 添加：
   - `CSC_LINK`：Developer ID Application 证书的 `.p12`（base64 或可访问的 URL）
   - `CSC_KEY_PASSWORD`：证书密码
   - 公证再加 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`
2. 改 `package.json` 的 `build.mac`：
   - `"identity": "-"` → 改成证书名，或删掉这一行；
   - `"hardenedRuntime": false` → 改成 `true`。
3. 把 workflow 里的 `CSC_IDENTITY_AUTO_DISCOVERY: "false"` 删掉，并把需要的 secrets 传进 env。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 私有仓库 Run 按钮旁边提示 billing / 无法启动 macOS job | 绑定支付方式，或把仓库改成 Public |
| Actions 里没有 Build macOS | workflow 文件不在默认分支；push 后刷新 |
| `npm ci` 失败 | 看日志里的 Node 版本（需要 ≥ 20.19）；workflow 里已经用 Node 22 |
| 构建成功但 Artifacts 为空 | 看 “List artifacts” 步骤；正常应该列出 4 个文件 |
| dmg 在 Mac 上打不开 | 右键 → 打开，或 `xattr -cr /Applications/DBShell.app` |
| 想改成只要 arm64 / 只出 dmg | 改 `package.json` 的 `build.mac.target`，或在 workflow 里换命令 |

## 备注

- macOS 版**不做自动更新**（更新链路只有 Windows NSIS），升级方式是新 dmg 覆盖安装；
- workflow 只在手动触发和打 `v*` 标签时运行，平时 push 不消耗分钟数；
- 版本号在 `package.json` 里，发新版记得同步 `package-lock.json`。
