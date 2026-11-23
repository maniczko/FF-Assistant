#requires -Version 5.1
<# Launch the TEST host only. No install, no autostart, no clipboard capture.
   -Live is explicit and still requires a fresh YES prompt inside the host.
#>
[CmdletBinding(DefaultParameterSetName='Demo')]
param(
 [Parameter(ParameterSetName='Live')][switch]$Live
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# Always check local dependencies and PowerShell syntax before creating the UI.
# The preflight is read-only and makes no Fireflies/OpenAI requests.
$preflight = Join-Path $root 'scripts\Preflight-Windows.ps1'
& powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preflight | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Nie uruchomiono Ff Assistant: preflight niezaliczony. Uruchom RUN-WINDOWS-PREFLIGHT.cmd aby zobaczyć przyczynę.' }
$entry = Join-Path $root 'apps\desktop-windows-test\FirefliesGPT.ps1'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Brak wersji testowej Ff Assistant' }
$args = @('-NoLogo','-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',$entry)
if ($Live) {
 foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
   throw ('Brak ' + $name + '. Nie uruchomiono sesji.')
  }
 }
 $args += '-AllowLive'
}
& powershell.exe @args
if ($LASTEXITCODE -ne 0) { throw ('Host Windows zakończył działanie: '+$LASTEXITCODE) }
