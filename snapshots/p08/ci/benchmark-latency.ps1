#requires -Version 5.1
param([ValidateRange(1,50)][int]$Pairs = 20)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')

function Measure-Hint([int]$interval, [int]$delay, [switch]$CloseDuringHint) {
    $form = New-Object Windows.Forms.Form
    $status = New-Object Windows.Forms.Label
    $form.Controls.Add($status)
    $rows = New-Object 'System.Collections.Generic.List[object]'
    $timer = New-Object Windows.Forms.Timer
    $timer.Interval = 15
    $run = @{phase=0; error=$null; ready=$null; time=[Diagnostics.Stopwatch]::StartNew()}
    try {
        Register-FfLiveManualUi -Form $form -Status $status -Root $root -ActivePollMs $interval -LatencySamples $rows
        $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
        $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
        $timer.Add_Tick({
            try {
                if ($run.time.Elapsed.TotalSeconds -gt 12) { throw 'Benchmark timeout' }
                if ($run.phase -eq 0) {
                    $start.PerformClick()
                    $run.phase = 1
                } elseif ($run.phase -eq 1 -and $hint.Enabled) {
                    if ($null -eq $run.ready) { $run.ready = [Diagnostics.Stopwatch]::StartNew() }
                    if ($run.ready.Elapsed.TotalMilliseconds -lt $delay) { return }
                    $hint.PerformClick()
                    $run.phase = 2
                    if ($CloseDuringHint) { $form.Close() }
                } elseif ($run.phase -eq 2 -and $rows.Count -eq 1) {
                    $form.Close()
                }
            } catch {
                $run.error = $_.Exception.Message
                $form.Close()
            }
        }.GetNewClosure())
        $form.Add_Shown({ $timer.Start() }.GetNewClosure())
        [void]$form.ShowDialog()
    } finally {
        $timer.Stop()
        $timer.Dispose()
        $form.Dispose()
    }
    if ($run.error) { throw $run.error }
    if ($rows.Count -ne 1) { throw 'Expected exactly one measurement' }
    return $rows[0]
}

$before = New-Object 'System.Collections.Generic.List[object]'
$after = New-Object 'System.Collections.Generic.List[object]'
# One excluded warm-up per variant. Alternate order and vary the delay to avoid timer alignment.
$null = Measure-Hint 100 60
$null = Measure-Hint 25 60
for ($i=0; $i -lt $Pairs; $i++) {
    $delay = ($i * 37) % 133
    if ($i % 2 -eq 0) {
        $before.Add((Measure-Hint 100 $delay))
        $after.Add((Measure-Hint 25 $delay))
    } else {
        $after.Add((Measure-Hint 25 $delay))
        $before.Add((Measure-Hint 100 $delay))
    }
}
$abandoned = Measure-Hint 25 0 -CloseDuringHint
if ($abandoned.outcome -ne 'no_result' -or $null -ne $abandoned.click_to_widget_ms -or
    $null -ne $abandoned.generation_ms) { throw 'Abandoned request reported an unobserved stage' }
$ids = @{}
foreach ($row in @($before.ToArray()) + @($after.ToArray())) {
    if ($row.operation_id -notmatch '^[a-f0-9]{32}$' -or $ids.ContainsKey($row.operation_id)) { throw 'Invalid or duplicated diagnostic ID' }
    $ids[$row.operation_id] = $true
    if ($row.outcome -ne 'shown' -or $null -eq $row.click_to_widget_ms -or $null -eq $row.bridge_ms -or $null -eq $row.snapshot_ms) {
        throw ('Incomplete success sample: ' + ($row | ConvertTo-Json -Compress))
    }
    if ($null -ne $row.capture_ms -or $null -ne $row.restore_ms) { throw 'Unobserved stages reported' }
}
[ordered]@{
    scope = 'offline_winforms_modal_demo'
    windows = [Environment]::OSVersion.VersionString
    powershell = $PSVersionTable.PSVersion.ToString()
    pairs = $Pairs
    baseline_100ms = $before.ToArray()
    adaptive_25ms = $after.ToArray()
} | ConvertTo-Json -Depth 4
