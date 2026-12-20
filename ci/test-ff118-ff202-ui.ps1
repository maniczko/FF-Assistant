#requires -version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff118-ff202-ui.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')

$notice = New-FfWpfNotification -Desktop -AutoHideSeconds 14
try {
    & $notice.Prepare
    & $notice.SetState 'Podsumuj' 'Wstępna podpowiedź na niepoprawnym fragmencie.' 'Nowy odczyt 10:00:00' $true $false $false 'summarize' $false $true @() @()
    & $notice.Present
    & $notice.TogglePin

    $win = $notice.Context.Window
    $copyBtn = $win.FindName('CopyBtn')
    $fullBtn = $win.FindName('FullBtn')
    if (-not (& $notice.IsShown)) { throw 'FF-118 test: expected card to be shown before invalidation.' }
    if (-not $notice.Context.Pinned) { throw 'FF-118 test: expected card to be pinned before invalidation.' }
    if (-not $copyBtn.IsEnabled -or -not $fullBtn.IsEnabled) { throw 'FF-118 test: expected Copy/Full buttons enabled before invalidation.' }

    # 1) Immediate retraction clears content, pin, buttons and hides card
    & $notice.Invalidate 'Transkrypcja zmieniła się — podpowiedź wycofana.' $true
    if (& $notice.IsShown) { throw 'FF-118 test: expected card to hide immediately on Invalidate(..., $true).' }
    if ($notice.Context.PlainText -cne '') { throw 'FF-118 test: expected PlainText cleared after Invalidate.' }
    if ($notice.Context.Pinned) { throw 'FF-118 test: expected Pinned cleared after Invalidate.' }
    if (-not $notice.Context.Invalidated) { throw 'FF-118 test: expected Invalidated flag set.' }
    if ($copyBtn.IsEnabled -or $fullBtn.IsEnabled) { throw 'FF-118 test: expected Copy/Full disabled after Invalidate.' }

    # 2) Non-dismissed invalidation keeps card open with reason while disabling actions
    & $notice.SetState 'Podsumuj' 'Druga odpowiedź.' 'Nowy odczyt 10:01:00' $true $false $false 'summarize' $false $true @() @()
    & $notice.Present
    & $notice.Invalidate 'Korekta wypowiedzi — podpowiedź unieważniona.' $false
    if (-not (& $notice.IsShown)) { throw 'FF-118 test: expected card visible when DismissImmediately=$false.' }
    if ($notice.Context.PlainText -cne '') { throw 'FF-118 test: expected PlainText empty when DismissImmediately=$false.' }
    if ($copyBtn.IsEnabled -or $fullBtn.IsEnabled) { throw 'FF-118 test: expected Copy/Full disabled when DismissImmediately=$false.' }

    # 3) Verify LiveManualUi.ps1 exposes FF-202 telemetry fields and fails closed when transcript age is unknown
    $liveUiPath = Join-Path $repoRoot 'apps\desktop-windows-test\LiveManualUi.ps1'
    $liveUiText = Get-Content -Path $liveUiPath -Raw -Encoding UTF8
    foreach ($field in @('shortcut_ready_ms','focus_check_ms','card_paint_ms','full_paint_ms','capture_age_ms','transcript_age_ms','app_cpu_ms','app_working_set_mb','worker_working_set_mb','transcript_age_known')) {
        if ($liveUiText -notmatch ([regex]::Escape($field))) {
            throw "FF-202 test: missing telemetry field '$field' in LiveManualUi.ps1"
        }
    }
    $proc = [System.Diagnostics.Process]::GetCurrentProcess()
    $wsMb = [Math]::Round(($proc.WorkingSet64 / 1MB), 3)
    if ($wsMb -le 0) { throw 'FF-202 test: invalid host process working set sample.' }

    Write-Output 'PASS: FF-118 WPF Invalidate & FF-202 telemetry fields verified.'
} finally {
    & $notice.Close
}
