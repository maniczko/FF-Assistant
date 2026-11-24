@echo off
setlocal
cd /d "%~dp0"
echo FF Assistant - odczyt Fireflies Desktop: preflight i domyslnie jedna proba.
echo Wymagane: aktywne TESTOWE nagranie. Wynik bez OpenAI, tylko metadane.
node scripts\capture-trials.mjs --out "%LOCALAPPDATA%\FfAssistant-P0\capture-trials.json" %*
set "TRIAL_RC=%ERRORLEVEL%"
echo Raport domyslny: %LOCALAPPDATA%\FfAssistant-P0\capture-trials.json
pause
exit /b %TRIAL_RC%
