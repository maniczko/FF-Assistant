#requires -Version 5.1
# Exercise the real quick action bridge without starting the GUI or calling AI.
$ErrorActionPreference='Stop'
$file=Join-Path $PSScriptRoot '..\apps\desktop-windows-test\LiveManualUi.ps1'
$src=[IO.File]::ReadAllText($file)
$null=[scriptblock]::Create($src)
$start=$src.IndexOf('$state.OnSwitchBridge = {')
$end=$src.IndexOf('$state.SubmitCardAdHocFn = {',$start)
$state=@{CapturedFromFireflies=$true;HasCapturedContext=$true;LastCommandId='translate-fr'}
$requests=[Collections.Generic.List[string]]::new()
$ask={
    param([string]$ExplicitCommandId,[switch]$RefreshFragment,[switch]$Rerun)
    $requests.Add("$ExplicitCommandId/$RefreshFragment/$Rerun")
}
foreach ($isDesktop in @($true,$false)){
    . ([scriptblock]::Create($src.Substring($start,$end-$start)))
    $state.CapturedFromFireflies=$isDesktop
    foreach($cid in 'summarize','translate-fr','assess-risk','answer-short','pmi','answer-short'){
        & $state.OnSwitchBridge $cid
        if($requests[-1] -cne "$cid/$isDesktop/False"){throw $requests[-1]}
        $state.LastCommandId=$cid
    }
    if ($isDesktop){
        $state.CapturedFromFireflies=$false
        & $state.OnSwitchBridge 'translate-fr'
        if($requests[-1] -cne 'translate-fr/False/True'){throw 'Clipboard source lost'}
        $state.HasCapturedContext=$false
        & $state.OnSwitchBridge 'summarize'
    }
}
if($requests.Count -ne 13){throw 'Duplicate or missing calls'}
'PASS: quick command switching, clipboard isolation and live mode'
