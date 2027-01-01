#requires -Version 5.1
# Lazy-loaded WPF modal & viewer dialogs for WpfNotification.ps1 (ASCII-only source).

function global:New-FfWpfFullResultWindow {
    param(
        [string]$Title = 'FF Assistant',
        [string]$Source = '',
        [string]$Markdown = '',
        [scriptblock]$OnCopyText,
        [scriptblock]$OnCopyMarkdown,
        [scriptblock]$OnEdited,
        [object[]]$NotionSources = @(),
        [object[]]$NotionConflicts = @(),
        [string]$NotionClient = '',
        [scriptblock]$OnOpenNotionUrl,
        [scriptblock]$OnSaveNotion = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - wynik"
        Width="720"
        Height="580"
        MinWidth="520"
        MinHeight="380"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfFullBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="14,7"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="12.5"/>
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
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    __FF_FULL_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <Grid Grid.Row="0" Margin="0,0,0,12">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <StackPanel Grid.Column="0">
        <TextBlock x:Name="FullTitle" Text="FF Assistant" Foreground="#1D2032" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="FullSource" Text="" Foreground="#545970" FontSize="12" Margin="0,3,0,0"/>
      </StackPanel>
      <Border x:Name="FullCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#EEF8F1" BorderBrush="#B7E0C4" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="FullCopiedText" Text="Skopiowano" Foreground="#0F766E" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <Grid Grid.Row="1">
      <Border x:Name="FullPreviewBorder" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="18,14,18,14" TextOptions.TextFormattingMode="Display" TextOptions.TextRenderingMode="ClearType">
        <ScrollViewer x:Name="FullPreviewScroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="FullBodyPanel" Margin="0,0,4,0"/>
        </ScrollViewer>
      </Border>
      <TextBox x:Name="FullEditBox"
               Visibility="Collapsed"
               AcceptsReturn="True"
               TextWrapping="Wrap"
               VerticalScrollBarVisibility="Auto"
               Background="#FFFFFF"
               Foreground="#1D2032"
               CaretBrush="#1D2032"
               BorderBrush="#CFC3F7"
               BorderThickness="1"
               Padding="14"
               FontFamily="Consolas, Segoe UI"
               FontSize="13"/>
    </Grid>
    <Border x:Name="FullNotionBox" Grid.Row="2" Visibility="Collapsed" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,10,0,0">
      <StackPanel x:Name="FullNotionStack"/>
    </Border>
    <TextBlock x:Name="FullNote" Grid.Row="3" Text="" Foreground="#545970" FontSize="11.5" Margin="0,10,0,10" TextWrapping="Wrap"/>
    <Grid Grid.Row="4">
      <WrapPanel Orientation="Horizontal" Margin="0,0,108,0">
        <Button x:Name="CopyPlainBtn" Style="{StaticResource FfFullBtn}" Foreground="#FFFFFF" Background="#6036D4" BorderBrush="#5127BB" Content="Kopiuj tekst"/>
        <Button x:Name="CopyMdBtn" Style="{StaticResource FfFullBtn}" Content="Kopiuj Markdown"/>
        <Button x:Name="EditToggleBtn" Style="{StaticResource FfFullBtn}" Content="Edytuj"/>
        <Button x:Name="SaveNotionBtn" Style="{StaticResource FfFullBtn}" Content="Zapisz do Notion" Visibility="Collapsed"/>
      </WrapPanel>
      <Button x:Name="FullCloseBtn" VerticalAlignment="Top" Style="{StaticResource FfFullBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 460 -MinH 340
    } else {
        $dpiScale = Get-FfSystemDpiScale
        $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $waW = [double]$wa.Width / $dpiScale
        $waH = [double]$wa.Height / $dpiScale
        if ($win.Width -gt ($waW - 40)) { $win.Width = [Math]::Max(460, $waW - 40) }
        if ($win.Height -gt ($waH - 48)) { $win.Height = [Math]::Max(340, $waH - 48) }
    }

    $titleTb = $win.FindName('FullTitle')
    $sourceTb = $win.FindName('FullSource')
    $previewBorder = $win.FindName('FullPreviewBorder')
    $bodyPanel = $win.FindName('FullBodyPanel')
    $editBox = $win.FindName('FullEditBox')
    $noteTb = $win.FindName('FullNote')
    $copiedBadge = $win.FindName('FullCopiedBadge')
    $copiedText = $win.FindName('FullCopiedText')
    $copyPlainBtn = $win.FindName('CopyPlainBtn')
    $copyMdBtn = $win.FindName('CopyMdBtn')
    $editToggleBtn = $win.FindName('EditToggleBtn')
    $saveNotionBtn = $win.FindName('SaveNotionBtn')
    $closeBtn = $win.FindName('FullCloseBtn')
    $fullNotionBox = $win.FindName('FullNotionBox')
    $fullNotionStack = $win.FindName('FullNotionStack')

    $nsList = @($NotionSources | Where-Object { $null -ne $_ })
    $ncList = @($NotionConflicts | Where-Object { $null -ne $_ })
    if ($nsList.Count -gt 0 -or $ncList.Count -gt 0) {
        $fullNotionBox.Visibility = [System.Windows.Visibility]::Visible
        $hdr = New-Object System.Windows.Controls.TextBlock
        $hdrTxt = ([string][char]0x0179) + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a Notion'
        if ($NotionClient) { $hdrTxt += ' (' + $NotionClient + ')' }
        $hdr.Text = $hdrTxt
        $hdr.Foreground = New-FfWpfBrush '#5127BB'
        $hdr.FontWeight = [System.Windows.FontWeights]::SemiBold
        $hdr.FontSize = 12.5
        $hdr.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
        [void]$fullNotionStack.Children.Add($hdr)
        if ($ncList.Count -gt 0) {
            $cfTb = New-Object System.Windows.Controls.TextBlock
            $cfParts = @()
            foreach ($cf in $ncList) { $cfParts += ([string]$cf.newer.title + ' vs ' + [string]$cf.older.title + ' [' + [string]$cf.reason + ']') }
            $cfTb.Text = ('Uwaga ' + [char]0x2014 + ' sprzeczno' + [char]0x015B + 'ci: ' + ($cfParts -join '; '))
            $cfTb.Foreground = New-FfWpfBrush '#8A5000'
            $cfTb.FontSize = 11.5
            $cfTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $cfTb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
            [void]$fullNotionStack.Children.Add($cfTb)
        }
        $openFullCb = $OnOpenNotionUrl
        $idxN = 1
        foreach ($ns in $nsList) {
            $rowWp = New-Object System.Windows.Controls.WrapPanel
            $rowWp.Margin = New-Object System.Windows.Thickness(0, 2, 0, 2)
            $sBtn = New-Object System.Windows.Controls.Button
            Set-FfWpfNotionRefChipContent -Button $sBtn -TagText ('N' + $idxN) -TitleText ([string]$ns.title + ' (' + [string]$ns.meetingDate + ', ' + [string]$ns.evidenceKind + ')') -FontSize 11 -Light
            $sBtn.Tag = [string]$ns.url
            $sBtn.Padding = New-Object System.Windows.Thickness(6, 3, 7, 3)
            $sBtn.Margin = New-Object System.Windows.Thickness(0, 0, 8, 2)
            $sBtn.Background = New-FfWpfBrush '#ECF8F6'
            $sBtn.Foreground = New-FfWpfBrush '#0F766E'
            $sBtn.BorderBrush = New-FfWpfBrush '#A7DCD5'
            $sBtn.BorderThickness = New-Object System.Windows.Thickness(1)
            $sBtn.Cursor = [System.Windows.Input.Cursors]::Hand
            $sBtn.Add_Click({
                param($sender, $e)
                if ($openFullCb -and $sender.Tag) { & $openFullCb ([string]$sender.Tag) }
            }.GetNewClosure())
            [void]$rowWp.Children.Add($sBtn)
            [void]$fullNotionStack.Children.Add($rowWp)
            $idxN++
        }
    }

    $win.Title = 'FF Assistant - pe' + [char]0x0142 + 'ny wynik'
    $titleTb.Text = $Title
    $sourceTb.Text = $Source
    $noteTb.Text = 'Dost' + [char]0x0119 + 'pny jest wy' + [char]0x0142 + [char]0x0105 + 'cznie wynik bie' + [char]0x017C + [char]0x0105 + 'cego przetwarzania (Ctrl+E: edycja lokalna bez zmian w Fireflies i bez API).'
    $copiedText.Text = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $copyPlainBtn -IconName 'copy' -Text 'Kopiuj tekst' -IconHex '#FFFFFF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $copyMdBtn -IconName 'copy' -Text 'Kopiuj Markdown' -IconHex '#5127BB' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#5127BB' -IconSize 12.5
    if ($null -ne $saveNotionBtn -and $null -ne $OnSaveNotion) {
        $saveNotionBtn.Visibility = [System.Windows.Visibility]::Visible
        Set-FfWpfBtnIconText -Button $saveNotionBtn -IconName 'book' -Text 'Zapisz do Notion' -IconHex '#0F766E' -IconSize 12.5
    }
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5
    $editBox.Text = $Markdown
    $plainText = ConvertTo-FfPlainText -Markdown $Markdown
    Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Markdown -FullDocument -Light

    $stateObj = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        IsEditMode = $false
        Markdown = $Markdown
        CurrentText = $Markdown
        PlainText = $plainText
        Controls = @{
            BodyPanel = $bodyPanel
            PreviewBorder = $previewBorder
            EditBox = $editBox
            EditToggleBtn = $editToggleBtn
            CopyPlainBtn = $copyPlainBtn
            CopyMdBtn = $copyMdBtn
            SaveNotionBtn = $saveNotionBtn
            CloseBtn = $closeBtn
            CopiedBadge = $copiedBadge
        }
        SetEditMode = $null
        GetCurrentMarkdown = $null
        Show = { $win.Show() }.GetNewClosure()
        Activate = {
            if ($win.WindowState -eq [System.Windows.WindowState]::Minimized) {
                $win.WindowState = [System.Windows.WindowState]::Normal
            }
            [void]$win.Activate()
        }.GetNewClosure()
        Close = {
            try { $win.Close() } catch {}
        }.GetNewClosure()
    }

    $syncEdited = {
        $latest = [string]$editBox.Text
        if ($latest -cne [string]$stateObj.Markdown) {
            $stateObj.Markdown = $latest
            $stateObj.CurrentText = $latest
            $stateObj.PlainText = ConvertTo-FfPlainText -Markdown $latest
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $latest -FullDocument -Light
            if ($OnEdited) { & $OnEdited $latest }
        }
    }.GetNewClosure()

    $setEditMode = {
        param([bool]$Enable)
        $stateObj.IsEditMode = $Enable
        if ($Enable) {
            $editBox.Text = $stateObj.CurrentText
            $previewBorder.Visibility = [System.Windows.Visibility]::Collapsed
            $editBox.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd') -IconHex '#5127BB' -IconSize 12.5
            [void]$editBox.Focus()
            $editBox.CaretIndex = $editBox.Text.Length
        } else {
            & $syncEdited
            $editBox.Visibility = [System.Windows.Visibility]::Collapsed
            $previewBorder.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#5127BB' -IconSize 12.5
            [void]$copyPlainBtn.Focus()
        }
    }.GetNewClosure()
    $stateObj.SetEditMode = $setEditMode
    $stateObj.GetCurrentMarkdown = { if ($stateObj.IsEditMode) { return [string]$editBox.Text } return [string]$stateObj.CurrentText }.GetNewClosure()

    $editBox.Add_TextChanged({
        $stateObj.CurrentText = [string]$editBox.Text
        $stateObj.PlainText = ConvertTo-FfPlainText -Markdown $stateObj.CurrentText
    }.GetNewClosure())

    $editToggleBtn.Add_Click({ & $setEditMode (-not $stateObj.IsEditMode) }.GetNewClosure())
    $win.Add_Closed({ $stateObj.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            $win.Close()
            $_.Handled = $true
        } elseif ($_.Key -eq [System.Windows.Input.Key]::E -and ([System.Windows.Input.Keyboard]::Modifiers -band [System.Windows.Input.ModifierKeys]::Control) -eq [System.Windows.Input.ModifierKeys]::Control) {
            & $setEditMode (-not $stateObj.IsEditMode)
            $_.Handled = $true
        }
    }.GetNewClosure())
    $copyPlainBtn.Add_Click({
        if ($stateObj.IsEditMode) { & $syncEdited }
        if ($OnCopyText) { & $OnCopyText $stateObj.PlainText }
        $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure())
    $copyMdBtn.Add_Click({
        if ($stateObj.IsEditMode) { & $syncEdited }
        if ($OnCopyMarkdown) { & $OnCopyMarkdown $stateObj.CurrentText }
        $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure())
    if ($null -ne $saveNotionBtn) {
        $saveNotionBtn.Add_Click({
            if ($stateObj.IsEditMode) { & $syncEdited }
            if ($OnSaveNotion) { & $OnSaveNotion ([string]$titleTb.Text) ([string]$stateObj.CurrentText) ([string]$NotionClient) }
        }.GetNewClosure())
    }
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())

    return $stateObj
}

function global:New-FfWpfEmotionWindow {
    param(
        [string]$Title = 'Analiza tonu (Emotion)',
        [string]$Source = 'Opt-in (tylko sesja)',
        [string[]]$Tone = @(),
        [string]$Valence = 'neutralny',
        [string]$Intensity = 'niska',
        [string]$Uncertainty = 'wysoka',
        [bool]$InsufficientEvidence = $false,
        [object[]]$Evidence = @(),
        [string[]]$CommunicationRisks = @(),
        [string]$Rewrite = '',
        [string[]]$Coaching = @(),
        [string]$Disclaimer = '',
        [scriptblock]$OnCopyRewrite
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Emotion (opt-in)"
        Width="740"
        Height="640"
        MinWidth="520"
        MinHeight="400"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfEmoBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="14,7"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="12.5"/>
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
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    __FF_FULL_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <Grid Grid.Row="0" Margin="0,0,0,12">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <StackPanel Grid.Column="0">
        <TextBlock x:Name="EmoTitle" Text="Analiza tonu (Emotion)" Foreground="#1D2032" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="EmoSource" Text="" Foreground="#545970" FontSize="12" Margin="0,3,0,0"/>
      </StackPanel>
      <Border x:Name="EmoCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#EEF8F1" BorderBrush="#B7E0C4" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="EmoCopiedText" Text="Skopiowano" Foreground="#0F766E" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <ScrollViewer Grid.Row="1" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
      <StackPanel>
        <Border Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,0,0,10">
          <TextBlock x:Name="EmoDisclaimer" Foreground="#545970" FontSize="12" TextWrapping="Wrap"/>
        </Border>
        <Border x:Name="EmoUncertaintyAlert" Background="#FFF7E6" BorderBrush="#F2D19B" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,0,0,10" Visibility="Collapsed">
          <TextBlock x:Name="EmoUncertaintyAlertText" Foreground="#8A5000" FontSize="12.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="*"/>
            </Grid.ColumnDefinitions>
            <Grid.RowDefinitions>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
            </Grid.RowDefinitions>
            <StackPanel Grid.Row="0" Grid.Column="0" Margin="0,0,10,8">
              <TextBlock Text="TON" Foreground="#61677B" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoToneValue" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="0" Grid.Column="1" Margin="0,0,0,8">
              <TextBlock Text="WALENCJA" Foreground="#61677B" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoValenceValue" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="1" Grid.Column="0" Margin="0,0,10,0">
              <TextBlock Text="INTENSYWNOSC" Foreground="#61677B" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoIntensityValue" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="1" Grid.Column="1">
              <TextBlock Text="NIEPEWNOSC" Foreground="#61677B" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoUncertaintyValue" Foreground="#1D2032" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
          </Grid>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
          <StackPanel x:Name="EmoEvidencePanel"/>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
          <StackPanel x:Name="EmoRisksPanel"/>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,4">
          <StackPanel>
            <TextBlock x:Name="EmoRewriteHeader" Text="Neutralna / asertywna redakcja" Foreground="#1D2032" FontSize="13" FontWeight="SemiBold" Margin="0,0,0,6"/>
            <TextBox x:Name="EmoRewriteBox" AcceptsReturn="True" TextWrapping="Wrap" MinHeight="64" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="10" FontSize="13"/>
          </StackPanel>
        </Border>
      </StackPanel>
    </ScrollViewer>
    <Grid Grid.Row="2" Margin="0,12,0,0">
      <Button x:Name="CopyRewriteBtn" Style="{StaticResource FfEmoBtn}" HorizontalAlignment="Left" Foreground="#FFFFFF" Background="#6036D4" BorderBrush="#5127BB" Content="Kopiuj redakcje"/>
      <Button x:Name="EmoCloseBtn" Style="{StaticResource FfEmoBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 460 -MinH 360
    } else {
        $dpiScale = Get-FfSystemDpiScale
        $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $waW = [double]$wa.Width / $dpiScale
        $waH = [double]$wa.Height / $dpiScale
        if ($win.Width -gt ($waW - 40)) { $win.Width = [Math]::Max(460, $waW - 40) }
        if ($win.Height -gt ($waH - 48)) { $win.Height = [Math]::Max(360, $waH - 48) }
    }

    $titleTb = $win.FindName('EmoTitle')
    $sourceTb = $win.FindName('EmoSource')
    $copiedBadge = $win.FindName('EmoCopiedBadge')
    $copiedText = $win.FindName('EmoCopiedText')
    $disclaimerTb = $win.FindName('EmoDisclaimer')
    $uncAlert = $win.FindName('EmoUncertaintyAlert')
    $uncAlertTb = $win.FindName('EmoUncertaintyAlertText')
    $toneTb = $win.FindName('EmoToneValue')
    $valenceTb = $win.FindName('EmoValenceValue')
    $intensityTb = $win.FindName('EmoIntensityValue')
    $uncertaintyTb = $win.FindName('EmoUncertaintyValue')
    $evidencePanel = $win.FindName('EmoEvidencePanel')
    $risksPanel = $win.FindName('EmoRisksPanel')
    $rewriteBox = $win.FindName('EmoRewriteBox')
    $copyRewriteBtn = $win.FindName('CopyRewriteBtn')
    $closeBtn = $win.FindName('EmoCloseBtn')

    $titleTb.Text = $Title
    $sourceTb.Text = $Source
    $copiedText.Text = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $copyRewriteBtn -IconName 'copy' -Text ('Kopiuj redakcj' + [char]0x0119) -IconHex '#FFFFFF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5
    $disclaimerTb.Text = if ([string]::IsNullOrWhiteSpace($Disclaimer)) {
        'Ocena brzmienia tekstu wy' + [char]0x0142 + [char]0x0105 + 'cznie na podstawie s' + [char]0x0142 + [char]0x00F3 + 'w ' + [char]0x2014 + ' nie jest diagnoz' + [char]0x0105 + ' ani ocen' + [char]0x0105 + ' osoby (dane efemeryczne).'
    } else { $Disclaimer }

    $toneList = @($Tone | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
    $toneTb.Text = if ($toneList.Count -gt 0) { $toneList -join ', ' } else { 'brak jednoznacznych etykiet' }
    $valenceTb.Text = $Valence
    $intensityTb.Text = $Intensity
    $uncertaintyTb.Text = $Uncertainty

    $showLowDataAlert = ($Uncertainty -eq 'wysoka') -or $InsufficientEvidence -or (@($Evidence).Count -eq 0)
    if ($showLowDataAlert) {
        $uncAlert.Visibility = [System.Windows.Visibility]::Visible
        $uncAlertTb.Text = if ($InsufficientEvidence -or (@($Evidence).Count -eq 0)) {
            'Niewystarczaj' + [char]0x0105 + 'ce dane ' + [char]0x2014 + ' zbyt ma' + [char]0x0142 + 'o cytat' + [char]0x00F3 + 'w dowodowych, aby oceni' + [char]0x0107 + ' ton. Opieraj si' + [char]0x0119 + ' na kontek' + [char]0x015B + 'cie ca' + [char]0x0142 + 'ej rozmowy.'
        } else {
            'Wysoka niepewno' + [char]0x015B + [char]0x0107 + ' ' + [char]0x2014 + ' interpretuj wynik ostro' + [char]0x017C + 'nie i opieraj si' + [char]0x0119 + ' na kontek' + [char]0x015B + 'cie ca' + [char]0x0142 + 'ej rozmowy.'
        }
    }

    $addSectionHeading = {
        param($panel, [string]$label)
        $h = New-Object System.Windows.Controls.TextBlock
        $h.Text = $label
        $h.Foreground = (New-FfWpfBrush '#1D2032')
        $h.FontSize = 13
        $h.FontWeight = [System.Windows.FontWeights]::SemiBold
        $h.Margin = [System.Windows.Thickness]::new(0, 0, 0, 6)
        [void]$panel.Children.Add($h)
    }

    & $addSectionHeading $evidencePanel ('Dowody (dos' + [char]0x0142 + 'owne cytaty ze ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a)')
    $evList = @($Evidence)
    if ($evList.Count -eq 0) {
        $emptyEv = New-Object System.Windows.Controls.TextBlock
        $emptyEv.Text = 'Brak zweryfikowanych cytat' + [char]0x00F3 + 'w dowodowych w bie' + [char]0x017C + [char]0x0105 + 'cym fragmencie.'
        $emptyEv.Foreground = (New-FfWpfBrush '#8A5000')
        $emptyEv.FontSize = 12.5
        $emptyEv.TextWrapping = [System.Windows.TextWrapping]::Wrap
        [void]$evidencePanel.Children.Add($emptyEv)
    } else {
        foreach ($ev in $evList) {
            $quoteBorder = New-Object System.Windows.Controls.Border
            $quoteBorder.BorderBrush = (New-FfWpfBrush '#5127BB')
            $quoteBorder.BorderThickness = [System.Windows.Thickness]::new(3, 0, 0, 0)
            $quoteBorder.Background = (New-FfWpfBrush '#FFFFFF')
            $quoteBorder.Padding = [System.Windows.Thickness]::new(10, 6, 8, 6)
            $quoteBorder.Margin = [System.Windows.Thickness]::new(0, 2, 0, 6)
            $sp = New-Object System.Windows.Controls.StackPanel
            $qt = New-Object System.Windows.Controls.TextBlock
            $qt.Text = '"' + [string]$ev.quote + '"'
            $qt.Foreground = (New-FfWpfBrush '#1D2032')
            $qt.FontStyle = [System.Windows.FontStyles]::Italic
            $qt.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [void]$sp.Children.Add($qt)
            if ($ev.observation) {
                $ob = New-Object System.Windows.Controls.TextBlock
                $ob.Text = [string]$ev.observation
                $ob.Foreground = (New-FfWpfBrush '#545970')
                $ob.FontSize = 12
                $ob.Margin = [System.Windows.Thickness]::new(0, 3, 0, 0)
                $ob.TextWrapping = [System.Windows.TextWrapping]::Wrap
                [void]$sp.Children.Add($ob)
            }
            $quoteBorder.Child = $sp
            [void]$evidencePanel.Children.Add($quoteBorder)
        }
    }

    & $addSectionHeading $risksPanel 'Ryzyka komunikacyjne i wskazowki'
    $riskList = @($CommunicationRisks | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
    $coachList = @($Coaching | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
    if ($riskList.Count -eq 0 -and $coachList.Count -eq 0) {
        $noneTb = New-Object System.Windows.Controls.TextBlock
        $noneTb.Text = 'Brak istotnych ryzyk przy obecnym kontek' + [char]0x015B + 'cie.'
        $noneTb.Foreground = (New-FfWpfBrush '#545970')
        $noneTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        [void]$risksPanel.Children.Add($noneTb)
    } else {
        foreach ($r in $riskList) {
            $rt = New-Object System.Windows.Controls.TextBlock
            $rt.Text = ([string][char]0x2022) + ' Ryzyko: ' + [string]$r
            $rt.Foreground = (New-FfWpfBrush '#1D2032')
            $rt.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $rt.Margin = [System.Windows.Thickness]::new(0, 0, 0, 3)
            [void]$risksPanel.Children.Add($rt)
        }
        foreach ($c in $coachList) {
            $ct = New-Object System.Windows.Controls.TextBlock
            $ct.Text = ([string][char]0x2022) + ' Wskaz' + [char]0x00F3 + 'wka: ' + [string]$c
            $ct.Foreground = (New-FfWpfBrush '#5127BB')
            $ct.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $ct.Margin = [System.Windows.Thickness]::new(0, 2, 0, 2)
            [void]$risksPanel.Children.Add($ct)
        }
    }

    $insufficientGuard = $InsufficientEvidence -or (@($Evidence).Count -eq 0)
    if ($insufficientGuard) {
        # Fail closed: never offer or allow copying a model rewrite when evidence is insufficient.
        $rewriteBox.Text = ''
        $rewriteBox.IsReadOnly = $true
        $rewriteBox.IsEnabled = $false
        $copyRewriteBtn.IsEnabled = $false
    } else {
        $rewriteBox.Text = $Rewrite
        if ([string]::IsNullOrWhiteSpace($Rewrite)) {
            $copyRewriteBtn.IsEnabled = $false
        }
        $rewriteBox.Add_TextChanged({
            $copyRewriteBtn.IsEnabled = -not [string]::IsNullOrWhiteSpace([string]$rewriteBox.Text)
        }.GetNewClosure())
    }

    $stateObj = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        Controls = @{
            DisclaimerText = $disclaimerTb
            UncertaintyAlert = $uncAlert
            UncertaintyAlertText = $uncAlertTb
            ToneValue = $toneTb
            ValenceValue = $valenceTb
            IntensityValue = $intensityTb
            UncertaintyValue = $uncertaintyTb
            EvidencePanel = $evidencePanel
            RisksPanel = $risksPanel
            RewriteBox = $rewriteBox
            CopyRewriteBtn = $copyRewriteBtn
            CloseBtn = $closeBtn
            CopiedBadge = $copiedBadge
        }
        Show = { $win.Show() }.GetNewClosure()
        Activate = {
            if ($win.WindowState -eq [System.Windows.WindowState]::Minimized) {
                $win.WindowState = [System.Windows.WindowState]::Normal
            }
            [void]$win.Activate()
        }.GetNewClosure()
        Close = { try { $win.Close() } catch {} }.GetNewClosure()
    }

    $win.Add_Closed({ $stateObj.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            $win.Close()
            $_.Handled = $true
        }
    }.GetNewClosure())
    $copyRewriteBtn.Add_Click({
        if ($insufficientGuard) { return }
        $txt = [string]$rewriteBox.Text
        if (-not [string]::IsNullOrWhiteSpace($txt) -and $OnCopyRewrite) {
            & $OnCopyRewrite $txt
            $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())

    return $stateObj
}

function global:Show-FfWpfAdHocDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialInstruction = '',
        [string]$InitialRole = 'auto'
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - W&#x0142;asne polecenie"
        Width="560"
        SizeToContent="Height"
        MinWidth="460"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    __FF_DLG_STYLES__
    <Style x:Key="FfDlgPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="16,8"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#6036D4" Offset="0"/>
            <GradientStop Color="#5127BB" Offset="1"/>
          </LinearGradientBrush>
        </Setter.Value>
      </Setter>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
                <Setter TargetName="bd" Property="Opacity" Value="0.93"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfDlgSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="14,7"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#EFEBFC"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Orientation="Horizontal" Margin="0,0,0,12">
      <Border x:Name="AdIconBadge" Width="28" Height="28" CornerRadius="8" Margin="0,0,10,0">
        <Border.Background>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#5127BB" Offset="0"/>
            <GradientStop Color="#6036D4" Offset="1"/>
          </LinearGradientBrush>
        </Border.Background>
      </Border>
      <StackPanel VerticalAlignment="Center">
        <TextBlock x:Name="AdHeaderTitle" Text="W&#x0142;asne polecenie" Foreground="#1D2032" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="AdHeaderSub" Text="" Foreground="#61677B" FontSize="11.5"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="6" Margin="0,0,0,12">
      <Grid>
        <TextBlock x:Name="AdPlaceholder" Text="" Foreground="#61677B" FontSize="13" Margin="8,6,8,6" IsHitTestVisible="False" TextWrapping="Wrap"/>
        <TextBox x:Name="AdPromptBox" MinHeight="74" MaxHeight="130" AcceptsReturn="False" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" SelectionBrush="#6036D4" BorderThickness="0" Padding="6,4" FontSize="13" MaxLength="2000"/>
      </Grid>
    </Border>
    <Grid Grid.Row="2" Margin="0,0,0,14">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <TextBlock Grid.Column="0" Text="Rola / perspektywa:" Foreground="#545970" FontSize="12.5" VerticalAlignment="Center" Margin="0,0,10,0"/>
      <ComboBox Grid.Column="1" x:Name="AdRoleCombo" IsEditable="True">
        <ComboBoxItem Content="Automatyczna (auto)"/>
        <ComboBoxItem Content="PM / Service Manager (pm-sm)"/>
        <ComboBoxItem Content="Project Manager (pm)"/>
        <ComboBoxItem Content="Service Manager (service-manager)"/>
        <ComboBoxItem Content="Tech Lead (tech-lead)"/>
      </ComboBox>
    </Grid>
    <Grid Grid.Row="3">
      <Button x:Name="AdCancelBtn" Style="{StaticResource FfDlgSecondaryBtn}" Content="Anuluj" HorizontalAlignment="Left"/>
      <Button x:Name="AdSendBtn" Style="{StaticResource FfDlgPrimaryBtn}" Content="Zapytaj" HorizontalAlignment="Right"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_DLG_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

    $badge = $win.FindName('AdIconBadge')
    $hdr = $win.FindName('AdHeaderTitle')
    $sub = $win.FindName('AdHeaderSub')
    $ph = $win.FindName('AdPlaceholder')
    $box = $win.FindName('AdPromptBox')
    $roleCombo = $win.FindName('AdRoleCombo')
    $cancelBtn = $win.FindName('AdCancelBtn')
    $sendBtn = $win.FindName('AdSendBtn')

    $win.Title = 'W' + [char]0x0142 + 'asne polecenie'
    if ($null -ne $badge) { $badge.Child = New-FfWpfIconPath -Name 'sparkles' -Size 15 -BrushHex '#FFFFFF' }
    $hdr.Text = 'W' + [char]0x0142 + 'asne polecenie'
    $sub.Text = 'Co zrobi' + [char]0x0107 + ' z aktualnym fragmentem rozmowy?'
    $ph.Text = 'Np. Rozwi' + [char]0x0105 + [char]0x017C + ' problem z terminem, oce' + [char]0x0144 + ' argumenty speakera 2, wylistuj ryzyka' + [char]0x2026
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#545970' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $sendBtn -IconName 'send' -Text ('U' + [char]0x017C + 'yj polecenia') -IconHex '#FFFFFF' -IconSize 12.5

    if ($InitialInstruction) {
        $box.Text = $InitialInstruction
        $ph.Visibility = [System.Windows.Visibility]::Collapsed
    }
    $hasRoleFn = $null -ne (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue)
    $normRole = if ($InitialRole -and $hasRoleFn) { ConvertTo-NormalizedFirefliesRole $InitialRole } elseif ($InitialRole) { $InitialRole } else { 'auto' }
    $matchedIdx = -1
    for ($i = 0; $i -lt $roleCombo.Items.Count; $i++) {
        $itemRole = if ($hasRoleFn) { ConvertTo-NormalizedFirefliesRole ([string]$roleCombo.Items[$i].Content) } else { 'auto' }
        if ($itemRole -ceq $normRole) { $matchedIdx = $i; break }
    }
    if ($matchedIdx -ge 0) { $roleCombo.SelectedIndex = $matchedIdx }
    elseif ($normRole -and $normRole -cne 'auto') { $roleCombo.Text = $normRole }
    else { $roleCombo.SelectedIndex = 0 }

    $box.Add_TextChanged({
        $ph.Visibility = if ([string]::IsNullOrEmpty($box.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    }.GetNewClosure())

    $resState = [pscustomobject]@{ Accepted = $false; Instruction = ''; Role = 'auto' }
    $acceptFn = {
        $resState.Accepted = $true
        $resState.Instruction = [string]$box.Text
        $resState.Role = [string]$roleCombo.Text
        $win.DialogResult = $true
        $win.Close()
    }.GetNewClosure()
    $sendBtn.Add_Click($acceptFn)
    $cancelBtn.Add_Click({ $win.DialogResult = $false; $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            $win.DialogResult = $false; $win.Close(); $_.Handled = $true
        } elseif ($_.Key -eq [System.Windows.Input.Key]::Return -and $box.IsKeyboardFocusWithin) {
            & $acceptFn; $_.Handled = $true
        }
    }.GetNewClosure())
    $win.Add_ContentRendered({ [void]$box.Focus(); if ($box.Text) { $box.SelectAll() } }.GetNewClosure())

    [void]$win.ShowDialog()
    return $resState
}

function global:Show-FfWpfApiKeyDialog {
    param(
        $OwnerForm = $null,
        [scriptblock]$OnGetStatus,
        [scriptblock]$OnSaveKey,
        [scriptblock]$OnClearKey
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Klucz API OpenAI"
        Width="510"
        SizeToContent="Height"
        MinWidth="440"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    __FF_KEY_STYLES__
    <Style x:Key="FfKeyPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="15,8"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#6036D4" Offset="0"/>
            <GradientStop Color="#5127BB" Offset="1"/>
          </LinearGradientBrush>
        </Setter.Value>
      </Setter>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="bd" Property="Opacity" Value="0.93"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfKeySecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="13,7"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#EFEBFC"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Orientation="Horizontal" Margin="0,0,0,12">
      <Border x:Name="KeyIconBadge" Width="28" Height="28" CornerRadius="8" Background="#EFEBFC" BorderBrush="#CFC3F7" BorderThickness="1" Margin="0,0,10,0"/>
      <StackPanel VerticalAlignment="Center">
        <TextBlock Text="Klucz API OpenAI" Foreground="#1D2032" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="KeySubTitle" Text="Szyfrowany lokalny magazyn Windows CurrentUser" Foreground="#61677B" FontSize="11.5"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="9" Padding="11,8" Margin="0,0,0,12">
      <TextBlock x:Name="KeyCurrentLbl" Text="" Foreground="#5127BB" FontSize="12.5" TextWrapping="Wrap"/>
    </Border>
    <StackPanel Grid.Row="2" Margin="0,0,0,10">
      <TextBlock x:Name="KeyInputLbl" Text="Nowy klucz API:" Foreground="#545970" FontSize="12" Margin="0,0,0,6"/>
      <Border Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="9" Padding="4">
        <PasswordBox x:Name="KeyPwdBox" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" BorderThickness="0" Padding="6,4" FontSize="13"/>
      </Border>
    </StackPanel>
    <TextBlock x:Name="KeyMsgLbl" Grid.Row="3" Text="" Foreground="#61677B" FontSize="12" TextWrapping="Wrap" Margin="0,0,0,14"/>
    <Grid Grid.Row="4">
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="KeySaveBtn" Style="{StaticResource FfKeyPrimaryBtn}" Content="Zapisz bezpiecznie" Margin="0,0,8,0"/>
        <Button x:Name="KeyClearBtn" Style="{StaticResource FfKeySecondaryBtn}" Content="Usu&#x0144; klucz"/>
      </StackPanel>
      <Button x:Name="KeyCloseBtn" Style="{StaticResource FfKeySecondaryBtn}" Content="Zamknij" HorizontalAlignment="Right"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_KEY_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

    $badge = $win.FindName('KeyIconBadge')
    $curLbl = $win.FindName('KeyCurrentLbl')
    $pwdBox = $win.FindName('KeyPwdBox')
    $msgLbl = $win.FindName('KeyMsgLbl')
    $saveBtn = $win.FindName('KeySaveBtn')
    $clearBtn = $win.FindName('KeyClearBtn')
    $closeBtn = $win.FindName('KeyCloseBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Klucz API OpenAI'
    if ($null -ne $badge) { $badge.Child = New-FfWpfIconPath -Name 'key' -Size 14 -BrushHex '#5127BB' }
    Set-FfWpfBtnIconText -Button $saveBtn -IconName 'check' -Text 'Zapisz bezpiecznie' -IconHex '#FFFFFF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $clearBtn -IconName 'trash' -Text ('Usu' + [char]0x0144 + ' klucz') -IconHex '#B4232A' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5

    $refreshStatus = {
        $cur = if ($OnGetStatus) { & $OnGetStatus } else { $null }
        if ($null -ne $cur -and $cur.HasKey) {
            $curLbl.Text = 'Aktywny klucz (' + [string]$cur.Source + '): ' + [string]$cur.Masked
            $curLbl.Foreground = New-FfWpfBrush '#15803D'
        } else {
            $curLbl.Text = 'Brak skonfigurowanego klucza API OpenAI.'
            $curLbl.Foreground = New-FfWpfBrush '#8A5000'
        }
    }.GetNewClosure()
    & $refreshStatus

    $saveBtn.Add_Click({
        try {
            if ($OnSaveKey) {
                $saved = & $OnSaveKey ([string]$pwdBox.Password)
                $pwdBox.Password = ''
                & $refreshStatus
                $msgLbl.Foreground = New-FfWpfBrush '#15803D'
                $msgLbl.Text = 'Zapisano klucz w bezpiecznym magazynie Windows.'
            }
        } catch {
            $msgLbl.Foreground = New-FfWpfBrush '#B4232A'
            $msgLbl.Text = [string]$_.Exception.Message
        }
    }.GetNewClosure())
    $clearBtn.Add_Click({
        try {
            $removed = if ($OnClearKey) { & $OnClearKey } else { $false }
            & $refreshStatus
            $msgLbl.Foreground = New-FfWpfBrush '#545970'
            $msgLbl.Text = if ($removed) { 'Usuni' + [char]0x0119 + 'to zapisany klucz.' } else { 'Brak zapisanego pliku DPAPI do usuni' + [char]0x0119 + 'cia.' }
        } catch {
            $msgLbl.Foreground = New-FfWpfBrush '#B4232A'
            $msgLbl.Text = [string]$_.Exception.Message
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())
    $win.Add_ContentRendered({ [void]$pwdBox.Focus() }.GetNewClosure())

    [void]$win.ShowDialog()
}

function global:Show-FfWpfBudgetDialog {
    param(
        $OwnerForm = $null,
        $Summary,
        [scriptblock]$OnOpenConfigDir,
        [scriptblock]$OnOpenKnowledge,
        [scriptblock]$OnOpenPricingUrl = $null,
        [scriptblock]$OnRenewBudget = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Bud&#x017C;et i cennik modelu"
        Width="600"
        SizeToContent="Height"
        MinWidth="500"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="FfBdSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="12,7"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#EFEBFC"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Orientation="Horizontal" Margin="0,0,0,12">
      <Border x:Name="BdIconBadge" Width="28" Height="28" CornerRadius="8" Background="#EFEBFC" BorderBrush="#CFC3F7" BorderThickness="1" Margin="0,0,10,0"/>
      <StackPanel VerticalAlignment="Center">
        <TextBlock x:Name="BdTitle" Text="Bud&#x017C;et i cennik modelu" Foreground="#1D2032" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="BdStatusSub" Text="" Foreground="#61677B" FontSize="11.5" TextWrapping="Wrap"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14,12" Margin="0,0,0,14">
      <TextBlock x:Name="BdDetails" Text="" Foreground="#1D2032" FontSize="12.5" LineHeight="20" TextWrapping="Wrap"/>
    </Border>
    <Grid Grid.Row="2">
      <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
      <WrapPanel Grid.Column="0" Orientation="Horizontal" HorizontalAlignment="Left" Margin="0,0,8,0">
        <Button x:Name="BdOpenDirBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Folder config" Margin="0,0,6,0"/>
        <Button x:Name="BdPricingBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Cennik OpenAI" Margin="0,0,6,0"/>
        <Button x:Name="BdRenewBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Przedluz o 30 dni" Background="#ECF8F6" BorderBrush="#A7DCD5" Foreground="#0F766E" Margin="0,0,6,0" Visibility="Collapsed"/>
        <Button x:Name="BdNotionBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Wiedza (Notion)"/>
      </WrapPanel>
      <Button x:Name="BdCloseBtn" Grid.Column="1" Style="{StaticResource FfBdSecondaryBtn}" Content="Zamknij" HorizontalAlignment="Right" VerticalAlignment="Top"/>
    </Grid>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

    $badge = $win.FindName('BdIconBadge')
    $titleTb = $win.FindName('BdTitle')
    $subTb = $win.FindName('BdStatusSub')
    $detailsTb = $win.FindName('BdDetails')
    $dirBtn = $win.FindName('BdOpenDirBtn')
    $pricingBtn = $win.FindName('BdPricingBtn')
    $renewBtn = $win.FindName('BdRenewBtn')
    $notionBtn = $win.FindName('BdNotionBtn')
    $closeBtn = $win.FindName('BdCloseBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Bud' + [char]0x017C + 'et i cennik modelu'
    if ($null -ne $badge) { $badge.Child = New-FfWpfIconPath -Name 'shield' -Size 14 -BrushHex '#5127BB' }
    $titleTb.Text = 'Bud' + [char]0x017C + 'et i cennik modelu'

    $renderBudgetSummary = {
        param($curSum)
        $statusStr = if (-not $curSum.Exists) {
            'Brak pliku bud' + [char]0x017C + 'etu: ' + $curSum.BudgetPath
        } elseif (-not $curSum.ValidJson) {
            'Niepoprawny JSON konfiguracji bud' + [char]0x017C + 'etu'
        } elseif ($curSum.Expired) {
            'Cennik wygas' + [char]0x0142 + ' ' + $curSum.ValidUntil + '. Sprawd' + [char]0x017A + ' stawki OpenAI i od' + [char]0x015B + 'wie' + [char]0x017C + ' plik.'
        } elseif ($curSum.DaysLeft -le 7) {
            'Cennik wygasa za ' + $curSum.DaysLeft + ' dni (' + $curSum.ValidUntil + '). Sprawd' + [char]0x017A + ' stawki OpenAI.'
        } else {
            'Aktywny ' + [char]0x2014 + ' wa' + [char]0x017C + 'ny do ' + $curSum.ValidUntil + ' (pozosta' + [char]0x0142 + 'o ' + $curSum.DaysLeft + ' dni)'
        }
        $subTb.Text = $statusStr
        $subTb.Foreground = if ($curSum.Expired -or -not $curSum.Exists -or -not $curSum.ValidJson) {
            New-FfWpfBrush '#B4232A'
        } elseif ($curSum.DaysLeft -le 7) {
            New-FfWpfBrush '#8A5000'
        } else {
            New-FfWpfBrush '#15803D'
        }
        $detailsTb.Text = @(
            'Domy' + [char]0x015B + 'lny model: ' + $(if ($curSum.ModelId) { $curSum.ModelId } else { 'nieznany' })
            ('Koszt dzienny: $' + $curSum.SpentDayUsd + ' / $' + $curSum.MaxDayUsd + ' USD (' + $curSum.DayRequests + ' zapyta' + [char]0x0144 + ' dzisiaj)')
            'Plik bud' + [char]0x017C + 'etu: ' + $(if ($curSum.BudgetPath) { [IO.Path]::GetFileName([string]$curSum.BudgetPath) } else { 'brak' })
            'Licznik lokalny: ' + $(if ($curSum.LedgerPath) { [IO.Path]::GetFileName([string]$curSum.LedgerPath) } else { 'brak' })
        ) -join [Environment]::NewLine
        # Full paths (with the user name) only on hover; "Folder config" opens the folder.
        $detailsTb.ToolTip = (@([string]$curSum.BudgetPath, [string]$curSum.LedgerPath) | Where-Object { $_ }) -join [Environment]::NewLine
        if ($null -ne $renewBtn) {
            $canRenew = ($null -ne $OnRenewBudget) -and $curSum.Exists -and $curSum.ValidJson
            $renewBtn.Visibility = if ($canRenew) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
    }.GetNewClosure()

    & $renderBudgetSummary $Summary

    Set-FfWpfBtnIconText -Button $dirBtn -IconName 'folder' -Text 'Folder config' -IconHex '#5127BB' -IconSize 12
    Set-FfWpfBtnIconText -Button $pricingBtn -IconName 'shield' -Text 'Cennik OpenAI' -IconHex '#5127BB' -IconSize 11.5
    if ($null -ne $renewBtn) {
        Set-FfWpfBtnIconText -Button $renewBtn -IconName 'refresh' -Text ('Od' + [char]0x015B + 'wie' + [char]0x017C + ' (+30 dni)') -IconHex '#0F766E' -IconSize 11.5
        $renewBtn.ToolTip = ('Potwierdza sprawdzenie aktualnych stawek OpenAI i od' + [char]0x015B + 'wie' + [char]0x017C + 'a dat' + [char]0x0119 + ' wa' + [char]0x017C + 'no' + [char]0x015B + 'ci pliku bud' + [char]0x017C + 'etu o 29 dni.')
    }
    Set-FfWpfBtnIconText -Button $notionBtn -IconName 'book' -Text 'Wiedza (Notion)' -IconHex '#5127BB' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5

    if ($null -eq $OnOpenPricingUrl -and $null -ne $pricingBtn) { $pricingBtn.Visibility = [System.Windows.Visibility]::Collapsed }
    $dirBtn.Add_Click({ if ($OnOpenConfigDir) { & $OnOpenConfigDir } }.GetNewClosure())
    if ($null -ne $pricingBtn) {
        $pricingBtn.Add_Click({ if ($OnOpenPricingUrl) { & $OnOpenPricingUrl 'https://developers.openai.com/api/docs/models/gpt-5.4-mini' } }.GetNewClosure())
    }
    if ($null -ne $renewBtn) {
        $renewBtn.Add_Click({
            if (-not $OnRenewBudget) { return }
            try {
                $updated = & $OnRenewBudget
                if ($null -ne $updated) { & $renderBudgetSummary $updated }
            } catch {
                $subTb.Text = [string]$_.Exception.Message
                $subTb.Foreground = New-FfWpfBrush '#B4232A'
            }
        }.GetNewClosure())
    }
    $notionBtn.Add_Click({ $win.Close(); if ($OnOpenKnowledge) { & $OnOpenKnowledge } }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    [void]$win.ShowDialog()
}

function global:Show-FfWpfConfirmDialog {
    param(
        [object]$OwnerForm = $null,
        [string]$Title = 'FF Assistant',
        [string]$Message = '',
        [ValidateSet('Ok','YesNo','YesNoCancel')][string]$Buttons = 'Ok',
        [ValidateSet('Info','Warning','Question','Danger')][string]$Tone = 'Info',
        [string]$OkLabel = 'OK',
        [string]$YesLabel = 'Tak',
        [string]$NoLabel = 'Nie',
        [string]$CancelLabel = 'Anuluj'
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant"
        Width="470"
        SizeToContent="Height"
        MinHeight="170"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        WindowStartupLocation="CenterOwner"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="FfCfgSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="13,7"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#EFEBFC"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfCfgPrimaryBtn" TargetType="Button" BasedOn="{StaticResource FfCfgSecondaryBtn}">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#6036D4"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfCfgDangerBtn" TargetType="Button" BasedOn="{StaticResource FfCfgSecondaryBtn}">
      <Setter Property="Foreground" Value="#B4232A"/>
      <Setter Property="Background" Value="#FDEEEE"/>
      <Setter Property="BorderBrush" Value="#F4C4C4"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="BorderBrush" Value="#B4232A"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Orientation="Horizontal" Margin="0,0,0,12">
      <Border x:Name="CfgIconBadge" Width="30" Height="30" CornerRadius="8" Background="#EFEBFC" BorderBrush="#CFC3F7" BorderThickness="1" Margin="0,0,10,0"/>
      <TextBlock x:Name="CfgTitle" Text="FF Assistant" Foreground="#1D2032" FontSize="15" FontWeight="SemiBold" VerticalAlignment="Center" TextWrapping="Wrap"/>
    </StackPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14,12" Margin="0,0,0,16">
      <TextBlock x:Name="CfgMessage" Text="" Foreground="#1D2032" FontSize="12.5" LineHeight="19" TextWrapping="Wrap"/>
    </Border>
    <StackPanel Grid.Row="2" Orientation="Horizontal" HorizontalAlignment="Right">
      <Button x:Name="CfgCancelBtn" Style="{StaticResource FfCfgSecondaryBtn}" Content="Anuluj" Margin="0,0,8,0" Visibility="Collapsed"/>
      <Button x:Name="CfgNoBtn" Style="{StaticResource FfCfgSecondaryBtn}" Content="Nie" Margin="0,0,8,0" Visibility="Collapsed"/>
      <Button x:Name="CfgYesBtn" Style="{StaticResource FfCfgPrimaryBtn}" Content="OK"/>
    </StackPanel>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

    $badge = $win.FindName('CfgIconBadge')
    $titleTb = $win.FindName('CfgTitle')
    $msgTb = $win.FindName('CfgMessage')
    $cancelBtn = $win.FindName('CfgCancelBtn')
    $noBtn = $win.FindName('CfgNoBtn')
    $yesBtn = $win.FindName('CfgYesBtn')

    $win.Title = $Title
    $titleTb.Text = $Title
    $msgTb.Text = $Message

    $iconSpec = switch ($Tone) {
        'Warning'  { @{ name = 'shield';   bg = '#FFF7E6'; bd = '#F2D19B'; fg = '#8A5000' } }
        'Danger'   { @{ name = 'trash';    bg = '#FDEEEE'; bd = '#F4C4C4'; fg = '#B4232A' } }
        'Question' { @{ name = 'sparkles'; bg = '#EFEBFC'; bd = '#CFC3F7'; fg = '#5127BB' } }
        default    { @{ name = 'shield';   bg = '#EFEBFC'; bd = '#CFC3F7'; fg = '#5127BB' } }
    }
    $badge.Background = New-FfWpfBrush $iconSpec.bg
    $badge.BorderBrush = New-FfWpfBrush $iconSpec.bd
    $badge.Child = New-FfWpfIconPath -Name $iconSpec.name -Size 15 -BrushHex $iconSpec.fg

    $dlgState = [pscustomobject]@{ Result = $(if ($Buttons -eq 'Ok') { 'OK' } else { 'Cancel' }) }
    if ($Buttons -eq 'Ok') {
        Set-FfWpfBtnIconText -Button $yesBtn -IconName 'check' -Text $OkLabel -IconHex '#FFFFFF' -IconSize 12
        $yesBtn.Add_Click({ $dlgState.Result = 'OK'; $win.Close() }.GetNewClosure())
    } else {
        if ($Tone -eq 'Danger') {
            $dangerStyle = $win.TryFindResource('FfCfgDangerBtn')
            if ($null -ne $dangerStyle) { $yesBtn.Style = $dangerStyle }
        }
        Set-FfWpfBtnIconText -Button $yesBtn -IconName $(if ($Tone -eq 'Danger') { 'trash' } else { 'check' }) -Text $YesLabel -IconHex $(if ($Tone -eq 'Danger') { '#B4232A' } else { '#FFFFFF' }) -IconSize 12
        $noBtn.Visibility = [System.Windows.Visibility]::Visible
        $noBtn.Content = $NoLabel
        $yesBtn.Add_Click({ $dlgState.Result = 'Yes'; $win.Close() }.GetNewClosure())
        $noBtn.Add_Click({ $dlgState.Result = 'No'; $win.Close() }.GetNewClosure())
        if ($Buttons -eq 'YesNoCancel') {
            $cancelBtn.Visibility = [System.Windows.Visibility]::Visible
            $cancelBtn.Content = $CancelLabel
            $cancelBtn.Add_Click({ $dlgState.Result = 'Cancel'; $win.Close() }.GetNewClosure())
        }
    }
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            $dlgState.Result = if ($Buttons -eq 'Ok') { 'OK' } elseif ($Buttons -eq 'YesNo') { 'No' } else { 'Cancel' }
            $win.Close()
            $_.Handled = $true
        }
    }.GetNewClosure())

    [void]$win.ShowDialog()
    return $dlgState.Result
}

function global:New-FfWpfWrapUpWindow {
    param(
        [string]$Title = 'Podsumowanie spotkania',
        [string]$SummaryMarkdown = '',
        [string]$ActionItemsMarkdown = '',
        [string]$EmailDraftMarkdown = '',
        [string]$NotionBodyMarkdown = '',
        [string]$NotionClient = '',
        [object[]]$NotionSources = @(),
        [object]$MemoryStats = $null,
        [bool]$InitialUseNotion = $false,
        [string]$InitialModel = '',
        [scriptblock]$OnCopyText = $null,
        [scriptblock]$OnSaveToNotion = $null,
        [scriptblock]$OnRegenerate = $null,
        [scriptblock]$OnOpenNotionUrl = $null,
        [scriptblock]$OnOpenProductivity = $null,
        [scriptblock]$OnSendToCoach = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Podsumowanie spotkania"
        Width="820"
        Height="680"
        MinWidth="600"
        MinHeight="480"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfWuBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="12,7"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="12.5"/>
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
                <Setter TargetName="bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfWuPrimaryBtn" BasedOn="{StaticResource FfWuBtn}" TargetType="Button">
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="Foreground" Value="#FFFFFF"/>
    </Style>
    __FF_WU_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <Grid Grid.Row="0" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <StackPanel Grid.Column="0">
        <TextBlock x:Name="WuTitleText" Text="Podsumowanie spotkania" Foreground="#1D2032" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="WuMetaText" Text="" Foreground="#545970" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
      </StackPanel>
      <Border x:Name="WuCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#EEF8F1" BorderBrush="#B7E0C4" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="WuCopiedText" Text="Skopiowano" Foreground="#0F766E" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <StackPanel Grid.Row="1" Orientation="Horizontal" Margin="0,0,0,8">
      <Button x:Name="WuTabSummaryBtn" Style="{StaticResource FfWuPrimaryBtn}" Content="Podsumowanie (MoM)"/>
      <Button x:Name="WuTabActionsBtn" Style="{StaticResource FfWuBtn}" Content="Action Items"/>
      <Button x:Name="WuTabEmailBtn" Style="{StaticResource FfWuBtn}" Content="Szkic maila" Margin="0"/>
    </StackPanel>
    <Border x:Name="WuRefineBar" Grid.Row="2" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="9" Padding="9,7" Margin="0,0,0,10">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Grid Grid.Column="0" Margin="0,0,8,0">
          <TextBox x:Name="WuRefineBox" Background="#F7F8FB" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,5" FontSize="12" VerticalContentAlignment="Center"/>
          <TextBlock x:Name="WuRefinePh" Text="Korekta / np. przetlumacz na EN, skroc maila..." Foreground="#61677B" FontSize="11.5" Margin="10,0,8,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
        </Grid>
        <ComboBox x:Name="WuModelCombo" Grid.Column="1" Width="138" Margin="0,0,8,0" VerticalAlignment="Center" ToolTip="Model do przeliczenia">
          <ComboBoxItem Content="Domyslny" Tag=""/>
          <ComboBoxItem Content="gpt-5.4-mini" Tag="gpt-5.4-mini"/>
          <ComboBoxItem Content="gpt-5.4 (glebszy)" Tag="gpt-5.4"/>
          <ComboBoxItem Content="gpt-5.4-nano" Tag="gpt-5.4-nano"/>
          <ComboBoxItem Content="gpt-4.1" Tag="gpt-4.1"/>
        </ComboBox>
        <CheckBox x:Name="WuNotionChk" Grid.Column="2" Content="+ Notion" Foreground="#5127BB" VerticalAlignment="Center" Margin="0,0,8,0"/>
        <Button x:Name="WuRefineBtn" Grid.Column="3" Style="{StaticResource FfWuPrimaryBtn}" Content="Przelicz" Padding="11,5" FontSize="12" Margin="0,0,6,0"/>
        <Button x:Name="WuQuickEnBtn" Grid.Column="4" Style="{StaticResource FfWuBtn}" Content="EN" Padding="9,5" FontSize="11.5" Margin="0,0,6,0"/>
        <Button x:Name="WuQuickShortBtn" Grid.Column="5" Style="{StaticResource FfWuBtn}" Content="Krocej" Padding="9,5" FontSize="11.5" Margin="0"/>
      </Grid>
    </Border>
    <Grid Grid.Row="3">
      <Border x:Name="WuPreviewBorder" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="18,14">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="WuBodyPanel" Margin="0,0,4,0"/>
        </ScrollViewer>
      </Border>
      <TextBox x:Name="WuEditBox"
               Visibility="Collapsed"
               AcceptsReturn="True"
               TextWrapping="Wrap"
               VerticalScrollBarVisibility="Auto"
               Background="#FFFFFF"
               Foreground="#1D2032"
               CaretBrush="#1D2032"
               BorderBrush="#CFC3F7"
               BorderThickness="1"
               Padding="14"
               FontFamily="Consolas, Segoe UI"
               FontSize="13"/>
    </Grid>
    <Grid Grid.Row="4" Margin="0,12,0,0">
      <WrapPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="WuCopyTabBtn" Style="{StaticResource FfWuPrimaryBtn}" Content="Kopiuj zakladke" Margin="0,0,8,4"/>
        <Button x:Name="WuCopyAllBtn" Style="{StaticResource FfWuBtn}" Content="Kopiuj raport MD" Margin="0,0,8,4"/>
        <Button x:Name="WuEditToggleBtn" Style="{StaticResource FfWuBtn}" Content="Edytuj" Margin="0,0,8,4"/>
        <Button x:Name="WuSaveNotionBtn" Style="{StaticResource FfWuBtn}" Background="#ECF8F6" BorderBrush="#A7DCD5" Foreground="#0F766E" Content="Zapisz do Notion" Margin="0,0,8,4"/>
        <Button x:Name="WuOpenNotionBtn" Style="{StaticResource FfWuBtn}" Background="#EFF5FF" BorderBrush="#BFD3F7" Foreground="#1D4ED8" Content="Otworz w Notion" Margin="0,0,8,4" Visibility="Collapsed"/>
        <Button x:Name="WuProductivityBtn" Style="{StaticResource FfWuBtn}" Background="#EFEBFC" BorderBrush="#6036D4" Foreground="#1D2032" Content="Produktywno&#x015B;&#x0107;" Margin="0,0,8,4"/>
        <Button x:Name="WuCoachBtn" Style="{StaticResource FfWuBtn}" Background="#EFEBFC" BorderBrush="#5127BB" Foreground="#5127BB" Content="Ocen w Coachu" Margin="0,0,8,4"/>
      </WrapPanel>
      <Button x:Name="WuCloseBtn" Style="{StaticResource FfWuBtn}" HorizontalAlignment="Right" Margin="0,0,0,4" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_WU_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 540 -MinH 420
    }

    $titleTb = $win.FindName('WuTitleText')
    $metaTb = $win.FindName('WuMetaText')
    $copiedBadge = $win.FindName('WuCopiedBadge')
    $copiedText = $win.FindName('WuCopiedText')
    $tabSumBtn = $win.FindName('WuTabSummaryBtn')
    $tabActBtn = $win.FindName('WuTabActionsBtn')
    $tabMailBtn = $win.FindName('WuTabEmailBtn')
    $refineBar = $win.FindName('WuRefineBar')
    $refineBox = $win.FindName('WuRefineBox')
    $refinePh = $win.FindName('WuRefinePh')
    $modelCombo = $win.FindName('WuModelCombo')
    $notionChk = $win.FindName('WuNotionChk')
    $refineBtn = $win.FindName('WuRefineBtn')
    $quickEnBtn = $win.FindName('WuQuickEnBtn')
    $quickShortBtn = $win.FindName('WuQuickShortBtn')
    $previewBorder = $win.FindName('WuPreviewBorder')
    $bodyPanel = $win.FindName('WuBodyPanel')
    $editBox = $win.FindName('WuEditBox')
    $copyTabBtn = $win.FindName('WuCopyTabBtn')
    $copyAllBtn = $win.FindName('WuCopyAllBtn')
    $editBtn = $win.FindName('WuEditToggleBtn')
    $saveNotionBtn = $win.FindName('WuSaveNotionBtn')
    $openNotionBtn = $win.FindName('WuOpenNotionBtn')
    $prodBtn = $win.FindName('WuProductivityBtn')
    $wuCoachBtn = $win.FindName('WuCoachBtn')
    $closeBtn = $win.FindName('WuCloseBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Podsumowanie spotkania'
    $refinePh.Text = 'Korekta / np. przet' + [char]0x0142 + 'umacz na EN, skr' + [char]0x00F3 + [char]0x0107 + ' maila...'
    if ($null -ne $modelCombo -and $modelCombo.Items.Count -ge 3) {
        $modelCombo.Items[0].Content = 'Domy' + [char]0x015B + 'lny model'
        $modelCombo.Items[2].Content = 'gpt-5.4 (g' + [char]0x0142 + [char]0x0119 + 'bszy)'
        $selIdx = 0
        for ($mi = 0; $mi -lt $modelCombo.Items.Count; $mi++) {
            if ([string]$modelCombo.Items[$mi].Tag -ceq $InitialModel) { $selIdx = $mi; break }
        }
        $modelCombo.SelectedIndex = $selIdx
    }
    if ($null -ne $notionChk) { $notionChk.IsChecked = $InitialUseNotion }
    if ($null -eq $OnRegenerate -and $null -ne $refineBar) { $refineBar.Visibility = [System.Windows.Visibility]::Collapsed }
    if ($null -ne $quickShortBtn) { $quickShortBtn.Content = 'Kr' + [char]0x00F3 + 'cej' }
    if ($null -ne $openNotionBtn) {
        Set-FfWpfBtnIconText -Button $openNotionBtn -IconName 'book' -Text ('Otw' + [char]0x00F3 + 'rz w Notion') -IconHex '#1D4ED8' -IconSize 12
    }

    $copiedText.Text = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $copyTabBtn -IconName 'copy' -Text ('Kopiuj zak' + [char]0x0142 + 'adk' + [char]0x0119) -IconHex '#FFFFFF' -IconSize 12
    Set-FfWpfBtnIconText -Button $copyAllBtn -IconName 'copy' -Text 'Kopiuj raport MD' -IconHex '#5127BB' -IconSize 12
    Set-FfWpfBtnIconText -Button $editBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#5127BB' -IconSize 12
    Set-FfWpfBtnIconText -Button $saveNotionBtn -IconName 'book' -Text 'Zapisz do Notion' -IconHex '#0F766E' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11.5
    if ($null -eq $OnSaveToNotion) { $saveNotionBtn.Visibility = [System.Windows.Visibility]::Collapsed }

    $wuState = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        ActiveTab = 'summary'
        IsEditMode = $false
        Title = ''
        NotionClient = $NotionClient
        SavedNotionUrl = ''
        Tabs = @{
            summary = ''
            actions = ''
            email   = ''
        }
        InitialNotionBody = [string]$NotionBodyMarkdown
        Controls = @{
            TitleText = $titleTb
            MetaText = $metaTb
            BodyPanel = $bodyPanel
            EditBox = $editBox
            TabSummaryBtn = $tabSumBtn
            TabActionsBtn = $tabActBtn
            TabEmailBtn = $tabMailBtn
            RefineBox = $refineBox
            ModelCombo = $modelCombo
            NotionChk = $notionChk
            RefineBtn = $refineBtn
            QuickEnBtn = $quickEnBtn
            QuickShortBtn = $quickShortBtn
            CopyTabBtn = $copyTabBtn
            CopyAllBtn = $copyAllBtn
            EditToggleBtn = $editBtn
            SaveNotionBtn = $saveNotionBtn
            OpenNotionBtn = $openNotionBtn
            CoachBtn = $wuCoachBtn
            CloseBtn = $closeBtn
            CopiedBadge = $copiedBadge
        }
        Show = { $win.Show() }.GetNewClosure()
        Activate = {
            if ($win.WindowState -eq [System.Windows.WindowState]::Minimized) { $win.WindowState = [System.Windows.WindowState]::Normal }
            [void]$win.Activate()
        }.GetNewClosure()
        Close = { try { $win.Close() } catch {} }.GetNewClosure()
        SetWrapUpData = $null
        SetNotionSavedStatus = $null
        UnlockRegenerate = $null
    }

    $primSt = $win.TryFindResource('FfWuPrimaryBtn')
    $secSt = $win.TryFindResource('FfWuBtn')

    $syncCurrentEditToState = {
        if ($wuState.IsEditMode) {
            $wuState.Tabs[$wuState.ActiveTab] = [string]$editBox.Text
        }
    }.GetNewClosure()

    $renderActiveTab = {
        $tKey = $wuState.ActiveTab
        if ($null -ne $primSt -and $null -ne $secSt) {
            $tabSumBtn.Style = if ($tKey -ceq 'summary') { $primSt } else { $secSt }
            $tabActBtn.Style = if ($tKey -ceq 'actions') { $primSt } else { $secSt }
            $tabMailBtn.Style = if ($tKey -ceq 'email') { $primSt } else { $secSt }
        }
        $curText = [string]$wuState.Tabs[$tKey]
        if ($wuState.IsEditMode) {
            $editBox.Text = $curText
            $previewBorder.Visibility = [System.Windows.Visibility]::Collapsed
            $editBox.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editBtn -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd') -IconHex '#5127BB' -IconSize 12
        } else {
            $editBox.Visibility = [System.Windows.Visibility]::Collapsed
            $previewBorder.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#5127BB' -IconSize 12
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $curText -FullDocument -Light
        }
    }.GetNewClosure()

    $applyDataImpl = {
        param(
            [string]$nextTitle,
            [string]$nextSummary,
            [string]$nextActions,
            [string]$nextEmail,
            [string]$nextNotionBody,
            [string]$nextClient,
            $nextStats,
            [string]$nextModelId = ''
        )
        $cleanTitle = if ($nextTitle) { $nextTitle } else { 'Podsumowanie spotkania' }
        $wuState.Title = $cleanTitle
        $wuState.NotionClient = $nextClient
        $wuState.IsEditMode = $false
        $titleTb.Text = $cleanTitle
        $metaParts = @('Tryb ko' + [char]0x0144 + 'cowy spotkania')
        if ($null -ne $nextStats -and $null -ne $nextStats.PSObject.Properties['utteranceCount']) {
            $metaParts += ('Pami' + [char]0x0119 + [char]0x0107 + ': ' + [string]$nextStats.utteranceCount + ' linii')
        }
        if ($nextClient) { $metaParts += ('Klient: ' + $nextClient) }
        if ($nextModelId) { $metaParts += ('Model: ' + $nextModelId) }
        $metaTb.Text = ($metaParts -join '  |  ')
        $wuState.Tabs['summary'] = [string]$nextSummary
        $wuState.Tabs['actions'] = if ($nextActions) { [string]$nextActions } else { '- Brak wyodr' + [char]0x0119 + 'bnionych zada' + [char]0x0144 + '.' }
        $wuState.Tabs['email'] = if ($nextEmail) { [string]$nextEmail } else { 'Temat: ' + $cleanTitle + "`n`n" + [string]$nextSummary }
        $wuState.InitialNotionBody = [string]$nextNotionBody
        if ($null -ne $refineBtn) { $refineBtn.IsEnabled = $true }
        if ($null -ne $quickEnBtn) { $quickEnBtn.IsEnabled = $true }
        if ($null -ne $quickShortBtn) { $quickShortBtn.IsEnabled = $true }
        & $renderActiveTab
    }.GetNewClosure()

    $wuState.SetWrapUpData = {
        param($payload)
        if ($null -eq $payload -or $wuState.IsDisposed) { return }
        $pTitle = if ($payload.PSObject.Properties['title'] -and $payload.title) { [string]$payload.title } else { 'Podsumowanie spotkania' }
        $pSum = if ($payload.PSObject.Properties['summaryMarkdown']) { [string]$payload.summaryMarkdown } else { '' }
        $pAct = if ($payload.PSObject.Properties['actionItemsMarkdown']) { [string]$payload.actionItemsMarkdown } else { '' }
        $pMail = if ($payload.PSObject.Properties['emailDraftMarkdown']) { [string]$payload.emailDraftMarkdown } else { '' }
        $pNb = if ($payload.PSObject.Properties['notionBodyMarkdown']) { [string]$payload.notionBodyMarkdown } else { $pSum }
        $pCl = if ($payload.PSObject.Properties['notionClient'] -and $payload.notionClient) { [string]$payload.notionClient } else { '' }
        $pSt = if ($payload.PSObject.Properties['stats']) { $payload.stats } else { $null }
        $pMod = if ($payload.PSObject.Properties['modelId'] -and $payload.modelId) { [string]$payload.modelId } else { '' }
        & $applyDataImpl $pTitle $pSum $pAct $pMail $pNb $pCl $pSt $pMod
    }.GetNewClosure()

    $wuState.UnlockRegenerate = {
        if ($wuState.IsDisposed) { return }
        if ($null -ne $refineBtn) { $refineBtn.IsEnabled = $true }
        if ($null -ne $quickEnBtn) { $quickEnBtn.IsEnabled = $true }
        if ($null -ne $quickShortBtn) { $quickShortBtn.IsEnabled = $true }
    }.GetNewClosure()

    $wuState.SetNotionSavedStatus = {
        param([string]$msg, [string]$url = '')
        if ($wuState.IsDisposed) { return }
        if ($null -ne $copiedText) { $copiedText.Text = if ($msg) { $msg } else { 'Zapisano w Notion ' + [char]0x2713 } }
        if ($null -ne $copiedBadge) { $copiedBadge.Visibility = [System.Windows.Visibility]::Visible }
        $wuState.SavedNotionUrl = $url
        if ($null -ne $openNotionBtn) {
            $openNotionBtn.Visibility = if ($url -match '^https://') { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
    }.GetNewClosure()

    $switchTab = {
        param([string]$nextTab)
        & $syncCurrentEditToState
        $wuState.ActiveTab = $nextTab
        & $renderActiveTab
    }.GetNewClosure()

    $triggerRegen = {
        param([string]$overrideInstr = $null)
        if (-not $OnRegenerate) { return }
        $instrVal = if ($null -ne $overrideInstr) { $overrideInstr } elseif ($null -ne $refineBox) { ([string]$refineBox.Text).Trim() } else { '' }
        $selModel = if ($null -ne $modelCombo -and $null -ne $modelCombo.SelectedItem) { [string]$modelCombo.SelectedItem.Tag } else { '' }
        $useNot = ($null -ne $notionChk -and $notionChk.IsChecked -eq $true)
        if ($null -ne $refineBtn) { $refineBtn.IsEnabled = $false }
        if ($null -ne $quickEnBtn) { $quickEnBtn.IsEnabled = $false }
        if ($null -ne $quickShortBtn) { $quickShortBtn.IsEnabled = $false }
        try {
            & $OnRegenerate $instrVal $useNot $selModel
        } catch {
            if ($null -ne $refineBtn) { $refineBtn.IsEnabled = $true }
            if ($null -ne $quickEnBtn) { $quickEnBtn.IsEnabled = $true }
            if ($null -ne $quickShortBtn) { $quickShortBtn.IsEnabled = $true }
        }
    }.GetNewClosure()

    if ($null -ne $refineBox) {
        $refineBox.Add_TextChanged({
            if ($null -ne $refinePh) {
                $refinePh.Visibility = if ([string]::IsNullOrEmpty($refineBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            }
        }.GetNewClosure())
        $refineBox.Add_KeyDown({
            if ($_.Key -eq [System.Windows.Input.Key]::Return) {
                & $triggerRegen $null
                $_.Handled = $true
            }
        }.GetNewClosure())
    }
    if ($null -ne $refineBtn) { $refineBtn.Add_Click({ & $triggerRegen $null }.GetNewClosure()) }
    if ($null -ne $quickEnBtn) { $quickEnBtn.Add_Click({ & $triggerRegen 'Przetlumacz cale podsumowanie, Action Items i szkic maila na jezyk angielski (English).' }.GetNewClosure()) }
    if ($null -ne $quickShortBtn) { $quickShortBtn.Add_Click({ & $triggerRegen 'Skroc podsumowanie i szkic maila do najbardziej zwiezlej formy (maks. 4-5 zdan).' }.GetNewClosure()) }

    $tabSumBtn.Add_Click({ & $switchTab 'summary' }.GetNewClosure())
    $tabActBtn.Add_Click({ & $switchTab 'actions' }.GetNewClosure())
    $tabMailBtn.Add_Click({ & $switchTab 'email' }.GetNewClosure())

    $editBtn.Add_Click({
        & $syncCurrentEditToState
        $wuState.IsEditMode = -not $wuState.IsEditMode
        & $renderActiveTab
        if ($wuState.IsEditMode) { [void]$editBox.Focus() }
    }.GetNewClosure())

    $copyTabBtn.Add_Click({
        & $syncCurrentEditToState
        $raw = [string]$wuState.Tabs[$wuState.ActiveTab]
        $plain = if ($wuState.ActiveTab -ceq 'email') { $raw } else { ConvertTo-FfPlainText -Markdown $raw }
        if ($OnCopyText) { & $OnCopyText $plain }
        if ($null -ne $copiedText) { $copiedText.Text = 'Skopiowano ' + [char]0x2713 }
        $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure())

    $copyAllBtn.Add_Click({
        & $syncCurrentEditToState
        $fullMd = @(
            ('# ' + $wuState.Title)
            ''
            '## Podsumowanie'
            [string]$wuState.Tabs['summary']
            ''
            '## Action Items'
            [string]$wuState.Tabs['actions']
            ''
            '## Szkic maila follow-up'
            [string]$wuState.Tabs['email']
        ) -join "`n"
        if ($OnCopyText) { & $OnCopyText $fullMd }
        if ($null -ne $copiedText) { $copiedText.Text = 'Skopiowano ' + [char]0x2713 }
        $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure())

    $saveNotionBtn.Add_Click({
        & $syncCurrentEditToState
        if ($OnSaveToNotion) {
            $notionDoc = @(
                ('## Podsumowanie'),
                [string]$wuState.Tabs['summary'],
                '',
                ('### Action Items'),
                [string]$wuState.Tabs['actions']
            ) -join "`n"
            & $OnSaveToNotion $wuState.Title $notionDoc $wuState.NotionClient
        }
    }.GetNewClosure())

    if ($null -ne $openNotionBtn) {
        $openNotionBtn.Add_Click({
            if ($wuState.SavedNotionUrl -and $OnOpenNotionUrl) {
                & $OnOpenNotionUrl ([string]$wuState.SavedNotionUrl)
            }
        }.GetNewClosure())
    }
    if ($null -ne $prodBtn) {
        if ($null -eq $OnOpenProductivity) {
            $prodBtn.Visibility = [System.Windows.Visibility]::Collapsed
        } else {
            Set-FfWpfBtnIconText -Button $prodBtn -IconName 'sliders' -Text ('Produktywno' + [char]0x015B + [char]0x0107) -IconHex '#5127BB' -IconSize 12
            $prodBtn.Add_Click({ & $OnOpenProductivity }.GetNewClosure())
        }
    }
    if ($null -ne $wuCoachBtn) {
        if ($null -eq $OnSendToCoach) {
            $wuCoachBtn.Visibility = [System.Windows.Visibility]::Collapsed
        } else {
            Set-FfWpfBtnIconText -Button $wuCoachBtn -IconName 'sparkles' -Text ('Oce' + [char]0x0144 + ' w Coachu') -IconHex '#5127BB' -IconSize 12
            $wuCoachBtn.Add_Click({ & $OnSendToCoach $wuState.Title $wuState.NotionClient }.GetNewClosure())
        }
    }

    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_Closed({ $wuState.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true }
    }.GetNewClosure())

    & $applyDataImpl $Title $SummaryMarkdown $ActionItemsMarkdown $EmailDraftMarkdown $NotionBodyMarkdown $NotionClient $MemoryStats $InitialModel
    return $wuState
}

function global:Show-FfWpfNotionWritePreviewDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialTitle = '',
        [string]$InitialContent = '',
        [string]$InitialClient = '',
        $SourcesConfig = $null,
        [scriptblock]$OnSaveWriteTarget = $null,
        [scriptblock]$OnInspectTarget = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Podglad zapisu do Notion"
        Width="720"
        Height="680"
        MinWidth="540"
        MinHeight="500"
        WindowStartupLocation="CenterOwner"
        ShowInTaskbar="False"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfNwBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="13,7"/>
      <Setter Property="FontSize" Value="12.5"/>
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
                <Setter TargetName="bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfNwPrimaryBtn" BasedOn="{StaticResource FfNwBtn}" TargetType="Button">
      <Setter Property="Background" Value="#A7DCD5"/>
      <Setter Property="BorderBrush" Value="#0F766E"/>
      <Setter Property="Foreground" Value="#FFFFFF"/>
    </Style>
    __FF_NW_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Margin="0,0,0,12">
      <TextBlock x:Name="NwHeaderTitle" Text="Podglad zapisu do Notion" Foreground="#1D2032" FontSize="16" FontWeight="SemiBold"/>
      <TextBlock x:Name="NwHeaderSub" Text="Zapis nastapi dopiero po kliknieciu Zatwierdz i zapisz." Foreground="#61677B" FontSize="12" Margin="0,2,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="12" Margin="0,0,0,10">
      <StackPanel>
        <TextBlock Text="Miejsce docelowe w Notion:" Foreground="#5127BB" FontSize="11.5" FontWeight="SemiBold" Margin="0,0,0,5"/>
        <ComboBox x:Name="NwTargetCombo" Margin="0,0,0,8"/>
        <Grid Margin="0,0,0,6">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="120"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBox x:Name="NwTargetIdBox" Grid.Column="0" Background="#F7F8FB" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="7,5" Margin="0,0,8,0" ToolTip="URL lub ID bazy/strony Notion"/>
          <ComboBox x:Name="NwKindCombo" Grid.Column="1" Margin="0,0,8,0">
            <ComboBoxItem Content="database"/>
            <ComboBoxItem Content="page"/>
            <ComboBoxItem Content="data_source"/>
          </ComboBox>
          <Button x:Name="NwInspectBtn" Grid.Column="2" Style="{StaticResource FfNwBtn}" Content="Sprawdz kolumny" Padding="10,5" FontSize="11.5"/>
        </Grid>
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="NwModeHint" Grid.Column="0" Text="" Foreground="#61677B" FontSize="11.5" VerticalAlignment="Center" TextWrapping="Wrap"/>
          <CheckBox x:Name="NwRememberChk" Grid.Column="1" Content="Zapamietaj jako domyslny cel" Foreground="#32344C" FontSize="11.5" VerticalAlignment="Center"/>
        </Grid>
        <Border x:Name="NwSchemaBorder" Background="#F7F8FB" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="7" Padding="8,6" Margin="0,8,0,0" Visibility="Collapsed">
          <TextBlock x:Name="NwSchemaText" Text="" Foreground="#0F766E" FontSize="11.5" TextWrapping="Wrap"/>
        </Border>
      </StackPanel>
    </Border>
    <Grid Grid.Row="2" Margin="0,0,0,8">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="2*"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="110"/>
      </Grid.ColumnDefinitions>
      <TextBox x:Name="NwTitleBox" Grid.Column="0" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Tytul wpisu / naglowka"/>
      <TextBox x:Name="NwClientBox" Grid.Column="1" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Klient (opcjonalnie)"/>
      <TextBox x:Name="NwDateBox" Grid.Column="2" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" ToolTip="Data (RRRR-MM-DD)"/>
    </Grid>
    <Grid x:Name="NwExtraGrid" Grid.Row="3" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="150"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <TextBox x:Name="NwProjectBox" Grid.Column="0" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Projekt / Obszar (opcjonalnie)"/>
      <ComboBox x:Name="NwStatusCombo" Grid.Column="1" IsEditable="True" Margin="0,0,8,0" ToolTip="Status wpisu w bazie Notion (opcjonalnie)"/>
      <TextBox x:Name="NwTagsBox" Grid.Column="2" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" ToolTip="Tagi oddzielone przecinkiem (opcjonalnie)"/>
    </Grid>
    <Grid Grid.Row="4" Margin="0,0,0,12">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>
      <TextBlock x:Name="NwBodyHdr" Grid.Row="0" Text="Dok&#x0142;adna tre&#x015B;&#x0107; do wys&#x0142;ania (mo&#x017C;esz jeszcze poprawi&#x0107;):" Foreground="#545970" FontSize="11.5" Margin="0,0,0,5"/>
      <TextBox x:Name="NwBodyBox" Grid.Row="1" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="#F7F8FB" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="10,8" FontFamily="Consolas, Segoe UI" FontSize="12.5"/>
    </Grid>
    <Grid Grid.Row="5">
      <TextBlock x:Name="NwErrText" Text="" Foreground="#B4232A" FontSize="11.5" VerticalAlignment="Center" HorizontalAlignment="Left" TextWrapping="Wrap" MaxWidth="340"/>
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
        <Button x:Name="NwCancelBtn" Style="{StaticResource FfNwBtn}" Content="Anuluj" Margin="0,0,8,0"/>
        <Button x:Name="NwConfirmBtn" Style="{StaticResource FfNwPrimaryBtn}" Content="Zatwierdz i zapisz w Notion"/>
      </StackPanel>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_NW_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 480 -MinH 420 -OwnerWindow $OwnerForm
    }

    $hdrTitle = $win.FindName('NwHeaderTitle')
    $hdrSub = $win.FindName('NwHeaderSub')
    $targetCombo = $win.FindName('NwTargetCombo')
    $idBox = $win.FindName('NwTargetIdBox')
    $kindCombo = $win.FindName('NwKindCombo')
    $inspectBtn = $win.FindName('NwInspectBtn')
    $modeHint = $win.FindName('NwModeHint')
    $rememberChk = $win.FindName('NwRememberChk')
    $schemaBorder = $win.FindName('NwSchemaBorder')
    $schemaText = $win.FindName('NwSchemaText')
    $titleBox = $win.FindName('NwTitleBox')
    $clientBox = $win.FindName('NwClientBox')
    $dateBox = $win.FindName('NwDateBox')
    $extraGrid = $win.FindName('NwExtraGrid')
    $projectBox = $win.FindName('NwProjectBox')
    $statusCombo = $win.FindName('NwStatusCombo')
    $tagsBox = $win.FindName('NwTagsBox')
    $bodyHdr = $win.FindName('NwBodyHdr')
    $bodyBox = $win.FindName('NwBodyBox')
    $errText = $win.FindName('NwErrText')
    $cancelBtn = $win.FindName('NwCancelBtn')
    $confirmBtn = $win.FindName('NwConfirmBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Podgl' + [char]0x0105 + 'd zapisu do Notion'
    $hdrTitle.Text = 'Podgl' + [char]0x0105 + 'd zapisu do Notion (tylko na Twoje ' + [char]0x017C + [char]0x0105 + 'danie)'
    $hdrSub.Text = 'Nic nie zostanie zapisane w Notion, dop' + [char]0x00F3 + 'ki nie klikniesz Zatwierd' + [char]0x017A + ' i zapisz.'
    $rememberChk.Content = 'Zapami' + [char]0x0119 + 'taj jako domy' + [char]0x015B + 'lny cel zapisu'
    $bodyHdr.Text = 'Dok' + [char]0x0142 + 'adna tre' + [char]0x015B + [char]0x0107 + ' do wys' + [char]0x0142 + 'ania (mo' + [char]0x017C + 'esz j' + [char]0x0105 + ' poprawi' + [char]0x0107 + '):'
    if ($null -ne $inspectBtn) {
        Set-FfWpfBtnIconText -Button $inspectBtn -IconName 'refresh' -Text ('Sprawd' + [char]0x017A + ' kolumny') -IconHex '#5127BB' -IconSize 11.5
        if ($null -eq $OnInspectTarget) { $inspectBtn.Visibility = [System.Windows.Visibility]::Collapsed }
    }
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#545970' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $confirmBtn -IconName 'check' -Text ('Zatwierd' + [char]0x017A + ' i zapisz w Notion') -IconHex '#FFFFFF' -IconSize 12

    $titleBox.Text = if ($InitialTitle) { $InitialTitle } else { 'Podsumowanie spotkania' }
    $clientBox.Text = $InitialClient
    $dateBox.Text = [DateTime]::Now.ToString('yyyy-MM-dd')
    $bodyBox.Text = $InitialContent

    $presetTargets = New-Object Collections.ArrayList
    if ($null -ne $SourcesConfig) {
        if ($null -ne $SourcesConfig.PSObject.Properties['writeTarget'] -and $null -ne $SourcesConfig.writeTarget -and $SourcesConfig.writeTarget.id) {
            [void]$presetTargets.Add([pscustomobject]@{
                id = [string]$SourcesConfig.writeTarget.id
                kind = [string]$SourcesConfig.writeTarget.kind
                label = $(if ($SourcesConfig.writeTarget.label) { [string]$SourcesConfig.writeTarget.label } else { 'Domyslny cel' })
                display = ('[Domy' + [char]0x015B + 'lny] ' + $(if ($SourcesConfig.writeTarget.label) { [string]$SourcesConfig.writeTarget.label } else { [string]$SourcesConfig.writeTarget.id }) + ' (' + [string]$SourcesConfig.writeTarget.kind + ')')
            })
        }
        if ($null -ne $SourcesConfig.PSObject.Properties['sources'] -and $null -ne $SourcesConfig.sources) {
            foreach ($src in @($SourcesConfig.sources)) {
                if ($null -eq $src -or -not $src.id) { continue }
                $dup = $false
                foreach ($p in $presetTargets) { if ($p.id -eq [string]$src.id) { $dup = $true; break } }
                if ($dup) { continue }
                [void]$presetTargets.Add([pscustomobject]@{
                    id = [string]$src.id
                    kind = $(if ($src.kind) { [string]$src.kind } else { 'page' })
                    label = [string]$src.label
                    display = ('[' + [string]$src.kind + '] ' + [string]$src.label)
                })
            }
        }
    }
    foreach ($pt in $presetTargets) { [void]$targetCombo.Items.Add([string]$pt.display) }
    [void]$targetCombo.Items.Add(('W' + [char]0x0142 + 'asny URL / ID strony lub bazy Notion...'))

    $extractId = {
        param([string]$rawVal)
        if ([string]::IsNullOrWhiteSpace($rawVal)) { return '' }
        $cand = $rawVal.Trim()
        if ($cand -match '([a-fA-F0-9]{32}|[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})(?:[?#].*)?$') {
            $cand = $Matches[1]
        }
        $hex = ($cand -replace '-', '').ToLowerInvariant()
        if ($hex -notmatch '^[a-f0-9]{32}$') { return '' }
        return ($hex.Substring(0,8) + '-' + $hex.Substring(8,4) + '-' + $hex.Substring(12,4) + '-' + $hex.Substring(16,4) + '-' + $hex.Substring(20))
    }

    $syncHintAndValid = {
        $cid = & $extractId $idBox.Text
        $kStr = if ($kindCombo.SelectedIndex -ge 0) { [string]$kindCombo.SelectedItem.Content } else { 'database' }
        $modeHint.Text = if ($kStr -ceq 'page') {
            'Tryb: dopisze now' + [char]0x0105 + ' sekcj' + [char]0x0119 + ' na ko' + [char]0x0144 + 'cu wybranej strony.'
        } else {
            'Tryb: utworzy nowy wpis (stron' + [char]0x0119 + ') w wybranej bazie.'
        }
        if ($null -ne $extraGrid) {
            $extraGrid.Visibility = if ($kStr -ceq 'page') { [System.Windows.Visibility]::Collapsed } else { [System.Windows.Visibility]::Visible }
        }
        if ($null -ne $inspectBtn) {
            $inspectBtn.IsEnabled = (-not [string]::IsNullOrWhiteSpace($cid))
        }
        $hasBody = -not [string]::IsNullOrWhiteSpace($bodyBox.Text)
        $hasTitle = -not [string]::IsNullOrWhiteSpace($titleBox.Text)
        $confirmBtn.IsEnabled = (-not [string]::IsNullOrWhiteSpace($cid)) -and $hasBody -and $hasTitle
        $errText.Text = if (-not $cid) {
            'Wklej poprawny link lub 32-znakowe ID strony/bazy Notion.'
        } elseif (-not $hasTitle -or -not $hasBody) {
            'Tytu' + [char]0x0142 + ' i tre' + [char]0x015B + [char]0x0107 + ' nie mog' + [char]0x0105 + ' by' + [char]0x0107 + ' puste.'
        } else { '' }
    }.GetNewClosure()

    $applySchemaInspection = {
        $cid = & $extractId $idBox.Text
        if (-not $cid -or -not $OnInspectTarget) { return }
        $kStr = if ($kindCombo.SelectedIndex -ge 0) { [string]$kindCombo.SelectedItem.Content } else { 'database' }
        if ($null -ne $schemaBorder -and $null -ne $schemaText) {
            $schemaText.Text = 'Sprawdzam schemat celu Notion...'
            $schemaText.Foreground = New-FfWpfBrush '#5127BB'
            $schemaBorder.Visibility = [System.Windows.Visibility]::Visible
        }
        try {
            $insRes = & $OnInspectTarget ([pscustomobject]@{ id = $cid; kind = $kStr; label = '' })
            if ($null -eq $insRes -or $insRes.ok -ne $true) {
                $failCode = if ($null -ne $insRes -and $insRes.PSObject.Properties['code']) { [string]$insRes.code } else { 'inspection_unavailable' }
                if ($null -ne $schemaText) {
                    $schemaText.Text = 'Nie uda' + [char]0x0142 + 'o si' + [char]0x0119 + ' pobra' + [char]0x0107 + ' kolumn (' + $failCode + ').'
                    $schemaText.Foreground = New-FfWpfBrush '#8A5000'
                }
                return
            }
            if ($insRes.PSObject.Properties['appendMode'] -and $insRes.appendMode -eq $true) {
                if ($null -ne $schemaText) {
                    $schemaText.Text = 'Strona docelowa: ' + [string]$insRes.title + ' (dopisanie blok' + [char]0x00F3 + 'w na ko' + [char]0x0144 + 'cu strony).'
                    $schemaText.Foreground = New-FfWpfBrush '#15803D'
                }
                return
            }
            $fList = @($insRes.fields | Where-Object { $null -ne $_ })
            $mappedNames = New-Object Collections.Generic.List[string]
            if ($null -ne $statusCombo) { $statusCombo.Items.Clear() }
            foreach ($f in $fList) {
                $r = [string]$f.role
                $lbl = [string]$f.name + ' (' + [string]$f.type + ')'
                if ($r -cne 'other') { $lbl += ' -> [' + $r + ']' }
                [void]$mappedNames.Add($lbl)
                if ($r -ceq 'status' -and $null -ne $statusCombo -and $null -ne $f.options) {
                    foreach ($opt in @($f.options)) { [void]$statusCombo.Items.Add([string]$opt) }
                }
            }
            if ($null -ne $schemaText) {
                $schemaText.Text = if ($mappedNames.Count -gt 0) {
                    'Rozpoznane pola (' + [string]$insRes.title + '): ' + ($mappedNames -join ', ')
                } else {
                    'Baza: ' + [string]$insRes.title + ' (brak dodatkowych kolumn).'
                }
                $schemaText.Foreground = New-FfWpfBrush '#0F766E'
            }
        } catch {
            if ($null -ne $schemaText) {
                $schemaText.Text = 'B' + [char]0x0142 + [char]0x0105 + 'd odczytu kolumn: ' + [string]$_.Exception.Message
                $schemaText.Foreground = New-FfWpfBrush '#B4232A'
            }
        }
    }.GetNewClosure()

    $targetCombo.Add_SelectionChanged({
        $idx = $targetCombo.SelectedIndex
        if ($idx -ge 0 -and $idx -lt $presetTargets.Count) {
            $pt = $presetTargets[$idx]
            $idBox.Text = [string]$pt.id
            $kIdx = switch ([string]$pt.kind) { 'page' { 1 } 'data_source' { 2 } default { 0 } }
            $kindCombo.SelectedIndex = $kIdx
        } elseif ($idx -eq $presetTargets.Count) {
            $idBox.Text = ''
            $kindCombo.SelectedIndex = 0
        }
        if ($null -ne $schemaBorder) { $schemaBorder.Visibility = [System.Windows.Visibility]::Collapsed }
        & $syncHintAndValid
    }.GetNewClosure())

    $idBox.Add_TextChanged({ & $syncHintAndValid }.GetNewClosure())
    $titleBox.Add_TextChanged({ & $syncHintAndValid }.GetNewClosure())
    $bodyBox.Add_TextChanged({ & $syncHintAndValid }.GetNewClosure())
    $kindCombo.Add_SelectionChanged({ & $syncHintAndValid }.GetNewClosure())
    if ($null -ne $inspectBtn) { $inspectBtn.Add_Click({ & $applySchemaInspection }.GetNewClosure()) }

    if ($presetTargets.Count -gt 0) {
        $targetCombo.SelectedIndex = 0
    } else {
        $targetCombo.SelectedIndex = 0
        $kindCombo.SelectedIndex = 0
    }
    & $syncHintAndValid

    $resState = [pscustomobject]@{ Result = [pscustomobject]@{ Accepted = $false } }
    $confirmBtn.Add_Click({
        $cid = & $extractId $idBox.Text
        $kStr = if ($kindCombo.SelectedIndex -ge 0) { [string]$kindCombo.SelectedItem.Content } else { 'database' }
        $lbl = if ($targetCombo.SelectedIndex -ge 0 -and $targetCombo.SelectedIndex -lt $presetTargets.Count) {
            [string]$presetTargets[$targetCombo.SelectedIndex].label
        } else { [string]$titleBox.Text.Trim() }
        $targetObj = [pscustomobject]@{ id = $cid; kind = $kStr; label = $lbl }
        if ($rememberChk.IsChecked -eq $true -and $OnSaveWriteTarget) {
            try { & $OnSaveWriteTarget $targetObj } catch {}
        }
        $tagParts = @((([string]$tagsBox.Text) -split '[,;]') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $resState.Result = [pscustomobject]@{
            Accepted = $true
            Target = $targetObj
            Title = ([string]$titleBox.Text).Trim()
            ClientName = ([string]$clientBox.Text).Trim()
            ProjectName = if ($null -ne $projectBox) { ([string]$projectBox.Text).Trim() } else { '' }
            StatusName = if ($null -ne $statusCombo) { ([string]$statusCombo.Text).Trim() } else { '' }
            Tags = $tagParts
            DateIso = ([string]$dateBox.Text).Trim()
            ContentMarkdown = ([string]$bodyBox.Text).Trim()
        }
        $win.Close()
    }.GetNewClosure())
    $cancelBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true }
    }.GetNewClosure())

    [void]$win.ShowDialog()
    return $resState.Result
}

function global:New-FfWpfMemoryTimelineWindow {
    param(
        [object[]]$Lines = @(),
        $Stats = $null,
        [scriptblock]$OnRefreshNow = $null,
        [scriptblock]$OnDeleteLine = $null,
        [scriptblock]$OnResetMemory = $null,
        [scriptblock]$OnRunWrapUp = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Pami&#x0119;&#x0107; spotkania"
        Width="760"
        Height="580"
        MinWidth="560"
        MinHeight="420"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfMemBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="11,6"/>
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
                <Setter TargetName="bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfMemPrimaryBtn" BasedOn="{StaticResource FfMemBtn}" TargetType="Button">
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="Foreground" Value="#FFFFFF"/>
    </Style>
    __FF_MEM_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Margin="0,0,0,10">
      <TextBlock x:Name="MemTitle" Text="O&#x015B; czasu bie&#x017C;&#x0105;cego spotkania (tylko w pami&#x0119;ci)" Foreground="#1D2032" FontSize="16" FontWeight="SemiBold"/>
      <TextBlock x:Name="MemStatsText" Text="" Foreground="#61677B" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <Grid Grid.Row="1" Margin="0,0,0,10">
      <TextBox x:Name="MemSearchBox" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="9,6" FontSize="12.5"/>
      <TextBlock x:Name="MemSearchPh" Text="Filtruj wypowiedzi po frazie lub osobie..." Foreground="#61677B" FontSize="12" Margin="11,0,0,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
    </Grid>
    <ListBox x:Name="MemListBox" Grid.Row="2" Background="#F7F8FB" Foreground="#1D2032" BorderBrush="#E2E3ED" BorderThickness="1" Padding="6" FontSize="12.5" ScrollViewer.HorizontalScrollBarVisibility="Disabled"/>
    <Grid Grid.Row="3" Margin="0,12,0,0">
      <WrapPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="MemRefreshBtn" Style="{StaticResource FfMemBtn}" Content="Od&#x015B;wie&#x017C; teraz"/>
        <Button x:Name="MemDeleteBtn" Style="{StaticResource FfMemBtn}" Content="Usu&#x0144; zaznaczon&#x0105;" IsEnabled="False"/>
        <Button x:Name="MemResetBtn" Style="{StaticResource FfMemBtn}" Content="Resetuj RAM"/>
        <Button x:Name="MemWrapUpBtn" Style="{StaticResource FfMemPrimaryBtn}" Content="Podsumuj spotkanie"/>
      </WrapPanel>
      <Button x:Name="MemCloseBtn" Style="{StaticResource FfMemBtn}" Content="Zamknij" HorizontalAlignment="Right" Margin="0"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_MEM_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 500 -MinH 360
    }

    $titleTb = $win.FindName('MemTitle')
    $statsTb = $win.FindName('MemStatsText')
    $searchBox = $win.FindName('MemSearchBox')
    $searchPh = $win.FindName('MemSearchPh')
    $listBox = $win.FindName('MemListBox')
    $refreshBtn = $win.FindName('MemRefreshBtn')
    $deleteBtn = $win.FindName('MemDeleteBtn')
    $resetBtn = $win.FindName('MemResetBtn')
    $wrapBtn = $win.FindName('MemWrapUpBtn')
    $closeBtn = $win.FindName('MemCloseBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Pami' + [char]0x0119 + [char]0x0107 + ' spotkania (RAM)'
    $titleTb.Text = 'O' + [char]0x015B + ' czasu bie' + [char]0x017C + [char]0x0105 + 'cego spotkania (wy' + [char]0x0142 + [char]0x0105 + 'cznie w RAM)'
    Set-FfWpfBtnIconText -Button $refreshBtn -IconName 'refresh' -Text ('Od' + [char]0x015B + 'wie' + [char]0x017C + ' teraz (0 API)') -IconHex '#5127BB' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $deleteBtn -IconName 'close' -Text ('Usu' + [char]0x0144 + ' zaznaczon' + [char]0x0105) -IconHex '#B4232A' -IconSize 11
    Set-FfWpfBtnIconText -Button $resetBtn -IconName 'undo' -Text 'Resetuj RAM' -IconHex '#5127BB' -IconSize 11
    Set-FfWpfBtnIconText -Button $wrapBtn -IconName 'book' -Text 'Podsumuj spotkanie' -IconHex '#FFFFFF' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#545970' -IconSize 11

    if ($null -eq $OnRefreshNow) { $refreshBtn.Visibility = [System.Windows.Visibility]::Collapsed }
    if ($null -eq $OnRunWrapUp) { $wrapBtn.Visibility = [System.Windows.Visibility]::Collapsed }

    $memState = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        RawLines = @()
        Controls = @{
            StatsText = $statsTb
            SearchBox = $searchBox
            ListBox = $listBox
            RefreshBtn = $refreshBtn
            DeleteBtn = $deleteBtn
            ResetBtn = $resetBtn
            WrapUpBtn = $wrapBtn
            CloseBtn = $closeBtn
        }
        Show = { $win.Show() }.GetNewClosure()
        Activate = {
            if ($win.WindowState -eq [System.Windows.WindowState]::Minimized) { $win.WindowState = [System.Windows.WindowState]::Normal }
            [void]$win.Activate()
        }.GetNewClosure()
        Close = { try { $win.Close() } catch {} }.GetNewClosure()
        UpdateLines = $null
    }

    $renderFiltered = {
        $q = if ($null -ne $searchBox) { ([string]$searchBox.Text).Trim() } else { '' }
        $listBox.Items.Clear()
        foreach ($ln in @($memState.RawLines)) {
            if ($null -eq $ln) { continue }
            $txt = [string]$ln.text
            if ($q -and $txt.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
            $lbItem = New-Object System.Windows.Controls.ListBoxItem
            $lbItem.Tag = [int]$ln.index
            $tb = New-Object System.Windows.Controls.TextBlock
            $tb.Text = ('[' + [string]$ln.index + '] ' + $txt)
            $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $tb.Margin = New-Object System.Windows.Thickness(4, 3, 4, 3)
            $lbItem.Content = $tb
            [void]$listBox.Items.Add($lbItem)
        }
        $deleteBtn.IsEnabled = ($null -ne $listBox.SelectedItem)
    }.GetNewClosure()

    $memState.UpdateLines = {
        param([object[]]$nextLines = @(), $nextStats = $null)
        if ($memState.IsDisposed) { return }
        $memState.RawLines = @($nextLines)
        $cnt = if ($null -ne $nextStats -and $nextStats.PSObject.Properties['utteranceCount']) { [int]$nextStats.utteranceCount } else { $memState.RawLines.Count }
        $ch = if ($null -ne $nextStats -and $nextStats.PSObject.Properties['totalChars']) { [int]$nextStats.totalChars } else { 0 }
        $spList = if ($null -ne $nextStats -and $null -ne $nextStats.PSObject.Properties['speakers'] -and $null -ne $nextStats.speakers) { @($nextStats.speakers) } else { @() }
        $spStr = if ($spList.Count -gt 0) { ' | M' + [char]0x00F3 + 'wcy: ' + ($spList -join ', ') } else { '' }
        $statsTb.Text = 'Wypowiedzi w RAM: ' + [string]$cnt + ' (' + [string]$ch + ' zn.)' + $spStr + ' | Nic nie jest zapisywane na dysk.'
        & $renderFiltered
    }.GetNewClosure()

    $searchBox.Add_TextChanged({
        $searchPh.Visibility = if ([string]::IsNullOrEmpty($searchBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        & $renderFiltered
    }.GetNewClosure())
    $listBox.Add_SelectionChanged({ $deleteBtn.IsEnabled = ($null -ne $listBox.SelectedItem) }.GetNewClosure())
    $refreshBtn.Add_Click({ if ($OnRefreshNow) { & $OnRefreshNow } }.GetNewClosure())
    $deleteBtn.Add_Click({
        $sel = $listBox.SelectedItem
        if ($null -ne $sel -and $null -ne $sel.Tag -and $OnDeleteLine) {
            & $OnDeleteLine ([int]$sel.Tag)
        }
    }.GetNewClosure())
    $resetBtn.Add_Click({ if ($OnResetMemory) { & $OnResetMemory } }.GetNewClosure())
    $wrapBtn.Add_Click({ if ($OnRunWrapUp) { & $OnRunWrapUp } }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_Closed({ $memState.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    & $memState.UpdateLines $Lines $Stats
    return $memState
}

function global:Show-FfWpfClipboardActionDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialText = '',
        [string]$SourceKind = 'clipboard',
        [string]$WindowTitle = '',
        [object[]]$Commands = @()
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Akcja na tekscie ze schowka"
        Width="640"
        Height="520"
        MinWidth="500"
        MinHeight="400"
        WindowStartupLocation="CenterOwner"
        ShowInTaskbar="False"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfCbBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="12,6"/>
      <Setter Property="Margin" Value="0,0,8,6"/>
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
                <Setter TargetName="bd" Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfCbPrimaryBtn" BasedOn="{StaticResource FfCbBtn}" TargetType="Button">
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="Foreground" Value="#FFFFFF"/>
    </Style>
    __FF_CB_STYLES__
  </Window.Resources>
  <Grid Margin="20">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Margin="0,0,0,10">
      <TextBlock x:Name="CbHeader" Text="Przetworz tekst poza spotkaniem" Foreground="#1D2032" FontSize="15.5" FontWeight="SemiBold"/>
      <TextBlock x:Name="CbSourceInfo" Text="" Foreground="#61677B" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <TextBox x:Name="CbTextBox" Grid.Row="1" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="#F7F8FB" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="10,8" FontSize="12.5" Margin="0,0,0,12"/>
    <StackPanel Grid.Row="2" Margin="0,0,0,10">
      <TextBlock x:Name="CbCmdHdr" Text="Wybierz akcje 1 kliknieciem:" Foreground="#5127BB" FontSize="11.5" FontWeight="SemiBold" Margin="0,0,0,6"/>
      <WrapPanel x:Name="CbCommandButtons" Orientation="Horizontal"/>
      <Grid Margin="0,4,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <TextBox x:Name="CbAdHocBox" Grid.Column="0" Background="#FFFFFF" Foreground="#1D2032" CaretBrush="#5127BB" BorderBrush="#DCDDE9" BorderThickness="1" Padding="8,6" Margin="0,0,8,0"/>
        <CheckBox x:Name="CbNotionChk" Grid.Column="1" Content="+ Notion" Foreground="#5127BB" VerticalAlignment="Center" Margin="0,0,8,0"/>
        <Button x:Name="CbSendAdHocBtn" Grid.Column="2" Style="{StaticResource FfCbPrimaryBtn}" Content="Wy&#x015B;lij w&#x0142;asne" Margin="0"/>
      </Grid>
    </StackPanel>
    <Button x:Name="CbCancelBtn" Grid.Row="3" Style="{StaticResource FfCbBtn}" Content="Anuluj" HorizontalAlignment="Right" Margin="0"/>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_CB_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 460 -MinH 360 -OwnerWindow $OwnerForm
    }

    $headerTb = $win.FindName('CbHeader')
    $srcTb = $win.FindName('CbSourceInfo')
    $textBox = $win.FindName('CbTextBox')
    $cmdHdr = $win.FindName('CbCmdHdr')
    $cmdWrap = $win.FindName('CbCommandButtons')
    $adHocBox = $win.FindName('CbAdHocBox')
    $notionChk = $win.FindName('CbNotionChk')
    $sendBtn = $win.FindName('CbSendAdHocBtn')
    $cancelBtn = $win.FindName('CbCancelBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Akcja dla tekstu ze schowka'
    $headerTb.Text = 'Przetw' + [char]0x00F3 + 'rz pobrany tekst poza spotkaniem'
    $kindTxt = if ($SourceKind -ceq 'selection') { 'Zaznaczenie ekranu' } else { 'Schowek systemowy' }
    $srcTb.Text = if ($WindowTitle) { $kindTxt + ' | Okno: ' + $WindowTitle } else { $kindTxt + ' (mo' + [char]0x017C + 'esz przyci' + [char]0x0105 + [char]0x0107 + ' tekst przed wys' + [char]0x0142 + 'aniem)' }
    $cmdHdr.Text = 'Wybierz polecenie 1 klikni' + [char]0x0119 + 'ciem lub wpisz w' + [char]0x0142 + 'asne pytanie:'
    $textBox.Text = $InitialText
    Set-FfWpfBtnIconText -Button $sendBtn -IconName 'send' -Text ('Wy' + [char]0x015B + 'lij w' + [char]0x0142 + 'asne') -IconHex '#FFFFFF' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#545970' -IconSize 11

    $cbRes = [pscustomobject]@{ Result = [pscustomobject]@{ Accepted = $false } }
    $cmdStyle = $win.TryFindResource('FfCbBtn')
    foreach ($cmd in @($Commands)) {
        if ($null -eq $cmd -or -not $cmd.Id) { continue }
        $btn = New-Object System.Windows.Controls.Button
        if ($null -ne $cmdStyle) { $btn.Style = $cmdStyle }
        $btn.Content = [string]$cmd.Name
        $btn.Tag = [string]$cmd.Id
        $btn.Add_Click({
            param($s, $e)
            $null = $e
            $txt = ([string]$textBox.Text).Trim()
            if (-not $txt) { return }
            $cbRes.Result = [pscustomobject]@{
                Accepted = $true
                CommandId = [string]$s.Tag
                AdHocInstruction = ''
                UseNotion = ($null -ne $notionChk -and $notionChk.IsChecked -eq $true)
                Text = $txt
            }
            $win.Close()
        }.GetNewClosure())
        [void]$cmdWrap.Children.Add($btn)
    }

    $submitCustom = {
        $txt = ([string]$textBox.Text).Trim()
        $instr = ([string]$adHocBox.Text).Trim()
        if (-not $txt -or -not $instr) { return }
        $cbRes.Result = [pscustomobject]@{
            Accepted = $true
            CommandId = 'adhoc'
            AdHocInstruction = $instr
            UseNotion = ($null -ne $notionChk -and $notionChk.IsChecked -eq $true)
            Text = $txt
        }
        $win.Close()
    }.GetNewClosure()

    $sendBtn.Add_Click($submitCustom)
    $adHocBox.Add_KeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Return) {
            & $submitCustom
            $_.Handled = $true
        }
    }.GetNewClosure())
    $cancelBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    [void]$win.ShowDialog()
    return $cbRes.Result
}

function global:New-FfWpfProductivityWindow {
    param(
        [string]$Client = '',
        [string]$MeetingTitle = 'Spotkanie',
        [scriptblock]$OnAnalyze = $null,
        [scriptblock]$OnWeekly = $null,
        [scriptblock]$OnConfirmDeadline = $null,
        [scriptblock]$OnConfigureClosing = $null,
        [scriptblock]$OnCheckClosing = $null,
        [scriptblock]$OnCopyText = $null,
        [scriptblock]$OnSaveToNotion = $null,
        [scriptblock]$OnOpenUrl = $null,
        [scriptblock]$OnCloseEmbedded = $null
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Produktywno&#x015B;&#x0107; spotka&#x0144;"
        Width="880"
        Height="680"
        MinWidth="660"
        MinHeight="500"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfPrBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="11,6"/>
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
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfPrPrimaryBtn" BasedOn="{StaticResource FfPrBtn}" TargetType="Button">
      <Setter Property="Background" Value="#6036D4"/>
      <Setter Property="BorderBrush" Value="#5127BB"/>
      <Setter Property="Foreground" Value="#FFFFFF"/>
    </Style>
    __FF_PR_STYLES__
  </Window.Resources>
  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <Grid Grid.Row="0" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>
      <StackPanel Grid.Row="0" Grid.ColumnSpan="2">
        <TextBlock x:Name="PrTitle" Text="Produktywno&#x015B;&#x0107; spotkania" Foreground="#1D2032" FontSize="16" FontWeight="SemiBold"/>
        <TextBlock x:Name="PrMeta" Text="Tryb offline po spotkaniu (bez automatycznego zapisu i wysylki)" Foreground="#545970" FontSize="11.5" Margin="0,2,0,0"/>
      </StackPanel>
      <StackPanel Grid.Row="1" Grid.ColumnSpan="2" Orientation="Horizontal" HorizontalAlignment="Left" Margin="0,10,0,0">
        <TextBlock Text="Projekt" VerticalAlignment="Center" Margin="0,0,4,0"/>
        <TextBox x:Name="PrProjectBox" Width="140" Margin="0,0,6,0" Padding="6,5" ToolTip="Projekt zgodny z Notion" AutomationProperties.Name="Projekt Notion"/>
        <TextBox x:Name="PrSpeakerBox" Width="130" Background="#FFFFFF" Foreground="#1D2032" BorderBrush="#DCDDE9" BorderThickness="1" Padding="6,5" Margin="0,0,6,0" ToolTip="Twoj podpis w transkrypcji (EN Coach i Moje zobowiazania)"/>
        <ComboBox x:Name="PrLangCombo" Width="90" Margin="0,0,6,0">
          <ComboBoxItem Content="PL" Tag="pl" IsSelected="True"/>
          <ComboBoxItem Content="EN" Tag="en"/>
        </ComboBox>
        <Button x:Name="PrAnalyzeBtn" Style="{StaticResource FfPrPrimaryBtn}" Content="Analizuj offline" Margin="0"/>
      </StackPanel>
    </Grid>
    <WrapPanel Grid.Row="1" Orientation="Horizontal" Margin="0,0,0,10">
      <Button x:Name="PrTabCommitBtn" Style="{StaticResource FfPrPrimaryBtn}" Content="Zobowi&#x0105;zania"/>
      <Button x:Name="PrTabRiskBtn" Style="{StaticResource FfPrBtn}" Content="Ryzyka i zmiany"/>
      <Button x:Name="PrTabFollowBtn" Style="{StaticResource FfPrBtn}" Content="Follow-up i r&#x00F3;&#x017C;nice"/>
      <Button x:Name="PrTabCoachBtn" Style="{StaticResource FfPrBtn}" Content="Angielski i ocena"/>
      <Button x:Name="PrTabClosingBtn" Style="{StaticResource FfPrBtn}" Content="Domykanie" Margin="0"/>
    </WrapPanel>
    <Border Grid.Row="2" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="10" Padding="14">
      <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
        <StackPanel x:Name="PrContentPanel"/>
      </ScrollViewer>
    </Border>
    <Grid Grid.Row="3" Margin="0,12,0,0">
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="PrWeeklyBtn" Style="{StaticResource FfPrBtn}" Content="Raport tygodniowy"/>
        <Button x:Name="PrSaveNotionBtn" Style="{StaticResource FfPrBtn}" Background="#ECF8F6" BorderBrush="#A7DCD5" Foreground="#0F766E" Content="Podglad zapisu Notion"/>
        <Button x:Name="PrCopyBtn" Style="{StaticResource FfPrBtn}" Content="Kopiuj widok"/>
      </StackPanel>
      <Button x:Name="PrCloseBtn" Style="{StaticResource FfPrBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_PR_STYLES__', (Get-FfWpfLightControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win -Light
    if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfClampWindowToScreen -Window $win -MinW 600 -MinH 420
    }

    $titleTb = $win.FindName('PrTitle')
    $metaTb = $win.FindName('PrMeta')
    $projectBox = $win.FindName('PrProjectBox')
    $speakerBox = $win.FindName('PrSpeakerBox')
    $langCombo = $win.FindName('PrLangCombo')
    $analyzeBtn = $win.FindName('PrAnalyzeBtn')
    $tabCommitBtn = $win.FindName('PrTabCommitBtn')
    $tabRiskBtn = $win.FindName('PrTabRiskBtn')
    $tabFollowBtn = $win.FindName('PrTabFollowBtn')
    $tabCoachBtn = $win.FindName('PrTabCoachBtn')
    $tabClosingBtn = $win.FindName('PrTabClosingBtn')
    $contentPanel = $win.FindName('PrContentPanel')
    $weeklyBtn = $win.FindName('PrWeeklyBtn')
    $saveNotionBtn = $win.FindName('PrSaveNotionBtn')
    $copyBtn = $win.FindName('PrCopyBtn')
    $closeBtn = $win.FindName('PrCloseBtn')

    $prState = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        ActiveTab = 'commitments'
        Data = $null
        Weekly = $null
        Client = $Client
        MeetingTitle = $MeetingTitle
        ReviewChecks = @{}
        ApprovedUpdates = @{}
        EmailDraftText = ''
        LastPlain = ''
    }

    $titleTb.Text = ('Produktywno' + [char]0x015B + [char]0x0107 + ' ' + [char]0x2014 + ' ' + $MeetingTitle)
    $metaTb.Text = ('Analiza offline (brak auto-wysy' + [char]0x0142 + 'ki i brak auto-zapisu Notion)' + $(if ($Client) { ' | Klient: ' + $Client } else { '' }))

    $addText = {
        param([string]$Txt, [double]$Size = 12.5, [string]$Hex = '#1D2032', [bool]$Bold = $false)
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Text = $Txt
        $tb.FontSize = $Size
        $tb.Foreground = New-FfWpfBrush $Hex
        if ($Bold) { $tb.FontWeight = [System.Windows.FontWeights]::SemiBold }
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = [System.Windows.Thickness]::new(0, 0, 0, 5)
        [void]$contentPanel.Children.Add($tb)
    }.GetNewClosure()

    $renderTab = {
        $contentPanel.Children.Clear()
        $prim = $win.TryFindResource('FfPrPrimaryBtn')
        $sec = $win.TryFindResource('FfPrBtn')
        if ($null -ne $prim -and $null -ne $sec) {
            $tabCommitBtn.Style = if ($prState.ActiveTab -ceq 'commitments') { $prim } else { $sec }
            $tabRiskBtn.Style = if ($prState.ActiveTab -ceq 'risks') { $prim } else { $sec }
            $tabFollowBtn.Style = if ($prState.ActiveTab -ceq 'followup') { $prim } else { $sec }
            $tabCoachBtn.Style = if ($prState.ActiveTab -ceq 'coach') { $prim } else { $sec }
            $tabClosingBtn.Style = if ($prState.ActiveTab -ceq 'closing') { $prim } else { $sec }
        }
        $d = $prState.Data
        if ($null -eq $d) {
            & $addText ('Kliknij "Analizuj offline" powy' + [char]0x017C + 'ej, aby odczyta' + [char]0x0107 + ' bie' + [char]0x017C + [char]0x0105 + 'ce zobowi' + [char]0x0105 + 'zania, ryzyka, follow-up i ocen' + [char]0x0119 + '.') 13 '#545970' $false
            return
        }
        $linesOut = New-Object Collections.Generic.List[string]
        if ($prState.ActiveTab -ceq 'commitments') {
            $items = if ($null -ne $d.commitmentsView -and $null -ne $d.commitmentsView.items) { @($d.commitmentsView.items) } else { @() }
            & $addText ('Zobowi' + [char]0x0105 + 'zania (' + $items.Count + ')') 14 '#1D2032' $true
            if ($items.Count -eq 0) { & $addText ('Brak wykrytych zobowi' + [char]0x0105 + 'za' + [char]0x0144 + '.') 12.5 '#61677B' $false }
            foreach ($it in $items) {
                $dirLbl = switch ([string]$it.direction) { 'mine' { 'Moje' } 'others' { 'Oczekuj' + [char]0x0119 } default { 'Nieprzypisane' } }
                $ownLbl = if ($it.owner) { [string]$it.owner } else { 'do potwierdzenia' }
                $dlLbl = if ($it.deadline) { [string]$it.deadline } else { 'do potwierdzenia' }
                $line = ('[' + $dirLbl + '] ' + [string]$it.task + ' | w' + [char]0x0142 + 'a' + [char]0x015B + 'ciciel: ' + $ownLbl + ' | termin: ' + $dlLbl + ' | status: ' + [string]$it.status)
                [void]$linesOut.Add($line)
                & $addText $line 12.5 '#1D2032' $false
            }
            $pendingDl = if ($null -ne $d.commitmentsView -and $null -ne $d.commitmentsView.pendingDeadlineChanges) { @($d.commitmentsView.pendingDeadlineChanges) } else { @() }
            foreach ($pd in $pendingDl) {
                $row = New-Object System.Windows.Controls.StackPanel
                $row.Orientation = 'Horizontal'
                $row.Margin = [System.Windows.Thickness]::new(0, 4, 0, 6)
                $lbl = New-Object System.Windows.Controls.TextBlock
                $lbl.Text = ('Zmiana terminu (' + [string]$pd.previousDeadline + ' -> ' + [string]$pd.proposedDeadline + '): ' + [string]$pd.task)
                $lbl.Foreground = New-FfWpfBrush '#8A5000'
                $lbl.VerticalAlignment = 'Center'
                $lbl.Margin = [System.Windows.Thickness]::new(0, 0, 8, 0)
                [void]$row.Children.Add($lbl)
                $accBtn = New-Object System.Windows.Controls.Button
                $accBtn.Content = 'Zatwierdz zmiane'
                $accBtn.Tag = @{ id = [string]$pd.commitmentId; cb = $OnConfirmDeadline }
                $accBtn.Add_Click({ param($s,$e); $null = $e; if ($s.Tag.cb) { & $s.Tag.cb $s.Tag.id $true } }.GetNewClosure())
                [void]$row.Children.Add($accBtn)
                [void]$contentPanel.Children.Add($row)
            }
        } elseif ($prState.ActiveTab -ceq 'risks') {
            $rItems = if ($null -ne $d.risks -and $null -ne $d.risks.items) { @($d.risks.items) } else { @() }
            & $addText ('Risk Radar (' + $rItems.Count + ')') 14 '#1D2032' $true
            if ($rItems.Count -eq 0) { & $addText 'Brak wykrytych ryzyk i blokerow.' 12.5 '#61677B' $false }
            foreach ($rx in $rItems) {
                $crTag = if ($rx.crCandidate -eq $true) { ' [CR]' } else { '' }
                $ln = ('[' + [string]$rx.category + '/' + [string]$rx.kind + $crTag + '] ' + [string]$rx.evidence + ' -> Pytanie: ' + [string]$rx.question)
                [void]$linesOut.Add($ln)
                & $addText $ln 12.5 '#8A5000' $false
            }
        } elseif ($prState.ActiveTab -ceq 'followup') {
            $fu = $d.followUp
            & $addText 'Szkic maila follow-up (edycja lokalna)' 14 '#1D2032' $true
            $mailBox = New-Object System.Windows.Controls.TextBox
            $mailBox.AcceptsReturn = $true
            $mailBox.TextWrapping = 'Wrap'
            $mailBox.MinHeight = 150
            $mailBox.Background = New-FfWpfBrush '#F7F8FB'
            $mailBox.Foreground = New-FfWpfBrush '#1D2032'
            $mailBox.BorderBrush = New-FfWpfBrush '#DCDDE9'
            $mailBox.Padding = [System.Windows.Thickness]::new(8)
            $mailBox.Margin = [System.Windows.Thickness]::new(0, 0, 0, 10)
            $mailText = if ($prState.EmailDraftText) { $prState.EmailDraftText } elseif ($null -ne $fu.emailDraft) { [string]$fu.emailDraft.body } else { '' }
            if (!$prState.EmailDraftText -and $d.PSObject.Properties['projectReview'] -and $d.projectReview.draft) {
                $mailText += [Environment]::NewLine + $d.projectReview.draft
            }
            $mailBox.Text = $mailText
            $mailBox.Tag = $prState
            $mailBox.Add_TextChanged({ param($s,$e); $null = $e; if ($null -ne $s.Tag) { $s.Tag.EmailDraftText = $s.Text } }.GetNewClosure())
            [void]$contentPanel.Children.Add($mailBox)
            [void]$linesOut.Add($mailText)

            & $addText 'Proponowane zmiany do Notion (zaznacz sekcje do podgladu zapisu):' 13 '#1D2032' $true
            $upds = if ($null -ne $fu -and $null -ne $fu.notionUpdates) { @($fu.notionUpdates) } else { @() }
            foreach ($u in $upds) {
                $cb = New-Object System.Windows.Controls.CheckBox
                $cb.Content = [string]$u.section
                $cb.Foreground = New-FfWpfBrush '#1D2032'
                $cb.IsChecked = $prState.ApprovedUpdates.ContainsKey([string]$u.id)
                $cb.Margin = [System.Windows.Thickness]::new(0, 4, 0, 2)
                $cb.Tag = @{ state = $prState; id = [string]$u.id; after = [string]$u.after }
                $cb.Add_Checked({ param($s,$e); $null = $e; if ($null -ne $s.Tag.state) { $s.Tag.state.ApprovedUpdates[$s.Tag.id] = $s.Tag.after } }.GetNewClosure())
                $cb.Add_Unchecked({ param($s,$e); $null = $e; if ($null -ne $s.Tag.state) { $s.Tag.state.ApprovedUpdates.Remove($s.Tag.id) } }.GetNewClosure())
                [void]$contentPanel.Children.Add($cb)
                & $addText ([string]$u.diffMarkdown) 11.5 '#545970' $false
            }
        } elseif ($prState.ActiveTab -ceq 'coach') {
            $eng = $d.english
            if ($null -ne $eng) {
                & $addText ('Angielski: ' + [string]$eng.summaryPl) 13.5 '#1D2032' $true
                foreach ($f in @($eng.findings)) {
                    $fn = ('[' + [string]$f.category + '] "' + [string]$f.original + '" -> "' + [string]$f.improved + '" | ' + [string]$f.explanationPl)
                    [void]$linesOut.Add($fn)
                    & $addText $fn 12 '#0F766E' $false
                }
                foreach ($ag in @($eng.asrGlitches)) {
                    & $addText ('[ASR glitch] "' + [string]$ag.fragment + '" - ' + [string]$ag.explanationPl) 11.5 '#61677B' $false
                }
            }
            $perf = $d.performance
            if ($null -ne $perf) {
                $avgTxt = if ($null -ne $perf.averageScore) { [string]$perf.averageScore + '/5' } else { 'brak danych' }
                & $addText ('Ocena spotkania | ' + [char]0x015B + 'rednia: ' + $avgTxt) 13.5 '#1D2032' $true
                foreach ($prop in $perf.rubric.PSObject.Properties) {
                    $rv = $prop.Value
                    $sc = if ($null -ne $rv.score) { [string]$rv.score + '/5' } else { 'n/d' }
                    $rl = ($prop.Name + ': ' + $sc + ' - ' + [string]$rv.note)
                    [void]$linesOut.Add($rl)
                    & $addText $rl 12 '#1D2032' $false
                }
            }
            if ($null -ne $prState.Weekly) {
                & $addText ('Raport tygodniowy (' + [string]$prState.Weekly.performanceWeekly.meetingsAnalyzed + ' spotkan):') 13.5 '#5127BB' $true
                foreach ($wa in @($prState.Weekly.performanceWeekly.weeklyActions)) {
                    & $addText ('- ' + [string]$wa.action) 12 '#1D2032' $false
                }
            }
        } elseif ($prState.ActiveTab -ceq 'closing') {
            $cl = $d.closing
            if ($d.PSObject.Properties['projectReview']) {
                & $addText 'Service Manager - potwierdzenia robocze' 14 '#1D2032' $true
                foreach ($entry in $d.projectReview.checklist) {
                    $entryKey = [string]$entry.name
                    $box = New-Object System.Windows.Controls.CheckBox
                    $box.Content = $entryKey + ' - ' + $(if ($entry.evidence) { $entry.evidence } else { 'brak danych' })
                    $box.Foreground = New-FfWpfBrush '#1D2032'
                    $box.Margin = [System.Windows.Thickness]::new(0, 3, 0, 3)
                    $box.IsChecked = if ($prState.ReviewChecks.ContainsKey($entryKey)) { [bool]$prState.ReviewChecks[$entryKey] } else { [bool]$entry.evidence }
                    $box.Tag = @{ state = $prState; key = $entryKey }
                    $box.Add_Checked({ param($s,$e); $null = $e; if ($null -ne $s.Tag -and $null -ne $s.Tag.state) { $s.Tag.state.ReviewChecks[$s.Tag.key] = $true } }.GetNewClosure())
                    $box.Add_Unchecked({ param($s,$e); $null = $e; if ($null -ne $s.Tag -and $null -ne $s.Tag.state) { $s.Tag.state.ReviewChecks[$s.Tag.key] = $false } }.GetNewClosure())
                    $box.Add_Click({ param($s,$e); $null = $e; if ($null -ne $s.Tag -and $null -ne $s.Tag.state) { $s.Tag.state.ReviewChecks[$s.Tag.key] = [bool]$s.IsChecked } }.GetNewClosure())
                    [void]$contentPanel.Children.Add($box)
                }
                [void]$linesOut.Add([string]$d.projectReview.summary)
                & $addText $d.projectReview.summary 13 '#1D2032' $false
            }
            & $addText 'Domykanie spotkania' 14 '#1D2032' $true
            $timerRow = New-Object System.Windows.Controls.StackPanel
            $timerRow.Orientation = 'Horizontal'
            $timerRow.Margin = [System.Windows.Thickness]::new(0, 4, 0, 10)
            $minBox = New-Object System.Windows.Controls.TextBox
            $minBox.Width = 54
            $minBox.Text = '30'
            $minBox.Background = New-FfWpfBrush '#F7F8FB'
            $minBox.Foreground = New-FfWpfBrush '#1D2032'
            $minBox.Margin = [System.Windows.Thickness]::new(0, 0, 8, 0)
            $setTimerBtn = New-Object System.Windows.Controls.Button
            $setTimerBtn.Content = 'Ustaw alarm T-5/2 min'
            $setTimerBtn.Margin = [System.Windows.Thickness]::new(0, 0, 8, 0)
            $setTimerBtn.Tag = @{ box = $minBox; cb = $OnConfigureClosing }
            $setTimerBtn.Add_Click({
                param($s,$e)
                $null = $e
                $mins = 0
                if ($null -ne $s.Tag.box -and [int]::TryParse($s.Tag.box.Text, [ref]$mins) -and $mins -ge 1 -and $s.Tag.cb) { & $s.Tag.cb $mins }
            }.GetNewClosure())
            $chkNowBtn = New-Object System.Windows.Controls.Button
            $chkNowBtn.Content = ('Sprawd' + [char]0x017A + ' luki teraz')
            $chkNowBtn.Tag = $OnCheckClosing
            $chkNowBtn.Add_Click({ param($s,$e); $null = $e; if ($s.Tag) { & $s.Tag } }.GetNewClosure())
            [void]$timerRow.Children.Add($minBox); [void]$timerRow.Children.Add($setTimerBtn); [void]$timerRow.Children.Add($chkNowBtn)
            [void]$contentPanel.Children.Add($timerRow)
            if ($null -ne $cl) {
                & $addText ([string]$cl.markdown) 12.5 '#1D2032' $false
                [void]$linesOut.Add([string]$cl.markdown)
            }
        }
        $prState.LastPlain = ($linesOut.ToArray() -join "`n")
    }.GetNewClosure()

    $tabCommitBtn.Add_Click({ $prState.ActiveTab = 'commitments'; & $renderTab }.GetNewClosure())
    $tabRiskBtn.Add_Click({ $prState.ActiveTab = 'risks'; & $renderTab }.GetNewClosure())
    $tabFollowBtn.Add_Click({ $prState.ActiveTab = 'followup'; & $renderTab }.GetNewClosure())
    $tabCoachBtn.Add_Click({ $prState.ActiveTab = 'coach'; & $renderTab }.GetNewClosure())
    $tabClosingBtn.Add_Click({ $prState.ActiveTab = 'closing'; & $renderTab }.GetNewClosure())

    $analyzeBtn.Add_Click({
        $lang = if ($null -ne $langCombo.SelectedItem) { [string]$langCombo.SelectedItem.Tag } else { 'pl' }
        if ($OnAnalyze) { & $OnAnalyze ([string]$speakerBox.Text).Trim() $lang ([string]$projectBox.Text).Trim() }
    }.GetNewClosure())
    $weeklyBtn.Add_Click({ if ($OnWeekly) { & $OnWeekly $prState.Client } }.GetNewClosure())
    $copyBtn.Add_Click({ if ($OnCopyText -and $prState.LastPlain) { & $OnCopyText $prState.LastPlain } }.GetNewClosure())
    $saveNotionBtn.Add_Click({
        $parts = @($prState.ApprovedUpdates.Values | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
        if ($parts.Count -eq 0 -and $null -ne $prState.Data -and $null -ne $prState.Data.followUp) {
            $parts = @($prState.Data.followUp.notionUpdates | ForEach-Object { [string]$_.after })
        }
        if ($OnSaveToNotion -and $parts.Count -gt 0) {
            & $OnSaveToNotion $prState.MeetingTitle ($parts -join "`n`n") $prState.Client
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ if ($OnCloseEmbedded) { & $OnCloseEmbedded } else { $win.Close() } }.GetNewClosure())
    $win.Add_Closed({ $prState.IsDisposed = $true }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { if ($OnCloseEmbedded) { & $OnCloseEmbedded } else { $win.Close() }; $_.Handled = $true } }.GetNewClosure())

    $prState | Add-Member -NotePropertyName UpdateAnalysis -NotePropertyValue ({
        param($payload)
        $prState.ReviewChecks = @{}
        $prState.Data = $payload
        if ($null -ne $payload.PSObject.Properties['client'] -and $payload.client) { $prState.Client = [string]$payload.client }
        if ($null -ne $payload.PSObject.Properties['meetingTitle'] -and $payload.meetingTitle) { $prState.MeetingTitle = [string]$payload.meetingTitle }
        $prState.EmailDraftText = ''
        $prState.ApprovedUpdates = @{}
        & $renderTab
    }.GetNewClosure())
    $prState | Add-Member -NotePropertyName UpdateWeekly -NotePropertyValue ({
        param($wkPayload)
        $prState.Weekly = $wkPayload
        $prState.ActiveTab = 'coach'
        & $renderTab
    }.GetNewClosure())
    $prState | Add-Member -NotePropertyName Show -NotePropertyValue ({ $win.Show() }.GetNewClosure())
    $prState | Add-Member -NotePropertyName Close -NotePropertyValue ({ if (-not $prState.IsDisposed) { $win.Close() } }.GetNewClosure())
    $prState | Add-Member -NotePropertyName Activate -NotePropertyValue ({ if (-not $prState.IsDisposed) { [void]$win.Activate() } }.GetNewClosure())

    & $renderTab
    return $prState
}

function global:Get-FfLiveQualitySummary {
    param(
        [object[]]$Samples = @(),
        [string]$Period = 'all',
        [int]$AcceptedTriggers = 0,
        [int]$SuppressedTriggers = 0,
        [Nullable[double]]$SpentUsd = $null,
        [Nullable[double]]$BudgetLimitUsd = $null,
        [datetime]$NowUtc = [DateTime]::UtcNow
    )
    $nowUtcVal = $NowUtc.ToUniversalTime()
    $tzWarsaw = $null
    try { $tzWarsaw = [System.TimeZoneInfo]::FindSystemTimeZoneById('Central European Standard Time') } catch { $tzWarsaw = [System.TimeZoneInfo]::Utc }
    $nowWarsawDate = [System.TimeZoneInfo]::ConvertTimeFromUtc($nowUtcVal, $tzWarsaw).Date
    $hourCutoff = $nowUtcVal.AddHours(-1)

    $filtered = New-Object 'System.Collections.Generic.List[object]'
    $undated = 0
    foreach ($s in @($Samples)) {
        if ($null -eq $s) { continue }
        $dt = [DateTime]::MinValue
        $hasTs = $s.PSObject.Properties['recorded_at_utc'] -and
            [DateTime]::TryParse([string]$s.recorded_at_utc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$dt)
        if (-not $hasTs) {
            $undated++
            if ($Period -eq 'all') { [void]$filtered.Add($s) }
            continue
        }
        $utc = $dt.ToUniversalTime()
        if ($Period -eq 'hour' -and $utc -lt $hourCutoff) { continue }
        if ($Period -eq 'today') {
            $dW = [System.TimeZoneInfo]::ConvertTimeFromUtc($utc, $tzWarsaw).Date
            if ($dW -ne $nowWarsawDate) { continue }
        }
        [void]$filtered.Add($s)
    }

    $outcomes = @{ shown = 0; cancelled = 0; timeout = 0; error = 0; no_result = 0 }
    foreach ($row in $filtered) {
        $k = if ($row.PSObject.Properties['outcome'] -and $row.outcome) { [string]$row.outcome } else { 'no_result' }
        if (-not $outcomes.ContainsKey($k)) { $outcomes[$k] = 0 }
        $outcomes[$k] = [int]$outcomes[$k] + 1
    }

    $pct = {
        param([string]$prop)
        $vals = New-Object 'System.Collections.Generic.List[double]'
        foreach ($row in $filtered) {
            if ($null -eq $row.PSObject.Properties[$prop]) { continue }
            $v = $row.$prop
            if ($null -eq $v) { continue }
            if ($v -is [double] -or $v -is [decimal] -or $v -is [int] -or $v -is [long]) {
                $d = [double]$v
                if (-not [double]::IsNaN($d) -and -not [double]::IsInfinity($d) -and $d -ge 0) { [void]$vals.Add($d) }
            }
        }
        if ($vals.Count -eq 0) { return [pscustomobject]@{ n = 0; p50 = $null; p95 = $null } }
        $arr = $vals.ToArray()
        [Array]::Sort($arr)
        $n = $arr.Length
        $p50Val = if ($n % 2 -eq 1) { $arr[[int][Math]::Floor($n / 2)] } else { ($arr[($n / 2) - 1] + $arr[$n / 2]) / 2.0 }
        $p95Idx = [Math]::Max(0, [Math]::Min($n - 1, [int][Math]::Ceiling(0.95 * $n) - 1))
        return [pscustomobject]@{
            n = $n
            p50 = [Math]::Round($p50Val, 1)
            p95 = [Math]::Round($arr[$p95Idx], 1)
        }
    }

    $tot = $filtered.Count
    $rate = if ($tot -gt 0) { [Math]::Round(([int]$outcomes['shown'] / [double]$tot) * 100.0, 1) } else { $null }
    $costText = if ($null -ne $SpentUsd -and $SpentUsd -ge 0) {
        if ($null -ne $BudgetLimitUsd -and $BudgetLimitUsd -gt 0) {
            ('${0:F4} / ${1:F2}' -f [double]$SpentUsd, [double]$BudgetLimitUsd)
        } else {
            ('${0:F4}' -f [double]$SpentUsd)
        }
    } else {
        'nieznany'
    }

    return [pscustomobject]@{
        Period = $Period
        Total = $tot
        UndatedExcluded = if ($Period -eq 'all') { 0 } else { $undated }
        Outcomes = $outcomes
        SuccessRatePct = $rate
        AcceptedTriggers = [Math]::Max($tot, $AcceptedTriggers)
        SuppressedTriggers = [Math]::Max(0, $SuppressedTriggers)
        CostText = $costText
        Metrics = [ordered]@{
            'Pobranie (capture_ms)' = (& $pct 'capture_ms')
            'Generacja AI (generation_ms)' = (& $pct 'generation_ms')
            'Odmalowanie karty (card_paint_ms)' = (& $pct 'card_paint_ms')
            'Klik -> karta (click_to_widget_ms)' = (& $pct 'click_to_widget_ms')
            'Wiek pobrania (capture_age_ms)' = (& $pct 'capture_age_ms')
            'PAM aplikacji MB (app_working_set_mb)' = (& $pct 'app_working_set_mb')
            'PAM workera MB (worker_working_set_mb)' = (& $pct 'worker_working_set_mb')
        }
    }
}

function global:Show-FfWpfQualityDashboardDialog {
    param(
        $OwnerForm = $null,
        [object[]]$Samples = @(),
        [int]$AcceptedTriggers = 0,
        [int]$SuppressedTriggers = 0,
        [Nullable[double]]$SpentUsd = $null,
        [Nullable[double]]$BudgetLimitUsd = $null,
        [bool]$LocalHistoryEnabled = $false,
        [int]$LocalHistoryRetentionDays = 7,
        [scriptblock]$OnClearHistory = $null,
        [switch]$PassThru
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - Diagnostyka jakosci i kosztow"
        Width="700"
        Height="560"
        MinWidth="520"
        MinHeight="400"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <DockPanel Grid.Row="0" Margin="0,0,0,10">
      <StackPanel>
        <TextBlock Text="Pulpit jakosci, latency i budzetu (bez surowych tresci)" FontSize="16" FontWeight="SemiBold" Foreground="#1D2032"/>
        <TextBlock x:Name="QdSub" Text="" FontSize="12" Foreground="#545970" Margin="0,2,0,0"/>
      </StackPanel>
      <ComboBox x:Name="QdPeriod" HorizontalAlignment="Right" VerticalAlignment="Center" MinWidth="170" Padding="8,5" FontSize="12.5" Background="#FFFFFF" BorderBrush="#DCDDE9" AutomationProperties.Name="Okres raportu">
        <ComboBoxItem Tag="all" Content="Wszystkie probki" IsSelected="True"/>
        <ComboBoxItem Tag="today" Content="Dzisiaj (Europa/Warszawa)"/>
        <ComboBoxItem Tag="hour" Content="Ostatnia godzina"/>
      </ComboBox>
    </DockPanel>
    <Border Grid.Row="1" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12" Margin="0,0,0,10">
      <TextBlock x:Name="QdStatsText" Text="" FontSize="12.5" Foreground="#1D2032" TextWrapping="Wrap"/>
    </Border>
    <Border Grid.Row="2" Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12" Margin="0,0,0,12">
      <ScrollViewer VerticalScrollBarVisibility="Auto">
        <TextBlock x:Name="QdLatencyText" Text="" FontFamily="Consolas, Segoe UI" FontSize="12" Foreground="#1D2032" TextWrapping="Wrap"/>
      </ScrollViewer>
    </Border>
    <DockPanel Grid.Row="3">
      <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
        <Button x:Name="QdClearHistoryBtn" Content="Wyczysc historie lokalna" Padding="12,6" Margin="0,0,8,0" Background="#FFFFFF" BorderBrush="#DCDDE9" Cursor="Hand"/>
        <TextBlock x:Name="QdHistoryInfo" Text="" VerticalAlignment="Center" FontSize="11.5" Foreground="#545970"/>
      </StackPanel>
      <Button x:Name="QdCloseBtn" Content="Zamknij" HorizontalAlignment="Right" Padding="16,6" Background="#6036D4" Foreground="#FFFFFF" BorderBrush="#5127BB" Cursor="Hand"/>
    </DockPanel>
  </Grid>
</Window>
'@
    $reader = [System.Xml.XmlReader]::Create([System.IO.StringReader]::new($xaml))
    $win = [System.Windows.Markup.XamlReader]::Load($reader)
    if (Get-Command Set-FfWpfDialogOwner -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm
    }
    $subTb = $win.FindName('QdSub')
    $periodCb = $win.FindName('QdPeriod')
    $statsTb = $win.FindName('QdStatsText')
    $latTb = $win.FindName('QdLatencyText')
    $clearBtn = $win.FindName('QdClearHistoryBtn')
    $histTb = $win.FindName('QdHistoryInfo')
    $closeBtn = $win.FindName('QdCloseBtn')

    $histLabelOn = 'Historia lokalna: w' + [char]0x0142 + [char]0x0105 + 'czona (' + $LocalHistoryRetentionDays + ' dni; sprawdzanie po uruchomieniu i co godzin' + [char]0x0119 + ')'
    $histLabelOff = 'Historia lokalna: wy' + [char]0x0142 + [char]0x0105 + 'czona domy' + [char]0x015B + 'lnie'
    $histTb.Text = if ($LocalHistoryEnabled) { $histLabelOn } else { $histLabelOff }

    $refreshView = {
        $pTag = if ($null -ne $periodCb.SelectedItem -and $periodCb.SelectedItem.Tag) { [string]$periodCb.SelectedItem.Tag } else { 'all' }
        $sum = Get-FfLiveQualitySummary -Samples $Samples -Period $pTag -AcceptedTriggers $AcceptedTriggers -SuppressedTriggers $SuppressedTriggers -SpentUsd $SpentUsd -BudgetLimitUsd $BudgetLimitUsd
        $rateTxt = if ($null -ne $sum.SuccessRatePct) { ([string]$sum.SuccessRatePct + '%') } else { 'brak danych' }
        $subTb.Text = ('Probki w okresie: ' + $sum.Total + '  |  Skutecznosc: ' + $rateTxt + '  |  Koszt: ' + $sum.CostText)
        $statsTb.Text = ('Wyzwalacze przyjete: ' + $sum.AcceptedTriggers +
            '  |  Pominiete (debounce/zajete): ' + $sum.SuppressedTriggers + "`n" +
            'Wyniki -> Pokazane: ' + $sum.Outcomes['shown'] +
            '  |  Anulowane: ' + $sum.Outcomes['cancelled'] +
            '  |  Timeout: ' + $sum.Outcomes['timeout'] +
            '  |  Bledy: ' + $sum.Outcomes['error'] +
            '  |  Brak wyniku: ' + $sum.Outcomes['no_result'])
        $lines = New-Object 'System.Collections.Generic.List[string]'
        [void]$lines.Add('Metryka                                |   n |    p50 |    p95')
        [void]$lines.Add('---------------------------------------+-----+--------+-------')
        foreach ($entry in $sum.Metrics.GetEnumerator()) {
            $m = $entry.Value
            $p50s = if ($null -ne $m.p50) { [string]$m.p50 } else { '-' }
            $p95s = if ($null -ne $m.p95) { [string]$m.p95 } else { '-' }
            [void]$lines.Add(('{0,-38} | {1,3} | {2,6} | {3,6}' -f $entry.Key, $m.n, $p50s, $p95s))
        }
        $latTb.Text = ($lines.ToArray() -join "`n")
    }.GetNewClosure()

    $periodCb.Add_SelectionChanged({ & $refreshView }.GetNewClosure())
    $clearBtn.Add_Click({
        $cleared = $false
        try {
            if ($OnClearHistory) { $cleared = ((& $OnClearHistory) -eq $true) }
        } catch { $cleared = $false }
        $histTb.Text = if ($cleared) {
            'Usuni' + [char]0x0119 + 'to zapis lokalnej historii.'
        } else {
            'Nie potwierdzono usuni' + [char]0x0119 + 'cia. Historia mo' + [char]0x017C + 'e by' + [char]0x0107 + ' pusta lub niedost' + [char]0x0119 + 'pna.'
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    & $refreshView
    if ($PassThru) {
        return [pscustomobject]@{ Window = $win; PeriodBox = $periodCb; StatsText = $statsTb; LatencyText = $latTb; ClearHistoryBtn = $clearBtn; HistoryInfo = $histTb; CloseBtn = $closeBtn }
    }
    [void]$win.ShowDialog()
    return $null
}

function global:Show-FfWpfDiagnosticsDialog {
    param(
        $OwnerForm = $null,
        $StatsMessage = $null,
        [string]$LegacySummaryText = '',
        [string]$UiResourceLine = '',
        [long]$MaxUiDelayMs = 0,
        [scriptblock]$OnExportReport = $null,
        [scriptblock]$OnCopySummary = $null,
        [switch]$PassThru
    )
    if (Get-Command Initialize-FfWpfRuntime -CommandType Function -ErrorAction SilentlyContinue) { Initialize-FfWpfRuntime }
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Diagnostyka FF Assistant (A-41 / FF-309 / FF-307)"
        Width="780"
        Height="660"
        MinWidth="600"
        MinHeight="480"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB"
        Foreground="#1D2032"
        FontFamily="Segoe UI">
  <Grid Margin="18">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <DockPanel Grid.Row="0" Margin="0,0,0,12">
      <StackPanel DockPanel.Dock="Left">
        <TextBlock x:Name="DiagTitle" Text="Panel diagnostyczny i jakosc podpowiedzi" FontSize="16" FontWeight="SemiBold" Foreground="#1D2032"/>
        <TextBlock x:Name="DiagSub" Text="" FontSize="12" Foreground="#545970" Margin="0,3,0,0"/>
      </StackPanel>
      <Border x:Name="DiagOverallBadge" DockPanel.Dock="Right" HorizontalAlignment="Right" VerticalAlignment="Top" Background="#EFEFF4" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="10" Padding="10,4">
        <TextBlock x:Name="DiagOverallText" Text="NIEZNANY" FontSize="12" FontWeight="SemiBold" Foreground="#545970"/>
      </Border>
    </DockPanel>
    <ScrollViewer Grid.Row="1" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
      <StackPanel Margin="0,0,4,0">
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12" Margin="0,0,0,10">
          <StackPanel>
            <TextBlock x:Name="DiagProbesHeading" Text="Kondycja komponentow (10 sond | A-41)" FontSize="13" FontWeight="SemiBold" Foreground="#1D2032" Margin="0,0,0,8"/>
            <UniformGrid x:Name="DiagProbesGrid" Columns="2"/>
          </StackPanel>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12" Margin="0,0,0,10">
          <StackPanel>
            <TextBlock x:Name="DiagQualityHeading" Text="Jakosc podpowiedzi wedlug kategorii (FF-309 | 0 tresci rozmow)" FontSize="13" FontWeight="SemiBold" Foreground="#1D2032" Margin="0,0,0,6"/>
            <TextBlock x:Name="DiagQualityMeta" Text="" FontSize="11.5" Foreground="#545970" Margin="0,0,0,6"/>
            <TextBlock x:Name="DiagQualityText" Text="" FontFamily="Consolas, Segoe UI" FontSize="11.5" Foreground="#1D2032" TextWrapping="NoWrap"/>
          </StackPanel>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12" Margin="0,0,0,10">
          <StackPanel>
            <TextBlock x:Name="DiagSdHeading" Text="Stream Deck dla sugestii (FF-307 | 127.0.0.1)" FontSize="13" FontWeight="SemiBold" Foreground="#1D2032" Margin="0,0,0,6"/>
            <TextBlock x:Name="DiagStreamDeckText" Text="" FontSize="12" Foreground="#1D2032" TextWrapping="Wrap"/>
          </StackPanel>
        </Border>
        <Border Background="#FFFFFF" BorderBrush="#E2E3ED" BorderThickness="1" CornerRadius="8" Padding="12">
          <StackPanel>
            <TextBlock x:Name="DiagDetailsHeading" Text="Metryki sesji, pamiec i ostatnie incydenty (tylko kody)" FontSize="13" FontWeight="SemiBold" Foreground="#1D2032" Margin="0,0,0,6"/>
            <TextBlock x:Name="DiagDetailsText" Text="" FontFamily="Consolas, Segoe UI" FontSize="11.5" Foreground="#1D2032" TextWrapping="Wrap"/>
          </StackPanel>
        </Border>
      </StackPanel>
    </ScrollViewer>
    <DockPanel Grid.Row="2" Margin="0,12,0,0">
      <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
        <Button x:Name="DiagCopyBtn" Content="Kopiuj raport" Padding="12,6" Margin="0,0,8,0" Background="#FFFFFF" BorderBrush="#DCDDE9" Cursor="Hand"/>
        <Button x:Name="DiagExportBtn" Content="Eksportuj JSON/HTML" Padding="12,6" Margin="0,0,8,0" Background="#FFFFFF" BorderBrush="#DCDDE9" Cursor="Hand"/>
        <TextBlock x:Name="DiagFeedback" Text="" VerticalAlignment="Center" FontSize="11.5" Foreground="#0F766E"/>
      </StackPanel>
      <Button x:Name="DiagCloseBtn" Content="Zamknij" HorizontalAlignment="Right" Padding="16,6" Background="#6036D4" Foreground="#FFFFFF" BorderBrush="#5127BB" Cursor="Hand"/>
    </DockPanel>
  </Grid>
</Window>
'@
    $reader = [System.Xml.XmlReader]::Create([System.IO.StringReader]::new($xaml))
    $win = [System.Windows.Markup.XamlReader]::Load($reader)
    if (Get-Command Set-FfWpfDialogOwner -CommandType Function -ErrorAction SilentlyContinue) {
        Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm
    }
    $titleTb = $win.FindName('DiagTitle')
    $subTb = $win.FindName('DiagSub')
    $overallBadge = $win.FindName('DiagOverallBadge')
    $overallTb = $win.FindName('DiagOverallText')
    $probesHeading = $win.FindName('DiagProbesHeading')
    $probesGrid = $win.FindName('DiagProbesGrid')
    $qualityHeading = $win.FindName('DiagQualityHeading')
    $qualityMeta = $win.FindName('DiagQualityMeta')
    $qualityTb = $win.FindName('DiagQualityText')
    $sdTb = $win.FindName('DiagStreamDeckText')
    $detailsHeading = $win.FindName('DiagDetailsHeading')
    $detailsTb = $win.FindName('DiagDetailsText')
    $copyBtn = $win.FindName('DiagCopyBtn')
    $exportBtn = $win.FindName('DiagExportBtn')
    $feedbackTb = $win.FindName('DiagFeedback')
    $closeBtn = $win.FindName('DiagCloseBtn')

    $titleTb.Text = 'Panel diagnostyczny i jako' + [char]0x015B + [char]0x0107 + ' podpowiedzi'
    $probesHeading.Text = 'Kondycja komponent' + [char]0x00F3 + 'w (10 sond ' + [char]0x00B7 + ' A-41)'
    $qualityHeading.Text = 'Jako' + [char]0x015B + [char]0x0107 + ' podpowiedzi wed' + [char]0x0142 + 'ug kategorii (FF-309 ' + [char]0x00B7 + ' 0 tre' + [char]0x015B + 'ci rozm' + [char]0x00F3 + 'w)'
    $detailsHeading.Text = 'Metryki sesji, pami' + [char]0x0119 + [char]0x0107 + ' i ostatnie incydenty (wy' + [char]0x0142 + [char]0x0105 + 'cznie kody)'

    $statusPalette = @{
        ok      = @{ Text = 'OK'; Bg = '#EEF8F1'; Border = '#B7E0C4'; Fg = '#15803D' }
        partial = @{ Text = 'CZ' + [char]0x0118 + [char]0x015A + 'CIOWY'; Bg = '#EFF5FF'; Border = '#BFD3F7'; Fg = '#1D4ED8' }
        warn    = @{ Text = 'OSTRZE' + [char]0x017B + 'ENIE'; Bg = '#FFF7E6'; Border = '#F2D19B'; Fg = '#8A5000' }
        stale   = @{ Text = 'NIEAKTUALNE'; Bg = '#FFF7E6'; Border = '#F2D19B'; Fg = '#8A5000' }
        error   = @{ Text = 'B' + [char]0x0141 + [char]0x0104 + 'D'; Bg = '#FDEEEE'; Border = '#F4C4C4'; Fg = '#B4232A' }
        unknown = @{ Text = 'NIEZNANY'; Bg = '#EFEFF4'; Border = '#DCDDE9'; Fg = '#545970' }
    }
    $bc = [System.Windows.Media.BrushConverter]::new()

    $panel = if ($null -ne $StatsMessage -and $null -ne $StatsMessage.PSObject.Properties['diagnosticPanel']) { $StatsMessage.diagnosticPanel } else { $null }
    $overallKey = if ($null -ne $panel -and $panel.overall) { [string]$panel.overall } else { 'unknown' }
    $ovStyle = if ($statusPalette.ContainsKey($overallKey)) { $statusPalette[$overallKey] } else { $statusPalette['unknown'] }
    $overallTb.Text = $ovStyle.Text
    $overallTb.Foreground = $bc.ConvertFromString($ovStyle.Fg)
    $overallBadge.Background = $bc.ConvertFromString($ovStyle.Bg)
    $overallBadge.BorderBrush = $bc.ConvertFromString($ovStyle.Border)

    $probeCount = 0
    $probesList = if ($null -ne $panel -and $null -ne $panel.probes) { @($panel.probes) } else { @() }
    foreach ($p in $probesList) {
        if ($null -eq $p) { continue }
        $probeCount++
        $pStatus = if ($p.status) { [string]$p.status } else { 'unknown' }
        $st = if ($statusPalette.ContainsKey($pStatus)) { $statusPalette[$pStatus] } else { $statusPalette['unknown'] }
        $ageTxt = if ($null -ne $p.ageMs) { ([string][Math]::Round(([double]$p.ageMs) / 1000.0) + ' s') } else { 'brak pomiaru' }

        $card = New-Object System.Windows.Controls.Border
        $card.Background = $bc.ConvertFromString('#F7F8FB')
        $card.BorderBrush = $bc.ConvertFromString('#E2E3ED')
        $card.BorderThickness = New-Object System.Windows.Thickness(1)
        $card.CornerRadius = New-Object System.Windows.CornerRadius(6)
        $card.Padding = New-Object System.Windows.Thickness(9, 7, 9, 7)
        $card.Margin = New-Object System.Windows.Thickness(0, 0, 6, 6)

        $stack = New-Object System.Windows.Controls.StackPanel
        $topRow = New-Object System.Windows.Controls.DockPanel
        $lbl = New-Object System.Windows.Controls.TextBlock
        $lbl.Text = ([string]$p.label + ' (' + [string]$p.id + ')')
        $lbl.FontSize = 12
        $lbl.FontWeight = [System.Windows.FontWeights]::SemiBold
        $lbl.Foreground = $bc.ConvertFromString('#1D2032')
        [System.Windows.Controls.DockPanel]::SetDock($lbl, [System.Windows.Controls.Dock]::Left)

        $badge = New-Object System.Windows.Controls.Border
        $badge.Background = $bc.ConvertFromString($st.Bg)
        $badge.BorderBrush = $bc.ConvertFromString($st.Border)
        $badge.BorderThickness = New-Object System.Windows.Thickness(1)
        $badge.CornerRadius = New-Object System.Windows.CornerRadius(6)
        $badge.Padding = New-Object System.Windows.Thickness(6, 1, 6, 1)
        $badge.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
        [System.Windows.Controls.DockPanel]::SetDock($badge, [System.Windows.Controls.Dock]::Right)
        $badgeTxt = New-Object System.Windows.Controls.TextBlock
        $badgeTxt.Text = $st.Text
        $badgeTxt.FontSize = 10.5
        $badgeTxt.FontWeight = [System.Windows.FontWeights]::SemiBold
        $badgeTxt.Foreground = $bc.ConvertFromString($st.Fg)
        $badge.Child = $badgeTxt

        [void]$topRow.Children.Add($badge)
        [void]$topRow.Children.Add($lbl)

        $meta = New-Object System.Windows.Controls.TextBlock
        $meta.Text = ('kod: ' + [string]$p.detailCode + '  |  wiek: ' + $ageTxt)
        $meta.FontSize = 11
        $meta.Foreground = $bc.ConvertFromString('#545970')
        $meta.Margin = New-Object System.Windows.Thickness(0, 3, 0, 0)

        [void]$stack.Children.Add($topRow)
        [void]$stack.Children.Add($meta)
        $card.Child = $stack
        [void]$probesGrid.Children.Add($card)
    }

    if ($null -ne $panel -and $null -ne $panel.counts) {
        $c = $panel.counts
        $subTb.Text = ('Sondy (' + $probeCount + '): OK=' + $c.ok + ' | Ostrze' + [char]0x017C + 'enia=' + $c.warn + ' | B' + [char]0x0142 + [char]0x0119 + 'dy=' + $c.error + ' | Nieaktualne=' + $c.stale + ' | Nieznane=' + $c.unknown)
    } else {
        $subTb.Text = 'Brak rozszerzonych sond A-41 w tym pakiecie.'
    }

    $fmtPct = {
        param($val)
        if ($null -eq $val) { return '-' }
        return ([string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0:0.0}%', [double]$val))
    }
    $qual = if ($null -ne $StatsMessage -and $null -ne $StatsMessage.PSObject.Properties['suggestionQuality']) { $StatsMessage.suggestionQuality } else { $null }
    $qLines = New-Object 'System.Collections.Generic.List[string]'
    [void]$qLines.Add('Kategoria    | Pok. | Ocen. | Pom. | Niep. | Bez oc. | Pom.%  | Niep.% | Bez oc.%')
    [void]$qLines.Add('-------------+------+-------+------+-------+---------+--------+--------+---------')
    if ($null -ne $qual) {
        $dupBlocked = if ($null -ne $qual.PSObject.Properties['duplicateVotesBlocked']) { [int]$qual.duplicateVotesBlocked } else { 0 }
        $qualityMeta.Text = ('Zablokowane podw' + [char]0x00F3 + 'jne g' + [char]0x0142 + 'osy: ' + $dupBlocked + '  |  0 tre' + [char]0x015B + 'ci rozm' + [char]0x00F3 + 'w')
        foreach ($row in @($qual.categories)) {
            if ($null -eq $row) { continue }
            [void]$qLines.Add(('{0,-12} | {1,4} | {2,5} | {3,4} | {4,5} | {5,7} | {6,6} | {7,6} | {8,8}' -f
                [string]$row.category, [int]$row.shown, [int]$row.rated, [int]$row.helpful, [int]$row.unhelpful, [int]$row.unrated,
                (& $fmtPct $row.helpfulPctOfRated), (& $fmtPct $row.unhelpfulPctOfRated), (& $fmtPct $row.unratedPctOfShown)))
        }
        if ($null -ne $qual.overall) {
            $ov = $qual.overall
            [void]$qLines.Add('-------------+------+-------+------+-------+---------+--------+--------+---------')
            [void]$qLines.Add(('{0,-12} | {1,4} | {2,5} | {3,4} | {4,5} | {5,7} | {6,6} | {7,6} | {8,8}' -f
                'RAZEM', [int]$ov.shown, [int]$ov.rated, [int]$ov.helpful, [int]$ov.unhelpful, [int]$ov.unrated,
                (& $fmtPct $ov.helpfulPctOfRated), (& $fmtPct $ov.unhelpfulPctOfRated), (& $fmtPct $ov.unratedPctOfShown)))
        }
    } else {
        $qualityMeta.Text = 'Brak zagregowanych danych FF-309 w tej sesji.'
        [void]$qLines.Add('(brak pokazanych sugestii w bie' + [char]0x017C + [char]0x0105 + 'cej sesji)')
    }
    $qualityTb.Text = ($qLines.ToArray() -join "`n")

    $sd = if ($null -ne $StatsMessage -and $null -ne $StatsMessage.PSObject.Properties['streamDeck']) { $StatsMessage.streamDeck } else { $null }
    if ($null -ne $sd -and $sd.enabled -eq $true) {
        $originTxt = if ($sd.ready -eq $true -and $sd.origin) { [string]$sd.origin } else { 'uruchamianie / lokalny kontroler' }
        $offerTxt = if ($sd.hasOffer -eq $true) { ('tak (' + [string]$sd.offerCategory + ')') } else { 'nie' }
        $sdTb.Text = ('Bridge: aktywny (127.0.0.1)  |  Adres: ' + $originTxt + '  |  Nag' + [char]0x0142 + [char]0x00F3 + 'wek: ' + [string]$sd.header + "`n" +
            'Stan sugestii: ' + [string]$sd.suggestionsState + '  |  Aktywna propozycja: ' + $offerTxt + '  |  Ponowne pod' + [char]0x0142 + [char]0x0105 + 'czenia KVM/USB: ' + [int]$sd.kvmReconnectCount)
    } else {
        $sdTb.Text = 'Bridge Stream Deck wy' + [char]0x0142 + [char]0x0105 + 'czony w tym trybie sesji (np. profil techniczny P0).'
    }

    $detLines = New-Object 'System.Collections.Generic.List[string]'
    if (-not [string]::IsNullOrWhiteSpace($LegacySummaryText)) { [void]$detLines.Add($LegacySummaryText.Trim()) }
    if (-not [string]::IsNullOrWhiteSpace($UiResourceLine)) { [void]$detLines.Add($UiResourceLine.Trim()) }
    if ($MaxUiDelayMs -gt 0) { [void]$detLines.Add(('Maks. op' + [char]0x00F3 + [char]0x017A + 'nienie UI: ' + $MaxUiDelayMs + ' ms')) }
    $detailsTb.Text = if ($detLines.Count -gt 0) { ($detLines.ToArray() -join "`n") } else { 'Brak dodatkowych metryk sesji.' }

    $plainSummary = @(
        if ($null -ne $StatsMessage -and $null -ne $StatsMessage.PSObject.Properties['diagnosticSummary'] -and $StatsMessage.diagnosticSummary) { [string]$StatsMessage.diagnosticSummary } else { $subTb.Text },
        '',
        '=== FF-309 ===',
        $qualityTb.Text,
        '',
        '=== FF-307 ===',
        $sdTb.Text,
        '',
        '=== Sesja ===',
        $detailsTb.Text
    ) -join "`n"

    $copyBtn.Add_Click({
        try {
            if ($OnCopySummary) { [void](& $OnCopySummary $plainSummary) }
            else { [System.Windows.Clipboard]::SetText($plainSummary) }
            $feedbackTb.Text = 'Skopiowano bezpieczny raport (0 tre' + [char]0x015B + 'ci rozm' + [char]0x00F3 + 'w).'
        } catch {
            $feedbackTb.Text = 'Nie uda' + [char]0x0142 + 'o si' + [char]0x0119 + ' skopiowa' + [char]0x0107 + ' do schowka.'
        }
    }.GetNewClosure())
    $exportBtn.Add_Click({
        try {
            if ($OnExportReport) {
                [void](& $OnExportReport)
                $feedbackTb.Text = 'Zlecono eksport JSON/HTML do Reliability.'
            } else {
                $feedbackTb.Text = 'Eksport niedost' + [char]0x0119 + 'pny w trybie podgl' + [char]0x0105 + 'du.'
            }
        } catch {
            $feedbackTb.Text = 'Nie uda' + [char]0x0142 + 'o si' + [char]0x0119 + ' zleci' + [char]0x0107 + ' eksportu.'
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    if ($PassThru) {
        return [pscustomobject]@{
            Window = $win
            OverallText = $overallTb
            SubText = $subTb
            ProbesGrid = $probesGrid
            ProbeCount = $probeCount
            QualityText = $qualityTb
            StreamDeckText = $sdTb
            DetailsText = $detailsTb
            CopyBtn = $copyBtn
            ExportBtn = $exportBtn
            CloseBtn = $closeBtn
            SummaryText = $plainSummary
        }
    }
    [void]$win.ShowDialog()
    return $null
}

function global:Show-FfWpfNotionOutlineDialog {
    param(
        [string]$Title = 'Dokument Notion',
        [string]$Url = '',
        [string]$MeetingDate = '',
        [string]$Client = '',
        [object[]]$Sections = @(),
        [bool]$IsPinned = $false,
        [scriptblock]$OnOpenUrl = $null,
        [scriptblock]$OnTogglePin = $null,
        [switch]$PassThru
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Podglad dokumentu Notion"
        Width="740" Height="480" MinWidth="560" MinHeight="360"
        WindowStartupLocation="CenterScreen"
        Background="#F7F8FB" Foreground="#1D2032" FontFamily="Segoe UI">
  <Grid Margin="14">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <DockPanel Grid.Row="0" Margin="0,0,0,10">
      <StackPanel DockPanel.Dock="Right" Orientation="Horizontal">
        <Button x:Name="PinDocBtn" Content="Przypnij" Padding="10,4" Margin="0,0,6,0" Background="#EFEBFC" Foreground="#5127BB" BorderBrush="#CFC3F7" Cursor="Hand"/>
        <Button x:Name="OpenNotionBtn" Content="Otworz w Notion" Padding="10,4" Background="#6036D4" Foreground="#FFFFFF" BorderBrush="#5127BB" Cursor="Hand"/>
      </StackPanel>
      <StackPanel>
        <TextBlock x:Name="DocTitleText" Text="" FontSize="15" FontWeight="SemiBold" Foreground="#1D2032" TextTrimming="CharacterEllipsis"/>
        <TextBlock x:Name="DocMetaText" Text="" FontSize="11.5" Foreground="#545970" Margin="0,2,0,0"/>
      </StackPanel>
    </DockPanel>
    <Grid Grid.Row="1">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="220"/>
        <ColumnDefinition Width="10"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <Border Grid.Column="0" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Padding="6">
        <ListBox x:Name="OutlineList" Background="Transparent" BorderThickness="0" Foreground="#1D2032" FontSize="12"/>
      </Border>
      <Border Grid.Column="2" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="8" Padding="10">
        <ScrollViewer VerticalScrollBarVisibility="Auto">
          <TextBox x:Name="SectionBodyBox" IsReadOnly="True" TextWrapping="Wrap" Background="Transparent" BorderThickness="0" Foreground="#1D2032" FontSize="12.5"/>
        </ScrollViewer>
      </Border>
    </Grid>
    <DockPanel Grid.Row="2" Margin="0,10,0,0">
      <Button x:Name="CloseBtn" DockPanel.Dock="Right" Content="Zamknij" Padding="12,5" Background="#EFEFF4" Foreground="#32344C" BorderBrush="#DCDDE9" Cursor="Hand"/>
      <Button x:Name="CopySecBtn" DockPanel.Dock="Left" Content="Kopiuj sekcje" Padding="12,5" Background="#6036D4" Foreground="#FFFFFF" BorderBrush="#5127BB" Cursor="Hand"/>
      <TextBlock x:Name="StatusText" VerticalAlignment="Center" Margin="10,0,0,0" Foreground="#0F766E" FontSize="11.5"/>
    </DockPanel>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    Set-FfWpfWindowDarkChrome -Window $win -Light
    $docTitleText = $win.FindName('DocTitleText')
    $docMetaText = $win.FindName('DocMetaText')
    $outlineList = $win.FindName('OutlineList')
    $sectionBodyBox = $win.FindName('SectionBodyBox')
    $pinDocBtn = $win.FindName('PinDocBtn')
    $openNotionBtn = $win.FindName('OpenNotionBtn')
    $copySecBtn = $win.FindName('CopySecBtn')
    $closeBtn = $win.FindName('CloseBtn')
    $statusText = $win.FindName('StatusText')

    $docTitleText.Text = $Title
    $metaParts = @()
    if ($MeetingDate) { $metaParts += ('Data: ' + $MeetingDate) } else { $metaParts += 'brak daty' }
    if ($Client) { $metaParts += ('Klient: ' + $Client) }
    $docMetaText.Text = ($metaParts -join '  |  ')
    $pinnedState = [pscustomobject]@{ Value = [bool]$IsPinned }
    $pinDocBtn.Content = if ($pinnedState.Value) { 'Odepnij' } else { 'Przypnij' }
    if ($null -eq $OnTogglePin) { $pinDocBtn.Visibility = [System.Windows.Visibility]::Collapsed }
    if (-not $Url -or $null -eq $OnOpenUrl) { $openNotionBtn.Visibility = [System.Windows.Visibility]::Collapsed }

    $secArr = @($Sections | Where-Object { $null -ne $_ })
    foreach ($s in $secArr) {
        $lbl = if ($s.PSObject.Properties['headingPath'] -and $s.headingPath) { [string]$s.headingPath } elseif ($s.PSObject.Properties['heading'] -and $s.heading) { [string]$s.heading } else { 'Sekcja' }
        [void]$outlineList.Items.Add($lbl)
    }
    $outlineList.Add_SelectionChanged({
        $idx = $outlineList.SelectedIndex
        if ($idx -ge 0 -and $idx -lt $secArr.Count) {
            $sectionBodyBox.Text = [string]$secArr[$idx].text
        }
    }.GetNewClosure())
    if ($secArr.Count -gt 0) { $outlineList.SelectedIndex = 0 } else { $sectionBodyBox.Text = 'Brak wyodrebnionych sekcji w indeksie.' }

    $copySecBtn.Add_Click({
        try {
            if ($sectionBodyBox.Text) {
                [System.Windows.Clipboard]::SetText($sectionBodyBox.Text)
                $statusText.Text = 'Skopiowano sekcje.'
            }
        } catch {
            $statusText.Text = 'Nie udalo sie skopiowac.'
        }
    }.GetNewClosure())
    $openNotionBtn.Add_Click({
        if ($OnOpenUrl -and $Url) { & $OnOpenUrl $Url }
    }.GetNewClosure())
    $pinDocBtn.Add_Click({
        $pinnedState.Value = -not $pinnedState.Value
        $pinDocBtn.Content = if ($pinnedState.Value) { 'Odepnij' } else { 'Przypnij' }
        if ($OnTogglePin) { & $OnTogglePin $Title $pinnedState.Value }
        $statusText.Text = if ($pinnedState.Value) { 'Przypieto do ulubionych.' } else { 'Odpieto z ulubionych.' }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())
    $win.Add_PreviewKeyDown({ if ($_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close(); $_.Handled = $true } }.GetNewClosure())

    if ($PassThru) {
        return [pscustomobject]@{
            Window = $win
            OutlineList = $outlineList
            SectionBodyBox = $sectionBodyBox
            PinDocBtn = $pinDocBtn
            CopySecBtn = $copySecBtn
            OpenNotionBtn = $openNotionBtn
            CloseBtn = $closeBtn
        }
    }
    [void]$win.ShowDialog()
    return $null
}

$global:FfWpfDialogsLoaded = $true
