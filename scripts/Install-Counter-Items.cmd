@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -Command "if (Get-Process -Name deadlock,deadlock-mod-manager -ErrorAction SilentlyContinue) { Write-Host 'Exit Deadlock and Deadlock Mod Manager, including the tray, then retry.'; exit 1 }"
if errorlevel 1 goto failed
set "PYTHON=%USERPROFILE%\AppData\Local\Programs\Python\Python312\python.exe"
if not exist "%PYTHON%" set "PYTHON=python"
"%PYTHON%" "%~dp0register-counter.py"
if errorlevel 1 goto failed
call "%~dp0Start-Counter-Items-Recorder.cmd" -Game "E:\Steam\steamapps\common\Deadlock"
if errorlevel 1 goto failed
echo Open DMM. Enable only Lite or Full, then Launch modded.
pause
exit /b 0
:failed
echo Setup failed. See the message above.
pause
exit /b 1
