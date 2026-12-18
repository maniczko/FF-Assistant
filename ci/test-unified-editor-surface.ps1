#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')
. (Join-Path $root 'scripts\UnifiedEditorView.ps1')
. (Join-Path $root 'scripts\NotionKnowledgeWindow.ps1')
. (Join-Path $root 'scripts\WpfDialogs.ps1')
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-unified-surface-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    $surface = New-FfWpfMainSurface -ModeBadgeText 'Demo'
    $choice = [pscustomobject]@{ Value = 'Cancel'; Applied = 0; CalendarStarted = 0; CalendarDisposed = 0 }
    $calendarFactory = {
        [pscustomobject]@{
            View = (New-Object Windows.Controls.TextBlock)
            Start = ({ $choice.CalendarStarted++ }.GetNewClosure())
            Dispose = ({ $choice.CalendarDisposed++ }.GetNewClosure())
        }
    }.GetNewClosure()
    $unified = New-FfUnifiedEditorView -Surface $surface -Root $root -ConfigPath (Join-Path $tmp 'commands.json') -AskOnLeave ({ $choice.Value }.GetNewClosure()) -OnApply ({ $choice.Applied++ }.GetNewClosure()) -CalendarFactory $calendarFactory
    $window = New-Object Windows.Window
    $window.Width = 1100; $window.Height = 800; $window.ShowActivated = $false; $window.ShowInTaskbar = $false
    $window.Content = $surface.Root
    try {
        $window.Show()
        if (-not (& $unified.Open)) { throw 'Editor could not open.' }
        $unified.State.Editor.Editor.NameBox.Text = 'Synthetic surface test'
        if (& $unified.Leave) { throw 'Cancel failed.' }
        if (-not $unified.State.IsOpen) { throw 'Editor closed after cancel.' }
        $choice.Value = 'Save'
        if (-not (& $unified.Leave)) { throw 'Save blocked navigation.' }
        if ($choice.Applied -ne 1) { throw 'Saved configuration was not applied.' }
        if ($surface.Root.FindName('MainWorkspace').Visibility -ne [Windows.Visibility]::Visible) { throw 'Assistant not restored.' }
        [void](& $unified.Open)
        $unified.State.Editor.Editor.NameBox.Text = 'Save-button test'
        $unified.State.Editor.Editor.SaveBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($choice.Applied -ne 2) { throw 'Save button did not trigger apply callback.' }
        if (-not (& $unified.ShowCalendar)) { throw 'Calendar page did not open.' }
        if (-not $unified.State.IsCalendar -or $choice.CalendarStarted -ne 1) { throw 'Calendar was not started in the main page.' }
        [void](& $unified.Leave)
        [void](& $unified.ShowCalendar)
        if ($choice.CalendarStarted -ne 2) { throw 'Calendar re-open not invoked.' }
        [void](& $unified.Leave)

        # Production readiness R0-3: Calendar and Coach are WebView2 pages, a native window WPF
        # cannot clip. The page must end inside the visible part of the main area (never under
        # the footer), also after the window is resized, and the shell must not scroll meanwhile.
        $mainScroll = $surface.Root.FindName('MainScroll')
        $assertWebFit = {
            param([string]$Label)
            $window.UpdateLayout()
            if ($mainScroll.VerticalScrollBarVisibility -ne [Windows.Controls.ScrollBarVisibility]::Disabled) { throw "${Label}: main area still scrolls under the web page." }
            $pageBottom = $unified.Page.TranslatePoint([Windows.Point]::new(0, $unified.Page.ActualHeight), $mainScroll).Y
            if ($unified.Page.ActualHeight -lt 100 -or $pageBottom -gt $mainScroll.ViewportHeight + 1) { throw "${Label}: web page ends at $([int]$pageBottom) DIP, visible area is $([int]$mainScroll.ViewportHeight) DIP." }
        }
        foreach ($width in 1120, 520) {
            $surface.Root.Width = $width; $window.Width = $width + 40; $window.Height = 800; $window.UpdateLayout()
            if (-not (& $unified.ShowCalendar)) { throw 'Calendar page did not open.' }
            & $assertWebFit "Calendar at $width"
            $window.Height = 620
            & $assertWebFit "Calendar at $width after resize"
            if (-not (& $unified.ShowCoach)) { throw 'Coach page did not open.' }
            & $assertWebFit "Coach at $width"
            [void](& $unified.Leave)
            $window.UpdateLayout()
            if ($mainScroll.VerticalScrollBarVisibility -ne [Windows.Controls.ScrollBarVisibility]::Auto) { throw "Main area does not scroll again after leaving Coach at $width." }
            if ($unified.Page.ReadLocalValue([Windows.FrameworkElement]::HeightProperty) -ne [Windows.DependencyProperty]::UnsetValue) { throw "Fixed page height kept after leaving Coach at $width." }
        }
        $window.Height = 800

        # Production readiness R0-1: the embedded Commands and Knowledge views must fit the
        # content area of the main window (no clipped buttons, pickers or fields) at the
        # side-navigation widths (1120, 780) and at 520, the top-navigation layout the app gets
        # from a 780 px window at 150% scaling.
        $knowledge = New-FfWpfKnowledgeWindow -IsDemo $true -OnOpenUrl { param($u) $null = $u }
        $page = $unified.Page
        $clipped = {
            param([string]$label)
            [void]$window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
            $surface.Root.UpdateLayout()
            $bad = New-Object Collections.Generic.List[string]
            $queue = New-Object Collections.Generic.Queue[object]
            $queue.Enqueue($page)
            while ($queue.Count -gt 0) {
                $node = $queue.Dequeue()
                if ($node -is [Windows.UIElement] -and -not $node.IsVisible) { continue }
                if ($node -is [Windows.Controls.Button] -or $node -is [Windows.Controls.ComboBox] -or $node -is [Windows.Controls.TextBox] -or $node -is [Windows.Controls.PasswordBox] -or $node -is [Windows.Controls.RadioButton] -or ($node -is [Windows.Controls.TextBlock] -and $node.Name -like 'Kn*Title')) {
                    $left = $node.TranslatePoint([Windows.Point]::new(0, 0), $page).X
                    $squeezed = $node.ActualWidth + 0.5 -lt $node.DesiredSize.Width - $node.Margin.Left - $node.Margin.Right
                    if ($left -lt -1 -or $left + $node.ActualWidth -gt $page.ActualWidth + 1 -or $squeezed) {
                        $name = if ($node.Name) { $node.Name } else { [string]$node.GetType().Name + ':' + [string]$node.Content }
                        $bad.Add(('{0} x={1:0} w={2:0}/{3:0}' -f $name, $left, $node.ActualWidth, $node.DesiredSize.Width))
                    }
                }
                for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { $queue.Enqueue([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) }
            }
            if ($bad.Count -gt 0) { throw ($label + ' clips: ' + ($bad -join '; ')) }
        }.GetNewClosure()

        # Production readiness R0-4: embedded modules use the shell's light palette. Every visible
        # text must stay readable on the background it is actually drawn on (WCAG 2.1: 4.5:1, or
        # 3:1 for large text). Faded content (disabled, placeholders) is skipped.
        $luminance = {
            param([Windows.Media.Color]$c)
            $parts = foreach ($v in $c.R, $c.G, $c.B) { $s = $v / 255.0; if ($s -le 0.03928) { $s / 12.92 } else { [Math]::Pow(($s + 0.055) / 1.055, 2.4) } }
            0.2126 * $parts[0] + 0.7152 * $parts[1] + 0.0722 * $parts[2]
        }
        $unreadable = {
            param([string]$label, $root = $page)
            [void]$window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
            $surface.Root.UpdateLayout()
            $bad = New-Object Collections.Generic.List[string]
            $queue = New-Object Collections.Generic.Queue[object]
            $queue.Enqueue($root)
            while ($queue.Count -gt 0) {
                $node = $queue.Dequeue()
                if ($node -is [Windows.UIElement] -and -not $node.IsVisible) { continue }
                $pieces = @()
                if ($node -is [Windows.Controls.TextBox]) { $pieces += ,@($node.Text, $node.Foreground) }
                elseif ($node -is [Windows.Controls.TextBlock]) {
                    if ($node.Inlines.Count -eq 0) { $pieces += ,@($node.Text, $node.Foreground) }
                    $stack = New-Object Collections.Generic.Stack[object]
                    foreach ($inl in $node.Inlines) { $stack.Push($inl) }
                    while ($stack.Count -gt 0) {
                        $inl = $stack.Pop()
                        if ($inl -is [Windows.Documents.Run]) { $pieces += ,@($inl.Text, $inl.Foreground) }
                        elseif ($inl -is [Windows.Documents.Span]) { foreach ($child in $inl.Inlines) { $stack.Push($child) } }
                    }
                }
                foreach ($piece in $pieces) {
                $text = [string]$piece[0]; $fg = $piece[1]
                if (-not [string]::IsNullOrWhiteSpace($text) -and $fg -is [Windows.Media.SolidColorBrush]) {
                    $faded = $false; $bg = $null; $p = $node
                    while ($null -ne $p -and $null -eq $bg) {
                        if ($p -is [Windows.UIElement] -and $p.Opacity -lt 0.99) { $faded = $true; break }
                        $brush = if ($p -is [Windows.Controls.Border]) { $p.Background } elseif ($p -is [Windows.Controls.Panel]) { $p.Background } elseif ($p -is [Windows.Controls.Control] -and $p -ne $node) { $p.Background } else { $null }
                        if ($brush -is [Windows.Media.GradientBrush]) { $bg = $brush.GradientStops[0].Color }
                        elseif ($brush -is [Windows.Media.SolidColorBrush] -and $brush.Color.A -eq 255 -and $brush.Opacity -ge 0.99) { $bg = $brush.Color }
                        $p = [Windows.Media.VisualTreeHelper]::GetParent($p)
                    }
                    if (-not $faded -and $null -ne $bg -and $fg.Opacity -ge 0.99 -and $fg.Color.A -eq 255) {
                        $l1 = & $luminance $fg.Color; $l2 = & $luminance $bg
                        $ratio = ([Math]::Max($l1, $l2) + 0.05) / ([Math]::Min($l1, $l2) + 0.05)
                        $large = $node.FontSize -ge 24 -or ($node.FontSize -ge 18.66 -and $node.FontWeight.ToOpenTypeWeight() -ge 700)
                        if ($ratio -lt $(if ($large) { 3.0 } else { 4.5 })) {
                            $short = if ($text.Length -gt 24) { $text.Substring(0, 24) + '...' } else { $text }
                            $bad.Add(('"{0}" {1} on {2} = {3:0.00}:1' -f $short, $fg.Color, $bg, $ratio))
                        }
                    }
                }
                }
                for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { $queue.Enqueue([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) }
            }
            if ($bad.Count -gt 0) { throw ($label + ' has unreadable text: ' + (($bad | Select-Object -Unique) -join '; ')) }
        }.GetNewClosure()
        foreach ($width in @(1120, 780, 520)) {
            $surface.Root.Width = $width
            $window.Width = $width + 40
            if (-not (& $unified.Open)) { throw 'Commands page did not open.' }
            & $clipped "Commands at $width"
            & $unreadable "Commands at $width"
            $unified.State.Editor.Editor.TabActionsBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            & $clipped "Command shortcuts at $width"
            & $unreadable "Command shortcuts at $width"
            $unified.State.Editor.Editor.TabCommandsBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            if (-not (& $unified.Leave)) { throw 'Commands page did not close.' }
            if (-not (& $unified.ShowKnowledge $knowledge)) { throw 'Knowledge page did not open.' }
            & $clipped "Knowledge at $width"
            & $unreadable "Knowledge at $width"
            $knSearch = $knowledge.Window.FindName('KnSearchBox')
            $knStatus = $knowledge.Window.FindName('KnIndexStatus')
            $knStatus.Text = 'Stan: zsynchronizowano | Zakres: Wybrane zrodla | Notatki: 3 (10 fragmentow) | Ostatnia synchronizacja: 18 gru, 10:45'
            [void]$window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
            if ($knSearch.ActualWidth -lt 240) { throw "Knowledge search field squeezed to $($knSearch.ActualWidth) DIP at $width." }
            if ($knStatus.ActualHeight -gt 3.2 * $knStatus.FontSize * 1.4) { throw "Knowledge status wraps to $([Math]::Round($knStatus.ActualHeight / ($knStatus.FontSize * 1.33))) lines at $width." }
            $knowledge.Window.FindName('KnTabConfigBtn').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            & $clipped "Knowledge sources at $width"
            & $unreadable "Knowledge sources at $width"
            $knowledge.Window.FindName('KnTabSearchBtn').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            [void](& $unified.Leave)
        }
        $productivity = New-FfWpfProductivityWindow -Client 'Acme' -MeetingTitle 'QA Demo' -OnSaveToNotion { param($a, $b, $c) $null = $a, $b, $c }
        $surface.Root.Width = 1120; $window.Width = 1160
        if (-not (& $unified.ShowProductivity $productivity)) { throw 'Productivity page did not open.' }
        & $unreadable 'Productivity'
        [void](& $unified.Leave)
        # Light dialogs render Markdown and Notion source chips in the shell palette as well.
        $md = "## Decyzje`n- **Termin:** piatek [N1]`n  - podpunkt`n> Zrodlo: transkrypt`n`n1. Krok [link](https://example.com)`n`n| A | B |`n|---|---|`n| 1 | ``kod`` |"
        $full = New-FfWpfFullResultWindow -Title 'Wynik' -Source 'Desktop + Notion' -Markdown $md -NotionClient 'Alfa' -NotionSources @([pscustomobject]@{ id = 'N1'; title = 'Notatka'; meetingDate = '2026-12-01'; evidenceKind = 'notatka'; url = 'https://www.notion.so/x' })
        $wrap = New-FfWpfWrapUpWindow -Title 'Podsumowanie' -SummaryMarkdown $md -ActionItemsMarkdown '- [ ] Jan: oferta' -NotionClient 'Alfa'
        foreach ($dialog in @(@('Full result', $full), @('Wrap-up', $wrap))) {
            $dw = if ($dialog[1] -is [Windows.Window]) { $dialog[1] } else { $dialog[1].Window }
            $dw.ShowActivated = $false; $dw.Show()
            try { & $unreadable $dialog[0] $dw } finally { $dw.Close() }
        }
        & $unified.Dispose
        if ($choice.CalendarDisposed -ne 1) { throw 'Calendar was not disposed.' }
        Write-Output 'PASS: editor is hosted on main surface, save/cancel transitions work, embedded Commands and Knowledge fit 1120, 780 and 520 DIP and, with Productivity, keep readable text in the shell palette, Calendar and Coach stay above the footer.'
    } finally { $window.Close() }
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
