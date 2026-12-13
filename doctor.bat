@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Map Animation - doctor

if not exist node_modules\tsx (
  echo The program is not set up yet. Run setup.bat first.
  pause
  exit /b 1
)
rem Checks Node, data packs, browser, GPU, FFmpeg/NVENC and disk space. Never uses the network.
node bin\map-animation.mjs doctor %*
set CODE=%ERRORLEVEL%
if /i not "%MAP_ANIMATION_NO_PAUSE%"=="1" pause
exit /b %CODE%
