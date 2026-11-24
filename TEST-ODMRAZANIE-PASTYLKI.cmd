@echo off
setlocal
cd /d "%~dp0"
set "OUT=%LOCALAPPDATA%\FfAssistant-P0\pill-repaint-test.txt"
echo FF Assistant - test odmrazania pastylki Fireflies (FF-011).
echo Program 6 razy otworzy i zamknie panel Fireflies przyciskiem Notes (na przemian krotko
echo i dluzej) i po kazdym razie zapyta, jak wyglada pastylka. Nie czyta transkrypcji ani
echo schowka i nie rusza kursorem.
echo Wymagane: aktywne TESTOWE nagranie, pastylka zwinieta.
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0scripts\Test-FirefliesRepaint.ps1" -OutFile "%OUT%"
echo.
echo Wynik zapisany w: %OUT%
pause
