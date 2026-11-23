@echo off
setlocal
cd /d "%~dp0"
echo Ff Assistant v0.5: explicit opt-in Windows session. Requires environment secrets and an authorized test meeting.
echo No request to OpenAI happens until you click Podpowiedz or press Ctrl+Alt+7.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\scripts\Start-Windows-LiveManual.ps1" -Live
exit /b %ERRORLEVEL%
