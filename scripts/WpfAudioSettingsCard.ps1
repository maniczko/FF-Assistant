#requires -Version 5.1
# WPF settings card for L3 TTS headphone output, safe routing guard, test tone, volume and opt-in ducking.
function global:Get-FfAudioConfigPath {
    param([string]$ProfileRoot = '')
    $base = if (-not [string]::IsNullOrWhiteSpace($ProfileRoot)) {
        $ProfileRoot
    } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
    } else {
        Join-Path ([IO.Path]::GetTempPath()) 'FfAssistant-P0'
    }
    return (Join-Path $base 'audio-output.json')
}

function global:Read-FfAudioOutputConfig {
    param([string]$ConfigPath = (Get-FfAudioConfigPath))
    $def = [pscustomobject]@{
        selectedId = $null
        selectedName = ''
        volume = 0.8
        duckingOptIn = $false
        duckFactor = 0.55
        voice = 'ash'
        model = 'gpt-4o-mini-tts'
        automaticOptIn = $false
    }
    if ([string]::IsNullOrWhiteSpace($ConfigPath) -or -not [IO.File]::Exists($ConfigPath)) { return $def }
    try {
        $raw = [IO.File]::ReadAllText($ConfigPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($null -eq $raw) { return $def }
        $vol = if ($null -ne $raw.volume -and [double]$raw.volume -ge 0 -and [double]$raw.volume -le 1) { [math]::Round([double]$raw.volume, 2) } else { 0.8 }
        $df = if ($null -ne $raw.duckFactor -and [double]$raw.duckFactor -ge 0.25 -and [double]$raw.duckFactor -le 0.9) { [math]::Round([double]$raw.duckFactor, 2) } else { 0.55 }
        return [pscustomobject]@{
            selectedId = $(if ($raw.selectedId) { [string]$raw.selectedId } else { $null })
            selectedName = [string]$(if ($raw.selectedName) { $raw.selectedName } else { '' })
            volume = $vol
            duckingOptIn = [bool]$raw.duckingOptIn
            duckFactor = $df
            voice = $(if ($raw.voice -match '^[a-z0-9_-]{2,32}$') { [string]$raw.voice } else { 'ash' })
            model = $(if ($raw.model -match '^[a-z0-9._-]{3,60}$') { [string]$raw.model } else { 'gpt-4o-mini-tts' })
            automaticOptIn = $false
        }
    } catch { return $def }
}

function global:Save-FfAudioOutputConfig {
    param(
        [Parameter(Mandatory=$true)]$Config,
        [string]$ConfigPath = (Get-FfAudioConfigPath)
    )
    $dir = Split-Path -Parent $ConfigPath
    if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $payload = [ordered]@{
        selectedId = $(if ($Config.selectedId) { [string]$Config.selectedId } else { $null })
        selectedName = [string]$Config.selectedName
        volume = [math]::Round([Math]::Max(0.0, [Math]::Min(1.0, [double]$Config.volume)), 2)
        duckingOptIn = [bool]$Config.duckingOptIn
        duckFactor = [math]::Round([Math]::Max(0.25, [Math]::Min(0.9, [double]$Config.duckFactor)), 2)
        voice = [string]$Config.voice
        model = [string]$Config.model
        automaticOptIn = $false
        updatedAtUtc = [DateTime]::UtcNow.ToString('o')
    }
    $tmp = $ConfigPath + '.' + $PID + '.tmp'
    [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $payload -Depth 3), [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($ConfigPath)) { [IO.File]::Delete($ConfigPath) }
    [IO.File]::Move($tmp, $ConfigPath)
}

function global:New-FfWpfAudioSettingsCard {
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        $SurfaceRoot = $null,
        [string]$ConfigPath = (Get-FfAudioConfigPath),
        [scriptblock]$ListOutputsFn = $null,
        [scriptblock]$PlayTestToneFn = $null
    )

    $makeBrush = {
        param([string]$hex)
        ([Windows.Media.BrushConverter]::new()).ConvertFromString($hex)
    }

    $card = New-Object Windows.Controls.Border
    $cardStyle = if ($SurfaceRoot) { $SurfaceRoot.TryFindResource('FfMainCard') } else { $null }
    if ($cardStyle) {
        $card.Style = $cardStyle
    } else {
        $card.Background = [Windows.Media.Brushes]::White
        $card.BorderBrush = & $makeBrush '#E2E2EC'
        $card.BorderThickness = [Windows.Thickness]::new(1)
        $card.CornerRadius = [Windows.CornerRadius]::new(10)
        $card.Padding = [Windows.Thickness]::new(14)
    }
    $card.Margin = [Windows.Thickness]::new(0, 0, 0, 12)

    $stack = New-Object Windows.Controls.StackPanel
    $title = New-Object Windows.Controls.TextBlock
    $title.Text = ('Audio i podpowiedzi g' + [char]0x0142 + 'osowe (s' + [char]0x0142 + 'uchawki L3)')
    $title.Foreground = & $makeBrush '#14141C'
    $title.FontSize = 15
    $title.FontWeight = [Windows.FontWeights]::SemiBold
    $title.Margin = [Windows.Thickness]::new(0, 0, 0, 4)

    $sub = New-Object Windows.Controls.TextBlock
    $sub.Text = ('Domy' + [char]0x015B + 'lnie tryb automatyczny jest WY' + [char]0x0141 + [char]0x0104 + 'CZONY. Aplikacja nigdy nie otwiera mikrofonu ani nie prze' + [char]0x0142 + [char]0x0105 + 'cza si' + [char]0x0119 + ' samoczynnie na g' + [char]0x0142 + 'o' + [char]0x015B + 'niki.')
    $sub.Foreground = & $makeBrush '#55556A'
    $sub.FontSize = 12
    $sub.TextWrapping = [Windows.TextWrapping]::Wrap
    $sub.Margin = [Windows.Thickness]::new(0, 0, 0, 10)

    $row = New-Object Windows.Controls.Grid
    $c0 = New-Object Windows.Controls.ColumnDefinition; $c0.Width = [Windows.GridLength]::new(1, [Windows.GridUnitType]::Star)
    $c1 = New-Object Windows.Controls.ColumnDefinition; $c1.Width = [Windows.GridLength]::Auto
    [void]$row.ColumnDefinitions.Add($c0); [void]$row.ColumnDefinitions.Add($c1)
    $row.Margin = [Windows.Thickness]::new(0, 0, 0, 8)

    $combo = New-Object Windows.Controls.ComboBox
    $combo.Name = 'AudioOutputCombo'
    $combo.MinHeight = 30
    $combo.DisplayMemberPath = 'DisplayLabel'
    [Windows.Automation.AutomationProperties]::SetName($combo, ('Wyj' + [char]0x015B + 'cie audio do podpowiedzi'))
    [Windows.Controls.Grid]::SetColumn($combo, 0)

    $secStyle = if ($SurfaceRoot) { $SurfaceRoot.TryFindResource('FfSecondaryBtn') } else { $null }
    $priStyle = if ($SurfaceRoot) { $SurfaceRoot.TryFindResource('FfPrimaryBtn') } else { $null }

    $btnRefresh = New-Object Windows.Controls.Button
    $btnRefresh.Name = 'AudioRefreshBtn'
    if ($secStyle) { $btnRefresh.Style = $secStyle }
    $btnRefresh.Content = ('Od' + [char]0x015B + 'wie' + [char]0x017C + ' wyj' + [char]0x015B + 'cia')
    $btnRefresh.Margin = [Windows.Thickness]::new(8, 0, 0, 0)
    $btnRefresh.Padding = [Windows.Thickness]::new(10, 5, 10, 5)
    [Windows.Controls.Grid]::SetColumn($btnRefresh, 1)

    [void]$row.Children.Add($combo)
    [void]$row.Children.Add($btnRefresh)

    $routeBadge = New-Object Windows.Controls.Border
    $routeBadge.CornerRadius = [Windows.CornerRadius]::new(6)
    $routeBadge.Padding = [Windows.Thickness]::new(8, 5, 8, 5)
    $routeBadge.Margin = [Windows.Thickness]::new(0, 0, 0, 8)
    $routeBadge.Background = & $makeBrush '#F4F4FA'
    $routeBadge.BorderBrush = & $makeBrush '#DCDCE6'
    $routeBadge.BorderThickness = [Windows.Thickness]::new(1)
    $routeText = New-Object Windows.Controls.TextBlock
    $routeText.Name = 'AudioRouteStatusText'
    $routeText.Text = ('Brak wybranego urz' + [char]0x0105 + 'dzenia wyj' + [char]0x015B + 'ciowego.')
    $routeText.FontSize = 12
    $routeText.TextWrapping = [Windows.TextWrapping]::Wrap
    $routeBadge.Child = $routeText

    $volRow = New-Object Windows.Controls.DockPanel
    $volRow.Margin = [Windows.Thickness]::new(0, 2, 0, 8)
    $volLabel = New-Object Windows.Controls.TextBlock
    $volLabel.Name = 'AudioVolumeLabel'
    $volLabel.Text = ('G' + [char]0x0142 + 'o' + [char]0x015B + 'no' + [char]0x015B + [char]0x0107 + ' podpowiedzi: 80%')
    $volLabel.Foreground = & $makeBrush '#14141C'
    $volLabel.FontSize = 12.5
    $volLabel.Width = 195
    $volLabel.VerticalAlignment = [Windows.VerticalAlignment]::Center
    [Windows.Controls.DockPanel]::SetDock($volLabel, [Windows.Controls.Dock]::Left)

    $volSlider = New-Object Windows.Controls.Slider
    $volSlider.Name = 'AudioVolumeSlider'
    $volSlider.Minimum = 10
    $volSlider.Maximum = 100
    $volSlider.TickFrequency = 5
    $volSlider.IsSnapToTickEnabled = $true
    $volSlider.Value = 80
    $volSlider.VerticalAlignment = [Windows.VerticalAlignment]::Center
    [Windows.Automation.AutomationProperties]::SetName($volSlider, ('G' + [char]0x0142 + 'o' + [char]0x015B + 'no' + [char]0x015B + [char]0x0107 + ' audio L3'))
    [void]$volRow.Children.Add($volLabel)
    [void]$volRow.Children.Add($volSlider)

    $chkDuck = New-Object Windows.Controls.CheckBox
    $chkDuck.Name = 'AudioDuckCheckbox'
    $chkDuck.Content = ('Delikatne ' + [char]0x015B + 'ciszanie innych aplikacji podczas ods' + [char]0x0142 + 'uchu (opcjonalne, bez wyciszania Teams)')
    $chkDuck.Foreground = & $makeBrush '#14141C'
    $chkDuck.FontSize = 12
    $chkDuck.Margin = [Windows.Thickness]::new(0, 0, 0, 10)

    $actionsWrap = New-Object Windows.Controls.WrapPanel
    $btnTest = New-Object Windows.Controls.Button
    $btnTest.Name = 'AudioTestBtn'
    if ($priStyle) { $btnTest.Style = $priStyle }
    $btnTest.Content = ('Testuj d' + [char]0x017A + 'wi' + [char]0x0119 + 'k (bez mikrofonu)')
    $btnTest.Margin = [Windows.Thickness]::new(0, 0, 8, 4)
    $btnTest.Padding = [Windows.Thickness]::new(12, 6, 12, 6)

    $btnStop = New-Object Windows.Controls.Button
    $btnStop.Name = 'AudioStopBtn'
    if ($secStyle) { $btnStop.Style = $secStyle }
    $btnStop.Content = 'Zatrzymaj audio'
    $btnStop.Margin = [Windows.Thickness]::new(0, 0, 8, 4)
    $btnStop.Padding = [Windows.Thickness]::new(12, 6, 12, 6)

    $statusTb = New-Object Windows.Controls.TextBlock
    $statusTb.Name = 'AudioActionFeedback'
    $statusTb.Foreground = & $makeBrush '#55556A'
    $statusTb.FontSize = 12
    $statusTb.VerticalAlignment = [Windows.VerticalAlignment]::Center

    [void]$actionsWrap.Children.Add($btnTest)
    [void]$actionsWrap.Children.Add($btnStop)
    [void]$actionsWrap.Children.Add($statusTb)

    [void]$stack.Children.Add($title)
    [void]$stack.Children.Add($sub)
    [void]$stack.Children.Add($row)
    [void]$stack.Children.Add($routeBadge)
    [void]$stack.Children.Add($volRow)
    [void]$stack.Children.Add($chkDuck)
    [void]$stack.Children.Add($actionsWrap)
    $card.Child = $stack

    $state = [pscustomobject]@{
        Config = (Read-FfAudioOutputConfig -ConfigPath $ConfigPath)
        Outputs = @()
        CaptureDevices = @()
        ActiveProc = $null
        ProbeProc = $null
        ProbeReadTask = $null
        ProbeTimer = $null
        ProbeDeadline = [DateTime]::MinValue
        ProbeInFlight = $false
        LastErrorCode = ''
        SuppressSave = $true
    }

    $volSlider.Value = [Math]::Max(10, [Math]::Min(100, [int][math]::Round([double]$state.Config.volume * 100)))
    $volLabel.Text = ('G' + [char]0x0142 + 'o' + [char]0x015B + 'no' + [char]0x015B + [char]0x0107 + ' podpowiedzi: ' + [int]$volSlider.Value + '%')
    $chkDuck.IsChecked = [bool]$state.Config.duckingOptIn

    $updateSafetyBanner = {
        $sel = $combo.SelectedItem
        if ($null -eq $sel -or -not $sel.Id) {
            if ($state.Config.selectedId) {
                $routeBadge.Background = & $makeBrush '#FEF2F2'
                $routeBadge.BorderBrush = & $makeBrush '#FCA5A5'
                $routeText.Foreground = & $makeBrush '#991B1B'
                $routeText.Text = ('Od' + [char]0x0142 + [char]0x0105 + 'czone zapami' + [char]0x0119 + 'tane urz' + [char]0x0105 + 'dzenie (' + $state.Config.selectedName + ') — odtwarzanie zablokowane bez automatycznego prze' + [char]0x0142 + [char]0x0105 + 'czenia.')
                $state.LastErrorCode = 'output_disconnected'
            } else {
                $routeBadge.Background = & $makeBrush '#F4F4FA'
                $routeBadge.BorderBrush = & $makeBrush '#DCDCE6'
                $routeText.Foreground = & $makeBrush '#3C3C4C'
                $routeText.Text = ('Wybierz s' + [char]0x0142 + 'uchawki z listy, aby w' + [char]0x0142 + [char]0x0105 + 'czy' + [char]0x0107 + ' ods' + [char]0x0142 + 'uch L3.')
                $state.LastErrorCode = 'output_not_selected'
            }
            return
        }
        $hasVirtCap = @($state.CaptureDevices | Where-Object { $_.RiskClass -eq 'capture_virtual_loopback' -and $_.IsDefault }).Count -gt 0
        if ($sel.RiskClass -eq 'blocked_virtual_loopback' -or $hasVirtCap) {
            $routeBadge.Background = & $makeBrush '#FEF2F2'
            $routeBadge.BorderBrush = & $makeBrush '#FCA5A5'
            $routeText.Foreground = & $makeBrush '#991B1B'
            $routeText.Text = ('ZABLOKOWANE (FF-126): wyj' + [char]0x015B + 'cie lub domy' + [char]0x015B + 'lny mikrofon to p' + [char]0x0119 + 'tla wirtualna (ryzyko wycieku do rozm' + [char]0x00F3 + 'wc' + [char]0x00F3 + 'w).')
            $state.LastErrorCode = 'virtual_loopback_risk'
        } elseif ($sel.RiskClass -eq 'safe_headphones') {
            $routeBadge.Background = & $makeBrush '#ECFDF5'
            $routeBadge.BorderBrush = & $makeBrush '#86EFAC'
            $routeText.Foreground = & $makeBrush '#166534'
            $routeText.Text = ('Bezpieczna trasa: ' + $sel.Name + ' (s' + [char]0x0142 + 'uchawki, zero dost' + [char]0x0119 + 'pu do mikrofonu).')
            $state.LastErrorCode = ''
        } else {
            $routeBadge.Background = & $makeBrush '#FFFBEB'
            $routeBadge.BorderBrush = & $makeBrush '#FCD34D'
            $routeText.Foreground = & $makeBrush '#92400E'
            $routeText.Text = ('Uwaga (FF-126): ' + $sel.Name + ' wygl' + [char]0x0105 + 'da na g' + [char]0x0142 + 'o' + [char]0x015B + 'niki. Tryb automatyczny jest zablokowany; dost' + [char]0x0119 + 'pny tylko test r' + [char]0x0119 + 'czny.')
            $state.LastErrorCode = 'unsafe_audio_route'
        }
    }.GetNewClosure()

    $stopProbe = {
        if ($null -ne $state.ProbeTimer) {
            try { $state.ProbeTimer.Stop() } catch {}
            $state.ProbeTimer = $null
        }
        if ($null -ne $state.ProbeProc) {
            try { if (-not $state.ProbeProc.HasExited) { $state.ProbeProc.Kill() } } catch {}
            try { $state.ProbeProc.Dispose() } catch {}
            $state.ProbeProc = $null
        }
        $state.ProbeReadTask = $null
        $state.ProbeInFlight = $false
    }.GetNewClosure()

    $applyOutputs = {
        param($raw, [bool]$AnnounceCount = $false)
        $outs = if ($raw -and $raw.Outputs) { @($raw.Outputs) } elseif ($raw -is [System.Collections.IEnumerable] -and -not ($raw -is [string])) { @($raw) } else { @() }
        $caps = if ($raw -and $raw.CaptureDevices) { @($raw.CaptureDevices) } else { @() }
        $state.Outputs = $outs
        $state.CaptureDevices = $caps
        $state.SuppressSave = $true
        try {
            $combo.Items.Clear()
            $matched = $null
            foreach ($d in $outs) {
                $suffix = switch ([string]$d.RiskClass) {
                    'safe_headphones' { ' [Sluchawki - bezpieczne]' }
                    'blocked_virtual_loopback' { ' [ZABLOKOWANE - loopback]' }
                    default { ' [Glosniki - tylko test reczny]' }
                }
                $item = [pscustomobject]@{
                    Id = [string]$d.Id
                    Name = [string]$d.Name
                    IsDefault = [bool]$d.IsDefault
                    RiskClass = [string]$d.RiskClass
                    DisplayLabel = ([string]$d.Name + $suffix)
                }
                [void]$combo.Items.Add($item)
                if ($state.Config.selectedId -and $item.Id -eq $state.Config.selectedId) { $matched = $item }
            }
            if ($null -ne $matched) { $combo.SelectedItem = $matched } else { $combo.SelectedIndex = -1 }
        } finally {
            $state.SuppressSave = $false
        }
        & $updateSafetyBanner
        if ($AnnounceCount) {
            $statusTb.Text = ('Znaleziono: ' + $state.Outputs.Count)
        } elseif ($statusTb.Text -match 'Wykrywanie|Skanowanie') {
            $statusTb.Text = ''
        }
    }.GetNewClosure()

    $refreshOutputs = {
        param([bool]$AnnounceCount = $false)
        & $stopProbe
        $probeScript = Join-Path $Root 'scripts\Get-FfAudioOutputs.ps1'
        if ($ListOutputsFn) {
            $raw = $null
            try { $raw = & $ListOutputsFn } catch { $raw = $null }
            & $applyOutputs $raw $AnnounceCount
            return
        }
        if (-not [IO.File]::Exists($probeScript)) {
            & $applyOutputs $null $AnnounceCount
            return
        }
        # FF-RA-09: enumerate CoreAudio outputs asynchronously off the WPF Dispatcher thread
        try {
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = 'powershell.exe'
            $psi.Arguments = ('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $probeScript + '" -Detailed -IncludeCapture -Json')
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true
            $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
            $proc = [Diagnostics.Process]::Start($psi)
            $state.ProbeProc = $proc
            $state.ProbeReadTask = $proc.StandardOutput.ReadToEndAsync()
            $state.ProbeDeadline = [DateTime]::UtcNow.AddSeconds(8)
            $state.ProbeInFlight = $true
            $statusTb.Text = if ($AnnounceCount) {
                'Skanowanie wyj' + [char]0x015B + [char]0x0107 + '...'
            } else {
                'Wykrywanie s' + [char]0x0142 + 'uchawek...'
            }
            $announceFlag = $AnnounceCount
            $timer = New-Object Windows.Threading.DispatcherTimer
            $timer.Interval = [TimeSpan]::FromMilliseconds(40)
            $timer.Add_Tick({
                try {
                    $p = $state.ProbeProc
                    $rt = $state.ProbeReadTask
                    if ($null -eq $p -or $null -eq $rt) { & $stopProbe; return }
                    if ($rt.IsCompleted -and $p.HasExited) {
                        $txt = ''
                        try { $txt = [string]$rt.GetAwaiter().GetResult() } catch { $txt = '' }
                        & $stopProbe
                        $parsed = $null
                        if (-not [string]::IsNullOrWhiteSpace($txt)) {
                            try { $parsed = $txt | ConvertFrom-Json -ErrorAction Stop } catch { $parsed = $null }
                        }
                        & $applyOutputs $parsed $announceFlag
                    } elseif ([DateTime]::UtcNow -gt $state.ProbeDeadline) {
                        & $stopProbe
                        & $applyOutputs $null $announceFlag
                    }
                } catch {
                    & $stopProbe
                }
            }.GetNewClosure())
            $state.ProbeTimer = $timer
            $timer.Start()
        } catch {
            & $stopProbe
            & $applyOutputs $null $AnnounceCount
        }
    }.GetNewClosure()

    $card.Add_Unloaded({ & $stopProbe }.GetNewClosure())

    $combo.Add_SelectionChanged({
        if (-not $state.SuppressSave) {
            $sel = $combo.SelectedItem
            if ($null -ne $sel -and $sel.Id) {
                $state.Config.selectedId = [string]$sel.Id
                $state.Config.selectedName = [string]$sel.Name
                Save-FfAudioOutputConfig -Config $state.Config -ConfigPath $ConfigPath
            }
        }
        & $updateSafetyBanner
    }.GetNewClosure())

    $volSlider.Add_ValueChanged({
        $pct = [int][math]::Round($volSlider.Value)
        $volLabel.Text = ('G' + [char]0x0142 + 'o' + [char]0x015B + 'no' + [char]0x015B + [char]0x0107 + ' podpowiedzi: ' + $pct + '%')
        if (-not $state.SuppressSave) {
            $state.Config.volume = [math]::Round($pct / 100.0, 2)
            Save-FfAudioOutputConfig -Config $state.Config -ConfigPath $ConfigPath
        }
    }.GetNewClosure())

    $chkDuck.Add_Checked({
        if (-not $state.SuppressSave) {
            $state.Config.duckingOptIn = $true
            Save-FfAudioOutputConfig -Config $state.Config -ConfigPath $ConfigPath
        }
    }.GetNewClosure())
    $chkDuck.Add_Unchecked({
        if (-not $state.SuppressSave) {
            $state.Config.duckingOptIn = $false
            Save-FfAudioOutputConfig -Config $state.Config -ConfigPath $ConfigPath
        }
    }.GetNewClosure())

    $btnRefresh.Add_Click({
        $statusTb.Text = 'Skanowanie wyj' + [char]0x015B + [char]0x0107 + '...'
        & $refreshOutputs $true
    }.GetNewClosure())

    $stopAudio = {
        if ($null -ne $state.ActiveProc) {
            try { if (-not $state.ActiveProc.HasExited) { $state.ActiveProc.Kill() } } catch {}
            try { $state.ActiveProc.Dispose() } catch {}
            $state.ActiveProc = $null
        }
        $statusTb.Text = 'Zatrzymano.'
    }.GetNewClosure()

    $btnStop.Add_Click({ & $stopAudio }.GetNewClosure())

    $btnTest.Add_Click({
        $sel = $combo.SelectedItem
        if ($null -eq $sel -or -not $sel.Id) {
            $statusTb.Text = 'Najpierw wybierz urz' + [char]0x0105 + 'dzenie z listy.'
            return
        }
        if ($state.LastErrorCode -eq 'virtual_loopback_risk') {
            $statusTb.Text = 'Zablokowano: wykryto p' + [char]0x0119 + 'tl' + [char]0x0119 + ' wirtualn' + [char]0x0105 + '.'
            return
        }
        & $stopAudio
        $vol = [math]::Round($volSlider.Value / 100.0, 2)
        if ($PlayTestToneFn) {
            $res = & $PlayTestToneFn $sel.Id $vol ([bool]$chkDuck.IsChecked)
            $statusTb.Text = if ($res) { [string]$res } else { 'Odtworzono sygna' + [char]0x0142 + ' testowy.' }
            return
        }
        $playerScript = Join-Path $Root 'scripts\Invoke-FfAudioPlayer.ps1'
        if (-not [IO.File]::Exists($playerScript)) {
            $statusTb.Text = 'Brak skryptu Invoke-FfAudioPlayer.ps1.'
            return
        }
        try {
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = 'powershell.exe'
            $duckFlag = if ($chkDuck.IsChecked) { ' -DuckOther' } else { '' }
            $psi.Arguments = ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $playerScript + '" -TestTone -DeviceId "' + $sel.Id + '" -Volume ' + ([string]$vol).Replace(',', '.') + $duckFlag)
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $state.ActiveProc = [Diagnostics.Process]::Start($psi)
            $statusTb.Text = ('Wys' + [char]0x0142 + 'ano kr' + [char]0x00F3 + 'tki sygna' + [char]0x0142 + ' testowy na: ' + $sel.Name)
        } catch {
            $statusTb.Text = ('B' + [char]0x0142 + [char]0x0105 + 'd odtwarzania testowego.')
        }
    }.GetNewClosure())

    $state.SuppressSave = $false
    & $refreshOutputs

    $card.Tag = [pscustomobject]@{
        State = $state
        Combo = $combo
        VolumeSlider = $volSlider
        DuckCheckBox = $chkDuck
        RouteStatusText = $routeText
        ActionFeedback = $statusTb
        RefreshButton = $btnRefresh
        TestButton = $btnTest
        StopButton = $btnStop
        RefreshOutputs = $refreshOutputs
    }
    return $card
}
