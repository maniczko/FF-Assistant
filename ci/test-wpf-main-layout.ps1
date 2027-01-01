#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Run with -STA.' }
$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')

function Assert-Layout([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Invoke-SyntheticClick($Button) {
    $Button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
}

function Complete-Layout($Window, $Root) {
    [void]$Window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $Root.UpdateLayout()
}

$events = [Collections.Generic.List[string]]::new()
$surface = New-FfWpfMainSurface -ModeBadgeText 'Desktop Demo' -HasExport $true `
    -OnStart ({ $events.Add('start') }.GetNewClosure()) `
    -OnStop ({ $events.Add('stop') }.GetNewClosure()) `
    -OnCancel ({ $events.Add('cancel') }.GetNewClosure()) `
    -OnCalendar ({ $events.Add('calendar') }.GetNewClosure()) `
    -OnCoach ({ $events.Add('coach') }.GetNewClosure()) `
    -OnSelectCommand ({ param($i, $id) $events.Add("$i/$id") }.GetNewClosure())
$root = $surface.Root
$commands = @(
    [pscustomobject]@{ Id = 'summarize'; Name = 'Synthetic summary'; Shortcut = 'Ctrl+Alt+1' },
    [pscustomobject]@{ Id = 'actions'; Name = ('Long synthetic command ' * 8); Shortcut = 'Ctrl+Alt+2' },
    [pscustomobject]@{ Id = 'custom'; Name = 'No shortcut' }
)
& $surface.SetCommands $commands 'summarize'
$tiles = $surface.Controls.CommandPills
$firstTile = $tiles.Children[0]
$footerText = ('This is a deliberately long synthetic status. ' * 7).Trim()
$diag = [pscustomobject]@{
    Fireflies = [pscustomobject]@{ Level = 'warn'; Label = ('Long diagnostic message ' * 8); Detail = 'Synthetic diagnostic'; ActionId = 'fireflies_launch' }
    OpenAi = [pscustomobject]@{ Level = 'ok'; Label = 'OpenAI: ready'; Detail = ''; ActionId = '' }
    BudgetNotion = [pscustomobject]@{ Level = 'err'; Label = 'Budget/Notion: unavailable'; Detail = ''; ActionId = 'open_budget_config' }
}
& $surface.SyncState $false $true $false $false $false $false $false $false $false $footerText '' $false '' $diag 'fireflies_launch' 'Show diagnostic'

$window = New-Object Windows.Window
$window.ShowActivated = $false
$window.ShowInTaskbar = $false
$window.WindowStyle = [Windows.WindowStyle]::None
# Layout breakpoints use the client grid in DIP. Window chrome and the hosted
# runner's desktop bounds must not change the three requested client sizes.
$window.ResizeMode = [Windows.ResizeMode]::NoResize
$root.Width = 1120
$window.Width = 1120
$window.Height = 520
$window.Content = $root
try {
    $window.Show()
    $nav = $root.FindName('MainNavigation')
    $rail = $root.FindName('SessionRail')
    $scroll = $root.FindName('MainScroll')
    $settings = $root.FindName('SessionSettings')
    Assert-Layout (-not $settings.IsExpanded) 'Rare session options should start collapsed.'
    Assert-Layout ($surface.Controls.AutoInterval.SelectedIndex -eq 1 -and $surface.Controls.AutoRole.SelectedIndex -eq 0) 'Session defaults changed.'
    $settings.IsExpanded = $true
    foreach ($layout in @(@{ width = 1120; nav = 0; rail = 2; cols = 3 }, @{ width = 780; nav = 0; rail = 0; cols = 2 }, @{ width = 640; nav = 1; rail = 0; cols = 3 })) {
        $root.Width = $layout.width
        $window.Width = $layout.width
        Complete-Layout $window $root
        Assert-Layout ([Math]::Abs($root.ActualWidth - $layout.width) -le 1) "Unexpected client width $($root.ActualWidth) for $($layout.width) DIP."
        Assert-Layout ([Windows.Controls.Grid]::GetColumn($nav) -eq $layout.nav) 'Navigation breakpoint did not apply.'
        Assert-Layout ([Windows.Controls.Grid]::GetColumn($rail) -eq $layout.rail) 'Session rail breakpoint did not apply.'
        $assistant = $root.FindName('StudioAssistant')
        $split = $layout.width -eq 1120
        Assert-Layout ([Windows.Controls.Grid]::GetColumn($assistant) -eq $(if ($split) { 2 } else { 0 })) 'Assistant column did not adapt.'
        Assert-Layout ([Windows.Controls.Grid]::GetRow($assistant) -eq [int](!$split)) 'Assistant overlaps commands.'
        Assert-Layout ($assistant.ActualWidth -gt 300) 'Assistant column too narrow.'
        Assert-Layout ($tiles.Columns -eq $layout.cols) "Command tile columns $($tiles.Columns), expected $($layout.cols) at $($root.ActualWidth) DIP."
        Assert-Layout ([object]::ReferenceEquals($tiles.Children[0], $firstTile)) 'Resize must not replace command controls.'
        Assert-Layout ($scroll.ScrollableWidth -le 1) 'Main shell overflowed horizontally.'
        # Session controls and diagnostics (SessionRail) live in the Settings view since the 'Ustawienia' tab;
        # on the main Assistant view the rail is collapsed and takes no width (its buttons: test-all-buttons-smoke).
        Assert-Layout ($rail.Visibility -eq [Windows.Visibility]::Collapsed -and $rail.ActualWidth -eq 0) 'Session rail must stay collapsed on the main view.'
        foreach ($id in @('BtnSessionToggle', 'BtnCancel', 'BtnCoach', 'FooterStatusText', 'BtnFooterFix', 'BtnMinimizeTray', 'BtnSettings')) {
            $control = $root.FindName($id)
            $origin = $control.TranslatePoint([Windows.Point]::new(0, 0), $root)
            Assert-Layout ($control.ActualWidth -gt 0 -and $origin.X -ge -1 -and $origin.X + $control.ActualWidth -le $root.ActualWidth + 1) "$id does not fit width $($layout.width)."
        }
        Assert-Layout ($surface.Controls.FooterStatus.ActualHeight -gt 20 -and $surface.Controls.FooterStatus.Text -eq $footerText) 'Footer status should display the complete wrapped text.'
    }
    Assert-Layout ($scroll.ScrollableHeight -gt 0) 'Overflow should scroll vertically.'
    Assert-Layout ([Windows.Automation.AutomationProperties]::GetName($firstTile) -match 'Wybrane.*Ctrl\+Alt\+1') 'Selected command should expose its shortcut.'
    Assert-Layout ([Windows.Automation.AutomationProperties]::GetName($tiles.Children[2]) -eq 'No shortcut') 'A command without a shortcut should not announce one.'
    Invoke-SyntheticClick $surface.Controls.BtnSession
    Invoke-SyntheticClick ($tiles.Children[1])
    Invoke-SyntheticClick ($root.FindName('BtnCalendar'))
    Invoke-SyntheticClick ($root.FindName('BtnCoach'))

    $extraCommands = @(4..12 | ForEach-Object { [pscustomobject]@{ Id = "synthetic-$_"; Name = "Synthetic command $_" } })
    & $surface.SetCommands ($commands + $extraCommands) 'summarize'
    $scroll.ScrollToTop()
    Complete-Layout $window $root
    $viewport = $scroll.Template.FindName('PART_ScrollContentPresenter', $scroll)
    $zero = [Windows.Point]::new(0, 0)
    $readyTop = $surface.Controls.ReadyCard.TranslatePoint($zero, $viewport).Y
    Assert-Layout ($scroll.VerticalOffset -le 1 -and $readyTop -ge $scroll.ViewportHeight) 'Compact fixture should start above the preview.'

    $preview = ('Synthetic transcript line. ' * 20).Trim()
    & $surface.SyncState $true $false $true $true $true $false $true $true $false 'Synthetic preview ready.' $preview $true '' $diag
    $queuedReveal = $surface.Context.PendingPreviewReveal
    & $surface.SyncState $true $false $true $true $false $false $false $false $false 'Synthetic preview cancelled.' '' $true '' $diag
    Complete-Layout $window $root
    Assert-Layout ($null -ne $queuedReveal -and $queuedReveal.Status -eq [Windows.Threading.DispatcherOperationStatus]::Aborted) 'Closing a preview must abort its queued reveal.'
    Assert-Layout ($scroll.VerticalOffset -le 1 -and -not $surface.Controls.PreviewCard.IsVisible) 'Cancelled preview must stay hidden without scrolling.'
    # UI audit quick wins: every window carries the brand icon; pause and mute have their own session pill.
    Assert-Layout ($null -ne $window.Icon) 'Every WPF window should carry the brand icon.'
    $plain = [Windows.Markup.XamlReader]::Parse('<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Width="200" Height="80" ShowActivated="False" ShowInTaskbar="False" WindowStartupLocation="Manual" Left="-4000"/>')
    try { $plain.Show(); $plain.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ContextIdle); Assert-Layout ($null -ne $plain.Icon) 'A plain dialog without its own Loaded handler should also carry the brand icon.' } finally { $plain.Close() }
    $connText = $root.FindName('ConnText')
    Assert-Layout ($connText.Text -eq 'Sesja trwa') "Connected idle pill expected, got '$($connText.Text)'."
    & $surface.SetLiveFlags $true $false
    Assert-Layout ($connText.Text -eq 'Wstrzymano') "Paused Live should show its own pill, got '$($connText.Text)'."
    $footerDotFill = [string]$root.FindName('FooterDot').Fill
    Assert-Layout ($footerDotFill -eq '#FFB45309') "Paused Live should turn the footer dot amber, got '$footerDotFill'."
    & $surface.SetLiveFlags $false $true
    Assert-Layout ($connText.Text -match '^Sesja trwa .+ bez d') "Muted audio should be noted in the pill, got '$($connText.Text)'."
    & $surface.SetLiveFlags $false $false
    Assert-Layout ($connText.Text -eq 'Sesja trwa') 'Clearing the flags should restore the pill.'

    $focusBefore = [Windows.Input.Keyboard]::FocusedElement
    & $surface.SyncState $true $false $true $true $true $false $true $true $false 'Synthetic preview ready.' $preview $true '' $diag
    Complete-Layout $window $root
    Assert-Layout ($surface.Controls.PreviewCard.IsVisible -and -not $surface.Controls.ReadyCard.IsVisible) 'The actual preview should replace the ready card.'
    Assert-Layout ($surface.Controls.PreviewBox.Text -eq $preview -and $surface.Controls.BtnApprove.IsEnabled) 'Preview text and approval must stay usable.'
    $previewTop = $surface.Controls.PreviewCard.TranslatePoint($zero, $viewport).Y
    $approve = $surface.Controls.BtnApprove
    $approveBottom = $approve.TranslatePoint($zero, $viewport).Y + $approve.ActualHeight
    Assert-Layout ($scroll.VerticalOffset -gt 1 -and $previewTop -ge -1 -and $approveBottom -le $scroll.ViewportHeight + 1) 'Opening preview must scroll its header and approval into the actual viewport.'
    Assert-Layout ([object]::ReferenceEquals($focusBefore, [Windows.Input.Keyboard]::FocusedElement)) 'Revealing the preview must not change keyboard focus.'
    # Production readiness: a preview waiting for the user is not "processing", and the side
    # navigation stays in view (full height) while the workspace scrolls.
    Assert-Layout ($connText.Text -eq 'Czeka na zatwierdzenie') "Preview awaiting approval should say so in the pill, got '$($connText.Text)'."
    $navEl = $root.FindName('MainNavigation')
    $compactWidth = $window.Width
    $root.Width = 1000
    $window.Width = 1000
    Complete-Layout $window $root
    Assert-Layout ([Windows.Controls.Grid]::GetColumn($navEl) -eq 0) 'Sidebar breakpoint expected at 1000 DIP.'
    $scroll.ScrollToVerticalOffset(160)
    Complete-Layout $window $root
    $navTop = $navEl.TranslatePoint($zero, $viewport).Y
    Assert-Layout ($scroll.VerticalOffset -gt 1) 'Sidebar fixture should be scrollable.'
    Assert-Layout ([Math]::Abs($navTop) -le 1) "Side navigation should stay pinned at the top while scrolled, got top $navTop at offset $($scroll.VerticalOffset)."
    Assert-Layout ($navEl.ActualHeight -ge $scroll.ViewportHeight - 1) "Side navigation should fill the viewport height, got $($navEl.ActualHeight) of $($scroll.ViewportHeight)."
    # A short page (like Ton) used to leave the white navigation ending half way down.
    $workspaceEl = $root.FindName('MainWorkspace')
    $workspaceEl.Visibility = [Windows.Visibility]::Collapsed
    Complete-Layout $window $root
    Assert-Layout ($navEl.ActualHeight -ge $scroll.ViewportHeight - 1) "Side navigation should fill the window next to a short page, got $($navEl.ActualHeight) of $($scroll.ViewportHeight)."
    $workspaceEl.Visibility = [Windows.Visibility]::Visible
    Complete-Layout $window $root
    $root.Width = $compactWidth
    $window.Width = $compactWidth
    Complete-Layout $window $root
    Assert-Layout ([Windows.Controls.Grid]::GetColumn($navEl) -eq 1) 'Compact breakpoint should put the navigation back on top.'
    $scroll.ScrollToVerticalOffset(160)
    Complete-Layout $window $root
    Assert-Layout ([Math]::Abs($navEl.TranslatePoint($zero, $viewport).Y + $scroll.VerticalOffset) -le 1) 'Top navigation should scroll away with the content in the compact layout.'

    $surface.Controls.PreviewBox.Select(4, 8)
    $scroll.ScrollToTop()
    Complete-Layout $window $root
    & $surface.SyncState $true $false $true $true $true $false $true $true $false 'Synthetic status refresh.' $preview $true '' $diag
    Complete-Layout $window $root
    Assert-Layout ($scroll.VerticalOffset -le 1) 'Updating an already visible preview must not override manual scrolling.'
    Assert-Layout ($surface.Controls.PreviewBox.SelectionStart -eq 4 -and $surface.Controls.PreviewBox.SelectionLength -eq 8) 'An unchanged preview must keep the text selection.'
    Assert-Layout ($root.FindName('PrivacyModeText').Text -match '^Demo: bez') 'Demo privacy text should identify the offline mode.'
    Invoke-SyntheticClick $surface.Controls.BtnSession
    Invoke-SyntheticClick $surface.Controls.BtnCancel
    Assert-Layout (($events -join ',') -eq 'start,1/actions,calendar,coach,stop,cancel') 'An existing action lost its callback.'
    Write-Output 'PASS: native WPF construction, responsive navigation and session rail, wrapped diagnostics, shortcuts, preview and actions.'
} finally { $window.Close() }
