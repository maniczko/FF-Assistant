#requires -Version 5.1
# FF Assistant desktop capture worker (FF-009 / FF-010 / FF-011). ASCII-only source.
# Launched by integration/capture/recoverable-reader.mjs with -STA. JSON lines on stdin/stdout.
# Every Fireflies UI change is announced first ("intent") and performed only after the host
# confirms that its write-ahead journal is on disk ("proceed"). Transcript text is returned
# in memory only and is never logged or written to disk. The user's clipboard is not used
# unless the host explicitly allows the text-only fallback; then plain text is restored and
# any other clipboard content blocks the fallback.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\Get-FirefliesTranscript.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')
. (Join-Path $PSScriptRoot 'FirefliesRepaint.ps1')
. (Join-Path $PSScriptRoot 'FirefliesVisual.ps1')
# FF-011 experiment, off by default: repaint nudge after the pill was collapsed again.
$script:FfRepaint = [string]$env:FF_CAPTURE_REPAINT
# FF-011 measurement, off by default: compare the collapsed pill picture before and after (numbers only).
$script:FfVisual = ([string]$env:FF_CAPTURE_VISUAL -eq '1')
# FF-011: keep the panel open at least this long before collapsing it again (0 = off, max 5000).
# Windows, Fireflies 2.0.9, 24.11.2026: open/close cycles of about 1 s left the collapsed pill grey
# in 4 of 4 experiment cycles, while 5 captures that kept it open longer left it normal (operator's
# observation). Hypothesis under test, not a confirmed cause; the diag field reports open=<ms>.
$script:FfMinOpenMs = 2000
if ([string]$env:FF_CAPTURE_MIN_OPEN_MS -match '^\d{1,5}$') { $script:FfMinOpenMs = [Math]::Min(5000, [int]$env:FF_CAPTURE_MIN_OPEN_MS) }
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class FfCaptureWin32 {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
 [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
 [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
}
"@

function Send-FfFrame {
    param($Frame)
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $Frame -Compress -Depth 6))
    [Console]::Out.Flush()
}

function Stop-FfStep {
    param([string]$Code)
    throw [System.InvalidOperationException]::new('ff:' + $Code)
}

# Block until the host answers a handshake. Anything but "proceed" for this operation means stop.
function Wait-FfHostReply {
    param([string]$Op)
    $line = [Console]::ReadLine()
    if ($null -eq $line) { return $false }
    try { $reply = $line | ConvertFrom-Json } catch { return $false }
    return ([string]$reply.cmd -eq 'proceed' -and [string]$reply.op -eq $Op)
}

function Test-FfExpired {
    param([DateTime]$Deadline)
    if ([DateTime]::UtcNow -ge $Deadline) { Stop-FfStep 'capture_timeout' }
}

function Wait-FfPanel {
    param([int[]]$ProcessIds, $Target, [string]$Panel, [string]$Tab = '', [DateTime]$Deadline)
    $limit = [DateTime]::UtcNow.AddSeconds(4)
    if ($Deadline -lt $limit) { $limit = $Deadline }
    do {
        Start-Sleep -Milliseconds 150
        $now = Get-FfObservation -ProcessIds $ProcessIds
        if ($now.ok -and (Test-FfSameTarget $now.target $Target) -and [string]$now.state.panel -eq $Panel -and
            (!$Tab -or [string]$now.state.tab -eq $Tab)) { return $now }
    } while ([DateTime]::UtcNow -lt $limit)
    return $null
}

function Get-FfLockedTranscriptObservation {
    param($Target)
    $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
    if (!$now.ok) {
        if ($now.code -in @('multiple_windows', 'multiple_controls', 'panel_state_unknown')) { Stop-FfStep $now.code }
        Stop-FfStep 'source_changed'
    }
    if (-not (Test-FfSameTarget $now.target $Target)) { Stop-FfStep 'source_changed' }
    if ($now.state.panel -ne 'expanded') { Stop-FfStep 'transcript_closed' }
    if ($now.state.tab -ne 'transcript') { Stop-FfStep 'transcript_tab_required' }
    return $now
}

function Get-FfFocusPid {
    param([IntPtr]$Handle)
    [uint32]$owner = 0
    [void][FfCaptureWin32]::GetWindowThreadProcessId($Handle, [ref]$owner)
    return [int]$owner
}

# Plain-text clipboard fallback. Refuses when the clipboard holds non-text formats.
function Read-FfClipboardTranscript {
    param($Copy, [int[]]$ProcessIds)
    $result = @{ ok = $false; code = 'capture_unavailable'; clipboard = 'untouched' }
    $data = [Windows.Forms.Clipboard]::GetDataObject()
    $formats = @(if ($null -ne $data) { $data.GetFormats($false) })
    $plain = @('UnicodeText', 'Text', 'System.String', 'Locale', 'OEMText')
    if (@($formats | Where-Object { $_ -notin $plain }).Count) { $result.code = 'clipboard_rich_content'; return $result }
    $hadText = [Windows.Forms.Clipboard]::ContainsText()
    $saved = $(if ($hadText) { [Windows.Forms.Clipboard]::GetText() } else { '' })
    if (!(Test-FfVisible $Copy)) { $result.code = 'copy_unavailable'; return $result }
    $before = [FfCaptureWin32]::GetClipboardSequenceNumber()
    $ours = $null
    try {
        if (-not (Invoke-FfElement $Copy)) { $result.code = 'copy_unavailable'; return $result }
        $end = [DateTime]::UtcNow.AddSeconds(3)
        do { Start-Sleep -Milliseconds 75; $seq = [FfCaptureWin32]::GetClipboardSequenceNumber() } while ($seq -eq $before -and [DateTime]::UtcNow -lt $end)
        if ($seq -eq $before) { $result.code = 'clipboard_unchanged'; return $result }
        $result.clipboard = 'not_restored'
        Start-Sleep -Milliseconds 200
        $ours = [FfCaptureWin32]::GetClipboardSequenceNumber()
        if ($seq -ne $ours) { $result.code = 'clipboard_changed'; $ours = $null; return $result }
        $owner = [FfCaptureWin32]::GetClipboardOwner()
        if ($owner -eq [IntPtr]::Zero) { $result.code = 'clipboard_owner_missing'; return $result }
        if ((Get-FfFocusPid $owner) -notin $ProcessIds) { $result.code = 'clipboard_owner_mismatch'; $ours = $null; return $result }
        if (-not [Windows.Forms.Clipboard]::ContainsText()) { $result.code = 'clipboard_empty'; return $result }
        $text = [Windows.Forms.Clipboard]::GetText()
        if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 500000) { $result.code = 'source_unconfirmed'; return $result }
        $result.ok = $true; $result.code = $null; $result.clipboardText = $text
        return $result
    } finally {
        # Put the user's plain text back only if nobody replaced our copy in the meantime.
        if ($null -ne $ours) {
            if ([FfCaptureWin32]::GetClipboardSequenceNumber() -eq $ours) {
                for ($i = 0; $i -lt 5; $i++) {
                    try {
                        if ($hadText -and $saved.Length) { [Windows.Forms.Clipboard]::SetText($saved) } else { [Windows.Forms.Clipboard]::Clear() }
                        $result.clipboard = 'restored'; break
                    } catch { Start-Sleep -Milliseconds 50 }
                }
            } else {
                $result.clipboard = 'user_changed'
            }
        }
        $saved = $null
    }
}

function Invoke-FfCapture {
    param($Request)
    $op = [string]$Request.op
    $budget = [Math]::Min([Math]::Max([int]$Request.budgetMs, 1000), 60000)
    $deadline = [DateTime]::UtcNow.AddMilliseconds($budget)
    $frame = [ordered]@{ ev = 'result'; op = $op; ok = $false; code = $null }
    $restore = 'not_needed'; $focus = 'unchanged'; $clipboard = 'untouched'
    $target = $null; $before = $null; $left = $null; $mutated = $false; $diag = ''; $hoverHint = $null
    $visualBase = $null; $visualCursor = '0'; $visualUnderlay = -1; $expandedAt = $null
    $foreground = [FfCaptureWin32]::GetForegroundWindow()
    $ids = @()
    try {
        $ids = @(Get-FfProcessIds)
        $observed = Get-FfObservation -ProcessIds $ids
        if (!$observed.ok) {
            # Why the recording was not found (code only), e.g. obs:no_stop_button.
            if ($observed.detail) { $diag = 'obs:' + [string]$observed.detail }
            Stop-FfStep $observed.code
        }
        $target = $observed.target; $before = $observed.state; $left = $observed.state
        Send-FfFrame ([ordered]@{ ev = 'observed'; op = $op; target = $target; state = $before })
        if ($script:FfVisual -and [string]$before.panel -eq 'collapsed') {
            # Picture of the collapsed pill before any change (kept in memory only).
            $visualBase = Get-FfPillSignature -Window $observed.window
            if (Test-FfCursorOverWindow $observed.window) { $visualCursor = '1' }
            $visualUnderlay = Get-FfUnderlayCount $ids
        }
        if ($before.panel -eq 'expanded' -and $before.tab -eq 'other' -and -not $before.tabName) {
            # The original tab could not be identified, so it could not be restored: do not switch.
            Stop-FfStep 'transcript_tab_required'
        }
        $current = $observed
        if ($before.panel -eq 'collapsed') {
            Test-FfExpired $deadline
            $expect = [ordered]@{ panel = 'expanded'; tab = 'other'; tabName = $null }
            Send-FfFrame ([ordered]@{ ev = 'intent'; op = $op; action = 'expand'; target = $target; before = $before; expect = $expect })
            if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
            $recheck = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            if (!$recheck.ok -or -not (Test-FfSameTarget $recheck.target $target) -or -not (Test-FfSameState $recheck.state $before)) { Stop-FfStep 'user_changed' }
            $toggle = Get-FfToggle $recheck.notes
            if ($null -eq $toggle) { $diag = 'expand:toggle_missing'; Stop-FfStep 'expand_failed' }
            $mutated = $true
            $toggle.Toggle()
            $expandedAt = [DateTime]::UtcNow
            $current = Wait-FfPanel -ProcessIds $ids -Target $target -Panel 'expanded' -Deadline $deadline
            if ($null -eq $current) { $left = $expect; $diag = 'expand:unconfirmed'; Stop-FfStep 'expand_failed' }
            $left = $current.state
            if ($script:FfRepaint -eq 'hover') { $hoverHint = Get-FfHoverHint $current.notes }
            Send-FfFrame ([ordered]@{ ev = 'mutated'; op = $op; action = 'expand'; state = $left })
        }
        if ($left.tab -ne 'transcript') {
            Test-FfExpired $deadline
            $expect = [ordered]@{ panel = 'expanded'; tab = 'transcript'; tabName = $null }
            Send-FfFrame ([ordered]@{ ev = 'intent'; op = $op; action = 'select_transcript'; target = $target; before = $before; expect = $expect })
            if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
            $recheck = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            if (!$recheck.ok -or -not (Test-FfSameTarget $recheck.target $target) -or
                -not (Test-FfSameState $recheck.state $left) -or $null -eq $recheck.transcript) { Stop-FfStep 'user_changed' }
            $mutated = $true
            if (-not (Invoke-FfElement $recheck.transcript)) { $diag = 'tab:invoke_unavailable'; Stop-FfStep 'tab_switch_failed' }
            $current = Wait-FfPanel -ProcessIds $ids -Target $target -Panel 'expanded' -Tab 'transcript' -Deadline $deadline
            if ($null -eq $current) { $left = $expect; $diag = 'tab:unconfirmed'; Stop-FfStep 'tab_switch_failed' }
            $left = $current.state
            Send-FfFrame ([ordered]@{ ev = 'mutated'; op = $op; action = 'select_transcript'; state = $left })
        }
        Test-FfExpired $deadline
        Send-FfFrame ([ordered]@{ ev = 'checkpoint'; op = $op; step = 'read' })
        if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
        [void](Get-FfLockedTranscriptObservation -Target $target)
        $read = Get-FirefliesTranscript
        $v1Code = [string]$read.code
        $diag = 'v1:' + $(if ($read.ok) { 'ok' } else { $v1Code })
        if (!$read.ok -and $v1Code -in @('no_active_recording', 'source_unconfirmed', 'capture_unavailable')) {
            # V1 requires a visible Stop button. V2 accepts an enabled offscreen Stop, but only
            # in the same locked Live Assist window with Transcript independently confirmed.
            Test-FfExpired $deadline
            $current = Get-FfLockedTranscriptObservation -Target $target
            $read = Get-FfTranscriptTokens -Window $current.window -ExpectedRecordingId $target.recordingId
            $diag += ';' + [string]$read.diag
        }
        if ($read.ok) {
            if ([string]$read.sourceId -ne [string]$target.recordingId) { Stop-FfStep 'source_changed' }
            [void](Get-FfLockedTranscriptObservation -Target $target)
            $frame.ok = $true; $frame.sourceId = [string]$read.sourceId
            if ($null -ne $read.tokens) { $frame.tokens = $read.tokens } else { $frame.rows = $read.rows }
        } elseif ([string]$Request.clipboard -eq 'text-only' -and $v1Code -ne 'no_active_recording' -and
            [string]$read.diag -like 'v2:empty,*') {
            # Only a recognized but textless UIA surface can take the opt-in Copy path.
            Test-FfExpired $deadline
            $current = Get-FfLockedTranscriptObservation -Target $target
            $surface = Get-FfTranscriptSurface -Window $current.window
            if (!$surface.ok) { Stop-FfStep 'source_unconfirmed' }
            if ((Get-FfRuntimeId $surface.stop) -ne [string]$target.recordingId) { Stop-FfStep 'source_changed' }
            $clip = Read-FfClipboardTranscript -Copy $surface.copy -ProcessIds $ids
            $clipboard = $clip.clipboard
            $diag += ';clip:' + $(if ($clip.ok) { 'ok' } else { [string]$clip.code })
            if (!$clip.ok) { Stop-FfStep $clip.code }
            [void](Get-FfLockedTranscriptObservation -Target $target)
            $frame.ok = $true; $frame.sourceId = [string]$target.recordingId; $frame.clipboardText = $clip.clipboardText
        } else {
            Stop-FfStep $read.code
        }
    } catch {
        $message = [string]$_.Exception.Message
        $frame.ok = $false
        $frame.code = $(if ($message.StartsWith('ff:')) { $message.Substring(3) } else { 'capture_unavailable' })
        $frame.Remove('rows'); $frame.Remove('tokens'); $frame.Remove('clipboardText'); $frame.Remove('sourceId')
    } finally {
        if ($mutated) {
            $settleMs = 0
            if ($null -ne $expandedAt -and [string]$before.panel -eq 'collapsed') {
                # Time the panel has been open so far; wait the rest of FfMinOpenMs (at most 2 s) first.
                $openMs = [int]([DateTime]::UtcNow - $expandedAt).TotalMilliseconds
                $settleMs = [int][Math]::Max(0, [Math]::Min(2000, $script:FfMinOpenMs - $openMs))
                $diag += $(if ($diag) { ';' } else { '' }) + 'open=' + ($openMs + $settleMs)
            }
            $restoreMs = [Math]::Max(1500, [Math]::Min(2500, ($deadline.AddSeconds(2) - [DateTime]::UtcNow).TotalMilliseconds))
            $restore = Restore-FfState -Target $target -Before $before -Left $left -TimeoutMs ([int]$restoreMs) -SettleMs $settleMs
            if ($script:FfRepaint -and $restore -eq 'restored' -and [string]$before.panel -eq 'collapsed') {
                try {
                    $painted = Get-FfObservation -ProcessIds $ids -WindowId $target.windowId
                    if ($painted.ok) { $diag += ';paint:' + (Invoke-FfRepaintNudge -Window $painted.window -Mode $script:FfRepaint -Hint $hoverHint) }
                } catch { $diag += ';paint:failed' }
            }
            if ($script:FfVisual -and $null -ne $visualBase -and $restore -eq 'restored' -and [string]$before.panel -eq 'collapsed') {
                # FF-011 measurement only: compare the collapsed pill with its picture before the operation.
                try {
                    Start-Sleep -Milliseconds 600
                    $seen = Get-FfObservation -ProcessIds $ids -WindowId $target.windowId
                    if ($seen.ok -and [string]$seen.state.panel -eq 'collapsed') {
                        $diag += ';' + (Compare-FfPillSignature $visualBase (Get-FfPillSignature -Window $seen.window))
                        $diag += ',cur=' + $visualCursor + $(if (Test-FfCursorOverWindow $seen.window) { '1' } else { '0' })
                        $diag += ',ul=' + $visualUnderlay + '-' + (Get-FfUnderlayCount $ids)
                    } else {
                        $diag += ';vis:not_collapsed'
                    }
                } catch { $diag += ';vis:failed' }
            }
        }
        try {
            $now = [FfCaptureWin32]::GetForegroundWindow()
            if ($now -ne $foreground -and $foreground -ne [IntPtr]::Zero -and (Get-FfFocusPid $now) -in $ids -and [FfCaptureWin32]::IsWindow($foreground)) {
                [void][FfCaptureWin32]::SetForegroundWindow($foreground)
                Start-Sleep -Milliseconds 100
                $focus = $(if ([FfCaptureWin32]::GetForegroundWindow() -eq $foreground) { 'restored' } else { 'not_restored' })
            }
        } catch { $focus = 'not_restored' }
    }
    $frame.restore = [ordered]@{ panel = $restore }
    $frame.effects = [ordered]@{ focus = $focus; clipboard = $clipboard }
    # Reader stage codes only (no text): which layout reader answered and why another one refused.
    if ($diag) { $frame.diag = $diag }
    Send-FfFrame $frame
    $frame = $null
}

function Invoke-FfVerify {
    param($Request)
    $op = [string]$Request.op
    $frame = [ordered]@{ ev = 'verified'; op = $op; ok = $false; code = 'source_changed' }
    try {
        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if (!$now.ok) { $frame.code = $now.code }
        elseif ([string]$now.target.recordingId -eq [string]$Request.sourceId) { $frame.ok = $true; $frame.code = $null }
    } catch { $frame.code = 'capture_unavailable' }
    Send-FfFrame $frame
}

while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line.Length -gt 4096) { break }
    try { $request = $line | ConvertFrom-Json } catch { break }
    if ([string]$request.op -notmatch '^[a-f0-9]{32}$' -and [string]$request.cmd -ne 'exit') { break }
    switch ([string]$request.cmd) {
        'capture' { Invoke-FfCapture $request }
        'verify' { Invoke-FfVerify $request }
        default { exit 0 }
    }
    $request = $null
}
