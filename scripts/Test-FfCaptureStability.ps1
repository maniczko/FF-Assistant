#requires -Version 5.1
# Synthetic, isolated run only. Does not read the user's clipboard or Fireflies.
$ErrorActionPreference='Stop'
$worker=Join-Path $PSScriptRoot 'FirefliesCaptureWorker.ps1'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($worker,[ref]$tokens,[ref]$errors)
if ($errors.Count) {throw 'worker syntax'}
foreach ($f in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)) {
    if ($f.Name -in @('Stop-FfStep','Test-FfExpired','Read-FfStableClipboard','Invoke-FfCapture')) {
        . ([scriptblock]::Create($f.Extent.Text))
    }
}
if ('FfUiaCollapseWin32' -as [type]) {throw 'Run in a fresh test process'}
Add-Type 'public static class FfUiaCollapseWin32 {
    public static uint Sequence=1;
    public static uint GetClipboardSequenceNumber(){return Sequence;}
    public static System.IntPtr GetForegroundWindow(){return System.IntPtr.Zero;}
}'
$script:attempts=0
$limit=[datetime]::UtcNow.AddSeconds(5)
$value=Read-FfStableClipboard 1 {
    $script:attempts++
    if ($script:attempts -lt 3) {throw [Runtime.InteropServices.ExternalException]::new('busy')}
    'fixture'
} $limit
if ($value -ne 'fixture' -or $script:attempts -ne 3) {throw 'retry failed'}
try {
    Read-FfStableClipboard 1 {throw [Runtime.InteropServices.ExternalException]::new('busy')} $limit
    throw 'busy accepted'
} catch {if ($_.Exception.Message -ne 'ff:clipboard_busy') {throw}}
try {
    Read-FfStableClipboard 1 {[FfUiaCollapseWin32]::Sequence=2;'foreign'} $limit
    throw 'foreign change accepted'
} catch {if ($_.Exception.Message -ne 'ff:clipboard_changed') {throw}}
function Get-FfDiagMeta {}
function Initialize-FfCollapseWin32 {}
function Get-FfProcessIds { 4242 }
function Get-FfObservation {
    @{ok=$true;target=@{pid=4242;windowId='42.1';recordingId='42.2'};state=@{panel='expanded';tab='transcript'}}
}
function Get-FfLockedTranscriptObservation {
    $script:checks++
    if ($script:checks -eq $script:changeAt) {Stop-FfStep 'source_changed'}
    Get-FfObservation
}
function Send-FfFrame($Frame) {if ($Frame.ev -eq 'result') {$script:result=$Frame}}
function Wait-FfHostReply { $true }
function Get-FfExplicitMeetingIdHint {return ''}
function Get-FfTranscriptTokens {
    $script:reads++
    if ($script:reads -le 2) {return @{ok=$false;code='source_unconfirmed';diag='v2:empty,root=live'}}
    @{ok=$true;sourceId='42.2';tokens=@('test');diag='v2:ok'}
}
foreach ($script:changeAt in @(0,2,4)) {
    $script:checks=0; $script:reads=0; $script:result=$null
    Invoke-FfCapture @{op='a'*32;budgetMs=5000;clipboard='never'}
    if (!$script:changeAt) {
        if (!$result.ok -or $reads -ne 3 -or $checks -ne 4) {throw "hydration: $($result.code), reads=$reads checks=$checks"}
    } elseif ($result.ok -or $result.code -ne 'source_changed' -or $result.tokens) { throw 'source lock failed' }
}
'PASS: 6 isolated Windows PowerShell checks'

# Regression: a hidden sidebar is still discoverable but exposes no recording controls.
function Send-FfFrame($Frame) { $script:verified=$Frame }
function Test-FfBoundPill($binding,$source,$ids) {return $script:matching}
function Test-FfActiveRecording {
    param($ProcessIds,$ExpectedRecordingId,[switch]$AllowDockedV2,$WindowId,$ExpectedMeetingHint)
    $script:probes++
    if ($WindowId -ne 'pill' -or $ExpectedMeetingHint -ne 'fixture123') {return @{ok=$false;code='no_active_recording'}}
    if ($script:changed) {return @{ok=$false;code='source_changed'}}
    if ($script:probes -eq 1) {return @{ok=$false;code='no_active_recording'}}
    return @{ok=$true;windowId='pill';recordingId='docked:open_fireflies'}
}
$vf=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-FfVerify'},$true)
. ([scriptblock]::Create($vf.Extent.Text))
$script:FfBoundPill=@{source='42.2';windowId='pill'}
foreach ($case in @('same','different','changed')) {
    $script:FfLastVerifyWindowId='sidebar'
    $script:verified=$null; $script:probes=0
    $script:matching=$case -eq 'same'; $script:changed=$case -eq 'changed'
    Invoke-FfVerify @{sourceId='42.2';allowDockedV2=$true;meetingHint='fixture123'}
    if (!$verified -or $verified.ok -ne $matching -or $probes -ne $(if($changed){1}else{2})) {throw "verify failed $case"}
}
'PASS: 3 sidebar verification checks'
$script:FfBoundPill=$null
$script:FfLastVerifyWindowId='sidebar'
function Test-FfActiveRecording {
    param($ProcessIds,$ExpectedRecordingId,[switch]$AllowDockedV2,$WindowId,$ExpectedMeetingHint)
    $script:probes++
    if ($WindowId -ne 'sidebar' -or $ExpectedRecordingId -ne '42.2') {throw 'unbound retry lost source'}
    if ($script:probes -eq 1 -or $script:missing) {return @{ok=$false;code='no_active_recording'}}
    return @{ok=$true;windowId='sidebar';recordingId='42.2'}
}
foreach ($missing in @($false,$true)) {
    $script:probes=0
    Invoke-FfVerify @{sourceId='42.2';allowDockedV2=$true;meetingHint='fixture123'}
    if ($verified.ok -eq $missing -or $probes -ne $(if($missing){3}else{2})) {throw 'tray verification failed'}
}
'PASS: transient tray UI loss and persistent recording loss'
