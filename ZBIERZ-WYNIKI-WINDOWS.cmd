@echo off
setlocal
cd /d "%~dp0"
set "DIR=%LOCALAPPDATA%\FfAssistant-P0"
set "REPORT=%DIR%\wyniki-windows.txt"
if not exist "%DIR%" mkdir "%DIR%"
echo FF Assistant - krotki test Windows: reczny Transcript, potem jedna proba ze zwinietej pastylki.
echo Przygotuj aktywne TESTOWE nagranie. Zamknij inne kopie FF Assistant.
echo Nie uruchamiamy testu odmrazania. Wyniki zawieraja tylko metadane.
echo.
> "%REPORT%" echo FF Assistant - wyniki testow Windows %DATE% %TIME%
for /f %%i in ('node -p "require('./BUILD.json').version" 2^>nul') do >> "%REPORT%" echo build: %%i
for /f %%i in ('git rev-parse --short HEAD 2^>nul') do >> "%REPORT%" echo commit: %%i
>> "%REPORT%" echo.

>> "%REPORT%" echo === 1. Skladnia PowerShell ===
echo [1/2] Sprawdzenie skladni PowerShell...
powershell.exe -NoLogo -NoProfile -File "%~dp0ci\parse-powershell.ps1" >> "%REPORT%" 2>&1
set "RUN_RC=%ERRORLEVEL%"
>> "%REPORT%" echo exit_code=%RUN_RC%
if not "%RUN_RC%"=="0" (
  echo Kontrola PowerShell nie powiodla sie. Proba pominieta.
  echo Uruchamiaj tylko w srodowisku, w ktorym polityka zezwala na skrypty PowerShell.
  >> "%REPORT%" echo Kontrola nieudana. Uruchamiaj tylko w srodowisku dopuszczajacym skrypty PowerShell.
  goto :done
)
echo OK.
echo.
echo [2/2] Potwierdzenie Transcript i jedna proba odczytu.
set "TRIALS=%DIR%\capture-trials-short-%RANDOM%-%RANDOM%.json"
if exist "%TRIALS%" (
  set "RUN_RC=1"
  >> "%REPORT%" echo Nazwa raportu zajeta. Test pominiety, poprzednie wyniki zachowane.
  goto :done
)
node "%~dp0scripts\capture-trials.mjs" --out "%TRIALS%"
set "RUN_RC=%ERRORLEVEL%"
if not exist "%TRIALS%" if "%RUN_RC%"=="0" set "RUN_RC=1"
>> "%REPORT%" echo.
>> "%REPORT%" echo === 2. Preflight i proba odczytu ^(metadane^) ===
>> "%REPORT%" echo exit_code=%RUN_RC%
if exist "%TRIALS%" (type "%TRIALS%" >> "%REPORT%") else (>> "%REPORT%" echo brak pliku)
if not "%RUN_RC%"=="0" echo Test nie przeszedl lub zostal przerwany. Nie wykonano dalszych prob.

:done
echo.
echo Przejrzyj raport: %REPORT%
pause
exit /b %RUN_RC%
