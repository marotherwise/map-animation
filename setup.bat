@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Map Animation - setup

echo.
echo  Map Animation setup
echo  ===================
echo  This is the only step that uses the internet. It installs the program's
echo  libraries, the rendering browser and the offline map data (about 2.3 GB).
echo  After setup, everything runs offline.
echo.

rem ---- 1. Node.js -------------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed.
  echo     Install Node.js 22 LTS or newer from https://nodejs.org
  echo     or run:  winget install -e --id OpenJS.NodeJS.LTS
  echo     then open a new window and run setup.bat again.
  goto :fail
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  for /f "delims=" %%v in ('node --version') do echo [X] Node.js %%v is too old. Version 22.13 or newer is needed.
  echo     Update from https://nodejs.org  or:  winget upgrade -e --id OpenJS.NodeJS.LTS
  goto :fail
)
for /f "delims=" %%v in ('node --version') do echo [OK] Node.js %%v

rem ---- 2. Libraries -----------------------------------------------------------
echo.
rem First run: exact versions from package-lock.json. Re-runs: npm install keeps
rem node_modules (and the downloaded rendering browser inside it).
if exist node_modules	sx (
  echo [..] Updating libraries (npm install)...
  call npm install --no-audit --no-fund
) else (
  echo [..] Installing libraries (npm ci)...
  call npm ci --no-audit --no-fund
)
if errorlevel 1 (
  echo [X] Installing libraries failed. Check the internet connection and run setup.bat again.
  goto :fail
)
echo [OK] Libraries installed

rem ---- 3. Rendering browser ---------------------------------------------------
echo.
echo [..] Checking the rendering browser (Chrome Headless Shell)...
call node node_modules\tsx\dist\cli.mjs scripts\ensure-browser.ts
if errorlevel 1 goto :fail
echo [OK] Rendering browser ready

rem ---- 4. Offline data --------------------------------------------------------
echo.
echo [..] Installing offline map data. Packs already installed are skipped;
echo      an interrupted download resumes where it stopped.
call node node_modules\tsx\dist\cli.mjs scripts\setup-data.ts %*
if errorlevel 1 (
  echo [X] Data install did not finish. Run setup.bat again to resume.
  goto :fail
)
echo [OK] Offline data installed

rem ---- 5. Studio UI -----------------------------------------------------------
echo.
echo [..] Building the studio interface...
call node node_modules\vite\bin\vite.js build --config apps\studio\vite.config.ts --logLevel warn
if errorlevel 1 goto :fail
echo [OK] Studio built

rem ---- 6. Command on PATH (optional, asks first) ------------------------------
if /i "%MAP_ANIMATION_NO_PAUSE%"=="1" goto :skip_path
echo.
choice /c YN /d N /t 30 /m "Add the map-animation command to your user PATH so it works in any terminal"
if errorlevel 2 goto :skip_path
powershell -NoProfile -Command "$d='%~dp0'.TrimEnd(''); $p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not $p) { $p='' }; if (($p -split ';') -contains $d) { 'Already on PATH.' } else { [Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';') + ';' + $d).TrimStart(';'), 'User'); 'Added to PATH. Open a new terminal to use it.' }"
:skip_path

rem ---- 7. Health check --------------------------------------------------------
echo.
call node bin\map-animation.mjs doctor --offline
if errorlevel 1 goto :fail

echo.
echo  Setup complete.
echo    launch.bat                              open the studio
echo    map-animation "Jeddah" "Istanbul"       make a video from this folder
echo    doctor.bat                              check the installation
echo.
if /i not "%MAP_ANIMATION_NO_PAUSE%"=="1" pause
exit /b 0

:fail
echo.
echo  Setup stopped. Fix the problem above and run setup.bat again.
if /i not "%MAP_ANIMATION_NO_PAUSE%"=="1" pause
exit /b 1
