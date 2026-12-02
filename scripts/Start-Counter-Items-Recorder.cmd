@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0collect-counter-items.ps1" -Start %*
set "recorderExit=%errorlevel%"
if not "%recorderExit%"=="0" pause
exit /b %recorderExit%
