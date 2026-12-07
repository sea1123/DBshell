@echo off
chcp 65001 >nul
title DBShell - 发布更新
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   未检测到 Node.js，请先安装 Node.js 20 或更高版本： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist "tools\publisher\config.local.json" (
  echo.
  echo   还没有配置 Gitee Token：
  echo   把 tools\publisher\config.example.json 复制成 tools\publisher\config.local.json
  echo   然后填上 token（Gitee：设置 ^-^> 私人令牌，勾 projects 权限）。
  echo.
)

node tools\publisher\server.mjs
echo.
echo   服务已停止。
pause
