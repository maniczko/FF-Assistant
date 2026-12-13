#requires -Version 5.1
# Offline PowerShell 5.1 / WPF / DPAPI / Host Trigger latency benchmark (FF-148 / FF-156 / FF-170).
# ASCII-only source. Safe: no network, no Fireflies, no secrets kept.
param([ValidateRange(5, 50)][int]$Iterations = 20)
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required' }

$root = Split-Path -Parent $PSScriptRoot
$tLoad = [Diagnostics.Stopwatch]::StartNew()
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, PresentationFramework, PresentationCore, WindowsBase
. (Join-Path $root 'scripts\ApiSecretStore.ps1')
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
$tLoad.Stop()

function Get-BenchStats([double[]]$v) {
    $s = @($v | Sort-Object)
    $n = $s.Count
    $avg = if ($n) { ($s | Measure-Object -Average).Average } else { 0.0 }
    [ordered]@{
        n = $n
        avg = [Math]::Round($avg, 2)
        p50 = if ($n) { [Math]::Round($s[[int][Math]::Floor(($n - 1) * 0.5)], 2) } else { $null }
        p95 = if ($n) { [Math]::Round($s[[Math]::Min($n - 1, [int][Math]::Ceiling($n * 0.95) - 1)], 2) } else { $null }
        max = if ($n) { [Math]::Round($s[$n - 1], 2) } else { $null }
    }
}

# 1. DPAPI isolated read cost
$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-bench-ui-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $tmpDir -Force)
$tmpKey = Join-Path $tmpDir 'openai.dpapi'
$dpapiRead = [Collections.Generic.List[double]]::new()
try {
    $null = Save-FfOpenAiApiKey -ApiKey 'sk-bench-0123456789abcdefghijklmnopqrstuvwxyz' -SecretPath $tmpKey
    $null = Read-FfOpenAiApiKey -SecretPath $tmpKey
    for ($i = 0; $i -lt $Iterations; $i++) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $null = Read-FfOpenAiApiKey -SecretPath $tmpKey
        $sw.Stop()
        $dpapiRead.Add($sw.Elapsed.TotalMilliseconds)
    }
} finally {
    if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}

# 2. WPF Notice SetState + Present + MainSurface SyncState
$cmds = @(
    [pscustomobject]@{ Id = 'summarize'; Name = 'Podsumuj'; Shortcut = 'Ctrl+Alt+1' },
    [pscustomobject]@{ Id = 'answer-short'; Name = 'Odpowiedz krotko'; Shortcut = 'Ctrl+Alt+2' },
    [pscustomobject]@{ Id = 'translate-fr'; Name = 'Przetlumacz FR'; Shortcut = 'Ctrl+Alt+3' },
    [pscustomobject]@{ Id = 'assess-risk'; Name = 'Oszacuj ryzyko'; Shortcut = 'Ctrl+Alt+4' }
)
$tNotice = [Diagnostics.Stopwatch]::StartNew()
$n = New-FfWpfNotification -Desktop -OnCopy {} -OnFullResult {} -OnSwitchCommand {} -OnClose {}
& $n.SetCommands $cmds 'summarize' $true
& $n.Prepare
$tNotice.Stop()

$mdBody = "**Kluczowe ustalenia:**`n- Zespol zatwierdzil harmonogram wdrozenia na piatek.`n- Klient prosi o potwierdzenie budzetu.`n`n**Kolejne kroki:**`n- Wyslac podsumowanie po spotkaniu."
$setBusyT = [Collections.Generic.List[double]]::new()
$setReadyT = [Collections.Generic.List[double]]::new()
$presentT = [Collections.Generic.List[double]]::new()
# Warm-up
& $n.SetState 'Podsumuj' 'Pobieranie transkrypcji...' 'Fireflies Desktop' $false $false $true 'summarize' $false $false
& $n.SetState 'Podsumuj' $mdBody 'Fireflies Desktop' $true $true $false 'summarize' $true $true
for ($i = 0; $i -lt $Iterations; $i++) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $n.SetState 'Podsumuj' 'Pobieranie transkrypcji...' 'Fireflies Desktop' $false $false $true 'summarize' $false $false
    $sw.Stop(); $setBusyT.Add($sw.Elapsed.TotalMilliseconds)

    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $n.SetState 'Podsumuj' $mdBody 'Fireflies Desktop' $true $true $false 'summarize' $true $true
    $sw.Stop(); $setReadyT.Add($sw.Elapsed.TotalMilliseconds)

    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $n.Present
    $sw.Stop(); $presentT.Add($sw.Elapsed.TotalMilliseconds)
}
& $n.Close

$tMain = [Diagnostics.Stopwatch]::StartNew()
$m = New-FfWpfMainSurface -ModeBadgeText 'Desktop Demo' -IsDesktop $true -HasExport $true
& $m.SetCommands $cmds 'summarize'
$tMain.Stop()
$syncT = [Collections.Generic.List[double]]::new()
& $m.SyncState $true $false $true $true $false $true $false $false $false 'Gotowe.' '' $true 'sk-...1234'
for ($i = 0; $i -lt $Iterations; $i++) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $m.SyncState $true $false $true $true $false $true $false $false $false 'LIVE: odpowiedz gotowa i skopiowana.' '' $true 'sk-...1234'
    $sw.Stop(); $syncT.Add($sw.Elapsed.TotalMilliseconds)
}

# 3. End-to-end UI TriggerAsk -> Busy Card -> Ready in LiveManualUi (Desktop Demo Fast mode)
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(920, 620)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$form.Controls.AddRange(@($status, $preview))
$rows = New-Object 'System.Collections.Generic.List[object]'
$askToBusyT = [Collections.Generic.List[double]]::new()
$e2eWidgetT = [Collections.Generic.List[double]]::new()

$form.Show()
Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview -LatencySamples $rows
try {
    $start = $form.Controls.Find('FfLiveStartButton', $true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton', $true)[0]
    $fast = $form.Controls.Find('FfFastModeCheck', $true)[0]
    $wpf = $form.Tag.WpfNotification
    $start.PerformClick()
    $limit = [DateTime]::UtcNow.AddSeconds(10)
    while (-not $hint.Enabled -and [DateTime]::UtcNow -lt $limit) {
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 15
    }
    if (-not $hint.Enabled) { throw 'Desktop demo worker did not connect' }
    $fast.Checked = $true
    [Windows.Forms.Application]::DoEvents()
    $form.Tag.GetTriggerStats | Out-Null

    $runs = [Math]::Min(6, $Iterations)
    for ($k = 0; $k -lt $runs; $k++) {
        $prevCount = $rows.Count
        if ($k -gt 0) {
            Start-Sleep -Milliseconds 1250
            [Windows.Forms.Application]::DoEvents()
        } else {
            Start-Sleep -Milliseconds 400
        }
        $swAsk = [Diagnostics.Stopwatch]::StartNew()
        & $form.Tag.TriggerAsk 'answer-short'
        $swAsk.Stop()
        if ($k -ge 1) { $askToBusyT.Add($swAsk.Elapsed.TotalMilliseconds) }

        $waitUntil = [DateTime]::UtcNow.AddSeconds(8)
        while ($rows.Count -eq $prevCount -and [DateTime]::UtcNow -lt $waitUntil) {
            [Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 10
        }
        if ($rows.Count -eq $prevCount) { throw 'Timeout waiting for desktop demo trace' }
        if ($k -ge 1 -and $null -ne $rows[$rows.Count - 1].click_to_widget_ms) {
            $e2eWidgetT.Add([double]$rows[$rows.Count - 1].click_to_widget_ms)
        }
    }
} finally {
    $form.Close()
    $form.Dispose()
}

$out = [ordered]@{
    scope = 'offline_ui_wpf_benchmarks'
    powershell = $PSVersionTable.PSVersion.ToString()
    ps_load_scripts_ms = [Math]::Round($tLoad.Elapsed.TotalMilliseconds, 2)
    dpapi_read_file_ms = Get-BenchStats $dpapiRead.ToArray()
    wpf_notice_init_prepare_ms = [Math]::Round($tNotice.Elapsed.TotalMilliseconds, 2)
    wpf_notice_setstate_busy_ms = Get-BenchStats $setBusyT.ToArray()
    wpf_notice_setstate_ready_md_ms = Get-BenchStats $setReadyT.ToArray()
    wpf_notice_present_ms = Get-BenchStats $presentT.ToArray()
    wpf_main_init_ms = [Math]::Round($tMain.Elapsed.TotalMilliseconds, 2)
    wpf_main_syncstate_ms = Get-BenchStats $syncT.ToArray()
    desktop_demo_trigger_ask_busy_ms = Get-BenchStats $askToBusyT.ToArray()
    desktop_demo_click_to_widget_ms = Get-BenchStats $e2eWidgetT.ToArray()
    sample_trace_fields = if ($rows.Count -gt 0) { @($rows[$rows.Count - 1].PSObject.Properties | ForEach-Object { $_.Name }) } else { @() }
}
$out | ConvertTo-Json -Depth 5
