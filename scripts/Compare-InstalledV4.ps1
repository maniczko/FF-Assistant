#requires -Version 5.1
<#
Read-only comparison between a selected directory of Fireflies GPT scripts on
Windows and the recovered historical *candidate*. NO execution of installed
scripts, no installer, no reads of commands.json, no copying personal data.
The command emits only expected filenames, matching status and SHA-256 hashes.
#>
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidateNotNullOrEmpty()][string]$InstalledRoot,
 [switch]$FailOnMismatch
)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$manifestPath=Join-Path $projectRoot 'docs\selected-baseline-sha256.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'Baseline manifest missing' }
if (-not (Test-Path -LiteralPath $InstalledRoot -PathType Container)) { throw 'Supplied installation directory not found' }
$expected=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$names=@($expected.PSObject.Properties.Name | Sort-Object)
if ($names.Count -ne 11) { throw 'Unexpected baseline manifest' }
$results=@()
foreach($name in $names){
  if($name -notmatch '^[A-Za-z0-9_.-]+$') { throw 'Unsafe candidate filename' }
  $file=Join-Path $InstalledRoot $name
  if(-not (Test-Path -LiteralPath $file -PathType Leaf)) {
    $results+= [pscustomobject]@{ file=$name; status='missing'; expected=$expected.$name; actual=$null }
    continue
  }
  $actual=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  $wanted=([string]$expected.$name).ToLowerInvariant()
  $status=if($actual -ceq $wanted){'identical'}else{'different'}
  $results+= [pscustomobject]@{ file=$name; status=$status; expected=$wanted; actual=$actual }
}
$matches=@($results | Where-Object {$_.status -eq 'identical'}).Count
$report=[pscustomobject]@{
  schemaVersion=1
  reference='Recovered layout-test candidate; NOT a verified production source'
  total=$names.Count
  identical=$matches
  mismatches=$names.Count-$matches
  results=@($results)
}
# Only one JSON document, no file content or personal directory path.
$report | ConvertTo-Json -Depth 5 -Compress
if($FailOnMismatch -and $matches -ne $names.Count){throw 'Windows baseline differs from recovered candidate; do not overwrite it'}
