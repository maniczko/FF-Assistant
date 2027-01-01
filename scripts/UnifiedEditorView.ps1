#requires -Version 5.1
# Attaches an editor page alongside an existing main workspace. The caller owns
# menu and close-event wiring and must route every page transition through Leave.
function global:New-FfUnifiedEditorView {
    param(
        [Parameter(Mandatory=$true)]$Surface,
        [Parameter(Mandatory=$true)][string]$Root,
        [Parameter(Mandatory=$true)][string]$ConfigPath,
        [Parameter(Mandatory=$true)][scriptblock]$AskOnLeave,
        $OwnerForm = $null,
        [scriptblock]$OnError,
        [scriptblock]$OnApply,
        [scriptblock]$OnTone,
        [scriptblock]$CalendarFactory,
        [scriptblock]$CalendarFallback,
        [scriptblock]$CoachFallback,
        [scriptblock]$OnSettingsOpenAiKey,
        [scriptblock]$OnSettingsFirefliesKey,
        [scriptblock]$OnSettingsBudget
    )

    $workspace = $Surface.Root.FindName('MainWorkspace')
    $shell = $Surface.Root.FindName('MainShell')
    if ($null -eq $workspace -or $null -eq $shell) { throw 'Main workspace not found.' }
    $page = New-Object Windows.Controls.ContentControl
    $page.Visibility = [Windows.Visibility]::Collapsed
    [Windows.Controls.Grid]::SetColumn($page, 1)
    [Windows.Controls.Grid]::SetRow($page, [Windows.Controls.Grid]::GetRow($workspace))
    [void]$shell.Children.Add($page)
    # Production readiness R2-1: a page, or the assistant workspace on return, fades in (200 ms).
    # The page fades when it becomes visible (a page reopened with the same content included) and
    # when its content changes while it is visible; content set on a hidden page waits for that.
    if (Test-Path 'Function:\Invoke-FfWpfAppear') {
        $pageContent = [ComponentModel.DependencyPropertyDescriptor]::FromProperty([Windows.Controls.ContentControl]::ContentProperty, [Windows.Controls.ContentControl])
        $pageContent.AddValueChanged($page, { if ($null -ne $page.Content -and $page.IsVisible) { Invoke-FfWpfAppear -Element $page -Ms 200 -Offset 0 } }.GetNewClosure())
        $page.Add_IsVisibleChanged({ param($sender, $e) if ([bool]$e.NewValue -and $null -ne $sender.Content) { Invoke-FfWpfAppear -Element $sender -Ms 200 -Offset 0 } })
        $workspace.Add_IsVisibleChanged({ param($sender, $e) if ([bool]$e.NewValue) { Invoke-FfWpfAppear -Element $sender -Ms 200 -Offset 0 } })
    }
    $state = [pscustomobject]@{ Editor = $null; IsOpen = $false; IsKnowledge = $false; IsTone = $false; IsCalendar = $false; IsCoach = $false; IsProductivity = $false; IsSettings = $false; KnowledgeView = $null; ProductivityView = $null; SettingsView = $null; ToneView = $null; Calendar = $null }
    $navItems = $Surface.Root.FindName('MainNavItems')
    $markNavigation = {
        param([string]$active)
        $entries = @{
            assistant = if ($navItems -and $navItems.Children.Count -gt 0) { $navItems.Children[0] } else { $null }
            commands = $Surface.Root.FindName('BtnCommands')
            calendar = $Surface.Root.FindName('BtnCalendar')
            coach = $Surface.Root.FindName('BtnCoach')
            knowledge = $Surface.Root.FindName('BtnKnowledge')
            productivity = $Surface.Root.FindName('BtnProductivity')
            tone = $Surface.Root.FindName('BtnEmotion')
            settings = $Surface.Root.FindName('BtnSettings')
        }
        foreach ($key in $entries.Keys) {
            $button = $entries[$key]
            if ($button -isnot [Windows.Controls.Button]) { continue }
            if ($key -eq $active) {
                $button.SetResourceReference([Windows.Controls.Control]::BackgroundProperty, 'FfMainTint')
                $button.SetResourceReference([Windows.Controls.Control]::ForegroundProperty, 'MainViolet')
            } else {
                $button.Background = [Windows.Media.Brushes]::Transparent
                $button.SetResourceReference([Windows.Controls.Control]::ForegroundProperty, 'MainText')
            }
            $button.FontWeight = if ($key -eq $active) { [Windows.FontWeights]::SemiBold } else { [Windows.FontWeights]::Normal }
            [Windows.Automation.AutomationProperties]::SetHelpText($button, $(if ($key -eq $active) { 'Biezacy widok' } else { '' }))
        }
    }.GetNewClosure()
    $Surface.Root.Add_SizeChanged({
        [Windows.Controls.Grid]::SetRow($page, [Windows.Controls.Grid]::GetRow($workspace))
    }.GetNewClosure())
    # Calendar and Coach are WebView2 pages: a native child window that WPF cannot clip.
    # Inside the scrolling shell it drew over the footer once the page was taller than the
    # visible area. While one is shown the shell stops scrolling and the page gets exactly
    # the visible height; the web page scrolls inside itself.
    $mainScroll = $Surface.Root.FindName('MainScroll')
    $mainNav = $Surface.Root.FindName('MainNavigation')
    $webFit = [pscustomobject]@{ Active = $false }
    $fitWebPage = {
        if (-not $webFit.Active -or $null -eq $mainScroll) { return }
        [Windows.Controls.Grid]::SetRow($page, [Windows.Controls.Grid]::GetRow($workspace))
        $above = if ([Windows.Controls.Grid]::GetRow($page) -gt 0 -and $null -ne $mainNav) { $mainNav.ActualHeight } else { 0 }
        $availH = if ($mainScroll.ViewportHeight -gt 0) { $mainScroll.ViewportHeight } else { $Surface.Root.ActualHeight }
        $page.Height = [Math]::Max(240, [Math]::Floor($availH - $above))
    }.GetNewClosure()
    $fitKnowledgePage = {
        if (-not $state.IsKnowledge -or $null -eq $mainScroll) { return }
        [Windows.Controls.Grid]::SetRow($page, [Windows.Controls.Grid]::GetRow($workspace))
        $above = if ([Windows.Controls.Grid]::GetRow($page) -gt 0 -and $null -ne $mainNav) { $mainNav.ActualHeight } else { 0 }
        $availH = if ($mainScroll.ViewportHeight -gt 0) { $mainScroll.ViewportHeight } else { $Surface.Root.ActualHeight }
        $page.MinHeight = [Math]::Max(520, [Math]::Floor($availH - $above))
    }.GetNewClosure()
    $holdWebPage = {
        $webFit.Active = $true
        $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty)
        if ($null -ne $mainScroll) {
            $mainScroll.ScrollToTop()
            $mainScroll.VerticalScrollBarVisibility = [Windows.Controls.ScrollBarVisibility]::Disabled
            $mainScroll.UpdateLayout()
        }
        & $fitWebPage
    }.GetNewClosure()
    $releaseWebPage = {
        if (-not $webFit.Active) { return }
        $webFit.Active = $false
        $page.ClearValue([Windows.FrameworkElement]::HeightProperty)
        if ($null -ne $mainScroll) { $mainScroll.VerticalScrollBarVisibility = [Windows.Controls.ScrollBarVisibility]::Auto }
    }.GetNewClosure()
    # ViewportHeight is final only once the viewer reports it (SizeChanged comes before that).
    if ($null -ne $mainScroll) { $mainScroll.Add_ScrollChanged({ param($s, $e) if ($e.ViewportHeightChange -ne 0) { & $fitWebPage; & $fitKnowledgePage } }.GetNewClosure()) }
    if ($null -ne $mainNav) { $mainNav.Add_SizeChanged({ & $fitWebPage; & $fitKnowledgePage }.GetNewClosure()) }
    $open = {
        if ($state.IsOpen) { return $true }
        try {
            if ($null -eq $state.Editor) {
                if (!(Test-Path 'Function:\New-FfEmbeddedCommandEditor')) { . (Join-Path $Root 'scripts\EmbeddedCommandEditor.ps1') }
                $state.Editor = New-FfEmbeddedCommandEditor -Root $Root -ConfigPath $ConfigPath -AskOnLeave $AskOnLeave -OwnerForm $OwnerForm -OnError $OnError -OnSaved $OnApply
            }
            if ($state.IsKnowledge -or $state.IsTone -or $state.IsCalendar -or $state.IsCoach -or $state.IsProductivity -or $state.IsSettings) { if ($state.IsSettings) { & $restoreSessionRail }; & $releaseWebPage; $page.Content = $null; $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty); $state.IsKnowledge = $false; $state.IsTone = $false; $state.IsCalendar = $false; $state.IsCoach = $false; $state.IsProductivity = $false; $state.IsSettings = $false }
            $page.Content = $state.Editor.View
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            $state.IsOpen = $true
            & $markNavigation 'commands'
            return $true
        } catch {
            & $releaseWebPage
            $page.Content = $null; $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty); $page.Visibility = [Windows.Visibility]::Collapsed
            $workspace.Visibility = [Windows.Visibility]::Visible; $state.IsOpen = $false; $state.IsKnowledge = $false; $state.IsTone = $false; $state.IsCalendar = $false; $state.IsCoach = $false; $state.IsProductivity = $false; $state.IsSettings = $false
            if ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false
        }
    }.GetNewClosure()
    $restoreSessionRail = {
        try {
            $sr = $Surface.Root.FindName('SessionRail')
            $wsL = $Surface.Root.FindName('WorkspaceLayout')
            if ($null -ne $sr -and $null -ne $wsL -and -not $wsL.Children.Contains($sr)) {
                $curParent = $sr.Parent
                if ($null -ne $curParent -and $curParent.PSObject.Properties['Children']) {
                    [void]$curParent.Children.Remove($sr)
                }
                if ($null -ne $state.PSObject.Properties['SessionRailCol'] -and $null -ne $state.SessionRailCol) {
                    [Windows.Controls.Grid]::SetColumn($sr, [int]$state.SessionRailCol)
                }
                if ($null -ne $state.PSObject.Properties['SessionRailRow'] -and $null -ne $state.SessionRailRow) {
                    [Windows.Controls.Grid]::SetRow($sr, [int]$state.SessionRailRow)
                }
                if ($null -ne $state.PSObject.Properties['SessionRailRowSpan'] -and [int]$state.SessionRailRowSpan -gt 0) {
                    [Windows.Controls.Grid]::SetRowSpan($sr, [int]$state.SessionRailRowSpan)
                }
                $sr.Visibility = [Windows.Visibility]::Collapsed
                [void]$wsL.Children.Add($sr)
            }
        } catch {}
    }.GetNewClosure()
    $leave = {
        if ($state.IsKnowledge -or $state.IsTone -or $state.IsCalendar -or $state.IsCoach -or $state.IsProductivity -or $state.IsSettings) {
            if ($state.IsSettings) { & $restoreSessionRail }
            & $releaseWebPage
            $page.Content = $null
            $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty)
            $page.Visibility = [Windows.Visibility]::Collapsed
            $workspace.Visibility = [Windows.Visibility]::Visible
            $state.IsKnowledge = $false
            $state.IsTone = $false
            $state.IsCalendar = $false
            $state.IsCoach = $false
            $state.IsProductivity = $false
            $state.IsSettings = $false
            & $markNavigation 'assistant'
            return $true
        }
        if (-not $state.IsOpen) { return $true }
        $wasDirty = [bool]$state.Editor.Editor.EditorState.Dirty
        if (-not (& $state.Editor.CanLeave)) { return $false }
        if ($wasDirty -and $OnApply) { & $OnApply }
        $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty)
        $page.Visibility = [Windows.Visibility]::Collapsed
        $workspace.Visibility = [Windows.Visibility]::Visible
        $state.IsOpen = $false
        & $markNavigation 'assistant'
        return $true
    }.GetNewClosure()
    $showKnowledge = {
        param($knowledge)
        if ($state.IsKnowledge) { return $true }
        if (-not (& $leave)) { return $false }
        try {
            if ($null -eq $state.KnowledgeView) {
                $view = $knowledge.Window.Content
                if ($null -eq $view) { throw 'Knowledge content unavailable.' }
                $knowledge.Window.Content = $null
                $view.Resources.MergedDictionaries.Add($knowledge.Window.Resources)
                $state.KnowledgeView = $view
            }
            $page.Content = $state.KnowledgeView
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            $state.IsKnowledge = $true
            & $fitKnowledgePage
            & $markNavigation 'knowledge'
            return $true
        } catch { if ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false }
    }.GetNewClosure()
    $showTone = {
        if ($state.IsTone) { return $true }
        if (-not (& $leave)) { return $false }
        if ($null -eq $state.ToneView) {
            $panel = New-Object Windows.Controls.StackPanel
            $panel.Margin = [Windows.Thickness]::new(24)
            $title = New-Object Windows.Controls.TextBlock
            $title.Text = 'Analiza tonu wypowiedzi'
            $title.Foreground = New-FfWpfBrush '#1D2032'
            $title.FontSize = 24
            $title.FontWeight = [Windows.FontWeights]::SemiBold
            $title.Margin = [Windows.Thickness]::new(0,0,0,12)
            $description = New-Object Windows.Controls.TextBlock
            $description.Text = 'Analiza ocenia obserwowalne cechy wypowiedzi. Uruchomienie wymaga aktywnej sesji i osobnej zgody.'
            $description.Foreground = New-FfWpfBrush '#545970'
            $description.FontSize = 13
            $description.TextWrapping = [Windows.TextWrapping]::Wrap
            $description.Margin = [Windows.Thickness]::new(0,0,0,16)
            $run = New-Object Windows.Controls.Button
            $primaryStyle = $Surface.Root.TryFindResource('FfPrimaryBtn')
            if ($primaryStyle) { $run.Style = $primaryStyle }
            $run.Content = ('Uruchom analiz' + [char]0x0119 + ' tonu')
            $run.HorizontalAlignment = [Windows.HorizontalAlignment]::Left
            if (-not $primaryStyle) { $run.Padding = [Windows.Thickness]::new(12,8,12,8) }
            $fnOnTone = $OnTone
            $run.Add_Click({ if ($fnOnTone) { & $fnOnTone } }.GetNewClosure())
            [void]$panel.Children.Add($title); [void]$panel.Children.Add($description); [void]$panel.Children.Add($run)
            $state.ToneView = $panel
        }
        $page.Content = $state.ToneView
        $workspace.Visibility = [Windows.Visibility]::Collapsed
        $page.Visibility = [Windows.Visibility]::Visible
        $state.IsTone = $true
        & $markNavigation 'tone'
        return $true
    }.GetNewClosure()
    $showCalendar = {
        if ($state.IsCalendar) { return $true }
        if (-not (& $leave)) { return $false }
        try {
            if (-not $CalendarFactory) { throw 'Calendar factory unavailable.' }
            if ($null -eq $state.Calendar) { $state.Calendar = & $CalendarFactory }
            $page.Content = $state.Calendar.View
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            & $holdWebPage
            $state.IsCalendar = $true
            & $markNavigation 'calendar'
            if ($state.Calendar.Navigate) { & $state.Calendar.Navigate 'calendar' } else { & $state.Calendar.Start }
            return $true
        } catch {
            & $releaseWebPage
            $page.Content = $null; $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty); $page.Visibility = [Windows.Visibility]::Collapsed
            $workspace.Visibility = [Windows.Visibility]::Visible; $state.IsCalendar = $false
            if ($CalendarFallback) { & $CalendarFallback }
            elseif ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false
        }
    }.GetNewClosure()
    $showCoach = {
        param([string]$HandoffB64 = '')
        if (Test-Path 'Function:\Clear-FfCoachPendingHandoff') {
            [void](Clear-FfCoachPendingHandoff)
        }
        if ($state.IsCoach) {
            if (-not [string]::IsNullOrWhiteSpace($HandoffB64) -and $state.Calendar -and $state.Calendar.PSObject.Properties['SetCoachHandoff']) {
                & $state.Calendar.SetCoachHandoff $HandoffB64
            }
            if ($state.Calendar -and $state.Calendar.Navigate) { & $state.Calendar.Navigate 'coach' }
            return $true
        }
        if (-not (& $leave)) { return $false }
        try {
            if (-not $CalendarFactory) { throw 'Coach factory unavailable.' }
            if ($null -eq $state.Calendar) { $state.Calendar = & $CalendarFactory }
            if (-not [string]::IsNullOrWhiteSpace($HandoffB64) -and $state.Calendar -and $state.Calendar.PSObject.Properties['SetCoachHandoff']) {
                & $state.Calendar.SetCoachHandoff $HandoffB64
            }
            $page.Content = $state.Calendar.View
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            & $holdWebPage
            $state.IsCoach = $true
            & $markNavigation 'coach'
            if ($state.Calendar.Navigate) { & $state.Calendar.Navigate 'coach' } else { & $state.Calendar.Start }
            return $true
        } catch {
            & $releaseWebPage
            $page.Content = $null; $page.ClearValue([Windows.FrameworkElement]::MinHeightProperty); $page.Visibility = [Windows.Visibility]::Collapsed
            $workspace.Visibility = [Windows.Visibility]::Visible; $state.IsCoach = $false
            if ($CoachFallback) {
                if (-not [string]::IsNullOrWhiteSpace($HandoffB64) -and (Test-Path 'Function:\Protect-FfCoachPendingHandoff')) {
                    try { [void](Protect-FfCoachPendingHandoff -HandoffBase64 $HandoffB64) } catch {}
                    & $CoachFallback ''
                } else {
                    & $CoachFallback $HandoffB64
                }
            }
            elseif ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false
        }
    }.GetNewClosure()
    $showProductivity = {
        param($productivity)
        if ($state.IsProductivity) { return $true }
        if (-not (& $leave)) { return $false }
        try {
            if ($null -eq $state.ProductivityView) {
                $view = $productivity.Window.Content
                if ($null -eq $view) { throw 'Productivity content unavailable.' }
                $productivity.Window.Content = $null
                $view.Resources.MergedDictionaries.Add($productivity.Window.Resources)
                # The dark module paints its background on the Window; once embedded the header text
                # (light on dark) would sit on the light shell. Carry the background over.
                if ($view -is [Windows.Controls.Panel] -and $null -eq $view.Background) { $view.Background = $productivity.Window.Background }
                $state.ProductivityView = $view
            }
            $page.Content = $state.ProductivityView
            $page.MinHeight = 600
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            $state.IsProductivity = $true
            & $markNavigation 'productivity'
            return $true
        } catch { if ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false }
    }.GetNewClosure()
    $showSettings = {
        if ($state.IsSettings) { return $true }
        if (-not (& $leave)) { return $false }
        try {
            if ($null -eq $state.SettingsView) {
                $panel = New-Object Windows.Controls.StackPanel
                $panel.Margin = [Windows.Thickness]::new(18, 14, 18, 22)
                $heading = New-Object Windows.Controls.TextBlock
                $heading.Text = 'Ustawienia i diagnostyka'
                $heading.Foreground = New-FfWpfBrush '#1D2032'
                $heading.FontSize = 22
                $heading.FontWeight = [Windows.FontWeights]::SemiBold
                $heading.Margin = [Windows.Thickness]::new(0, 0, 0, 4)
                $sub = New-Object Windows.Controls.TextBlock
                $sub.Text = ('Sterowanie sesj' + [char]0x0105 + ', pami' + [char]0x0119 + [char]0x0107 + ' spotkania, klucze API i diagnostyka po' + [char]0x0142 + [char]0x0105 + 'cze' + [char]0x0144 + '.')
                $sub.Foreground = New-FfWpfBrush '#545970'
                $sub.FontSize = 12.5
                $sub.Margin = [Windows.Thickness]::new(0, 0, 0, 12)
                [void]$panel.Children.Add($heading)
                [void]$panel.Children.Add($sub)

                $keysBorder = New-Object Windows.Controls.Border
                $cardStyle = $Surface.Root.TryFindResource('FfMainCard')
                if ($cardStyle) { $keysBorder.Style = $cardStyle }
                $keysBorder.Margin = [Windows.Thickness]::new(0, 0, 0, 12)
                $keysStack = New-Object Windows.Controls.StackPanel
                $keysTitle = New-Object Windows.Controls.TextBlock
                $keysTitle.Text = ('Klucze API i bud' + [char]0x017C + 'et')
                $keysTitle.Foreground = New-FfWpfBrush '#1D2032'
                $keysTitle.FontSize = 15
                $keysTitle.FontWeight = [Windows.FontWeights]::SemiBold
                $keysTitle.Margin = [Windows.Thickness]::new(0, 0, 0, 8)
                $keysWrap = New-Object Windows.Controls.WrapPanel
                $secBtnStyle = $Surface.Root.TryFindResource('FfSecondaryBtn')
                $fnAi = $OnSettingsOpenAiKey
                $fnFf = $OnSettingsFirefliesKey
                $fnBd = $OnSettingsBudget
                foreach ($kDef in @(
                    @{ Label = 'Klucz API OpenAI...'; Fn = $fnAi },
                    @{ Label = 'Klucz API Fireflies...'; Fn = $fnFf },
                    @{ Label = ('Bud' + [char]0x017C + 'et i cennik' + [char]0x2026); Fn = $fnBd }
                )) {
                    $kb = New-Object Windows.Controls.Button
                    if ($secBtnStyle) { $kb.Style = $secBtnStyle }
                    $kb.Content = $kDef.Label
                    $kb.Margin = [Windows.Thickness]::new(0, 0, 8, 6)
                    $cb = $kDef.Fn
                    $kb.Add_Click({ if ($cb) { & $cb } }.GetNewClosure())
                    [void]$keysWrap.Children.Add($kb)
                }
                [void]$keysStack.Children.Add($keysTitle)
                [void]$keysStack.Children.Add($keysWrap)
                $keysBorder.Child = $keysStack
                [void]$panel.Children.Add($keysBorder)

                $sessionRail = $Surface.Root.FindName('SessionRail')
                $wsLayout = $Surface.Root.FindName('WorkspaceLayout')
                if ($null -ne $sessionRail) {
                    if ($null -ne $wsLayout -and $wsLayout.Children.Contains($sessionRail)) {
                        $state | Add-Member -NotePropertyName SessionRailCol -NotePropertyValue ([Windows.Controls.Grid]::GetColumn($sessionRail)) -Force
                        $state | Add-Member -NotePropertyName SessionRailRow -NotePropertyValue ([Windows.Controls.Grid]::GetRow($sessionRail)) -Force
                        $state | Add-Member -NotePropertyName SessionRailRowSpan -NotePropertyValue ([Windows.Controls.Grid]::GetRowSpan($sessionRail)) -Force
                        $wsLayout.Children.Remove($sessionRail)
                    } elseif ($null -ne $sessionRail.Parent -and $sessionRail.Parent.PSObject.Properties['Children']) {
                        [void]$sessionRail.Parent.Children.Remove($sessionRail)
                    }
                    $sessionRail.ClearValue([Windows.Controls.Grid]::ColumnProperty)
                    $sessionRail.ClearValue([Windows.Controls.Grid]::RowProperty)
                    $sessionRail.ClearValue([Windows.Controls.Grid]::RowSpanProperty)
                    $sessionRail.Visibility = [Windows.Visibility]::Visible
                    $sessExp = $Surface.Root.FindName('SessionSettings')
                    if ($null -ne $sessExp) { $sessExp.IsExpanded = $true }
                    [void]$panel.Children.Add($sessionRail)
                }

                $audioScript = Join-Path $Root 'scripts\WpfAudioSettingsCard.ps1'
                if ([IO.File]::Exists($audioScript)) {
                    try {
                        . $audioScript
                        $audioCard = New-FfWpfAudioSettingsCard -Root $Root -SurfaceRoot $Surface.Root
                        if ($null -ne $audioCard) { [void]$panel.Children.Add($audioCard) }
                    } catch {}
                }

                $aboutBorder = New-Object Windows.Controls.Border
                if ($cardStyle) { $aboutBorder.Style = $cardStyle }
                $aboutBorder.Margin = [Windows.Thickness]::new(0, 12, 0, 0)
                $aboutStack = New-Object Windows.Controls.StackPanel
                $aboutTitle = New-Object Windows.Controls.TextBlock
                $aboutTitle.Text = 'O aplikacji FF Assistant i skr' + [char]0x00F3 + 'ty'
                $aboutTitle.Foreground = New-FfWpfBrush '#1D2032'
                $aboutTitle.FontSize = 15
                $aboutTitle.FontWeight = [Windows.FontWeights]::SemiBold
                $aboutTitle.Margin = [Windows.Thickness]::new(0, 0, 0, 6)
                $appVer = '0.8.3'
                $buildSha = ''
                try {
                    $bJsonPath = Join-Path $Root 'BUILD.json'
                    if ([IO.File]::Exists($bJsonPath)) {
                        $bObj = [IO.File]::ReadAllText($bJsonPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
                        if ($bObj.version) { $appVer = [string]$bObj.version }
                        if ($bObj.commit) { $buildSha = ' (' + ([string]$bObj.commit).Substring(0, [Math]::Min(8, ([string]$bObj.commit).Length)) + ')' }
                    }
                } catch {}
                $aboutBody = New-Object Windows.Controls.TextBlock
                $aboutBody.Text = ('Wersja: ' + $appVer + $buildSha + '  |  Ochrona danych: szyfrowanie DPAPI / AES-256-GCM oraz jawnokosztowy portfel OpenAI.')
                $aboutBody.Foreground = New-FfWpfBrush '#545970'
                $aboutBody.FontSize = 12
                $aboutBody.TextWrapping = [Windows.TextWrapping]::Wrap
                $aboutBody.Margin = [Windows.Thickness]::new(0, 0, 0, 6)
                $helpBody = New-Object Windows.Controls.TextBlock
                $helpBody.Text = ('Skr' + [char]0x00F3 + 'ty: Ctrl+Alt+1..7 (polecenia), Ctrl+Alt+R (od' + [char]0x015B + 'wie' + [char]0x017C + ' transkrypcj' + [char]0x0119 + '), Ctrl+Alt+Q (zapytaj AI), Ctrl+Alt+K (kopiuj wynik), Ctrl+Alt+Shift+S/P/M (Stop audio / Pauza Live / Wycisz).')
                $helpBody.Foreground = New-FfWpfBrush '#545970'
                $helpBody.FontSize = 12
                $helpBody.TextWrapping = [Windows.TextWrapping]::Wrap
                [void]$aboutStack.Children.Add($aboutTitle)
                [void]$aboutStack.Children.Add($aboutBody)
                [void]$aboutStack.Children.Add($helpBody)
                $aboutBorder.Child = $aboutStack
                [void]$panel.Children.Add($aboutBorder)

                $state.SettingsView = $panel
            }
            $page.Content = $state.SettingsView
            $workspace.Visibility = [Windows.Visibility]::Collapsed
            $page.Visibility = [Windows.Visibility]::Visible
            $state.IsSettings = $true
            & $markNavigation 'settings'
            return $true
        } catch { if ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false }
    }.GetNewClosure()
    $dispose = { if ($state.Calendar) { & $state.Calendar.Dispose; $state.Calendar = $null } }.GetNewClosure()
    if ($navItems -and $navItems.Children.Count -gt 0) {
        $previous = $navItems.Children[0]
        if ($previous -is [Windows.Controls.Border]) {
            $caption = $previous.Child
            $previous.Child = $null
            $assistantBtn = New-Object Windows.Controls.Button
            $assistantBtn.Content = $caption
            Set-FfWpfBtnIconText -Button $assistantBtn -IconName 'wave' -Text 'Asystent' -UseButtonForeground -IconSize 14
            $assistantBtn.Style = $Surface.Root.TryFindResource('FfMainNavBtn')
            [Windows.Automation.AutomationProperties]::SetName($assistantBtn, 'Asystent')
            $assistantBtn.ToolTip = 'Powrot do glownego widoku Asystent (Esc)'
            $assistantBtn.Add_Click({ [void](& $leave) }.GetNewClosure())
            $navItems.Children.RemoveAt(0)
            $navItems.Children.Insert(0, $assistantBtn)
        }
    }
    $Surface.Root.Add_PreviewKeyDown({
        param($sender, $e)
        $null = $sender
        if ($e.Key -ne [Windows.Input.Key]::Escape) { return }
        $onEmbeddedPage = $state.IsOpen -or $state.IsKnowledge -or $state.IsTone -or $state.IsCalendar -or $state.IsCoach -or $state.IsProductivity -or $state.IsSettings
        if (-not $onEmbeddedPage) { return }
        $cur = [Windows.Input.Keyboard]::FocusedElement -as [Windows.DependencyObject]
        while ($null -ne $cur) {
            if ($cur -is [Windows.Controls.Primitives.Popup] -and $cur.IsOpen) { return }
            if ($cur -is [Windows.Controls.ComboBox] -and $cur.IsDropDownOpen) { return }
            if ($cur -is [Windows.Controls.ContextMenu] -and $cur.IsOpen) { return }
            $cur = [Windows.Media.VisualTreeHelper]::GetParent($cur)
        }
        if (& $leave) {
            if ($navItems -and $navItems.Children.Count -gt 0 -and $navItems.Children[0] -is [Windows.UIElement]) {
                [void]$navItems.Children[0].Focus()
            }
            $e.Handled = $true
        }
    }.GetNewClosure())
    & $markNavigation 'assistant'
    return [pscustomobject]@{ Open = $open; Leave = $leave; ShowKnowledge = $showKnowledge; ShowTone = $showTone; ShowCalendar = $showCalendar; ShowCoach = $showCoach; ShowProductivity = $showProductivity; ShowSettings = $showSettings; Dispose = $dispose; Page = $page; State = $state }
}
