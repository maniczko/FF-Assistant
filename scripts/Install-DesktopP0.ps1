#requires -Version 5.1
# FF-045 / FF-046 installer, non-destructive updater, SHA-256 manifest, rollback, and optional autostart.
[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\FfAssistant-P0'),
    [string]$ProfileRoot = (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'),
    [switch]$Update,
    [switch]$Rollback,
    [switch]$Autostart,
    [switch]$DisableAutostart,
    [string]$AutostartRegistryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
    [string]$AutostartStartupDir = ''
)

$ErrorActionPreference = 'Stop'
$autostartEntryName = 'FfAssistantP0'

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

if ($DisableAutostart -and -not $Update -and -not $Rollback -and -not $Autostart) {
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

if ($Rollback) {
    if (-not (Test-Path -LiteralPath $manifestPath)) { throw ('No install manifest found for rollback: ' + $manifestPath) }
    $mf = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $prev = [string]$mf.previousTarget
    $curr = [string]$mf.currentTarget
    if ([string]::IsNullOrWhiteSpace($prev) -or -not (Test-Path -LiteralPath $prev)) {
        throw 'No previous installed version available for rollback.'
    }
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
    $oldSum = Join-Path $prev 'INSTALL-CHECKSUMS.sha256'
    $mf.checksumCount = if ([IO.File]::Exists($oldSum)) { [IO.File]::ReadAllLines($oldSum).Length } else { 0 }
    $mf | Add-Member -NotePropertyName rolledBackAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
    if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
    [IO.File]::WriteAllText($manifestPath, ($mf | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
    $rbLauncher = if (Test-Path -LiteralPath (Join-Path $prev 'RUN-DESKTOP-ACCEPTANCE.cmd')) { Join-Path $prev 'RUN-DESKTOP-ACCEPTANCE.cmd' } else { Join-Path $prev 'RUN-DESKTOP-P0.cmd' }
    $null = Set-FfCurrentLauncherShim -ProfileRoot $ProfileRoot -MainLauncher $rbLauncher
    if ($Autostart -or ($null -ne $mf.autostartEnabled -and [bool]$mf.autostartEnabled)) {
        Set-FfAutostartState -Enable $true -RegPath $AutostartRegistryPath -StartupDir $AutostartStartupDir -LauncherCmd $rbLauncher
    }
    Write-Output ('Rolled back active FF Assistant P0 target to: ' + $prev)
    Write-Output 'User configuration (commands.json, widget-position.json) preserved.'
    return
}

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

$optionalEntries = @(
    'package.json', 'config', 'docs',
    'README-DESKTOP-P0.md', 'FF-P0-STAN-I-ODBIOR.md',
    'RUN-DESKTOP-ACCEPTANCE.cmd', 'RUN-DESKTOP-P0-OFFLINE.cmd', 'START-FIREFLIES-FF011.cmd',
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

$effectiveAutostart = if ($DisableAutostart) { $false } elseif ($Autostart) { $true } else { $wasAutostart }
if (-not [IO.Directory]::Exists($ProfileRoot)) { [void][IO.Directory]::CreateDirectory($ProfileRoot) }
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
if ($currentShim -and ($ProfileRoot.TrimEnd('\','/') -ieq $defaultProfileRoot.TrimEnd('\','/'))) {
    try {
        $desktopDir = [Environment]::GetFolderPath('Desktop')
        if ($desktopDir -and [IO.Directory]::Exists($desktopDir)) {
            $wsh = New-Object -ComObject WScript.Shell
            foreach ($lnkName in @('FF Assistant.lnk', 'FF.lnk')) {
                $lnkPath = Join-Path $desktopDir $lnkName
                if ([IO.File]::Exists($lnkPath)) {
                    $sc = $wsh.CreateShortcut($lnkPath)
                    $sc.TargetPath = $currentShim
                    $sc.WorkingDirectory = $target
                    if ($brandIcoFile -and [IO.File]::Exists($brandIcoFile)) { $sc.IconLocation = ($brandIcoFile + ',0') }
                    $sc.Save()
                }
            }
        }
    } catch {}
}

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