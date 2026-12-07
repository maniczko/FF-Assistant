@echo off
setlocal
cd /d "%~dp0"
echo Test OpenAI: jedna platna podpowiedz z przykladowego tekstu, po potwierdzeniu.
powershell.exe -NoLogo -NoProfile -File ".\scripts\Start-Windows-LiveManual.ps1" -OpenAITest
if errorlevel 1 pause
exit /b %ERRORLEVEL%
