@echo off
echo Test TYLKO dla sesji wylacznie syntetycznej. Znacznik: 2468
echo Nie wyswietla transkrypcji, nie uzywa schowka i nie wywoluje API.
powershell.exe -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "%~dp0scripts\Test-TextPattern-Marker.ps1"
pause
