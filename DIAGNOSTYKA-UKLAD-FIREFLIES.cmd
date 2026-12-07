@echo off
setlocal
cd /d "%~dp0"
set "OUT=%LOCALAPPDATA%\FfAssistant-P0\fireflies-layout.txt"
echo FF Assistant - diagnostyka ukladu Fireflies Desktop (tylko odczyt).
echo Niczego nie klika, nie uzywa schowka i nie zapisuje tresci wypowiedzi ani nazw mowcow.
echo Wymagane: Fireflies Desktop z aktywnym TESTOWYM nagraniem.
echo.
echo KROK 1 z 2: zwin pastylke Fireflies (kliknij Notes tak, aby panel sie zamknal).
pause
powershell.exe -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "%~dp0scripts\Inspect-FirefliesLayout.ps1" -Label collapsed -OutFile "%OUT%" -Reset
echo.
echo KROK 2 z 2: rozwin panel (Notes) i kliknij zakladke Transcript. Niech bedzie widac kilka wypowiedzi.
pause
powershell.exe -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "%~dp0scripts\Inspect-FirefliesLayout.ps1" -Label transcript -OutFile "%OUT%"
echo.
echo Wynik zapisany w: %OUT%
echo Przejrzyj plik przed wyslaniem - zawiera tylko strukture kontrolek.
pause
