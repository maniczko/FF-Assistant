@echo off
setlocal
cd /d "%~dp0"
echo Ff Assistant v0.5 persistent manual session DEMO. No paid API calls or transcript access.
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File ".\scripts\Start-Windows-LiveManual.ps1"
exit /b %ERRORLEVEL%
