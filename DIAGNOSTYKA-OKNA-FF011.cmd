@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Inspect-FfPillWin32.ps1"
set "RUN_RC=%ERRORLEVEL%"
if not "%RUN_RC%"=="0" echo Diagnostyka Win32 nie zakonczyla sie poprawnie.
pause
exit /b %RUN_RC%
