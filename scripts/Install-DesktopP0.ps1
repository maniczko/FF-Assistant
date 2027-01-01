#requires -Version 5.1
# FF-045 / FF-046 installer, non-destructive updater, SHA-256 manifest, rollback, and optional autostart.
[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\FfAssistant-P0'),
    [string]$ProfileRoot = (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'),
    [switch]$Update,
    [switch]$Rollback,
    [switch]$Verify,
    [switch]$Autostart,
    [switch]$DisableAutostart,
    [switch]$CreateShortcuts,
    [string]$AutostartRegistryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
    [string]$AutostartStartupDir = ''
)

$ErrorActionPreference = 'Stop'
$autostartEntryName = 'FfAssistantP0'

$script:RequiredLiveReleaseFiles = @(
    'apps\desktop-windows-test\FirefliesGPT.ps1',
    'apps\desktop-windows-test\LiveManualUi.ps1',
    'apps\desktop-windows-test\Commands.ps1',
    'integration\live-manual.mjs',
    'integration\capture\desktop-requests.mjs',
    'integration\live\manual-hint-service.mjs',
    'integration\live\auto-suggestions.mjs',
    'integration\live\live-controls.mjs',
    'integration\live\audio-output-selection.mjs',
    'integration\live\audio-output-store.mjs',
    'integration\live\audio-routing-guard.mjs',
    'integration\live\audio-ducking.mjs',
    'integration\live\audio-latency.mjs',
    'integration\live\openai-tts-client.mjs',
    'integration\live\audio-tts-service.mjs',
    'integration\live\audio-playback-gate.mjs',
    'modules\live-copilot\SHA256SUMS.txt',
    'modules\live-copilot\src\contracts.js',
    'modules\live-copilot\src\live.js',
    'modules\live-copilot\src\realtime-session.js',
    'modules\live-copilot\src\recovery-demo.js',
    'modules\live-copilot\src\transcript-buffer.js',
    'scripts\Start-LiveManual.ps1',
    'scripts\Start-Windows-LiveManual.ps1',
    'scripts\Get-FfAudioOutputs.ps1',
    'scripts\Invoke-FfAudioPlayer.ps1',
    'scripts\WpfAudioSettingsCard.ps1',
    'scripts\ExecutiveCommandTemplates.ps1',
    'scripts\FirefliesCaptureWorker.ps1',
    'scripts\FfProcessLifecycle.ps1',
    'scripts\Preflight-Windows.ps1',
    'config\acceptance-budget-2026-12-23.json',
    'config\coach-budget-2026-12-31.json',
    'config\live-budget-default.json'
)

function Assert-FfLiveFilesPresent {
    param([string]$RootDir, [string]$Label)
    foreach ($rel in $script:RequiredLiveReleaseFiles) {
        $full = Join-Path $RootDir $rel
        if (-not [IO.File]::Exists($full)) {
            throw ('Incomplete FF Assistant Live package (' + $Label + '). Missing required file: ' + $rel)
        }
    }
}

function Assert-FfNotV4PathOrBaseline {
    param([string]$InstallPath, [string]$ProfilePath, [string]$SourceRoot)
    $normInstall = try { [IO.Path]::GetFullPath($InstallPath).TrimEnd('\', '/') } catch { $InstallPath.TrimEnd('\', '/') }
    $normProfile = try { [IO.Path]::GetFullPath($ProfilePath).TrimEnd('\', '/') } catch { $ProfilePath.TrimEnd('\', '/') }
    if ((Split-Path -Leaf $normProfile) -ieq 'FirefliesGPT-v4' -or $normProfile -match '[\\/]FirefliesGPT-v4(?:[\\/]|$)') {
        throw ('Refusing to overwrite legacy FirefliesGPT-v4 configuration at: ' + $ProfilePath)
    }
    if ((Split-Path -Leaf $normInstall) -ieq 'FirefliesGPT-v4' -or $normInstall -match '[\\/]FirefliesGPT-v4(?:[\\/]|$)') {
        throw ('Refusing to install into legacy FirefliesGPT-v4 folder: ' + $InstallPath)
    }
    $baselinePath = Join-Path $SourceRoot 'docs\selected-baseline-sha256.json'
    if ([IO.File]::Exists($baselinePath) -and [IO.Directory]::Exists($normInstall)) {
        $baseline = [IO.File]::ReadAllText($baselinePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($prop in $baseline.PSObject.Properties) {
            $candFile = Join-Path $normInstall $prop.Name
            if ([IO.File]::Exists($candFile)) {
                $h = (Get-FileHash -LiteralPath $candFile -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($h -ceq ([string]$prop.Value).ToLowerInvariant()) {
                    throw ('Refusing to install over legacy FirefliesGPT-v4 baseline script: ' + $candFile)
                }
            }
        }
    }
}

function Assert-FfChecksumManifest {
    param([string]$TargetDir)
    $sumPath = Join-Path $TargetDir 'INSTALL-CHECKSUMS.sha256'
    if (-not [IO.File]::Exists($sumPath)) {
        throw ('Missing INSTALL-CHECKSUMS.sha256 at: ' + $sumPath)
    }
    Assert-FfLiveFilesPresent -RootDir $TargetDir -Label 'checksum verify'
    $fullTarget = ([IO.Path]::GetFullPath($TargetDir)).TrimEnd('\', '/') + '\'
    $lines = [IO.File]::ReadAllLines($sumPath, [Text.Encoding]::UTF8)
    $checked = 0
    foreach ($line in $lines) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line -notmatch '^([a-f0-9]{64})  (.+)$') {
            throw ('Invalid INSTALL-CHECKSUMS.sha256 entry: ' + $line)
        }
        $expectedHash = $Matches[1]
        $rel = $Matches[2].Replace('/', '\')
        if ($rel.StartsWith('\') -or $rel.Contains('..') -or $rel.Contains(':')) {
            throw ('Unsafe path in INSTALL-CHECKSUMS.sha256: ' + $Matches[2])
        }
        $candidate = [IO.Path]::GetFullPath((Join-Path $TargetDir $rel))
        if (-not $candidate.StartsWith($fullTarget, [StringComparison]::OrdinalIgnoreCase)) {
            throw ('Escaping path in INSTALL-CHECKSUMS.sha256: ' + $Matches[2])
        }
        if (-not [IO.File]::Exists($candidate)) {
            throw ('Missing installed file listed in INSTALL-CHECKSUMS.sha256: ' + $Matches[2])
        }
        $actual = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -cne $expectedHash) {
            throw ('Checksum mismatch for ' + $Matches[2])
        }
        $checked++
    }
    if ($checked -lt $script:RequiredLiveReleaseFiles.Count) {
        throw ('Incomplete INSTALL-CHECKSUMS.sha256 count: ' + $checked)
    }
    return $checked
}

function Stop-FfInstalledProcesses {
    param([string]$RootToMatch, [string]$ProfileDir)
    if ([string]::IsNullOrWhiteSpace($RootToMatch) -or -not [IO.Directory]::Exists($RootToMatch)) { return }
    $normRoot = ([IO.Path]::GetFullPath($RootToMatch)).TrimEnd('\', '/')
    $defaultProfile = (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0').TrimEnd('\', '/')
    if (([IO.Path]::GetFullPath($ProfileDir)).TrimEnd('\', '/') -ieq $defaultProfile) {
        try {
            $ev = $null
            if ([Threading.EventWaitHandle]::TryOpenExisting('Local\FfAssistant-P0-Shutdown', [ref]$ev)) {
                [void]$ev.Set()
                $ev.Dispose()
            }
        } catch {}
    }
    $normProfile = try { ([IO.Path]::GetFullPath($ProfileDir)).TrimEnd('\', '/') } catch { $ProfileDir.TrimEnd('\', '/') }
    $stoppedIds = New-Object 'System.Collections.Generic.List[int]'
    try {
        $procs = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='node.exe' OR Name='msedgewebview2.exe'" -ErrorAction Stop | Where-Object {
            $_.ProcessId -ne $PID -and $_.CommandLine -and (
                $_.CommandLine.IndexOf($normRoot, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
                ($_.Name -ieq 'msedgewebview2.exe' -and $normProfile -and $_.CommandLine.IndexOf($normProfile, [StringComparison]::OrdinalIgnoreCase) -ge 0)
            )
        })
        foreach ($p in $procs) {
            $pidInt = [int]$p.ProcessId
            [void]$stoppedIds.Add($pidInt)
            try { Stop-Process -Id $pidInt -Force -ErrorAction SilentlyContinue } catch {}
        }
    } catch {}
    if ($stoppedIds.Count -gt 0) {
        $waitDeadline = [DateTime]::UtcNow.AddMilliseconds(2500)
        while ([DateTime]::UtcNow -lt $waitDeadline) {
            $stillAlive = @($stoppedIds | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
            if ($stillAlive.Count -eq 0) { break }
            Start-Sleep -Milliseconds 100
        }
    }
}

function Update-FfDesktopShortcuts {
    param(
        [string]$ProfileDir,
        [string]$TargetDir,
        [string]$CurrentShim,
        [string]$IconFile = '',
        [bool]$CreateNew = $false
    )
    if (-not $CurrentShim -or [string]::IsNullOrWhiteSpace($ProfileDir)) { return }
    $defaultProfileRoot = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
    if ($ProfileDir.TrimEnd('\', '/') -ine $defaultProfileRoot.TrimEnd('\', '/')) { return }
    try {
        $wsh = New-Object -ComObject WScript.Shell
        $dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))
        foreach ($d in $dirs) {
            if (-not $d -or -not [IO.Directory]::Exists($d)) { continue }
            foreach ($lnkName in @('FF Assistant.lnk', 'FF.lnk')) {
                $lnkPath = Join-Path $d $lnkName
                $shouldWrite = ([IO.File]::Exists($lnkPath)) -or ($CreateNew -and $lnkName -ceq 'FF Assistant.lnk')
                if ($shouldWrite) {
                    $sc = $wsh.CreateShortcut($lnkPath)
                    $sc.TargetPath = $CurrentShim
                    $sc.WorkingDirectory = $TargetDir
                    if ($IconFile -and [IO.File]::Exists($IconFile)) { $sc.IconLocation = ($IconFile + ',0') }
                    $sc.Save()
                }
            }
        }
    } catch {}
}

function Remove-FfOldBackupDirs {
    param([string]$RootDir, [string]$KeepPath = '', [int]$MaxExtraBackups = 1)
    if ([string]::IsNullOrWhiteSpace($RootDir) -or -not [IO.Directory]::Exists($RootDir)) { return }
    try {
        $baks = @(Get-ChildItem -LiteralPath $RootDir -Directory -Filter '*.bak-*' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
        $keptExtra = 0
        foreach ($b in $baks) {
            if ($KeepPath -and $b.FullName.TrimEnd('\', '/') -ieq $KeepPath.TrimEnd('\', '/')) { continue }
            if ($keptExtra -lt $MaxExtraBackups) {
                $keptExtra++
                continue
            }
            try { Remove-Item -LiteralPath $b.FullName -Recurse -Force -ErrorAction SilentlyContinue } catch {}
        }
    } catch {}
}

function Set-FfCurrentLauncherShim {
    param([string]$ProfileRoot, [string]$MainLauncher)
    if ([string]::IsNullOrWhiteSpace($ProfileRoot) -or [string]::IsNullOrWhiteSpace($MainLauncher)) { return '' }
    if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
    $currentShim = Join-Path $ProfileRoot 'Launch-Current.cmd'
    $body = "@echo off`r`nchcp 65001 >nul`r`ncall `"$MainLauncher`" %*`r`n"
    [IO.File]::WriteAllText($currentShim, $body, [Text.UTF8Encoding]::new($false))
    return $currentShim
}

function Set-FfAutostartState {
    param([bool]$Enable, [string]$RegPath, [string]$StartupDir, [string]$LauncherCmd)
    if (-not [string]::IsNullOrWhiteSpace($StartupDir)) {
        $shim = Join-Path $StartupDir ($autostartEntryName + '.cmd')
        if ($Enable) {
            if (-not [IO.File]::Exists($LauncherCmd)) { throw ('Missing launcher for autostart: ' + $LauncherCmd) }
            if (-not [IO.Directory]::Exists($StartupDir)) { [void][IO.Directory]::CreateDirectory($StartupDir) }
            $shimBody = "@echo off`r`nchcp 65001 >nul`r`nstart `"`" /b cmd.exe /c `"$LauncherCmd`"`r`n"
            [IO.File]::WriteAllText($shim, $shimBody, [Text.UTF8Encoding]::new($false))
            Write-Output ('Autostart startup shim written: ' + $shim + ' -> ' + $LauncherCmd)
        } else {
            if (Test-Path -LiteralPath $shim) {
                Remove-Item -LiteralPath $shim -Force -ErrorAction Stop
                Write-Output ('Autostart startup shim removed: ' + $shim)
            }
        }
        return
    }
    if ($Enable) {
        if (-not [IO.File]::Exists($LauncherCmd)) { throw ('Missing launcher for autostart: ' + $LauncherCmd) }
        if (-not (Test-Path -LiteralPath $RegPath)) { $null = New-Item -Path $RegPath -Force }
        $cmdLine = 'cmd.exe /c "' + $LauncherCmd + '"'
        $null = New-ItemProperty -Path $RegPath -Name $autostartEntryName -Value $cmdLine -PropertyType String -Force
        Write-Output ('Autostart enabled: ' + $autostartEntryName + ' -> ' + $LauncherCmd)
    } else {
        if (Test-Path -LiteralPath $RegPath) {
            $existing = Get-ItemProperty -Path $RegPath -Name $autostartEntryName -ErrorAction SilentlyContinue
            if ($null -ne $existing) {
                Remove-ItemProperty -Path $RegPath -Name $autostartEntryName -ErrorAction Stop
                Write-Output ('Autostart disabled: ' + $autostartEntryName)
            }
        }
    }
}

$source = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $ProfileRoot 'INSTALL-MANIFEST.json'

if ($DisableAutostart -and -not $Update -and -not $Rollback -and -not $Autostart -and -not $Verify) {
    Set-FfAutostartState -Enable $false -RegPath $AutostartRegistryPath -StartupDir $AutostartStartupDir -LauncherCmd ''
    if (Test-Path -LiteralPath $manifestPath) {
        try {
            $mfDis = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            $mfDis | Add-Member -NotePropertyName autostartEnabled -NotePropertyValue $false -Force
            [IO.File]::WriteAllText($manifestPath, ($mfDis | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
        } catch {}
    }
    return
}

if ($Verify) {
    if (-not (Test-Path -LiteralPath $manifestPath)) { throw ('No install manifest found to verify: ' + $manifestPath) }
    $mfVer = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $verTarget = [string]$mfVer.currentTarget
    if ([string]::IsNullOrWhiteSpace($verTarget) -or -not (Test-Path -LiteralPath $verTarget)) {
        throw ('Installed currentTarget does not exist: ' + $verTarget)
    }
    $verifiedCount = Assert-FfChecksumManifest -TargetDir $verTarget
    Write-Output ('Checksums verified: ' + $verifiedCount + ' files OK at ' + $verTarget)
    return
}

if ($Rollback) {
    if (-not (Test-Path -LiteralPath $manifestPath)) { throw ('No install manifest found for rollback: ' + $manifestPath) }
    $mf = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $prev = [string]$mf.previousTarget
    $curr = [string]$mf.currentTarget
    if ([string]::IsNullOrWhiteSpace($prev) -or -not (Test-Path -LiteralPath $prev)) {
        throw 'No previous installed version available for rollback.'
    }
    # Fail closed before switching back if the rollback target is incomplete or modified.
    $verifiedRbCount = Assert-FfChecksumManifest -TargetDir $prev
    Stop-FfInstalledProcesses -RootToMatch $curr -ProfileDir $ProfileRoot
    $mf.currentTarget = $prev
    $mf.previousTarget = $curr
    # A previous installation may predate full SHA stamps. Never keep the outgoing SHA.
    $stamp = Join-Path $prev 'BUILD-SHA.txt'
    $oldSha = if ([IO.File]::Exists($stamp)) { [IO.File]::ReadAllText($stamp).Trim() } else { '' }
    if ($oldSha -notmatch '^[a-f0-9]{40}$') { $oldSha = '' }
    $mf | Add-Member -NotePropertyName fullSha -NotePropertyValue $oldSha -Force
    $mf.commit = if ($oldSha) { $oldSha.Substring(0,8) } else { 'unknown' }
    $oldBuild = Join-Path $prev 'BUILD.json'
    if ([IO.File]::Exists($oldBuild)) { $mf.version = ([IO.File]::ReadAllText($oldBuild) | ConvertFrom-Json).version }
    $mf.checksumCount = $verifiedRbCount
    $mf | Add-Member -NotePropertyName rolledBackAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
    if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
    [IO.File]::WriteAllText($manifestPath, ($mf | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
    $rbLauncher = if (Test-Path -LiteralPath (Join-Path $prev 'RUN-DESKTOP-ACCEPTANCE.cmd')) { Join-Path $prev 'RUN-DESKTOP-ACCEPTANCE.cmd' } else { Join-Path $prev 'RUN-DESKTOP-P0.cmd' }
    $rbShim = Set-FfCurrentLauncherShim -ProfileRoot $ProfileRoot -MainLauncher $rbLauncher
    $rbIcon = Join-Path $ProfileRoot 'ff-assistant.ico'
    Update-FfDesktopShortcuts -ProfileDir $ProfileRoot -TargetDir $prev -CurrentShim $rbShim -IconFile $(if ([IO.File]::Exists($rbIcon)) { $rbIcon } else { '' }) -CreateNew $false
    if ($Autostart -or ($null -ne $mf.autostartEnabled -and [bool]$mf.autostartEnabled)) {
        Set-FfAutostartState -Enable $true -RegPath $AutostartRegistryPath -StartupDir $AutostartStartupDir -LauncherCmd $rbLauncher
    }
    Write-Output ('Rolled back active FF Assistant P0 target to: ' + $prev + ' (' + $verifiedRbCount + ' checksums verified)')
    Write-Output 'User configuration (commands.json, widget-position.json) preserved.'
    return
}

Assert-FfNotV4PathOrBaseline -InstallPath $InstallRoot -ProfilePath $ProfileRoot -SourceRoot $source

$buildPath = Join-Path $source 'BUILD.json'
if (-not (Test-Path -LiteralPath $buildPath)) { throw 'Missing BUILD.json in package source.' }
$build = [IO.File]::ReadAllText($buildPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ([string]$build.version -notmatch '^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$') {
    throw ('Invalid FF Assistant P0 build version in BUILD.json: ' + [string]$build.version)
}

$fullSha = ''
$commitTag = ''
if ([string]$build.commit -match '^[a-f0-9]{40}$') {
    $fullSha = [string]$build.commit
    $commitTag = ([string]$build.commit).Substring(0, 8)
} else {
    try {
        if (Test-Path -LiteralPath (Join-Path $source '.git')) {
            $gitOut = & git -C $source rev-parse --short=8 HEAD 2>$null
            if ($LASTEXITCODE -eq 0 -and ([string]$gitOut).Trim() -match '^[a-f0-9]{7,12}$') {
                $commitTag = ([string]$gitOut).Trim()
                $sha = [string](& git -C $source rev-parse --verify HEAD 2>$null)
                $delta = & git --no-optional-locks -C $source status --porcelain '--untracked-files=normal' 2>$null
                if ($sha -match '^[a-f0-9]{40}$' -and $LASTEXITCODE -eq 0 -and -not $delta) { $fullSha = $sha }
            }
        }
    } catch {}
    if (-not $commitTag) { $commitTag = 'local' }
}

$requiredEntries = @('BUILD.json', 'RUN-DESKTOP-P0.cmd', 'apps', 'integration', 'modules', 'scripts')
foreach ($req in $requiredEntries) {
    if (-not (Test-Path -LiteralPath (Join-Path $source $req))) {
        throw ('Incomplete FF Assistant package. Missing required item: ' + $req)
    }
}
Assert-FfLiveFilesPresent -RootDir $source -Label 'package source'

$optionalEntries = @(
    'package.json', 'config', 'docs',
    'README-DESKTOP-P0.md', 'FF-P0-STAN-I-ODBIOR.md',
    'RUN-PRIVATE-P0.cmd', 'RUN-P0-SOAK.cmd', 'RUN-ACCEPTANCE-OFFLINE.cmd',
    'RUN-DESKTOP-ACCEPTANCE.cmd', 'RUN-DESKTOP-P0-OFFLINE.cmd', 'START-FIREFLIES-FF011.cmd',
    'RUN-LIVE-DEMO.cmd', 'RUN-WINDOWS-LIVE-OPTIN.cmd',
    'RUN-WINDOWS-LIVE-DEMO.cmd', 'RUN-WINDOWS-PREFLIGHT.cmd',
    'DIAGNOSTYKA-ODCZYT-P0.cmd', 'DIAGNOSTYKA-FIREFLIES-P0.cmd',
    'URUCHOM-AUTO-DIAG-FF011.cmd', 'PROFIL-FIREFLIES.cmd', 'ZBIERZ-WYNIKI-WINDOWS.cmd'
)
$itemsToCopy = @($requiredEntries)
foreach ($opt in $optionalEntries) {
    if (Test-Path -LiteralPath (Join-Path $source $opt)) { $itemsToCopy += $opt }
}

$target = Join-Path $InstallRoot ($build.version + '-' + $commitTag)
$previousTarget = ''
$wasAutostart = $false
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $oldMf = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($oldMf.currentTarget -and [string]$oldMf.currentTarget -ne $target -and (Test-Path -LiteralPath ([string]$oldMf.currentTarget))) {
            $previousTarget = [string]$oldMf.currentTarget
        }
        if ($null -ne $oldMf.autostartEnabled) { $wasAutostart = [bool]$oldMf.autostartEnabled }
    } catch {}
}

if (Test-Path -LiteralPath $target) {
    if (-not $Update) {
        throw ('This build is already installed: ' + $target + '. Re-run with -Update to refresh files without overwriting user config.')
    }
    Stop-FfInstalledProcesses -RootToMatch $target -ProfileDir $ProfileRoot
    $backupDir = Join-Path $InstallRoot ($build.version + '-' + $commitTag + '.bak-' + [DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))
    Move-Item -LiteralPath $target -Destination $backupDir -Force
    $previousTarget = $backupDir
}

$null = New-Item -ItemType Directory -Path $target -Force
foreach ($entry in $itemsToCopy) {
    Copy-Item -LiteralPath (Join-Path $source $entry) -Destination $target -Recurse -Force
}

if ($fullSha) {
    [IO.File]::WriteAllText((Join-Path $target 'BUILD-SHA.txt'), $fullSha, [Text.Encoding]::ASCII)
}
$sumLines = New-Object 'System.Collections.Generic.List[string]'
$installedFiles = Get-ChildItem -LiteralPath $target -Recurse -File | Sort-Object FullName
foreach ($f in $installedFiles) {
    $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $rel = $f.FullName.Substring($target.Length).TrimStart('\', '/').Replace('\', '/')
    [void]$sumLines.Add(($hash + '  ' + $rel))
}
[IO.File]::WriteAllLines((Join-Path $target 'INSTALL-CHECKSUMS.sha256'), $sumLines.ToArray(), [Text.UTF8Encoding]::new($false))
$null = Assert-FfChecksumManifest -TargetDir $target

$installedPreflight = Join-Path $target 'scripts\Preflight-Windows.ps1'
if ([IO.File]::Exists($installedPreflight)) {
    $pfCache = Join-Path ([IO.Path]::GetTempPath()) ('ff-pf-verify-' + [guid]::NewGuid().ToString('N') + '.json')
    $pfOk = $false
    try {
        $pfRaw = (& $installedPreflight -Fast -CachePath $pfCache) | Out-String
        $pfOut = $pfRaw | ConvertFrom-Json -ErrorAction Stop
        $pfOk = ($null -ne $pfOut -and [string]$pfOut.check -ceq 'ff_windows_offline_preflight' -and $pfOut.ready -eq $true -and [int]$pfOut.parseErrors -eq 0)
    } catch { $pfOk = $false }
    try { if ([IO.File]::Exists($pfCache)) { [IO.File]::Delete($pfCache) } } catch {}
    if (-not $pfOk) {
        try { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue } catch {}
        if ($Update -and $previousTarget -and $previousTarget -like '*.bak-*' -and [IO.Directory]::Exists($previousTarget)) {
            try { Move-Item -LiteralPath $previousTarget -Destination $target -Force } catch {}
        }
        throw 'Installed package failed post-copy preflight verification; rolled back automatically.'
    }
}

$effectiveAutostart = if ($DisableAutostart) { $false } elseif ($Autostart) { $true } else { $wasAutostart }
if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
$defaultBudgetSrc = Join-Path $target 'config\live-budget-default.json'
$userBudgetDest = Join-Path $ProfileRoot 'live-budget.json'
if ([IO.File]::Exists($defaultBudgetSrc) -and -not [IO.File]::Exists($userBudgetDest)) {
    try { Copy-Item -LiteralPath $defaultBudgetSrc -Destination $userBudgetDest -Force } catch {}
}
$defaultCoachBudgetSrc = Join-Path $target 'config\coach-budget-2026-12-31.json'
$userCoachBudgetDest = Join-Path $ProfileRoot 'coach-budget.json'
if ([IO.File]::Exists($defaultCoachBudgetSrc)) {
    $seedCoachBudget = -not [IO.File]::Exists($userCoachBudgetDest)
    if (-not $seedCoachBudget) {
        try {
            $curCoach = [IO.File]::ReadAllText($userCoachBudgetDest, [Text.Encoding]::UTF8) | ConvertFrom-Json
            $vu = [string]$curCoach.validUntil
            if ($vu -notmatch '^\d{4}-\d{2}-\d{2}$' -or $vu -lt [DateTime]::UtcNow.ToString('yyyy-MM-dd')) { $seedCoachBudget = $true }
        } catch { $seedCoachBudget = $true }
    }
    if ($seedCoachBudget) {
        try { Copy-Item -LiteralPath $defaultCoachBudgetSrc -Destination $userCoachBudgetDest -Force } catch {}
    }
}
$newMf = [ordered]@{
    version = [string]$build.version
    commit = $commitTag
    fullSha = $fullSha
    currentTarget = $target
    previousTarget = $previousTarget
    profileRoot = $ProfileRoot
    autostartEnabled = $effectiveAutostart
    installedAt = [DateTime]::UtcNow.ToString('o')
    checksumCount = $sumLines.Count
}
[IO.File]::WriteAllText($manifestPath, ($newMf | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))

$mainLauncher = if (Test-Path -LiteralPath (Join-Path $target 'RUN-DESKTOP-ACCEPTANCE.cmd')) {
    Join-Path $target 'RUN-DESKTOP-ACCEPTANCE.cmd'
} else {
    Join-Path $target 'RUN-DESKTOP-P0.cmd'
}
$currentShim = Set-FfCurrentLauncherShim -ProfileRoot $ProfileRoot -MainLauncher $mainLauncher

$defaultProfileRoot = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
$brandIcoFile = ''
try {
    $b64Path = Join-Path $target 'apps\desktop-windows-test\brand\ff-assistant.ico.b64'
    if ([IO.File]::Exists($b64Path)) {
        if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
        $icoDest = Join-Path $ProfileRoot 'ff-assistant.ico'
        $icoBytes = [Convert]::FromBase64String([IO.File]::ReadAllText($b64Path))
        [IO.File]::WriteAllBytes($icoDest, $icoBytes)
        $brandIcoFile = $icoDest
    }
} catch {}
Update-FfDesktopShortcuts -ProfileDir $ProfileRoot -TargetDir $target -CurrentShim $currentShim -IconFile $brandIcoFile -CreateNew ([bool]$CreateShortcuts)
Remove-FfOldBackupDirs -RootDir $InstallRoot -KeepPath $previousTarget -MaxExtraBackups 1

if ($effectiveAutostart) {
    Set-FfAutostartState -Enable $true -RegPath $AutostartRegistryPath -StartupDir $AutostartStartupDir -LauncherCmd $mainLauncher
} elseif ($DisableAutostart) {
    Set-FfAutostartState -Enable $false -RegPath $AutostartRegistryPath -StartupDir $AutostartStartupDir -LauncherCmd ''
}

Write-Output ('FF Assistant P0 installed: ' + $target)
Write-Output ('Checksums recorded: ' + $sumLines.Count + ' files -> INSTALL-CHECKSUMS.sha256')
Write-Output ('User config preserved at: ' + $ProfileRoot + ' (commands.json / v4 untouched)')
Write-Output ('Launcher: ' + $mainLauncher)
if ($currentShim) { Write-Output ('Current shim: ' + $currentShim) }