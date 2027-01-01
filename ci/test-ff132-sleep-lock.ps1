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

# Execute only the production event handlers with isolated test state.
$state=@{SessionLocked=$false; PowerSuspended=$false; Locks=0; Unlocks=0}
$Status=@{Text=''}
$handleSessionLock={ $state.Locks++ }
$handleSessionUnlock={ $state.Unlocks++; $state.PowerSuspended=$false }
$end=$liveText.IndexOf('$powerModeHandler =', $suspendEnd)
. ([scriptblock]::Create($liveText.Substring($suspendStart,$end-$suspendStart)))
foreach($locked in @($true,$false)){
    $state.SessionLocked=$locked
    & $handlePowerSuspend
    if(!$state.PowerSuspended){throw 'Suspend failed'}
    & $handlePowerResume
    if($state.PowerSuspended -or ($locked -and $state.Unlocks)){throw 'Invalid wake state'}
}
if($state.Locks -ne 2 -or $state.Unlocks -ne 1){throw 'Unexpected session events'}

$start=$liveText.IndexOf('if (-not $Rerun -and ($nowUtc - $state.LastAskUtc)')
$end=$liveText.IndexOf('$hadExplicitAdHoc =',$start)
$trigger=[scriptblock]::Create($liveText.Substring($start,$end-$start)+'$state.Accepted++;$state.LastAskUtc=$nowUtc')
$state.Accepted=0
$state.DebounceMs=300
$state.SuppressedTriggers=0
$state.LastAskUtc=[datetime]::MinValue
$Rerun=$false
$nowUtc=[datetime]::UtcNow
for($i=0;$i -lt 100;$i++){
    & $trigger
    & $trigger
    $nowUtc=$nowUtc.AddMilliseconds(350)
}
if($state.Accepted -ne 100 -or $state.SuppressedTriggers -ne 100){throw 'Shortcut debounce regression'}

$start=$liveText.IndexOf('$recordStreamUpdate = {')
$end=$liveText.IndexOf('$presentStreamNotice =',$start)
$wpfNotice=@{IsShown={ $state.Shown }}
$traces=@{sample=@{Elapsed=@{TotalMilliseconds=200.0}}}
$traceMeta=@{sample=@{}}
. ([scriptblock]::Create($liveText.Substring($start,$end-$start)))
$state.Shown=$false
& $recordStreamUpdate 'sample'
if($traceMeta.sample.Count){throw 'Hidden widget counted as visible'}
$state.Shown=$true
foreach($time in @(320.0,480.0,520.0)){
    $traces.sample.Elapsed.TotalMilliseconds=$time
    & $recordStreamUpdate 'sample'
}
if($traceMeta.sample.first_visible_ms -ne 320 -or $traceMeta.sample.max_update_gap_ms -ne 160){ throw 'Stream timing regression' }
Write-Output 'PASS: 100 repeated shortcuts, hidden card and stream timing, locked and unlocked wake'
Write-Output 'PASS: FF-132 sleep/resume and lockscreen explicit-resume contract verified.'
