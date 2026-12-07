@echo off
chcp 65001 >nul
title DBShell - 轻量数据库客户端
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   未检测到 Node.js，请先安装 Node.js 20 或更高版本： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo.
  echo   首次运行，正在安装依赖，大约需要 1-2 分钟…
  echo.
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo.
    echo   依赖安装失败，请检查网络或 npm 配置。
    pause
    exit /b 1
  )
)

if not exist dist\index.html (
  echo.
  echo   正在构建前端界面…
  echo.
  call npm run build
  if errorlevel 1 (
    echo.
    echo   前端构建失败。
    pause
    exit /b 1
  )
)

echo.
echo   正在启动 DBShell，浏览器会自动打开 http://127.0.0.1:3001
echo   关闭这个窗口即可停止服务。
echo.
node server/index.js
pause