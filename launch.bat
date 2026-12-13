@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Map Animation Studio

if not exist node_modules\tsx (
  echo The program is not set up yet. Run setup.bat first.
  pause
  exit /b 1
)
node scripts\studio-stale.mjs
if errorlevel 1 (
  echo Building the studio interface...
  call node node_modules\vite\bin\vite.js build --config apps\studio\vite.config.ts --logLevel warn
  if errorlevel 1 ( pause & exit /b 1 )
)

rem Opens http://127.0.0.1:4780 in the default browser. Works offline.
node --import tsx apps\studio\server\main.ts --open %*
if errorlevel 1 pause
