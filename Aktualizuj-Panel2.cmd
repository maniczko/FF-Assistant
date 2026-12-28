@echo off
setlocal
cd /d "%~dp0" || exit /b 1
powershell.exe -NoProfile -File ".\scripts\Test-Ff213Region.ps1" || goto fail
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $p=(Resolve-Path '.\BUILD.json').Path; $b=Get-Content -Raw -LiteralPath $p | ConvertFrom-Json; if ($b.version -notin @('0.8.3-p0.12','0.8.3-p0.12.panel2')) {throw 'Unexpected package version'}; $b.version='0.8.3-p0.12.panel2'; $b.branch='fix/ff213-transcript-region-20261228'; $b.commit='bcd80ba10e049fdf09534a7258460788e6b1dc33'; [IO.File]::WriteAllText($p,($b|ConvertTo-Json -Depth 10))" || goto fail
powershell.exe -NoProfile -File ".\scripts\Install-DesktopP0.ps1" -Update || goto fail
powershell.exe -NoProfile -File ".\scripts\Install-DesktopP0.ps1" -Verify || goto fail
call "%LOCALAPPDATA%\FfAssistant-P0\Launch-Current.cmd"
exit /b
:fail
echo Update or verification failed. Check output above.
pause
exit /b 1
