@echo off
rem Starts Shield City and opens it in the default browser.
title Shield City
cd /d "%~dp0"

rem If the game is already running, only open it.
curl -s http://localhost:5173/ 2>nul | findstr /c:"Shield City" >nul
if not errorlevel 1 (
  start "" http://localhost:5173/
  exit /b 0
)

where npm >nul 2>nul
if errorlevel 1 (
  echo Shield City needs Node.js. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Preparing the game. This is only needed the first time...
  call npm install
  if errorlevel 1 (
    echo The preparation failed. See the messages above.
    pause
    exit /b 1
  )
)

echo Starting Shield City. Keep this window open while you play; close it to stop the game.
call npm run dev -- --open
if errorlevel 1 pause
