#requires -Version 5.1
<#
Sends only synthetic events through Node->PowerShell JSON, never Fireflies/OpenAI.
No UI or clipboard mutation. Prints one schema-checked object.
#>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$nodeCmd=Get-Command node.exe -ErrorAction SilentlyContinue
if(-not $nodeCmd){$nodeCmd=Get-Command node -ErrorAction Stop}
$bridge=Join-Path $PSScriptRoot 'mock-hint.mjs'
if(-not (Test-Path -LiteralPath $bridge)){throw 'Missing mock-hint.mjs'}
$resultText=(& $nodeCmd.Source $bridge | Out-String).Trim()
if($LASTEXITCODE -ne 0){throw 'Node mock bridge failed'}
if([string]::IsNullOrWhiteSpace($resultText)){throw 'Empty mock response'}
$hint=$resultText | ConvertFrom-Json
if($hint.schemaVersion -ne 1 -or $hint.type -ne 'hint.ready' -or
   [string]::IsNullOrWhiteSpace($hint.shortAnswer) -or
   $hint.origin -ne 'synthetic-fixture-only'){
  throw 'Invalid mock bridge response'
}
if($hint.stale){throw 'Stale mock response'}
Write-Output $hint
