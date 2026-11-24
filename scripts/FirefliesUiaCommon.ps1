#requires -Version 5.1
# Shared UI Automation helpers for FirefliesCaptureWorker.ps1 and Restore-FirefliesState.ps1.
# ASCII-only source. Never writes transcript or clipboard text to disk, logs or stderr.
# No screen coordinates and no Minimize button are used: the panel is toggled only
# through the Notes toggle (TogglePattern) and tabs through Invoke/SelectionItem patterns.

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$script:FfAE = [System.Windows.Automation.AutomationElement]
$script:FfScope = [System.Windows.Automation.TreeScope]
$script:FfCT = [System.Windows.Automation.ControlType]

function Get-FfProcessIds {
    @(Get-Process -Name Fireflies -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
}

function Get-FfRuntimeId {
    param($Element)
    return ($Element.GetRuntimeId() -join '.')
}

function Test-FfVisible {
    param($Element)
    try { return ([bool]$Element.Current.IsEnabled -and -not [bool]$Element.Current.IsOffscreen) } catch { return $false }
}

function Find-FfNamed {
    param($Root, [string]$Name)
    $condition = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, $Name)
    return @($Root.FindAll($script:FfScope::Descendants, $condition))
}

function Get-FfToggle {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { return $pattern }
    return $null
}

function Test-FfSelected {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
        return [bool]$pattern.Current.IsSelected
    }
    return $false
}

function Invoke-FfElement {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); return $true }
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); return $true }
    return $false
}

function Get-FfLiveAssistWindows {
    param([int[]]$ProcessIds)
    $condition = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Live Assist')
    return @($script:FfAE::RootElement.FindAll($script:FfScope::Children, $condition) | Where-Object {
        $_.Current.ProcessId -in $ProcessIds -and -not $_.Current.IsOffscreen
    })
}

# Why no visible Live Assist window was found. Returns a short code only (never a window title):
# no_window, window_offscreen, no_assist_window,windows=N or probe_failed.
function Get-FfNoWindowDetail {
    param([int[]]$ProcessIds)
    try {
        $all = @($script:FfAE::RootElement.FindAll($script:FfScope::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
            $_.Current.ProcessId -in $ProcessIds
        })
        if (!$all.Count) { return 'no_window' }
        if (@($all | Where-Object { [string]$_.Current.Name -eq 'Live Assist' }).Count) { return 'window_offscreen' }
        return ('no_assist_window,windows=' + $all.Count)
    } catch { return 'probe_failed' }
}

# Observe the Live Assist window without changing it.
# Returns @{ok; code; detail; window; target; state; stop; notes; transcript}
function Get-FfObservation {
    param([int[]]$ProcessIds, [string]$WindowId = '')
    if (!$ProcessIds.Count) { return @{ok = $false; code = 'fireflies_not_running' } }
    $windows = @(Get-FfLiveAssistWindows $ProcessIds)
    if ($WindowId) {
        $windows = @($windows | Where-Object { (Get-FfRuntimeId $_) -eq $WindowId })
        if (!$windows.Count) { return @{ok = $false; code = 'target_gone' } }
    }
    if (!$windows.Count) { return @{ok = $false; code = 'no_active_recording'; detail = (Get-FfNoWindowDetail $ProcessIds) } }
    if ($windows.Count -gt 1) { return @{ok = $false; code = 'multiple_windows' } }
    $window = $windows[0]
    $buttonType = $script:FfCT::Button
    $tabType = $script:FfCT::TabItem
    $stops = @(Find-FfNamed $window 'Stop recording' | Where-Object { $_.Current.ControlType -eq $buttonType })
    if (!$stops.Count) { return @{ok = $false; code = 'no_active_recording'; detail = 'no_stop_button' } }
    if ($stops.Count -gt 1) { return @{ok = $false; code = 'multiple_controls' } }
    if (!$stops[0].Current.IsEnabled) { return @{ok = $false; code = 'no_active_recording'; detail = 'stop_disabled' } }
    $transcript = @(Find-FfNamed $window 'Transcript' | Where-Object {
        ($_.Current.ControlType -eq $buttonType -or $_.Current.ControlType -eq $tabType) -and (Test-FfVisible $_)
    })
    $notes = @(Find-FfNamed $window 'Notes' | Where-Object { $_.Current.IsEnabled -and $null -ne (Get-FfToggle $_) })
    $search = @(Find-FfNamed $window 'Search' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) })
    $copy = @(Find-FfNamed $window 'Copy' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) })
    if ($transcript.Count -gt 1 -or $notes.Count -gt 1 -or $search.Count -gt 1 -or $copy.Count -gt 1) {
        return @{ok = $false; code = 'multiple_controls' }
    }
    $panel = $null; $tab = 'none'; $tabName = $null
    if ($transcript.Count -eq 1) {
        $panel = 'expanded'
        if ($search.Count -eq 1 -and $copy.Count -eq 1) {
            $tab = 'transcript'
        } else {
            $tab = 'other'
            # Identify the visible selected tab only when it is unambiguous.
            $selected = @(@($window.FindAll($script:FfScope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) | Where-Object {
                ($_.Current.ControlType -eq $tabType -or $_.Current.ControlType -eq $buttonType) -and (Test-FfVisible $_) -and
                (Test-FfSelected $_) -and $_.Current.Name -ne 'Transcript' -and $_.Current.Name.Length -gt 0 -and $_.Current.Name.Length -le 40
            })
            if ($selected.Count -eq 1) { $tabName = [string]$selected[0].Current.Name }
        }
    } elseif ($notes.Count -eq 1 -and !$search.Count -and !$copy.Count) {
        $panel = 'collapsed'
    } else {
        return @{ok = $false; code = 'panel_state_unknown' }
    }
    return @{
        ok = $true
        window = $window
        stop = $stops[0]
        notes = $(if ($notes.Count) { $notes[0] } else { $null })
        transcript = $(if ($transcript.Count) { $transcript[0] } else { $null })
        target = [ordered]@{ pid = [int]$window.Current.ProcessId; windowId = (Get-FfRuntimeId $window); recordingId = (Get-FfRuntimeId $stops[0]) }
        state = [ordered]@{ panel = $panel; tab = $tab; tabName = $tabName }
    }
}

function Test-FfSameState {
    param($A, $B)
    if ($null -eq $A -or $null -eq $B) { return $false }
    if ([string]$A.panel -ne [string]$B.panel -or [string]$A.tab -ne [string]$B.tab) { return $false }
    if ($A.tabName -and $B.tabName -and [string]$A.tabName -ne [string]$B.tabName) { return $false }
    return $true
}

function Test-FfSameTarget {
    param($A, $B)
    return ($null -ne $A -and $null -ne $B -and [int]$A.pid -eq [int]$B.pid -and
        [string]$A.windowId -eq [string]$B.windowId -and [string]$A.recordingId -eq [string]$B.recordingId)
}

# Poll until the observed state matches $Want or the time limit passes.
function Wait-FfState {
    param([int[]]$ProcessIds, [string]$WindowId, $Want, [int]$TimeoutMs = 4000)
    $end = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(200, $TimeoutMs))
    do {
        Start-Sleep -Milliseconds 150
        $now = Get-FfObservation -ProcessIds $ProcessIds -WindowId $WindowId
        if ($now.ok -and (Test-FfSameState $now.state $Want)) { return $now }
    } while ([DateTime]::UtcNow -lt $end)
    return $null
}

# Undo only the changes FF Assistant made, and only if the user has not changed Fireflies since.
# $Before: state before the operation. $Left: state FF Assistant last put Fireflies into.
# Returns one of: not_needed, restored, user_changed, target_gone, unconfirmed.
function Restore-FfState {
    param($Target, $Before, $Left, [int]$TimeoutMs = 5000, [int]$SettleMs = 0)
    try {
        # FF-011: a panel opened moments ago is not closed at once; the wait comes BEFORE the state
        # checks, so a change the user makes meanwhile is still detected and never reverted.
        if ($SettleMs -gt 0 -and [string]$Before.panel -eq 'collapsed') { Start-Sleep -Milliseconds ([Math]::Min(3000, $SettleMs)) }
        $ids = @(Get-FfProcessIds)
        if ([int]$Target.pid -notin $ids) { return 'target_gone' }
        $now = Get-FfObservation -ProcessIds $ids -WindowId ([string]$Target.windowId)
        if (!$now.ok) { if ($now.code -eq 'target_gone') { return 'target_gone' } else { return 'unconfirmed' } }
        if (-not (Test-FfSameTarget $now.target $Target)) { return 'user_changed' }
        if (Test-FfSameState $now.state $Before) { return 'not_needed' }
        if (-not (Test-FfSameState $now.state $Left)) { return 'user_changed' }
        if ([string]$Before.panel -eq 'expanded' -and [string]$Before.tab -eq 'other') {
            if (-not $Before.tabName) { return 'unconfirmed' }
            $tabs = @(Find-FfNamed $now.window ([string]$Before.tabName) | Where-Object { Test-FfVisible $_ })
            if ($tabs.Count -ne 1 -or -not (Invoke-FfElement $tabs[0])) { return 'unconfirmed' }
        } elseif ([string]$Before.panel -eq 'collapsed') {
            if ($null -eq $now.notes) { return 'unconfirmed' }
            $toggle = Get-FfToggle $now.notes
            if ($null -eq $toggle) { return 'unconfirmed' }
            $toggle.Toggle()
        } else {
            return 'unconfirmed'
        }
        $final = Wait-FfState -ProcessIds $ids -WindowId ([string]$Target.windowId) -Want $Before -TimeoutMs $TimeoutMs
        if ($null -eq $final -or -not (Test-FfSameTarget $final.target $Target)) { return 'unconfirmed' }
        return 'restored'
    } catch {
        return 'unconfirmed'
    }
}
