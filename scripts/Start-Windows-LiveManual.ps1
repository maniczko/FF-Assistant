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
if ([string]::IsNullOrWhiteSpace($env:FF_LAUNCH_T0_MS)) {
 $env:FF_LAUNCH_T0_MS = [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}
$root = Split-Path -Parent $PSScriptRoot
# Monotonic elapsed times only. Nothing here records commands, contacts or transcripts.
$global:FfBootClock = [Diagnostics.Stopwatch]::StartNew()
$global:FfBootStages = [ordered]@{}
$global:FfBootPrepared = $false
$global:FfBootBudgetReady = $false
$global:FfActivateName = ''
$isHiddenHost = [string]$env:FF_HIDDEN_HOST -eq '1'
try {
function Stop-FfDesktopLiveInstances {
 $hasExisting = $false
 $exM = $null
 try {
  if ([Threading.Mutex]::TryOpenExisting('Local\FfAssistant-P0', [ref]$exM)) {
   $hasExisting = $true
   $exM.Dispose()
  }
 } catch {}
 if (-not $hasExisting) { return }

 $oldProcs = @()
 $orphanNodes = @()
 try {
  $oldProcs = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction Stop | Where-Object {
   $_.ProcessId -ne $PID -and
   $_.CommandLine -match '(?:Start-Windows-LiveManual|FirefliesGPT)\.ps1' -and
   $_.CommandLine -match 'DesktopMode(?:\s+|:)[''"]?Live[''"]?'
  })
  $orphanNodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object {
   $_.CommandLine -match 'live-manual\.mjs' -and $_.CommandLine -match '--desktop(?:\s|$)'
  })
 } catch {
  $oldProcs = @()
  $orphanNodes = @()
 }
 if (-not $hasExisting -and $oldProcs.Count -eq 0 -and $orphanNodes.Count -eq 0) { return }

 $ev = $null
 try {
  if ([Threading.EventWaitHandle]::TryOpenExisting('Local\FfAssistant-P0-Shutdown', [ref]$ev)) {
   [void]$ev.Set()
   $ev.Dispose()
   $ev = $null
  }
 } catch {}

 $oldPids = @($oldProcs | ForEach-Object { [int]$_.ProcessId })
 foreach ($oldPid in $oldPids) {
  try {
   $p = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
   if ($null -ne $p -and $p.MainWindowHandle -ne [IntPtr]::Zero) {
    [void]$p.CloseMainWindow()
   }
  } catch {}
 }

 $deadline = [DateTime]::UtcNow.AddMilliseconds(2500)
 while ([DateTime]::UtcNow -lt $deadline) {
  $alive = @($oldPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  $mCheck = $null
  $mBusy = $false
  try {
   if ([Threading.Mutex]::TryOpenExisting('Local\FfAssistant-P0', [ref]$mCheck)) {
    $mBusy = $true
    $mCheck.Dispose()
   }
  } catch {}
  if ($alive.Count -eq 0 -and -not $mBusy) { break }
  Start-Sleep -Milliseconds 100
 }

 foreach ($oldPid in $oldPids) {
  try {
   $childNodes = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $oldPid + " AND Name='node.exe'") -ErrorAction SilentlyContinue)
   foreach ($cn in $childNodes) {
    if ($cn.CommandLine -match 'live-manual\.mjs') {
     Stop-Process -Id ([int]$cn.ProcessId) -Force -ErrorAction SilentlyContinue
    }
   }
   if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {
    Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
   }
  } catch {}
 }

 $leftoverWorkers = @()
 try {
  $leftoverWorkers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='powershell.exe'" -ErrorAction Stop | Where-Object {
   $_.ProcessId -ne $PID -and (
    ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'live-manual\.mjs' -and $_.CommandLine -match '--desktop(?:\s|$)') -or
    ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'FirefliesCaptureWorker\.ps1')
   )
  })
 } catch { $leftoverWorkers = @() }
 foreach ($lw in $leftoverWorkers) {
  Stop-Process -Id ([int]$lw.ProcessId) -Force -ErrorAction SilentlyContinue
 }

 $mDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
 while ([DateTime]::UtcNow -lt $mDeadline) {
  $m = $null
  try {
   if (-not [Threading.Mutex]::TryOpenExisting('Local\FfAssistant-P0', [ref]$m)) { break }
   $m.Dispose()
  } catch { break }
  Start-Sleep -Milliseconds 100
 }
}

if ($DesktopMode -eq 'Live') {
 if (!$FullPreflight -and !$env:FF_INSTANCE_MUTEX_NAME -and !$env:FF_STARTUP_BENCH_EXIT -and $env:FF_FULL_PREFLIGHT -ne '1') {
  # Only reuse an instance launched from this installation. Other versions retain the existing upgrade flow.
  $global:FfActivateName = 'Local\FfAssistant-Show-' + [IO.Path]::GetFullPath($root).ToUpperInvariant().Replace('\','|')
  $existing = $null
  try {
   if ([Threading.EventWaitHandle]::TryOpenExisting($global:FfActivateName,[ref]$existing)) {
    if ($existing.Set()) { return }
   }
  } catch {} finally { if ($existing) { $existing.Dispose() } }
 }
 Stop-FfDesktopLiveInstances
}
$global:FfBootStages.instance_ms = $global:FfBootClock.ElapsedMilliseconds

# Always check local dependencies and PowerShell syntax before creating the UI.
# The preflight is read-only and makes no Fireflies/OpenAI requests.
$useFullPreflight = [bool]$FullPreflight -or ([string]$env:FF_FULL_PREFLIGHT -eq '1')
$fastDesktopReady = $false
if ($DesktopMode -and -not $useFullPreflight) {
 $reqFiles = @('apps\desktop-windows-test\FirefliesGPT.ps1', 'apps\desktop-windows-test\LiveManualUi.ps1', 'integration\live-manual.mjs', 'modules\live-copilot\SHA256SUMS.txt', 'integration\live\manual-hint-service.mjs')
 $fastDesktopReady = ($PSVersionTable.PSVersion.Major -eq 5) -and ($null -ne (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue))
 if ($fastDesktopReady) {
  foreach ($req in $reqFiles) {
   if (-not [IO.File]::Exists((Join-Path $root $req))) { $fastDesktopReady = $false; break }
  }
 }
}
if (-not $fastDesktopReady) {
 $preflight = Join-Path $root 'scripts\Preflight-Windows.ps1'
 try {
  $global:LASTEXITCODE = 0
  $preflightJson = if ($useFullPreflight) { & $preflight } else { & $preflight -Fast }
  if ($LASTEXITCODE -ne 0) { throw 'Preflight returned a failure.' }
  $preflightReport = $preflightJson | ConvertFrom-Json -ErrorAction Stop
  if ($preflightReport.check -ne 'ff_windows_offline_preflight' -or $preflightReport.ready -ne $true) { throw 'Preflight is not ready.' }
 } catch {
  throw 'Nie uruchomiono Ff Assistant: preflight niezaliczony. Uruchom RUN-WINDOWS-PREFLIGHT.cmd aby zobaczyć przyczynę.'
 }
}
$global:FfBootStages.preflight_ms = $global:FfBootClock.ElapsedMilliseconds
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
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('FF_CAPTURE_DIAG_LOG', 'Process')) -and $env:LOCALAPPDATA) {
   [Environment]::SetEnvironmentVariable('FF_CAPTURE_DIAG_LOG', (Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'fireflies-capture-diag.jsonl'), 'Process')
  }
  foreach ($name in @('OPENAI_API_KEY','FF_LIVE_BUDGET_FILE','FF_OPENAI_MODEL')) {
   if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
    $value=[Environment]::GetEnvironmentVariable($name,'User')
    if (-not [string]::IsNullOrWhiteSpace($value)) { [Environment]::SetEnvironmentVariable($name,$value,'Process') }
   }
  }
  $lifecycleHelper = Join-Path $root 'scripts\FfProcessLifecycle.ps1'
  if (Test-Path -LiteralPath $lifecycleHelper -PathType Leaf) {
   try {
    . $lifecycleHelper
    [void](Clear-FfCoachPendingHandoff)
    [void](Invoke-FfPendingAudioDuckCleanup -Root $root)
    $global:FfBootPrepared = $true
   } catch {}
  }
  $commandsHelper = Join-Path $root 'apps\desktop-windows-test\Commands.ps1'
  if (Test-Path -LiteralPath $commandsHelper -PathType Leaf) {
   try {
    . $commandsHelper
    [void](Initialize-FfUserBudgetConfig -Root $root)
    $global:FfBootBudgetReady = $true
   } catch {}
  }
  # Let Windows paint the main form before starting the auxiliary PowerShell process.
  $global:FfAfterPaintEnsure = {
  $ffEnsure = Join-Path $root 'scripts\Start-FirefliesWithFlag.ps1'
  if ((Test-Path -LiteralPath $ffEnsure -PathType Leaf) -and [string]$env:FF_SKIP_FIREFLIES_FLAG_LAUNCH -ne '1') {
   try {
    Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ffEnsure + '" -EnsureOnly') -WindowStyle Hidden | Out-Null
    [Environment]::SetEnvironmentVariable('FF_ENSURE_FIREFLIES_DONE', '1', 'Process')
   } catch {}
  }
  }.GetNewClosure()
  if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { & $global:FfAfterPaintEnsure; $global:FfAfterPaintEnsure = $null }
 }
 $args += @('-DesktopMode',$DesktopMode)
}
# The desktop shortcut already starts Windows PowerShell with -STA. Use the
# current process in that case. Other callers can still rely on the STA child.
if ($DesktopMode -and [Threading.Thread]::CurrentThread.ApartmentState -eq 'STA') {
 $global:FfBootStages.host_ms = $global:FfBootClock.ElapsedMilliseconds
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
