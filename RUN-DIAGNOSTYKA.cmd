@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0scripts\Run-WindowsQA.ps1"
set "EXITCODE=%ERRORLEVEL%"
echo.
echo Raport znajduje sie w folderze: %LOCALAPPDATA%\FfAssistant-Preview\Diagnostyka
if not "%EXITCODE%"=="0" echo UWAGA: nie wszystkie testy przeszly. Nie uruchamiaj LIVE OPT-IN.
pause
exit /b %EXITCODE%
