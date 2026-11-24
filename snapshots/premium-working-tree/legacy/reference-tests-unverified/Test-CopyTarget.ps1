#requires -version 5.1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'CopyTargetSelection.ps1')
function Candidate($view,$process,$visible,$stop,$copy,$transcript,$search) {
    [pscustomobject]@{View=$view;ProcessName=$process;Visible=$visible;StopCount=$stop;CopyCount=$copy;TranscriptCount=$transcript;SearchCount=$search}
}
function Check($label,$candidates,$expected) {
    $selected=Select-FirefliesCopyTarget -Candidates $candidates
    $actual=if($null -eq $selected){'none'}else{$selected.View}
    if($actual -cne $expected){throw "FAIL $label"};"PASS $label"
}
$pill=Candidate pill Fireflies $true 1 1 1 1
$full=Candidate full Fireflies $true 1 1 1 0
Check 'pill transcript' @($pill) 'pill'
Check 'full transcript' @($full) 'full'
Check 'two views ambiguous' @($pill,$full) 'none'
Check 'pill notes not accepted' @((Candidate pill Fireflies $true 1 1 1 0)) 'none'
Check 'copy control ambiguous' @((Candidate pill Fireflies $true 1 2 1 1)) 'none'
Check 'inactive recording' @((Candidate pill Fireflies $true 0 1 1 1)) 'none'
Check 'different process' @((Candidate pill Other $true 1 1 1 1)) 'none'
Check 'hidden window' @((Candidate pill Fireflies $false 1 1 1 1)) 'none'
$collapsed=Candidate pill Fireflies $true 1 0 0 0
if((Select-FirefliesExpandablePill @($collapsed)).View -ne 'pill'){throw 'FAIL collapsed pill selection'}
'PASS collapsed pill selection'
if($null -ne (Select-FirefliesExpandablePill @($collapsed,$full))){throw 'FAIL ambiguous expansion'}
'PASS ambiguous expansion blocked'
if($null -ne (Select-FirefliesExpandablePill @((Candidate pill Fireflies $true 0 0 0 0)))){throw 'FAIL inactive expansion'}
'PASS inactive expansion blocked'
if(!(Test-FirefliesControlUsable -View 'pill' -Enabled $true -Offscreen $true)){throw 'FAIL offscreen pill control'}
'PASS enabled offscreen pill control'
if(Test-FirefliesControlUsable -View 'full' -Enabled $true -Offscreen $true){throw 'FAIL offscreen full-window control'}
'PASS offscreen full-window control rejected'
if(Test-FirefliesControlUsable -View 'pill' -Enabled $false -Offscreen $true){throw 'FAIL disabled pill control'}
'PASS disabled pill control rejected'
