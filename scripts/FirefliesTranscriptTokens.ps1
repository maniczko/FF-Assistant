#requires -Version 5.1
# Layout-tolerant transcript reader for Fireflies Desktop 2.x (FF-009). ASCII-only source.
# Read-only: it never invokes, focuses, scrolls or clicks anything and never uses the clipboard.
# It returns the text pieces of the visible Transcript tab in UI tree order; the host (Node)
# splits them into utterances, where that logic is unit-tested. Text stays in memory only and is
# never logged or written to disk. Requires FirefliesUiaCommon.ps1 to be dot-sourced first.

function Get-FfAncestorChain {
    param($Element, $Walker, $Stop, [int]$Limit = 60)
    $chain = [Collections.Generic.List[object]]::new()
    $node = $Walker.GetParent($Element)
    while ($null -ne $node -and $chain.Count -lt $Limit) {
        $chain.Add($node)
        if ($null -ne $Stop -and $node.Equals($Stop)) { break }
        $node = $Walker.GetParent($node)
    }
    return , $chain
}

function Test-FfInChain {
    param($Chain, $Element)
    foreach ($item in $Chain) { if ($item.Equals($Element)) { return $true } }
    return $false
}

# Check the same scoped anchors used by the token reader, without reading any text.
function Get-FfTranscriptSurface {
    param($Window)
    $ct = [System.Windows.Automation.ControlType]
    try {
        if ($null -eq $Window) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:window' } }
        $stops = @(Find-FfNamed $Window 'Stop recording' | Where-Object { $_.Current.ControlType -eq $ct::Button })
        if ($stops.Count -ne 1 -or !$stops[0].Current.IsEnabled) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:stop' } }
        $search = @(Find-FfNamed $Window 'Search' | Where-Object { $_.Current.ControlType -eq $ct::Button -and (Test-FfVisible $_) })
        $copy = @(Find-FfNamed $Window 'Copy' | Where-Object { $_.Current.ControlType -eq $ct::Button -and (Test-FfVisible $_) })
        $tabs = @(Find-FfNamed $Window 'Transcript' | Where-Object {
            ($_.Current.ControlType -eq $ct::Button -or $_.Current.ControlType -eq $ct::TabItem) -and (Test-FfVisible $_)
        })
        if ($search.Count -ne 1 -or $copy.Count -ne 1 -or $tabs.Count -ne 1) {
            return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:anchors' }
        }
        # The transcript panel is the highest common ancestor of Search, Copy and the Transcript tab
        # that does not also contain the recording controls of the pill bar.
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $searchChain = Get-FfAncestorChain $search[0] $walker $Window
        $copyChain = Get-FfAncestorChain $copy[0] $walker $Window
        $tabChain = Get-FfAncestorChain $tabs[0] $walker $Window
        $stopChain = Get-FfAncestorChain $stops[0] $walker $Window
        $panel = $null
        foreach ($node in $searchChain) {
            if ($node.Equals($Window) -or (Test-FfInChain $stopChain $node)) { break }
            if ((Test-FfInChain $copyChain $node) -and (Test-FfInChain $tabChain $node)) { $panel = $node }
        }
        if ($null -eq $panel) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:panel' } }
        return @{ ok = $true; diag = 'v2:surface'; panel = $panel; stop = $stops[0]; copy = $copy[0] }
    } catch {
        return @{ ok = $false; code = 'capture_unavailable'; diag = 'v2:error' }
    }
}

# Returns @{ok; code; diag; sourceId; tokens}
function Get-FfTranscriptTokens {
    param($Window, [string]$ExpectedRecordingId = '', [int]$MaxTokens = 4000, [int]$MaxChars = 400000)
    $ct = [System.Windows.Automation.ControlType]
    $ae = [System.Windows.Automation.AutomationElement]
    $scope = [System.Windows.Automation.TreeScope]
    try {
        $surface = Get-FfTranscriptSurface -Window $Window
        if (!$surface.ok) { return $surface }
        $sourceId = Get-FfRuntimeId $surface.stop
        if ($ExpectedRecordingId -and $sourceId -ne $ExpectedRecordingId) {
            return @{ ok = $false; code = 'source_changed'; diag = 'v2:changed' }
        }
        # Prefer a single scrollable list inside the panel: it excludes the toolbar and footer notes.
        $panel = $surface.panel
        $root = $panel; $rootKind = 'panel'
        $scrollCondition = [System.Windows.Automation.PropertyCondition]::new($ae::IsScrollPatternAvailableProperty, $true)
        $scrollers = @($panel.FindAll($scope::Descendants, $scrollCondition))
        if ($scrollers.Count -eq 1) { $root = $scrollers[0]; $rootKind = 'scroll' }
        elseif ($scrollers.Count -gt 1) { $rootKind = 'panel_multi_scroll' }

        $request = [System.Windows.Automation.CacheRequest]::new()
        $request.Add($ae::NameProperty)
        $request.Add($ae::ControlTypeProperty)
        $request.TreeScope = $scope::Element
        $request.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
        $textCondition = [System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty, $ct::Text)
        $found = $null
        $activation = $request.Activate()
        try { $found = $root.FindAll($scope::Descendants, $textCondition) } finally { $activation.Dispose() }
        $pieces = [Collections.Generic.List[string]]::new()
        foreach ($item in $found) {
            $name = [string]$item.Cached.Name
            if ([string]::IsNullOrWhiteSpace($name)) { continue }
            $pieces.Add($name)
        }
        if ($pieces.Count -eq 0) { return @{ ok = $false; code = 'source_unconfirmed'; diag = ('v2:empty,root=' + $rootKind) } }
        # Keep the newest part only: the host needs a bounded context near the latest utterance.
        $start = [Math]::Max(0, $pieces.Count - $MaxTokens)
        $chars = 0
        for ($i = $pieces.Count - 1; $i -ge $start; $i--) {
            $chars += $pieces[$i].Length
            if ($chars -gt $MaxChars) { $start = $i + 1; break }
        }
        if ($start -ge $pieces.Count) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:too_long' } }
        $tokens = [string[]]$pieces.GetRange($start, $pieces.Count - $start).ToArray()
        $pieces = $null

        # The recording and the Transcript tab must still be the same after the read.
        $after = Get-FfTranscriptSurface -Window $Window
        if (!$after.ok -or (Get-FfRuntimeId $after.stop) -ne $sourceId -or !$after.panel.Equals($panel)) {
            return @{ ok = $false; code = 'source_changed'; diag = 'v2:changed' }
        }
        return @{
            ok = $true; code = $null
            diag = ('v2:ok,root=' + $rootKind + ',tokens=' + $tokens.Count)
            sourceId = $sourceId
            tokens = $tokens
        }
    } catch {
        return @{ ok = $false; code = 'capture_unavailable'; diag = 'v2:error' }
    }
}
