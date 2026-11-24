@echo off
setlocal
rem Acceptance run of the desktop flow with a separate, short-lived cost limit.
rem Variables are set for this process only; persistent user settings are not changed.
set "FF_LIVE_BUDGET_FILE=%~dp0config\acceptance-budget-2026-11-24.json"
set "FF_OPENAI_MODEL=gpt-5.4-mini"
set "FF_LIVE_LEDGER_PATH=%LOCALAPPDATA%\FfAssistant-P0\acceptance-ledger.json"
set "FF_LATENCY=1"
powershell.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\Start-Windows-LiveManual.ps1" -DesktopMode Live
if errorlevel 1 pause
