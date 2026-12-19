#requires -Version 5.1
# Read the supported Live Assist layout. Called only by the isolated desktop reader.

function Get-FfTranscriptAnchors {
    param($Root, [string]$Name)
    $ae = [System.Windows.Automation.AutomationElement]
    $condition = [System.Windows.Automation.PropertyCondition]::new($ae::NameProperty, $Name)
    foreach ($item in $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($item.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            !$item.Current.IsOffscreen -and $item.Current.IsEnabled) { $item }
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
        if (!$windows.Count) { return (& $failure 'no_active_recording') }
        if ($windows.Count -ne 1) { return (& $failure 'windows_multiple') }
        $window = $windows[0]
        $record = @(Get-FfTranscriptAnchors $window 'Stop recording')
        if (!$record.Count) { return (& $failure 'no_active_recording') }
        if ($record.Count -ne 1) { return (& $failure 'record_multiple') }
        $transcript = @(Get-FfTranscriptAnchors $window 'Transcript')
        $search = @(Get-FfTranscriptAnchors $window 'Search')
        $copy = @(Get-FfTranscriptAnchors $window 'Copy')
        if (!$transcript.Count) { return (& $failure 'transcript_closed') }
        if (!$search.Count -or !$copy.Count) { return (& $failure 'transcript_tab_required') }
        if ($transcript.Count -ne 1 -or $search.Count -ne 1 -or $copy.Count -ne 1) {
            return (& $failure 'anchors_multiple')
        }
        # Observed Fireflies layout: the first shared group enclosing Transcript,
        # Search and Copy directly contains the speech list as a sibling of the toolbar.
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $panel = $walker.GetParent($search[0])
        while ($null -ne $panel -and $panel.Current.ControlType -eq $type::Group) {
            $tabs = @(Get-FfTranscriptAnchors $panel 'Transcript')
            $copies = @(Get-FfTranscriptAnchors $panel 'Copy')
            if ($tabs.Count -eq 1 -and $copies.Count -eq 1) { break }
            $panel = $walker.GetParent($panel)
        }
        if ($null -eq $panel -or $panel.Current.ControlType -ne $type::Group -or $panel.Current.IsOffscreen) {
            return (& $failure 'panel_not_found')
        }
        if (@(Get-FfTranscriptAnchors $panel 'Stop recording').Count) { return (& $failure 'panel_contains_record') }
        $document = $panel
        while ($null -ne $document -and $document.Current.ControlType -ne $type::Document -and !$document.Equals($window)) {
            $document = $walker.GetParent($document)
        }
        if ($null -eq $document -or $document.Current.ControlType -ne $type::Document -or
            @(Get-FfTranscriptAnchors $document 'Stop recording').Count -ne 1) {
            return (& $failure 'document_invalid')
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
        if ($candidates.Count -ne 1) {
  $shapes = @()
  foreach ($g in $groups) {
    $c = @($g.FindAll($scope::Children,$all))
    $d = @($g.FindAll($scope::Descendants,$all))
    $shapes += @{children=$c.Count; childText=@($c | Where-Object {$_.Current.ControlType -eq $type::Text}).Count; childImage=@($c | Where-Object {$_.Current.ControlType -eq $type::Image}).Count; childGroup=@($c | Where-Object {$_.Current.ControlType -eq $type::Group}).Count; descendantText=@($d | Where-Object {$_.Current.ControlType -eq $type::Text}).Count; descendantImage=@($d | Where-Object {$_.Current.ControlType -eq $type::Image}).Count}
  }
    $levels = @()
  $cur = $panel
  for ($depth=0; $depth -lt 5 -and $null -ne $cur; $depth++) {
    $direct = @($cur.FindAll($scope::Children,$all))
    $summaries = @()
    foreach ($item in $direct) {
      $desc = @($item.FindAll($scope::Descendants,$all))
      $kind = if ($item.Current.ControlType -eq $type::Group) {'group'} elseif ($item.Current.ControlType -eq $type::Text) {'text'} elseif ($item.Current.ControlType -eq $type::Image) {'image'} elseif ($item.Current.ControlType -eq $type::Document) {'document'} else {'other'}
      $summaries += @{type=$kind; offscreen=$item.Current.IsOffscreen; text=@($desc | Where-Object {$_.Current.ControlType -eq $type::Text}).Count; image=@($desc | Where-Object {$_.Current.ControlType -eq $type::Image}).Count}
    }
    $levels += @{depth=$depth; children=$summaries}
    if ($cur.Equals($document)) { break }
    $cur=$walker.GetParent($cur)
  }
  return @{ok=$false; code='speech_list_candidates'; candidates=$candidates.Count; levels=$levels}
}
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
                return (& $failure 'row_pattern_missing')
            }
            $text = $pattern.DocumentRange.GetText(1001)
            if ($null -eq $text -or $text.Length -gt 1000) { return (& $failure 'row_text_invalid') }
            $current.Add($text)
        }
        $recordAfter = @(Get-FfTranscriptAnchors $window 'Stop recording')
        if ($recordAfter.Count -ne 1 -or !$recordAfter[0].Equals($record[0]) -or
            @(Get-FfTranscriptAnchors $window 'Search').Count -ne 1) {
            return (& $failure 'source_changed')
        }
        return @{ok=$true;rows=$rows.ToArray();sourceId=($record[0].GetRuntimeId() -join '.')}
    } catch {
        return (& $failure 'capture_unavailable')
    }
}

[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
 Add-Type -AssemblyName UIAutomationClient
 Add-Type -AssemblyName UIAutomationTypes
 $r = Get-FirefliesTranscript
 if ($r.ok) { $out = @{ok=$true; code='reader_ok'; rows=@($r.rows).Count} } else { $out = $r }
 [Console]::WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 10))
} catch { [Console]::WriteLine('{"ok":false,"code":"diagnostic_error"}') }


