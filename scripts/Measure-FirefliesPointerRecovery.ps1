#requires -Version 5.1
# FF-011: one passive observation; no Fireflies state is changed.
# 0.8.3-p0.11: on Windows (25.11.2026, p0.10) the start check stopped at recording_unconfirmed with
# the pill grey, so no phase ran. The check now records what UI Automation sees (counts and flags
# only) and, when exactly one visible Live Assist window with a valid handle is collapsed or its
# controls are not exposed, still runs the passive phases ('window_only'). Whether the recording
# controls reappear in UIA once the pill looks normal again is itself evidence for FF-011.
$ErrorActionPreference = 'Stop'

function Get-FfPointerAnchor {
    $ids = @(Get-FfProcessIds)
    if (!$ids.Count) { return @{ code = 'fireflies_not_running' } }
    $windows = @(Get-FfLiveAssistWindows $ids)
    if (!$windows.Count) { return @{ code = 'live_assist_missing'; reason = (Get-FfNoWindowDetail $ids) } }
    if ($windows.Count -ne 1) { return @{ code = 'multiple_live_assist' } }
    $window = $windows[0]
    $button = [System.Windows.Automation.ControlType]::Button
    $tab = [System.Windows.Automation.ControlType]::TabItem
    $hwnd = Get-FfWindowHandle $window
    $windowId = Get-FfRuntimeId $window
    if ($hwnd -eq [IntPtr]::Zero -or ![FfPaintWin32]::IsWindow($hwnd) -or !$windowId) {
        return @{ code = 'target_unconfirmed' }
    }
    $stop = @(Find-FfNamed $window 'Stop recording' | Where-Object { $_.Current.ControlType -eq $button })
    $panelVisible = 0
    foreach ($name in @('Transcript', 'Search', 'Copy')) {
        $panelVisible += @(Find-FfNamed $window $name | Where-Object {
            ($_.Current.ControlType -eq $button -or $_.Current.ControlType -eq $tab) -and !$_.Current.IsOffscreen
        }).Count
    }
    $notes = @(Find-FfNamed $window 'Notes' | Where-Object { $_.Current.IsEnabled -and $null -ne (Get-FfToggle $_) })
    # Counts and flags only: no names, titles, text or identifiers leave this function's uia field.
    $uia = [ordered]@{
        stop = [int]$stop.Count
        stopEnabled = $(if ($stop.Count -eq 1) { [int][bool]$stop[0].Current.IsEnabled } else { -1 })
        stopOffscreen = $(if ($stop.Count -eq 1) { [int][bool]$stop[0].Current.IsOffscreen } else { -1 })
        notes = [int]$notes.Count
        panelVisible = [int]$panelVisible
        nodes = [int]$window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition).Count
    }
    if ($panelVisible) { return @{ code = 'not_collapsed'; uia = $uia } }
    $anchor = @{ code = 'window_only'; reason = $null; hwnd = $hwnd; windowId = $windowId; ids = $ids; uia = $uia; target = $null }
    if ($stop.Count -ne 1 -or $uia.stopEnabled -ne 1) { $anchor.reason = 'recording_unconfirmed'; return $anchor }
    if ($notes.Count -ne 1) { $anchor.reason = 'collapse_unconfirmed'; return $anchor }
    $anchor.code = 'collapsed'
    $anchor.target = @{ pid = [int]$window.Current.ProcessId; windowId = $windowId; recordingId = (Get-FfRuntimeId $stop[0]) }
    return $anchor
}

function Get-FfPointerSample {
    param([IntPtr]$Hwnd)
    $p = New-Object FfPointerDiagWin32+POINT
    $r = New-Object FfPaintWin32+RECT
    if (![FfPointerDiagWin32]::GetCursorPos([ref]$p)) { return @{ kind = 'unknown' } }
    if (![FfPaintWin32]::IsWindow($Hwnd) -or ![FfPaintWin32]::GetWindowRect($Hwnd, [ref]$r) -or
        $r.Right -le $r.Left -or $r.Bottom -le $r.Top) { return @{ kind = 'unknown'; point = $p } }
    $inRect = ($p.X -ge $r.Left -and $p.X -lt $r.Right -and $p.Y -ge $r.Top -and $p.Y -lt $r.Bottom)
    $hit = [FfPointerDiagWin32]::WindowFromPoint($p)
    $kind = 'unknown'
    if ($hit -ne [IntPtr]::Zero) {
        if ($hit -eq $Hwnd -or [FfPointerDiagWin32]::IsChild($Hwnd, $hit) -or [FfPointerDiagWin32]::IsChild($hit, $Hwnd)) {
            $kind = 'target'
        } else {
            $class = [Text.StringBuilder]::new(256)
            if ([FfPointerDiagWin32]::GetClassName($hit, $class, $class.Capacity) -gt 0) {
                $kind = if ($class.ToString() -ceq 'FirefliesDockGlassUnderlay') { 'underlay' }
                        elseif ($inRect) { 'rect_only' } else { 'outside' }
            }
        }
    }
    return @{ kind = $kind; point = $p; inRect = $inRect }
}

function Measure-FfPointerPhase {
    param($Phase, [IntPtr]$Hwnd, $Session)
    Write-Host $Phase.cue
    $end = $Session.clock.ElapsedMilliseconds + $Phase.ms
    $m = [ordered]@{
        samples = 0; maxGapMs = 0; moved = $false; boundaryMoved = $false
        firstOutside = $false; lastOutside = $false; outsideSamples = 0; unknownSamples = 0
        rectSamples = 0; targetHitSamples = 0; underlayHitSamples = 0; qualified = $false
    }
    do {
        $sample = Get-FfPointerSample $Hwnd
        $now = $Session.clock.ElapsedMilliseconds
        $m.samples++
        if ($null -ne $Session.last) {
            $m.maxGapMs = [Math]::Max($m.maxGapMs, ($now - $Session.at))
            $lastPoint = $Session.last.point
            if ($null -ne $lastPoint -and $null -ne $sample.point -and
                ($sample.point.X -ne $lastPoint.X -or $sample.point.Y -ne $lastPoint.Y)) {
                if ($m.samples -eq 1) { $m.boundaryMoved = $true } else { $m.moved = $true }
            }
        }
        $Session.last = $sample
        $Session.at = $now
        $m.lastOutside = ($sample.kind -eq 'outside')
        if ($m.samples -eq 1) { $m.firstOutside = $m.lastOutside }
        if ($sample.inRect) { $m.rectSamples++ }
        switch ($sample.kind) {
            'outside' { $m.outsideSamples++ }
            'target' { $m.targetHitSamples++ }
            'underlay' { $m.underlayHitSamples++ }
            'unknown' { $m.unknownSamples++ }
        }
        $remaining = $end - $Session.clock.ElapsedMilliseconds
        if ($remaining -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(60, $remaining)) }
    } while ($remaining -gt 0)

    if ($m.samples -ge 2 -and $m.maxGapMs -le 250 -and !$m.unknownSamples -and !$m.boundaryMoved) {
        switch ($Phase.key) {
            'idle' { $m.qualified = (!$m.moved -and $m.outsideSamples -eq $m.samples) }
            'move_outside' { $m.qualified = ($m.moved -and $m.outsideSamples -eq $m.samples) }
            'enter_leave' { $m.qualified = ($m.moved -and $m.firstOutside -and $m.targetHitSamples -gt 0 -and $m.lastOutside) }
        }
    }
    return $m
}

function Read-FfPillLook {
    param([string]$When)
    switch (([string](Read-Host "$When [s=szara, n=normalna, i=inna/chwilowa, ?=nie wiem]")).Trim().ToLowerInvariant()) {
        's' { return 'grey' }
        'n' { return 'normal' }
        'i' { return 'other' }
        default { return 'unknown' }
    }
}

function Get-FfPointerDecision {
    param($Report)
    if ($Report.postflight -notin @('collapsed_same', 'same_window')) { return 'target_unconfirmed' }
    $looks = $Report.looks
    $phases = $Report.phases
    # Grey when first asked, normal at the start of phase 1: in between only Enter in this console,
    # one read-only UIA probe of Live Assist and about a second passed. No pointer was involved.
    if ($looks.initial -eq 'grey' -and $looks.before -eq 'normal') { return 'recovered_before_phases' }
    if ($looks.before -eq 'normal') { return 'normal_at_start' }
    if ($looks.before -ne 'grey') { return 'inconclusive' }
    if (!$phases.idle.qualified) { return 'idle_unconfirmed' }
    if ($looks.idle -eq 'normal') { return 'recovered_idle' }
    if ($looks.idle -ne 'grey') { return 'inconclusive' }
    if (!$phases.move_outside.qualified) { return 'outside_unconfirmed' }
    if ($looks.move_outside -eq 'normal') { return 'recovered_outside' }
    if ($looks.move_outside -ne 'grey') { return 'inconclusive' }
    if (!$phases.enter_leave.qualified) { return 'enter_unconfirmed' }
    if ($looks.enter_leave -eq 'normal') { return 'recovered_enter_leave' }
    if ($looks.enter_leave -eq 'grey') { return 'grey_throughout' }
    return 'inconclusive'
}

# Short Polish hint (no diacritics) for a start check that did not allow the phases.
function Get-FfPointerStartHint {
    param([string]$Code)
    switch ($Code) {
        'fireflies_not_running' { return 'Fireflies Desktop nie dziala.' }
        'live_assist_missing' { return 'Nie widac okna Live Assist (pastylki). Sprawdz, czy nagranie testowe trwa.' }
        'multiple_live_assist' { return 'Widac kilka okien Live Assist. Zostaw jedno nagranie.' }
        'not_collapsed' { return 'Panel jest rozwiniety. Zwin go przyciskiem Notes i uruchom pomiar ponownie.' }
        'target_unconfirmed' { return 'Nie udalo sie potwierdzic okna pastylki.' }
        default { return '' }
    }
}

function Save-FfPointerReport {
    param($Report)
    $dir = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
    [void][IO.Directory]::CreateDirectory($dir)
    $name = 'pill-pointer-diag-' + [Guid]::NewGuid().ToString('N') + '.json'
    $path = Join-Path $dir $name
    $bytes = [Text.Encoding]::ASCII.GetBytes(($Report | ConvertTo-Json -Depth 6))
    $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew)
    try { $file.Write($bytes, 0, $bytes.Length) } finally { $file.Dispose() }
    Write-Host ('Raport: ' + $path)
}

Write-Host 'FF-011: jedna bierna obserwacja. Nie wywolujemy usterki i nie naprawiamy pastylki.'
Write-Host 'Ustaw konsole tak, by widziec cala zwinieta pastylke. Zacznij z kursorem daleko od niej (np. na dole ekranu).'
Write-Host 'Podczas faz nie klikaj ani nie przelaczaj okien. Zapamietaj wyglad na starcie i na koncu kazdej fazy.'
Write-Host 'Ctrl+C przerywa tylko pomiar, bez zmian w Fireflies. Jesli UIA nie wraca, zamknij konsole diagnostyki.'
$confirmed = [string](Read-Host 'Czy trwa jedno TESTOWE nagranie ze zwinieta pastylka? t=tak, inne=zakoncz')
if ($confirmed.Trim() -ne 't') { exit 1 }

$report = [ordered]@{
    schema = 2; preflight = 'not_checked'; preflightReason = $null; postflight = 'not_checked'; postflightReason = $null
    testRecordingConfirmed = $true; uiaBefore = $null; uiaAfter = $null
    underlayBefore = -1; underlayAfter = -1; physicalDpi = $false
    phases = [ordered]@{}; looks = [ordered]@{}; decision = 'not_run'
}
# First rating before any UI Automation call of this script, so a later change can be told apart.
Write-Host 'Nie ruszaj mysza. Odpowiadaj tylko klawiatura.'
$report.looks['initial'] = Read-FfPillLook 'Jak wyglada pastylka TERAZ, zanim program jej dotknie'
$rc = 1
try {
    . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
    . (Join-Path $PSScriptRoot 'FirefliesVisual.ps1')
    Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FfPointerDiagWin32 {
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
}
'@
    $before = Get-FfPointerAnchor
    $report.preflight = $before.code
    $report.preflightReason = $before.reason
    $report.uiaBefore = $before.uia
    if ($before.code -eq 'window_only') {
        Write-Host ('UIA nie potwierdza kontrolek pastylki (' + $before.reason + '). Pomiar biegnie dalej; to tez jest wynik.')
    }
    $startHint = Get-FfPointerStartHint $before.code
    if ($startHint) { Write-Host $startHint }
    if ($before.code -in @('collapsed', 'window_only')) {
        $report.underlayBefore = Get-FfUnderlayCount $before.ids
        $plan = @(
            @{ key = 'idle'; ms = 5000; cue = '1/3 (5 s) Patrz na pastylke TERAZ. Nie ruszaj kursorem. Zapamietaj wyglad pod koniec.' }
            @{ key = 'move_outside'; ms = 6000; cue = '2/3 (6 s) Porusz kursorem daleko od pastylki, zatrzymaj go tam. Obserwuj wyglad.' }
            @{ key = 'enter_leave'; ms = 8000; cue = '3/3 (8 s) Najedz na sama pastylke na ok. 1 s, zjedz daleko, zatrzymaj sie. Obserwuj bez klikania.' }
        )
        $session = @{ clock = [Diagnostics.Stopwatch]::StartNew(); last = $null; at = 0 }
        $previousDpi = Use-FfPhysicalPixels
        try {
            $report.physicalDpi = ($previousDpi -ne [IntPtr]::Zero)
            foreach ($phase in $plan) {
                $report.phases[$phase.key] = Measure-FfPointerPhase $phase $before.hwnd $session
            }
        } finally { Undo-FfPhysicalPixels $previousDpi }
        Write-Host 'Koniec ruchu. Podaj oceny zapamietane podczas pomiaru, nie oceniaj ponownie po najechaniu.'
        try { $after = Get-FfPointerAnchor } catch { $after = @{ code = 'probe_failed' } }
        $report.postflight = $after.code
        $report.postflightReason = $after.reason
        $report.uiaAfter = $after.uia
        if ($after.code -in @('collapsed', 'window_only')) {
            if ($after.hwnd -eq $before.hwnd -and [string]$after.windowId -eq [string]$before.windowId) {
                $report.postflight = $(if ($before.code -eq 'collapsed' -and $after.code -eq 'collapsed' -and
                    (Test-FfSameTarget $before.target $after.target)) { 'collapsed_same' } else { 'same_window' })
                $report.underlayAfter = Get-FfUnderlayCount $after.ids
            } else { $report.postflight = 'target_changed' }
        }
        $report.looks['before'] = Read-FfPillLook 'Na starcie przed ruchem'
        $report.looks['idle'] = Read-FfPillLook 'Pod koniec bez ruchu'
        $report.looks['move_outside'] = Read-FfPillLook 'Pod koniec po ruchu daleko od pastylki'
        $report.looks['enter_leave'] = Read-FfPillLook 'Pod koniec po najechaniu i zjechaniu'
        $report.decision = Get-FfPointerDecision $report
        $rc = 0
    }
} catch { $report.decision = 'measurement_failed' }
Write-Host ('Start: ' + $report.preflight + '; koniec: ' + $report.postflight + '; wniosek: ' + $report.decision)
try { Save-FfPointerReport $report } catch { Write-Host 'Nie zapisano raportu.'; exit 1 }
exit $rc
