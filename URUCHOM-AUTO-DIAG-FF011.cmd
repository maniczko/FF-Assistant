@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Run-Ff011AutoDiag.ps1"
set "RUN_RC=%ERRORLEVEL%"
if not "%RUN_RC%"=="0" if not "%RUN_RC%"=="130" echo Auto-diagnostyka nie zakonczyla sie poprawnie.
pause
exit /b %RUN_RC%
