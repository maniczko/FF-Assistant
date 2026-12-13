#requires -Version 5.1
# Synthetic offline test for Start-FirefliesWithFlag.ps1 (no real Fireflies processes or launches).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'scripts\Start-FirefliesWithFlag.ps1')

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-flag-launch-test-' + [guid]::NewGuid().ToString('N'))
try {
    $aiRoot = [IO.Path]::Combine($tmp, 'ai')
    $v9Dir = [IO.Path]::Combine($aiRoot, 'app-2.0.9')
    $v10Dir = [IO.Path]::Combine($aiRoot, 'app-2.0.10')
    $v11Dir = [IO.Path]::Combine($aiRoot, 'app-2.0.11')
    $otherDir = [IO.Path]::Combine($tmp, 'Programs\Fireflies')
    foreach ($d in @($v9Dir, $v10Dir, $v11Dir, $otherDir)) {
        [void][IO.Directory]::CreateDirectory($d)
        [IO.File]::WriteAllBytes([IO.Path]::Combine($d, 'Fireflies.exe'), @(0))
    }
    $exe9 = [IO.Path]::Combine($v9Dir, 'Fireflies.exe')
    $exe10 = [IO.Path]::Combine($v10Dir, 'Fireflies.exe')
    $exe11 = [IO.Path]::Combine($v11Dir, 'Fireflies.exe')
    $exeOther = [IO.Path]::Combine($otherDir, 'Fireflies.exe')

    $script:signedCalls = 0
    # Mock Authenticode verifier: v11 is valid Fireflies.ai Corp., other has untrusted publisher.
    function Get-FfSignedImage($p) {
        $script:signedCalls++
        if ($p -eq $exeOther) { return @{ publisher = 'Untrusted Corp'; version = '9.9.9.0'; hash = 'BAD' } }
        if ($p -eq $exe9) { return @{ publisher = 'Fireflies.ai Corp.'; version = '2.0.9.0'; hash = 'H9' } }
        if ($p -eq $exe10) { return @{ publisher = 'Fireflies.ai Corp.'; version = '2.0.10.0'; hash = 'H10' } }
        if ($p -eq $exe11) { return @{ publisher = 'Fireflies.ai Corp.'; version = '2.0.11.0'; hash = 'H11' } }
        throw 'untrusted_image'
    }

    $picked = Resolve-FfLatestTrustedImage -Rows @() -Roots @([IO.Path]::Combine($tmp, 'Programs'), $aiRoot)
    if ($picked.path -cne $exe11) { throw ('Expected highest valid version 2.0.11, got: ' + $picked.path) }

    # Rejects paths outside trusted roots and reparse points.
    if (Test-FfSafeExePath -Path 'C:\Random\Fireflies.exe' -Roots @($aiRoot)) { throw 'Untrusted root accepted' }
    if (Test-FfSafeExePath -Path '\\server\share\Fireflies.exe' -Roots @($aiRoot)) { throw 'UNC path accepted' }

    # Rejects untrusted publisher even if running.
    $badPubRejected = $false
    try { [void](Resolve-FfLatestTrustedImage -Rows @(@{ ExecutablePath = $exeOther }) -Roots @([IO.Path]::Combine($tmp, 'Programs'), $aiRoot)) }
    catch { $badPubRejected = ($_.Exception.Message -eq 'untrusted_publisher') }
    if (-not $badPubRejected) { throw 'Untrusted publisher was not rejected' }

    # Invoke-FfEnsureWithFlag: respects active recording and flagged/unflagged modes.
    function Assert-FfUserSession { }
    function Get-FfInstallRoots { @($aiRoot) }
    $script:mockRows = @(
        @{ ProcessId = 100; ParentProcessId = 1; ExecutablePath = $exe11; CreationDate = [datetime]'2026-11-28T05:00:00Z'; CommandLine = "`"$exe11`" $flag" }
    )
    function Get-FfSessionProcesses([int]$mainId = 0) {
        if ($mainId -gt 0) { return @($script:mockRows | Where-Object { [int]$_.ProcessId -eq $mainId }) }
        return @($script:mockRows)
    }
    $script:signedCalls = 0
    $rFlagged = Invoke-FfEnsureWithFlag -RestartIfIdle
    if ($rFlagged.status -ne 'already_flagged') { throw ('Expected already_flagged, got: ' + $rFlagged.status) }
    if ($script:signedCalls -ne 0) { throw ('already_flagged must skip heavy Get-FfSignedImage, got calls: ' + $script:signedCalls) }

    $script:mockRows = @(
        @{ ProcessId = 101; ParentProcessId = 1; ExecutablePath = $exe11; CreationDate = [datetime]'2026-11-28T05:00:00Z'; CommandLine = "`"$exe11`"" }
    )
    $rUnflagged = Invoke-FfEnsureWithFlag -EnsureOnly
    if ($rUnflagged.status -ne 'already_unflagged') { throw ('Expected already_unflagged, got: ' + $rUnflagged.status) }
    if ($script:signedCalls -ne 0) { throw ('already_unflagged must skip heavy Get-FfSignedImage, got calls: ' + $script:signedCalls) }

    function Get-FfLiveAssistWindows { param([int[]]$ProcessIds, [string]$WindowId = '') return @('active_window_stub') }
    $rActive = Invoke-FfEnsureWithFlag -RestartIfIdle
    if ($rActive.ok -or $rActive.status -ne 'active_recording') { throw ('Expected active_recording refusal, got: ' + $rActive.status) }
    if ($script:signedCalls -ne 0) { throw ('active_recording must skip heavy Get-FfSignedImage, got calls: ' + $script:signedCalls) }

    function Get-FfLiveAssistWindows { param([int[]]$ProcessIds, [string]$WindowId = '') return @() }
    $unknown = Invoke-FfEnsureWithFlag -RestartIfIdle
    if ($unknown.ok -or $unknown.status -ne 'activity_unconfirmed') { throw 'No UIA window does not imply idle' }

    $env:FF_DESKTOP_AX_TRIAL = '1'
    function Start-FfProcessWithFlag($Picked, $Mode) {
        if ($Mode -ne 'accessibility' -or $script:mockRows.Count) { throw 'unexpected_launch' }
        $script:trialStarted = $true
    }
    if ((Invoke-FfEnsureWithFlag -EnsureOnly).status -ne 'accessibility_pending') { throw 'Running instance must be preserved' }
    $trialLine = '"' + $exe11 + '" ' + $flag + ' ' + $accessibilityFlag
    $script:mockRows[0].CommandLine = $trialLine
    if ((Invoke-FfEnsureWithFlag -EnsureOnly).status -ne 'accessibility_confirmed') { throw 'Expected verified accessibility launch' }
    if ($script:signedCalls -ne 0) { throw ('accessibility trial running path must skip Get-FfSignedImage, got calls: ' + $script:signedCalls) }
    if (Test-FfMainArguments $trialLine $exe11 'candidate') { throw 'Trial mixed with FF-011 candidate' }
    if (Test-FfMainArguments ($trialLine + ' --extra') $exe11 'accessibility') { throw 'Unexpected argument accepted' }
    $script:mockRows = @()
    $script:trialStarted = $false
    $cold = Invoke-FfEnsureWithFlag -EnsureOnly
    if (-not $script:trialStarted -or $cold.status -ne 'accessibility_confirmed') { throw 'Missing accessibility cold launch' }
    $script:trialStarted = $false
    $coldRestart = Invoke-FfEnsureWithFlag -RestartIfIdle
    if (-not $script:trialStarted -or $coldRestart.status -ne 'launched_with_flag') { throw 'RestartIfIdle under FF_DESKTOP_AX_TRIAL did not preserve accessibility mode' }
    $script:mockRows = @(
        @{ ProcessId = 102; ParentProcessId = 1; ExecutablePath = $exe11; CreationDate = [datetime]'2026-11-28T05:00:00Z'; CommandLine = $trialLine }
    )
    if ((Invoke-FfEnsureWithFlag -RestartIfIdle).status -ne 'already_flagged') { throw 'Expected already_flagged when accessibility flag already present' }

    Write-Output 'PASS: 1-click Fireflies FF-011 launcher resolver, publisher guard, and active-meeting safety verified'
} finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
