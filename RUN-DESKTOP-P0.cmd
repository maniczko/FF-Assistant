@echo off
setlocal
set "FF_LATENCY=1"
set "FF_DESKTOP_AX_TRIAL=1"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-Windows-LiveManual.ps1" -DesktopMode Live
if errorlevel 1 pause
