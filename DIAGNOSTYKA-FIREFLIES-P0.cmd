@echo off
setlocal
echo Diagnostyka Fireflies Desktop - tylko odczyt metadanych kontrolek.
echo Nie odczytuje transkrypcji ani schowka i nie wywoluje API.
powershell.exe -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "%~dp0scripts\Inspect-FirefliesCapture.ps1"
echo.
echo processCount=0 oznacza, ze nie wykryto procesu Fireflies.
echo activeRecordingCount=0 oznacza, ze nie potwierdzono aktywnego nagrania.
echo Zamknij to okno po sprawdzeniu wyniku.
pause
