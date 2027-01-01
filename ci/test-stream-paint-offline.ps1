#requires -Version 5.1
# Exercise the actual desktop event branches in memory, without Fireflies or network.
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\apps\desktop-windows-test\LiveManualUi.ps1'))
$start = $source.IndexOf('if ($msg.schemaVersion', $source.IndexOf('} elseif ($msg.type -eq ''hint.delta'') {'))
$end = $source.IndexOf('} elseif ($msg.type -eq ''hint.ready'') {', $start)
$delta = [scriptblock]::Create($source.Substring($start, $end-$start))
$start = $source.IndexOf('if ($null -ne $pendingStreamPaint -and')
$end = $source.IndexOf('if ($i -ge 8 -and', $start)
$paint = [scriptblock]::Create($source.Substring($start, $end-$start))
$isDesktop = $true
$measure = $false
$traceId = ''
$frames = New-Object 'System.Collections.Generic.List[string]'
$presentStreamNotice = {param($title,$body) $frames.Add($body)}
foreach ($mode in 'burst','cancel','done','switch','lock','auto') {
    $frames.Clear()
    $pendingStreamPaint = $null
    $state = @{ActiveHint=$true;Connected=$true;PendingJobId='a';DesktopRequest='op';StreamSeq=0;StreamTitle='T';StreamText=''}
    if ($mode -eq 'auto') { $state.AutoQuestionsOperation='op'; $state.LastAnswer='old' }
    foreach ($seq in 1..8) {
        $msg = [pscustomobject]@{schemaVersion=1;jobId='a';operationId='op';commandId='cmd';seq=$seq;delta=[string]$seq}
        . $delta
        if ($mode -ne 'auto' -and $frames.Count -ne 1) {throw 'Expected only first frame immediately'}
    }
    switch ($mode) {
        'cancel' {$state.CancelRequested=$true}
        'done' {$state.ActiveHint=$false}
        'switch' {$state.DesktopRequest='other'}
        'lock' {$state.SessionLocked=$true}
    }
    . $paint
    $expected = if ($mode -eq 'burst') {'1,12345678'} elseif ($mode -eq 'auto') {''} else {'1'}
    if (($frames -join ',') -cne $expected) { throw "Stream rendering failed for $mode" }
    Write-Output "PASS $mode"
}

$frames.Clear()
$pendingStreamPaint=$null
$ActivePollMs=25
$poll=@{Interval=100}
$state=@{ActiveHint=$true;Connected=$true;PendingJobId='a';DesktopRequest='op';StreamSeq=0;StreamTitle='T';StreamText=''}
foreach($seq in 1..6){
    $msg=[pscustomobject]@{schemaVersion=1;jobId='a';operationId='op';commandId='cmd';seq=$seq;delta=('z'*2000)}
    . $delta
}
. $paint
if($frames[-1].Length -ne 12000 -or $poll.Interval -ne 25){throw 'Long answer or active poll cadence'}
'PASS long stream'
