#requires -Version 5.1
# Safe 1-click Fireflies Desktop launcher with --disable-features=CalculateNativeWinOcclusion (FF-011).
# ASCII-only source. Validates path safety, fixed drive, no reparse points, Authenticode signature,
# and Fireflies.ai publisher before launch. Never terminates an active Live Assist meeting.
[CmdletBinding()]
param(
    [switch]$EnsureOnly,
    [switch]$RestartIfIdle,
    [switch]$PassThruStatus
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'FirefliesLaunchProfile.ps1')
if (-not $EnsureOnly -or $RestartIfIdle) {
    # UI Automation is only needed to protect an existing recording before a restart.
    . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
}

function Test-FfSafeExePath {
    param([string]$Path, [string[]]$Roots)
    if ([string]::IsNullOrWhiteSpace($Path) -or
        $Path -notmatch '^[A-Z]:\\' -or
        [IO.Path]::GetFullPath($Path) -cne $Path -or
        [IO.Path]::GetFileName($Path) -cne 'Fireflies.exe' -or
        -not @($Roots | Where-Object { $Path.StartsWith(($_.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase) }).Count) {
        return $false
    }
    try {
        if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveType -ne 'Fixed') { return $false }
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
        for ($part = $Path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
            if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) { return $false }
        }
        return $true
    } catch { return $false }
}

function Get-FfVersionTuple {
    param([string]$FolderName, [string]$ExePath)
    if ($FolderName -match '^app-(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$') {
        $b = if ($matches[4]) { [int]$matches[4] } else { 0 }
        return [version]::new([int]$matches[1], [int]$matches[2], [int]$matches[3], $b)
    }
    try {
        $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($ExePath)
        return [version]::new([int]$v.FileMajorPart, [int]$v.FileMinorPart, [int]$v.FileBuildPart, [int]$v.FilePrivatePart)
    } catch {
        return [version]::new(0, 0, 0, 0)
    }
}

function Resolve-FfLatestTrustedImage {
    param($Rows, [string[]]$Roots)
    if ($Rows -and $Rows.Count -gt 0) {
        $path = Find-FfImage $Rows $Roots
        $info = Get-FfSignedImage $path
        if ($info.publisher -notmatch '^Fireflies\.ai\b') { throw 'untrusted_publisher' }
        return @{ path = $path; publisher = $info.publisher; version = $info.version; hash = $info.hash }
    }
    $candidates = New-Object 'System.Collections.Generic.List[object]'
    foreach ($root in $Roots) {
        if ([string]::IsNullOrWhiteSpace($root) -or -not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        if ([IO.Path]::GetFileName($root) -eq 'ai') {
            foreach ($verDir in @(Get-ChildItem -LiteralPath $root -Directory -Filter 'app-*' -ErrorAction SilentlyContinue)) {
                $p = Join-Path $verDir.FullName 'Fireflies.exe'
                if (-not (Test-FfSafeExePath -Path $p -Roots $Roots)) { continue }
                try {
                    $info = Get-FfSignedImage $p
                    if ($info.publisher -notmatch '^Fireflies\.ai\b') { continue }
                    [void]$candidates.Add(@{
                        path = $p
                        ver = (Get-FfVersionTuple -FolderName $verDir.Name -ExePath $p)
                        publisher = $info.publisher
                        version = $info.version
                        hash = $info.hash
                    })
                } catch { continue }
            }
        } else {
            $dir = if ([IO.Path]::GetFileName($root) -eq 'Fireflies') { $root } else { Join-Path $root 'Fireflies' }
            $p = Join-Path $dir 'Fireflies.exe'
            if (-not (Test-FfSafeExePath -Path $p -Roots $Roots)) { continue }
            try {
                $info = Get-FfSignedImage $p
                if ($info.publisher -notmatch '^Fireflies\.ai\b') { continue }
                [void]$candidates.Add(@{
                    path = $p
                    ver = (Get-FfVersionTuple -FolderName '' -ExePath $p)
                    publisher = $info.publisher
                    version = $info.version
                    hash = $info.hash
                })
            } catch { continue }
        }
    }
    if ($candidates.Count -eq 0) { throw 'image_not_found' }
    $sorted = @($candidates.ToArray() | Sort-Object -Property @{ Expression = { $_.ver }; Descending = $true })
    if ($sorted.Count -gt 1 -and $sorted[0].ver -eq $sorted[1].ver -and $sorted[0].path -cne $sorted[1].path) {
        throw 'ambiguous_image'
    }
    return $sorted[0]
}

function Get-FfRootProcessRow {
    param($Rows)
    $pidSet = @{}
    foreach ($r in $Rows) { $pidSet[[int]$r.ProcessId] = $true }
    $roots = @($Rows | Where-Object { -not $pidSet.ContainsKey([int]$_.ParentProcessId) } | Sort-Object CreationDate)
    if ($roots.Count -lt 1) { return $null }
    $detail = @(Get-FfSessionProcesses ([int]$roots[0].ProcessId))
    if ($detail.Count -ne 1) { return $null }
    return $detail[0]
}

function Start-FfProcessWithFlag {
    param($Picked, [ValidateSet('candidate','accessibility')][string]$Mode = 'candidate')
    $fresh = Get-FfSignedImage $Picked.path
    if ($fresh.hash -cne $Picked.hash) { throw 'image_changed' }
    $launchArgs = @($flag)
    if ($Mode -eq 'accessibility') { $launchArgs += $accessibilityFlag }
    $proc = Start-Process -FilePath $Picked.path -ArgumentList $launchArgs -WorkingDirectory ([IO.Path]::GetDirectoryName($Picked.path)) -PassThru
    try {
        Start-Sleep -Milliseconds 400
        if (-not (Test-FfInstance $proc $Picked.path $Mode $proc.Id)) {
            throw 'launch_unconfirmed'
        }
    } finally {
        if ($proc) { $proc.Dispose() }
    }
}

function Get-FfVersionStateNotice {
    param([string]$CurrentVersion, [string[]]$AllVersions = @())
    $out = @{ versionChanged = $false; previousVersion = '' }
    if ([string]::IsNullOrWhiteSpace($CurrentVersion)) { return $out }
    try {
        $dir = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
        $statePath = Join-Path $dir 'fireflies-version-state.json'
        $cleanCur = ($CurrentVersion -split '\s')[0].Trim()
        if ([IO.File]::Exists($statePath)) {
            $raw = [IO.File]::ReadAllText($statePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            if ($null -ne $raw -and $null -ne $raw.PSObject.Properties['lastVersion'] -and $raw.lastVersion) {
                $prev = [string]$raw.lastVersion
                if ($prev -cne $cleanCur) {
                    $out.versionChanged = $true
                    $out.previousVersion = $prev
                }
            }
        }
        if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        $payload = [ordered]@{ schemaVersion = 1; lastVersion = $cleanCur; observedVersions = @($AllVersions); checkedAtUtc = [DateTime]::UtcNow.ToString('o') }
        [IO.File]::WriteAllText($statePath, (ConvertTo-Json -InputObject $payload -Depth 3), [Text.UTF8Encoding]::new($false))
    } catch { }
    return $out
}

function Get-FfLightweightVersion {
    param([string]$FolderName, [string]$ExePath)
    try {
        $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($ExePath)
        if ($v -and ($v.FileMajorPart -gt 0 -or $v.FileMinorPart -gt 0 -or $v.FileBuildPart -gt 0)) {
            return ('{0}.{1}.{2}.{3}' -f $v.FileMajorPart, $v.FileMinorPart, $v.FileBuildPart, $v.FilePrivatePart)
        }
    } catch { }
    return (Get-FfVersionTuple -FolderName $FolderName -ExePath $ExePath).ToString()
}

function Invoke-FfEnsureWithFlag {
    param([switch]$EnsureOnly, [switch]$RestartIfIdle)
    Assert-FfUserSession
    $roots = @(Get-FfInstallRoots)
    $rows = @(Get-FfSessionProcesses)
    $accessibilityTrial = $EnsureOnly -and -not $RestartIfIdle -and $env:FF_DESKTOP_AX_TRIAL -eq '1'
    $restartMode = if ($env:FF_DESKTOP_AX_TRIAL -eq '1') { 'accessibility' } else { 'candidate' }
    if ($rows.Count -gt 0) {
        $runningPath = Find-FfImage $rows $roots
        $fastVer = Get-FfLightweightVersion -FolderName ([IO.Path]::GetFileName([IO.Path]::GetDirectoryName($runningPath))) -ExePath $runningPath
        $main = Get-FfRootProcessRow -Rows $rows
        if ($accessibilityTrial) {
            $confirmed = $null -ne $main -and (Test-FfMainArguments $main.CommandLine $runningPath 'accessibility')
            $status = if ($confirmed) { 'accessibility_confirmed' } else { 'accessibility_pending' }
            return @{ ok = $true; status = $status; version = $fastVer }
        }
        $verNotice = Get-FfVersionStateNotice -CurrentVersion $fastVer
        if ($null -ne $main -and (Test-FfMainArguments $main.CommandLine $runningPath $restartMode)) {
            return @{ ok = $true; status = 'already_flagged'; version = $fastVer; versionChanged = $verNotice.versionChanged; previousVersion = $verNotice.previousVersion }
        }
        if ($EnsureOnly -and -not $RestartIfIdle) {
            return @{ ok = $true; status = 'already_unflagged'; version = $fastVer; versionChanged = $verNotice.versionChanged; previousVersion = $verNotice.previousVersion }
        }
        $procIds = @($rows | ForEach-Object { [int]$_.ProcessId })
        $liveWins = @(Get-FfLiveAssistWindows -ProcessIds $procIds)
        if ($liveWins.Count -gt 0) {
            return @{ ok = $false; status = 'active_recording' }
        }
        $picked = Resolve-FfLatestTrustedImage -Rows $rows -Roots $roots
        # Re-check active UIA state before closing idle tray processes.
        foreach ($p in @(Get-Process -Id $procIds -ErrorAction SilentlyContinue)) {
            try { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { [void]$p.CloseMainWindow() } } catch {}
        }
        Start-Sleep -Milliseconds 1200
        $rem = @(Get-FfSessionProcesses)
        if ($rem.Count -gt 0) {
            $remIds = @($rem | ForEach-Object { [int]$_.ProcessId })
            if (@(Get-FfLiveAssistWindows -ProcessIds $remIds).Count -gt 0) {
                return @{ ok = $false; status = 'active_recording' }
            }
            foreach ($id in $remIds) {
                Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
            }
            $end = [DateTime]::UtcNow.AddSeconds(4)
            while ([DateTime]::UtcNow -lt $end) {
                if (@(Get-FfSessionProcesses).Count -eq 0) { break }
                Start-Sleep -Milliseconds 120
            }
            if (@(Get-FfSessionProcesses).Count -gt 0) { throw 'still_running' }
        }
        Start-FfProcessWithFlag -Picked $picked -Mode $restartMode
        return @{ ok = $true; status = 'restarted_with_flag'; version = $picked.version; publisher = $picked.publisher }
    }

    $picked = Resolve-FfLatestTrustedImage -Rows @() -Roots $roots
    if ($accessibilityTrial) {
        Start-FfProcessWithFlag -Picked $picked -Mode accessibility
        return @{ ok = $true; status = 'accessibility_confirmed'; version = $picked.version }
    }
    Start-FfProcessWithFlag -Picked $picked -Mode $restartMode
    return @{ ok = $true; status = 'launched_with_flag'; version = $picked.version; publisher = $picked.publisher }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        $res = Invoke-FfEnsureWithFlag -EnsureOnly:$EnsureOnly -RestartIfIdle:$RestartIfIdle
        if ($PassThruStatus) { return $res }
        if ($res.versionChanged) {
            Write-Output ('UWAGA (FF-070): wykryto aktualizacje Fireflies Desktop (' + [string]$res.previousVersion + ' -> ' + [string]$res.version + '). W razie zmian UI uruchom ci\test-fireflies-selectors.ps1 lub uzyj przycisku Copy w Fireflies.')
        }
        switch ([string]$res.status) {
            'accessibility_confirmed' { Write-Output 'Test UIA: potwierdzono uruchomienie Fireflies z flaga dostepnosci.' }
            'accessibility_pending' { Write-Output 'Test UIA: Fireflies juz dziala. Proba wymaga pelnego zamkniecia Fireflies po nagraniu i ponownego startu ze skrotu FF Assistant.' }
            'already_flagged' { Write-Output ('Fireflies juz dziala z flaga ' + $flag + ' (' + $res.version + ').') }
            'already_unflagged' { Write-Output ('UWAGA: Fireflies dziala bez flagi ' + $flag + '. Jesli nie wykrywa sesji, miedzy nagraniami zamknij Fireflies w zasobniku lub uruchom START-FIREFLIES-FF011.cmd.') }
            'launched_with_flag' { Write-Output ('Uruchomiono Fireflies ' + $res.version + ' (' + $res.publisher + ') z flaga ' + $flag + '.') }
            'restarted_with_flag' { Write-Output ('Zrestartowano Fireflies ' + $res.version + ' (' + $res.publisher + ') z flaga ' + $flag + '.') }
            'active_recording' {
                Write-Output 'Wykryto aktywne okno Live Assist - nie restartuje Fireflies podczas spotkania. Dokoncz nagranie i uruchom START-FIREFLIES-FF011.cmd ponownie.'
                exit 2
            }
        }
        if (-not $res.ok) { exit 1 }
    } catch {
        Write-Error ('Blad startu Fireflies FF-011: ' + [string]$_.Exception.Message)
        exit 1
    }
}
