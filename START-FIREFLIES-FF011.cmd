@echo off
setlocal
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-FirefliesWithFlag.ps1" -RestartIfIdle
set "RUN_RC=%ERRORLEVEL%"
if not "%RUN_RC%"=="0" pause
exit /b %RUN_RC%
