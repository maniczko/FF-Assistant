@echo off
setlocal
set "FF_LATENCY=1"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-Windows-LiveManual.ps1" -DesktopMode Live
if errorlevel 1 pause
