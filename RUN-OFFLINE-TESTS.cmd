@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 20+ required & exit /b 2)
where npm >nul 2>nul || (echo npm required & exit /b 2)
echo [1/6] Node source integrity, PowerShell 5.1 encodings and manual hint tests
call npm test || exit /b 1
echo [2/6] PowerShell source parse on this Windows
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ".\ci\parse-powershell.ps1" || exit /b 1
echo [3/6] Node-to-PowerShell offline smoke
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ".\ci\test-windows-integration.ps1" || exit /b 1
echo [4/6] Live manual test worker (synthetic only)
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ".\ci\test-windows-live-manual.ps1" || exit /b 1
echo [5/6] Live WinForms hotkey and popup C-sharp helper compilation (no GUI)
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ".\ci\test-windows-live-ui.ps1" || exit /b 1
echo [6/6] Read-only Windows preflight
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ".\scripts\Preflight-Windows.ps1" || exit /b 1
echo PASS: All available offline tests. No Fireflies or OpenAI requests performed.
exit /b 0
