#requires -Version 5.1
# Read the supported Live Assist layout. Called only by the isolated desktop reader.

function Get-FfTranscriptAnchors {
    param($Root, [string]$Name, [switch]$AllowEdit, [switch]$AllowTab, [switch]$AllowDisabled)
    $ae = [System.Windows.Automation.AutomationElement]
    $condition = [System.Windows.Automation.PropertyCondition]::new($ae::NameProperty, $Name)
    foreach ($item in $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        $ct = $item.Current.ControlType
        $ctOk = ($ct -eq [System.Windows.Automation.ControlType]::Button) -or
            ($AllowEdit -and $ct -eq [System.Windows.Automation.ControlType]::Edit) -or
            ($AllowTab -and $ct -eq [System.Windows.Automation.ControlType]::TabItem)
        $enOk = $AllowDisabled -or [bool]$item.Current.IsEnabled
        if ($ctOk -and !$item.Current.IsOffscreen -and $enOk) { $item }
    }
}

function Get-FirefliesTranscript {
    $ErrorActionPreference = 'Stop'
    $failure = { param($code) @{ok=$false;code=$code} }
    try {
        $processes = @(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
        if (!$processes.Count) { return (& $failure 'fireflies_not_running') }
        $ae = [System.Windows.Automation.AutomationElement]
        $scope = [System.Windows.Automation.TreeScope]
        $type = [System.Windows.Automation.ControlType]
        $named = [System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Live Assist')
        $windows = @($ae::RootElement.FindAll($scope::Children,$named) | Where-Object {
            $_.Current.ProcessId -in $processes.Id -and !$_.Current.IsOffscreen
        })
        if (!$windows.Count) {
            $mainCond = [System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Fireflies.ai')
            $windows = @($ae::RootElement.FindAll($scope::Children,$mainCond) | Where-Object {
                $_.Current.ProcessId -in $processes.Id -and !$_.Current.IsOffscreen -and
                (@(Get-FfTranscriptAnchors $_ 'Stop recording').Count -gt 0 -or @(Get-FfTranscriptAnchors $_ 'Recording').Count -gt 0)
            })
        }
        if (!$windows.Count) { return (& $failure 'no_active_recording') }
        if ($windows.Count -ne 1) { return (& $failure 'source_unconfirmed') }
        $window = $windows[0]
        $record = @(Get-FfTranscriptAnchors $window 'Stop recording')
        if (!$record.Count) { $record = @(Get-FfTranscriptAnchors $window 'Recording') }
        if (!$record.Count) { return (& $failure 'no_active_recording') }
        if ($record.Count -ne 1) { return (& $failure 'source_unconfirmed') }
        $transcript = @(Get-FfTranscriptAnchors $window 'Transcript' -AllowTab)
        $search = @(Get-FfTranscriptAnchors $window 'Search')
        $compactLive = $false
        if (!$search.Count) {
            $search = @(Get-FfTranscriptAnchors $window 'Find in transcript' -AllowEdit)
            if ($search.Count -eq 1 -and !$transcript.Count) { $compactLive = $true }
        }
        $copy = @(Get-FfTranscriptAnchors $window 'Copy')
        if (!$copy.Count) {
            $copy = @(Get-FfTranscriptAnchors $window 'Copy transcript' -AllowDisabled)
        }
        if (!$transcript.Count -and -not $compactLive) { return (& $failure 'transcript_closed') }
        if (!$search.Count -or !$copy.Count) { return (& $failure 'transcript_tab_required') }
        if ($transcript.Count -gt 1 -or ($transcript.Count -eq 0 -and -not $compactLive) -or $search.Count -ne 1 -or $copy.Count -ne 1) {
            return (& $failure 'source_unconfirmed')
        }
        # Observed Fireflies layout: the first shared group enclosing Transcript,
        # Search and Copy directly contains the speech list as a sibling of the toolbar.
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $panel = $walker.GetParent($search[0])
        while ($null -ne $panel -and $panel.Current.ControlType -eq $type::Group) {
            $tabs = if ($compactLive) { @() } else { @(Get-FfTranscriptAnchors $panel 'Transcript' -AllowTab) }
            $copies = @(
                @(Get-FfTranscriptAnchors $panel 'Copy') +
                @(Get-FfTranscriptAnchors $panel 'Copy transcript' -AllowDisabled)
            )
            if (($compactLive -or $tabs.Count -eq 1) -and $copies.Count -eq 1) { break }
            $panel = $walker.GetParent($panel)
        }
        if ($null -eq $panel -or $panel.Current.ControlType -ne $type::Group -or $panel.Current.IsOffscreen) {
            return (& $failure 'source_unconfirmed')
        }
        if (@(Get-FfTranscriptAnchors $panel 'Stop recording').Count -or @(Get-FfTranscriptAnchors $panel 'Recording').Count) { return (& $failure 'source_unconfirmed') }
        $document = $panel
        while ($null -ne $document -and $document.Current.ControlType -ne $type::Document -and !$document.Equals($window)) {
            $document = $walker.GetParent($document)
        }
        if ($null -eq $document -or $document.Current.ControlType -ne $type::Document -or
            (@(Get-FfTranscriptAnchors $document 'Stop recording').Count -ne 1 -and @(Get-FfTranscriptAnchors $document 'Recording').Count -ne 1)) {
            return (& $failure 'source_unconfirmed')
        }
        $all = [System.Windows.Automation.Condition]::TrueCondition
        $groups = @($panel.FindAll($scope::Children,$all) | Where-Object {
            $_.Current.ControlType -eq $type::Group -and !$_.Current.IsOffscreen
        })
        $candidates = @()
        foreach ($group in $groups) {
            $children = $group.FindAll($scope::Children,$all)
            if ($children.Count -lt 4) { continue }
            $types = @($children | ForEach-Object {$_.Current.ControlType})
            if ($types -contains $type::Image -and @($types | Where-Object {
                $_ -ne $type::Text -and $_ -ne $type::Image
            }).Count -eq 0) {
                $candidates += ,$children
            }
        }
        if ($candidates.Count -ne 1) { return (& $failure 'source_unconfirmed') }
        $rows = [Collections.Generic.List[object]]::new()
        $current = $null
        $children = $candidates[0]
        # Start at one full row near the tail. Offscreen text is part of this
        # same list and is retained. The reader's parent bounds blocking UIA.
        $start = [Math]::Max(0, $children.Count - 100)
        if ($start -gt 0) {
            while ($start -lt $children.Count -and $children.Item($start).Current.ControlType -ne $type::Image) {
                $start++
            }
        }
        for ($i = $start; $i -lt $children.Count; $i++) {
            $node = $children.Item($i)
            if ($node.Current.ControlType -eq $type::Image) {
                $current = [Collections.Generic.List[string]]::new()
                $rows.Add($current)
                continue
            }
            $pattern = $null
            if ($null -eq $current -or !$node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) {
                return (& $failure 'source_unconfirmed')
            }
            $text = $pattern.DocumentRange.GetText(1001)
            if ($null -eq $text -or $text.Length -gt 1000) { return (& $failure 'source_unconfirmed') }
            $current.Add($text)
        }
        $recordAfter = @(Get-FfTranscriptAnchors $window 'Stop recording')
        if (!$recordAfter.Count) { $recordAfter = @(Get-FfTranscriptAnchors $window 'Recording') }
        if ($recordAfter.Count -ne 1 -or !$recordAfter[0].Equals($record[0]) -or
            (@(Get-FfTranscriptAnchors $window 'Search').Count -ne 1 -and @(Get-FfTranscriptAnchors $window 'Find in transcript' -AllowEdit).Count -ne 1)) {
            return (& $failure 'source_unconfirmed')
        }
        return @{ok=$true;rows=$rows.ToArray();sourceId=($record[0].GetRuntimeId() -join '.')}
    } catch {
        return (& $failure 'capture_unavailable')
    }
}
