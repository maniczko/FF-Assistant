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
   Fireflies 2.0.9: none, redraw, framechanged and resize all left the pill grey (4 of 4), while 5
   captures that kept the panel open longer did not. Other modes: -Modes redraw,hover,hover-around. #>
[CmdletBinding()]
param([string]$OutFile = '', [ValidateSet('none','long','redraw','framechanged','resize','hover','hover-around')][string[]]$Modes = @('none', 'long', 'none', 'long', 'none', 'long'))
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
    $r = [ordered]@{ mode = $Mode; result = ''; detail = ''; nudge = ''; cursorOver = $false; answer = ''; visPre = ''; visPost = ''; open = ''; ul = ''; openVerified = $false; closeVerified = $false; cleanup = '' }
    $dwellMs = $(if ($Mode -eq 'long') { 2500 } else { 500 })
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
        } elseif ($Mode -ne 'none' -and $Mode -ne 'long') {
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
    Write-Host '2. Odsun kursor daleko od pastylki (np. na dol ekranu) i nie ruszaj mysza az do pytania.'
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
        if ($r.answer -ne 't') { $quit = $true }
    } else {
        $quit = $true
        Write-Host ('Wariant niepotwierdzony: ' + $r.result + $(if ($r.detail) { ' (' + $r.detail + ')' } else { '' }))
        $hint = Get-FfStartHint $r
        if ($hint) { Write-Host $hint }
        Write-Host 'Bez kolejnych cykli. Sprawdz stan panelu recznie.'
    }
    $line = 'mode=' + $r.mode + ' result=' + $r.result + $(if ($r.detail) { ' detail=' + $r.detail } else { '' }) + ' nudge=' + $r.nudge + ' cursorOver=' + $r.cursorOver + ' answer=' + $r.answer +
        $(if ($r.visPre) { ' before_nudge=' + $r.visPre + ' after_nudge=' + $r.visPost } else { '' }) +
        $(if ($r.open) { ' open=' + $r.open } else { '' }) + $(if ($r.ul) { ' ul=' + $r.ul } else { '' })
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
