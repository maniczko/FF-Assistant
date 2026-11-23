@echo off
setlocal
cd /d "%~dp0"
echo Ff Assistant v0.6 - Windows OFFLINE preflight (read only)
echo No API, transcript, clipboard or microphone is used.
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0scripts\Preflight-Windows.ps1"
echo.
if errorlevel 1 (
  echo Preflight found a missing requirement. Do not overwrite existing installation.
) else (
  echo Preflight completed. GUI / Logitech / Realtime tests are still pending.
)
pause
