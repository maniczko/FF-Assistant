#requires -Version 5.1
# Offline integration smoke on Windows runner, no API / microphone / GUI / Fireflies.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$legacy=Join-Path $root 'legacy\v4-recovered-candidate'
$auditor=Join-Path $root 'scripts\Compare-InstalledV4.ps1'
$bridge=Join-Path $root 'integration\Invoke-LiveMockHint.ps1'
if(-not (Get-Command node.exe -ErrorAction SilentlyContinue)){throw 'Node.js is required'}

$expected= & $auditor -InstalledRoot $legacy | ConvertFrom-Json
if($expected.total -ne 11 -or $expected.identical -ne 11 -or $expected.mismatches -ne 0){throw 'Baseline self-check failed'}
Write-Output 'PASS: recovered baseline matches manifest 11/11'

$hint=@(& $bridge)
if($hint.Count -ne 1){throw 'Bridge did not return exactly one result'}
$one=$hint[0]
if($one.schemaVersion -ne 1 -or $one.type -ne 'hint.ready' -or $one.stale -or
   $one.origin -ne 'synthetic-fixture-only' -or @($one.sourceChunkIds).Count -lt 2){throw 'Mock bridge invalid'}
if($one.shortAnswer -notmatch 'koszty'){throw 'Wrong fixture result'}
Write-Output 'PASS: Node worker -> Windows PowerShell 5.1 JSON bridge'

$dir=Join-Path $env:TEMP ('ff-v4-audit-test-'+[guid]::NewGuid().ToString('N'))
try {
  [void](New-Item -ItemType Directory -Path $dir -Force)
  Copy-Item -LiteralPath (Join-Path $legacy 'Commands.ps1') -Destination (Join-Path $dir 'Commands.ps1')
  $difference= & $auditor -InstalledRoot $dir | ConvertFrom-Json
  if($difference.total -ne 11 -or $difference.identical -ne 1 -or $difference.mismatches -ne 10){throw 'Baseline incomplete-directory detection failed'}
  Write-Output 'PASS: missing installed files reported without reading personal configuration'
  [IO.File]::AppendAllText((Join-Path $dir 'Commands.ps1'),"`n# intentional test-only mutation`n")
  $changed= & $auditor -InstalledRoot $dir | ConvertFrom-Json
  if($changed.identical -ne 0 -or $changed.mismatches -ne 11){throw 'Baseline modified-file detection failed'}
  Write-Output 'PASS: modified installed file detected'
} finally {
  if(Test-Path -LiteralPath $dir){Remove-Item -LiteralPath $dir -Force -Recurse}
}
Write-Output 'PASS: Windows integration smoke (no user API calls)'
