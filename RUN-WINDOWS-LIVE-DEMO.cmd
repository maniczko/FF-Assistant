@echo off
setlocal
cd /d "%~dp0"
echo Ff Assistant v0.5: TEST only - synthetic transcript, no paid APIs, no changes to Fireflies.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\scripts\Start-Windows-LiveManual.ps1"
exit /b %ERRORLEVEL%
