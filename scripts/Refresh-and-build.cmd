@echo off
setlocal
cd /d "%~dp0.."
if not defined DEADLOCK_DIR set "DEADLOCK_DIR=E:\Steam\steamapps\common\Deadlock"
if not defined DEADLOCK_PANORAMA_COMPILER set "DEADLOCK_PANORAMA_COMPILER=..\codex-team\.cache\deadlock-tools\modlock-v0.1.75.exe"
if not exist "%DEADLOCK_PANORAMA_COMPILER%" goto failed
findstr /x /c:"ClientVersion=6913" "%DEADLOCK_DIR%\game\citadel\steam.inf" >nul || goto failed
node scripts\refresh-purchases.mjs || goto failed
if /i "%~1"=="lite" goto lite
if not exist mod\build mkdir mod\build
"%DEADLOCK_PANORAMA_COMPILER%" kv3 --archive "%DEADLOCK_DIR%\game\citadel\pak01_dir.vpk" scripts/abilities.vdata_c >mod\build\abilities-6913.json || goto failed
node scripts\build-panorama-mod.mjs --live --reference-abilities mod\build\abilities-6913.json || goto failed
copy /y "mod\dist\Counter Items.vpk" mod\dist\Counter-Items-Full-0.8.2-test-6913.vpk >nul || goto failed
echo Ready: mod\dist\Counter-Items-Full-0.8.2-test-6913.vpk
pause
exit /b 0
:lite
node scripts\build-panorama-mod.mjs --lite --output mod\dist\lite || goto failed
copy /y "mod\dist\lite\Counter Items.vpk" mod\dist\Counter-Items-Lite-6913.vpk >nul || goto failed
echo Ready: mod\dist\Counter-Items-Lite-6913.vpk
pause
exit /b 0
:failed
echo Refresh failed. Check client 6913, modlock, Node.js, Python and Deadlock API access.
pause
exit /b 1
