@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Measure-Counter-Items.ps1" %*
pause
