#!/bin/bash
#
# DBShell macOS 一键打包
#
# 用法：
#   1) 在 Finder 里双击本文件（首次可能需要在「系统设置 → 隐私与安全性」里允许）；
#   2) 或者在终端里执行：bash 打包mac版.command
#
# 它会做四件事：检查 Node.js → 安装依赖 → 打包 dmg/zip → 打开 release 目录。
# 全程不用命令行知识，按提示回车即可。日志写到同目录的 build-mac.log。
#
# 如果双击提示「没有权限」：
#   chmod +x 打包mac版.command
# 然后再双击。

set -u
set -o pipefail

cd "$(dirname "$0")" || exit 1

# 从 Finder 双击启动时，PATH 可能不含 Homebrew / nvm 的 node，这里补上
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  NVM_BIN="$(ls -1d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V 2>/dev/null | tail -1)"
  if [ -z "${NVM_BIN:-}" ]; then
    NVM_BIN="$(ls -1d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -1)"
  fi
  if [ -n "${NVM_BIN:-}" ]; then
    export PATH="$NVM_BIN:$PATH"
  fi
fi

LOG="build-mac.log"

say() {
  printf '%s\n' "$*"
}

pause() {
  printf '\n按回车键关闭窗口…'
  read -r _ || true
}

die() {
  printf '\n[失败] %s\n' "$*" >&2
  if [ -f "${LOG:-}" ]; then
    printf '完整日志在：%s\n' "$(pwd)/$LOG" >&2
  fi
  pause
  exit 1
}

if [ "$(uname -s)" != "Darwin" ]; then
  die "这个脚本只能在 macOS 上运行（当前系统：$(uname -s)）。"
fi

if [ ! -f "package.json" ] || [ ! -d "desktop" ] || [ ! -d "web" ]; then
  die "没找到项目文件。请把本脚本放在解压后的项目根目录里（和 package.json 同一层）。"
fi

# 确认是项目目录后再建日志，避免把日志写到别的文件夹
: > "$LOG"

say "=============================================="
say " DBShell macOS 打包"
say " 目录：$(pwd)"
say " 日志：$(pwd)/$LOG"
say "=============================================="
say ""

# ---------- 1. 检查 Node.js ----------
if ! command -v node >/dev/null 2>&1; then
  say "没有找到 Node.js。"
  say ""
  say "请先安装 Node.js 20.19 或更高版本："
  say "  https://nodejs.org/  →  下载 macOS Installer (.pkg)  →  双击安装"
  say ""
  say "装完重新打开这个脚本。"
  pause
  exit 1
fi

NODE_VERSION="$(node -v | sed 's/^v//')"
say "Node.js：v$NODE_VERSION"

if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=19)?0:1)'; then
  say ""
  say "Node.js 版本太旧：需要 20.19 或更高（当前 v$NODE_VERSION）。"
  say "请到 https://nodejs.org/ 下载最新 LTS 安装后再试。"
  pause
  exit 1
fi

# ---------- 2. 选择下载源 ----------
say ""
printf '是否使用国内镜像加速下载？（推荐国内网络）[Y/n] '
read -r ANSWER || ANSWER=""
case "${ANSWER:-Y}" in
  [nN]*) USE_MIRROR="n" ;;
  *) USE_MIRROR="y" ;;
esac
if [ "$USE_MIRROR" = "y" ]; then
  export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
  export npm_config_registry="https://registry.npmmirror.com"
  say "已启用 npmmirror 镜像"
else
  say "使用默认源"
fi

# ---------- 3. 安装依赖 ----------
say ""
say "== 第 1/2 步：安装依赖（第一次可能要几分钟）=="
if ! npm ci 2>&1 | tee -a "$LOG"; then
  die "安装依赖失败（npm ci）。如果是镜像源的问题，重新双击并在提示时选 n（用官方源）。把上面最后的报错，或 build-mac.log，发给开发者。"
fi

# ---------- 4. 打包 ----------
say ""
say "== 第 2/2 步：打包 dmg / zip（要下载 Electron，几分钟）=="
if ! npm run dist:mac 2>&1 | tee -a "$LOG"; then
  die "打包失败。如果卡在下载 Electron，重跑一次并确认镜像选了 Y。把上面最后的报错，或 build-mac.log，发给开发者。"
fi

# ---------- 5. 结果 ----------
say ""
say "=============================================="
say " 打包完成"
say "=============================================="
ls -lh release/*.dmg release/*.zip 2>/dev/null || true

if [ "$(uname -m)" = "arm64" ]; then
  say ""
  say "这台 Mac 是 Apple 芯片（arm64）：安装时用 *-arm64.dmg"
else
  say ""
  say "这台 Mac 是 Intel 芯片（x64）：安装时用 *-x64.dmg"
fi
say ""
say "第一次打开如果被系统拦：在「应用程序」里右键 DBShell → 打开，"
say "或执行：xattr -cr /Applications/DBShell.app"

open release 2>/dev/null || true

pause
exit 0
