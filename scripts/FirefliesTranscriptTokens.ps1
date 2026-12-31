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
    param($Window, $ExpectedPanel = $null, $Buckets = $null, [switch]$TokenRead)
    try {
        if ($null -eq $Window) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:window' } }
        $buckets = if ($null -ne $Buckets -and $null -eq $ExpectedPanel) { $Buckets } else { Find-FfSurfaceBucketed -Window $Window }
        $stops = $buckets.stops
        if ($stops.Count -ne 1 -or !$stops[0].Current.IsEnabled) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:stop' } }
        $search = $buckets.search
        $copy = $buckets.copy
        $tabs = $buckets.transcript
        $compactLiveView = ($tabs.Count -eq 0 -and $search.Count -eq 1 -and [string]$search[0].Current.Name -eq 'Find in transcript')
        if ($search.Count -ne 1 -or $copy.Count -ne 1 -or ($tabs.Count -ne 1 -and -not $compactLiveView)) {
            return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:anchors' }
        }
        # The transcript panel is the highest common ancestor of Search, Copy and the Transcript tab
        # that does not also contain the recording controls of the pill bar.
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        if ($null -ne $ExpectedPanel) {
            $searchChain = Get-FfAncestorChain $search[0] $walker $ExpectedPanel
            $copyChain = Get-FfAncestorChain $copy[0] $walker $ExpectedPanel
            if (-not ((Test-FfInChain $searchChain $ExpectedPanel) -and
                (Test-FfInChain $copyChain $ExpectedPanel))) {
                return @{ ok = $false; code = 'source_changed'; diag = 'v2:panel' }
            }
            if (-not $compactLiveView) {
                $tabChain = Get-FfAncestorChain $tabs[0] $walker $ExpectedPanel
                if (-not (Test-FfInChain $tabChain $ExpectedPanel)) {
                    return @{ ok = $false; code = 'source_changed'; diag = 'v2:panel' }
                }
            }
            return @{ ok = $true; diag = 'v2:surface'; panel = $ExpectedPanel; stop = $stops[0]; copy = $copy[0]; search = $search[0] }
        }
        $searchChain = Get-FfAncestorChain $search[0] $walker $Window
        $copyChain = Get-FfAncestorChain $copy[0] $walker $Window
        $tabChain = if ($compactLiveView) { $null } else { Get-FfAncestorChain $tabs[0] $walker $Window }
        $stopChain = Get-FfAncestorChain $stops[0] $walker $Window
        # Fireflies 2.1.3: the selector is outside the tab panel. Short lists do not scroll.
        if ($TokenRead -and $Window.Current.Name -eq 'Fireflies.ai' -and
            $search[0].Current.Name -eq 'Find in transcript' -and $copy[0].Current.IsEnabled) {
            foreach ($candidate in $searchChain) {
                if ($candidate.Equals($Window) -or (Test-FfInChain $stopChain $candidate)) { break }
                if ($candidate.Current.Name -ne 'Transcript' -or !(Test-FfInChain $copyChain $candidate)) { continue }
                $regions = @(Find-FfNamed $candidate 'Transcript' | Where-Object {
                    $_.Current.ControlType -eq $script:FfTokCT::Group -and !$_.Current.IsOffscreen
                })
                if ($regions.Count -ne 1) { return @{ok=$false; code='source_unconfirmed'; diag='v2:region_count'} }
                return @{ok=$true; diag='v2:region'; region=$regions[0]; panel=$candidate; stop=$stops[0]; search=$search[0]; copy=$copy[0]}
            }
        }
        $panel = $null
        foreach ($node in $searchChain) {
            if ($node.Equals($Window) -or (Test-FfInChain $stopChain $node)) { break }
            if ((Test-FfInChain $copyChain $node) -and ($compactLiveView -or (Test-FfInChain $tabChain $node))) { $panel = $node }
        }
        if ($null -eq $panel) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:panel' } }
        return @{ ok = $true; diag = 'v2:surface'; panel = $panel; stop = $stops[0]; copy = $copy[0]; search = $search[0]; searchChain = $searchChain; copyChain = $copyChain }
    } catch {
        return @{ ok = $false; code = 'capture_unavailable'; diag = 'v2:error' }
    }
}

$script:FfTokAE = [System.Windows.Automation.AutomationElement]
$script:FfTokCT = [System.Windows.Automation.ControlType]
$script:FfTokScope = [System.Windows.Automation.TreeScope]
$script:FfTokScrollCond = [System.Windows.Automation.PropertyCondition]::new($script:FfTokAE::IsScrollPatternAvailableProperty, $true)
$script:FfTokTextCond = [System.Windows.Automation.PropertyCondition]::new($script:FfTokAE::ControlTypeProperty, $script:FfTokCT::Text)
$script:FfTokCacheReq = [System.Windows.Automation.CacheRequest]::new()
$script:FfTokCacheReq.Add($script:FfTokAE::NameProperty)
$script:FfTokCacheReq.Add($script:FfTokAE::ControlTypeProperty)
$script:FfTokCacheReq.TreeScope = $script:FfTokScope::Element
$script:FfTokCacheReq.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition

# Returns @{ok; code; diag; sourceId; tokens}
function Get-FfTranscriptTokens {
    param($Window, [string]$ExpectedRecordingId = '', [int]$MaxTokens = 600, [int]$MaxChars = 36000, $SurfaceBuckets = $null)
    $scope = $script:FfTokScope
    try {
        $surface = Get-FfTranscriptSurface -Window $Window -Buckets $SurfaceBuckets -TokenRead
        if (!$surface.ok) { return $surface }
        $sourceId = Get-FfRuntimeId $surface.stop
        if ($ExpectedRecordingId -and $sourceId -ne $ExpectedRecordingId) {
            return @{ ok = $false; code = 'source_changed'; diag = 'v2:changed' }
        }
        # Prefer a single scrollable list scoped to the narrowest Search+Copy container inside the
        # panel; in Fireflies.ai 2.1.2 RootView holds 10 scrollers while the transcript root holds 1.
        $panel = $surface.panel
        $root = $panel; $rootKind = 'panel'
        if ($surface.ContainsKey('region')) {
            $root = $surface.region
            $rootKind = 'transcript_region'
        } else {
            $scrollers = @()
            $sChain = $surface.searchChain
            $cChain = $surface.copyChain
            if (($null -eq $sChain -or $null -eq $cChain) -and $null -ne $surface.search -and $null -ne $surface.copy) {
                $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
                $sChain = Get-FfAncestorChain $surface.search $walker $panel
                $cChain = Get-FfAncestorChain $surface.copy $walker $panel
            }
            if ($null -ne $sChain -and $null -ne $cChain) {
                $lowestCommon = $panel
                foreach ($node in $sChain) {
                    if (Test-FfInChain $cChain $node) {
                        $lowestCommon = $node
                        break
                    }
                    if ($node.Equals($panel)) { break }
                }
                if ($null -ne $lowestCommon) {
                    $candScrollers = @($lowestCommon.FindAll($scope::Descendants, $script:FfTokScrollCond))
                    if ($candScrollers.Count -eq 1) {
                        $scrollers = $candScrollers
                    } elseif ($candScrollers.Count -gt 1) {
                        $scrollers = $candScrollers
                        $root = $lowestCommon
                    }
                }
            }
            if ($scrollers.Count -eq 0) {
                $scrollers = @($panel.FindAll($scope::Descendants, $script:FfTokScrollCond))
            }
            # Ignore accessibility live-region scrollers (e.g. Fireflies 2.1.2 StatusBar screen-reader-announcer)
            # that otherwise hijack $root on short meetings before the real transcript list overflows.
            if ($scrollers.Count -gt 0) {
                $statusCt = $script:FfTokCT::StatusBar
                $scrollers = @($scrollers | Where-Object {
                    try {
                        if ($_.Current.ControlType -eq $statusCt) { return $false }
                        if ([string]$_.Current.ClassName -like '*screen-reader-announcer*') { return $false }
                        return $true
                    } catch { return $false }
                })
            }
            if ($scrollers.Count -eq 1) { $root = $scrollers[0]; $rootKind = 'scroll' }
            elseif ($scrollers.Count -gt 1) {
                $visScrollers = @($scrollers | Where-Object { try { -not [bool]$_.Current.IsOffscreen } catch { $false } })
                if ($visScrollers.Count -eq 1) { $root = $visScrollers[0]; $rootKind = 'scroll' }
                else { $rootKind = 'panel_multi_scroll' }
            }

        }
        $pieces = [Collections.Generic.List[string]]::new([Math]::Min($MaxTokens, 64))
        $chars = 0; $sawNonEmpty = $false; $tooLong = $false; $usedTailWalk = $false
        $tailWalkForceOn = ([string]$env:FF_CAPTURE_TAIL_WALK -eq '1')
        $tailWalkDisabled = ([string]$env:FF_CAPTURE_TAIL_WALK -eq '0')
        $tailWalkMinRows = if ($tailWalkForceOn) { 6 } else { 20 }
        if ((-not $tailWalkDisabled) -and $rootKind -eq 'scroll') {
            # FF-RA-06: walk only the newest row containers in scrollArea backwards so read_ms
            # stays O(K_tail) instead of O(N_total) on long meetings (>=20 rows by default; >=6 with =1; opt-out via =0).
            try {
                $rowParent = $root
                $rows = @($rowParent.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition))
                if ($rows.Count -eq 1) {
                    $innerRows = @($rows[0].FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition))
                    if ($innerRows.Count -ge $tailWalkMinRows) { $rows = $innerRows }
                }
                if ($rows.Count -ge $tailWalkMinRows) {
                    $tailPieces = [Collections.Generic.List[string]]::new([Math]::Min($MaxTokens, 256))
                    $tailChars = 0; $tailNonEmpty = $false; $tailTooLong = $false
                    for ($r = $rows.Count - 1; $r -ge 0; $r--) {
                        $rowFound = $null
                        $rowAct = $script:FfTokCacheReq.Activate()
                        try { $rowFound = $rows[$r].FindAll($scope::Descendants, $script:FfTokTextCond) } finally { $rowAct.Dispose() }
                        for ($j = $rowFound.Count - 1; $j -ge 0; $j--) {
                            $name = [string]$rowFound[$j].Cached.Name
                            if ([string]::IsNullOrWhiteSpace($name)) { continue }
                            $tailNonEmpty = $true
                            if ($tailPieces.Count -ge $MaxTokens) { break }
                            if ($tailChars + $name.Length -gt $MaxChars) {
                                if ($tailPieces.Count -eq 0) { $tailTooLong = $true }
                                break
                            }
                            $tailPieces.Add($name)
                            $tailChars += $name.Length
                        }
                        if ($tailTooLong -or $tailPieces.Count -ge $MaxTokens -or $tailChars -ge $MaxChars) { break }
                    }
                    if ($tailNonEmpty -and -not $tailTooLong -and $tailPieces.Count -ge 2) {
                        $pieces = $tailPieces
                        $chars = $tailChars
                        $sawNonEmpty = $true
                        $usedTailWalk = $true
                    }
                }
            } catch {
                $usedTailWalk = $false
            }
        }
        if (-not $usedTailWalk) {
            $found = $null
            $activation = $script:FfTokCacheReq.Activate()
            try { $found = $root.FindAll($scope::Descendants, $script:FfTokTextCond) } finally { $activation.Dispose() }
            # Walk backwards so only the newest tail tokens up to MaxTokens / MaxChars are materialized.
            $pieces = [Collections.Generic.List[string]]::new([Math]::Min($MaxTokens, [Math]::Max(1, $found.Count)))
            $chars = 0; $sawNonEmpty = $false; $tooLong = $false
            for ($i = $found.Count - 1; $i -ge 0; $i--) {
                $name = [string]$found[$i].Cached.Name
                if ([string]::IsNullOrWhiteSpace($name)) { continue }
                $sawNonEmpty = $true
                if ($pieces.Count -ge $MaxTokens) { break }
                if ($chars + $name.Length -gt $MaxChars) {
                    if ($pieces.Count -eq 0) { $tooLong = $true }
                    break
                }
                $pieces.Add($name)
                $chars += $name.Length
            }
        }
        if (-not $sawNonEmpty) { return @{ ok = $false; code = 'source_unconfirmed'; diag = ('v2:empty,root=' + $rootKind) } }
        if ($tooLong -or $pieces.Count -eq 0) { return @{ ok = $false; code = 'source_unconfirmed'; diag = 'v2:too_long' } }
        $pieces.Reverse()
        $tokens = [string[]]$pieces.ToArray()
        $pieces = $null
        if ($tokens.Count -lt 2) {
            return @{ ok = $false; code = 'source_unconfirmed'; diag = ('v2:insufficient_tokens,root=' + $rootKind + ',tokens=' + $tokens.Count) }
        }

        if ($rootKind -eq 'transcript_region') {
            $timed = $false
            for ($i=0; $i -lt $tokens.Count-1; $i++) {
                if ($tokens[$i].Trim() -match '^(?:\d{1,3}:)?\d{1,3}:[0-5]\d$' -and $tokens[$i+1] -match '\p{L}') { $timed=$true; break }
            }
            if (!$timed) { return @{ok=$false; code='source_unconfirmed'; diag='v2:region_time'} }
            $confirmed = Get-FfTranscriptSurface -Window $Window -TokenRead
            if (!$confirmed.ok -or !$confirmed.ContainsKey('region') -or !$confirmed.region.Equals($root) -or
                !$confirmed.panel.Equals($panel) -or (Get-FfRuntimeId $confirmed.stop) -ne $sourceId) {
                return @{ok=$false; code='source_changed'; diag='v2:region_changed'}
            }
        }
        # Fast post-read verification: check locked stop/search/copy handles directly instead of
        # re-scanning the entire Electron window DOM a second time (~150-250 ms saved per read).
        $sameAfter = ($rootKind -eq 'transcript_region')
        if (!$sameAfter) {
        try {
            $stopAfterId = Get-FfRuntimeId $surface.stop
            if ($stopAfterId -eq $sourceId -and [bool]$surface.stop.Current.IsEnabled) {
                $walkerAfter = [System.Windows.Automation.TreeWalker]::RawViewWalker
                $sOk = (Test-FfInChain (Get-FfAncestorChain $surface.search $walkerAfter $panel) $panel)
                $cOk = (Test-FfInChain (Get-FfAncestorChain $surface.copy $walkerAfter $panel) $panel)
                if ($sOk -and $cOk) { $sameAfter = $true }
            }
        } catch {
            $sameAfter = $false
        }
        }
        if (-not $sameAfter) {
            # Fallback to full anchor scan only if direct handle check could not confirm.
            $after = Get-FfTranscriptSurface -Window $Window -ExpectedPanel $panel
            if (!$after.ok -or (Get-FfRuntimeId $after.stop) -ne $sourceId -or !$after.panel.Equals($panel)) {
                return @{ ok = $false; code = 'source_changed'; diag = 'v2:changed' }
            }
        }
        return @{
            ok = $true; code = $null
            diag = ('v2:ok,root=' + $rootKind + ',tokens=' + $tokens.Count + $(if ($usedTailWalk) { ',tail=1' } else { '' }))
            sourceId = $sourceId
            tokens = $tokens
        }
    } catch {
        return @{ ok = $false; code = 'capture_unavailable'; diag = 'v2:error' }
    }
}
