#requires -Version 5.1
$ErrorActionPreference='Stop'
. "$PSScriptRoot\FirefliesUiaCommon.ps1"
. "$PSScriptRoot\FirefliesTranscriptTokens.ps1"
function New-FixtureNode($id,$name,$parent) {
    $e=[pscustomobject]@{Id=$id;Current=@{Name=$name;IsEnabled=$true;IsOffscreen=$false;ControlType=$script:FfTokCT::Group};Parent=$parent;Items=@()}
    $e | Add-Member ScriptMethod Equals {param($other) $this.Id -eq $other.Id} -Force
    $e | Add-Member ScriptMethod FindAll {return $this.Items}
    return $e
}
function Get-FfAncestorChain($Element,$Walker,$Stop){
    $a=[Collections.Generic.List[object]]::new()
    for($n=$Element.Parent;$null -ne $n;$n=$n.Parent){$a.Add($n);if($n.Equals($Stop)){break}}
    return ,$a
}
function Get-FfRuntimeId($Element){return '42'}
function Find-FfNamed($Root,$Name){return $Root.Items}
function Find-FfSurfaceBucketed($Window){return $script:fixture}
$w=New-FixtureNode 1 'Fireflies.ai' $null
$m=New-FixtureNode 2 'main' $w
$p=New-FixtureNode 3 'Transcript' $m
$r=New-FixtureNode 4 'Transcript' $p
$p.Items=@($r)
$r.Items=@(@{Cached=@{Name='00:14'}},@{Cached=@{Name='Sample text'}})
$script:fixture=@{search=@((New-FixtureNode 5 'Find in transcript' $p));copy=@((New-FixtureNode 6 'Copy' $p));stops=@((New-FixtureNode 7 'Recording' $m));transcript=@((New-FixtureNode 8 'Transcript' $m))}
function Assert-Read($expected){
    $result=Get-FfTranscriptTokens -Window $w -ExpectedRecordingId 42
    if($result.diag -ne $expected){throw "Expected $expected, got $($result.diag)"}
    Write-Output "PASS $expected"
}
Assert-Read 'v2:ok,root=transcript_region,tokens=2'
$p.Items=@($r,$r)
Assert-Read 'v2:region_count'
$p.Items=@($r)
$r.Current.IsOffscreen=$true
Assert-Read 'v2:region_count'
$r.Current.IsOffscreen=$false
$r.Items[0].Cached.Name='Notes'
Assert-Read 'v2:region_time'
$p.Current.Name='Notes'
Assert-Read 'v2:panel'
