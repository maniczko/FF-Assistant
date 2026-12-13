#requires -Version 5.1
<# Windows PowerShell 5.1 deterministic smoke: scripted stdin to Node LIVE DEMO.
   No real Fireflies, OpenAI or user transcript; the process receives no secrets.
#>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$scriptPath=Join-Path $root 'integration\live-manual.mjs'
$node=Get-Command node.exe -ErrorAction Stop
$psi=New-Object Diagnostics.ProcessStartInfo
$psi.FileName=$node.Source
$psi.Arguments='"'+$scriptPath+'" --demo'
$psi.UseShellExecute=$false
$psi.CreateNoWindow=$true
$psi.RedirectStandardOutput=$true
$psi.RedirectStandardError=$true
$psi.RedirectStandardInput=$true
$p=New-Object Diagnostics.Process
$p.StartInfo=$psi
function Read-BoundedJson($process,[int]$milliseconds=5000){
 $pending=$process.StandardOutput.ReadLineAsync()
 if(-not $pending.Wait($milliseconds)){throw 'Manual JSON bridge timed out'}
 if($null -eq $pending.Result -or $pending.Result.Length -gt 4096){throw 'Invalid worker message'}
 return ($pending.Result | ConvertFrom-Json)
}
function Read-ExpectedJson($process,[string]$expectedType){
 # Metadata heartbeats may interleave with a slow CI runner; they never
 # establish the Fireflies connection or satisfy an expected response.
 for ($i=0; $i -lt 10; $i++) {
  $value=Read-BoundedJson $process
  if ($value.type -eq 'session.heartbeat') { continue }
  if ($value.type -ne $expectedType) {throw ('Unexpected worker event: '+[string]$value.type)}
  return $value
 }
 throw ('Missing '+$expectedType)
}
try {
 if(-not $p.Start()){throw 'Unable to run manual worker'}
 $start=Read-ExpectedJson $p 'session.status'
 if($start.type -ne 'session.status' -or $start.status -ne 'connected'){throw 'No demo status'}
 $p.StandardInput.WriteLine('hint ask-risk')
 $accepted=Read-ExpectedJson $p 'hint.started'
 if($accepted.type -ne 'hint.started' -or $accepted.jobId -ne 'manual-1' -or $accepted.commandId -ne 'ask-risk') {throw 'No valid request acceptance'}
 $hint=Read-ExpectedJson $p 'hint.ready'
 if($hint.jobId -ne $accepted.jobId -or $hint.type -ne 'hint.ready' -or $hint.origin -ne 'synthetic-fixture-only' -or
    $hint.shortAnswer -notmatch 'Dopytaj' -or $hint.stale){throw 'No valid manual hint'}
 $p.StandardInput.WriteLine('stop')
 $stopped=Read-ExpectedJson $p 'session.status'
 if($stopped.type -ne 'session.status' -or $stopped.status -ne 'stopped'){throw 'No stop'}
 $p.StandardInput.Close()
 if(-not $p.WaitForExit(5000) -or $p.ExitCode -ne 0){throw 'Manual worker did not exit cleanly'}
 Write-Output 'PASS: manual Node worker -> PowerShell 5.1, explicit hint, stop and zero API calls'
} finally {
 if(-not $p.HasExited){try{$p.Kill()}catch{}}
 $p.Dispose()
}
