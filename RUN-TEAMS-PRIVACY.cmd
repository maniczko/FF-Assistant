@echo off
setlocal
powershell.exe -NoProfile -STA -File "%~dp0scripts\Test-TeamsPrivate.ps1"
if errorlevel 1 pause
