#requires -Version 5.1
param([ValidateRange(5,100)][int]$Iterations=20)
$ErrorActionPreference='Stop'
$probe=Join-Path $PSScriptRoot 'preflight-cold-probe.ps1'
$samples=@{child=New-Object 'System.Collections.Generic.List[double]';in_process=New-Object 'System.Collections.Generic.List[double]'}
for($i=0;$i -lt $Iterations;$i++) {
 # Alternate order to reduce bias from unrelated load and caching.
 $order=if($i%2 -eq 0){@('child','in_process')}else{@('in_process','child')}
 foreach($route in $order){
  $watch=[Diagnostics.Stopwatch]::StartNew()
  & powershell.exe -NoLogo -NoProfile -NonInteractive -File $probe -Mode $route | Out-Null
  if($LASTEXITCODE -ne 0){throw ('cold probe failed: '+$route)}
  $watch.Stop();$samples[$route].Add([Math]::Round($watch.Elapsed.TotalMilliseconds,2))
 }
}
function Summarize($values){$s=@($values|Sort-Object);return [ordered]@{n=$s.Count;p50_ms=$s[[Math]::Ceiling($s.Count*.5)-1];p95_ms=$s[[Math]::Ceiling($s.Count*.95)-1];samples_ms=@($values)}}
[ordered]@{benchmark='fresh_powershell_preflight_only';iterations=$Iterations;order='alternating';platform=[Environment]::OSVersion.VersionString;ps=$PSVersionTable.PSVersion.ToString();child=Summarize $samples.child;in_process=Summarize $samples.in_process} | ConvertTo-Json -Depth 5
