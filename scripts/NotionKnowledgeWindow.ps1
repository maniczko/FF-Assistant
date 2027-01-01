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
    $emptyMap = [pscustomobject]@{ client = ''; project = ''; date = '' }
    if (-not [IO.File]::Exists($Path)) {
        return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'allowlist'; sources = @(); mapping = $emptyMap }
    }
    try {
        $raw = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($true))
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'allowlist'; sources = @(); mapping = $emptyMap }
        }
        $parsed = ConvertFrom-Json -InputObject $raw
        $list = @()
        if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['sources']) {
            foreach ($s in @($parsed.sources)) {
                if ($null -eq $s) { continue }
                $cid = ConvertTo-FfCanonicalNotionId ([string]$s.id)
                if (-not $cid) { continue }
                $rawRole = if ($null -ne $s.PSObject.Properties['role']) { ([string]$s.role).Trim().ToLowerInvariant() } else { 'client_notes' }
                $effRole = if ($rawRole -in @('client_notes','knowledge_base')) { $rawRole } else { 'client_notes' }
                $list += [pscustomobject]@{
                    id = $cid
                    kind = $(if ([string]$s.kind -in @('page','database','data_source')) { [string]$s.kind } else { 'page' })
                    role = $effRole
                    label = [string]$s.label
                    clientHint = [string]$s.clientHint
                    projectHint = [string]$s.projectHint
                    enabled = $(if ($null -ne $s.PSObject.Properties['enabled']) { [bool]$s.enabled } else { $true })
                }
            }
        }
        $rawScope = if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['accessScope']) { ([string]$parsed.accessScope).Trim().ToLowerInvariant() } else { '' }
        $effScope = if ($rawScope -in @('workspace','allowlist')) { $rawScope } else { 'allowlist' }
        $rawMap = if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['mapping']) { $parsed.mapping } else { $null }
        $mapObj = [pscustomobject]@{
            client = $(if ($null -ne $rawMap -and $null -ne $rawMap.PSObject.Properties['client']) { [string]$rawMap.client } else { '' })
            project = $(if ($null -ne $rawMap -and $null -ne $rawMap.PSObject.Properties['project']) { [string]$rawMap.project } else { '' })
            date = $(if ($null -ne $rawMap -and $null -ne $rawMap.PSObject.Properties['date']) { [string]$rawMap.date } else { '' })
        }
        $wtObj = $null
        if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['writeTarget'] -and $null -ne $parsed.writeTarget) {
            $wtCid = ConvertTo-FfCanonicalNotionId ([string]$parsed.writeTarget.id)
            if ($wtCid) {
                $wtKind = if ([string]$parsed.writeTarget.kind -in @('page','database','data_source')) { [string]$parsed.writeTarget.kind } else { 'page' }
                $wtObj = [pscustomobject]@{
                    id = $wtCid
                    kind = $wtKind
                    label = ([string]$parsed.writeTarget.label).Trim()
                }
            }
        }
        $pinnedList = @()
        if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['pinnedDocs'] -and $null -ne $parsed.pinnedDocs) {
            foreach ($pd in @($parsed.pinnedDocs)) {
                $pStr = ([string]$pd).Trim()
                if ($pStr -and $pinnedList.Count -lt 10) { $pinnedList += $pStr }
            }
        }
        return [pscustomobject]@{
            schemaVersion = 1
            readOnly = $true
            strictIsolation = $(if ($null -ne $parsed.PSObject.Properties['strictIsolation']) { [bool]$parsed.strictIsolation } else { $true })
            accessScope = $effScope
            sources = @($list)
            pinnedDocs = @($pinnedList)
            mapping = $mapObj
            writeTarget = $wtObj
        }
    } catch {
        return [pscustomobject]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = 'allowlist'; sources = @(); mapping = $emptyMap; writeTarget = $null }
    }
}

function global:Save-FfNotionSourcesFile {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [AllowEmptyCollection()][object[]]$Sources = @(),
        [string]$AccessScope = '',
        [object]$Mapping = $null,
        [object]$WriteTarget = $null,
        [AllowEmptyCollection()][string[]]$PinnedDocs = $null
    )
    $dir = [IO.Path]::GetDirectoryName($Path)
    if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $existingPinned = @()
    if ($null -eq $PinnedDocs -and [IO.File]::Exists($Path)) {
        try {
            $prevCfg = Read-FfNotionSourcesFile -Path $Path
            if ($null -ne $prevCfg -and $null -ne $prevCfg.PSObject.Properties['pinnedDocs']) { $existingPinned = @($prevCfg.pinnedDocs) }
        } catch {}
    } elseif ($null -ne $PinnedDocs) {
        $existingPinned = @($PinnedDocs | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ } | Select-Object -First 10)
    }
    $clean = @()
    foreach ($s in $Sources) {
        if ($null -eq $s) { continue }
        $cid = ConvertTo-FfCanonicalNotionId ([string]$s.id)
        if (-not $cid) { continue }
        $rVal = if ($null -ne $s.PSObject.Properties['role'] -and [string]$s.role -in @('client_notes','knowledge_base')) { [string]$s.role } else { 'client_notes' }
        $clean += [pscustomobject]@{
            id = $cid
            kind = $(if ([string]$s.kind -in @('page','database','data_source')) { [string]$s.kind } else { 'page' })
            role = $rVal
            label = ([string]$s.label).Trim()
            clientHint = ([string]$s.clientHint).Trim()
            projectHint = ([string]$s.projectHint).Trim()
            enabled = [bool]$s.enabled
        }
    }
    $rawScope = ([string]$AccessScope).Trim().ToLowerInvariant()
    $effScope = if ($rawScope -in @('workspace','allowlist')) { $rawScope } else { 'allowlist' }
    $objHt = [ordered]@{ schemaVersion = 1; readOnly = $true; strictIsolation = $true; accessScope = $effScope; sources = @($clean) }
    if ($existingPinned.Count -gt 0) { $objHt['pinnedDocs'] = @($existingPinned) }
    if ($null -ne $Mapping) {
        $mapOut = [ordered]@{}
        foreach ($k in @('client','project','date')) {
            $v = if ($Mapping -is [hashtable] -and $Mapping.ContainsKey($k)) { [string]$Mapping[$k] } elseif ($null -ne $Mapping.PSObject.Properties[$k]) { [string]$Mapping.$k } else { '' }
            $vt = $v.Trim()
            if ($vt) { $mapOut[$k] = $vt }
        }
        if ($mapOut.Count -gt 0) { $objHt['mapping'] = [pscustomobject]$mapOut }
    }
    if ($null -ne $WriteTarget) {
        $wtCid = ConvertTo-FfCanonicalNotionId ([string]$WriteTarget.id)
        if ($wtCid) {
            $wtKind = if ([string]$WriteTarget.kind -in @('page','database','data_source')) { [string]$WriteTarget.kind } else { 'page' }
            $objHt['writeTarget'] = [pscustomobject]@{
                id = $wtCid
                kind = $wtKind
                label = ([string]$WriteTarget.label).Trim()
            }
        }
    }
    $json = ConvertTo-Json -InputObject ([pscustomobject]$objHt) -Depth 5
    $tmpPath = $Path + '.tmp.' + [Guid]::NewGuid().ToString('N')
    $bakPath = $Path + '.bak.' + [Guid]::NewGuid().ToString('N')
    try {
        [IO.File]::WriteAllText($tmpPath, $json, [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($tmpPath, $Path, $bakPath, $true)
        } else {
            [IO.File]::Move($tmpPath, $Path)
        }
    } finally {
        foreach ($extra in @($tmpPath, $bakPath)) {
            if ([IO.File]::Exists($extra)) {
                try { [IO.File]::Delete($extra) } catch {}
            }
        }
    }
}

function global:Save-FfNotionWriteTarget {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)]$WriteTarget
    )
    $existing = Read-FfNotionSourcesFile -Path $Path
    Save-FfNotionSourcesFile -Path $Path -Sources @($existing.sources) -AccessScope ([string]$existing.accessScope) -Mapping $existing.mapping -WriteTarget $WriteTarget
}

function global:New-FfWpfKnowledgeWindow {
    param(
        [string]$SourcesConfigPath = '',
        [bool]$IsDemo = $false,
        [scriptblock]$OnSync,
        [scriptblock]$OnTestConnection,
        [scriptblock]$OnDiscoverSources,
        [scriptblock]$OnSearch,
        [scriptblock]$OnAskAiNotion,
        [scriptblock]$OnPinClient,
        [scriptblock]$OnReloadConfig,
        [scriptblock]$OnSaveToken,
        [scriptblock]$OnClearToken,
        [scriptblock]$OnGetTokenStatus,
        [scriptblock]$OnToggleCtrlAlt7Notion,
        [scriptblock]$OnGetCtrlAlt7Notion,
        [scriptblock]$OnOpenUrl,
        [scriptblock]$OnBuildBrief,
        [scriptblock]$OnCloseEmbedded
    )
    Initialize-FfWpfRuntime

    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Wiedza (Notion, tylko odczyt)"
        Width="920"
        Height="720"
        MinWidth="760"
        MinHeight="580"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfKnBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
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
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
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
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
    </Style>
    __FF_KN_STYLES__
  </Window.Resources>
  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Header & Active Client Bar -->
    <Border Grid.Row="0" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14,10" Margin="0,0,0,10">
      <Grid x:Name="KnHeaderGrid">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>
        <StackPanel Grid.Column="0">
          <TextBlock x:Name="KnHeaderTitle" Text="Wiedza Notion (tylko odczyt, indeks RAM)" Foreground="#1D2032" FontSize="15.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
          <TextBlock x:Name="KnIndexStatus" Text="Stan: oczekiwanie na synchronizacje" Foreground="#545970" FontSize="11.5" Margin="0,3,0,0" TextWrapping="Wrap"/>
        </StackPanel>
        <StackPanel x:Name="KnHeaderControls" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <TextBlock x:Name="KnClientLbl" Text="Klient:" Foreground="#545970" FontSize="12" VerticalAlignment="Center" Margin="0,0,6,0"/>
          <ComboBox x:Name="KnClientCombo" Width="170" Margin="0,0,8,0"/>
          <Button x:Name="KnSyncBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Synchronizuj" Margin="0"/>
        </StackPanel>
      </Grid>
    </Border>

    <!-- Navigation Switch -->
    <WrapPanel x:Name="KnTabsBar" Grid.Row="1" Orientation="Horizontal" Margin="0,0,0,4">
      <Button x:Name="KnTabSearchBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Przegladarka notatek"/>
      <Button x:Name="KnTabConfigBtn" Style="{StaticResource FfKnBtn}" Content="&#x0179;r&#x00F3;d&#x0142;a i bezpiecze&#x0144;stwo"/>
      <Button x:Name="KnToggleCtrl7Btn" Style="{StaticResource FfKnBtn}" Content="Ctrl+Alt+7 + Notion: WYL."/>
      <Button x:Name="KnBriefBtn" Style="{StaticResource FfKnBtn}" Content="Brief spotkania" Margin="0"/>
    </WrapPanel>

    <!-- View 1: Search & Browse -->
    <Grid x:Name="KnBrowsePanel" Grid.Row="2">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>

      <Grid x:Name="KnSearchRow" Grid.Row="0" Margin="0,0,0,8">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>
        <Border x:Name="KnSearchField" Grid.Column="0" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Margin="0,0,8,0">
          <Grid>
            <TextBlock x:Name="KnSearchPlaceholder" Text="Szukaj po frazie, decyzji, kliencie..." Foreground="#61677B" FontSize="12.5" Margin="10,0,10,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
            <TextBox x:Name="KnSearchBox" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" SelectionBrush="#6036D4" BorderThickness="0" Padding="9,6" FontSize="13"/>
          </Grid>
        </Border>
        <ComboBox x:Name="KnFilterClientBox" Grid.Column="1" Width="168" Margin="0,0,8,0"/>
        <Border x:Name="KnDateField" Grid.Column="2" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Margin="0,0,8,0">
          <Grid>
            <TextBlock x:Name="KnDatePlaceholder" Text="RRRR-MM-DD" Foreground="#61677B" FontSize="12" Margin="9,0,9,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
            <TextBox x:Name="KnDateFromBox" Width="98" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" BorderThickness="0" Padding="8,6" ToolTip="RRRR-MM-DD"/>
          </Grid>
        </Border>
        <Button x:Name="KnSearchBtn" Grid.Column="3" Style="{StaticResource FfKnPrimaryBtn}" Content="Szukaj" Margin="0,0,6,0"/>
        <Button x:Name="KnAskAiBtn" Grid.Column="4" Style="{StaticResource FfKnBtn}" Content="Zapytaj AI" Margin="0" Visibility="Collapsed"/>
      </Grid>

      <Border x:Name="KnConflictBanner" Grid.Row="1" Visibility="Collapsed" Background="#FFF7E6" BorderBrush="#F2D19B" BorderThickness="1" CornerRadius="8" Padding="10,7" Margin="0,0,0,8">
        <TextBlock x:Name="KnConflictText" Foreground="#8A5000" FontSize="12" TextWrapping="Wrap"/>
      </Border>

      <Border Grid.Row="2" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="10">
        <Grid>
          <Border x:Name="KnEmptyStateCard" MaxWidth="460" HorizontalAlignment="Center" VerticalAlignment="Center" Background="#F7F8FB" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="12" Padding="24,20" Margin="16">
            <StackPanel HorizontalAlignment="Center">
              <Border x:Name="KnEmptyIconBadge" Width="42" Height="42" CornerRadius="11" Background="#EFEBFC" BorderBrush="#CFC3F7" BorderThickness="1" HorizontalAlignment="Center" Margin="0,0,0,11"/>
              <TextBlock x:Name="KnEmptyTitle" Text="Wyszukiwanie notatek Notion" Foreground="#1D2032" FontSize="14" FontWeight="SemiBold" HorizontalAlignment="Center" TextAlignment="Center" TextWrapping="Wrap"/>
              <TextBlock x:Name="KnEmptyStateHint" Text="Wpisz zapytanie lub kliknij Synchronizuj, aby przeszuka&#x0107; notatki Notion." Foreground="#61677B" FontSize="12" HorizontalAlignment="Center" TextAlignment="Center" TextWrapping="Wrap" Margin="0,6,0,14"/>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Center">
                <Button x:Name="KnEmptyPrimaryBtn" Style="{StaticResource FfKnPrimaryBtn}" Content="Synchronizuj teraz" Margin="0,0,8,0"/>
                <Button x:Name="KnEmptyConfigBtn" Style="{StaticResource FfKnBtn}" Content="&#x0179;r&#x00F3;d&#x0142;a i bezpiecze&#x0144;stwo" Margin="0"/>
              </StackPanel>
            </StackPanel>
          </Border>
          <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
            <StackPanel x:Name="KnResultsStack"/>
          </ScrollViewer>
        </Grid>
      </Border>
    </Grid>

    <!-- View 2: Sources Allowlist & DPAPI Token -->
    <Grid x:Name="KnConfigPanel" Grid.Row="2" Visibility="Collapsed">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>

      <!-- Notion Token (DPAPI) -->
      <Border Grid.Row="0" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
        <StackPanel>
          <TextBlock x:Name="KnTokHeader" Text="Token integracji Notion (tylko odczyt, DPAPI Windows)" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold"/>
          <TextBlock x:Name="KnTokStatusText" Text="Status tokena: brak" Foreground="#545970" FontSize="12" Margin="0,4,0,8"/>
          <PasswordBox x:Name="KnTokInput" MinWidth="180" Background="#FFFFFF" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="6,5" Margin="0,0,0,8"/>
          <WrapPanel Orientation="Horizontal" Margin="0,0,0,-6">
            <Button x:Name="KnTokSaveBtn" Style="{StaticResource FfKnPrimaryBtn}" Padding="10,6" Margin="0,0,8,6" Content="Zapisz (DPAPI)"/>
            <Button x:Name="KnTokClearBtn" Style="{StaticResource FfKnBtn}" Padding="10,6" Margin="0,0,8,6" Content="Usu&#x0144; token"/>
            <Button x:Name="KnTestConnBtn" Style="{StaticResource FfKnBtn}" Padding="10,6" Margin="0,0,8,6" Content="Testuj po&#x0142;&#x0105;czenie"/>
            <Button x:Name="KnDiscoverBtn" Style="{StaticResource FfKnBtn}" Padding="10,6" Margin="0,0,0,6" Content="Wykryj &#x017A;r&#x00F3;d&#x0142;a"/>
          </WrapPanel>
        </StackPanel>
      </Border>

      <!-- Allowlist Sources -->
      <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14">
        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <StackPanel Grid.Row="0" Margin="0,0,0,8">
            <TextBlock x:Name="KnSrcHeader" Text="Zakres dost&#x0119;pu i &#x017A;r&#x00F3;d&#x0142;a Notion (tylko odczyt)" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold"/>
            <WrapPanel Orientation="Horizontal" Margin="0,6,0,2">
              <RadioButton x:Name="KnScopeWorkspaceRadio" GroupName="FfNotionScope" Foreground="#1D2032" FontSize="12.5" FontWeight="SemiBold" Margin="0,0,18,4" Content="Cale Notion udostepnione tokenowi"/>
              <RadioButton x:Name="KnScopeAllowlistRadio" GroupName="FfNotionScope" Foreground="#1D2032" FontSize="12.5" Margin="0,0,0,4" Content="Tylko wybrane zrodla"/>
            </WrapPanel>
            <TextBlock x:Name="KnScopeHintText" Text="W Notion kliknij ... -> Connections na glownych stronach/bazach, aby objelo caly obszar." Foreground="#61677B" FontSize="11.5" TextWrapping="Wrap"/>
          </StackPanel>
          <Grid x:Name="KnAllowlistInputsGrid" Grid.Row="1" Margin="0,0,0,8">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="2*"/>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <TextBox x:Name="KnNewSrcIdBox" Grid.Column="0" Background="#FFFFFF" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="ID lub URL strony/bazy Notion"/>
            <ComboBox x:Name="KnNewSrcKindBox" Grid.Column="1" Width="112" Margin="0,0,6,0"/>
            <TextBox x:Name="KnNewSrcLabelBox" Grid.Column="2" Background="#FFFFFF" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="Etykieta"/>
            <TextBox x:Name="KnNewSrcClientBox" Grid.Column="3" Background="#FFFFFF" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="Domyslny klient (opcjonalny)"/>
            <Button x:Name="KnAddSrcBtn" Grid.Column="4" Style="{StaticResource FfKnPrimaryBtn}" Content="Dodaj &#x017A;r&#x00F3;d&#x0142;o" Margin="0"/>
          </Grid>
          <Border x:Name="KnDiscoveredPanel" Grid.Row="2" Visibility="Collapsed" Background="#F7F8FB" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="8" Margin="0,0,0,8">
            <StackPanel>
              <Grid Margin="0,0,0,4">
                <TextBlock x:Name="KnDiscoveredHeader" Text="Udostepnione strony i bazy (kliknij, aby dodac):" Foreground="#5127BB" FontSize="11.5" FontWeight="SemiBold"/>
              </Grid>
              <ScrollViewer MaxHeight="96" VerticalScrollBarVisibility="Auto">
                <WrapPanel x:Name="KnDiscoveredWrap" Orientation="Horizontal"/>
              </ScrollViewer>
            </StackPanel>
          </Border>
          <Grid Grid.Row="3" Margin="0,0,0,8" MinHeight="104">
            <ListBox x:Name="KnSourcesList" MinHeight="104" Background="#F7F8FB" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1"/>
            <Border x:Name="KnSourcesEmptyOverlay" IsHitTestVisible="False" MaxWidth="420" HorizontalAlignment="Center" VerticalAlignment="Center" Padding="18,14" Visibility="Collapsed">
              <StackPanel HorizontalAlignment="Center">
                <Border x:Name="KnSourcesEmptyIconBadge" Width="36" Height="36" CornerRadius="10" Background="#EFEBFC" BorderBrush="#CFC3F7" BorderThickness="1" HorizontalAlignment="Center" Margin="0,0,0,8"/>
                <TextBlock x:Name="KnSourcesEmptyTitle" Text="Brak wybranych zrodel" Foreground="#1D2032" FontSize="13" FontWeight="SemiBold" HorizontalAlignment="Center" TextAlignment="Center" TextWrapping="Wrap"/>
                <TextBlock x:Name="KnSourcesEmptyDesc" Text="Wklej powy&#x017C;ej ID lub adres strony Notion i kliknij Dodaj &#x017A;r&#x00F3;d&#x0142;o." Foreground="#61677B" FontSize="11.5" HorizontalAlignment="Center" TextAlignment="Center" TextWrapping="Wrap" Margin="0,4,0,0"/>
              </StackPanel>
            </Border>
          </Grid>
          <StackPanel Grid.Row="4" Margin="0,0,0,8">
            <TextBlock x:Name="KnSchemaHintText" Text="Mapowanie kolumn bazy (opcjonalne, puste = domyslne Client|Klient / Project / Date):" Foreground="#61677B" FontSize="11" TextWrapping="Wrap" Margin="0,0,0,4"/>
            <Grid>
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
              <Border Grid.Column="0" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="6" Margin="0,0,6,0">
                <Grid>
                  <TextBlock x:Name="KnMapClientPh" Text="Kolumna Klient (np. Klient|Account)" Foreground="#61677B" FontSize="11.5" Margin="7,0,7,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
                  <TextBox x:Name="KnMapClientBox" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" BorderThickness="0" Padding="6,4" ToolTip="Kolumna Klient (np. Klient|Account)"/>
                </Grid>
              </Border>
              <Border Grid.Column="1" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="6" Margin="0,0,6,0">
                <Grid>
                  <TextBlock x:Name="KnMapProjectPh" Text="Kolumna Projekt (np. Projekt)" Foreground="#61677B" FontSize="11.5" Margin="7,0,7,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
                  <TextBox x:Name="KnMapProjectBox" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" BorderThickness="0" Padding="6,4" ToolTip="Kolumna Projekt (np. Projekt|Engagement)"/>
                </Grid>
              </Border>
              <Border Grid.Column="2" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="6" Margin="0">
                <Grid>
                  <TextBlock x:Name="KnMapDatePh" Text="Kolumna Data (np. Data|Termin)" Foreground="#61677B" FontSize="11.5" Margin="7,0,7,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
                  <TextBox x:Name="KnMapDateBox" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" BorderThickness="0" Padding="6,4" ToolTip="Kolumna Data (np. Data|Termin)"/>
                </Grid>
              </Border>
            </Grid>
          </StackPanel>
          <StackPanel Grid.Row="5" Orientation="Horizontal">
            <Button x:Name="KnRemoveSrcBtn" Style="{StaticResource FfKnBtn}" Content="Usu&#x0144; zaznaczone"/>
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
      <TextBlock x:Name="KnFooterMsg" Grid.Column="0" Text="Gotowy. Indeks jest tylko w pami&#x0119;ci, tre&#x015B;&#x0107; notatek nie trafia na dysk." Foreground="#61677B" FontSize="11.5" VerticalAlignment="Center" TextWrapping="Wrap"/>
      <Button x:Name="KnCloseBtn" Grid.Column="1" Style="{StaticResource FfKnBtn}" Content="Zamknij" Margin="0"/>
    </Grid>
  </Grid>
</Window>
'@

    $knStyles = if (Get-Command Get-FfWpfLightControlStylesXaml -CommandType Function -ErrorAction SilentlyContinue) { Get-FfWpfLightControlStylesXaml } else { '' }
    $xaml = $xaml.Replace('__FF_KN_STYLES__', $knStyles)
    $reader = New-Object System.Xml.XmlNodeReader $(if (Get-Command ConvertTo-FfWpfMotionXml -CommandType Function -ErrorAction SilentlyContinue) { ConvertTo-FfWpfMotionXml $xaml } else { [xml]$xaml })
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    if (Get-Command Set-FfWpfWindowDarkChrome -CommandType Function -ErrorAction SilentlyContinue) { Set-FfWpfWindowDarkChrome -Window $win -Light }

    $headerTitle = $win.FindName('KnHeaderTitle')
    $indexStatus = $win.FindName('KnIndexStatus')
    $clientCombo = $win.FindName('KnClientCombo')
    $syncBtn = $win.FindName('KnSyncBtn')
    $tabSearchBtn = $win.FindName('KnTabSearchBtn')
    $tabConfigBtn = $win.FindName('KnTabConfigBtn')
    $toggleCtrl7Btn = $win.FindName('KnToggleCtrl7Btn')
    $briefBtn = $win.FindName('KnBriefBtn')
    $browsePanel = $win.FindName('KnBrowsePanel')
    $configPanel = $win.FindName('KnConfigPanel')
    $searchBox = $win.FindName('KnSearchBox')
    $searchPh = $win.FindName('KnSearchPlaceholder')
    $filterClientBox = $win.FindName('KnFilterClientBox')
    $dateFromBox = $win.FindName('KnDateFromBox')
    $datePh = $win.FindName('KnDatePlaceholder')
    $emptyStateCard = $win.FindName('KnEmptyStateCard')
    $emptyIconBadge = $win.FindName('KnEmptyIconBadge')
    $emptyTitle = $win.FindName('KnEmptyTitle')
    $emptyStateHint = $win.FindName('KnEmptyStateHint')
    $emptyPrimaryBtn = $win.FindName('KnEmptyPrimaryBtn')
    $emptyConfigBtn = $win.FindName('KnEmptyConfigBtn')
    $searchBtn = $win.FindName('KnSearchBtn')
    $askAiBtn = $win.FindName('KnAskAiBtn')

    # Embedded in the main window this view gets about 700-800 DIP. One row for title,
    # client picker and Synchronizuj (and one for search plus four filters) clipped the
    # title and squeezed the search box, so below 820 DIP the controls move to a row of
    # their own. The tab buttons sit in a WrapPanel; their bottom margin spaces wrapped rows.
    $knRootGrid = $win.Content
    $knHeaderControls = $win.FindName('KnHeaderControls')
    $knSearchField = $win.FindName('KnSearchField')
    $knDateField = $win.FindName('KnDateField')
    foreach ($tabButton in $win.FindName('KnTabsBar').Children) { $tabButton.Margin = New-Object System.Windows.Thickness(0, 0, 8, 6) }
    $knLayout = @{ Narrow = $null }
    $applyKnLayout = {
        param([double]$Width)
        if ($Width -le 0) { return }
        $narrow = $Width -lt 820
        if ($knLayout.Narrow -eq $narrow) { return }
        $knLayout.Narrow = $narrow
        $G = [System.Windows.Controls.Grid]
        if ($narrow) {
            $G::SetRow($knHeaderControls, 1); $G::SetColumn($knHeaderControls, 0)
            $knHeaderControls.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Left
            $knHeaderControls.Margin = New-Object System.Windows.Thickness(0, 10, 0, 0)
            $G::SetColumnSpan($knSearchField, 5)
            $knSearchField.Margin = New-Object System.Windows.Thickness(0, 0, 0, 8)
            $knSearchField.MinHeight = 32
            foreach ($cell in @($filterClientBox, $knDateField, $searchBtn, $askAiBtn)) { $G::SetRow($cell, 1) }
            $G::SetColumn($filterClientBox, 0); $G::SetColumnSpan($filterClientBox, 2)
            $filterClientBox.Width = [double]::NaN
        } else {
            $G::SetRow($knHeaderControls, 0); $G::SetColumn($knHeaderControls, 1)
            $knHeaderControls.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
            $knHeaderControls.Margin = New-Object System.Windows.Thickness(12, 0, 0, 0)
            $G::SetColumnSpan($knSearchField, 1)
            $knSearchField.Margin = New-Object System.Windows.Thickness(0, 0, 8, 0)
            $knSearchField.ClearValue([System.Windows.FrameworkElement]::MinHeightProperty)
            foreach ($cell in @($filterClientBox, $knDateField, $searchBtn, $askAiBtn)) { $G::SetRow($cell, 0) }
            $G::SetColumn($filterClientBox, 1); $G::SetColumnSpan($filterClientBox, 1)
            $filterClientBox.Width = 168
        }
    }.GetNewClosure()
    $knRootGrid.Add_SizeChanged({ param($s, $e) & $applyKnLayout $e.NewSize.Width }.GetNewClosure())
    $conflictBanner = $win.FindName('KnConflictBanner')
    $conflictText = $win.FindName('KnConflictText')
    $resultsStack = $win.FindName('KnResultsStack')
    $tokStatusText = $win.FindName('KnTokStatusText')
    $tokInput = $win.FindName('KnTokInput')
    $tokSaveBtn = $win.FindName('KnTokSaveBtn')
    $tokClearBtn = $win.FindName('KnTokClearBtn')
    $testConnBtn = $win.FindName('KnTestConnBtn')
    $discoverBtn = $win.FindName('KnDiscoverBtn')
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
    $discoveredPanel = $win.FindName('KnDiscoveredPanel')
    $discoveredHeader = $win.FindName('KnDiscoveredHeader')
    $discoveredWrap = $win.FindName('KnDiscoveredWrap')
    $sourcesList = $win.FindName('KnSourcesList')
    $sourcesEmptyOverlay = $win.FindName('KnSourcesEmptyOverlay')
    $sourcesEmptyIconBadge = $win.FindName('KnSourcesEmptyIconBadge')
    $sourcesEmptyTitle = $win.FindName('KnSourcesEmptyTitle')
    $sourcesEmptyDesc = $win.FindName('KnSourcesEmptyDesc')
    $schemaHintText = $win.FindName('KnSchemaHintText')
    $mapClientPh = $win.FindName('KnMapClientPh')
    $mapProjectPh = $win.FindName('KnMapProjectPh')
    $mapDatePh = $win.FindName('KnMapDatePh')
    $mapClientBox = $win.FindName('KnMapClientBox')
    $mapProjectBox = $win.FindName('KnMapProjectBox')
    $mapDateBox = $win.FindName('KnMapDateBox')
    $removeSrcBtn = $win.FindName('KnRemoveSrcBtn')
    $saveSrcBtn = $win.FindName('KnSaveSrcBtn')
    $footerMsg = $win.FindName('KnFooterMsg')
    $closeBtn = $win.FindName('KnCloseBtn')

    $win.Title = 'FF Assistant - Wiedza Notion (tylko odczyt)'
    $searchPh.Text = 'Szukaj po frazie, decyzji lub kliencie' + [char]0x2026
    $emptyStateHint.Text = 'Wpisz fraz' + [char]0x0119 + ' lub kliknij Synchronizuj, aby przeszuka' + [char]0x0107 + ' notatki Notion w pami' + [char]0x0119 + 'ci RAM.'
    if ($clientCombo.Items.Count -eq 0) {
        [void]$clientCombo.Items.Add('Auto (wg rozmowy)')
        $clientCombo.SelectedIndex = 0
    }
    if ($filterClientBox.Items.Count -eq 0) {
        [void]$filterClientBox.Items.Add('Wszyscy klienci')
        $filterClientBox.SelectedIndex = 0
    }
    $searchBox.Add_TextChanged({ $searchPh.Visibility = if ([string]::IsNullOrEmpty($searchBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed } }.GetNewClosure())
    $dateFromBox.Add_TextChanged({ $datePh.Visibility = if ([string]::IsNullOrEmpty($dateFromBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed } }.GetNewClosure())
    if ($null -ne $mapClientBox -and $null -ne $mapClientPh) {
        $mapClientBox.Add_TextChanged({ $mapClientPh.Visibility = if ([string]::IsNullOrEmpty($mapClientBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed } }.GetNewClosure())
    }
    if ($null -ne $mapProjectBox -and $null -ne $mapProjectPh) {
        $mapProjectBox.Add_TextChanged({ $mapProjectPh.Visibility = if ([string]::IsNullOrEmpty($mapProjectBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed } }.GetNewClosure())
    }
    if ($null -ne $mapDateBox -and $null -ne $mapDatePh) {
        $mapDateBox.Add_TextChanged({ $mapDatePh.Visibility = if ([string]::IsNullOrEmpty($mapDateBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed } }.GetNewClosure())
    }
    if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfBtnIconText -Button $syncBtn -IconName 'refresh' -Text 'Synchronizuj' -IconHex '#FFFFFF' -IconSize 12
        Set-FfWpfBtnIconText -Button $searchBtn -IconName 'search' -Text 'Szukaj' -IconHex '#FFFFFF' -IconSize 12
        if ($null -ne $askAiBtn) { Set-FfWpfBtnIconText -Button $askAiBtn -IconName 'sparkles' -Text 'Zapytaj AI' -IconHex '#5127BB' -IconSize 12 }
        Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5
    }
    if ($null -ne $askAiBtn -and $null -ne $OnAskAiNotion) {
        $askAiBtn.Visibility = [System.Windows.Visibility]::Visible
        $askAiBtn.ToolTip = ('Odpowiedz przez OpenAI na bazie notatek Notion (' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a w pami' + [char]0x0119 + 'ci RAM)')
    }
    $footerMsg.Text = 'Indeks dzia' + [char]0x0142 + 'a wy' + [char]0x0142 + [char]0x0105 + 'cznie w pami' + [char]0x0119 + 'ci RAM (brak zapisu tre' + [char]0x015B + 'ci notatek na dysk).'
    $srcHeader.Text = 'Zakres dost' + [char]0x0119 + 'pu i ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a Notion (wy' + [char]0x0142 + [char]0x0105 + 'cznie odczyt)'
    $scopeWorkspaceRadio.Content = 'Ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi (Connections)'
    $scopeAllowlistRadio.Content = 'Tylko wybrane ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a poni' + [char]0x017C + 'ej'
    $scopeHintText.Text = 'W Notion na g' + [char]0x0142 + [char]0x00F3 + 'wnych stronach/bazach kliknij ... -> Connections -> Twoja integracja (dziedziczy w g' + [char]0x0142 + [char]0x0105 + 'b podstron).'
    $tokClearBtn.Content = ('Usu' + [char]0x0144 + ' token')
    $testConnBtn.Content = ('Testuj po' + [char]0x0142 + [char]0x0105 + 'czenie')
    $addSrcBtn.Content = ('Dodaj ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'o')
    $removeSrcBtn.Content = ('Usu' + [char]0x0144 + ' zaznaczone')
    $saveSrcBtn.Content = ('Zapisz i prze' + [char]0x0142 + 'aduj w sesji')
    if ($null -ne $discoverBtn) {
        $discoverBtn.Content = ('Wykryj ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a')
        $discoverBtn.ToolTip = ('Pobierz list' + [char]0x0119 + ' stron i baz udost' + [char]0x0119 + 'pnionych integracji przez /v1/search')
    }
    if ($null -ne $schemaHintText) {
        $schemaHintText.Text = ('Mapowanie kolumn bazy (opcjonalne; puste = domy' + [char]0x015B + 'lne Client/Project/Date):')
    }

    [void]$newSrcKindBox.Items.Add('page')
    [void]$newSrcKindBox.Items.Add('database')
    [void]$newSrcKindBox.Items.Add('data_source')
    $newSrcKindBox.SelectedIndex = 0
    $newSrcIdBox.Add_TextChanged({
        $rawSrcTxt = ([string]$newSrcIdBox.Text).Trim()
        if ($rawSrcTxt -match '(?:\?|&)v=[a-fA-F0-9-]{32,36}') {
            if ($newSrcKindBox.SelectedIndex -eq 0) { $newSrcKindBox.SelectedIndex = 1 }
        } elseif (-not $rawSrcTxt) {
            $newSrcKindBox.SelectedIndex = 0
        }
    }.GetNewClosure())
    if ($IsDemo) {
        $newSrcIdBox.Text = '416e1de1-f67a-8003-bce0-ff431967e1d3'
        $newSrcLabelBox.Text = 'Fireflies Demo'
    }

    $ctx = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        SuppressClientEvent = $false
        SuppressScopeEvent = $false
        AccessScope = 'allowlist'
        NoteCount = 0
        EmptyPrimaryMode = 'sync'
        WriteTarget = $null
        Sources = New-Object Collections.ArrayList
        Clients = @()
        Controls = @{
            IndexStatus = $indexStatus
            ClientCombo = $clientCombo
            FilterClientBox = $filterClientBox
            SearchBox = $searchBox
            SearchBtn = $searchBtn
            AskAiBtn = $askAiBtn
            SyncBtn = $syncBtn
            ResultsStack = $resultsStack
            EmptyStateCard = $emptyStateCard
            SourcesEmptyOverlay = $sourcesEmptyOverlay
            ConflictBanner = $conflictBanner
            ToggleCtrl7Btn = $toggleCtrl7Btn
            TokStatusText = $tokStatusText
            DiscoverBtn = $discoverBtn
            DiscoveredPanel = $discoveredPanel
            DiscoveredWrap = $discoveredWrap
            SchemaHintText = $schemaHintText
            MapClientBox = $mapClientBox
            MapProjectBox = $mapProjectBox
            MapDateBox = $mapDateBox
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
        $toggleCtrl7Btn.Background = if ($isOn) { New-FfWpfBrush '#EEF8F1' } else { New-FfWpfBrush '#FFFFFF' }
        $toggleCtrl7Btn.BorderBrush = if ($isOn) { New-FfWpfBrush '#B7E0C4' } else { New-FfWpfBrush '#DCDDE9' }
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

    $setKnBadgeIcon = {
        param($Border, [string]$IconName, [string]$BgHex, [string]$BorderHex, [string]$IconHex, [double]$Size = 18)
        if ($null -eq $Border) { return }
        $Border.Background = New-FfWpfBrush $BgHex
        $Border.BorderBrush = New-FfWpfBrush $BorderHex
        if (Get-Command New-FfWpfIconPath -CommandType Function -ErrorAction SilentlyContinue) {
            $Border.Child = New-FfWpfIconPath -Name $IconName -Size $Size -BrushHex $IconHex -StrokeThickness 1.75
        }
    }.GetNewClosure()

    $refreshSourcesEmptyOverlay = {
        if ($null -eq $sourcesEmptyOverlay) { return }
        if ($ctx.AccessScope -eq 'workspace') {
            & $setKnBadgeIcon $sourcesEmptyIconBadge 'shield' '#EFEBFC' '#CFC3F7' '#5127BB' 16
            $sourcesEmptyTitle.Text = 'Aktywny tryb: Ca' + [char]0x0142 + 'e Notion (Connections)'
            $sourcesEmptyDesc.Text = 'Indeks obejmuje wszystkie strony udost' + [char]0x0119 + 'pnione tokenowi w Notion; lista wybranych ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' poni' + [char]0x017C + 'ej nie jest teraz u' + [char]0x017C + 'ywana.'
            $sourcesEmptyOverlay.Visibility = [System.Windows.Visibility]::Visible
        } elseif ($ctx.Sources.Count -eq 0) {
            & $setKnBadgeIcon $sourcesEmptyIconBadge 'folder' '#EFEBFC' '#CFC3F7' '#5127BB' 16
            $sourcesEmptyTitle.Text = 'Brak wybranych ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142
            $sourcesEmptyDesc.Text = 'Wklej powy' + [char]0x017C + 'ej link lub ID strony/bazy Notion i kliknij Dodaj ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'o.'
            $sourcesEmptyOverlay.Visibility = [System.Windows.Visibility]::Visible
        } else {
            $sourcesEmptyOverlay.Visibility = [System.Windows.Visibility]::Collapsed
        }
    }.GetNewClosure()

    $refreshBrowseEmptyState = {
        if ($null -eq $emptyStateCard) { return }
        $hasToken = $IsDemo
        if (-not $IsDemo -and $OnGetTokenStatus) {
            try {
                $tk = & $OnGetTokenStatus
                if ($null -ne $tk -and $tk.HasKey) { $hasToken = $true }
            } catch {}
        } elseif (-not $IsDemo -and -not $OnGetTokenStatus) {
            $hasToken = $false
        }
        $setPrimaryTxt = {
            param([string]$Ico, [string]$Txt)
            if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
                Set-FfWpfBtnIconText -Button $emptyPrimaryBtn -IconName $Ico -Text $Txt -IconHex '#FFFFFF' -IconSize 12
            } else {
                $emptyPrimaryBtn.Content = $Txt
            }
        }
        if (-not $hasToken) {
            $ctx.EmptyPrimaryMode = 'config'
            & $setKnBadgeIcon $emptyIconBadge 'key' '#FFF7E6' '#F2D19B' '#8A5000' 18
            $emptyTitle.Text = 'Brak po' + [char]0x0142 + [char]0x0105 + 'czenia z Notion'
            $emptyStateHint.Text = 'Dodaj token integracji Notion (tylko odczyt), aby indeksowa' + [char]0x0107 + ' i przeszukiwa' + [char]0x0107 + ' notatki wy' + [char]0x0142 + [char]0x0105 + 'cznie w pami' + [char]0x0119 + 'ci RAM.'
            & $setPrimaryTxt 'shield' 'Skonfiguruj token Notion'
            $emptyConfigBtn.Visibility = [System.Windows.Visibility]::Collapsed
        } elseif (-not $IsDemo -and $ctx.AccessScope -eq 'allowlist' -and $ctx.Sources.Count -eq 0) {
            $ctx.EmptyPrimaryMode = 'config'
            & $setKnBadgeIcon $emptyIconBadge 'folder' '#EFEBFC' '#CFC3F7' '#5127BB' 18
            $emptyTitle.Text = 'Lista wybranych ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' jest pusta'
            $emptyStateHint.Text = 'Dodaj co najmniej jedn' + [char]0x0105 + ' stron' + [char]0x0119 + ' lub baz' + [char]0x0119 + ' Notion albo prze' + [char]0x0142 + [char]0x0105 + 'cz zakres na ca' + [char]0x0142 + 'e udost' + [char]0x0119 + 'pnione Notion.'
            & $setPrimaryTxt 'plus' ('Dodaj ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'o Notion')
            $emptyConfigBtn.Visibility = [System.Windows.Visibility]::Collapsed
        } else {
            $ctx.EmptyPrimaryMode = 'sync'
            & $setKnBadgeIcon $emptyIconBadge 'book' '#EFEBFC' '#CFC3F7' '#5127BB' 18
            $emptyTitle.Text = if ($ctx.NoteCount -gt 0) {
                'Indeks gotowy do przeszukania (' + $ctx.NoteCount + ')'
            } else {
                'Gotowy do przeszukiwania notatek'
            }
            $emptyStateHint.Text = 'Wpisz fraz' + [char]0x0119 + ', wybierz filtr klienta lub kliknij Synchronizuj, aby wczyta' + [char]0x0107 + ' notatki Notion do pami' + [char]0x0119 + 'ci RAM.'
            & $setPrimaryTxt 'refresh' 'Synchronizuj notatki'
            $emptyConfigBtn.Visibility = [System.Windows.Visibility]::Visible
            if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
                Set-FfWpfBtnIconText -Button $emptyConfigBtn -IconName 'shield' -Text ([string][char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a i token') -IconHex '#5127BB' -IconSize 12
            } else {
                $emptyConfigBtn.Content = [string][char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a i token'
            }
        }
    }.GetNewClosure()

    $setActiveTab = {
        param([string]$TabName = 'search')
        $isSearch = ($TabName -ne 'config')
        $browsePanel.Visibility = if ($isSearch) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        $configPanel.Visibility = if ($isSearch) { [System.Windows.Visibility]::Collapsed } else { [System.Windows.Visibility]::Visible }
        $primStyle = $win.TryFindResource('FfKnPrimaryBtn')
        $secStyle = $win.TryFindResource('FfKnBtn')
        if ($null -ne $primStyle -and $null -ne $secStyle) {
            $tabSearchBtn.Style = if ($isSearch) { $primStyle } else { $secStyle }
            $tabConfigBtn.Style = if ($isSearch) { $secStyle } else { $primStyle }
        }
        $tSearchTxt = 'Przegl' + [char]0x0105 + 'darka notatek'
        $tCfgTxt = [string][char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a i bezpiecze' + [char]0x0144 + 'stwo'
        if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
            Set-FfWpfBtnIconText -Button $tabSearchBtn -IconName 'book' -Text $tSearchTxt -IconHex $(if ($isSearch) { '#FFFFFF' } else { '#5127BB' }) -IconSize 12
            Set-FfWpfBtnIconText -Button $tabConfigBtn -IconName 'shield' -Text $tCfgTxt -IconHex $(if ($isSearch) { '#5127BB' } else { '#FFFFFF' }) -IconSize 12
        } else {
            $tabSearchBtn.Content = $tSearchTxt
            $tabConfigBtn.Content = $tCfgTxt
        }
        if ($isSearch) {
            & $refreshBrowseEmptyState
        } else {
            & $refreshTokenLabel
            & $refreshSourcesEmptyOverlay
        }
    }.GetNewClosure()

    $openConfigTab = { & $setActiveTab 'config' }.GetNewClosure()

    $refreshSourcesList = {
        $sourcesList.Items.Clear()
        foreach ($s in $ctx.Sources) {
            $rLbl = if ($null -ne $s.PSObject.Properties['role'] -and [string]$s.role -eq 'knowledge_base') { ' [Baza wiedzy]' } else { '' }
            $cLbl = if ($s.clientHint) { ' | klient: ' + [string]$s.clientHint } else { '' }
            [void]$sourcesList.Items.Add('[' + [string]$s.kind + ']' + $rLbl + ' ' + [string]$s.label + ' (' + [string]$s.id + ')' + $cLbl)
        }
        & $refreshSourcesEmptyOverlay
        & $refreshBrowseEmptyState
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
        & $refreshSourcesEmptyOverlay
        & $refreshBrowseEmptyState
    }.GetNewClosure()

    if (-not [string]::IsNullOrWhiteSpace($SourcesConfigPath)) {
        $loadedCfg = Read-FfNotionSourcesFile -Path $SourcesConfigPath
        foreach ($s in $loadedCfg.sources) { [void]$ctx.Sources.Add($s) }
        $ctx.AccessScope = [string]$loadedCfg.accessScope
        $ctx.WriteTarget = $loadedCfg.writeTarget
        if ($null -ne $loadedCfg.PSObject.Properties['mapping'] -and $null -ne $loadedCfg.mapping) {
            if ($null -ne $mapClientBox) { $mapClientBox.Text = [string]$loadedCfg.mapping.client }
            if ($null -ne $mapProjectBox) { $mapProjectBox.Text = [string]$loadedCfg.mapping.project }
            if ($null -ne $mapDateBox) { $mapDateBox.Text = [string]$loadedCfg.mapping.date }
        }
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
    & $setActiveTab 'search'

    $renderStatus = {
        param($st)
        if ($null -eq $st) { return }
        $nCnt = if ($null -ne $st.PSObject.Properties['noteCount']) { [int]$st.noteCount } else { 0 }
        $ctx.NoteCount = $nCnt
        $cCnt = if ($null -ne $st.PSObject.Properties['chunkCount']) { [int]$st.chunkCount } else { 0 }
        $syncAt = if ($null -ne $st.PSObject.Properties['lastSyncedAt'] -and $st.lastSyncedAt) { $(try { ([DateTimeOffset]::Parse([string]$st.lastSyncedAt)).ToLocalTime().ToString('d MMM, HH:mm', [Globalization.CultureInfo]::GetCultureInfo('pl-PL')) } catch { [string]$st.lastSyncedAt }) } else { 'brak' }
        $pin = if ($null -ne $st.PSObject.Properties['pinnedClient'] -and $st.pinnedClient) { [string]$st.pinnedClient } else { '' }
        $err = if ($null -ne $st.PSObject.Properties['errorCode'] -and $st.errorCode) { [string]$st.errorCode } else { '' }
        $scVal = if ($null -ne $st.PSObject.Properties['accessScope'] -and $st.accessScope) { [string]$st.accessScope } else { $ctx.AccessScope }
        $scLbl = if ($scVal -eq 'workspace') { 'Ca' + [char]0x0142 + 'e Notion' } else { 'Wybrane ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a' }
        $stateWord = if ($err -eq 'notion_rate_limited') {
            'Notion ograniczy' + [char]0x0142 + 'o liczb' + [char]0x0119 + ' ' + [char]0x017C + [char]0x0105 + 'da' + [char]0x0144 + '. Spr' + [char]0x00F3 + 'buj ponownie za chwil' + [char]0x0119
        } elseif ($err -eq 'notion_sync_incomplete') {
            'Synchronizacja przerwana (zachowano poprzedni pe' + [char]0x0142 + 'ny indeks)'
        } elseif ($err) {
            'B' + [char]0x0142 + [char]0x0105 + 'd: ' + $err
        } else {
            switch ([string]$st.state) {
                'synced' { 'zsynchronizowano' }
                'syncing' { 'synchronizacja' + [char]0x2026 }
                'ready' { 'gotowy' }
                'idle' { 'gotowy' }
                'empty' { 'brak notatek' }
                default { [string]$st.state }
            }
        }
        if ($null -ne $st.PSObject.Properties['indexComplete'] -and $st.indexComplete -eq $false) {
            $stateWord += ' - indeks niepe' + [char]0x0142 + 'ny'
        }
        if ($null -ne $st.PSObject.Properties['lastSyncIncomplete'] -and $st.lastSyncIncomplete -eq $true) {
            $stateWord += ' - ostatnia synchronizacja niepe' + [char]0x0142 + 'na'
        }
        $truncPages = if ($null -ne $st.PSObject.Properties['truncatedPages']) { [int]$st.truncatedPages } else { 0 }
        $truncBlocks = if ($null -ne $st.PSObject.Properties['truncatedBlocks']) { [int]$st.truncatedBlocks } else { 0 }
        if ($truncPages -gt 0 -or $truncBlocks -gt 0) {
            $stateWord += ' (uci' + [char]0x0119 + 'cia: ' + $truncPages + ' ' + [char]0x017A + 'r./' + $truncBlocks + ' str.)'
        }
        $indexStatus.Text = ('Stan: ' + $stateWord + ' | Zakres: ' + $scLbl + ' | Notatki: ' + $nCnt + ' (' + $cCnt + ' fragment' + [char]0x00F3 + 'w) | Ostatnia synchronizacja: ' + $syncAt)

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
            [void]$filterClientBox.Items.Add('Wszyscy klienci')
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
        & $refreshBrowseEmptyState
    }.GetNewClosure()

    $newKnNoticeCard = {
        param(
            [string]$IconName,
            [string]$BadgeBg,
            [string]$BadgeBorder,
            [string]$IconHex,
            [string]$Title,
            [string]$Description,
            [bool]$ShowResetBtn = $false,
            [bool]$ShowConfigBtn = $false,
            [bool]$ShowSyncBtn = $true
        )
        $card = New-Object System.Windows.Controls.Border
        $card.Background = New-FfWpfBrush '#F7F8FB'
        $card.BorderBrush = New-FfWpfBrush '#E2E3ED'
        $card.BorderThickness = [System.Windows.Thickness]::new(1)
        $card.CornerRadius = [System.Windows.CornerRadius]::new(12)
        $card.Padding = [System.Windows.Thickness]::new(24, 20, 24, 20)
        $card.Margin = [System.Windows.Thickness]::new(12, 28, 12, 12)
        $card.MaxWidth = 460
        $card.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center

        $sp = New-Object System.Windows.Controls.StackPanel
        $sp.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center

        $badge = New-Object System.Windows.Controls.Border
        $badge.Width = 40
        $badge.Height = 40
        $badge.CornerRadius = [System.Windows.CornerRadius]::new(10)
        $badge.BorderThickness = [System.Windows.Thickness]::new(1)
        $badge.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $badge.Margin = [System.Windows.Thickness]::new(0, 0, 0, 10)
        & $setKnBadgeIcon $badge $IconName $BadgeBg $BadgeBorder $IconHex 17
        [void]$sp.Children.Add($badge)

        $tTb = New-Object System.Windows.Controls.TextBlock
        $tTb.Text = $Title
        $tTb.Foreground = New-FfWpfBrush '#1D2032'
        $tTb.FontSize = 14
        $tTb.FontWeight = [System.Windows.FontWeights]::SemiBold
        $tTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tTb.TextAlignment = [System.Windows.TextAlignment]::Center
        $tTb.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        [void]$sp.Children.Add($tTb)

        $dTb = New-Object System.Windows.Controls.TextBlock
        $dTb.Text = $Description
        $dTb.Foreground = New-FfWpfBrush '#61677B'
        $dTb.FontSize = 12
        $dTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $dTb.TextAlignment = [System.Windows.TextAlignment]::Center
        $dTb.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $dTb.Margin = [System.Windows.Thickness]::new(0, 6, 0, 14)
        [void]$sp.Children.Add($dTb)

        $btnRow = New-Object System.Windows.Controls.StackPanel
        $btnRow.Orientation = [System.Windows.Controls.Orientation]::Horizontal
        $btnRow.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $btnStyle = $win.TryFindResource('FfKnBtn')
        $primStyle = $win.TryFindResource('FfKnPrimaryBtn')

        if ($ShowResetBtn) {
            $rb = New-Object System.Windows.Controls.Button
            if ($null -ne $btnStyle) { $rb.Style = $btnStyle }
            $rstTxt = 'Wyczy' + [char]0x015B + [char]0x0107 + ' filtry'
            if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
                Set-FfWpfBtnIconText -Button $rb -IconName 'undo' -Text $rstTxt -IconHex '#545970' -IconSize 12
            } else { $rb.Content = $rstTxt }
            $sbRef = $searchBox
            $dbRef = $dateFromBox
            $fcbRef = $filterClientBox
            $onSearchRef = $OnSearch
            $emptyRef = $emptyStateCard
            $resRef = $resultsStack
            $refreshEmptyRef = $refreshBrowseEmptyState
            $rb.Add_Click({
                $sbRef.Text = ''
                $dbRef.Text = ''
                if ($fcbRef.Items.Count -gt 0) { $fcbRef.SelectedIndex = 0 }
                if ($onSearchRef) { & $onSearchRef '' '' '' }
                elseif ($null -ne $emptyRef) {
                    $resRef.Children.Clear()
                    & $refreshEmptyRef
                    $emptyRef.Visibility = [System.Windows.Visibility]::Visible
                }
            }.GetNewClosure())
            [void]$btnRow.Children.Add($rb)
        }
        if ($ShowConfigBtn) {
            $cb = New-Object System.Windows.Controls.Button
            if ($null -ne $btnStyle) { $cb.Style = $btnStyle }
            $cfgTxt = [string][char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a i token'
            if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
                Set-FfWpfBtnIconText -Button $cb -IconName 'shield' -Text $cfgTxt -IconHex '#5127BB' -IconSize 12
            } else { $cb.Content = $cfgTxt }
            $cb.Add_Click($openConfigTab)
            [void]$btnRow.Children.Add($cb)
        }
        if ($ShowSyncBtn) {
            $sb = New-Object System.Windows.Controls.Button
            if ($null -ne $primStyle) { $sb.Style = $primStyle }
            $sb.Margin = [System.Windows.Thickness]::new(0)
            if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
                Set-FfWpfBtnIconText -Button $sb -IconName 'refresh' -Text 'Synchronizuj' -IconHex '#FFFFFF' -IconSize 12
            } else { $sb.Content = 'Synchronizuj' }
            $onSyncRef = $OnSync
            $sb.Add_Click({ if ($onSyncRef) { & $onSyncRef $true } }.GetNewClosure())
            [void]$btnRow.Children.Add($sb)
        }
        if ($btnRow.Children.Count -gt 0) { [void]$sp.Children.Add($btnRow) }
        $card.Child = $sp
        return $card
    }.GetNewClosure()

    $renderResults = {
        param($res)
        $resultsStack.Children.Clear()
        $conflictBanner.Visibility = [System.Windows.Visibility]::Collapsed
        if ($null -eq $res) {
            if ($null -ne $emptyStateCard) {
                & $refreshBrowseEmptyState
                $emptyStateCard.Visibility = [System.Windows.Visibility]::Visible
            }
            return
        }
        if ($null -ne $emptyStateCard) { $emptyStateCard.Visibility = [System.Windows.Visibility]::Collapsed }
        if ($res.PSObject.Properties['ok'] -and $res.ok -eq $false) {
            $errCard = & $newKnNoticeCard 'shield' '#FDEEEE' '#F4C4C4' '#B4232A' 'Wyszukiwanie Notion wstrzymane' ('Kod stanu: ' + [string]$res.code + '. Sprawd' + [char]0x017A + ' token, zakres dost' + [char]0x0119 + 'pu lub kliknij Synchronizuj.') $false $true $true
            [void]$resultsStack.Children.Add($errCard)
            return
        }
        $conflicts = @()
        if ($null -ne $res.PSObject.Properties['conflicts'] -and $null -ne $res.conflicts) { $conflicts = @($res.conflicts) }
        if ($conflicts.Count -gt 0) {
            $conflictBanner.Visibility = [System.Windows.Visibility]::Visible
            $cMsgs = @()
            foreach ($cf in $conflicts) {
                $cMsgs += ([string]$cf.newer.title + ' (' + [string]$cf.newer.meetingDate + ') vs ' + [string]$cf.older.title + ' (' + [string]$cf.older.meetingDate + ') - ' + $(switch ([string]$cf.reason) { 'date_changed' { 'zmiana daty' } 'amount_changed' { 'zmiana kwoty' } 'status_conflict' { 'sprzeczny status' } default { 'rozbie' + [char]0x017C + 'no' + [char]0x015B + [char]0x0107 } }))
            }
            $conflictText.Text = 'Wykryto sprzeczno' + [char]0x015B + 'ci mi' + [char]0x0119 + 'dzy ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'ami: ' + ($cMsgs -join '; ')
        }

        $items = @()
        if ($null -ne $res.PSObject.Properties['items'] -and $null -ne $res.items) { $items = @($res.items) }
        $msLbl = if ($null -ne $res.PSObject.Properties['retrievalMs']) { ' (' + [string]$res.retrievalMs + ' ms)' } else { '' }
        $footerMsg.Text = 'Znaleziono: ' + $items.Count + ' fragment' + [char]0x00F3 + 'w' + $msLbl + ' | Indeks v' + [string]$res.indexVersion
        if ($items.Count -eq 0) {
            $hasFilter = (-not [string]::IsNullOrWhiteSpace([string]$searchBox.Text)) -or ($filterClientBox.SelectedIndex -gt 0) -or (-not [string]::IsNullOrWhiteSpace([string]$dateFromBox.Text))
            $zeroTitle = 'Brak pasuj' + [char]0x0105 + 'cych fragment' + [char]0x00F3 + 'w'
            $zeroDesc = if ($ctx.NoteCount -eq 0 -and -not $hasFilter) {
                'Indeks w pami' + [char]0x0119 + 'ci RAM nie zawiera jeszcze ' + [char]0x017C + 'adnych notatek. Kliknij Synchronizuj, aby pobra' + [char]0x0107 + ' dozwolone strony.'
            } else {
                'Spr' + [char]0x00F3 + 'buj kr' + [char]0x00F3 + 'tszej frazy, usu' + [char]0x0144 + ' filtr klienta/daty albo od' + [char]0x015B + 'wie' + [char]0x017C + ' indeks Notion.'
            }
            $emptyCard = & $newKnNoticeCard 'search' '#EFEBFC' '#CFC3F7' '#5127BB' $zeroTitle $zeroDesc $hasFilter $false $true
            [void]$resultsStack.Children.Add($emptyCard)
            return
        }

        $openCb = $OnOpenUrl
        foreach ($it in $items) {
            $card = New-Object System.Windows.Controls.Border
            $card.Background = New-FfWpfBrush '#FFFFFF'
            $card.BorderBrush = New-FfWpfBrush '#E2E3ED'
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
            $tTb.Foreground = New-FfWpfBrush '#1D2032'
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
                $openBtn.Background = New-FfWpfBrush '#EFEBFC'
                $openBtn.Foreground = New-FfWpfBrush '#5127BB'
                $openBtn.BorderBrush = New-FfWpfBrush '#6036D4'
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
            $metaTb.Foreground = New-FfWpfBrush '#61677B'
            $metaTb.FontSize = 11
            $metaTb.Margin = [System.Windows.Thickness]::new(0, 3, 0, 5)
            [void]$sp.Children.Add($metaTb)

            $exTb = New-Object System.Windows.Controls.TextBlock
            # Plain text: drop Markdown emphasis markers so '**Date:**' reads as 'Date:'.
            $exTb.Text = ([string]$it.excerpt -replace '\*\*', '')
            $exTb.Foreground = New-FfWpfBrush '#1D2032'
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

    $tabSearchBtn.Add_Click({ & $setActiveTab 'search' }.GetNewClosure())
    $tabConfigBtn.Add_Click($openConfigTab)
    $emptyPrimaryBtn.Add_Click({
        if ($ctx.EmptyPrimaryMode -eq 'config') { & $openConfigTab }
        elseif ($OnSync) { & $OnSync $false }
    }.GetNewClosure())
    $emptyConfigBtn.Add_Click($openConfigTab)
    $toggleCtrl7Btn.Add_Click({
        if ($OnToggleCtrlAlt7Notion) {
            & $OnToggleCtrlAlt7Notion
            & $refreshCtrl7Label
        }
    }.GetNewClosure())
    $syncBtn.Add_Click({ if ($OnSync) { & $OnSync $false } }.GetNewClosure())
    $searchBtn.Add_Click($triggerSearch)
    if ($null -ne $askAiBtn) {
        $askAiBtn.Add_Click({
            if (-not $OnAskAiNotion) { return }
            $qText = ([string]$searchBox.Text).Trim()
            if (-not $qText) {
                $footerMsg.Text = ('Wpisz pytanie w polu wyszukiwania powy' + [char]0x017C + 'ej przed klikni' + [char]0x0119 + 'ciem Zapytaj AI.')
                return
            }
            & $OnAskAiNotion $qText
            $footerMsg.Text = ('Wys' + [char]0x0142 + 'ano pytanie do OpenAI z kontekstem Notion ' + [char]0x2014 + ' wynik pojawi si' + [char]0x0119 + ' na karcie.')
        }.GetNewClosure())
    }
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
            & $refreshBrowseEmptyState
            $footerMsg.Text = 'Zapisano token Notion w bezpiecznym magazynie Windows (DPAPI).'
        } catch {
            $footerMsg.Text = [string]$_.Exception.Message
        }
    }.GetNewClosure())
    $tokClearBtn.Add_Click({
        if ($OnClearToken) { & $OnClearToken }
        & $refreshTokenLabel
        & $refreshBrowseEmptyState
        $footerMsg.Text = 'Usuni' + [char]0x0119 + 'to token Notion z magazynu DPAPI.'
    }.GetNewClosure())
    $testConnBtn.Add_Click({ if ($OnTestConnection) { & $OnTestConnection } }.GetNewClosure())
    if ($null -ne $discoverBtn) {
        $discoverBtn.Add_Click({
            if ($OnDiscoverSources) {
                & $OnDiscoverSources
                $footerMsg.Text = ('Pobieranie listy stron i baz udost' + [char]0x0119 + 'pnionych tokenowi Notion' + [char]0x2026)
            }
        }.GetNewClosure())
    }

    $addSrcBtn.Add_Click({
        if ($ctx.Sources.Count -ge 25) {
            $footerMsg.Text = ('Osi' + [char]0x0105 + 'gni' + [char]0x0119 + 'to limit 25 wybranych ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' (usu' + [char]0x0144 + ' stare lub prze' + [char]0x0142 + [char]0x0105 + 'cz na Ca' + [char]0x0142 + 'e Notion).')
            return
        }
        $cid = ConvertTo-FfCanonicalNotionId ([string]$newSrcIdBox.Text)
        if (-not $cid) {
            $footerMsg.Text = 'Podaj poprawne ID lub URL strony/bazy Notion (32 znaki hex).'
            return
        }
        foreach ($ex in $ctx.Sources) {
            if ([string]$ex.id -eq $cid) { $footerMsg.Text = ('To ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'o jest ju' + [char]0x017C + ' na li' + [char]0x015B + 'cie dozwolonych.'); return }
        }
        $k = if ($newSrcKindBox.SelectedIndex -ge 0) { [string]$newSrcKindBox.SelectedItem } else { 'page' }
        $lbl = ([string]$newSrcLabelBox.Text).Trim()
        if (-not $lbl) { $lbl = ([char]0x0179 + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'o ') + ($ctx.Sources.Count + 1) }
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
        $mapToSave = @{
            client = $(if ($null -ne $mapClientBox) { [string]$mapClientBox.Text } else { '' })
            project = $(if ($null -ne $mapProjectBox) { [string]$mapProjectBox.Text } else { '' })
            date = $(if ($null -ne $mapDateBox) { [string]$mapDateBox.Text } else { '' })
        }
        Save-FfNotionSourcesFile -Path $SourcesConfigPath -Sources @($ctx.Sources.ToArray()) -AccessScope $ctx.AccessScope -Mapping $mapToSave -WriteTarget $ctx.WriteTarget
        if ($OnReloadConfig) { & $OnReloadConfig }
        $footerMsg.Text = if ($ctx.AccessScope -eq 'workspace') {
            'Zapisano zakres: Ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi i prze' + [char]0x0142 + 'adowano sesj' + [char]0x0119 + '.'
        } else {
            'Zapisano wybrane ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a Notion i prze' + [char]0x0142 + 'adowano konfiguracj' + [char]0x0119 + ' w sesji.'
        }
    }.GetNewClosure())
    $onScopeChecked = {
        if ($ctx.SuppressScopeEvent) { return }
        $ctx.AccessScope = if ($scopeAllowlistRadio.IsChecked -eq $true) { 'allowlist' } else { 'workspace' }
        & $applyScopeUi
        if (-not [string]::IsNullOrWhiteSpace($SourcesConfigPath) -and -not $IsDemo) {
            $mapToSave = @{
                client = $(if ($null -ne $mapClientBox) { [string]$mapClientBox.Text } else { '' })
                project = $(if ($null -ne $mapProjectBox) { [string]$mapProjectBox.Text } else { '' })
                date = $(if ($null -ne $mapDateBox) { [string]$mapDateBox.Text } else { '' })
            }
            Save-FfNotionSourcesFile -Path $SourcesConfigPath -Sources @($ctx.Sources.ToArray()) -AccessScope $ctx.AccessScope -Mapping $mapToSave -WriteTarget $ctx.WriteTarget
            if ($OnReloadConfig) { & $OnReloadConfig }
            $footerMsg.Text = if ($ctx.AccessScope -eq 'workspace') {
                'Prze' + [char]0x0142 + [char]0x0105 + 'czono na ca' + [char]0x0142 + 'e Notion udost' + [char]0x0119 + 'pnione tokenowi (Connections).'
            } else {
                'Prze' + [char]0x0142 + [char]0x0105 + 'czono na wybrane ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a.'
            }
        }
    }.GetNewClosure()
    $scopeWorkspaceRadio.Add_Checked($onScopeChecked)
    $scopeAllowlistRadio.Add_Checked($onScopeChecked)

    $closeBtn.Add_Click({ if ($OnCloseEmbedded) { & $OnCloseEmbedded } else { $win.Close() } }.GetNewClosure())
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
            $detectedCols = [Collections.Generic.List[string]]::new()
            $kindUpdated = $false
            foreach ($p in @($connRes.previews)) {
                $statusTag = if ($p.accessible) { 'OK' } else {
                    $ec = if ($null -ne $p.PSObject.Properties['errorCode'] -and $p.errorCode) { [string]$p.errorCode } else { 'brak_dostepu' }
                    'brak dostepu: ' + $ec
                }
                if ($p.accessible -and $null -ne $p.PSObject.Properties['kindMismatch'] -and $p.kindMismatch -eq $true -and $null -ne $p.PSObject.Properties['detectedKind'] -and $p.detectedKind) {
                    $detK = [string]$p.detectedKind
                    $statusTag = 'OK - wykryto typ: ' + $detK
                    $pId = [string]$p.id
                    foreach ($srcItem in $ctx.Sources) {
                        if ([string]$srcItem.id -eq $pId -and [string]$srcItem.kind -cne $detK) {
                            $srcItem.kind = $detK
                            $kindUpdated = $true
                        }
                    }
                }
                $parts += ([string]$p.label + ' (' + $statusTag + ')')
                if ($null -ne $p.PSObject.Properties['schemaFields'] -and $null -ne $p.schemaFields) {
                    foreach ($sf in @($p.schemaFields)) {
                        $sfStr = [string]$sf
                        if ($sfStr -and -not $detectedCols.Contains($sfStr)) { [void]$detectedCols.Add($sfStr) }
                    }
                }
                if ($null -ne $p.PSObject.Properties['suggestedMapping'] -and $null -ne $p.suggestedMapping) {
                    $sm = $p.suggestedMapping
                    if ($null -ne $mapClientBox -and [string]::IsNullOrWhiteSpace($mapClientBox.Text) -and $null -ne $sm.PSObject.Properties['client'] -and $sm.client) {
                        $mapClientBox.Text = [string]$sm.client
                    }
                    if ($null -ne $mapProjectBox -and [string]::IsNullOrWhiteSpace($mapProjectBox.Text) -and $null -ne $sm.PSObject.Properties['project'] -and $sm.project) {
                        $mapProjectBox.Text = [string]$sm.project
                    }
                    if ($null -ne $mapDateBox -and [string]::IsNullOrWhiteSpace($mapDateBox.Text) -and $null -ne $sm.PSObject.Properties['date'] -and $sm.date) {
                        $mapDateBox.Text = [string]$sm.date
                    }
                }
            }
            if ($kindUpdated) { & $refreshSourcesList }
            if ($null -ne $schemaHintText -and $detectedCols.Count -gt 0) {
                $schemaHintText.Text = ('Wykryte kolumny bazy: ' + (($detectedCols | Select-Object -First 12) -join ', '))
            }
            $saveNote = if ($kindUpdated) { ' | Zaktualizowano typ na liscie (kliknij Zapisz i przeladuj).' } else { '' }
            $footerMsg.Text = ('Po' + [char]0x0142 + [char]0x0105 + 'czenie Notion OK: ' + ($parts -join ', ') + $saveNote)
        } else {
            $footerMsg.Text = 'Test po' + [char]0x0142 + [char]0x0105 + 'czenia Notion nieudany: ' + [string]$connRes.code
        }
    }.GetNewClosure())
    $ctx | Add-Member -NotePropertyName UpdateDiscoveredSources -NotePropertyValue ({
        param($discRes)
        if ($null -eq $discoveredPanel -or $null -eq $discoveredWrap) { return }
        $discoveredWrap.Children.Clear()
        if ($null -eq $discRes -or -not $discRes.ok) {
            $discoveredPanel.Visibility = [System.Windows.Visibility]::Collapsed
            $errCode = if ($null -ne $discRes -and $null -ne $discRes.PSObject.Properties['code']) { [string]$discRes.code } else { 'notion_unavailable' }
            $footerMsg.Text = ('Nie uda' + [char]0x0142 + 'o si' + [char]0x0119 + ' pobra' + [char]0x0107 + ' listy ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' (' + $errCode + ').')
            return
        }
        $items = @($discRes.items | Where-Object { $null -ne $_ })
        if ($items.Count -eq 0) {
            $discoveredPanel.Visibility = [System.Windows.Visibility]::Collapsed
            $footerMsg.Text = ('Integracja Notion widzi 0 udost' + [char]0x0119 + 'pnionych obiekt' + [char]0x00F3 + 'w (... -> Connections).')
            return
        }
        $existingIds = @{}
        foreach ($ex in $ctx.Sources) { $existingIds[[string]$ex.id] = $true }
        $itemStyle = $win.TryFindResource('FfKnBtn')
        $shown = 0
        foreach ($it in $items) {
            if ($shown -ge 30) { break }
            $cid = ConvertTo-FfCanonicalNotionId ([string]$it.id)
            if (-not $cid) { continue }
            $kind = if ([string]$it.kind -in @('page','database','data_source')) { [string]$it.kind } else { 'page' }
            $ttl = ([string]$it.title).Trim()
            if (-not $ttl) { $ttl = $cid.Substring(0, 8) }
            $already = $existingIds.ContainsKey($cid)
            $btn = New-Object System.Windows.Controls.Button
            if ($null -ne $itemStyle) { $btn.Style = $itemStyle }
            $btn.Padding = [System.Windows.Thickness]::new(8, 3, 8, 3)
            $btn.Margin = [System.Windows.Thickness]::new(0, 0, 6, 4)
            $btn.Content = $(if ($already) { '[dodano] ' } else { '+ [' + $kind + '] ' }) + $ttl
            $btn.IsEnabled = -not $already
            $btn.Tag = @{ id = $cid; kind = $kind; label = $ttl; ctx = $ctx; radio = $scopeAllowlistRadio; applyScope = $applyScopeUi; refreshList = $refreshSourcesList; footer = $footerMsg }
            $btn.Add_Click({
                param($sender, $e)
                $null = $e
                $meta = $sender.Tag
                $kCtx = $meta.ctx
                foreach ($ex in $kCtx.Sources) { if ([string]$ex.id -eq [string]$meta.id) { return } }
                if ($kCtx.AccessScope -cne 'allowlist') {
                    $kCtx.SuppressScopeEvent = $true
                    try {
                        $kCtx.AccessScope = 'allowlist'
                        if ($null -ne $meta.radio) { $meta.radio.IsChecked = $true }
                        if ($null -ne $meta.applyScope) { & $meta.applyScope }
                    } finally { $kCtx.SuppressScopeEvent = $false }
                }
                [void]$kCtx.Sources.Add([pscustomobject]@{
                    id = [string]$meta.id; kind = [string]$meta.kind; label = [string]$meta.label; clientHint = ''; projectHint = ''; enabled = $true
                })
                if ($null -ne $meta.refreshList) { & $meta.refreshList }
                $sender.Content = '[dodano] ' + [string]$meta.label
                $sender.IsEnabled = $false
                if ($null -ne $meta.footer) {
                    $meta.footer.Text = ('Dodano "' + [string]$meta.label + '" do wybranych ' + [char]0x017A + 'r' + [char]0x00F3 + 'de' + [char]0x0142 + ' ' + [char]0x2014 + ' kliknij Zapisz i prze' + [char]0x0142 + 'aduj.')
                }
            }.GetNewClosure())
            [void]$discoveredWrap.Children.Add($btn)
            $shown++
        }
        $discoveredPanel.Visibility = [System.Windows.Visibility]::Visible
        $totalDiscovered = $items.Count
        $isDiscTrunc = ($totalDiscovered -gt $shown) -or ($null -ne $discRes.PSObject.Properties['complete'] -and $discRes.complete -eq $false)
        if ($null -ne $discoveredHeader) {
            $discoveredHeader.Text = if ($isDiscTrunc) {
                ('Udost' + [char]0x0119 + 'pnione strony i bazy (' + $shown + ' z ' + $totalDiscovered + ' ' + [char]0x2014 + ' kliknij, aby doda' + [char]0x0107 + '):')
            } else {
                ('Udost' + [char]0x0119 + 'pnione strony i bazy (' + $shown + ' ' + [char]0x2014 + ' kliknij, aby doda' + [char]0x0107 + '):')
            }
        }
        $footerMsg.Text = if ($isDiscTrunc) {
            ('Wykryto ' + $totalDiscovered + ' udost' + [char]0x0119 + 'pnionych pozycji w Notion (wy' + [char]0x015B + 'wietlono ' + $shown + '; dla ca' + [char]0x0142 + 'o' + [char]0x015B + 'ci u' + [char]0x017C + 'yj Ca' + [char]0x0142 + 'e Notion).')
        } else {
            ('Wykryto ' + $shown + ' udost' + [char]0x0119 + 'pnionych pozycji w Notion.')
        }
    }.GetNewClosure())
    $ctx | Add-Member -NotePropertyName ShowAmbiguousPrompt -NotePropertyValue ({
        param($candidates)
        $listTxt = (@($candidates) -join ', ')
        $indexStatus.Text = 'Wymagany reczny wybor klienta (niejednoznaczne dopasowanie): ' + $listTxt
        $footerMsg.Text = ('Wybierz klienta na g' + [char]0x00F3 + 'rnej li' + [char]0x015B + 'cie i pon' + [char]0x00F3 + 'w zapytanie.')
    }.GetNewClosure())

    if ($null -ne $briefBtn) {
        if (Get-Command Set-FfWpfBtnIconText -CommandType Function -ErrorAction SilentlyContinue) {
            Set-FfWpfBtnIconText -Button $briefBtn -IconName 'book' -Text 'Brief spotkania' -IconHex '#5127BB' -IconSize 12
        }
        $briefBtn.Add_Click({
            & $setActiveTab 'search'
            $selCl = if ($filterClientBox.SelectedIndex -gt 0) {
                [string]$filterClientBox.SelectedItem
            } elseif ($clientCombo.SelectedIndex -gt 0) {
                [string]$clientCombo.SelectedItem
            } else { '' }
            $qVal = if ($null -ne $searchBox) { ([string]$searchBox.Text).Trim() } else { '' }
            if ($OnBuildBrief) { & $OnBuildBrief $selCl $qVal }
        }.GetNewClosure())
    }

    $ctx | Add-Member -NotePropertyName UpdateBrief -NotePropertyValue ({
        param($briefRes)
        & $setActiveTab 'search'
        $resultsStack.Children.Clear()
        $conflictBanner.Visibility = [System.Windows.Visibility]::Collapsed
        if ($null -ne $emptyStateCard) { $emptyStateCard.Visibility = [System.Windows.Visibility]::Collapsed }
        if ($null -eq $briefRes) { return }
        if ($briefRes.PSObject.Properties['ok'] -and $briefRes.ok -eq $false) {
            $errCard = & $newKnNoticeCard 'shield' '#FDEEEE' '#F4C4C4' '#B4232A' 'Brief przed spotkaniem niedostepny' ('Kod stanu: ' + [string]$briefRes.code) $false $true $true
            [void]$resultsStack.Children.Add($errCard)
            return
        }
        if ($briefRes.PSObject.Properties['needsClientPick'] -and $briefRes.needsClientPick -eq $true) {
            $cList = (@($briefRes.candidates) -join ', ')
            $pickCard = & $newKnNoticeCard 'shield' '#FFF7E6' '#F2D19B' '#8A5000' 'Wybierz konkretnego klienta (izolacja danych)' ('Wykryto wielu lub niejednoznacznego klienta: ' + $cList + '. Wybierz klienta na liscie u gory i kliknij Brief ponownie.') $false $false $false
            [void]$resultsStack.Children.Add($pickCard)
            return
        }
        $briefMd = if ($briefRes.PSObject.Properties['markdown']) { [string]$briefRes.markdown } else { '' }
        $card = New-Object System.Windows.Controls.Border
        $card.Background = New-FfWpfBrush '#FFFFFF'
        $card.BorderBrush = New-FfWpfBrush '#CFC3F7'
        $card.BorderThickness = [System.Windows.Thickness]::new(1)
        $card.CornerRadius = [System.Windows.CornerRadius]::new(9)
        $card.Padding = [System.Windows.Thickness]::new(14, 12, 14, 12)
        $sp = New-Object System.Windows.Controls.StackPanel
        $hdr = New-Object System.Windows.Controls.TextBlock
        $hdr.Text = ('Brief przed spotkaniem' + $(if ($briefRes.resolvedClient) { (' ' + [char]0x2014 + ' ' + [string]$briefRes.resolvedClient) } else { '' }))
        $hdr.Foreground = New-FfWpfBrush '#1D2032'
        $hdr.FontSize = 14
        $hdr.FontWeight = [System.Windows.FontWeights]::SemiBold
        $hdr.Margin = [System.Windows.Thickness]::new(0, 0, 0, 8)
        [void]$sp.Children.Add($hdr)
        $bodyPanel = New-Object System.Windows.Controls.StackPanel
        if (Get-Command Set-FfWpfFormattedBody -CommandType Function -ErrorAction SilentlyContinue) {
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $briefMd -FullDocument -Light
        } else {
            $bodyTb = New-Object System.Windows.Controls.TextBlock
            $bodyTb.Foreground = New-FfWpfBrush '#1D2032'
            $bodyTb.FontSize = 12.5
            $bodyTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $bodyTb.Text = $briefMd
            [void]$bodyPanel.Children.Add($bodyTb)
        }
        [void]$sp.Children.Add($bodyPanel)
        $card.Child = $sp
        [void]$resultsStack.Children.Add($card)
        $footerMsg.Text = (('Brief gotowy ' + [char]0x00B7 + ' ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a: ') + @($briefRes.sources).Count)
    }.GetNewClosure())

    return $ctx
}
