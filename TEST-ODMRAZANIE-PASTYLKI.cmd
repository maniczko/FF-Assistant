@echo off
setlocal
cd /d "%~dp0"
set "DIR=%LOCALAPPDATA%\FfAssistant-P0"
set "OUT=%DIR%\pill-repaint-test.txt"
set "LAUNCH_LOG=%DIR%\pill-repaint-launch-failed.txt"
if not exist "%DIR%" mkdir "%DIR%"
echo FF Assistant - test odmrazania pastylki Fireflies (FF-011).
echo Program sprawdzi do 6 cykli otwarcia i zamkniecia panelu przyciskiem Notes.
echo Konczy po niepotwierdzonym cyklu albo wygladzie innym niz normalny.
echo Nie czyta transkrypcji ani schowka i nie rusza kursorem.
echo Wymagane: aktywne TESTOWE nagranie, pastylka zwinieta.
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Test-FirefliesRepaint.ps1" -OutFile "%OUT%"
set "RUN_RC=%ERRORLEVEL%"
echo.
if "%RUN_RC%"=="0" (
  echo Wynik zapisany w: %OUT%
) else (
  echo Test PowerShell nie uruchomil sie lub nie zostal ukonczony.
  echo Uruchamiaj tylko w srodowisku, w ktorym polityka zezwala na skrypty PowerShell.
  >> "%LAUNCH_LOG%" echo %DATE% %TIME% launcher_failed exit_code=%RUN_RC%
  >> "%LAUNCH_LOG%" echo Uruchamiaj tylko w srodowisku dopuszczajacym skrypty PowerShell.
  echo Raport uruchomienia: %LAUNCH_LOG%
)
pause
exit /b %RUN_RC%
