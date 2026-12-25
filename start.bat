@echo off
title DUO ARCADE
cd /d "%~dp0"

if not exist "node_modules" (
  echo [1/2] Installing dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Failed to install dependencies. Please check Node.js / npm.
    pause
    exit /b 1
  )
)

echo [2/2] Starting DUO ARCADE...
echo Default port is 3888. If it is busy, the server auto-switches to the next free port.
echo The actual URL will be printed below and opened in your browser.
set "DUO_OPEN=1"
node server/index.js
pause
