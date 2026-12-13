@echo off
setlocal
set "FF_P0_TECHNICAL=1"
set "FF_FAST_MODE_CONSENT=0"
rem Acceptance run of the desktop flow with a separate, short-lived cost limit.
rem Variables are set for this process only; persistent user settings are not changed.
set "FF_LIVE_BUDGET_FILE=%~dp0config\acceptance-budget-2026-11-24.json"
set "FF_OPENAI_MODEL=gpt-5.4-mini"
set "FF_LIVE_LEDGER_PATH=%LOCALAPPDATA%\FfAssistant-P0\acceptance-ledger.json"
set "FF_LATENCY=1"
if /i "%~1"=="--console" goto console
if "%FF_CONSOLE_MODE%"=="1" goto console
if exist "%~dp0scripts\Launch-DesktopHidden.vbs" (
  start "" wscript.exe //B //NoLogo "%~dp0scripts\Launch-DesktopHidden.vbs"
  exit /b 0
)
:console
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-Windows-LiveManual.ps1" -DesktopMode Live
if errorlevel 1 pause
