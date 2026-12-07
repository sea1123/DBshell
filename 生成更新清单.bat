@echo off
chcp 65001 >nul
title DBShell - 生成更新清单 latest.json
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   未检测到 Node.js，请先安装 Node.js 20 或更高版本： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

node scripts/publish-update.mjs --interactive
set "EXITCODE=%ERRORLEVEL%"

echo.
if not "%EXITCODE%"=="0" (
  echo   生成失败（退出码 %EXITCODE%），请把上面的报错截图发出来。
) else (
  echo   生成完成：release\latest.json
)
echo.
pause
exit /b %EXITCODE%