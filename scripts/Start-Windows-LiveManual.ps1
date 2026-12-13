#requires -Version 5.1
<# Launch the TEST host only. No install, no autostart, no clipboard capture.
   -Live is explicit and still requires a fresh YES prompt inside the host.
#>
[CmdletBinding(DefaultParameterSetName='Demo')]
param(
 [Parameter(ParameterSetName='Live')][switch]$Live,
 [Parameter(ParameterSetName='OpenAITest')][switch]$OpenAITest,
 [Parameter(ParameterSetName='Desktop')][ValidateSet('Demo','Live')][string]$DesktopMode,
 [switch]$FullPreflight
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$isHiddenHost = [string]$env:FF_HIDDEN_HOST -eq '1'
try {
# Always check local dependencies and PowerShell syntax before creating the UI.
# The preflight is read-only and makes no Fireflies/OpenAI requests.
$preflight = Join-Path $root 'scripts\Preflight-Windows.ps1'
try {
 $global:LASTEXITCODE = 0
 $useFullPreflight = [bool]$FullPreflight -or ([string]$env:FF_FULL_PREFLIGHT -eq '1')
 $preflightJson = if ($useFullPreflight) { & $preflight } else { & $preflight -Fast }
 if ($LASTEXITCODE -ne 0) { throw 'Preflight returned a failure.' }
 $preflightReport = $preflightJson | ConvertFrom-Json -ErrorAction Stop
 if ($preflightReport.check -ne 'ff_windows_offline_preflight' -or $preflightReport.ready -ne $true) { throw 'Preflight is not ready.' }
} catch {
 throw 'Nie uruchomiono Ff Assistant: preflight niezaliczony. Uruchom RUN-WINDOWS-PREFLIGHT.cmd aby zobaczyć przyczynę.'
}
$entry = Join-Path $root 'apps\desktop-windows-test\FirefliesGPT.ps1'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Brak wersji testowej Ff Assistant' }
$args = @('-NoLogo','-NoProfile','-STA','-File',$entry)
if ($isHiddenHost) { $args = @('-WindowStyle','Hidden') + $args }
if ($Live) {
 foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
   throw ('Brak ' + $name + '. Nie uruchomiono sesji.')
  }
 }
 $args += '-AllowLive'
}
if ($OpenAITest) {
 foreach ($name in @('OPENAI_API_KEY','FF_LIVE_BUDGET_FILE','FF_OPENAI_MODEL')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
   $value=[Environment]::GetEnvironmentVariable($name,'User')
   if (-not [string]::IsNullOrWhiteSpace($value)) { [Environment]::SetEnvironmentVariable($name,$value,'Process') }
  }
 }
 if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('FF_LIVE_BUDGET_FILE','Process'))) {
  [Environment]::SetEnvironmentVariable('FF_LIVE_BUDGET_FILE',(Join-Path $root 'config\openai-test-budget-2026-11-23.json'),'Process')
 }
 foreach ($name in @('OPENAI_API_KEY','FF_LIVE_BUDGET_FILE')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
   throw ('Brak ' + $name + '. Nie uruchomiono testu OpenAI.')
  }
 }
 $args += '-OpenAITest'
}
if ($DesktopMode) {
 if ($DesktopMode -eq 'Live') {
  foreach ($name in @('OPENAI_API_KEY','FF_LIVE_BUDGET_FILE','FF_OPENAI_MODEL')) {
   if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
    $value=[Environment]::GetEnvironmentVariable($name,'User')
    if (-not [string]::IsNullOrWhiteSpace($value)) { [Environment]::SetEnvironmentVariable($name,$value,'Process') }
   }
  }
  $ffEnsure = Join-Path $root 'scripts\Start-FirefliesWithFlag.ps1'
  if ((Test-Path -LiteralPath $ffEnsure -PathType Leaf) -and [string]$env:FF_SKIP_FIREFLIES_FLAG_LAUNCH -ne '1') {
   try { & $ffEnsure -EnsureOnly } catch { Write-Warning ('Start Fireflies FF-011 pominiety: ' + [string]$_.Exception.Message) }
  }
 }
 $args += @('-DesktopMode',$DesktopMode)
}
# The desktop shortcut already starts Windows PowerShell with -STA. Use the
# current process in that case. Other callers can still rely on the STA child.
if ($DesktopMode -eq 'Live' -and [Threading.Thread]::CurrentThread.ApartmentState -eq 'STA') {
 $global:LASTEXITCODE = 0
 & $entry -DesktopMode $DesktopMode
} else {
 & powershell.exe @args
}
if ($LASTEXITCODE -ne 0) { throw ('Host Windows zakończył działanie: '+$LASTEXITCODE) }
} catch {
 if ($isHiddenHost) {
  try {
   Add-Type -AssemblyName System.Windows.Forms
   [void][Windows.Forms.MessageBox]::Show(([string]$_.Exception.Message), 'FF Assistant', [Windows.Forms.MessageBoxButtons]::OK, [Windows.Forms.MessageBoxIcon]::Error)
  } catch {}
 }
 throw
}
