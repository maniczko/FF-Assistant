@echo off
setlocal
cd /d "%~dp0"
echo FF Assistant - proby odczytu Fireflies Desktop (bez OpenAI, zapisywane sa tylko metadane).
echo Wymagane: Fireflies Desktop z aktywnym TESTOWYM nagraniem. Pastylke ustaw w stanie do testu.
node scripts\capture-trials.mjs --count 20 --interval-ms 5000 --out "%LOCALAPPDATA%\FfAssistant-P0\capture-trials.json" %*
echo Raport: %LOCALAPPDATA%\FfAssistant-P0\capture-trials.json
pause
exit /b %ERRORLEVEL%
