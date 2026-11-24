@echo off
setlocal
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Measure-FirefliesPointerRecovery.ps1"
set "RUN_RC=%ERRORLEVEL%"
if not "%RUN_RC%"=="0" echo Pomiar nie wystartowal lub nie zostal ukonczony. Obowiazuje lokalna polityka PowerShell.
pause
exit /b %RUN_RC%
