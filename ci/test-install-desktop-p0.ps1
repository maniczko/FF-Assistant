#requires -Version 5.1
# Offline PowerShell 5.1 contract test for FF-045 / FF-046 installer, checksums, update, rollback & autostart.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $root 'scripts\Install-DesktopP0.ps1'

$tmpBase = Join-Path ([IO.Path]::GetTempPath()) ('ff-install-test-' + [guid]::NewGuid().ToString('N'))
$installRoot = Join-Path $tmpBase 'Programs'
$profileRoot = Join-Path $tmpBase 'Profile'
$startupDir = Join-Path $tmpBase 'Startup'
try {
    [void][IO.Directory]::CreateDirectory($profileRoot)
    $userCmdFile = Join-Path $profileRoot 'commands.json'
    $sentinel = '{"custom":"preserve-user-prompts"}'
    [IO.File]::WriteAllText($userCmdFile, $sentinel, [Text.UTF8Encoding]::new($false))
    $extraUserFiles = @{
        'widget-position.json' = '{"left":120,"top":140}'
        'notion-sources.json' = '{"workspace":"user-only"}'
        'suggestion-profile.json' = '{"version":1,"preserve":true}'
    }
    foreach ($k in $extraUserFiles.Keys) {
        [IO.File]::WriteAllText((Join-Path $profileRoot $k), $extraUserFiles[$k], [Text.UTF8Encoding]::new($false))
    }
    $fakeV4Dir = Join-Path $tmpBase 'FirefliesGPT-v4'
    [void][IO.Directory]::CreateDirectory($fakeV4Dir)
    $v4CmdFile = Join-Path $fakeV4Dir 'commands.json'
    $v4Sentinel = '{"v4":"do-not-overwrite"}'
    [IO.File]::WriteAllText($v4CmdFile, $v4Sentinel, [Text.UTF8Encoding]::new($false))

    # 0. Guardrail: refuse installing into or overwriting FirefliesGPT-v4 / legacy baseline
    $v4ProfileBlocked = $false
    try {
        $null = & $installer -InstallRoot $installRoot -ProfileRoot $fakeV4Dir
    } catch {
        if ([string]$_.Exception.Message -match 'FirefliesGPT-v4') { $v4ProfileBlocked = $true }
    }
    if (-not $v4ProfileBlocked) { throw 'Installer did not refuse overwriting FirefliesGPT-v4 profile.' }
    if ([IO.File]::ReadAllText($v4CmdFile, [Text.UTF8Encoding]::new($false)) -cne $v4Sentinel) { throw 'v4 sentinel changed!' }

    $v4LegacyInstall = Join-Path $tmpBase 'LegacyV4Program'
    [void][IO.Directory]::CreateDirectory($v4LegacyInstall)
    $legacySrc = Join-Path $root 'legacy\v4-recovered-candidate\Commands.ps1'
    if (Test-Path -LiteralPath $legacySrc) {
        Copy-Item -LiteralPath $legacySrc -Destination (Join-Path $v4LegacyInstall 'Commands.ps1') -Force
        $v4BaseBlocked = $false
        try {
            $null = & $installer -InstallRoot $v4LegacyInstall -ProfileRoot $profileRoot
        } catch {
            if ([string]$_.Exception.Message -match 'baseline') { $v4BaseBlocked = $true }
        }
        if (-not $v4BaseBlocked) { throw 'Installer did not refuse installing over unmodified v4 baseline script.' }
    }

    # 1. Fresh install on 0.8.3-p0.12 BUILD.json + Live module release files & -Verify check
    $out1 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Autostart -AutostartStartupDir $startupDir
    if ([IO.File]::ReadAllText($userCmdFile) -cne $sentinel) { throw 'Fresh install modified user commands.json' }
    foreach ($k in $extraUserFiles.Keys) {
        if ([IO.File]::ReadAllText((Join-Path $profileRoot $k), [Text.UTF8Encoding]::new($false)) -cne $extraUserFiles[$k]) {
            throw ('Fresh install modified user config file: ' + $k)
        }
    }
    $mfPath = Join-Path $profileRoot 'INSTALL-MANIFEST.json'
    if (-not (Test-Path -LiteralPath $mfPath)) { throw 'Missing INSTALL-MANIFEST.json' }
    $mf1 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ($mf1.version -cne '0.8.3-p0.12') { throw ('Unexpected version: ' + $mf1.version) }
    $installedLiveFiles = @(
        'integration\live-manual.mjs',
        'integration\live\audio-output-selection.mjs',
        'integration\live\audio-playback-gate.mjs',
        'integration\live\auto-suggestions.mjs',
        'modules\live-copilot\src\realtime-session.js',
        'modules\live-copilot\SHA256SUMS.txt',
        'scripts\Get-FfAudioOutputs.ps1',
        'scripts\Start-LiveManual.ps1',
        'RUN-LIVE-DEMO.cmd',
        'RUN-WINDOWS-LIVE-OPTIN.cmd'
    )
    foreach ($lf in $installedLiveFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path ([string]$mf1.currentTarget) $lf))) {
            throw ('Installed release missing Live/TTS runtime file: ' + $lf)
        }
    }
    $verOut = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Verify
    if (($verOut -join "`n") -notmatch 'Checksums verified:\s*\d+\s*files OK') { throw ('Verify output mismatch: ' + ($verOut -join '; ')) }
    $sumFile = Join-Path ([string]$mf1.currentTarget) 'INSTALL-CHECKSUMS.sha256'
    if (-not (Test-Path -LiteralPath $sumFile)) { throw ('Missing INSTALL-CHECKSUMS.sha256 at ' + $sumFile) }
    $firstLine = ([IO.File]::ReadAllLines($sumFile, [Text.Encoding]::UTF8) | Select-Object -First 1)
    if ($firstLine -notmatch '^[a-f0-9]{64}\s{2}\S+$') { throw ('Invalid checksum format: ' + $firstLine) }
    $shimPath = Join-Path $startupDir 'FfAssistantP0.cmd'
    if (-not (Test-Path -LiteralPath $shimPath)) { throw 'Missing autostart startup shim' }
    if (([IO.File]::ReadAllText($shimPath, [Text.Encoding]::UTF8)) -notmatch 'RUN-DESKTOP') { throw 'Autostart shim missing launcher' }
    $currShim = Join-Path $profileRoot 'Launch-Current.cmd'
    if (-not (Test-Path -LiteralPath $currShim)) { throw 'Missing persistent Launch-Current.cmd shim' }
    if (([IO.File]::ReadAllText($currShim, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf1.currentTarget)) {
        throw 'Launch-Current.cmd does not point to currentTarget on install'
    }

    # 2. Update preserves user config and creates rollback backup target
    $out2 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Update -AutostartStartupDir $startupDir
    if ([IO.File]::ReadAllText($userCmdFile, [Text.Encoding]::UTF8) -cne $sentinel) { throw 'Update modified user commands.json' }
    $mf2 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if (-not $mf2.previousTarget -or -not (Test-Path -LiteralPath ([string]$mf2.previousTarget))) {
        throw 'Update did not record valid previousTarget for rollback'
    }

    # 2b. Rollback fails closed when previousTarget fails SHA-256 integrity, keeping currentTarget active
    $prevWorkerPath = Join-Path ([string]$mf2.previousTarget) 'integration\live-manual.mjs'
    $origWorkerBytes = [IO.File]::ReadAllBytes($prevWorkerPath)
    $rbTamperBlocked = $false
    try {
        [IO.File]::WriteAllText($prevWorkerPath, '// tampered')
        try {
            $null = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Rollback -AutostartStartupDir $startupDir
        } catch {
            if ([string]$_.Exception.Message -match 'Checksum mismatch') { $rbTamperBlocked = $true }
        }
    } finally {
        [IO.File]::WriteAllBytes($prevWorkerPath, $origWorkerBytes)
    }
    if (-not $rbTamperBlocked) { throw 'Rollback did not fail closed on tampered previousTarget checksum.' }
    $mfAfterFail = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ([string]$mfAfterFail.currentTarget -cne [string]$mf2.currentTarget) { throw 'Failed rollback altered currentTarget.' }

    # 3. Rollback restores previous target without touching commands.json and updates autostart shim
    $out3 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Rollback -AutostartStartupDir $startupDir
    $mf3 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ([string]$mf3.currentTarget -cne [string]$mf2.previousTarget) { throw 'Rollback did not switch currentTarget' }
    if ([IO.File]::ReadAllText($userCmdFile, [Text.UTF8Encoding]::new($false)) -cne $sentinel) { throw 'Rollback modified user commands.json' }
    foreach ($k in $extraUserFiles.Keys) {
        if ([IO.File]::ReadAllText((Join-Path $profileRoot $k), [Text.UTF8Encoding]::new($false)) -cne $extraUserFiles[$k]) {
            throw ('Rollback modified user config file: ' + $k)
        }
    }
    if ([IO.File]::ReadAllText($v4CmdFile, [Text.UTF8Encoding]::new($false)) -cne $v4Sentinel) { throw 'Rollback touched v4 sentinel!' }
    if (([IO.File]::ReadAllText($shimPath, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf3.currentTarget)) {
        throw 'Rollback did not point autostart shim back to previous target'
    }
    if (([IO.File]::ReadAllText($currShim, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf3.currentTarget)) {
        throw 'Rollback did not update Launch-Current.cmd back to previous target'
    }

    # 4. DisableAutostart removes startup shim
    $out4 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -DisableAutostart -AutostartStartupDir $startupDir
    if (Test-Path -LiteralPath $shimPath) { throw 'DisableAutostart failed to remove startup shim' }

    # 5. Cold-start & single-instance lock verification on installed target
    $isolatedMutex = 'Local\FfAssistant-InstallTest-' + [guid]::NewGuid().ToString('N')
    $benchLauncher = Join-Path ([string]$mf3.currentTarget) 'scripts\Start-Windows-LiveManual.ps1'
    $holderLock = New-Object Threading.Mutex($true, $isolatedMutex)
    try {
        $dupProc = New-Object System.Diagnostics.ProcessStartInfo
        $dupProc.FileName = 'powershell.exe'
        $dupProc.Arguments = '-NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "' + $benchLauncher + '" -DesktopMode Demo'
        $dupProc.UseShellExecute = $false
        $dupProc.CreateNoWindow = $true
        $dupProc.EnvironmentVariables['FF_STARTUP_BENCH_EXIT'] = '1'
        $dupProc.EnvironmentVariables['FF_NO_GUI_PROMPTS'] = '1'
        $dupProc.EnvironmentVariables['FF_INSTANCE_MUTEX_NAME'] = $isolatedMutex
        $dupProc.EnvironmentVariables['LOCALAPPDATA'] = (Join-Path $tmpBase 'BenchLocalAppData')
        $dp = [System.Diagnostics.Process]::Start($dupProc)
        if (-not $dp.WaitForExit(15000)) {
            try { $dp.Kill() } catch {}
            throw 'Single-instance duplicate launch hung instead of exiting fail-closed'
        }
        if ($dp.ExitCode -eq 0) { throw 'Second instance unexpectedly succeeded while single-instance mutex was held.' }
    } finally {
        try { $holderLock.ReleaseMutex() } catch {}
        $holderLock.Dispose()
    }

    $benchTelPath = Join-Path $tmpBase 'startup-telemetry.json'
    $benchProc = New-Object System.Diagnostics.ProcessStartInfo
    $benchProc.FileName = 'powershell.exe'
    $benchProc.Arguments = '-NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "' + $benchLauncher + '" -DesktopMode Demo'
    $benchProc.UseShellExecute = $false
    $benchProc.CreateNoWindow = $true
    $benchProc.EnvironmentVariables['FF_STARTUP_TELEMETRY_PATH'] = $benchTelPath
    $benchProc.EnvironmentVariables['FF_STARTUP_BENCH_EXIT'] = '1'
    $benchProc.EnvironmentVariables['FF_NO_GUI_PROMPTS'] = '1'
    $benchProc.EnvironmentVariables['FF_INSTANCE_MUTEX_NAME'] = $isolatedMutex
    $benchProc.EnvironmentVariables['LOCALAPPDATA'] = (Join-Path $tmpBase 'BenchLocalAppData')
    $bp = [System.Diagnostics.Process]::Start($benchProc)
    if (-not $bp.WaitForExit(15000)) {
        try { $bp.Kill() } catch {}
        throw 'Startup benchmark timed out after 15s'
    }
    if ($bp.ExitCode -ne 0) { throw ('Startup benchmark failed exitCode=' + $bp.ExitCode) }
    if (-not (Test-Path -LiteralPath $benchTelPath)) { throw 'Missing startup-telemetry.json' }
    $tel = [IO.File]::ReadAllText($benchTelPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    # A single hosted runner sample is a smoke test. Strict p95 is checked by benchmark-p1-start -Enforce.
    $targets=@{time_to_ui_ms=1000;time_to_controls_ms=1200;time_to_worker_ms=2000}
    foreach($metric in $targets.Keys){
        if(!([double]$tel.$metric -gt 0)){throw "Missing startup timing $metric"}
        if([double]$tel.$metric -ge $targets[$metric]){
            Write-Warning "Performance target missed $metric=$($tel.$metric) ms, target <$($targets[$metric]) ms"
        }
    }
    if ([double]$tel.time_to_ui_ms -gt 5000) { throw ('time_to_ui_ms exceeded 5000ms SLA: ' + $tel.time_to_ui_ms) }
    if ([double]$tel.time_to_worker_ms -gt 7000) { throw ('time_to_worker_ms exceeded 7000ms SLA: ' + $tel.time_to_worker_ms) }

    $null = $out1, $out2, $out3, $out4, $verOut
    $global:LASTEXITCODE = 0
    Write-Output ('PASS: FF-136 Installer (0.8.3-p0.12), Live/TTS files, SHA-256 checksums/-Verify, v4 & user config preservation, fail-closed rollback, autostart, single-instance lock & startup smoke verified (time_to_ui_ms=' + $tel.time_to_ui_ms + ', time_to_worker_ms=' + $tel.time_to_worker_ms + ')')
} finally {
    if (Test-Path -LiteralPath $tmpBase) { Remove-Item -LiteralPath $tmpBase -Recurse -Force -ErrorAction SilentlyContinue }
}
$global:LASTEXITCODE = 0