$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../scripts/Select-FirefliesFull.ps1')
$ok=[pscustomobject]@{StopCount=1;CopyCount=1;TranscriptCount=1;TranscriptSelected=$true}
function Assert($v,[string]$msg) { if (!$v) {throw $msg} }
Assert ($null -ne (Select-FFFullTarget @($ok))) 'selected transcript must pass'
foreach ($wrong in @(
 [pscustomobject]@{StopCount=1;CopyCount=1;TranscriptCount=1;TranscriptSelected=$false},
 [pscustomobject]@{StopCount=0;CopyCount=1;TranscriptCount=1;TranscriptSelected=$true},
 [pscustomobject]@{StopCount=1;CopyCount=2;TranscriptCount=1;TranscriptSelected=$true},
 [pscustomobject]@{StopCount=2;CopyCount=1;TranscriptCount=1;TranscriptSelected=$true}
)) { Assert ($null -eq (Select-FFFullTarget @($wrong))) 'ambiguous/inactive target must fail' }
Assert ($null -eq (Select-FFFullTarget @($ok,$ok))) 'multiple active recordings must fail'
Write-Output 'PASS full target selection 6 cases'
