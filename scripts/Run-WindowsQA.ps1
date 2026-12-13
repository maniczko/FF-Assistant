#requires -Version 5.1
<# Offline diagnostic runner: no Fireflies/OpenAI access, no changes to legacy app. #>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$node=Get-Command node.exe -ErrorAction SilentlyContinue
if($null -eq $node){
  foreach($relative in @('runtime\node-v22.16.0-win-x64\node.exe','runtime\node-v22.16.0-win-arm64\node.exe')){
    $exe=Join-Path $root $relative
    if(Test-Path -LiteralPath $exe -PathType Leaf){ $node=[pscustomobject]@{Source=$exe}; break }
  }
}
if($null -eq $node){
  Write-Host 'BRAK Node.js 20+. Diagnostyka nie moze wystartowac.' -ForegroundColor Red
  exit 2
}
try{
  $version=& $node.Source --version
  if($version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 20){ throw 'Node.js 20+ jest wymagany.' }
  $env:Path=(Split-Path -Parent $node.Source)+';'+$env:Path
  [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
  $OutputEncoding=[Console]::OutputEncoding
  & $node.Source (Join-Path $root 'ci\windows-qa.mjs')
  exit $LASTEXITCODE
}catch{
  Write-Host ('Nie udalo sie uruchomic diagnostyki: '+$_.Exception.Message) -ForegroundColor Red
  exit 1
}
