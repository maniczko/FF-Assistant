#requires -Version 5.1
<# Read-only layout probe for Fireflies Desktop Live Assist (FF-009). ASCII-only source.
   It never invokes, toggles, selects, focuses or scrolls anything and never touches the clipboard.
   It prints the UI Automation STRUCTURE only: control types, pattern flags, offscreen/enabled/
   focus flags and names of Fireflies interface controls. Every text node is replaced by its
   kind and length, so speech and speaker names are not printed. #>
[CmdletBinding()]
param([string]$Label = 'state', [string]$OutFile = '', [switch]$Reset, [int]$MaxNodes = 2500, [int]$MaxDepth = 45, [int]$MaxSeconds = 90,
    [switch]$Preflight, [ValidateSet('transcript', 'collapsed')][string]$WaitFor = 'transcript', [ValidateRange(0, 25)][int]$WaitSeconds = 0)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')

if ($Preflight) {
    # JSON pipe only. Target identity is for the trial runner, not its report.
    function Get-FfPreflightSnapshot {
        param([string]$Wanted, $Expected)
        $snapshot = [ordered]@{ ok = $false; code = 'probe_failed'; detail = $null; panel = $null; tab = $null; active = $false; stopOffscreen = $null; target = $null }
        try {
            $seen = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            if (!$seen.ok) {
                $snapshot.code = $seen.code
                $snapshot.detail = $seen.detail
                return $snapshot
            }
            $snapshot.panel = $seen.state.panel
            $snapshot.tab = $seen.state.tab
            $snapshot.active = $true
            $snapshot.stopOffscreen = [bool]$seen.stop.Current.IsOffscreen
            if ($Wanted -eq 'collapsed') {
                if (!(Test-FfSameTarget $Expected $seen.target)) { $snapshot.code = 'source_changed'; return $snapshot }
                $snapshot.code = 'collapse_required'
                if ($seen.state.panel -ne 'collapsed' -or $seen.state.tab -ne 'none') { return $snapshot }
                $snapshot.detail = 'collapsed:anchors'
            } else {
                $snapshot.code = 'transcript_tab_required'
                if ($seen.state.panel -eq 'expanded' -and $seen.state.tab -eq 'transcript') {
                    $surface = Get-FfTranscriptSurface -Window $seen.window
                    $snapshot.detail = $surface.diag
                    if (!$surface.ok) { $snapshot.code = $surface.code; return $snapshot }
                    if ((Get-FfRuntimeId $surface.stop) -ne [string]$seen.target.recordingId) { $snapshot.code = 'source_changed'; return $snapshot }
                } else { return $snapshot }
            }
            $snapshot.ok = $true
            $snapshot.code = $null
            $snapshot.target = $seen.target
        } catch { $snapshot.code = 'probe_failed' }
        return $snapshot
    }

    $expected = $null
    $result = @{ ok = $false; code = 'probe_failed' }
    try {
        if ($WaitFor -eq 'collapsed') {
            $expected = ConvertFrom-Json -InputObject ([string]$env:FF_CAPTURE_PREFLIGHT_TARGET)
            if (!$expected.pid -or !$expected.windowId -or !$expected.recordingId) { throw 'missing_target' }
        }
        $limitMs = 1000 * $WaitSeconds
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $matchedOnce = $false
        do {
            $result = Get-FfPreflightSnapshot -Wanted $WaitFor -Expected $expected
            if ($WaitSeconds -eq 0 -or $result.code -in @('source_changed', 'multiple_windows', 'multiple_controls')) { break }
            if ($result.ok -and $clock.ElapsedMilliseconds -lt $limitMs -and ($WaitFor -eq 'transcript' -or $matchedOnce)) { break }
            # Confirm collapse twice so the operator can move the pointer clear before the read.
            $matchedOnce = $result.ok
            $remaining = $limitMs - $clock.ElapsedMilliseconds
            if ($remaining -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Min(1000, $remaining)) }
        } while ($clock.ElapsedMilliseconds -lt $limitMs)
        if ($WaitSeconds -gt 0 -and $clock.ElapsedMilliseconds -ge $limitMs -and $result.code -notin @('source_changed', 'multiple_windows', 'multiple_controls')) {
            $result.ok = $false; $result.code = 'readiness_timeout'; $result.target = $null
        }
    } catch { $result = @{ ok = $false; code = 'probe_failed' } }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 4))
    return
}

. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\Get-FirefliesTranscript.ps1')
$script:Lines = [Collections.Generic.List[string]]::new()
function Add-Line { param([string]$Text) $script:Lines.Add($Text) }

$uiNames = @('Live Assist', 'Fireflies.ai', 'Notes', 'Transcript', 'Search', 'Find in transcript', 'Copy', 'Copy transcript', 'Stop recording', 'Pause recording', 'Resume recording', 'Close', 'AskFred', 'Show meeting controls', 'Show transcript and AskFred')
$interactive = @('Button', 'TabItem', 'MenuItem', 'CheckBox', 'RadioButton', 'Hyperlink', 'Edit', 'ComboBox', 'Tab', 'ToolBar', 'Window', 'Pane', 'Document', 'SplitButton', 'Menu', 'MenuBar', 'Group', 'List', 'ListItem', 'Custom')

function Get-FfTextKind {
    param([string]$Text)
    $s = $Text.Trim()
    if ($s -match '^(?:\d{1,3}:)?\d{1,3}:[0-5]\d$') { return 'time' }
    if ($s -match '^[\u00B7\u2022|]$') { return 'sep' }
    if ($s -match '[\u00B7\u2022]\s*(?:\d{1,3}:)?\d{1,3}:[0-5]\d$') { return 'name_time' }
    if ($s -match '^(?:Transcript|Notes|Copy|Search|Stop recording|Live Assist|AskFred)$') { return 'label' }
    if ($s -match '^System audio') { return 'footer' }
    if ($s.Length -le 2 -and $s -match '^\p{L}+$') { return 'initial' }
    if ($s -match '[.!?,;:\u2026]$') { return 'text_punct' }
    return 'text'
}

function Format-FfName {
    param([string]$Type, [string]$Name)
    if ([string]::IsNullOrEmpty($Name)) { return '' }
    if ($Type -eq 'Text') {
        $kind = Get-FfTextKind $Name
        return (' text=' + $kind + ' len=' + $Name.Length)
    }
    if ($Type -in $interactive -and $Name -in $uiNames) { return (' name="' + $Name + '"') }
    return (' name(len=' + $Name.Length + ')')
}

$ae = [System.Windows.Automation.AutomationElement]
$request = [System.Windows.Automation.CacheRequest]::new()
foreach ($p in @($ae::NameProperty, $ae::ControlTypeProperty, $ae::IsOffscreenProperty, $ae::IsEnabledProperty,
        $ae::HasKeyboardFocusProperty, $ae::AutomationIdProperty, $ae::IsInvokePatternAvailableProperty,
        $ae::IsTogglePatternAvailableProperty, $ae::IsSelectionItemPatternAvailableProperty,
        $ae::IsTextPatternAvailableProperty, $ae::IsScrollPatternAvailableProperty,
        $ae::IsValuePatternAvailableProperty, $ae::IsExpandCollapsePatternAvailableProperty)) { $request.Add($p) }
$request.TreeScope = [System.Windows.Automation.TreeScope]::Element
$request.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$script:Count = 0
$script:Deadline = [DateTime]::UtcNow.AddSeconds($MaxSeconds)
$script:Truncated = $false

function Write-FfNode {
    param($Element, [int]$Depth)
    if ($script:Count -ge $MaxNodes -or [DateTime]::UtcNow -gt $script:Deadline) { $script:Truncated = $true; return }
    $script:Count++
    $c = $Element.Cached
    $type = ([string]$c.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
    $flags = @()
    if ($c.IsOffscreen) { $flags += 'off' }
    if (-not $c.IsEnabled) { $flags += 'disabled' }
    if ($c.HasKeyboardFocus) { $flags += 'FOCUS' }
    $patterns = @()
    if ($Element.GetCachedPropertyValue($ae::IsInvokePatternAvailableProperty)) { $patterns += 'Invoke' }
    if ($Element.GetCachedPropertyValue($ae::IsTogglePatternAvailableProperty)) {
        $state = '?'
        try { $state = [string]$Element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState } catch { }
        $patterns += ('Toggle=' + $state)
    }
    if ($Element.GetCachedPropertyValue($ae::IsSelectionItemPatternAvailableProperty)) {
        $sel = '?'
        try { $sel = [string]$Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { }
        $patterns += ('Select=' + $sel)
    }
    if ($Element.GetCachedPropertyValue($ae::IsTextPatternAvailableProperty)) { $patterns += 'Text' }
    if ($Element.GetCachedPropertyValue($ae::IsScrollPatternAvailableProperty)) { $patterns += 'Scroll' }
    if ($Element.GetCachedPropertyValue($ae::IsValuePatternAvailableProperty)) { $patterns += 'Value' }
    if ($Element.GetCachedPropertyValue($ae::IsExpandCollapsePatternAvailableProperty)) { $patterns += 'ExpandCollapse' }
    $id = [string]$c.AutomationId
    $idText = $(if ($id) { ' id(len=' + $id.Length + ')' } else { '' })
    $line = ('  ' * $Depth) + $type + (Format-FfName $type ([string]$c.Name)) + $idText
    if ($flags.Count) { $line += ' [' + ($flags -join ',') + ']' }
    if ($patterns.Count) { $line += ' {' + ($patterns -join ',') + '}' }
    Add-Line $line
    if ($Depth -ge $MaxDepth) { return }
    $child = $walker.GetFirstChild($Element, $request)
    while ($null -ne $child) {
        Write-FfNode $child ($Depth + 1)
        if ($script:Truncated) { return }
        $child = $walker.GetNextSibling($child, $request)
    }
}

Add-Line ('=== FF Assistant layout probe: ' + $Label + ' / ' + [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss') + ' ===')
try {
    $ids = @(Get-FfProcessIds)
    Add-Line ('fireflies processes: ' + $ids.Count)
    $version = $null
    try { $version = (Get-Process -Id $ids[0]).MainModule.FileVersionInfo.ProductVersion } catch { }
    if ($version) { Add-Line ('fireflies version: ' + $version) }
    $windows = @(Get-FfLiveAssistWindows $ids)
    Add-Line ('Live Assist windows (visible): ' + $windows.Count)
    # Every top-level window of the Fireflies processes. Titles other than known app names are
    # replaced by their length (a title could contain a meeting name).
    $tops = @()
    if ($ids.Count) {
        $tops = @($ae::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
            $_.Current.ProcessId -in $ids
        })
    }
    Add-Line ('fireflies top-level windows: ' + $tops.Count)
    foreach ($top in $tops) {
        $tn = [string]$top.Current.Name
        $shown = $(if ($tn -in @('Live Assist', 'Fireflies', 'Fireflies.ai', '')) { '"' + $tn + '"' } else { '(len=' + $tn.Length + ')' })
        $cls = [string]$top.Current.ClassName
        if ($cls -notmatch '^[A-Za-z0-9_:.-]{1,60}$') { $cls = '(len=' + $cls.Length + ')' }
        Add-Line ('  window name=' + $shown + ' class=' + $cls + ' offscreen=' + $top.Current.IsOffscreen + ' enabled=' + $top.Current.IsEnabled)
    }
    $observation = Get-FfObservation -ProcessIds $ids
    if ($observation.ok) {
        Add-Line ('observation: panel=' + $observation.state.panel + ' tab=' + $observation.state.tab)
    } else {
        Add-Line ('observation: ' + $observation.code + $(if ($observation.detail) { ' detail=' + $observation.detail } else { '' }))
    }
    $focused = $null
    try { $focused = $ae::FocusedElement } catch { }
    if ($null -ne $focused) {
        $ftype = ([string]$focused.Current.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
        Add-Line ('keyboard focus: ' + $ftype + (Format-FfName $ftype ([string]$focused.Current.Name)) + ' fireflies=' + ($focused.Current.ProcessId -in $ids))
    }
    if ($windows.Count -ge 1) {
        $v1 = Get-FirefliesTranscript
        Add-Line ('reader v1 (p08 layout): ' + $(if ($v1.ok) { 'ok rows=' + @($v1.rows).Count } else { [string]$v1.code }))
        $v2 = Get-FfTranscriptTokens -Window $windows[0]
        Add-Line ('reader v2 (tokens): ' + [string]$v2.diag)
        if ($v2.ok) {
            $map = @{ time = 't'; sep = 's'; name_time = 'n'; label = 'l'; footer = 'f'; initial = 'i'; text_punct = 'p'; text = 'x' }
            $kinds = @($v2.tokens | Select-Object -Last 80 | ForEach-Object { $map[(Get-FfTextKind ([string]$_))] }) -join ''
            Add-Line ('token kinds (last 80; t=time s=separator n=name+time i=initial x=text p=text ending with punctuation l=label f=footer): ' + $kinds)
        }
        $window = $windows[0].GetUpdatedCache($request)
        Add-Line '--- tree (raw view) ---'
        Write-FfNode $window 0
        Add-Line ('--- nodes: ' + $script:Count + $(if ($script:Truncated) { ' (truncated)' } else { '' }) + ' ---')
    } else {
        # No visible Live Assist window: show the structure of a hidden one, if any (no readers run).
        $hidden = @($tops | Where-Object { [string]$_.Current.Name -eq 'Live Assist' })
        if ($hidden.Count) {
            $window = $hidden[0].GetUpdatedCache($request)
            Add-Line '--- tree of a hidden Live Assist window (raw view) ---'
            Write-FfNode $window 0
            Add-Line ('--- nodes: ' + $script:Count + $(if ($script:Truncated) { ' (truncated)' } else { '' }) + ' ---')
        }
    }
} catch {
    Add-Line ('probe error: ' + $_.Exception.GetType().Name)
}
$text = ($script:Lines -join "`r`n") + "`r`n"
if ($OutFile) {
    $folder = Split-Path -Parent $OutFile
    if ($folder -and -not (Test-Path -LiteralPath $folder)) { [void](New-Item -ItemType Directory -Path $folder) }
    if ($Reset) { [IO.File]::WriteAllText($OutFile, $text, [Text.UTF8Encoding]::new($false)) }
    else { [IO.File]::AppendAllText($OutFile, $text, [Text.UTF8Encoding]::new($false)) }
}
[Console]::Out.Write($text)
