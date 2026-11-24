#requires -Version 5.1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../apps/desktop-windows-test/CopyTargetSelection.ps1')
# Metadata reported by the user's Fireflies 2.0.9 expanded test session.
$observed=[pscustomobject]@{View='pill';ProcessName='Fireflies';Visible=$true;StopCount=1;CopyCount=1;TranscriptCount=1;SearchCount=1}
$selected=Select-FirefliesCopyTarget -Candidates @($observed)
if($null -eq $selected){throw 'Expanded observed candidate should be accepted'}
# The collapsed diagnostic lacks Transcript and Copy. This verifies only
# selection behavior; expanding/restoring the real app is not tested here.
$collapsed=[pscustomobject]@{View='pill';ProcessName='Fireflies';Visible=$true;StopCount=1;CopyCount=0;TranscriptCount=0;SearchCount=0}
if($null -ne (Select-FirefliesCopyTarget -Candidates @($collapsed))){throw 'Collapsed candidate must not be accepted as copy target'}
if($null -ne (Select-FirefliesCopyTarget -Candidates @($observed,$observed))){throw 'Ambiguous candidates must be rejected'}
Write-Output 'PASS: observed expanded, collapsed and ambiguous synthetic candidates'
