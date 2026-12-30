#requires -Version 5.1
# No GUI, API, input hooks or recording. Exercise the deferred notification with a fake card.
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$ui=Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1'
foreach ($file in @($ui,(Join-Path $root 'apps\desktop-windows-test\FirefliesGPT.ps1'),(Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1'),(Join-Path $root 'scripts\Start-Windows-LiveManual.ps1'),(Join-Path $root 'scripts\DpiAwareness.ps1'))) {
    $errors=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile($file,[ref]$null,[ref]$errors)
    if ($errors.Count) {throw $errors[0]}
    if ($file -eq $ui) { $uiAst=$ast }
}
$def=$uiAst.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -like '*:New-FfDeferredNotice'},$true)
. ([scriptblock]::Create($def.Extent.Text))
$spy=@{calls=0;closed=0;prepared=0}
$make={
    $spy.calls++
    return @{
        Context=@{Pinned=$true}
        Prepare={$spy.prepared++}.GetNewClosure()
        Close={$spy.closed++}.GetNewClosure()
        SetCommands={param($items,$id,$allow) $spy.items=$items; $spy.id=$id; $spy.allow=$allow}.GetNewClosure()
        SetActionShortcuts={param($v) $spy.shortcuts=$v}.GetNewClosure()
        SetState={param($v) $spy.text=$v}.GetNewClosure()
        IsShown={$true}
    }
}.GetNewClosure()
$x=New-FfDeferredNotice $make
& $x.SetCommands @('a','b') 'a' $false
& $x.SetCommands @('b','c') 'b' $true
& $x.SetActionShortcuts @{key=7}
& $x.Dismiss
if ((& $x.IsShown) -or $spy.calls) {throw 'Card built during registration'}
& $x.SetState 'test'
if ($spy.calls -ne 1 -or $spy.text -ne 'test' -or $spy.id -ne 'b' -or !$spy.allow -or $spy.items.Count -ne 2 -or $spy.shortcuts.key -ne 7) {throw 'First render or settings lost'}
& $x.SetCommands @('c') 'c' $false
if (!$x.Context.Pinned -or $spy.id -ne 'c' -or !(& $x.IsShown)) {throw 'Late update failed'}
& $x.Prepare
& $x.Close
if ($spy.prepared -or $spy.closed -ne 1) {throw 'Unexpected second render'}
$x=New-FfDeferredNotice $make
& $x.Close
& $x.Prepare
if ($spy.calls -ne 1) {throw 'Closed panel recreated'}
$x=New-FfDeferredNotice $make
& $x.Prepare
& $x.Prepare
if ($spy.calls -ne 2 -or $spy.prepared -ne 1) {throw 'Warmup failed'}
& $x.Close
'PASS: parse, lazy first use, latest config, updates, close, warmup'
. (Join-Path $root 'scripts\DpiAwareness.ps1') -DesktopHost
if (!('FfLiveHotkeyFilter' -as [type]) -or !('FfDpiAwarenessWin32' -as [type]) -or [FfLiveHotkeyFilter].Assembly -ne [FfDpiAwarenessWin32].Assembly) {throw 'Native helpers not batched'}
'PASS: native helpers compiled once'
# Exercise only the same-installation activation branch against a private event.
$launcher = [IO.File]::ReadAllText((Join-Path $root 'scripts\Start-Windows-LiveManual.ps1'))
$from = $launcher.IndexOf(' if (!$FullPreflight -and !$env:FF_INSTANCE_MUTEX_NAME')
$to = $launcher.IndexOf(' Stop-FfDesktopLiveInstances', $from)
if ($from -lt 0 -or $to -le $from) {throw 'Missing fast activation path'}
$activate = [scriptblock]::Create($launcher.Substring($from,$to-$from))
$fakeRoot=Join-Path $root ([guid]::NewGuid().ToString('N'))
$signalName='Local\FfAssistant-Show-'+$fakeRoot.ToUpperInvariant().Replace('\','|')
$signal=[Threading.EventWaitHandle]::new($false,[Threading.EventResetMode]::AutoReset,$signalName)
try {
    & { $root=$fakeRoot; $FullPreflight=$false; & $activate }
    if (!$signal.WaitOne(0)) {throw 'Existing window not signalled'}
    & { $root=$fakeRoot; $FullPreflight=$true; & $activate }
    & { $root=$fakeRoot+'B'; $FullPreflight=$false; & $activate }
    if ($signal.WaitOne(0)) {throw 'Different release or full preflight reused instance'}
} finally { $signal.Dispose() }
'PASS: activation event isolated by installation'
$save=$uiAst.Find({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$state.SaveBootTimes'},$true)
$state=@{UiShownMs=100;WorkerSpawnMs=140;WorkerReadyMs=300;UiRevealedMs=$null;BootStages=@{native_ms=30;node_duration_ms=110}}
$latencyMode='offline_demo'
$env:FF_STARTUP_TELEMETRY_PATH=Join-Path $env:TEMP ('ff-timing-'+[guid]::NewGuid().ToString('N')+'.json')
try {
    & ([scriptblock]::Create($save.Extent.Text))
    & $state.SaveBootTimes
    $state.UiRevealedMs=400
    & $state.SaveBootTimes
    $data=[IO.File]::ReadAllText($env:FF_STARTUP_TELEMETRY_PATH)|ConvertFrom-Json
    if ($data.time_to_controls_ms -ne 400 -or $data.time_to_worker_ms -ne 300 -or $data.stages_ms.native_ms -ne 30) { throw 'Incomplete telemetry' }
} finally { if (Test-Path -LiteralPath $env:FF_STARTUP_TELEMETRY_PATH) {Remove-Item -LiteralPath $env:FF_STARTUP_TELEMETRY_PATH} }
'PASS: local timing fields, worker before controls'
# Bind real factory arguments in the original event scope. No WPF objects are constructed.
$noticePath=Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1'
$nAst=[Management.Automation.Language.Parser]::ParseFile($noticePath,[ref]$null,[ref]$errors)
$nDef=$nAst.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -like '*:New-FfWpfNotification'},$true)
. ([scriptblock]::Create($nDef.Extent.Text))
function New-TestDeferred {
    $sentinel = 'first-render'
    New-FfWpfNotification -Desktop -Deferred -OnCopy ({$sentinel}.GetNewClosure())
}
$pendingCard=New-TestDeferred
function global:New-FfWpfNotification {
    param([switch]$Desktop,[scriptblock]$OnCopy)
    if (!$Desktop) {throw 'Desktop mode lost'}
    return @{Context=@{Result=(& $OnCopy)}}
}
if ($pendingCard.Context.Result -ne 'first-render') {throw 'Callback context lost'}
'PASS: original desktop callback survives delayed creation'
$delay=$uiAst.Find({param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.StartsWith('if ($null -ne $state.NotionSyncDue -and')},$true)
$sync=[scriptblock]::Create($delay.Extent.Text)
$state=@{NotionSyncDue=[DateTime]::UtcNow.AddSeconds(-1);ActiveHint=$true}
$Form=@{Visible=$true}
$notionConfigPath=$ui
$sent=New-Object 'Collections.Generic.List[string]'
function Get-FfNotionApiTokenStatus { @{HasKey=$true} }
function Import-FfNotionKnowledgeModule { $true }
function Read-FfNotionSourcesFile { @{accessScope='workspace'} }
$sendCommand={param($cmd) $sent.Add($cmd)}
& $sync
$state.ActiveHint=$false
$state.AwaitingExplicitResume=$true
& $sync
if($sent.Count) {throw 'Sync while pending or paused'}
$state.AwaitingExplicitResume=$false
& $sync
& $sync
if($sent.Count -ne 1 -or $sent[0] -ne 'notion-sync'){throw 'Expected one delayed sync'}
'PASS: deferred Notion schedule without network'
