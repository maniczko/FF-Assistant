#requires -Version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff132-sleep-lock.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$liveUiPath = Join-Path $repoRoot 'apps\desktop-windows-test\LiveManualUi.ps1'
$liveText = [IO.File]::ReadAllText($liveUiPath, [Text.Encoding]::UTF8)

$unlockStart = $liveText.IndexOf('$handleSessionUnlock = {')
if ($unlockStart -lt 0) { throw 'Cannot find $handleSessionUnlock in LiveManualUi.ps1' }
$unlockEnd = $liveText.IndexOf('$Form.Tag.SimulateSessionLock', $unlockStart)
$unlockBlock = $liveText.Substring($unlockStart, $unlockEnd - $unlockStart)

foreach ($forbidden in @("'prewarm'", "'notion-sync'", '& $start')) {
    if ($unlockBlock.Contains($forbidden)) {
        throw "FF-132 violation: unlock/wake must never silently invoke $forbidden"
    }
}
if (-not $unlockBlock.Contains('AwaitingExplicitResume = $true')) {
    throw 'FF-132 violation: unlock handler must require explicit user resume.'
}

$suspendStart = $liveText.IndexOf('$handlePowerSuspend = {')
$suspendEnd = $liveText.IndexOf('$handlePowerResume = {', $suspendStart)
$suspendBlock = $liveText.Substring($suspendStart, $suspendEnd - $suspendStart)
if (-not $suspendBlock.Contains('& $handleSessionLock')) {
    throw 'FF-132 violation: power suspend must run lock-wipe + pause handler.'
}

Write-Output 'PASS: FF-132 sleep/resume and lockscreen explicit-resume contract verified.'
