#requires -Version 5.1
# Synthetic FF-070 and FF-198 contracts, without a desktop, UIA or network access.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-p0-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    $health = Join-Path $tmp 'Test-FirefliesSelectorHealth.ps1'
    $baseline = Join-Path $tmp 'state.json'
    Copy-Item (Join-Path $root 'scripts/Test-FirefliesSelectorHealth.ps1') $health
    $stub = @'
function Get-FfProcessIds { if ($script:fixture -ne 'absent') { 123 } }
function Get-FfObservation {
    param($ProcessIds, [switch]$SkipTabName)
    if ($script:fixture -eq 'unknown') { return @{ok=$false;code='panel_state_unknown'} }
    return @{ok=$true;state=@{panel=$script:fixture;tab='transcript'}}
}
'@
    [IO.File]::WriteAllText((Join-Path $tmp 'FirefliesUiaCommon.ps1'),$stub)
    . $health -StatePath $baseline
    function Get-FfInstalledAppVersions { param($SearchRoots) return @{count=1;latestVersion=$script:versionFixture;versions=@($script:versionFixture)} }
    $script:versionFixture='2.0.11'
    $offline=Invoke-FfSelectorHealthCheck -StatePath $baseline -OfflineOnly -UpdateBaseline
    if (-not $offline.matrixOk -or $offline.liveReady) { throw 'Offline result mistaken for live' }
    foreach ($case in @('absent','unknown','collapsed','expanded','upgrade')) {
        $script:fixture=$case
        if ($case -eq 'upgrade') { $script:versionFixture='2.0.12' }
        $r=Invoke-FfSelectorHealthCheck -StatePath $baseline
        $expected=($case -in @('collapsed','expanded'))
        if (-not $r.matrixOk -or $r.liveReady -ne $expected -or $r.ok -ne $expected) { throw ('Wrong active readiness for ' + $case) }
    }
    . (Join-Path $root 'scripts/Start-FirefliesWithFlag.ps1') -EnsureOnly
    function Assert-FfUserSession {}
    function Get-FfInstallRoots { $tmp }
    function Get-FfSessionProcesses { @{ProcessId=123} }
    function Find-FfImage { Join-Path $tmp 'Fireflies.exe' }
    function Get-FfLightweightVersion { '2.0.11' }
    function Get-FfRootProcessRow { $null }
    function Get-FfVersionStateNotice { @{versionChanged=$false;previousVersion='2.0.11'} }
    function Get-FfLiveAssistWindows { if ($script:recording) { 'window' } }
    function Start-FfProcessWithFlag { throw 'Unexpected launch' }
    foreach ($script:recording in @($true,$false)) {
        $r=Invoke-FfEnsureWithFlag -RestartIfIdle
        $expected=if ($script:recording) { 'active_recording' } else { 'activity_unconfirmed' }
        if ($r.ok -or $r.status -ne $expected) { throw 'Restart guard failed' }
    }
    $wpf=[IO.File]::ReadAllText((Join-Path $root 'apps/desktop-windows-test/WpfNotification.ps1'))
    $interop=[regex]::Matches($wpf,'(?s)public static class FfDwmChromeWin32 \{.*?\r?\n\}')
    if ($interop.Count -ne 2 -or $interop[0].Value -cne $interop[1].Value) { throw 'Inconsistent window interop' }
    Add-Type -TypeDefinition ("using System; using System.Runtime.InteropServices;" + $interop[0].Value)
    'PASS: offline-only, 5 selector fixtures, 2 restart refusals, C# compilation only'
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force
}
