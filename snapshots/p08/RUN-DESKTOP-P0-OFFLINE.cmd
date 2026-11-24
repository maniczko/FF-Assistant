@echo off
setlocal
set "FF_LATENCY=1"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-Windows-LiveManual.ps1" -DesktopMode Demo
if errorlevel 1 pause
