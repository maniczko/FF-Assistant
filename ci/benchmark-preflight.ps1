#requires -Version 5.1
param([ValidateRange(5,100)][int]$Iterations=20)
$ErrorActionPreference='Stop'
$preflight=Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\Preflight-Windows.ps1'
function Measure-Route([string]$route) {
 $samples=New-Object 'System.Collections.Generic.List[double]'
 for($i=0;$i -lt $Iterations;$i++) {
  $watch=[Diagnostics.Stopwatch]::StartNew()
  if($route -eq 'child') {
   $raw=& powershell.exe -NoLogo -NoProfile -NonInteractive -File $preflight
   if($LASTEXITCODE -ne 0){throw 'child preflight failed'}
  } else { $raw=& $preflight }
  $report=$raw | ConvertFrom-Json
  if($report.ready -ne $true -or $report.check -ne 'ff_windows_offline_preflight'){throw 'preflight invalid'}
  $watch.Stop();$samples.Add([Math]::Round($watch.Elapsed.TotalMilliseconds,2))
 }
 $sorted=@($samples | Sort-Object)
 return [ordered]@{n=$sorted.Count;p50_ms=$sorted[[Math]::Ceiling($sorted.Count*.5)-1];p95_ms=$sorted[[Math]::Ceiling($sorted.Count*.95)-1];samples_ms=@($samples)}
}
$result=[ordered]@{benchmark='offline_preflight_only';iterations=$Iterations;clock='Stopwatch';platform=[Environment]::OSVersion.VersionString;ps=$PSVersionTable.PSVersion.ToString();child=Measure-Route 'child';in_process=Measure-Route 'in_process'}
$result | ConvertTo-Json -Depth 5
