#requires -Version 5.1
# FF-172 / FF-174 / FF-177 / FF-180 (REQ-N01, REQ-N03, REQ-N07, REQ-N08):
# Strictly READ-ONLY Notion Knowledge Browser, Client Resolver & Allowlist Setup WPF Window (ASCII-only source).

function global:Test-FfSafeNotionUrl {
    param([string]$Url)
    if ([string]::IsNullOrWhiteSpace($Url)) { return $false }
    try {
        $uri = [Uri]$Url.Trim()
        if ($uri.Scheme -ne 'https') { return $false }
        $h = $uri.Host.ToLowerInvariant()
        return ($h -eq 'notion.so' -or $h -eq 'www.notion.so' -or $h -eq 'app.notion.com' -or $h.EndsWith('.notion.site'))
    } catch { return $false }
}

function global:ConvertTo-FfCanonicalNotionId {
    param([string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return '' }
    $cand = $Raw.Trim()
    if ($cand -match '([a-fA-F0-9]{32}|[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})(?:[?#].*)?$') {
        $cand = $Matches[1]
    }
    $hex = ($cand -replace '-', '').ToLowerInvariant()
    if ($hex -notmatch '^[a-f0-9]{32}$') { return '' }
    return ($hex.Substring(0,8) + '-' + $hex.Substring(8,4) + '-' + $hex.Substring(12,4) + '-' + $hex.Substring(16,4) + '-' + $hex.Substring(20))
}

function global:Read-FfNotionSourcesFile {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (-not [IO.File]::Exists($Path)) {
        return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'workspace'; sources = @() }
    }
    try {
        $raw = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($true))
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'workspace'; sources = @() }
        }
        $parsed = ConvertFrom-Json -InputObject $raw
        $list = @()
        if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['sources']) {
            foreach ($s in @($parsed.sources)) {
                if ($null -eq $s) { continue }
                $cid = ConvertTo-FfCanonicalNotionId ([string]$s.id)
                if (-not $cid) { continue }
                $list += [pscustomobject]@{
                    id = $cid
                    kind = $(if ([string]$s.kind -in @('page','database','data_source')) { [string]$s.kind } else { 'page' })
                    label = [string]$s.label
                    clientHint = [string]$s.clientHint
                    projectHint = [string]$s.projectHint
                    enabled = $(if ($null -ne $s.PSObject.Properties['enabled']) { [bool]$s.enabled } else { $true })
                }
            }
        }
        $rawScope = if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['accessScope']) { ([string]$parsed.accessScope).Trim().ToLowerInvariant() } else { '' }
        $effScope = if ($rawScope -in @('workspace','allowlist')) { $rawScope } elseif ($list.Count -gt 0) { 'allowlist' } else { 'workspace' }
        return [pscustomobject]@{
            schemaVersion = 1
            readOnly = $true
            strictIsolation = $(if ($null -ne $parsed.PSObject.Properties['strictIsolation']) { [bool]$parsed.strictIsolation } else { $true })
            accessScope = $effScope
            sources = @($list)
        }
    } catch {
        return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'workspace'; sources = @() }
    }
}

function global:Save-FfNotionSourcesFile {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [AllowEmptyCollection()][object[]]$Sources = @(),
        [string]$AccessScope = ''
    )
    $dir = [IO.Path]::GetDirectoryName($Path)
    if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $clean = @()
    foreach ($s in $Sources) {
        if ($null -eq $s) { continue }
        $cid = ConvertTo-FfCanonicalNotionId ([string]$s.id)
        if (-not $cid) { continue }
        $clean += [pscustomobject]@{
            id = $cid
            kind = $(if ([string]$s.kind -in @('page','database','data_source')) { [string]$s.kind } else { 'page' })
            label = ([string]$s.label).Trim()
            clientHint = ([string]$s.clientHint).Trim()
            projectHint = ([string]$s.projectHint).Trim()
            enabled = [bool]$s.enabled
        }
    }
    $rawScope = ([string]$AccessScope).Trim().ToLowerInvariant()
    $effScope = if ($rawScope -in @('workspace','allowlist')) { $rawScope } elseif ($clean.Count -gt 0) { 'allowlist' } else { 'workspace' }
    $obj = [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = $effScope; sources = @($clean) }
    $json = ConvertTo-Json -InputObject $obj -Depth 5
    [IO.File]::WriteAllText($Path, $json, [Text.UTF8Encoding]::new($false))
}

function global:New-FfWpfKnowledgeWindow {
    param(
        [string]$SourcesConfigPath = '',
        [bool]$IsDemo = $false,
        [scriptblock]$OnSync,
        [scriptblock]$OnTestConnection,
        [scriptblock]$OnSearch,
        [scriptblock]$OnPinClient,
        [scriptblock]$OnReloadConfig,
        [scriptblock]$OnSaveToken,
        [scriptblock]$OnClearToken,
        [scriptblock]$OnGetTokenStatus,
        [scriptblock]$OnToggleCtrlAlt7Notion,
        [scriptblock]$OnGetCtrlAlt7Notion,
        [scriptblock]$OnOpenUrl
    )
    Initialize-FfWpfRuntime

    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Wiedza (Notion Read-Only)"
        Width="860"
        Height="660"
        MinWidth="700"
        MinHeight="520"
        WindowStartupLocation="CenterScreen"
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfKnBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="12,6"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfKnPrimaryBtn" TargetType="Button" BasedOn="{StaticResource FfKnBtn}">
      <Setter Property="Background" Value="#6D4AD8"/>
      <Setter Property="BorderBrush" Value="#9B7BFF"/>
    </Style>
  </Window.Resources>
  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Header & Active Client Bar -->
    <Border Grid.Row="0" Background="#17192D" BorderBrush="#2E3259" BorderThickness="1" CornerRadius="10" Padding="14,10" Margin="0,0,0,10">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <StackPanel Grid.Column="0">
          <TextBlock x:Name="KnHeaderTitle" Text="Wiedza Notion (tylko odczyt, indeks RAM)" Foreground="#F4F5FA" FontSize="15.5" FontWeight="SemiBold"/>
          <TextBlock x:Name="KnIndexStatus" Text="Stan: oczekiwanie na synchronizacje" Foreground="#B6B8CE" FontSize="11.5" Margin="0,3,0,0" TextWrapping="Wrap"/>
        </StackPanel>
        <StackPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <TextBlock x:Name="KnClientLbl" Text="Klient:" Foreground="#C8CCE6" FontSize="12" VerticalAlignment="Center" Margin="0,0,6,0"/>
          <ComboBox x:Name="KnClientCombo" Width="170" Margin="0,0,8,0"/>
          <Button x:Name="KnSyncBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Synchronizuj" Margin="0"/>
        </StackPanel>
      </Grid>
    </Border>

    <!-- Navigation Switch -->
    <StackPanel Grid.Row="1" Orientation="Horizontal" Margin="0,0,0,10">
      <Button x:Name="KnTabSearchBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Przegladarka notatek"/>
      <Button x:Name="KnTabConfigBtn" Style="{StaticResource FfKnBtn}" Content="Zrodla i bezpieczenstwo"/>
      <Button x:Name="KnToggleCtrl7Btn" Style="{StaticResource FfKnBtn}" Content="Ctrl+Alt+7 + Notion: WYL."/>
    </StackPanel>

    <!-- View 1: Search & Browse -->
    <Grid x:Name="KnBrowsePanel" Grid.Row="2">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>

      <Grid Grid.Row="0" Margin="0,0,0,8">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <TextBox x:Name="KnSearchBox" Grid.Column="0" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="8,6" FontSize="13" Margin="0,0,8,0"/>
        <ComboBox x:Name="KnFilterClientBox" Grid.Column="1" Width="150" Margin="0,0,8,0"/>
        <TextBox x:Name="KnDateFromBox" Grid.Column="2" Width="105" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="6,6" ToolTip="RRRR-MM-DD" Margin="0,0,8,0"/>
        <Button x:Name="KnSearchBtn" Grid.Column="3" Style="{StaticResource FfKnPrimaryBtn}" Content="Szukaj" Margin="0"/>
      </Grid>

      <Border x:Name="KnConflictBanner" Grid.Row="1" Visibility="Collapsed" Background="#362418" BorderBrush="#D69E2E" BorderThickness="1" CornerRadius="8" Padding="10,7" Margin="0,0,0,8">
        <TextBlock x:Name="KnConflictText" Foreground="#FBD38D" FontSize="12" TextWrapping="Wrap"/>
      </Border>

      <Border Grid.Row="2" Background="#17192D" BorderBrush="#2E3259" BorderThickness="1" CornerRadius="10" Padding="10">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="KnResultsStack"/>
        </ScrollViewer>
      </Border>
    </Grid>

    <!-- View 2: Sources Allowlist & DPAPI Token -->
    <Grid x:Name="KnConfigPanel" Grid.Row="2" Visibility="Collapsed">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>

      <!-- Notion Token (DPAPI) -->
      <Border Grid.Row="0" Background="#17192D" BorderBrush="#2E3259" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
        <StackPanel>
          <TextBlock x:Name="KnTokHeader" Text="Token integracji Notion (tylko odczyt, DPAPI Windows)" Foreground="#EDE9FE" FontSize="13.5" FontWeight="SemiBold"/>
          <TextBlock x:Name="KnTokStatusText" Text="Status tokena: brak" Foreground="#B6B8CE" FontSize="12" Margin="0,4,0,8"/>
          <StackPanel Orientation="Horizontal">
            <PasswordBox x:Name="KnTokInput" Width="360" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="6,5" Margin="0,0,8,0"/>
            <Button x:Name="KnTokSaveBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Zapisz (DPAPI)"/>
            <Button x:Name="KnTokClearBtn" Style="{StaticResource FfKnBtn}" Content="Usun token"/>
            <Button x:Name="KnTestConnBtn" Style="{StaticResource FfKnBtn}" Content="Testuj polaczenie" Margin="0"/>
          </StackPanel>
        </StackPanel>
      </Border>

      <!-- Allowlist Sources -->
      <Border Grid.Row="1" Background="#17192D" BorderBrush="#2E3259" BorderThickness="1" CornerRadius="10" Padding="14">
        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <StackPanel Grid.Row="0" Margin="0,0,0,8">
            <TextBlock x:Name="KnSrcHeader" Text="Zakres dostepu i zrodla Notion (wylacznie odczyt)" Foreground="#EDE9FE" FontSize="13.5" FontWeight="SemiBold"/>
            <StackPanel Orientation="Horizontal" Margin="0,6,0,2">
              <RadioButton x:Name="KnScopeWorkspaceRadio" GroupName="FfNotionScope" Foreground="#EDE9FE" FontSize="12.5" FontWeight="SemiBold" Margin="0,0,18,0" Content="Cale Notion udostepnione tokenowi"/>
              <RadioButton x:Name="KnScopeAllowlistRadio" GroupName="FfNotionScope" Foreground="#EDE9FE" FontSize="12.5" Margin="0" Content="Tylko wybrana allowlista zrodel"/>
            </StackPanel>
            <TextBlock x:Name="KnScopeHintText" Text="W Notion kliknij ... -> Connections na glownych stronach/bazach, aby objelo caly obszar." Foreground="#9BA0C4" FontSize="11.5" TextWrapping="Wrap"/>
          </StackPanel>
          <Grid x:Name="KnAllowlistInputsGrid" Grid.Row="1" Margin="0,0,0,8">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="2*"/>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <TextBox x:Name="KnNewSrcIdBox" Grid.Column="0" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="ID lub URL strony/bazy Notion"/>
            <ComboBox x:Name="KnNewSrcKindBox" Grid.Column="1" Width="105" Margin="0,0,6,0"/>
            <TextBox x:Name="KnNewSrcLabelBox" Grid.Column="2" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="Etykieta"/>
            <TextBox x:Name="KnNewSrcClientBox" Grid.Column="3" Background="#1C1E38" Foreground="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="Domyslny klient (opcjonalny)"/>
            <Button x:Name="KnAddSrcBtn" Grid.Column="4" Style="{StaticResource FfKnPrimaryBtn}" Content="Dodaj zrodlo" Margin="0"/>
          </Grid>
          <ListBox x:Name="KnSourcesList" Grid.Row="2" Background="#111327" Foreground="#F4F5FA" BorderBrush="#363965" BorderThickness="1" Margin="0,0,0,8"/>
          <StackPanel Grid.Row="3" Orientation="Horizontal">
            <Button x:Name="KnRemoveSrcBtn" Style="{StaticResource FfKnBtn}" Content="Usun zaznaczone"/>
            <Button x:Name="KnSaveSrcBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Zapisz i przeladuj w sesji" Margin="0"/>
          </StackPanel>
        </Grid>
      </Border>
    </Grid>

    <!-- Footer -->
    <Grid Grid.Row="3" Margin="0,10,0,0">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <TextBlock x:Name="KnFooterMsg" Grid.Column="0" Text="Gotowy (indeks wylacznie w pamieci RAM, brak zapisu tresci notatek na dysk)." Foreground="#A2A7C8" FontSize="11.5" VerticalAlignment="Center" TextWrapping="Wrap"/>
      <Button x:Name="KnCloseBtn" Grid.Column="1" Style="{StaticResource FfKnBtn}" Content="Zamknij" Margin="0"/>
    </Grid>
  </Grid>
</Window>
'@

    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}

    $headerTitle = $win.FindName('KnHeaderTitle')
    $indexStatus = $win.FindName('KnIndexStatus')
    $clientCombo = $win.FindName('KnClientCombo')
    $syncBtn = $win.FindName('KnSyncBtn')
    $tabSearchBtn = $win.FindName('KnTabSearchBtn')
    $tabConfigBtn = $win.FindName('KnTabConfigBtn')
    $toggleCtrl7Btn = $win.FindName('KnToggleCtrl7Btn')
    $browsePanel = $win.FindName('KnBrowsePanel')
    $configPanel = $win.FindName('KnConfigPanel')
    $searchBox = $win.FindName('KnSearchBox')
    $filterClientBox = $win.FindName('KnFilterClientBox')
    $dateFromBox = $win.FindName('KnDateFromBox')
    $searchBtn = $win.FindName('KnSearchBtn')
    $conflictBanner = $win.FindName('KnConflictBanner')
    $conflictText = $win.FindName('KnConflictText')
    $resultsStack = $win.FindName('KnResultsStack')
    $tokStatusText = $win.FindName('KnTokStatusText')
    $tokInput = $win.FindName('KnTokInput')
    $tokSaveBtn = $win.FindName('KnTokSaveBtn')
    $tokClearBtn = $win.FindName('KnTokClearBtn')
    $testConnBtn = $win.FindName('KnTestConnBtn')
    $srcHeader = $win.FindName('KnSrcHeader')
    $scopeWorkspaceRadio = $win.FindName('KnScopeWorkspaceRadio')
    $scopeAllowlistRadio = $win.FindName('KnScopeAllowlistRadio')
    $scopeHintText = $win.FindName('KnScopeHintText')
    $allowlistInputsGrid = $win.FindName('KnAllowlistInputsGrid')
    $newSrcIdBox = $win.FindName('KnNewSrcIdBox')
    $newSrcKindBox = $win.FindName('KnNewSrcKindBox')
    $newSrcLabelBox = $win.FindName('KnNewSrcLabelBox')
    $newSrcClientBox = $win.FindName('KnNewSrcClientBox')
    $addSrcBtn = $win.FindName('KnAddSrcBtn')
    $sourcesList = $win.FindName('KnSourcesList')
    $removeSrcBtn = $win.FindName('KnRemoveSrcBtn')
    $saveSrcBtn = $win.FindName('KnSaveSrcBtn')
    $footerMsg = $win.FindName('KnFooterMsg')
    $closeBtn = $win.FindName('KnCloseBtn')

    $win.Title = 'FF Assistant - Wiedza Notion (tylko odczyt)'
    $tabSearchBtn.Content = 'Przegl' + [char]0x0105 + 'darka notatek'
    $tabConfigBtn.Content = [string][char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a i bezpiecze' + [char]0x0144 + 'stwo'
    $footerMsg.Text = 'Indeks dzia' + [char]0x0142 + 'a wy' + [char]0x0142 + [char]0x0105 + 'cznie w pami' + [char]0x0119 + 'ci RAM (brak zapisu tre' + [char]0x015B + 'ci notatek na dysk).'
    $srcHeader.Text = 'Zakres dost' + [char]0x0119 + 'pu i ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a Notion (wy' + [char]0x0142 + [char]0x0105 + 'cznie odczyt)'
    $scopeWorkspaceRadio.Content = 'Ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi (Connections)'
    $scopeAllowlistRadio.Content = 'Tylko wybrana allowlista ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' poni' + [char]0x017C + 'ej'
    $scopeHintText.Text = 'W Notion na g' + [char]0x0142 + [char]0x00F3 + 'wnych stronach/bazach kliknij ... -> Connections -> Twoja integracja (dziedziczy w g' + [char]0x0142 + [char]0x0105 + 'b podstron).'

    [void]$newSrcKindBox.Items.Add('page')
    [void]$newSrcKindBox.Items.Add('database')
    $newSrcKindBox.SelectedIndex = 0
    if ($IsDemo) {
        $newSrcIdBox.Text = '416e1de1-f67a-8003-bce0-ff431967e1d3'
        $newSrcLabelBox.Text = 'Fireflies Demo'
    }

    $ctx = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        SuppressClientEvent = $false
        SuppressScopeEvent = $false
        AccessScope = 'workspace'
        Sources = New-Object Collections.ArrayList
        Clients = @()
        Controls = @{
            IndexStatus = $indexStatus
            ClientCombo = $clientCombo
            FilterClientBox = $filterClientBox
            SearchBox = $searchBox
            SearchBtn = $searchBtn
            SyncBtn = $syncBtn
            ResultsStack = $resultsStack
            ConflictBanner = $conflictBanner
            ToggleCtrl7Btn = $toggleCtrl7Btn
            TokStatusText = $tokStatusText
            ScopeWorkspaceRadio = $scopeWorkspaceRadio
            ScopeAllowlistRadio = $scopeAllowlistRadio
            SourcesList = $sourcesList
            FooterMsg = $footerMsg
        }
        Show = { $win.Show() }.GetNewClosure()
        Activate = {
            if ($win.WindowState -eq [System.Windows.WindowState]::Minimized) { $win.WindowState = [System.Windows.WindowState]::Normal }
            [void]$win.Activate()
        }.GetNewClosure()
        Close = { try { $win.Close() } catch {} }.GetNewClosure()
    }

    $refreshCtrl7Label = {
        $isOn = $false
        if ($OnGetCtrlAlt7Notion) {
            try { $isOn = [bool](& $OnGetCtrlAlt7Notion) } catch {}
        }
        $toggleCtrl7Btn.Content = if ($isOn) { 'Ctrl+Alt+7 + Notion: W' + [char]0x0141 + '.' } else { 'Ctrl+Alt+7 + Notion: WY' + [char]0x0141 + '.' }
        $toggleCtrl7Btn.Background = if ($isOn) { New-FfWpfBrush '#1E3A2F' } else { New-FfWpfBrush '#252745' }
        $toggleCtrl7Btn.BorderBrush = if ($isOn) { New-FfWpfBrush '#38A169' } else { New-FfWpfBrush '#464972' }
    }.GetNewClosure()

    $refreshTokenLabel = {
        if ($IsDemo) {
            $tokStatusText.Text = 'Tryb Demo Offline: u' + [char]0x017C + 'ywane s' + [char]0x0105 + ' syntetyczne notatki (bez prawdziwego Notion).'
            return
        }
        if ($OnGetTokenStatus) {
            $st = & $OnGetTokenStatus
            if ($null -ne $st -and $st.HasKey) {
                $tokStatusText.Text = 'Aktywny token Notion (' + [string]$st.Source + '): ' + [string]$st.Masked
            } else {
                $tokStatusText.Text = 'Brak skonfigurowanego tokena Notion.'
            }
        }
    }.GetNewClosure()

    $refreshSourcesList = {
        $sourcesList.Items.Clear()
        foreach ($s in $ctx.Sources) {
            $cLbl = if ($s.clientHint) { ' | klient: ' + [string]$s.clientHint } else { '' }
            [void]$sourcesList.Items.Add('[' + [string]$s.kind + '] ' + [string]$s.label + ' (' + [string]$s.id + ')' + $cLbl)
        }
    }.GetNewClosure()

    $applyScopeUi = {
        $isAllow = ($ctx.AccessScope -eq 'allowlist')
        $allowlistInputsGrid.IsEnabled = $isAllow
        $sourcesList.IsEnabled = $isAllow
        $removeSrcBtn.IsEnabled = $isAllow
        $op = if ($isAllow) { 1.0 } else { 0.45 }
        $allowlistInputsGrid.Opacity = $op
        $sourcesList.Opacity = $op
        $removeSrcBtn.Opacity = $op
    }.GetNewClosure()

    if (-not [string]::IsNullOrWhiteSpace($SourcesConfigPath)) {
        $loadedCfg = Read-FfNotionSourcesFile -Path $SourcesConfigPath
        foreach ($s in $loadedCfg.sources) { [void]$ctx.Sources.Add($s) }
        $ctx.AccessScope = [string]$loadedCfg.accessScope
        & $refreshSourcesList
    }
    $ctx.SuppressScopeEvent = $true
    try {
        if ($ctx.AccessScope -eq 'allowlist') { $scopeAllowlistRadio.IsChecked = $true } else { $scopeWorkspaceRadio.IsChecked = $true }
    } finally {
        $ctx.SuppressScopeEvent = $false
    }
    & $applyScopeUi
    & $refreshCtrl7Label
    & $refreshTokenLabel

    $renderStatus = {
        param($st)
        if ($null -eq $st) { return }
        $nCnt = if ($null -ne $st.PSObject.Properties['noteCount']) { [int]$st.noteCount } else { 0 }
        $cCnt = if ($null -ne $st.PSObject.Properties['chunkCount']) { [int]$st.chunkCount } else { 0 }
        $syncAt = if ($null -ne $st.PSObject.Properties['lastSyncedAt'] -and $st.lastSyncedAt) { [string]$st.lastSyncedAt } else { 'brak' }
        $pin = if ($null -ne $st.PSObject.Properties['pinnedClient'] -and $st.pinnedClient) { [string]$st.pinnedClient } else { '' }
        $err = if ($null -ne $st.PSObject.Properties['errorCode'] -and $st.errorCode) { [string]$st.errorCode } else { '' }
        $scVal = if ($null -ne $st.PSObject.Properties['accessScope'] -and $st.accessScope) { [string]$st.accessScope } else { $ctx.AccessScope }
        $scLbl = if ($scVal -eq 'workspace') { 'Ca' + [char]0x0142 + 'e Notion' } else { 'Allowlista' }
        $stateWord = if ($err) { 'B' + [char]0x0142 + [char]0x0105 + 'd: ' + $err } else { [string]$st.state }
        $indexStatus.Text = ('Stan: ' + $stateWord + ' | Zakres: ' + $scLbl + ' | Notatki w RAM: ' + $nCnt + ' (' + $cCnt + ' fragment' + [char]0x00F3 + 'w) | Ost. sync: ' + $syncAt)

        $newClients = @()
        if ($null -ne $st.PSObject.Properties['clients'] -and $null -ne $st.clients) {
            $newClients = @($st.clients | ForEach-Object { [string]$_ } | Where-Object { $_ })
        }
        $ctx.Clients = $newClients
        $ctx.SuppressClientEvent = $true
        try {
            $clientCombo.Items.Clear()
            [void]$clientCombo.Items.Add('Auto (wg rozmowy)')
            foreach ($cl in $newClients) { [void]$clientCombo.Items.Add($cl) }
            $selIdx = 0
            if ($pin) {
                for ($i = 0; $i -lt $clientCombo.Items.Count; $i++) {
                    if ([string]$clientCombo.Items[$i] -ceq $pin) { $selIdx = $i; break }
                }
            }
            $clientCombo.SelectedIndex = $selIdx

            $prevFilter = if ($filterClientBox.SelectedIndex -ge 0) { [string]$filterClientBox.SelectedItem } else { '' }
            $filterClientBox.Items.Clear()
            [void]$filterClientBox.Items.Add('Wszyscy dozwoleni klienci')
            foreach ($cl in $newClients) { [void]$filterClientBox.Items.Add($cl) }
            $fIdx = 0
            if ($prevFilter) {
                for ($i = 0; $i -lt $filterClientBox.Items.Count; $i++) {
                    if ([string]$filterClientBox.Items[$i] -ceq $prevFilter) { $fIdx = $i; break }
                }
            }
            $filterClientBox.SelectedIndex = $fIdx
        } finally {
            $ctx.SuppressClientEvent = $false
        }
    }.GetNewClosure()

    $renderResults = {
        param($res)
        $resultsStack.Children.Clear()
        $conflictBanner.Visibility = [System.Windows.Visibility]::Collapsed
        if ($null -eq $res) { return }
        if ($res.PSObject.Properties['ok'] -and $res.ok -eq $false) {
            $errTb = New-Object System.Windows.Controls.TextBlock
            $errTb.Text = 'Wyszukiwanie Notion wstrzymane (' + [string]$res.code + '). Zsynchronizuj lub sprawd' + [char]0x017A + ' token/allowlist' + [char]0x0119 + '.'
            $errTb.Foreground = New-FfWpfBrush '#FCA5A5'
            $errTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [void]$resultsStack.Children.Add($errTb)
            return
        }
        $conflicts = @()
        if ($null -ne $res.PSObject.Properties['conflicts'] -and $null -ne $res.conflicts) { $conflicts = @($res.conflicts) }
        if ($conflicts.Count -gt 0) {
            $conflictBanner.Visibility = [System.Windows.Visibility]::Visible
            $cMsgs = @()
            foreach ($cf in $conflicts) {
                $cMsgs += ([string]$cf.newer.title + ' (' + [string]$cf.newer.meetingDate + ') vs ' + [string]$cf.older.title + ' (' + [string]$cf.older.meetingDate + ') [' + [string]$cf.reason + ']')
            }
            $conflictText.Text = 'Wykryto sprzeczno' + [char]0x015B + 'ci mi' + [char]0x0119 + 'dzy ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'ami: ' + ($cMsgs -join '; ')
        }

        $items = @()
        if ($null -ne $res.PSObject.Properties['items'] -and $null -ne $res.items) { $items = @($res.items) }
        $msLbl = if ($null -ne $res.PSObject.Properties['retrievalMs']) { ' (' + [string]$res.retrievalMs + ' ms)' } else { '' }
        $footerMsg.Text = 'Znaleziono: ' + $items.Count + ' fragment' + [char]0x00F3 + 'w' + $msLbl + ' | Indeks v' + [string]$res.indexVersion
        if ($items.Count -eq 0) {
            $emptyTb = New-Object System.Windows.Controls.TextBlock
            $emptyTb.Text = 'Brak pasuj' + [char]0x0105 + 'cych fragment' + [char]0x00F3 + 'w w dozwolonych notatkach Notion.'
            $emptyTb.Foreground = New-FfWpfBrush '#B6B8CE'
            $emptyTb.Margin = [System.Windows.Thickness]::new(6)
            [void]$resultsStack.Children.Add($emptyTb)
            return
        }

        $openCb = $OnOpenUrl
        foreach ($it in $items) {
            $card = New-Object System.Windows.Controls.Border
            $card.Background = New-FfWpfBrush '#1E2038'
            $card.BorderBrush = New-FfWpfBrush '#33375E'
            $card.BorderThickness = [System.Windows.Thickness]::new(1)
            $card.CornerRadius = [System.Windows.CornerRadius]::new(8)
            $card.Padding = [System.Windows.Thickness]::new(12, 9, 12, 9)
            $card.Margin = [System.Windows.Thickness]::new(0, 0, 0, 8)

            $sp = New-Object System.Windows.Controls.StackPanel
            $topGrid = New-Object System.Windows.Controls.Grid
            $c1 = New-Object System.Windows.Controls.ColumnDefinition; $c1.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
            $c2 = New-Object System.Windows.Controls.ColumnDefinition; $c2.Width = [System.Windows.GridLength]::Auto
            [void]$topGrid.ColumnDefinitions.Add($c1); [void]$topGrid.ColumnDefinitions.Add($c2)

            $tTb = New-Object System.Windows.Controls.TextBlock
            $tTb.Text = [string]$it.title
            $tTb.Foreground = New-FfWpfBrush '#EDE9FE'
            $tTb.FontWeight = [System.Windows.FontWeights]::SemiBold
            $tTb.FontSize = 13
            $tTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [System.Windows.Controls.Grid]::SetColumn($tTb, 0)
            [void]$topGrid.Children.Add($tTb)

            if ($it.url -and (Test-FfSafeNotionUrl ([string]$it.url))) {
                $openBtn = New-Object System.Windows.Controls.Button
                $openBtn.Content = 'Otw' + [char]0x00F3 + 'rz w Notion'
                $openBtn.Tag = [string]$it.url
                $openBtn.Padding = [System.Windows.Thickness]::new(8, 3, 8, 3)
                $openBtn.Background = New-FfWpfBrush '#2B2252'
                $openBtn.Foreground = New-FfWpfBrush '#D4C4FF'
                $openBtn.BorderBrush = New-FfWpfBrush '#6D4AD8'
                $openBtn.BorderThickness = [System.Windows.Thickness]::new(1)
                $openBtn.Cursor = [System.Windows.Input.Cursors]::Hand
                $openBtn.Add_Click({
                    param($sender, $e)
                    $u = [string]$sender.Tag
                    if ($openCb) { & $openCb $u }
                }.GetNewClosure())
                [System.Windows.Controls.Grid]::SetColumn($openBtn, 1)
                [void]$topGrid.Children.Add($openBtn)
            }
            [void]$sp.Children.Add($topGrid)

            $metaParts = @()
            if ($it.meetingDate) { $metaParts += [string]$it.meetingDate }
            if ($it.client) { $metaParts += ('Klient: ' + [string]$it.client) }
            if ($it.project) { $metaParts += ('Projekt: ' + [string]$it.project) }
            if ($it.evidenceKind) { $metaParts += ('Typ: ' + [string]$it.evidenceKind) }
            if ($it.heading) { $metaParts += [string]$it.heading }
            $metaTb = New-Object System.Windows.Controls.TextBlock
            $metaTb.Text = ($metaParts -join '  |  ')
            $metaTb.Foreground = New-FfWpfBrush '#9BA0C4'
            $metaTb.FontSize = 11
            $metaTb.Margin = [System.Windows.Thickness]::new(0, 3, 0, 5)
            [void]$sp.Children.Add($metaTb)

            $exTb = New-Object System.Windows.Controls.TextBlock
            $exTb.Text = [string]$it.excerpt
            $exTb.Foreground = New-FfWpfBrush '#E2E4F5'
            $exTb.FontSize = 12.5
            $exTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [void]$sp.Children.Add($exTb)

            $card.Child = $sp
            [void]$resultsStack.Children.Add($card)
        }
    }.GetNewClosure()

    $triggerSearch = {
        if (-not $OnSearch) { return }
        $clSel = if ($filterClientBox.SelectedIndex -gt 0) { [string]$filterClientBox.SelectedItem } else { '' }
        & $OnSearch ([string]$searchBox.Text) $clSel ([string]$dateFromBox.Text)
    }.GetNewClosure()

    $tabSearchBtn.Add_Click({
        $browsePanel.Visibility = [System.Windows.Visibility]::Visible
        $configPanel.Visibility = [System.Windows.Visibility]::Collapsed
    }.GetNewClosure())
    $tabConfigBtn.Add_Click({
        $browsePanel.Visibility = [System.Windows.Visibility]::Collapsed
        $configPanel.Visibility = [System.Windows.Visibility]::Visible
        & $refreshTokenLabel
    }.GetNewClosure())
    $toggleCtrl7Btn.Add_Click({
        if ($OnToggleCtrlAlt7Notion) {
            & $OnToggleCtrlAlt7Notion
            & $refreshCtrl7Label
        }
    }.GetNewClosure())
    $syncBtn.Add_Click({ if ($OnSync) { & $OnSync $true } }.GetNewClosure())
    $searchBtn.Add_Click($triggerSearch)
    $searchBox.Add_KeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Enter) { & $triggerSearch; $_.Handled = $true } }.GetNewClosure())
    $clientCombo.Add_SelectionChanged({
        if ($ctx.SuppressClientEvent -or $clientCombo.SelectedIndex -lt 0) { return }
        $val = if ($clientCombo.SelectedIndex -eq 0) { 'auto' } else { [string]$clientCombo.SelectedItem }
        if ($OnPinClient) { & $OnPinClient $val }
    }.GetNewClosure())

    $tokSaveBtn.Add_Click({
        try {
            if ($OnSaveToken) { & $OnSaveToken $tokInput.Password }
            $tokInput.Password = ''
            & $refreshTokenLabel
            $footerMsg.Text = 'Zapisano token Notion w bezpiecznym magazynie Windows (DPAPI).'
        } catch {
            $footerMsg.Text = [string]$_.Exception.Message
        }
    }.GetNewClosure())
    $tokClearBtn.Add_Click({
        if ($OnClearToken) { & $OnClearToken }
        & $refreshTokenLabel
        $footerMsg.Text = 'Usuni' + [char]0x0119 + 'to token Notion z magazynu DPAPI.'
    }.GetNewClosure())
    $testConnBtn.Add_Click({ if ($OnTestConnection) { & $OnTestConnection } }.GetNewClosure())

    $addSrcBtn.Add_Click({
        $cid = ConvertTo-FfCanonicalNotionId ([string]$newSrcIdBox.Text)
        if (-not $cid) {
            $footerMsg.Text = 'Podaj poprawne ID lub URL strony/bazy Notion (32 znaki hex).'
            return
        }
        foreach ($ex in $ctx.Sources) {
            if ([string]$ex.id -eq $cid) { $footerMsg.Text = 'To zrodlo jest juz na allowliscie.'; return }
        }
        $k = if ($newSrcKindBox.SelectedIndex -ge 0) { [string]$newSrcKindBox.SelectedItem } else { 'page' }
        $lbl = ([string]$newSrcLabelBox.Text).Trim()
        if (-not $lbl) { $lbl = 'Zrodlo ' + ($ctx.Sources.Count + 1) }
        [void]$ctx.Sources.Add([pscustomobject]@{
            id = $cid; kind = $k; label = $lbl; clientHint = ([string]$newSrcClientBox.Text).Trim(); projectHint = ''; enabled = $true
        })
        & $refreshSourcesList
        $newSrcIdBox.Text = ''; $newSrcLabelBox.Text = ''; $newSrcClientBox.Text = ''
        $footerMsg.Text = 'Dodano do listy. Kliknij Zapisz i przeladuj w sesji.'
    }.GetNewClosure())
    $removeSrcBtn.Add_Click({
        $idx = $sourcesList.SelectedIndex
        if ($idx -ge 0 -and $idx -lt $ctx.Sources.Count) {
            $ctx.Sources.RemoveAt($idx)
            & $refreshSourcesList
        }
    }.GetNewClosure())
    $saveSrcBtn.Add_Click({
        if ([string]::IsNullOrWhiteSpace($SourcesConfigPath)) { return }
        $ctx.AccessScope = if ($scopeAllowlistRadio.IsChecked -eq $true) { 'allowlist' } else { 'workspace' }
        Save-FfNotionSourcesFile -Path $SourcesConfigPath -Sources @($ctx.Sources.ToArray()) -AccessScope $ctx.AccessScope
        if ($OnReloadConfig) { & $OnReloadConfig }
        $footerMsg.Text = if ($ctx.AccessScope -eq 'workspace') {
            'Zapisano zakres: Ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi i prze' + [char]0x0142 + 'adowano sesj' + [char]0x0119 + '.'
        } else {
            'Zapisano allowlist' + [char]0x0119 + ' Notion i prze' + [char]0x0142 + 'adowano konfiguracj' + [char]0x0119 + ' w sesji.'
        }
    }.GetNewClosure())
    $onScopeChecked = {
        if ($ctx.SuppressScopeEvent) { return }
        $ctx.AccessScope = if ($scopeAllowlistRadio.IsChecked -eq $true) { 'allowlist' } else { 'workspace' }
        & $applyScopeUi
        if (-not [string]::IsNullOrWhiteSpace($SourcesConfigPath) -and -not $IsDemo) {
            Save-FfNotionSourcesFile -Path $SourcesConfigPath -Sources @($ctx.Sources.ToArray()) -AccessScope $ctx.AccessScope
            if ($OnReloadConfig) { & $OnReloadConfig }
            $footerMsg.Text = if ($ctx.AccessScope -eq 'workspace') {
                'Prze' + [char]0x0142 + [char]0x0105 + 'czono na ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi (Connections).'
            } else {
                'Prze' + [char]0x0142 + [char]0x0105 + 'czono na wybran' + [char]0x0105 + ' allowlist' + [char]0x0119 + ' ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + '.'
            }
        }
    }.GetNewClosure()
    $scopeWorkspaceRadio.Add_Checked($onScopeChecked)
    $scopeAllowlistRadio.Add_Checked($onScopeChecked)

    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_Closed({ $ctx.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    $ctx | Add-Member -NotePropertyName UpdateStatus -NotePropertyValue $renderStatus
    $ctx | Add-Member -NotePropertyName UpdateResults -NotePropertyValue $renderResults
    $ctx | Add-Member -NotePropertyName UpdateConnectionTest -NotePropertyValue ({
        param($connRes)
        if ($null -eq $connRes) { return }
        if ($connRes.ok) {
            $sc = if ($null -ne $connRes.PSObject.Properties['accessScope']) { [string]$connRes.accessScope } else { '' }
            if ($sc -eq 'workspace') {
                $accCnt = if ($null -ne $connRes.PSObject.Properties['accessibleCount']) { [int]$connRes.accessibleCount } else { 0 }
                $pgCnt = if ($null -ne $connRes.PSObject.Properties['pagesDetected']) { [int]$connRes.pagesDetected } else { 0 }
                $dbCnt = if ($null -ne $connRes.PSObject.Properties['databasesDetected']) { [int]$connRes.databasesDetected } else { 0 }
                if ($accCnt -eq 0) {
                    $footerMsg.Text = 'Token Notion dzia' + [char]0x0142 + 'a, ale integracja widzi 0 stron! W Notion na g' + [char]0x0142 + [char]0x00F3 + 'wnych stronach kliknij ... -> Connections i dodaj integracj' + [char]0x0119 + '.'
                } else {
                    $footerMsg.Text = ('Po' + [char]0x0142 + [char]0x0105 + 'czenie Notion OK (Ca' + [char]0x0142 + 'e Notion): ' + $pgCnt + ' stron, ' + $dbCnt + ' baz widocznych dla tokena.')
                }
                return
            }
            $parts = @()
            foreach ($p in @($connRes.previews)) {
                $parts += ([string]$p.label + $(if ($p.accessible) { ' (OK)' } else { ' (brak dostepu)' }))
            }
            $footerMsg.Text = 'Po' + [char]0x0142 + [char]0x0105 + 'czenie Notion OK: ' + ($parts -join ', ')
        } else {
            $footerMsg.Text = 'Test po' + [char]0x0142 + [char]0x0105 + 'czenia Notion nieudany: ' + [string]$connRes.code
        }
    }.GetNewClosure())
    $ctx | Add-Member -NotePropertyName ShowAmbiguousPrompt -NotePropertyValue ({
        param($candidates)
        $listTxt = (@($candidates) -join ', ')
        $indexStatus.Text = 'Wymagany reczny wybor klienta (niejednoznaczne dopasowanie): ' + $listTxt
        $footerMsg.Text = 'Wybierz klienta na gornej liscie i ponow zapytanie.'
    }.GetNewClosure())

    return $ctx
}
