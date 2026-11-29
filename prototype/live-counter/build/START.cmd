@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20.11 or later is required on PATH.
  exit /b 1
)
node server.mjs --open %*
exit /b %errorlevel%
