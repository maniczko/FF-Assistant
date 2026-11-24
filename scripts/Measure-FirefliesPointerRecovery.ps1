#requires -Version 5.1
# FF-011: one passive observation; no Fireflies state is changed.
$ErrorActionPreference = 'Stop'

function Get-FfPointerAnchor {
    $ids = @(Get-FfProcessIds)
    if (!$ids.Count) { return @{ code = 'fireflies_not_running' } }
    $windows = @(Get-FfLiveAssistWindows $ids)
    if (!$windows.Count) { return @{ code = 'live_assist_missing' } }
    if ($windows.Count -ne 1) { return @{ code = 'multiple_live_assist' } }
    $window = $windows[0]
    $button = [System.Windows.Automation.ControlType]::Button
    $tab = [System.Windows.Automation.ControlType]::TabItem
    $stop = @(Find-FfNamed $window 'Stop recording' | Where-Object { $_.Current.ControlType -eq $button })
    if ($stop.Count -ne 1 -or !$stop[0].Current.IsEnabled) { return @{ code = 'recording_unconfirmed' } }
    foreach ($name in @('Transcript', 'Search', 'Copy')) {
        $visible = @(Find-FfNamed $window $name | Where-Object {
            ($_.Current.ControlType -eq $button -or $_.Current.ControlType -eq $tab) -and !$_.Current.IsOffscreen
        })
        if ($visible.Count) { return @{ code = 'not_collapsed' } }
    }
    $notes = @(Find-FfNamed $window 'Notes' | Where-Object { $_.Current.IsEnabled -and $null -ne (Get-FfToggle $_) })
    if ($notes.Count -ne 1) { return @{ code = 'collapse_unconfirmed' } }
    $hwnd = Get-FfWindowHandle $window
    $windowId = Get-FfRuntimeId $window
    $recordingId = Get-FfRuntimeId $stop[0]
    if ($hwnd -eq [IntPtr]::Zero -or ![FfPaintWin32]::IsWindow($hwnd) -or !$windowId -or !$recordingId) {
        return @{ code = 'target_unconfirmed' }
    }
    return @{
        code = 'collapsed'; hwnd = $hwnd; ids = $ids
        target = @{ pid = [int]$window.Current.ProcessId; windowId = $windowId; recordingId = $recordingId }
    }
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
    if ($Report.postflight -ne 'collapsed_same') { return 'target_unconfirmed' }
    $looks = $Report.looks
    $phases = $Report.phases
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
    schema = 1; preflight = 'not_checked'; postflight = 'not_checked'; testRecordingConfirmed = $true
    underlayBefore = -1; underlayAfter = -1; physicalDpi = $false
    phases = [ordered]@{}; looks = [ordered]@{}; decision = 'not_run'
}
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
    if ($before.code -eq 'collapsed') {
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
        if ($after.code -eq 'collapsed') {
            if ($after.hwnd -eq $before.hwnd -and (Test-FfSameTarget $before.target $after.target)) {
                $report.postflight = 'collapsed_same'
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
