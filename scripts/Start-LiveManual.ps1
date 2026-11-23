#requires -Version 5.1
<#
FF-106/107 -- explicit manual text-mode CLI for testing, NOT an installer.
-Demo: synthetic data only, no API. -Live: requires conscious consent and
Fireflies + OpenAI access. Never store tokens in commands.json or CLI args.
#>
[CmdletBinding(DefaultParameterSetName='Demo')]
param(
 [Parameter(ParameterSetName='Demo')][switch]$Demo,
 [Parameter(ParameterSetName='Live',Mandatory=$true)][switch]$Live,
 [Parameter(ParameterSetName='Live',Mandatory=$true)][switch]$Consent,
 [Parameter(ParameterSetName='Live',Mandatory=$true)][switch]$SendToOpenAI
)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$entry=Join-Path $root 'integration\live-manual.mjs'
$node=Get-Command node.exe -ErrorAction SilentlyContinue
if(-not $node){throw 'Node.js >= 20 is required. No API call was made.'}
if(-not (Test-Path -LiteralPath $entry -PathType Leaf)){throw 'Live bridge missing.'}
if($Live){
 if(-not ($Consent -and $SendToOpenAI)){throw 'Live requires explicit -Consent and -SendToOpenAI.'}
 foreach($name in 'FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY'){
  if([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))){
   throw ('Missing '+$name+'. Nothing was sent.')
  }
 }
 Write-Host 'Live: active meeting transcript may be sent to OpenAI ONLY after typing hint. Ctrl+C/stop ends the process.'
 & $node.Source $entry --live --consent --send-to-openai
} else {
 Write-Host 'Offline demo: type hint, hint ask-risk, hint next-step, status, stop.'
 & $node.Source $entry --demo
}
if($LASTEXITCODE -ne 0){throw ('Manual live bridge exited with code '+$LASTEXITCODE)}
