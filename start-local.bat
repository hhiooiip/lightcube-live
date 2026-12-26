@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 20 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)
echo 正在启动 第七届光立方大赛 · 决赛答辩现场进度站...
echo （关闭此窗口即可停止服务）
node server.js
pause
