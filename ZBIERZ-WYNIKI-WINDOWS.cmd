@echo off
setlocal
cd /d "%~dp0"
set "DIR=%LOCALAPPDATA%\FfAssistant-P0"
set "REPORT=%DIR%\wyniki-windows.txt"
if not exist "%DIR%" mkdir "%DIR%"
echo FF Assistant - zbiorczy test na Windows (FF-009 / FF-011), okolo 12 minut.
echo Wszystkie wyniki trafia do jednego pliku: %REPORT%
echo Plik nie zawiera tresci wypowiedzi, nazw mowcow ani kluczy.
echo.
echo Przygotuj: Fireflies Desktop z aktywnym TESTOWYM nagraniem (np. czytaj na glos
echo dowolny tekst testowy) i zwinieta pastylke. Zamknij inne kopie FF Assistant.
pause
> "%REPORT%" echo FF Assistant - wyniki testow Windows %DATE% %TIME%
for /f %%i in ('git rev-parse --short HEAD 2^>nul') do >> "%REPORT%" echo commit: %%i
>> "%REPORT%" echo.

echo.
echo [1/4] Sprawdzenie skladni skryptow PowerShell...
>> "%REPORT%" echo === 1. Skladnia PowerShell ===
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0ci\parse-powershell.ps1" >> "%REPORT%" 2>&1
if errorlevel 1 (
  echo BLAD skladni - dalsze kroki nie maja sensu. Wyslij plik: %REPORT%
  type "%REPORT%"
  goto :done
)
echo OK.

echo.
echo [2/4] Diagnostyka ukladu Fireflies (tylko odczyt).
call "%~dp0DIAGNOSTYKA-UKLAD-FIREFLIES.cmd"
>> "%REPORT%" echo.
>> "%REPORT%" echo === 2. Diagnostyka ukladu ===
if exist "%DIR%\fireflies-layout.txt" (type "%DIR%\fireflies-layout.txt" >> "%REPORT%") else (>> "%REPORT%" echo brak pliku)

echo.
echo [3/4] Test odmrazania pastylki. Najpierw ZWIN pastylke (Notes), jesli jest rozwinieta.
pause
call "%~dp0TEST-ODMRAZANIE-PASTYLKI.cmd"
>> "%REPORT%" echo.
>> "%REPORT%" echo === 3. Test odmrazania ===
if exist "%DIR%\pill-repaint-test.txt" (type "%DIR%\pill-repaint-test.txt" >> "%REPORT%") else (>> "%REPORT%" echo brak pliku)

echo.
echo [4/4] 20 prob odczytu przy ZWINIETEJ pastylce (okolo 4 minuty). Nie dotykaj myszy.
echo Po kazdej probie spojrz na pastylke i POLICZ, ile razy byla szara. Koncowka tekstu
echo jest pokazywana tylko w tym oknie, nie jest zapisywana do pliku.
pause
del "%DIR%\capture-trials.json" 2>nul
node "%~dp0scripts\capture-trials.mjs" --count 20 --interval-ms 5000 --show-tail --out "%DIR%\capture-trials.json"
>> "%REPORT%" echo.
>> "%REPORT%" echo === 4. Proby odczytu (metadane) ===
if exist "%DIR%\capture-trials.json" (type "%DIR%\capture-trials.json" >> "%REPORT%") else (>> "%REPORT%" echo brak pliku)
echo.
set "ANS1="
set /p ANS1=Czy koncowka tekstu byla najnowsza wypowiedzia? (t = w kazdej probie, c = nie w kazdej, b = brak tekstu): 
set "ANS2="
set /p ANS2=Ile razy pastylka byla szara po probach? (liczba 0-20): 
>> "%REPORT%" echo.
>> "%REPORT%" echo === Ocena operatora ===
>> "%REPORT%" echo najnowsza_wypowiedz=%ANS1%
>> "%REPORT%" echo pastylka_szara_razy=%ANS2%

:done
echo.
echo Gotowe. Przejrzyj i wyslij plik: %REPORT%
explorer.exe /select,"%REPORT%"
pause
