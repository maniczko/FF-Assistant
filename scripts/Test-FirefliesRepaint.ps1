#requires -Version 5.1
<# FF-011 experiment (interactive, operator present). ASCII-only source.
   For each mode it opens the Fireflies panel through UI Automation (Notes), selects Transcript,
   closes the panel again (Notes), applies one repaint nudge and asks the operator whether the
   collapsed pill looks normal WITHOUT hovering it. It reads no transcript text, does not use the
   clipboard or the keyboard of other windows and never moves the real cursor. Next to each answer
   it records picture-comparison numbers of the collapsed pill (FirefliesVisual.ps1, numbers only),
   so that a later automatic freeze check can be calibrated against the operator's answers.
   Since 0.8.3-p0.7 the default run tests how long the panel stays open: 'none' keeps it open about
   0.5 s after Transcript is shown, 'long' about 2.5 s; neither applies a nudge. Windows 24.11.2026,
   Fireflies 2.0.9: none, redraw, framechanged and resize all left the pill grey (4 of 4), and in a
   later run 'none' and 'long' were grey 3/3 each. Since 0.8.3-p0.11 the default run alternates
   'walk' and 'long'. 'walk' performs, while Transcript is open, the same read-only UI Automation
   read as a capture (FirefliesTranscriptTokens.ps1); the text pieces stay in memory and only the
   reader's fixed-format code with a count leaves the cycle. Then the panel stays open as long as in
   'long'. Reason: every Windows run in which the pill stayed normal (5/5 and 2/2) included that
   read, every grey run lacked it. After each answer a read-only UIA snapshot (counts and flags) is
   taken and, for a grey pill, the operator is asked once more whether that snapshot changed it.
   Other modes: -Modes none,redraw,hover,hover-around. #>
[CmdletBinding()]
param([string]$OutFile = '', [ValidateSet('none','long','walk','redraw','framechanged','resize','hover','hover-around')][string[]]$Modes = @('walk', 'long', 'walk', 'long', 'walk', 'long'))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')
. (Join-Path $PSScriptRoot 'FirefliesRepaint.ps1')
. (Join-Path $PSScriptRoot 'FirefliesVisual.ps1')

function Wait-FfPanelState {
    param($Target, [string]$Panel, [string]$Tab = '', [int]$TimeoutMs = 4000)
    $end = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    do {
        Start-Sleep -Milliseconds 150
        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if ($now.ok -and (Test-FfSameTarget $now.target $Target) -and [string]$now.state.panel -eq $Panel -and
            (!$Tab -or [string]$now.state.tab -eq $Tab)) { return $now }
    } while ([DateTime]::UtcNow -lt $end)
    return $null
}

function Invoke-FfCycle {
    param([string]$Mode)
    $r = [ordered]@{ mode = $Mode; result = ''; detail = ''; nudge = ''; cursorOver = $false; answer = ''; visPre = ''; visPost = ''; open = ''; ul = ''; openVerified = $false; closeVerified = $false; cleanup = ''; walk = ''; uia = ''; afterProbe = '' }
    $dwellMs = $(if ($Mode -in @('long', 'walk')) { 2500 } else { 500 })
    $ids = @(Get-FfProcessIds)
    $start = Get-FfObservation -ProcessIds $ids
    if (!$start.ok) { $r.result = [string]$start.code; $r.detail = [string]$start.detail; return $r }
    if ([string]$start.state.panel -ne 'collapsed') { $r.result = 'not_collapsed_at_start'; return $r }
    $r.cursorOver = Test-FfCursorOverWindow $start.window
    # Picture of the normal collapsed pill (the operator has just unfrozen it), memory only.
    $base = Get-FfPillSignature -Window $start.window
    $ul0 = Get-FfUnderlayCount $ids
    $ul1 = -1
    $openedAt = $null
    $left = $null
    $collapseAttempted = $false
    try {
        if ($Mode -eq 'hover-around') {
            [void](Invoke-FfRepaintNudge -Window $start.window -Mode 'hover' -Phase 'enter')
            Start-Sleep -Milliseconds 300
        }
        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if (!$now.ok -or !(Test-FfSameTarget $now.target $start.target) -or !(Test-FfSameState $now.state $start.state)) {
            $r.result = 'user_changed'; return $r
        }
        $toggle = Get-FfToggle $now.notes
        if ($null -eq $toggle) { $r.result = 'notes_toggle_missing'; return $r }
        $toggle.Toggle()
        $openedAt = [DateTime]::UtcNow
        $open = Wait-FfPanelState -Target $start.target -Panel 'expanded'
        if ($null -eq $open) { $r.result = 'expand_failed'; return $r }
        $left = $open.state
        $hint = Get-FfHoverHint $open.notes
        if ($open.state.tab -ne 'transcript') {
            if ($null -eq $open.transcript -or !(Invoke-FfElement $open.transcript)) { $r.result = 'tab_switch_failed'; return $r }
            $open = Wait-FfPanelState -Target $start.target -Panel 'expanded' -Tab 'transcript'
            if ($null -eq $open) { $r.result = 'tab_switch_failed'; return $r }
            $left = $open.state
        }
        $surface = Get-FfTranscriptSurface -Window $open.window
        if (!$surface.ok -or (Get-FfRuntimeId $surface.stop) -ne [string]$start.target.recordingId) {
            $r.result = 'transcript_unconfirmed'; $r.detail = $surface.diag; return $r
        }
        $r.openVerified = $true
        if ($Mode -eq 'walk') {
            # The capture read itself (read-only UIA, no clipboard, nothing invoked). Text pieces stay in
            # memory and are dropped at once; only the reader's code (e.g. v2:ok,root=scroll,tokens=94) is kept.
            $walkClock = [Diagnostics.Stopwatch]::StartNew()
            $walkRead = Get-FfTranscriptTokens -Window $open.window -ExpectedRecordingId ([string]$start.target.recordingId)
            $r.walk = [string]$walkRead.diag
            $walkRead = $null
            $dwellMs = [int][Math]::Max([long]0, [long]$dwellMs - $walkClock.ElapsedMilliseconds)
        }
        Start-Sleep -Milliseconds $dwellMs
        $ul1 = Get-FfUnderlayCount $ids
        if ($Mode -eq 'hover-around') {
            [void](Invoke-FfRepaintNudge -Window $open.window -Mode 'hover' -Hint $hint -Phase 'enter')
            Start-Sleep -Milliseconds 200
        }
        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if (!$now.ok -or !(Test-FfSameTarget $now.target $start.target) -or !(Test-FfSameState $now.state $left)) {
            $r.result = 'user_changed'; return $r
        }
        $toggle = Get-FfToggle $now.notes
        if ($null -eq $toggle) { $r.result = 'notes_toggle_missing'; return $r }
        $collapseAttempted = $true
        $toggle.Toggle()
        $r.open = [string][int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds
        $closed = Wait-FfPanelState -Target $start.target -Panel 'collapsed'
        if ($null -eq $closed) { $r.result = 'collapse_unconfirmed'; return $r }
        $r.closeVerified = $true
        Start-Sleep -Milliseconds 800
        $r.visPre = Compare-FfPillSignature $base (Get-FfPillSignature -Window $closed.window)
        if ($Mode -eq 'hover-around') {
            $r.nudge = Invoke-FfRepaintNudge -Window $closed.window -Mode 'hover' -Hint $hint -Phase 'leave'
        } elseif ($Mode -notin @('none', 'long', 'walk')) {
            $r.nudge = Invoke-FfRepaintNudge -Window $closed.window -Mode $Mode -Hint $hint
        } else {
            $r.nudge = 'none'
        }
        Start-Sleep -Milliseconds 800
        $r.visPost = Compare-FfPillSignature $base (Get-FfPillSignature -Window $closed.window)
        $r.ul = [string]$ul0 + '-' + $ul1 + '-' + (Get-FfUnderlayCount $ids)
        if (Test-FfCursorOverWindow $closed.window) { $r.cursorOver = $true }
        $r.result = 'cycle_verified'
        return $r
    } catch {
        $r.result = 'error_' + $_.Exception.GetType().Name
        return $r
    } finally {
        if ($null -ne $left -and !$collapseAttempted) {
            $r.cleanup = Restore-FfState -Target $start.target -Before $start.state -Left $left
        }
    }
}

# Read-only UIA snapshot of the Live Assist window, taken only AFTER the operator has rated the pill,
# so it cannot change that rating. Counts and flags only (no names, titles or text): does UI Automation
# still see the recording controls, and how many elements does the window expose, while it looks grey?
function Get-FfUiaSnapshot {
    try {
        $ids = @(Get-FfProcessIds)
        if (!$ids.Count) { return 'uia:fireflies_not_running' }
        $windows = @(Get-FfLiveAssistWindows $ids)
        if ($windows.Count -eq 0) { return ('uia:' + (Get-FfNoWindowDetail $ids)) }
        if ($windows.Count -ne 1) { return ('uia:windows=' + $windows.Count) }
        $w = $windows[0]
        $button = [System.Windows.Automation.ControlType]::Button
        $stop = @(Find-FfNamed $w 'Stop recording' | Where-Object { $_.Current.ControlType -eq $button })
        $notes = @(Find-FfNamed $w 'Notes' | Where-Object { $_.Current.IsEnabled -and $null -ne (Get-FfToggle $_) })
        $nodes = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition).Count
        $en = $(if ($stop.Count -eq 1) { [int][bool]$stop[0].Current.IsEnabled } else { -1 })
        $off = $(if ($stop.Count -eq 1) { [int][bool]$stop[0].Current.IsOffscreen } else { -1 })
        return ('uia:stop=' + $stop.Count + ',en=' + $en + ',off=' + $off + ',notes=' + $notes.Count + ',nodes=' + [int]$nodes)
    } catch { return 'uia:failed' }
}

# Operator hint (Polish, no diacritics) for a cycle that could not start.
function Get-FfStartHint {
    param($R)
    switch ([string]$R.result) {
        'fireflies_not_running' { return 'Fireflies Desktop nie jest uruchomiony.' }
        'multiple_windows' { return 'Widac kilka okien Live Assist. Zostaw jedno nagranie.' }
        'not_collapsed_at_start' { return 'Panel jest rozwiniety. Zwin pastylke przyciskiem Notes.' }
        'panel_state_unknown' { return 'Nie rozpoznano stanu pastylki. Najedz na nia mysza, zjedz i sprobuj ponownie.' }
        'no_active_recording' {
            switch -Wildcard ([string]$R.detail) {
                'stop_disabled' { return 'Przycisk Stop recording jest nieaktywny. Sprawdz nagranie testowe.' }
                'no_stop_button' { return 'Okno Live Assist jest, ale bez przycisku Stop recording: nagranie nie trwa albo jest wstrzymane.' }
                'window_offscreen' { return 'Okno Live Assist jest ukryte lub zminimalizowane. Pokaz pastylke na ekranie.' }
                'no_window' { return 'Fireflies dziala, ale nie ma zadnego okna. Rozpocznij TESTOWE nagranie.' }
                'no_assist_window*' { return 'Fireflies dziala, ale nie ma okna Live Assist (pastylki). Rozpocznij TESTOWE nagranie.' }
                default { return 'Nie znaleziono aktywnego nagrania. Rozpocznij TESTOWE nagranie.' }
            }
        }
        default { return '' }
    }
}

$lines = [Collections.Generic.List[string]]::new()
$lines.Add('FF-011 pill repaint experiment ' + [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss'))
try {
    $ffIds = @(Get-FfProcessIds)
    if ($ffIds.Count) { $lines.Add('fireflies version: ' + (Get-Process -Id $ffIds[0]).MainModule.FileVersionInfo.ProductVersion) }
} catch { }
Write-Host ''
Write-Host 'FF Assistant - test odmrazania pastylki Fireflies (FF-011).'
$quit = $false
$verified = 0
$retryable = @('fireflies_not_running', 'no_active_recording', 'multiple_windows', 'not_collapsed_at_start', 'panel_state_unknown')
foreach ($mode in $Modes) {
    if ($quit) { $lines.Add('mode=' + $mode + ' result=not_run'); continue }
    Write-Host ''
    Write-Host ('=== Wariant: ' + $mode + ' ===')
    Write-Host '1. Jesli pastylka jest szara, najedz na nia mysza i zjedz, az wyglada normalnie (zwinieta).'
    Write-Host '2. Odsun kursor daleko od pastylki (np. na dol ekranu) i nie ruszaj mysza az do ostatniego pytania w tym cyklu.'
    if ((Read-Host '3. Nacisnij Enter, aby rozpoczac (k = zakoncz)') -eq 'k') {
        $quit = $true; $lines.Add('mode=' + $mode + ' result=not_run'); continue
    }
    $attempt = 0
    while ($true) {
        $attempt++
        $r = Invoke-FfCycle $mode
        if ($r.result -eq 'cycle_verified' -or $r.result -notin $retryable -or $attempt -ge 3) { break }
        Write-Host ('Nie mozna zaczac: ' + $r.result + $(if ($r.detail) { ' (' + $r.detail + ')' } else { '' }))
        Write-Host (Get-FfStartHint $r)
        $again = ([string](Read-Host 'Popraw to i nacisnij Enter, aby sprobowac ponownie (k = zakoncz test)')).Trim().ToLowerInvariant()
        if ($again -eq 'k') { $quit = $true; break }
    }
    if ($r.openVerified -and $r.closeVerified) { $verified++ }
    if ($r.result -eq 'cycle_verified') {
        Write-Host 'Panel zostal otwarty i zamkniety. NIE najezdzaj teraz na pastylke.'
        $answer = ''
        $tries = 0
        while ($answer -notin @('t', 'n', 'p', 'i') -and $tries -lt 5) {
            $answer = ([string](Read-Host 'Jak wyglada pastylka TERAZ? t = normalna, n = szara/zamrozona, p = widac pasek przyciskow, i = inaczej')).Trim().ToLowerInvariant()
            $tries++
        }
        $r.answer = $(if ($answer -in @('t', 'n', 'p', 'i')) { $answer } else { '?' })
        $r.uia = Get-FfUiaSnapshot
        if ($r.answer -in @('n', 'p', 'i')) {
            # Did the read-only snapshot above change a grey pill? (Mouse still untouched.)
            $still = ''
            $tries = 0
            while ($still -notin @('s', 'n', '?') -and $tries -lt 5) {
                $still = ([string](Read-Host 'Program odczytal teraz strukture okna (bez klikania). Pastylka: s = nadal szara/jak przed chwila, n = teraz normalna, ? = nie wiem')).Trim().ToLowerInvariant()
                $tries++
            }
            $r.afterProbe = $(if ($still -eq 's') { 'unchanged' } elseif ($still -eq 'n') { 'normal' } else { 'unknown' })
        }
        # The comparison needs every cycle: the operator unfreezes the pill before the next one.
        if ($r.answer -eq '?') { $quit = $true }
    } else {
        $quit = $true
        Write-Host ('Wariant niepotwierdzony: ' + $r.result + $(if ($r.detail) { ' (' + $r.detail + ')' } else { '' }))
        $hint = Get-FfStartHint $r
        if ($hint) { Write-Host $hint }
        Write-Host 'Bez kolejnych cykli. Sprawdz stan panelu recznie.'
    }
    $line = 'mode=' + $r.mode + ' result=' + $r.result + $(if ($r.detail) { ' detail=' + $r.detail } else { '' }) + ' nudge=' + $r.nudge + ' cursorOver=' + $r.cursorOver + ' answer=' + $r.answer +
        $(if ($r.visPre) { ' before_nudge=' + $r.visPre + ' after_nudge=' + $r.visPost } else { '' }) +
        $(if ($r.open) { ' open=' + $r.open } else { '' }) + $(if ($r.ul) { ' ul=' + $r.ul } else { '' }) +
        $(if ($r.walk) { ' walk=' + $r.walk } else { '' }) + $(if ($r.uia) { ' ' + $r.uia } else { '' }) +
        $(if ($r.afterProbe) { ' after_probe=' + $r.afterProbe } else { '' })
    $line += ' open_verified=' + $r.openVerified + ' close_verified=' + $r.closeVerified
    if ($r.cleanup) { $line += ' cleanup=' + $r.cleanup }
    $lines.Add($line)
    Write-Host $line
}
$lines.Add('verified_cycles=' + $verified + '/' + $Modes.Count)
$text = ($lines -join "`r`n") + "`r`n"
if ($OutFile) {
    $folder = Split-Path -Parent $OutFile
    if ($folder -and -not (Test-Path -LiteralPath $folder)) { [void](New-Item -ItemType Directory -Path $folder) }
    [IO.File]::WriteAllText($OutFile, $text, [Text.UTF8Encoding]::new($false))
}
Write-Host ''
Write-Host $text
