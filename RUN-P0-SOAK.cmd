@echo off
setlocal
cd /d "%~dp0"
echo Tylko nagranie TESTOWE. 12 godzin, 1000 prob, bez OpenAI.
choice /C TN /M "Rozpoczac"
if errorlevel 2 exit /b 1
set "FF_SOAK_UI_PID="
set /p "FF_SOAK_UI_PID=PID procesu PowerShell okna FF Assistant (Enter = tylko czytnik, bez odbioru RAM): "
node scripts/p0-soak.mjs --test-recording
pause
