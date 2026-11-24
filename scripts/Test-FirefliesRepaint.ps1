#requires -Version 5.1
<# FF-011 experiment (interactive, operator present). ASCII-only source.
   For each mode it opens the Fireflies panel through UI Automation (Notes), selects Transcript,
   closes the panel again (Notes), applies one repaint nudge and asks the operator whether the
   collapsed pill looks normal WITHOUT hovering it. It reads no transcript text, does not use the
   clipboard or the keyboard of other windows and never moves the real cursor. #>
[CmdletBinding()]
param([string]$OutFile = '', [string[]]$Modes = @('none', 'redraw', 'framechanged', 'resize', 'hover', 'hover-around'))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot 'FirefliesRepaint.ps1')

function Wait-FfPanelState {
    param([int[]]$Ids, [string]$WindowId, [string]$Panel, [string]$Tab = '', [int]$TimeoutMs = 4000)
    $end = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    do {
        Start-Sleep -Milliseconds 150
        $now = Get-FfObservation -ProcessIds $Ids -WindowId $WindowId
        if ($now.ok -and [string]$now.state.panel -eq $Panel -and (!$Tab -or [string]$now.state.tab -eq $Tab)) { return $now }
    } while ([DateTime]::UtcNow -lt $end)
    return $null
}

function Invoke-FfCycle {
    param([string]$Mode)
    $r = [ordered]@{ mode = $Mode; result = ''; nudge = ''; cursorOver = $false; answer = '' }
    $ids = @(Get-FfProcessIds)
    $start = Get-FfObservation -ProcessIds $ids
    if (!$start.ok) { $r.result = [string]$start.code; return $r }
    if ([string]$start.state.panel -ne 'collapsed') { $r.result = 'not_collapsed_at_start'; return $r }
    $windowId = [string]$start.target.windowId
    $r.cursorOver = Test-FfCursorOverWindow $start.window
    $expanded = $false
    try {
        if ($Mode -eq 'hover-around') {
            [void](Invoke-FfRepaintNudge -Window $start.window -Mode 'hover' -Phase 'enter')
            Start-Sleep -Milliseconds 300
        }
        $toggle = Get-FfToggle $start.notes
        if ($null -eq $toggle) { $r.result = 'notes_toggle_missing'; return $r }
        $toggle.Toggle()
        $open = Wait-FfPanelState -Ids $ids -WindowId $windowId -Panel 'expanded'
        if ($null -eq $open) { $r.result = 'expand_failed'; return $r }
        $expanded = $true
        $hint = Get-FfHoverHint $open.notes
        if ([string]$open.state.tab -ne 'transcript' -and $null -ne $open.transcript) {
            if (Invoke-FfElement $open.transcript) {
                $tabbed = Wait-FfPanelState -Ids $ids -WindowId $windowId -Panel 'expanded' -Tab 'transcript'
                if ($null -ne $tabbed) { $open = $tabbed }
            }
        }
        Start-Sleep -Milliseconds 500
        if ($Mode -eq 'hover-around') {
            [void](Invoke-FfRepaintNudge -Window $open.window -Mode 'hover' -Hint $hint -Phase 'enter')
            Start-Sleep -Milliseconds 200
        }
        $toggle = Get-FfToggle $open.notes
        if ($null -eq $toggle) { $r.result = 'notes_toggle_missing'; return $r }
        $toggle.Toggle()
        $closed = Wait-FfPanelState -Ids $ids -WindowId $windowId -Panel 'collapsed'
        if ($null -eq $closed) { $r.result = 'collapse_unconfirmed'; return $r }
        $expanded = $false
        Start-Sleep -Milliseconds 800
        if ($Mode -eq 'hover-around') {
            $r.nudge = Invoke-FfRepaintNudge -Window $closed.window -Mode 'hover' -Hint $hint -Phase 'leave'
        } elseif ($Mode -ne 'none') {
            $r.nudge = Invoke-FfRepaintNudge -Window $closed.window -Mode $Mode -Hint $hint
        } else {
            $r.nudge = 'none'
        }
        Start-Sleep -Milliseconds 800
        if (Test-FfCursorOverWindow $closed.window) { $r.cursorOver = $true }
        $r.result = 'cycle_done'
        return $r
    } catch {
        $r.result = 'error_' + $_.Exception.GetType().Name
        return $r
    } finally {
        if ($expanded) {
            # Leave Fireflies collapsed, as found, if the cycle stopped half-way.
            try {
                $now = Get-FfObservation -ProcessIds $ids -WindowId $windowId
                if ($now.ok -and [string]$now.state.panel -eq 'expanded') {
                    $t = Get-FfToggle $now.notes
                    if ($null -ne $t) { $t.Toggle() }
                }
            } catch { }
        }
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
foreach ($mode in $Modes) {
    Write-Host ''
    Write-Host ('=== Wariant: ' + $mode + ' ===')
    Write-Host '1. Jesli pastylka jest szara, najedz na nia mysza i zjedz, az wyglada normalnie (zwinieta).'
    Write-Host '2. Odsun kursor daleko od pastylki (np. na dol ekranu) i nie ruszaj mysza az do pytania.'
    [void](Read-Host '3. Nacisnij Enter, aby rozpoczac')
    $r = Invoke-FfCycle $mode
    if ($r.result -eq 'cycle_done') {
        Write-Host 'Panel zostal otwarty i zamkniety. NIE najezdzaj teraz na pastylke.'
        $answer = ''
        $tries = 0
        while ($answer -notin @('t', 'n', 'p', 'i') -and $tries -lt 5) {
            $answer = ([string](Read-Host 'Jak wyglada pastylka TERAZ? t = normalna, n = szara/zamrozona, p = widac pasek przyciskow, i = inaczej')).Trim().ToLowerInvariant()
            $tries++
        }
        $r.answer = $answer
    } else {
        Write-Host ('Wariant pominiety: ' + $r.result)
    }
    $line = 'mode=' + $r.mode + ' result=' + $r.result + ' nudge=' + $r.nudge + ' cursorOver=' + $r.cursorOver + ' answer=' + $r.answer
    $lines.Add($line)
    Write-Host $line
}
$text = ($lines -join "`r`n") + "`r`n"
if ($OutFile) {
    $folder = Split-Path -Parent $OutFile
    if ($folder -and -not (Test-Path -LiteralPath $folder)) { [void](New-Item -ItemType Directory -Path $folder) }
    [IO.File]::WriteAllText($OutFile, $text, [Text.UTF8Encoding]::new($false))
}
Write-Host ''
Write-Host $text
