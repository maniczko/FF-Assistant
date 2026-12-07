@echo off
setlocal
cd /d "%~dp0"
echo FF Assistant - odczyt Fireflies Desktop: preflight i domyslnie jedna proba.
echo Wymagane: aktywne TESTOWE nagranie. Wynik bez OpenAI, tylko metadane.
echo Opcja --compare: jeden odczyt reczny i jeden automatyczny, osobny raport.
node scripts\capture-trials.mjs %*
set "TRIAL_RC=%ERRORLEVEL%"
if "%TRIAL_RC%"=="130" exit /b %TRIAL_RC%
pause
exit /b %TRIAL_RC%
