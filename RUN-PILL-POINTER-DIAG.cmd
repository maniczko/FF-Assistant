@echo off
setlocal
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Measure-FirefliesPointerRecovery.ps1"
set "RUN_RC=%ERRORLEVEL%"
if not "%RUN_RC%"=="0" echo Fazy pomiaru nie zostaly wykonane. Przyczyna jest w linii Start powyzej albo w komunikacie bledu PowerShell.
pause
exit /b %RUN_RC%
