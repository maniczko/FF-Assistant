#requires -Version 5.1
# FF-070: Fireflies Desktop version upgrade detector, UIA selector contract validator,
# and controlled manual-copy fallback reporter (ASCII-only source, zero secrets or transcript text).
[CmdletBinding()]
param(
    [switch]$OfflineOnly,
    [switch]$UpdateBaseline,
    [string]$StatePath = (Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'fireflies-version-state.json'),
    [string[]]$Roots = @(),
    [switch]$PassThru
)

$ErrorActionPreference = 'Stop'

function Get-FfInstalledAppVersions {
    param([string[]]$SearchRoots = @())
    if (-not $SearchRoots -or $SearchRoots.Count -eq 0) {
        $roots = New-Object 'System.Collections.Generic.List[string]'
        $local = [Environment]::GetFolderPath('LocalApplicationData')
        if ($local) {
            [void]$roots.Add((Join-Path $local 'ai'))
            [void]$roots.Add((Join-Path $local 'Fireflies'))
            [void]$roots.Add((Join-Path $local 'Programs\Fireflies'))
        }
        foreach ($pfFolder in @('ProgramFiles', 'ProgramFilesX86')) {
            $pf = [Environment]::GetFolderPath($pfFolder)
            if ($pf) { [void]$roots.Add((Join-Path $pf 'Fireflies')) }
        }
        $SearchRoots = @($roots.ToArray())
    }
    $found = New-Object 'System.Collections.Generic.List[object]'
    $seenPaths = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($root in $SearchRoots) {
        if ([string]::IsNullOrWhiteSpace($root) -or -not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $appDirs = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'app-*' -ErrorAction SilentlyContinue)
        foreach ($dir in $appDirs) {
            $exe = Join-Path $dir.FullName 'Fireflies.exe'
            if (-not (Test-Path -LiteralPath $exe -PathType Leaf) -or -not $seenPaths.Add($exe)) { continue }
            $verStr = $dir.Name -replace '^app-', ''
            $verObj = [version]'0.0.0.0'
            if ($verStr -match '^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$') {
                $b = if ($matches[4]) { [int]$matches[4] } else { 0 }
                $verObj = [version]::new([int]$matches[1], [int]$matches[2], [int]$matches[3], $b)
            }
            [void]$found.Add([pscustomobject]@{
                version = $verStr
                parsedVersion = $verObj
                folder = $dir.Name
                path = $exe
            })
        }
        $rootExe = Join-Path $root 'Fireflies.exe'
        if ((Test-Path -LiteralPath $rootExe -PathType Leaf) -and $seenPaths.Add($rootExe)) {
            $verStr = '0.0.0'
            $verObj = [version]::new(0,0,0,0)
            try {
                $vi = [Diagnostics.FileVersionInfo]::GetVersionInfo($rootExe)
                $rawVer = if ($vi.FileVersion) { "$($vi.FileMajorPart).$($vi.FileMinorPart).$($vi.FileBuildPart)" } else { '0.0.0' }
                $verStr = $rawVer
                $verObj = [version]::new([int]$vi.FileMajorPart, [int]$vi.FileMinorPart, [int]$vi.FileBuildPart, [int]$vi.FilePrivatePart)
            } catch {}
            [void]$found.Add([pscustomobject]@{
                version = $verStr
                parsedVersion = $verObj
                folder = [IO.Path]::GetFileName($root)
                path = $rootExe
            })
        }
    }
    $sorted = @($found.ToArray() | Sort-Object -Property parsedVersion -Descending)
    return [pscustomobject]@{
        count = $sorted.Count
        versions = @($sorted | ForEach-Object { [string]$_.version })
        latestVersion = $(if ($sorted.Count -gt 0) { [string]$sorted[0].version } else { '' })
        entries = $sorted
    }
}

function Compare-FfFirefliesVersionState {
    param(
        [Parameter(Mandatory=$true)][string]$StatePath,
        [string]$CurrentVersion = '',
        [string[]]$AllVersions = @(),
        [bool]$CommitUpdate = $false
    )
    $previousVersion = ''
    $hadState = $false
    if (-not [string]::IsNullOrWhiteSpace($StatePath) -and [IO.File]::Exists($StatePath)) {
        try {
            $raw = [IO.File]::ReadAllText($StatePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            if ($null -ne $raw -and $null -ne $raw.PSObject.Properties['lastVersion']) {
                $previousVersion = [string]$raw.lastVersion
                $hadState = [bool](-not [string]::IsNullOrWhiteSpace($previousVersion))
            }
        } catch {}
    }
    $versionChanged = [bool]($hadState -and $CurrentVersion -and $previousVersion -cne $CurrentVersion)
    if ($CommitUpdate -and -not [string]::IsNullOrWhiteSpace($StatePath) -and $CurrentVersion) {
        $dir = [IO.Path]::GetDirectoryName($StatePath)
        if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        $payload = [ordered]@{
            schemaVersion = 1
            lastVersion = $CurrentVersion
            observedVersions = @($AllVersions)
            checkedAtUtc = [DateTime]::UtcNow.ToString('o')
        }
        [IO.File]::WriteAllText($StatePath, (ConvertTo-Json -InputObject $payload -Depth 3), [Text.UTF8Encoding]::new($false))
    }
    return [pscustomobject]@{
        hadState = $hadState
        previousVersion = $previousVersion
        currentVersion = $CurrentVersion
        versionChanged = $versionChanged
        observedVersions = @($AllVersions)
    }
}

# Validate required UIA surface controls against known Fireflies Desktop 2.0.9 / 2.0.10 / 2.0.11
# and broken/drifted UI snapshots. Never returns raw speech text; fails closed with manual fallback code.
function Test-FfSelectorSnapshot {
    param([Parameter(Mandatory=$true)]$Snapshot)
    $missing = New-Object 'System.Collections.Generic.List[string]'
    $controls = $Snapshot.controls
    if ($null -eq $controls) {
        return [pscustomobject]@{
            ok = $false
            contractStatus = 'selector_contract_broken'
            code = 'capture_unavailable'
            missingSelectors = @('controls')
            recommendedAction = 'use_manual_copy_fallback'
        }
    }
    $windowCount = if ($null -ne $Snapshot.windowCount) { [int]$Snapshot.windowCount } else { 1 }
    if ($windowCount -ne 1) {
        return [pscustomobject]@{
            ok = $false
            contractStatus = 'selector_contract_broken'
            code = $(if ($windowCount -eq 0) { 'no_active_recording' } else { 'multiple_windows' })
            missingSelectors = @('Live Assist')
            recommendedAction = 'use_manual_copy_fallback'
        }
    }
    $stopCount = [int]($controls.stopRecordingCount) + $(if ($null -ne $controls.PSObject.Properties['recordingBtnCount']) { [int]$controls.recordingBtnCount } else { 0 })
    if ($stopCount -ne 1) {
        [void]$missing.Add('Stop recording')
        return [pscustomobject]@{
            ok = $false
            contractStatus = 'selector_contract_broken'
            code = $(if ($stopCount -gt 1) { 'multiple_controls' } else { 'no_stop_button' })
            missingSelectors = @($missing.ToArray())
            recommendedAction = 'use_manual_copy_fallback'
        }
    }
    $panel = [string]$Snapshot.panelState
    if ($panel -eq 'collapsed') {
        $hasSidebarToggle = ($null -ne $controls.PSObject.Properties['showSidebarCount'] -and [int]$controls.showSidebarCount -eq 1)
        if (-not $hasSidebarToggle) {
            if ([int]$controls.notesCount -ne 1) { [void]$missing.Add('Notes') }
            if ([int]$controls.minimizeCount -lt 0) { [void]$missing.Add('Minimize') }
            $canWake = [bool]($Snapshot.hasHoverWakeTarget -or ([int]$controls.notesToggleCapable -eq 1))
            if (-not $canWake) { [void]$missing.Add('HoverWake/NotesToggle') }
        }
    } elseif ($panel -eq 'expanded') {
        $compactLive = [bool]($null -ne $Snapshot.PSObject.Properties['compactNoTabs'] -and $Snapshot.compactNoTabs)
        if (-not $compactLive -and [int]$controls.transcriptCount -ne 1) { [void]$missing.Add('Transcript') }
        if ([string]$Snapshot.tabState -eq 'transcript') {
            if ([int]$controls.searchCount -ne 1) { [void]$missing.Add('Search') }
            if ([int]$controls.copyCount -ne 1) { [void]$missing.Add('Copy') }
            if (-not ([bool]$Snapshot.hasScrollContainer -or [bool]$Snapshot.hasClassicRows)) {
                [void]$missing.Add('TranscriptListContainer')
            }
        }
    } else {
        [void]$missing.Add('panelState')
    }

    if ($missing.Count -gt 0) {
        return [pscustomobject]@{
            ok = $false
            contractStatus = 'selector_contract_broken'
            code = 'source_unconfirmed'
            missingSelectors = @($missing.ToArray())
            recommendedAction = 'use_manual_copy_fallback'
        }
    }
    return [pscustomobject]@{
        ok = $true
        contractStatus = 'ok'
        code = $null
        missingSelectors = @()
        recommendedAction = 'uia_supported'
    }
}

function Invoke-FfSelectorHealthCheck {
    param(
        [switch]$OfflineOnly,
        [switch]$UpdateBaseline,
        [string]$StatePath = '',
        [string[]]$Roots = @()
    )
    $versions = Get-FfInstalledAppVersions -SearchRoots $Roots
    $state = Compare-FfFirefliesVersionState -StatePath $StatePath -CurrentVersion $versions.latestVersion -AllVersions $versions.versions -CommitUpdate:$UpdateBaseline

    # Canonical compatibility matrix for observed Fireflies Desktop versions (2.0.9, 2.0.10, 2.0.11) + negative drift case.
    $matrix = @(
        [pscustomobject]@{
            name = 'ff-2.0.9-expanded-v1'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $true; hasScrollContainer = $false; hasHoverWakeTarget = $true
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 1; notesToggleCapable = 1; minimizeCount = 1 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.0.10-split-tokens'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $false; hasScrollContainer = $true; hasHoverWakeTarget = $true
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 1; notesToggleCapable = 1; minimizeCount = 1 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.0.11-collapsed-offscreen'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'collapsed'; tabState = 'none'; hasClassicRows = $false; hasScrollContainer = $false; hasHoverWakeTarget = $true
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 0; searchCount = 0; copyCount = 0; notesCount = 1; notesToggleCapable = 1; minimizeCount = 0 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.0.13-main-embedded'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $false; hasScrollContainer = $true; hasHoverWakeTarget = $false
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 0; notesToggleCapable = 0; minimizeCount = 0 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.0.13-main-compact'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; compactNoTabs = $true; hasClassicRows = $false; hasScrollContainer = $true; hasHoverWakeTarget = $false
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 0; searchCount = 1; copyCount = 1; notesCount = 0; notesToggleCapable = 0; minimizeCount = 0 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.1.2-main-recording-transcript'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $false; hasScrollContainer = $true; hasHoverWakeTarget = $false
                controls = [pscustomobject]@{ stopRecordingCount = 0; recordingBtnCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 0; notesToggleCapable = 0; minimizeCount = 0 }
            }
        },
        [pscustomobject]@{
            name = 'ff-2.1.2-main-collapsed-sidebar'
            expectOk = $true
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'collapsed'; tabState = 'none'; hasClassicRows = $false; hasScrollContainer = $false; hasHoverWakeTarget = $false
                controls = [pscustomobject]@{ stopRecordingCount = 0; recordingBtnCount = 1; transcriptCount = 0; searchCount = 0; copyCount = 0; notesCount = 0; notesToggleCapable = 0; minimizeCount = 0; showSidebarCount = 1 }
            }
        },
        [pscustomobject]@{
            name = 'ff-breaking-drift-missing-copy'
            expectOk = $false
            snapshot = [pscustomobject]@{
                windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $false; hasScrollContainer = $true; hasHoverWakeTarget = $true
                controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 0; notesCount = 1; notesToggleCapable = 1; minimizeCount = 1 }
            }
        }
    )

    $contractResults = @()
    $allMatrixPass = $true
    foreach ($case in $matrix) {
        $chk = Test-FfSelectorSnapshot -Snapshot $case.snapshot
        $matched = ([bool]$chk.ok -eq [bool]$case.expectOk)
        if (-not $matched) { $allMatrixPass = $false }
        $contractResults += [pscustomobject]@{
            name = $case.name
            ok = $matched
            actualOk = $chk.ok
            contractStatus = $chk.contractStatus
            recommendedAction = $chk.recommendedAction
        }
    }

    $liveCheck = [pscustomobject]@{ checked = $false; status = 'skipped_offline' }
    if (-not $OfflineOnly) {
        $common = Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1'
        if (Test-Path -LiteralPath $common -PathType Leaf) {
            . $common
            $pids = @(Get-FfProcessIds)
            if ($pids.Count -gt 0) {
                $obs = Get-FfObservation -ProcessIds $pids -SkipTabName
                $liveCheck = [pscustomobject]@{
                    checked = $true
                    status = $(if ($obs.ok) { 'ok' } else { [string]$obs.code })
                    panel = $(if ($obs.ok -and $obs.state) { [string]$obs.state.panel } else { '' })
                    tab = $(if ($obs.ok -and $obs.state) { [string]$obs.state.tab } else { '' })
                    recommendedAction = $(if ($obs.ok) { 'uia_supported' } elseif ($obs.code -in @('panel_state_unknown','multiple_controls')) { 'use_manual_copy_fallback' } else { 'ensure_active_recording' })
                }
            } else {
                $liveCheck = [pscustomobject]@{ checked = $true; status = 'fireflies_not_running'; recommendedAction = 'launch_fireflies' }
            }
        }
    }

    $liveReady = $liveCheck.checked -and $liveCheck.status -eq 'ok' -and -not $state.versionChanged
    $overallStatus = if (-not $allMatrixPass) { 'contract_failed' } elseif ($state.versionChanged)  { 'version_changed_review' } elseif (-not $OfflineOnly -and -not $liveReady) { 'live_unconfirmed' } else { 'ok' }
    return [pscustomobject]@{
        schemaVersion = 1
        check = 'ff_fireflies_selector_health'
        matrixOk = $allMatrixPass
        liveReady = ($allMatrixPass -and $liveReady)
        ok = ($allMatrixPass -and ($OfflineOnly -or $liveReady))
        status = $overallStatus
        installed = [pscustomobject]@{
            count = $versions.count
            latestVersion = $versions.latestVersion
            versions = $versions.versions
        }
        versionState = $state
        contractMatrix = $contractResults
        live = $liveCheck
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $res = Invoke-FfSelectorHealthCheck -OfflineOnly:$OfflineOnly -UpdateBaseline:$UpdateBaseline -StatePath $StatePath -Roots $Roots
    if ($PassThru) { return $res }
    Write-Output ($res | ConvertTo-Json -Depth 5)
    if (-not $res.ok) { exit 1 }
}
