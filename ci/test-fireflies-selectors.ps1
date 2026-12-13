#requires -Version 5.1
# FF-070: Automated CI test for Fireflies Desktop version upgrade detection,
# UIA selector resilience matrix (2.0.9 / 2.0.10 / 2.0.11 + breaking UI drift),
# fail-closed manual-copy fallback, and explicit UIA meeting ID probe (ASCII-only).
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$scriptPath = Join-Path $root 'scripts\Test-FirefliesSelectorHealth.ps1'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw 'Missing scripts/Test-FirefliesSelectorHealth.ps1'
}

. $scriptPath -OfflineOnly

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-selector-ci-' + [guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($tmpDir)
    $fakeRoot = Join-Path $tmpDir 'Fireflies\ai'
    foreach ($ver in @('app-2.0.9', 'app-2.0.10', 'app-2.0.11')) {
        $vDir = Join-Path $fakeRoot $ver
        [void][IO.Directory]::CreateDirectory($vDir)
        [IO.File]::WriteAllText((Join-Path $vDir 'Fireflies.exe'), 'dummy', [Text.Encoding]::ASCII)
    }
    $statePath = Join-Path $tmpDir 'fireflies-version-state.json'

    # 1. Version discovery across multiple side-by-side Fireflies app-2.0.* folders
    $inv = Get-FfInstalledAppVersions -SearchRoots @($fakeRoot)
    if ($inv.count -ne 3 -or $inv.latestVersion -cne '2.0.11') {
        throw ('Expected latest Fireflies version 2.0.11 from 3 installs, got: ' + [string]$inv.latestVersion)
    }

    # 2. First run records baseline cleanly; adding app-2.0.12 triggers versionChanged = $true
    $h1 = Invoke-FfSelectorHealthCheck -OfflineOnly -UpdateBaseline -StatePath $statePath -Roots @($fakeRoot)
    if (-not $h1.ok -or -not $h1.matrixOk -or $h1.liveReady -or $h1.status -cne 'ok') {
        throw ('Initial FF-070 matrix health check failed: ' + ($h1 | ConvertTo-Json -Depth 4 -Compress))
    }
    $vNew = Join-Path $fakeRoot 'app-2.0.12'
    [void][IO.Directory]::CreateDirectory($vNew)
    [IO.File]::WriteAllText((Join-Path $vNew 'Fireflies.exe'), 'dummy', [Text.Encoding]::ASCII)

    $h2 = Invoke-FfSelectorHealthCheck -OfflineOnly -StatePath $statePath -Roots @($fakeRoot)
    if (-not $h2.ok -or -not $h2.versionState.versionChanged -or $h2.status -cne 'version_changed_review' -or $h2.versionState.previousVersion -cne '2.0.11' -or $h2.versionState.currentVersion -cne '2.0.12') {
        throw ('Expected versionChanged 2.0.11 -> 2.0.12 with version_changed_review, got: ' + ($h2 | ConvertTo-Json -Depth 4 -Compress))
    }

    # 3. Direct negative breaking-drift tests must fail closed & suggest manual copy fallback
    $brokenNoStop = Test-FfSelectorSnapshot -Snapshot ([pscustomobject]@{
        windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasScrollContainer = $true
        controls = [pscustomobject]@{ stopRecordingCount = 0; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 1; notesToggleCapable = 1; minimizeCount = 1 }
    })
    if ($brokenNoStop.ok -or $brokenNoStop.contractStatus -cne 'selector_contract_broken' -or $brokenNoStop.recommendedAction -cne 'use_manual_copy_fallback') {
        throw 'Breaking drift (missing Stop recording) must fail closed with manual copy fallback'
    }

    $brokenNoTranscript = Test-FfSelectorSnapshot -Snapshot ([pscustomobject]@{
        windowCount = 1; panelState = 'expanded'; tabState = 'transcript'; hasClassicRows = $false; hasScrollContainer = $false
        controls = [pscustomobject]@{ stopRecordingCount = 1; transcriptCount = 1; searchCount = 1; copyCount = 1; notesCount = 1; notesToggleCapable = 1; minimizeCount = 1 }
    })
    if ($brokenNoTranscript.ok -or $brokenNoTranscript.code -cne 'source_unconfirmed' -or $brokenNoTranscript.recommendedAction -cne 'use_manual_copy_fallback') {
        throw 'Breaking drift (missing transcript container) must fail closed with source_unconfirmed'
    }

    # 4. FF-060 helper loaded cleanly & null-safe when UIA exposes no cloud meeting URL
    . (Join-Path $root 'scripts\FirefliesUiaCommon.ps1')
    if ((Get-FfExplicitMeetingIdHint -Window $null) -cne '') {
        throw 'Null Window must return empty meeting ID hint'
    }

    Write-Output 'PASS: FF-070 Fireflies version upgrade detection (2.0.9..2.0.12), selector matrix, manual-copy fallback, and FF-060 probe verified'
} finally {
    if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force }
}

# Run the additional P0 guard checks in their own script scope.
& (Join-Path $PSScriptRoot 'test-p0-guards.ps1')
