@echo off
setlocal
cd /d "%~dp0"
node scripts/run-acceptance-offline.mjs
set "rc=%errorlevel%"
pause
exit /b %rc%
