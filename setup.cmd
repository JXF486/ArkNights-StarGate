@echo off
rem ArkNights StarGate - one-time setup (install deps + create desktop shortcuts).
cd /d "%~dp0"

echo ==========================================
echo  ArkNights StarGate - one-time setup
echo ==========================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node.js 16+ from https://nodejs.org/
  echo         Then run setup.cmd again.
  pause
  exit /b 1
)

echo [1/2] npm install ...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo [ERROR] npm install failed. Check your network / npm registry.
  pause
  exit /b 1
)

echo [2/2] creating desktop shortcuts ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcuts.ps1"

echo.
echo Done. Double-click the "CloudEndfield-Arm" shortcut on your Desktop
echo before playing, then open Arknights and click the channel.
pause