# Tests the actual PowerShell producer without a recording.
$ErrorActionPreference='Stop'
$text=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\scripts\FirefliesPassive.ps1'))
$i=$text.IndexOf('$script:panelSeq=0')
$j=$text.IndexOf('function Read-FfPassive(',$i)
. ([scriptblock]::Create($text.Substring($i,$j-$i)))
function Sample([string]$id,[string]$word){
    $frame=@{ok=$true;key='test|panel';meetingHint=$id;tokens=@('A','Ania','-','0:24',$word)}
    Set-FfPanelDelta $frame
    return $frame
}
$a=Sample 'one' 'start'
$b=Sample 'one' 'edited'
$c=Sample 'one' 'edited'
$d=Sample 'two' 'edited'
if ($a.prefix -or $b.prefix -ne 4 -or $b.tokens.Count -ne 1 -or $b.tokens[0] -ne 'edited' -or
    $b.baseSeq -ne $a.panelSeq -or $c.prefix -ne 5 -or $c.tokens.Count -ne 0 -or $d.prefix) { throw 'delta contract failed' }
$env:FF_SOAK_METRICS='1'
if ((Sample 'two' 'edited').prefix) {throw 'soak must use full frames'}
'PASS panel delta contract'
