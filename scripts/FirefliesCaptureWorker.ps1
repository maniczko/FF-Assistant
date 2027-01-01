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
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\Get-FirefliesTranscript.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')
# FF-011 experiment, off by default: repaint nudge after the pill was collapsed again.
$script:FfRepaint = [string]$env:FF_CAPTURE_REPAINT
if ($script:FfRepaint) { . (Join-Path $PSScriptRoot 'FirefliesRepaint.ps1') }
# FF-011 measurement, off by default: compare the collapsed pill picture before and after (numbers only).
$script:FfVisual = ([string]$env:FF_CAPTURE_VISUAL -eq '1')
if ($script:FfVisual) { . (Join-Path $PSScriptRoot 'FirefliesVisual.ps1') }
# FF-011: keep the panel open at least this long before collapsing it again (0 = off, max 5000).
# Windows, Fireflies 2.0.9, 24.11.2026: open/close cycles of about 1 s left the collapsed pill grey
# in 4 of 4 experiment cycles, while 5 captures that kept it open longer left it normal (operator's
# observation). Hypothesis under test, not a confirmed cause; the diag field reports open=<ms>.
$script:FfMinOpenMs = 2000
if ([string]$env:FF_CAPTURE_MIN_OPEN_MS -match '^\d{1,5}$') { $script:FfMinOpenMs = [Math]::Min(5000, [int]$env:FF_CAPTURE_MIN_OPEN_MS) }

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
    param([int[]]$ProcessIds, $Target, [string]$Panel, [string]$Tab = '', [DateTime]$Deadline, $ObsCount = $null, $LastCheck = $null)
    $limit = [DateTime]::UtcNow.AddSeconds(4)
    if ($Deadline -lt $limit) { $limit = $Deadline }
    $delays = @(15, 30, 60)
    $step = 0
    do {
        Start-Sleep -Milliseconds $delays[[Math]::Min($step, 2)]
        $step++
        if ($ObsCount -is [ref]) { $ObsCount.Value++ }
        $now = Get-FfObservation -ProcessIds $ProcessIds -WindowId ([string]$Target.windowId) -SkipTabName -SkipMissingProbe
        $same = $now.ok -and (Test-FfSameTarget $now.target $Target)
        if ($LastCheck -is [ref]) {
            $LastCheck.Value = if (!$now.ok -and $now.detail) { [string]$now.code + ',' + [string]$now.detail }
                elseif (!$now.ok) { [string]$now.code }
                elseif (!$same) { 'source_changed' }
                elseif ($now.state.panel -ne $Panel) { 'panel_changed' }
                else { 'anchors,search=' + [int]$now.searchCount + ',copy=' + [int]$now.copyCount }
        }
        if ($same -and [string]$now.state.panel -eq $Panel -and
            (!$Tab -or [string]$now.state.tab -eq $Tab)) { return $now }
    } while ([DateTime]::UtcNow -lt $limit)
    return $null
}

$script:FfLastVerifyWindowId = ''
$script:FfLastCaptureSourceId = ''
$script:FfLastCaptureIsV2 = $false
$script:FfLastCaptureMeetingHint = ''
$script:FfRecentTranscriptObs = $null

function Get-FfLockedTranscriptObservation {
    param($Target, $ObsCount = $null, [int[]]$ProcessIds = $null)
    $recent = $script:FfRecentTranscriptObs
    $script:FfRecentTranscriptObs = $null
    if ($null -ne $recent -and $null -ne $recent.obs -and ([DateTime]::UtcNow - $recent.at).TotalMilliseconds -le 80) {
        $cand = $recent.obs
        try {
            if ($cand.ok -and (Test-FfSameTarget $cand.target $Target) -and
                $cand.state.panel -eq 'expanded' -and $cand.state.tab -eq 'transcript' -and
                $null -ne $cand.stop -and (Get-FfRuntimeId $cand.stop) -eq [string]$Target.recordingId -and
                [bool]$cand.stop.Current.IsEnabled -and
                $null -ne $cand.buckets -and $cand.buckets.search.Count -eq 1 -and $cand.buckets.copy.Count -eq 1 -and
                -not [bool]$cand.buckets.search[0].Current.IsOffscreen -and
                -not [bool]$cand.buckets.copy[0].Current.IsOffscreen) {
                return $cand
            }
        } catch { }
    }
    $idsToUse = $(if ($null -ne $ProcessIds -and $ProcessIds.Count) { $ProcessIds } else { @(Get-FfProcessIds) })
    if ($ObsCount -is [ref]) { $ObsCount.Value++ }
    $now = Get-FfObservation -ProcessIds $idsToUse -WindowId ([string]$Target.windowId) -SkipTabName -SkipMissingProbe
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
    Initialize-FfCollapseWin32
    [uint32]$owner = 0
    [void][FfUiaCollapseWin32]::GetWindowThreadProcessId($Handle, [ref]$owner)
    return [int]$owner
}

# Plain-text clipboard fallback. Refuses when the clipboard holds non-text formats.
# Retry only reads of the same clipboard version. Never invoke Copy twice.
function Read-FfStableClipboard {
    param([uint32]$Sequence, [scriptblock]$Read, [datetime]$Deadline)
    foreach ($delay in @(0,40,90,160)) {
        if ($delay) { Start-Sleep -Milliseconds $delay }
        Test-FfExpired $Deadline
        if ([FfUiaCollapseWin32]::GetClipboardSequenceNumber() -ne $Sequence) { Stop-FfStep 'clipboard_changed' }
        try {
            $data = & $Read
        } catch {
            if ($_.Exception.GetBaseException() -isnot [Runtime.InteropServices.ExternalException]) { throw }
            continue
        }
        if ([FfUiaCollapseWin32]::GetClipboardSequenceNumber() -ne $Sequence) { Stop-FfStep 'clipboard_changed' }
        return $data
    }
    Stop-FfStep 'clipboard_busy'
}

function Read-FfClipboardTranscript {
    param($Copy, [int[]]$ProcessIds, [datetime]$Deadline)
    Initialize-FfCollapseWin32
    if (-not ('System.Windows.Forms.Clipboard' -as [type])) {
        Add-Type -AssemblyName System.Windows.Forms
    }
    $result = @{ ok = $false; code = 'capture_unavailable'; clipboard = 'untouched' }
    $before = [FfUiaCollapseWin32]::GetClipboardSequenceNumber()
    $snapshot = Read-FfStableClipboard $before {
        $data = [Windows.Forms.Clipboard]::GetDataObject()
        if ($null -eq $data -and [FfUiaCollapseWin32]::CountClipboardFormats() -gt 0) {
            throw [Runtime.InteropServices.ExternalException]::new('busy')
        }
        $formats = @(if ($null -ne $data) { $data.GetFormats($false) })
        $plain = @('UnicodeText', 'Text', 'System.String', 'Locale', 'OEMText')
        if (@($formats | Where-Object { $_ -notin $plain }).Count) { return @{rich=$true} }
        $savedText = [Windows.Forms.Clipboard]::GetText()
        if ($formats.Count -and !$savedText) { throw [Runtime.InteropServices.ExternalException]::new('busy') }
        return @{text=$savedText}
    } $Deadline
    if ($snapshot.rich) { $result.code = 'clipboard_rich_content'; return $result }
    $saved = $snapshot.text
    $hadText = [bool]$saved
    if (!(Test-FfVisible $Copy)) { $result.code = 'copy_unavailable'; return $result }
    if ([FfUiaCollapseWin32]::GetClipboardSequenceNumber() -ne $before) { Stop-FfStep 'clipboard_changed' }
    if (($Deadline - [datetime]::UtcNow).TotalMilliseconds -lt 3800) { Stop-FfStep 'capture_timeout' }
    $ours = $null
    try {
        if (-not (Invoke-FfElement $Copy)) { $result.code = 'copy_unavailable'; return $result }
        $end = [DateTime]::UtcNow.AddSeconds(3)
        do { Start-Sleep -Milliseconds 75; $seq = [FfUiaCollapseWin32]::GetClipboardSequenceNumber() } while ($seq -eq $before -and [DateTime]::UtcNow -lt $end)
        if ($seq -eq $before) { $result.code = 'clipboard_unchanged'; return $result }
        $result.clipboard = 'not_restored'
        Start-Sleep -Milliseconds 200
        $ours = [FfUiaCollapseWin32]::GetClipboardSequenceNumber()
        if ($seq -ne $ours) { $result.code = 'clipboard_changed'; $ours = $null; return $result }
        $owner = [FfUiaCollapseWin32]::GetClipboardOwner()
        if ($owner -eq [IntPtr]::Zero) { $ours = $null; $result.code = 'clipboard_owner_missing'; return $result }
        if ((Get-FfFocusPid $owner) -notin $ProcessIds) { $result.code = 'clipboard_owner_mismatch'; $ours = $null; return $result }
        $text = Read-FfStableClipboard $ours {
            if (![Windows.Forms.Clipboard]::ContainsText()) { throw [Runtime.InteropServices.ExternalException]::new('busy') }
            [Windows.Forms.Clipboard]::GetText()
        } $Deadline
        if ([FfUiaCollapseWin32]::GetClipboardOwner() -ne $owner) { $ours=$null; Stop-FfStep 'clipboard_changed' }
        if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 500000) { $result.code = 'source_unconfirmed'; return $result }
        $result.ok = $true; $result.code = $null; $result.clipboardText = $text
        return $result
    } finally {
        # Put the user's plain text back only if nobody replaced our copy in the meantime.
        if ($null -ne $ours) {
            if ([FfUiaCollapseWin32]::GetClipboardSequenceNumber() -eq $ours) {
                for ($i = 0; $i -lt 5; $i++) {
                    try {
                        if ([FfUiaCollapseWin32]::GetClipboardSequenceNumber() -ne $ours -or [FfUiaCollapseWin32]::GetClipboardOwner() -ne $owner) {
                            $result.clipboard = 'user_changed'; break
                        }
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
    $reqMaxTokens = 600
    if ($null -ne $Request.maxTokens) {
        try { $reqMaxTokens = [Math]::Min(4000, [Math]::Max(100, [int]$Request.maxTokens)) } catch { $reqMaxTokens = 600 }
    }
    $reqMaxChars = 36000
    if ($null -ne $Request.maxChars) {
        try { $reqMaxChars = [Math]::Min(400000, [Math]::Max(4000, [int]$Request.maxChars)) } catch { $reqMaxChars = 36000 }
    }
    $script:FfHideLease=$null
    $script:FfBoundPill=$null
    $script:FfLastRestoreDiag=''
    $deadline = [DateTime]::UtcNow.AddMilliseconds($budget)
    $frame = [ordered]@{ ev = 'result'; op = $op; ok = $false; code = $null }
    $restore = 'not_needed'; $focus = 'unchanged'; $clipboard = 'untouched'
    $target = $null; $before = $null; $left = $null; $mutated = $false; $diag = ''; $hoverHint = $null; $collapseAnchor = $null
    $visualBase = $null; $visualCursor = '0'; $visualUnderlay = -1; $expandedAt = $null
    $obsCount = 0; $observeMs = 0.0; $expandMs = 0.0; $tabSwitchMs = 0.0; $readMs = 0.0; $settleMetricMs = 0.0; $restoreStageMs = 0.0; $readerUsed = 'none'
    $script:FfRecentTranscriptObs = $null
    Initialize-FfCollapseWin32
    $foreground = [FfUiaCollapseWin32]::GetForegroundWindow()
    $ids = @()
    try {
        $swObs = [Diagnostics.Stopwatch]::StartNew()
        $ids = @(Get-FfProcessIds)
        $obsCount++
        $observed = Get-FfObservation -ProcessIds $ids -SkipMissingProbe
        if (!$observed.ok -and $observed.code -eq 'no_active_recording' -and
            [string]$observed.detail -in @('no_window', 'window_offscreen', 'no_stop_button')) {
            # Chromium/Electron initializes renderer UIA trees lazily; retry briefly and wake hover bar once if needed.
            $wokeHover = $false
            for ($obsTry = 0; $obsTry -lt 2; $obsTry++) {
                if ($obsTry -ge 1 -and [string]$observed.detail -eq 'no_stop_button') {
                    if (Invoke-FfHoverWake -ProcessIds $ids -Alt:($obsTry -eq 1)) { $wokeHover = $true }
                }
                Start-Sleep -Milliseconds 110
                $ids = @(Get-FfProcessIds)
                $obsCount++
                $observed = Get-FfObservation -ProcessIds $ids -SkipMissingProbe:($obsTry -lt 1)
                if ($observed.ok -or $observed.code -ne 'no_active_recording') { break }
            }
            if ($wokeHover -and !$observed.ok) {
                [void](Invoke-FfHoverWake -ProcessIds $ids -Leave)
            }
        }
        $swObs.Stop()
        $observeMs = $swObs.Elapsed.TotalMilliseconds
        if (!$observed.ok) {
            # Why the recording was not found (code only), e.g. obs:no_stop_button.
            if ($observed.detail) { $diag = 'obs:' + [string]$observed.detail }
            if ($observed.probe) { $diag += ',' + [string]$observed.probe }
            Stop-FfStep $observed.code
        }
        $target = $observed.target; $before = $observed.state; $left = $observed.state
        $script:FfLastVerifyWindowId = [string]$target.windowId
        Send-FfFrame ([ordered]@{ ev = 'observed'; op = $op; target = $target; state = $before })
        if ([string]$before.panel -eq 'collapsed') {
            $collapseAnchor = Get-FfCollapsedPillAnchor -Window $observed.window -ProcessIds $ids
        }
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
            $swExp = [Diagnostics.Stopwatch]::StartNew()
            Test-FfExpired $deadline
            $expect = [ordered]@{ panel = 'expanded'; tab = 'other'; tabName = $null }
            Send-FfFrame ([ordered]@{ ev = 'intent'; op = $op; action = 'expand'; target = $target; before = $before; expect = $expect })
            if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
            $obsCount++
            $recheck = Get-FfObservation -ProcessIds $ids -WindowId ([string]$target.windowId) -SkipTabName -SkipMissingProbe
            if (!$recheck.ok -or -not (Test-FfSameTarget $recheck.target $target) -or -not (Test-FfSameState $recheck.state $before)) { Stop-FfStep 'user_changed' }
            if ($null -ne $recheck.notes) {
                $toggle = Get-FfToggle $recheck.notes
                if ($null -eq $toggle) { $diag = 'expand:toggle_missing'; Stop-FfStep 'expand_failed' }
                $mutated = $true
                $toggle.Toggle()
                $expandedAt = [DateTime]::UtcNow
            } elseif ($null -ne $recheck.showSidebar) {
                $mutated = $true
                if (-not (Invoke-FfElement $recheck.showSidebar)) { $diag = 'expand:sidebar_unavailable'; Stop-FfStep 'expand_failed' }
            } else {
                $diag = 'expand:toggle_missing'; Stop-FfStep 'expand_failed'
            }
            $current = Wait-FfPanel -ProcessIds $ids -Target $target -Panel 'expanded' -Deadline $deadline -ObsCount ([ref]$obsCount)
            $swExp.Stop()
            $expandMs = $swExp.Elapsed.TotalMilliseconds
            if ($null -eq $current) { $left = $expect; $diag = 'expand:unconfirmed'; Stop-FfStep 'expand_failed' }
            $left = $current.state
            if ($script:FfRepaint -eq 'hover') { $hoverHint = Get-FfHoverHint $current.notes }
            Send-FfFrame ([ordered]@{ ev = 'mutated'; op = $op; action = 'expand'; state = $left })
        }
        if ($left.tab -ne 'transcript') {
            $swTab = [Diagnostics.Stopwatch]::StartNew()
            Test-FfExpired $deadline
            $expect = [ordered]@{ panel = 'expanded'; tab = 'transcript'; tabName = $null }
            Send-FfFrame ([ordered]@{ ev = 'intent'; op = $op; action = 'select_transcript'; target = $target; before = $before; expect = $expect })
            if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
            $obsCount++
            $recheck = Get-FfObservation -ProcessIds $ids -WindowId ([string]$target.windowId) -SkipTabName -SkipMissingProbe
            if (!$recheck.ok -or -not (Test-FfSameTarget $recheck.target $target) -or
                -not (Test-FfSameState $recheck.state $left) -or $null -eq $recheck.transcript) { Stop-FfStep 'user_changed' }
            $mutated = $true
            if (-not (Invoke-FfElement $recheck.transcript)) { $diag = 'tab:invoke_unavailable'; Stop-FfStep 'tab_switch_failed' }
            $lastCheck = ''
            $current = Wait-FfPanel -ProcessIds $ids -Target $target -Panel 'expanded' -Tab 'transcript' -Deadline $deadline -ObsCount ([ref]$obsCount) -LastCheck ([ref]$lastCheck)
            $swTab.Stop()
            $tabSwitchMs = $swTab.Elapsed.TotalMilliseconds
            if ($null -eq $current) { $left = $expect; $diag = 'tab:unconfirmed,last=' + $lastCheck; Stop-FfStep 'tab_switch_failed' }
            $left = $current.state
            $script:FfRecentTranscriptObs = @{ obs = $current; at = [DateTime]::UtcNow }
            Send-FfFrame ([ordered]@{ ev = 'mutated'; op = $op; action = 'select_transcript'; state = $left })
        }
        $swRead = [Diagnostics.Stopwatch]::StartNew()
        Test-FfExpired $deadline
        Send-FfFrame ([ordered]@{ ev = 'checkpoint'; op = $op; step = 'read' })
        if (-not (Wait-FfHostReply $op)) { Stop-FfStep 'cancelled' }
        # V2-first on the locked Live Assist Transcript surface; fall back to legacy V1 only if V2 cannot confirm/read.
        $current = Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount) -ProcessIds $ids
        $read = Get-FfTranscriptTokens -Window $current.window -ExpectedRecordingId $target.recordingId -MaxTokens $reqMaxTokens -MaxChars $reqMaxChars -SurfaceBuckets $current.buckets
        $diag = [string]$read.diag
        $copyIsDisabledEmpty = ($diag -like 'v2:empty,*' -and $null -ne $current.buckets -and $current.buckets.copy.Count -eq 1 -and (-not [bool]$current.buckets.copy[0].Current.IsEnabled))
        # A mounted transcript can still be hydrating even without a tab switch.
        $retryCount=0
        foreach ($delay in @(120,300)) {
            if ($read.ok -or $read.code -notin @('source_unconfirmed','capture_unavailable') -or
                $read.diag -notmatch '^v2:(empty,|insufficient_tokens,|region_count$|region_time$|error$)') { break }
            if (($deadline - [datetime]::UtcNow).TotalMilliseconds -lt ($delay+400)) { break }
            Start-Sleep -Milliseconds $delay
            Test-FfExpired $deadline
            $current = Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount) -ProcessIds $ids
            $read = Get-FfTranscriptTokens -Window $current.window -ExpectedRecordingId $target.recordingId -MaxTokens $reqMaxTokens -MaxChars $reqMaxChars -SurfaceBuckets $current.buckets
            $retryCount++
            $diag = [string]$read.diag + ';v2_retry=' + $retryCount
            $copyIsDisabledEmpty = ([string]$read.diag -like 'v2:empty,*' -and $null -ne $current.buckets -and $current.buckets.copy.Count -eq 1 -and (-not [bool]$current.buckets.copy[0].Current.IsEnabled))
        }
        $v1Code = ''
        if ($read.diag -in @('v2:region_count','v2:region_time')) {
            # Ambiguous region: never fall through to a broader text reader.
            Stop-FfStep 'source_unconfirmed'
        }
        if ($copyIsDisabledEmpty) {
            $diag += ',empty_copy_disabled'
        } elseif (!$read.ok -and [string]$read.code -in @('source_unconfirmed', 'capture_unavailable')) {
            $v1Offscreen = $false
            try { if ($null -ne $current -and $null -ne $current.stop) { $v1Offscreen = [bool]$current.stop.Current.IsOffscreen } } catch { $v1Offscreen = $false }
            if ($v1Offscreen) {
                $v1Code = 'no_active_recording'
                $diag += ';v1:skipped_offscreen'
            } else {
                Test-FfExpired $deadline
                [void](Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount) -ProcessIds $ids)
                $v1Read = Get-FirefliesTranscript
                $v1Code = [string]$v1Read.code
                $diag += ';v1:' + $(if ($v1Read.ok) { 'ok' } else { $v1Code })
                if ($v1Read.ok) { $read = $v1Read }
            }
        }
        $swRead.Stop()
        $readMs = $swRead.Elapsed.TotalMilliseconds
        if ($read.ok) {
            if ([string]$read.sourceId -ne [string]$target.recordingId) { Stop-FfStep 'source_changed' }
            if ($null -ne $read.tokens) {
                $readerUsed = 'v2'
                $frame.tokens = $read.tokens
            } else {
                [void](Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount) -ProcessIds $ids)
                $readerUsed = 'v1'
                $frame.rows = $read.rows
            }
            $frame.ok = $true; $frame.sourceId = [string]$read.sourceId
            $meetingHint = Get-FfExplicitMeetingIdHint -Window $current.window -CacheKey ($target.windowId + '|' + $target.recordingId)
            if ($meetingHint) { $frame.meetingHint = $meetingHint }
            $script:FfLastCaptureSourceId = [string]$frame.sourceId
            $script:FfLastCaptureIsV2 = ($readerUsed -eq 'v2' -or [string]$current.stop.Current.Name -eq 'Recording')
            $script:FfLastCaptureMeetingHint = [string]$meetingHint
        } elseif ([string]$Request.clipboard -eq 'text-only' -and -not $copyIsDisabledEmpty -and $v1Code -ne 'no_active_recording' -and
            ([string]$read.diag -like 'v2:empty,*' -or [string]$read.diag -eq 'v2:too_long')) {
            # Controlled opt-in Copy fallback only when UIA confirmed an active textless/too-long Transcript surface.
            Test-FfExpired $deadline
            $current = Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount)
            $surface = Get-FfTranscriptSurface -Window $current.window
            if (!$surface.ok) { Stop-FfStep 'source_unconfirmed' }
            if ((Get-FfRuntimeId $surface.stop) -ne [string]$target.recordingId) { Stop-FfStep 'source_changed' }
            $clip = Read-FfClipboardTranscript -Copy $surface.copy -ProcessIds $ids -Deadline $deadline
            $clipboard = $clip.clipboard
            $diag += ';clip:' + $(if ($clip.ok) { 'ok' } else { [string]$clip.code })
            if (!$clip.ok) { Stop-FfStep $clip.code }
            [void](Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount))
            $readerUsed = 'clip'
            $frame.ok = $true; $frame.sourceId = [string]$target.recordingId; $frame.clipboardText = $clip.clipboardText
            $meetingHint = Get-FfExplicitMeetingIdHint -Window $current.window -CacheKey ($target.windowId + '|' + $target.recordingId)
            if ($meetingHint) { $frame.meetingHint = $meetingHint }
            $script:FfLastCaptureSourceId = [string]$frame.sourceId
            $script:FfLastCaptureIsV2 = ([string]$current.stop.Current.Name -eq 'Recording')
            $script:FfLastCaptureMeetingHint = [string]$meetingHint
        } else {
            Stop-FfStep $read.code
        }
        if ($frame.ok) {
            Test-FfExpired $deadline
            $script:FfRecentTranscriptObs=$null
            [void](Get-FfLockedTranscriptObservation -Target $target -ObsCount ([ref]$obsCount) -ProcessIds $ids)
        }
        if ($frame.ok -and $mutated -and ($Request.pipeline -eq $true -or [string]$Request.pipeline -eq '1')) {
            $capFrame = [ordered]@{
                ev = 'captured'
                op = $op
                sourceId = $frame.sourceId
                timing = [ordered]@{
                    observe_ms = [Math]::Round($observeMs, 2)
                    expand_ms = [Math]::Round($expandMs, 2)
                    tab_switch_ms = [Math]::Round($tabSwitchMs, 2)
                    read_ms = [Math]::Round($readMs, 2)
                    obs_count = $obsCount
                    reader = $readerUsed
                }
            }
            if ($frame.Contains('meetingHint')) { $capFrame.meetingHint = $frame.meetingHint }
            if ($null -ne $frame.tokens) { $capFrame.tokens = $frame.tokens }
            elseif ($null -ne $frame.rows) { $capFrame.rows = $frame.rows }
            elseif ($null -ne $frame.clipboardText) { $capFrame.clipboardText = $frame.clipboardText }
            if ($diag) { $capFrame.diag = $diag }
            Send-FfFrame $capFrame
            $capFrame = $null
            $frame = [ordered]@{ ev = 'result'; op = $op; ok = $true; sourceId = $frame.sourceId }
            if ($meetingHint) { $frame.meetingHint = $meetingHint }
        }
    } catch {
        $message = [string]$_.Exception.Message
        $frame.ok = $false
        $frame.code = $(if ($message.StartsWith('ff:')) { $message.Substring(3) } else { 'capture_unavailable' })
        $frame.Remove('rows'); $frame.Remove('tokens'); $frame.Remove('clipboardText'); $frame.Remove('sourceId')
    } finally {
        if ($mutated) {
            $swRestore = [Diagnostics.Stopwatch]::StartNew()
            $settleMs = 0
            if ($null -ne $expandedAt -and [string]$before.panel -eq 'collapsed') {
                # Time the panel has been open so far; wait the rest of FfMinOpenMs (at most 2 s) first.
                $openMs = [int]([DateTime]::UtcNow - $expandedAt).TotalMilliseconds
                $settleMs = [int][Math]::Max(0, [Math]::Min(2000, $script:FfMinOpenMs - $openMs))
                $settleMetricMs = [double]$settleMs
                $diag += $(if ($diag) { ';' } else { '' }) + 'open=' + ($openMs + $settleMs)
            }
            $restoreMs = [Math]::Max(2500, [Math]::Min(4500, ($deadline.AddSeconds(3) - [DateTime]::UtcNow).TotalMilliseconds))
            $restore = Restore-FfState -Target $target -Before $before -Left $left -TimeoutMs ([int]$restoreMs) -SettleMs $settleMs -HoverAnchor $collapseAnchor -RestoreForeground $foreground
            if ($restore -eq 'restored' -and $before.panel -eq 'collapsed') {
                try {
                    $handle=[IntPtr][int64]$observed.window.Current.NativeWindowHandle
                    if (![FfUiaCollapseWin32]::Responsive($handle)) { $restore='unconfirmed'; $diag+=';pill:unresponsive' }
                } catch { $restore='unconfirmed'; $diag+=';pill:unknown' }
            }
            if ($script:FfLastRestoreDiag) {
                $diag += $(if ($diag) { ';' } else { '' }) + 'col=' + $script:FfLastRestoreDiag
            }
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
            $swRestore.Stop()
            $restoreStageMs = $swRestore.Elapsed.TotalMilliseconds
        }
        try {
            $now = [FfUiaCollapseWin32]::GetForegroundWindow()
            if ($now -ne $foreground -and $foreground -ne [IntPtr]::Zero -and (Get-FfFocusPid $now) -in $ids -and [FfUiaCollapseWin32]::IsWindow($foreground)) {
                [void][FfUiaCollapseWin32]::RestoreFg($foreground)
                $fgRestored = $false
                for ($fgTry = 0; $fgTry -lt 10; $fgTry++) {
                    if ([FfUiaCollapseWin32]::GetForegroundWindow() -eq $foreground) { $fgRestored = $true; break }
                    Start-Sleep -Milliseconds 10
                }
                $focus = $(if ($fgRestored) { 'restored' } else { 'not_restored' })
            }
        } catch { $focus = 'not_restored' }
    }
    if ($frame.ok -and $restore -eq 'restored' -and $before.panel -eq 'collapsed') {
        try {
            $returned=Get-FfBoundPill $ids $target.pid
            if ($returned) {
                $returned.source=$target.recordingId
                $returned.clock=[Diagnostics.Stopwatch]::StartNew()
                $script:FfBoundPill=$returned
            }
        } catch { $script:FfBoundPill=$null }
    }
    if ($target -and $before -and $restore -in @('restored','not_needed') -and ($frame.ok -or $script:FfAutoOpened)) {
        try {
            if ($observed.window.Current.Name -eq 'Fireflies.ai') {
                $script:FfHideLease = @{at=[DateTime]::UtcNow;target=$target;before=$before;handle=[IntPtr][int64]$observed.window.Current.NativeWindowHandle}
            }
        } catch { $script:FfHideLease=$null }
    }
    $script:FfAutoOpened=$false
    $frame.restore = [ordered]@{ panel = $restore }
    $frame.effects = [ordered]@{ focus = $focus; clipboard = $clipboard }
    $frame.timing = [ordered]@{
        observe_ms = [Math]::Round($observeMs, 2)
        expand_ms = [Math]::Round($expandMs, 2)
        tab_switch_ms = [Math]::Round($tabSwitchMs, 2)
        read_ms = [Math]::Round($readMs, 2)
        settle_ms = [Math]::Round($settleMetricMs, 2)
        restore_ms = [Math]::Round($restoreStageMs, 2)
        obs_count = $obsCount
        reader = $readerUsed
    }
    # Reader stage codes only (no text): which layout reader answered and why another one refused.
    if ($diag) { $frame.diag = $diag }
    if (-not $frame.ok -and -not ($frame.code -eq 'no_active_recording' -and $diag -like 'obs:live_panel_closed,dock=open_fireflies*')) { $frame.meta = (Get-FfDiagMeta -ProcessIds $ids) }
    Send-FfFrame $frame
    $frame = $null
}

function Get-FfBoundPill([int[]]$Ids,[int]$OwnerId,$Returned=$null) {
    $wins=if($Returned){,@($Returned)}else{,@(Get-FfLiveAssistWindows -ProcessIds $Ids)}
    if ($wins.Count -ne 1) {return}
    $w=$wins[0]
    if ($w.Current.ProcessId -ne $OwnerId -or $w.Current.Name -ne 'Live Assist' -or
        !(Test-FfDockedOpenFirefliesPill -Window $w) -or (Test-FfPausedRecording -Window $w)) {return}
    $h=[IntPtr][int64]$w.Current.NativeWindowHandle
    if (!$h -or ![FfUiaCollapseWin32]::IsWindowVisible($h) -or [FfUiaCollapseWin32]::IsIconic($h)) {return}
    $buttons=@($w.FindAll($script:FfScope::Descendants,$script:FfHideRecordingBtnCond))
    if ($buttons.Count -ne 1 -or !$buttons[0].Current.IsEnabled) {return}
    $id=Get-FfRuntimeId $buttons[0]
    if (!$id) {return}
    return @{handle=$h;windowId=(Get-FfRuntimeId $w);buttonId=$id;button=$buttons[0];owner=$OwnerId}
}
function Test-FfBoundPill($Binding,$Source,[int[]]$Ids) {
    if (!$Binding -or !$Source -or $Binding.source -ne $Source -or $Binding.clock.ElapsedMilliseconds -gt 30000) {return $false}
    try {
        $p=Get-FfBoundPill $Ids $Binding.owner
        return ($p -and $p.handle -eq $Binding.handle -and $p.windowId -eq $Binding.windowId -and
            $p.buttonId -eq $Binding.buttonId -and $Binding.button.Current.IsEnabled -and
            $Binding.button.Equals($p.button) -and $Binding.clock.ElapsedMilliseconds -le 30000)
    } catch {return $false}
}
function Invoke-FfVerify {
    param($Request)
    $op = [string]$Request.op
    $frame = [ordered]@{ ev = 'verified'; op = $op; ok = $false; code = 'source_changed' }
    try {
        $ids = @(Get-FfProcessIds); $eid = [string]$Request.sourceId
        $allowV2 = ([bool]$Request.allowDockedV2 -or ($script:FfLastCaptureIsV2 -and [bool]$eid -and $eid -eq $script:FfLastCaptureSourceId))
        # A minimized sidebar can remain in UIA long after the overlay returns.
        # Pin the verification to the returned overlay, never to an unrelated window.
        $binding=$script:FfBoundPill
        $bound=($allowV2 -and $eid -and $binding -and $binding.source -eq $eid -and $binding.windowId)
        $verifyWindow = if ($bound) { $binding.windowId } else { $script:FfLastVerifyWindowId }
        $hint = if ($Request.meetingHint) { [string]$Request.meetingHint } else { $script:FfLastCaptureMeetingHint }
        foreach ($delay in @(0,100,220)) {
            if ($delay) { Start-Sleep -Milliseconds $delay }
            $chk = Test-FfActiveRecording -ProcessIds $ids -ExpectedRecordingId $eid -AllowDockedV2:$allowV2 -WindowId $verifyWindow -ExpectedMeetingHint $hint
            # A hidden/restored panel may briefly lose its controls even without a dock binding.
            # Retry only on the same window and recording. Never retry a changed source.
            if ($chk.ok -or $chk.code -notin @('no_active_recording','target_gone')) { break }
            if (!$bound -and (!$eid -or !$verifyWindow -or $chk.code -ne 'no_active_recording')) { break }
        }
        if (!$bound -and !$chk.ok -and $chk.code -eq 'target_gone' -and $script:FfLastVerifyWindowId) {
            $script:FfLastVerifyWindowId = ''
            $chk = Test-FfActiveRecording -ProcessIds $ids -ExpectedRecordingId $eid -AllowDockedV2:$allowV2 -ExpectedMeetingHint $hint
        }
        if ($chk.ok -and $chk.recordingId -eq 'docked:open_fireflies') {
            if (!(Test-FfBoundPill $script:FfBoundPill $eid $ids)) { Send-FfFrame $frame; return }
        } elseif ($chk.ok -and (!$eid -or $chk.recordingId -ne $eid)) {
            $frame.code='source_changed'
            Send-FfFrame $frame
            return
        }
        if ($chk.ok) {
            if ($chk.windowId) { $script:FfLastVerifyWindowId = [string]$chk.windowId }
            $frame.ok = $true; $frame.code = $null
        } elseif ($chk.code) {
            $frame.code = $chk.code
        }
    } catch { $frame.code = 'capture_unavailable' }
    Send-FfFrame $frame
}

function Invoke-FfOpenLive {
    param($Request)
    $op = [string]$Request.op
    $frame = [ordered]@{ ev = 'opened'; op = $op; ok = $false; code = 'open_failed' }
    try {
        $ids = @(Get-FfProcessIds)
        if (-not $ids.Count) {
            $frame.code = 'fireflies_not_running'
        } else {
            try {
                Initialize-FfCollapseWin32
                $preFg = [FfUiaCollapseWin32]::GetForegroundWindow()
                if ($preFg -ne [IntPtr]::Zero -and (Get-FfFocusPid $preFg) -notin $ids -and [FfUiaCollapseWin32]::IsWindow($preFg)) {
                    $script:FfPreOpenForeground = $preFg
                    $script:FfPreOpenAt = [DateTime]::UtcNow
                } else {
                    $script:FfPreOpenForeground = [IntPtr]::Zero
                }
            } catch { $script:FfPreOpenForeground = [IntPtr]::Zero }
            $useBg = ([string]$env:FF_CAPTURE_MINIMIZE_LEGACY -ne '1')
            $res = Invoke-FfOpenLiveSurface -ProcessIds $ids -TimeoutMs 4500 -Background:$useBg
            $script:FfAutoOpened = [bool]$res.ok
            $frame.ok = [bool]$res.ok
            $frame.code = $(if ($res.code) { [string]$res.code } else { $null })
            if ($null -ne $res.meta) { $frame.meta = $res.meta }
        }
    } catch {
        $frame.ok = $false
        $frame.code = 'open_failed'
    }
    Send-FfFrame $frame
}

function Invoke-FfMinimizeLive {
    param($Request)
    $op = [string]$Request.op
    $frame = [ordered]@{ ev = 'minimized'; op = $op; ok = $false; code = 'minimize_failed' }
    try {
        $lease=$script:FfHideLease
        $script:FfBoundPill=$null
        $script:FfReturnedPill=$null; $res = Invoke-FfMinimizeLiveWindow
        if ($res.ok -and $lease -and $lease.target.recordingId -eq $script:FfLastCaptureSourceId) {
            try {
                $pill=Get-FfBoundPill @() $lease.target.pid $script:FfReturnedPill
                if ($pill) {
                    $pill.source=$lease.target.recordingId
                    $pill.clock=[Diagnostics.Stopwatch]::StartNew()
                    $script:FfBoundPill=$pill
                }
            } catch {$script:FfBoundPill=$null}
        }
        if ($script:FfPreOpenForeground -and $script:FfPreOpenForeground -ne [IntPtr]::Zero) {
            $restoreFg = $script:FfPreOpenForeground
            $restoreAt = $script:FfPreOpenAt
            $script:FfPreOpenForeground = [IntPtr]::Zero
            try {
                if ($restoreAt -and (([DateTime]::UtcNow - $restoreAt).TotalSeconds -le 15) -and [FfUiaCollapseWin32]::IsWindow($restoreFg)) {
                    Initialize-FfCollapseWin32
                    $curFg = [FfUiaCollapseWin32]::GetForegroundWindow()
                    $ffIds = @(Get-FfProcessIds)
                    $curPid = Get-FfFocusPid $curFg
                    if ($curFg -ne $restoreFg -and ($curFg -eq [IntPtr]::Zero -or $curPid -in $ffIds -or $curPid -eq 0)) {
                        for ($fgTry = 0; $fgTry -lt 5; $fgTry++) {
                            [void][FfUiaCollapseWin32]::RestoreFg($restoreFg)
                            if ([FfUiaCollapseWin32]::GetForegroundWindow() -eq $restoreFg) { break }
                            Start-Sleep -Milliseconds 20
                        }
                    }
                }
            } catch {}
        }
        $frame.ok = [bool]$res.ok
        $frame.code = $(if ($res.code) { [string]$res.code } else { $null })
    } catch {
        $frame.ok = $false
        $frame.code = 'minimize_failed'
    }
    Send-FfFrame $frame
}

while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line.Length -gt 4096) { break }
    try { $request = $line | ConvertFrom-Json } catch { break }
    if ([string]$request.op -notmatch '^[a-f0-9]{32}$' -and [string]$request.cmd -ne 'exit') { break }
    # Other application instances must not drive the same UI concurrently.
    $eventName = @{capture='result';open_live='opened';minimize_live='minimized';verify='verified'}[[string]$request.cmd]
    $guard=$null; $owned=$false
    try {
        if ($eventName) {
            $guard=[Threading.Mutex]::new($false,'Local\FFAssistant.Capture.ST07')
            try { $owned=$guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
            if (!$owned) {
                Send-FfFrame ([ordered]@{ev=$eventName;op=$request.op;ok=$false;code='busy'})
                continue
            }
        }
    switch ([string]$request.cmd) {
        'ping' { Send-FfFrame ([ordered]@{ ev = 'pong'; op = [string]$request.op }) }
        'capture' { Invoke-FfCapture $request }
        'verify' { Invoke-FfVerify $request }
        'open_live' { Invoke-FfOpenLive $request }
        'minimize_live' { Invoke-FfMinimizeLive $request }
        default { exit 0 }
    }
    } finally {
        if ($owned) { $guard.ReleaseMutex() }
        if ($guard) { $guard.Dispose() }
    }
    $request = $null
}
