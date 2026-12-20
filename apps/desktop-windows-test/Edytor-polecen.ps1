#requires -version 5.1
# Command Studio v2.1 (Pure Dark WPF Window):
# search (150+), shortcut recorder + AltGr/conflict checks, Model + ReasoningEffort,
# outputMode/style/language/role/autoCopy, Notion context, duplicate, import/export, .bak rollback,
# and configurable card action hotkeys + side mouse button bindings (XButton1/XButton2).
param([string]$ConfigPath = '', [switch]$PassThru, [switch]$Embedded, $OwnerForm = $null, [scriptblock]$OnSaved)
$ErrorActionPreference = 'Stop'
# R1-10: the editor run on its own is a separate UI process; system DPI awareness before any window.
if (-not $Embedded) { . (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\DpiAwareness.ps1'); [void](Enable-FfProcessDpiAwareness) }
. (Join-Path $PSScriptRoot 'Commands.ps1')
. (Join-Path $PSScriptRoot 'WpfNotification.ps1')
Initialize-FfWpfRuntime
if (-not $Embedded) { [void](Set-FfProcessAppIdentity) }

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'commands.json'
}
$ActionShortcutsPath = Get-FirefliesActionShortcutsPath -CommandsPath $ConfigPath
try {
    $commands = New-Object Collections.ArrayList
    foreach ($c in @(Read-FirefliesCommands $ConfigPath)) { [void]$commands.Add($c) }
    $actionShortcuts = Read-FirefliesActionShortcuts -Path $ActionShortcutsPath
} catch {
    if ($PassThru) { throw }
    [void](Show-FfWpfConfirmDialog -Title 'FF Assistant' -Message ('Nie mo' + [char]0x017C + 'na odczyta' + [char]0x0107 + ' konfiguracji. Nie wprowadzono ' + [char]0x017C + 'adnych zmian.') -Buttons 'Ok' -Tone 'Warning' -OkLabel 'Zamknij')
    exit 1
}

$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant &#x2014; Polecenia i skr&#x00F3;ty"
        Width="990"
        Height="760"
        MinWidth="860"
        MinHeight="640"
        WindowStartupLocation="CenterScreen"
        Background="#F7F7FA"
        Foreground="#14141C"
        FontFamily="Segoe UI"
        SnapsToDevicePixels="True"
        UseLayoutRounding="True"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    __FF_ED_DARK_STYLES__
    <Style x:Key="FfEdPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#5830C7"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="15,7"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#6A3DE8" Offset="0"/>
            <GradientStop Color="#6A3DE8" Offset="1"/>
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
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="bd" Property="BorderBrush" Value="#47289E"/></Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="bd" Property="Opacity" Value="0.93"/><Setter TargetName="bd" Property="BorderBrush" Value="#5830C7"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="bd" Property="Opacity" Value="0.85"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfEdSecBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#3C3C4C"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#D2D2DD"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="11,6"/>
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
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="bd" Property="BorderBrush" Value="#47289E"/></Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="bd" Property="Background" Value="#F4F1FF"/><Setter TargetName="bd" Property="BorderBrush" Value="#5830C7"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="bd" Property="Background" Value="#EFEFF4"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfEdTextBox" TargetType="TextBox">
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="Foreground" Value="#14141C"/>
      <Setter Property="CaretBrush" Value="#5830C7"/>
      <Setter Property="SelectionBrush" Value="#6A3DE8"/>
      <Setter Property="BorderBrush" Value="#D2D2DD"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="9,6"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="TextBox">
            <Border x:Name="tbBd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ScrollViewer x:Name="PART_ContentHost" Focusable="False" HorizontalScrollBarVisibility="Hidden" VerticalScrollBarVisibility="Auto"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="tbBd" Property="BorderBrush" Value="#CFC3F7"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="tbBd" Property="BorderBrush" Value="#5830C7"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfEdSwitch" TargetType="CheckBox">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Foreground" Value="#3C3C4C"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <Border x:Name="track" Width="36" Height="20" CornerRadius="10" Background="#E4E4EC" BorderBrush="#D2D2DD" BorderThickness="1" Margin="0,0,8,0">
                <Ellipse x:Name="knob" Width="14" Height="14" Fill="#55556A" HorizontalAlignment="Left" Margin="2,0,2,0"/>
              </Border>
              <ContentPresenter VerticalAlignment="Center"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="track" Property="Background" Value="#6A3DE8"/>
                <Setter TargetName="track" Property="BorderBrush" Value="#5830C7"/>
                <Setter TargetName="knob" Property="Fill" Value="#FFFFFF"/>
                <Setter TargetName="knob" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="track" Property="BorderBrush" Value="#5830C7"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ListBoxItem">
      <Setter Property="Foreground" Value="#3C3C4C"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="BorderBrush" Value="Transparent"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,7"/>
      <Setter Property="Margin" Value="2,2,2,2"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ListBoxItem">
            <Border x:Name="liBd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="liBd" Property="Background" Value="#F4F1FF"/></Trigger>
              <Trigger Property="IsSelected" Value="True">
                <Setter TargetName="liBd" Property="Background" Value="#F4F1FF"/>
                <Setter TargetName="liBd" Property="BorderBrush" Value="#5830C7"/>
                <Setter Property="Foreground" Value="#14141C"/>
                <Setter Property="FontWeight" Value="SemiBold"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid Margin="18,14,18,14">
    <Grid.Background>
      <LinearGradientBrush StartPoint="0,0" EndPoint="0.3,1">
        <GradientStop Color="#F7F7FA" Offset="0"/>
        <GradientStop Color="#F7F7FA" Offset="0.6"/>
        <GradientStop Color="#F7F7FA" Offset="1"/>
      </LinearGradientBrush>
    </Grid.Background>
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Header -->
    <Grid Grid.Row="0" Margin="0,0,0,12">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center" Margin="0,0,14,0">
        <Border x:Name="EdBrandBadge" Width="30" Height="30" CornerRadius="8" Margin="0,0,10,0">
          <Border.Background>
            <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
              <GradientStop Color="#5830C7" Offset="0"/>
              <GradientStop Color="#6A3DE8" Offset="1"/>
            </LinearGradientBrush>
          </Border.Background>
        </Border>
        <TextBlock Text="Polecenia i skr&#x00F3;ty" Foreground="#14141C" FontSize="17" FontWeight="SemiBold" VerticalAlignment="Center"/>
      </StackPanel>
      <Border Grid.Row="1" Grid.Column="0" Margin="0,8,12,0" Background="#FFFFFF" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="9" Padding="3" VerticalAlignment="Center">
        <StackPanel Orientation="Horizontal">
          <Button x:Name="FfEdTabCmdsBtn" Style="{StaticResource FfEdPrimaryBtn}" Padding="11,5" Content="Polecenia" Margin="0,0,4,0"/>
          <Button x:Name="FfEdTabActionsBtn" Style="{StaticResource FfEdSecBtn}" Padding="11,5" Content="Skr&#x00F3;ty akcji i mysz"/>
        </StackPanel>
      </Border>
      <WrapPanel Grid.Row="1" Grid.Column="1" Grid.ColumnSpan="2" x:Name="FfEdTemplateBar" Orientation="Horizontal" VerticalAlignment="Center" Margin="0,8,0,-6">
        <TextBlock Text="Szablon:" Foreground="#6B6B80" VerticalAlignment="Center" Margin="0,0,7,6"/>
        <ComboBox x:Name="FfEdTemplateBox" AutomationProperties.Name="Szablon polecenia" Width="195" Margin="0,0,8,6"/>
        <Button x:Name="FfEdAddTpl" Style="{StaticResource FfEdSecBtn}" Content="Z szablonu" Margin="0,0,0,6"/>
      </WrapPanel>
      <TextBlock Grid.Column="2" x:Name="FfEdCount" Text="Polece&#x0144; w profilu: 0" Foreground="#6B6B80" FontSize="12" VerticalAlignment="Center"/>
    </Grid>

    <!-- Main 2-column Body (Tab 1: Commands) -->
    <Grid Grid.Row="1" x:Name="FfEdTabCmdsPanel">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="285"/>
        <ColumnDefinition Width="14"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <Grid.RowDefinitions>
        <RowDefinition Height="*"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>

      <!-- Left Sidebar -->
      <Border x:Name="FfEdListCard" Grid.Column="0" Background="#FFFFFF" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="12" Padding="10">
        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <Border Grid.Row="0" Background="#F7F7FA" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="8" Margin="0,0,0,6">
            <Grid>
              <TextBlock x:Name="EdSearchPlaceholder" Text="Szukaj (nazwa / skrót / treść)..." Foreground="#6B6B80" FontSize="12" Margin="10,0,10,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
              <TextBox x:Name="FfEdSearch" Background="Transparent" Foreground="#14141C" CaretBrush="#5830C7" SelectionBrush="#6A3DE8" BorderThickness="0" Padding="9,6" FontSize="12.5"/>
            </Grid>
          </Border>
          <Grid Grid.Row="1" Margin="0,0,0,6">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="4"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="4"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <ComboBox Grid.Column="0" x:Name="FfEdFilterProfile" AutomationProperties.Name="Filtruj po profilu pracy" ToolTip="Filtr profilu pracy">
              <ComboBoxItem Tag="all" Content="Profil: wszystkie"/>
              <ComboBoxItem Tag="meeting" Content="meeting"/>
              <ComboBoxItem Tag="sales" Content="sales"/>
              <ComboBoxItem Tag="delivery" Content="delivery"/>
              <ComboBoxItem Tag="executive" Content="executive"/>
            </ComboBox>
            <ComboBox Grid.Column="2" x:Name="FfEdFilterCategory" AutomationProperties.Name="Filtruj po kategorii" ToolTip="Filtr kategorii">
              <ComboBoxItem Tag="all" Content="Kat.: wszystkie"/>
              <ComboBoxItem Tag="ogólne" Content="ogólne"/>
              <ComboBoxItem Tag="podsumowanie" Content="podsumowanie"/>
              <ComboBoxItem Tag="ryzyko" Content="ryzyko"/>
              <ComboBoxItem Tag="język" Content="język"/>
              <ComboBoxItem Tag="notion" Content="notion"/>
              <ComboBoxItem Tag="ton" Content="ton"/>
            </ComboBox>
            <CheckBox Grid.Column="4" x:Name="FfEdFilterFav" Style="{StaticResource FfEdSwitch}" Content="★" ToolTip="Pokaż tylko ulubione" AutomationProperties.Name="Tylko ulubione" VerticalAlignment="Center"/>
          </Grid>
          <Border Grid.Row="2" Background="#F7F7FA" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="8" Padding="3" Margin="0,0,0,8">
            <ListBox x:Name="FfEdList" Background="Transparent" BorderThickness="0" ScrollViewer.HorizontalScrollBarVisibility="Disabled"/>
          </Border>
          <Grid Grid.Row="3" Margin="0,0,0,6">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/><ColumnDefinition Width="6"/><ColumnDefinition Width="*"/><ColumnDefinition Width="6"/><ColumnDefinition Width="*"/>
            </Grid.ColumnDefinitions>
            <Button Grid.Column="0" x:Name="FfEdAdd" Style="{StaticResource FfEdSecBtn}" Content="Dodaj"/>
            <Button Grid.Column="2" x:Name="FfEdDup" Style="{StaticResource FfEdSecBtn}" Content="Duplikuj"/>
            <Button Grid.Column="4" x:Name="FfEdRemove" Style="{StaticResource FfEdSecBtn}" Content="Usuń"/>
          </Grid>
          <Expander Grid.Row="4" x:Name="FfEdProfileActions" Foreground="#3C3C4C" AutomationProperties.Name="Operacje na profilu">
            <Expander.Header><TextBlock Text="Operacje na profilu" Foreground="#3C3C4C" FontWeight="SemiBold"/></Expander.Header>
            <StackPanel Margin="0,5,0,0">
              <Button x:Name="FfEdImport" Style="{StaticResource FfEdSecBtn}" Content="Importuj" Margin="0,0,0,4"/>
              <Button x:Name="FfEdExport" Style="{StaticResource FfEdSecBtn}" Content="Eksportuj" Margin="0,0,0,4"/>
              <Button x:Name="FfEdRollback" Style="{StaticResource FfEdSecBtn}" Content="Przywróć kopię"/>
            </StackPanel>
          </Expander>
        </Grid>
      </Border>

      <!-- Right Editor Card -->
      <Border x:Name="FfEdEditorCard" Grid.Column="2" Background="#FFFFFF" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="12" Padding="14">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel Margin="0,0,4,0">
            <TextBlock Text="Podstawowe" Foreground="#5830C7" FontWeight="SemiBold" Margin="0,0,0,10"/>
            <!-- Name -->
            <Grid Margin="0,0,0,4">
              <TextBlock Text="Nazwa" Foreground="#6B6B80" FontSize="12"/>
              <TextBlock x:Name="EdNameCounter" Text="0/80" Foreground="#6B6B80" FontSize="11.5" HorizontalAlignment="Right"/>
            </Grid>
            <TextBox x:Name="FfEdName" Style="{StaticResource FfEdTextBox}" MaxLength="80" Margin="0,0,0,10"/>

            <!-- Prompt -->
            <Grid Margin="0,0,0,4">
              <TextBlock Text="Instrukcja dla OpenAI" Foreground="#6B6B80" FontSize="12"/>
              <TextBlock x:Name="EdPromptCounter" Text="0/12000" Foreground="#6B6B80" FontSize="11.5" HorizontalAlignment="Right"/>
            </Grid>
            <TextBox x:Name="FfEdPrompt" Style="{StaticResource FfEdTextBox}" Height="96" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" MaxLength="12000" Margin="0,0,0,10"/>

            <!-- Shortcut + Enabled Switch -->
            <TextBlock Text="Skrót globalny (np. Ctrl+Alt+1, Ctrl+Alt+F12)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
            <Grid Margin="0,0,0,4">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MinWidth="100"/>
                <ColumnDefinition Width="Auto"/>
                <ColumnDefinition Width="Auto"/>
                <ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBox Grid.Column="0" x:Name="FfEdShortcut" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="1" x:Name="FfEdRecord" Style="{StaticResource FfEdSecBtn}" Content="Nagraj skrót" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdClearSc" Style="{StaticResource FfEdSecBtn}" Content="Wyczyść" Margin="0,0,12,0"/>
              <CheckBox Grid.Column="3" x:Name="FfEdEnabled" Style="{StaticResource FfEdSwitch}" Content="Polecenie włączone" VerticalAlignment="Center" HorizontalAlignment="Right"/>
            </Grid>
            <TextBlock x:Name="FfEdScWarn" Text="" Foreground="#6B6B80" FontSize="11.5" TextWrapping="Wrap" Margin="0,2,0,10"/>

            <TextBlock Text="Wynik" Foreground="#5830C7" FontWeight="SemiBold" Margin="0,0,0,8"/>
            <!-- Options Grid Row 1 & 2 -->
            <Grid Margin="0,0,0,10">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="12"/>
                <ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
              <Grid.RowDefinitions>
                <RowDefinition Height="Auto"/>
                <RowDefinition Height="Auto"/>
              </Grid.RowDefinitions>
              <StackPanel Grid.Row="0" Grid.Column="0" Margin="0,0,0,10">
                <TextBlock Text="Długość odpowiedzi" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                <ComboBox x:Name="FfEdProfile">
                  <ComboBoxItem Content="Rozszerzona (podsumowanie / tłumaczenie)"/>
                  <ComboBoxItem Content="Krótka (1–2 zdania na żywo)"/>
                </ComboBox>
              </StackPanel>
              <StackPanel Grid.Row="0" Grid.Column="2" Margin="0,0,0,10">
                <TextBlock Text="Gdzie pokazać wynik" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                <ComboBox x:Name="FfEdOutput">
                  <ComboBoxItem Content="Karta + Pełny wynik (both)"/>
                  <ComboBoxItem Content="Tylko mini-karta (widget)"/>
                  <ComboBoxItem Content="Otwórz pełny wynik (full)"/>
                </ComboBox>
              </StackPanel>
              <StackPanel Grid.Row="1" Grid.Column="0">
                <TextBlock Text="Styl odpowiedzi" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                <ComboBox x:Name="FfEdStyle">
                  <ComboBoxItem Content="Zwykły tekst (plain)"/>
                  <ComboBoxItem Content="Nagłówki i listy (structured)"/>
                  <ComboBoxItem Content="Tabela + punkty (table)"/>
                </ComboBox>
              </StackPanel>
              <Grid Grid.Row="1" Grid.Column="2">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*"/>
                  <ColumnDefinition Width="12"/>
                  <ColumnDefinition Width="Auto"/>
                </Grid.ColumnDefinitions>
                <StackPanel Grid.Column="0">
                  <TextBlock Text="Język wyniku" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                  <ComboBox x:Name="FfEdLang">
                    <ComboBoxItem Content="auto"/><ComboBoxItem Content="pl"/><ComboBoxItem Content="en"/><ComboBoxItem Content="fr"/>
                  </ComboBox>
                </StackPanel>
                <CheckBox Grid.Column="2" x:Name="FfEdAutoCopy" Style="{StaticResource FfEdSwitch}" Content="Auto-kopiuj" VerticalAlignment="Bottom" Margin="0,0,0,5"/>
              </Grid>
            </Grid>

            <Expander x:Name="FfEdAdvanced" Foreground="#3C3C4C" Margin="0,3,0,10" AutomationProperties.Name="Zaawansowane ustawienia polecenia">
              <Expander.Header><TextBlock Text="Zaawansowane: model, rola i Live" Foreground="#3C3C4C" FontWeight="SemiBold"/></Expander.Header>
              <StackPanel Margin="0,8,0,0">
                <!-- Model & Reasoning Effort Row -->
                <Grid Margin="0,0,0,10">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="12"/>
                    <ColumnDefinition Width="*"/>
                  </Grid.ColumnDefinitions>
                  <StackPanel Grid.Column="0">
                    <TextBlock Text="Model OpenAI (puste = domyślny)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <Grid>
                      <ComboBox x:Name="FfEdModel" IsEditable="True">
                        <ComboBoxItem Content="(domyślny sesji)"/>
                        <ComboBoxItem Content="gpt-5.4-nano"/>
                        <ComboBoxItem Content="gpt-5.4-mini"/>
                        <ComboBoxItem Content="gpt-5.4"/>
                        <ComboBoxItem Content="gpt-4.1-mini"/>
                        <ComboBoxItem Content="gpt-4.1"/>
                      </ComboBox>
                      <TextBlock x:Name="FfEdModelPh" Text="Domyślny (z profilu / env)" Foreground="#6B6B80" FontSize="12.5" Margin="11,0,30,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
                    </Grid>
                  </StackPanel>
                  <StackPanel Grid.Column="2">
                    <TextBlock Text="Moc modelu (rozumowanie)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdReasoning">
                      <ComboBoxItem Content="Domyślna (auto)"/>
                      <ComboBoxItem Content="Najszybsza — bez rozumowania (none)"/>
                      <ComboBoxItem Content="Lekka (low)"/>
                      <ComboBoxItem Content="Średnia (medium)"/>
                      <ComboBoxItem Content="Wysoka (high)"/>
                      <ComboBoxItem Content="Maksymalna (xhigh)"/>
                    </ComboBox>
                  </StackPanel>
                </Grid>

                <!-- Role -->
                <Grid Margin="0,0,0,10">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="136"/>
                    <ColumnDefinition Width="*"/>
                  </Grid.ColumnDefinitions>
                  <TextBlock Grid.Column="0" Text="Rola / perspektywa:" Foreground="#6B6B80" FontSize="12.5" VerticalAlignment="Center"/>
                  <ComboBox Grid.Column="1" x:Name="FfEdRoleBox" IsEditable="True">
                    <ComboBoxItem Content="Automatyczna (auto)"/>
                    <ComboBoxItem Content="Neutralna (neutral)"/>
                    <ComboBoxItem Content="Project Manager (pm)"/>
                    <ComboBoxItem Content="Service Manager (service-manager)"/>
                    <ComboBoxItem Content="PM / Service Manager (pm-sm)"/>
                    <ComboBoxItem Content="Tech Lead (tech-lead)"/>
                  </ComboBox>
                </Grid>

                <!-- Live Command Options (FF-104) -->
                <Grid Margin="0,0,0,10">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="12"/>
                    <ColumnDefinition Width="*"/>
                  </Grid.ColumnDefinitions>
                  <Grid.RowDefinitions>
                    <RowDefinition Height="Auto"/>
                    <RowDefinition Height="Auto"/>
                    <RowDefinition Height="Auto"/>
                  </Grid.RowDefinitions>
                  <StackPanel Grid.Row="0" Grid.Column="0" Margin="0,0,0,10">
                    <TextBlock Text="Szczegółowość odpowiedzi" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdLength" AutomationProperties.Name="Szczegółowość odpowiedzi">
                      <ComboBoxItem Tag="standard" Content="Standardowa (standard)"/>
                      <ComboBoxItem Tag="brief" Content="Krótka (brief)"/>
                      <ComboBoxItem Tag="detailed" Content="Rozbudowana (detailed)"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Row="0" Grid.Column="2" Margin="0,0,0,10">
                    <TextBlock Text="Tryb wyzwolenia (Live)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdTriggerMode" AutomationProperties.Name="Tryb wyzwolenia Live">
                      <ComboBoxItem Tag="manual" Content="Ręczne — podgląd/skrót (manual)"/>
                      <ComboBoxItem Tag="oneClick" Content="Jedno kliknięcie (oneClick)"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Row="1" Grid.Column="0" Margin="0,0,0,10">
                    <TextBlock Text="Okno kontekstu Live" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdWindowSeconds" AutomationProperties.Name="Okno kontekstu Live">
                      <ComboBoxItem Tag="" Content="Domyślne sesji"/>
                      <ComboBoxItem Tag="30" Content="Ostatnie 30 s"/>
                      <ComboBoxItem Tag="60" Content="Ostatnie 60 s"/>
                      <ComboBoxItem Tag="120" Content="Ostatnie 120 s"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Row="1" Grid.Column="2" Margin="0,0,0,10">
                    <TextBlock Text="Autoukrywanie karty" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdAutoHide" AutomationProperties.Name="Autoukrywanie karty">
                      <ComboBoxItem Tag="14" Content="Domyślne (14 s)"/>
                      <ComboBoxItem Tag="0" Content="Wyłączone (0 s)"/>
                      <ComboBoxItem Tag="5" Content="5 s"/>
                      <ComboBoxItem Tag="10" Content="10 s"/>
                      <ComboBoxItem Tag="20" Content="20 s"/>
                      <ComboBoxItem Tag="30" Content="30 s"/>
                      <ComboBoxItem Tag="60" Content="60 s"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Row="2" Grid.Column="0">
                    <TextBlock Text="Cooldown polecenia" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdCooldown" AutomationProperties.Name="Cooldown polecenia">
                      <ComboBoxItem Tag="" Content="Domyślny sesji"/>
                      <ComboBoxItem Tag="0" Content="0 s (wg minimum sesji)"/>
                      <ComboBoxItem Tag="5" Content="5 s"/>
                      <ComboBoxItem Tag="10" Content="10 s"/>
                      <ComboBoxItem Tag="15" Content="15 s"/>
                      <ComboBoxItem Tag="30" Content="30 s"/>
                      <ComboBoxItem Tag="60" Content="60 s"/>
                      <ComboBoxItem Tag="120" Content="120 s"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Row="2" Grid.Column="2">
                    <TextBlock Text="Maks. koszt na zapytanie (USD)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdMaxCost" AutomationProperties.Name="Maksymalny koszt polecenia">
                      <ComboBoxItem Tag="" Content="Domyślny budżet sesji"/>
                      <ComboBoxItem Tag="0.01" Content="$0.01"/>
                      <ComboBoxItem Tag="0.02" Content="$0.02"/>
                      <ComboBoxItem Tag="0.05" Content="$0.05"/>
                      <ComboBoxItem Tag="0.1" Content="$0.10"/>
                      <ComboBoxItem Tag="0.25" Content="$0.25"/>
                      <ComboBoxItem Tag="0.5" Content="$0.50"/>
                      <ComboBoxItem Tag="1" Content="$1.00"/>
                    </ComboBox>
                  </StackPanel>
                </Grid>

                <CheckBox x:Name="FfEdAutoAudio" Style="{StaticResource FfEdSwitch}" Content="Auto-audio (tylko zapis konfiguracji opt-in — odtwarzanie L3 niedostępne)" ToolTip="Zapisuje wyłącznie preferencję polecenia. Końcowe odtwarzanie audio L3 (FF-124) nie jest jeszcze aktywne w tym wydaniu." Margin="0,2,0,8"/>

                <!-- Work Profile, Category & Favorite (FF-067) -->
                <Grid Margin="0,0,0,6">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="12"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="12"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <StackPanel Grid.Column="0">
                    <TextBlock Text="Profil pracy (FF-067)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdWorkProfile" IsEditable="True" AutomationProperties.Name="Profil pracy">
                      <ComboBoxItem Content="all"/>
                      <ComboBoxItem Content="meeting"/>
                      <ComboBoxItem Content="sales"/>
                      <ComboBoxItem Content="delivery"/>
                      <ComboBoxItem Content="executive"/>
                    </ComboBox>
                  </StackPanel>
                  <StackPanel Grid.Column="2">
                    <TextBlock Text="Kategoria" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                    <ComboBox x:Name="FfEdCategory" IsEditable="True" AutomationProperties.Name="Kategoria polecenia">
                      <ComboBoxItem Content="ogólne"/>
                      <ComboBoxItem Content="podsumowanie"/>
                      <ComboBoxItem Content="ryzyko"/>
                      <ComboBoxItem Content="język"/>
                      <ComboBoxItem Content="notion"/>
                      <ComboBoxItem Content="ton"/>
                    </ComboBox>
                  </StackPanel>
                  <CheckBox Grid.Column="4" x:Name="FfEdFavorite" Style="{StaticResource FfEdSwitch}" Content="Ulubione ★" VerticalAlignment="Bottom" Margin="0,0,0,4"/>
                </Grid>
              </StackPanel>
            </Expander>

            <!-- Notion V1.1 -->
            <Border Background="#F7F7FA" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="10" Padding="10,8">
              <Grid>
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*"/>
                  <ColumnDefinition Width="Auto"/>
                  <ColumnDefinition Width="130"/>
                  <ColumnDefinition Width="Auto"/>
                  <ColumnDefinition Width="72"/>
                </Grid.ColumnDefinitions>
                <CheckBox Grid.Column="0" x:Name="FfEdUseNotion" Style="{StaticResource FfEdSwitch}" Content="Kontekst z Notion" ToolTip="Dołącz wybrane notatki jako kontekst polecenia dla OpenAI" VerticalAlignment="Center"/>
                <TextBlock Grid.Column="1" Text="Tryb:" Foreground="#6B6B80" FontSize="12" VerticalAlignment="Center" Margin="10,0,6,0"/>
                <ComboBox Grid.Column="2" x:Name="FfEdNotionMode" Margin="0,0,10,0">
                  <ComboBoxItem Content="auto"/><ComboBoxItem Content="decisions"/><ComboBoxItem Content="tasks"/><ComboBoxItem Content="risks"/><ComboBoxItem Content="reply"/>
                </ComboBox>
                <TextBlock Grid.Column="3" Text="Źródła:" Foreground="#6B6B80" FontSize="12" VerticalAlignment="Center" Margin="0,0,6,0"/>
                <ComboBox Grid.Column="4" x:Name="FfEdNotionLimit">
                  <ComboBoxItem Content="1"/><ComboBoxItem Content="2"/><ComboBoxItem Content="3"/><ComboBoxItem Content="4"/><ComboBoxItem Content="5"/><ComboBoxItem Content="6"/><ComboBoxItem Content="7"/><ComboBoxItem Content="8"/>
                </ComboBox>
              </Grid>
            </Border>
          </StackPanel>
        </ScrollViewer>
      </Border>
    </Grid>

    <!-- Tab 2: Action Hotkeys & Mouse Bindings -->
    <ScrollViewer Grid.Row="1" x:Name="FfEdTabActionsPanel" Visibility="Collapsed" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
      <StackPanel>
        <Border Background="#FFFFFF" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="12" Padding="16" Margin="0,0,0,12">
          <StackPanel>
            <Grid Margin="0,0,0,10">
              <StackPanel>
                <TextBlock Text="Skr&#x00F3;ty globalne akcji karty odpowiedzi" Foreground="#14141C" FontSize="14.5" FontWeight="SemiBold"/>
                <TextBlock Text="Dzia&#x0142;aj&#x0105; globalnie w aktywnej sesji, tak&#x017C;e gdy okno asystenta jest w trayu (wyczy&#x015B;&#x0107; pole, aby wy&#x0142;&#x0105;czy&#x0107; dany skr&#x00F3;t)." Foreground="#6B6B80" FontSize="12" Margin="0,2,0,0" TextWrapping="Wrap"/>
              </StackPanel>
              <Button x:Name="FfEdActReset" Style="{StaticResource FfEdSecBtn}" Content="Przywr&#x00F3;&#x0107; domy&#x015B;lne (Q/K/R/P/F/V)" HorizontalAlignment="Right" VerticalAlignment="Top"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Fokus w&#x0142;asnego pytania na karcie:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActAdHoc" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActAdHocRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActAdHocClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Kopiuj ostatni&#x0105; odpowied&#x017A;:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActCopy" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActCopyRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActCopyClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Pobierz aktualny fragment (Od&#x015B;wie&#x017C;):" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActRefresh" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActRefreshRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActRefreshClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Przypnij / odepnij kart&#x0119;:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActPin" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActPinRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActPinClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Otw&#x00F3;rz pe&#x0142;ny wynik:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActFull" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActFullRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActFullClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Zaznaczony tekst / schowek:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActClip" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActClipRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActClipClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>
            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Kalendarz spotka&#x0144;:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActCalendar" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActCalendarRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActCalendarClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>

            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Zatrzymaj odczyt (audio):" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActStopAudio" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActStopAudioRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActStopAudioClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>
            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Pauza / wzn&#x00F3;w Live:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActPauseLive" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActPauseLiveRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActPauseLiveClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>
            <Grid Margin="0,4,0,6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" MaxWidth="260"/><ColumnDefinition Width="190"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <TextBlock Grid.Column="0" Text="Wycisz / w&#x0142;&#x0105;cz d&#x017A;wi&#x0119;k:" Foreground="#3C3C4C" FontSize="12.5" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
              <TextBox Grid.Column="1" x:Name="FfEdActMuteAudio" Style="{StaticResource FfEdTextBox}" Margin="0,0,8,0"/>
              <Button Grid.Column="2" x:Name="FfEdActMuteAudioRec" Style="{StaticResource FfEdSecBtn}" Content="Nagraj" Margin="0,0,6,0"/>
              <Button Grid.Column="3" x:Name="FfEdActMuteAudioClr" Style="{StaticResource FfEdSecBtn}" Content="Wyczy&#x015B;&#x0107;"/>
            </Grid>
            <TextBlock x:Name="FfEdActWarn" Text="" Foreground="#6B6B80" FontSize="12" TextWrapping="Wrap" Margin="0,8,0,0"/>
          </StackPanel>
        </Border>

        <Border Background="#FFFFFF" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="12" Padding="16">
          <StackPanel>
            <TextBlock Text="Boczne przyciski myszy i Logitech" Foreground="#14141C" FontSize="14.5" FontWeight="SemiBold"/>
            <CheckBox x:Name="FfEdMouseHookChk" Style="{StaticResource FfEdSwitch}" Content="Przechwytuj boczne przyciski myszy (XButton1 / XButton2) podczas aktywnej sesji" Margin="0,10,0,12"/>
            <Grid Margin="0,0,0,10">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/><ColumnDefinition Width="14"/><ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
              <StackPanel Grid.Column="0">
                <TextBlock Text="Przycisk boczny 1 (Wstecz / Mouse4)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                <ComboBox x:Name="FfEdMouseX1">
                  <ComboBoxItem Content="Wy&#x0142;&#x0105;czony (normalna nawigacja)"/>
                  <ComboBoxItem Content="Wy&#x015B;lij domy&#x015B;ln&#x0105; podpowied&#x017A;"/>
                  <ComboBoxItem Content="Fokus w&#x0142;asnego pytania na karcie"/>
                  <ComboBoxItem Content="Pobierz aktualny fragment"/>
                  <ComboBoxItem Content="Kopiuj ostatni&#x0105; odpowied&#x017A;"/>
                  <ComboBoxItem Content="Przypnij / odepnij kart&#x0119;"/>
                  <ComboBoxItem Content="Otw&#x00F3;rz pe&#x0142;ny wynik"/>
                  <ComboBoxItem Content="Przetw&#x00F3;rz zaznaczony tekst / schowek"/>
                  <ComboBoxItem Content="Zatrzymaj odczyt (audio)"/>
                  <ComboBoxItem Content="Pauza / wzn&#x00F3;w Live"/>
                  <ComboBoxItem Content="Wycisz / w&#x0142;&#x0105;cz d&#x017A;wi&#x0119;k"/>
                </ComboBox>
              </StackPanel>
              <StackPanel Grid.Column="2">
                <TextBlock Text="Przycisk boczny 2 (Dalej / Mouse5)" Foreground="#6B6B80" FontSize="12" Margin="0,0,0,4"/>
                <ComboBox x:Name="FfEdMouseX2">
                  <ComboBoxItem Content="Wy&#x0142;&#x0105;czony (normalna nawigacja)"/>
                  <ComboBoxItem Content="Wy&#x015B;lij domy&#x015B;ln&#x0105; podpowied&#x017A;"/>
                  <ComboBoxItem Content="Fokus w&#x0142;asnego pytania na karcie"/>
                  <ComboBoxItem Content="Pobierz aktualny fragment"/>
                  <ComboBoxItem Content="Kopiuj ostatni&#x0105; odpowied&#x017A;"/>
                  <ComboBoxItem Content="Przypnij / odepnij kart&#x0119;"/>
                  <ComboBoxItem Content="Otw&#x00F3;rz pe&#x0142;ny wynik"/>
                  <ComboBoxItem Content="Przetw&#x00F3;rz zaznaczony tekst / schowek"/>
                  <ComboBoxItem Content="Zatrzymaj odczyt (audio)"/>
                  <ComboBoxItem Content="Pauza / wzn&#x00F3;w Live"/>
                  <ComboBoxItem Content="Wycisz / w&#x0142;&#x0105;cz d&#x017A;wi&#x0119;k"/>
                </ComboBox>
              </StackPanel>
            </Grid>
            <Border Background="#F7F7FA" BorderBrush="#E4E4EC" BorderThickness="1" CornerRadius="9" Padding="11,8">
              <TextBlock Foreground="#55556A" FontSize="11.5" TextWrapping="Wrap" Text="Mysz Logitech (Logi Options+ / G Hub): mo&#x017C;esz w&#x0142;&#x0105;czy&#x0107; powy&#x017C;sze przechwytywanie standardowych przycisk&#x00F3;w XButton1/XButton2 (dzia&#x0142;a wy&#x0142;&#x0105;cznie gdy sesja FF Assistant jest po&#x0142;&#x0105;czona) albo przypisa&#x0107; dowolny z powy&#x017C;szych skr&#x00F3;t&#x00F3;w Ctrl+Alt+... bezpo&#x015B;rednio w profilu aplikacji Logi Options+."/>
            </Border>
          </StackPanel>
        </Border>
      </StackPanel>
    </ScrollViewer>

    <!-- Footer -->
    <Grid Grid.Row="2" Margin="0,12,0,0">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <TextBlock Grid.Column="0" x:Name="FfEdStatus" Text="Gotowe. Zmiany zapisywane s&#x0105; bezpiecznie z kopi&#x0105; .bak." Foreground="#6B6B80" FontSize="12" TextWrapping="Wrap" VerticalAlignment="Center" Margin="0,0,12,0"/>
      <StackPanel Grid.Column="1" Orientation="Horizontal">
        <Button x:Name="FfEdDiscard" Style="{StaticResource FfEdSecBtn}" Content="Odrzu&#x0107; zmiany" Margin="0,0,8,0"/>
        <Button x:Name="FfEdSave" Style="{StaticResource FfEdPrimaryBtn}" Content="Zapisz"/>
      </StackPanel>
    </Grid>
  </Grid>
</Window>
'@

$xaml = $xaml.Replace('__FF_ED_DARK_STYLES__', (Get-FfWpfLightControlStylesXaml))
$reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
$win = [Windows.Markup.XamlReader]::Load($reader)
$brandWindowIcon = Get-FfBrandWpfImage -Size 32
if ($brandWindowIcon) { $win.Icon = $brandWindowIcon }
Set-FfWpfWindowDarkChrome -Window $win -Light
if (Get-Command Set-FfWpfClampWindowToScreen -CommandType Function -ErrorAction SilentlyContinue) {
    Set-FfWpfClampWindowToScreen -Window $win -MinW 680 -MinH 500
}
$wpfRoot = $win

$edBrandBadge = $wpfRoot.FindName('EdBrandBadge')
$templateBox = $wpfRoot.FindName('FfEdTemplateBox')
$addTemplateBtn = $wpfRoot.FindName('FfEdAddTpl')
$countBadge = $wpfRoot.FindName('FfEdCount')
$searchBox = $wpfRoot.FindName('FfEdSearch')
$searchPh = $wpfRoot.FindName('EdSearchPlaceholder')
$filterProfileBox = $wpfRoot.FindName('FfEdFilterProfile')
$filterCategoryBox = $wpfRoot.FindName('FfEdFilterCategory')
$filterFavChk = $wpfRoot.FindName('FfEdFilterFav')
$list = $wpfRoot.FindName('FfEdList')
$add = $wpfRoot.FindName('FfEdAdd')
$duplicate = $wpfRoot.FindName('FfEdDup')
$remove = $wpfRoot.FindName('FfEdRemove')
$importBtn = $wpfRoot.FindName('FfEdImport')
$exportBtn = $wpfRoot.FindName('FfEdExport')
$rollbackBtn = $wpfRoot.FindName('FfEdRollback')
$name = $wpfRoot.FindName('FfEdName')
$nameCounter = $wpfRoot.FindName('EdNameCounter')
$prompt = $wpfRoot.FindName('FfEdPrompt')
$promptCounter = $wpfRoot.FindName('EdPromptCounter')
$shortcut = $wpfRoot.FindName('FfEdShortcut')
$recordBtn = $wpfRoot.FindName('FfEdRecord')
$clearShortcutBtn = $wpfRoot.FindName('FfEdClearSc')
$enabled = $wpfRoot.FindName('FfEdEnabled')
$shortcutWarn = $wpfRoot.FindName('FfEdScWarn')
$profileBox = $wpfRoot.FindName('FfEdProfile')
$outBox = $wpfRoot.FindName('FfEdOutput')
$styleBox = $wpfRoot.FindName('FfEdStyle')
$langBox = $wpfRoot.FindName('FfEdLang')
$modelBox = $wpfRoot.FindName('FfEdModel')
$modelPh = $wpfRoot.FindName('FfEdModelPh')
$reasoningBox = $wpfRoot.FindName('FfEdReasoning')
$roleBox = $wpfRoot.FindName('FfEdRoleBox')
$lengthBox = $wpfRoot.FindName('FfEdLength')
$triggerBox = $wpfRoot.FindName('FfEdTriggerMode')
$windowBox = $wpfRoot.FindName('FfEdWindowSeconds')
$autoHideBox = $wpfRoot.FindName('FfEdAutoHide')
$cooldownBox = $wpfRoot.FindName('FfEdCooldown')
$maxCostBox = $wpfRoot.FindName('FfEdMaxCost')
$autoAudioChk = $wpfRoot.FindName('FfEdAutoAudio')
$workProfileBox = $wpfRoot.FindName('FfEdWorkProfile')
$categoryBox = $wpfRoot.FindName('FfEdCategory')
$favoriteChk = $wpfRoot.FindName('FfEdFavorite')
$autoCopyChk = $wpfRoot.FindName('FfEdAutoCopy')
$useNotionChk = $wpfRoot.FindName('FfEdUseNotion')
$notionModeBox = $wpfRoot.FindName('FfEdNotionMode')
$notionLimitBox = $wpfRoot.FindName('FfEdNotionLimit')
$status = $wpfRoot.FindName('FfEdStatus')
$discardBtn = $wpfRoot.FindName('FfEdDiscard')
$save = $wpfRoot.FindName('FfEdSave')
$tabCmdsBtn = $wpfRoot.FindName('FfEdTabCmdsBtn')
$tabActionsBtn = $wpfRoot.FindName('FfEdTabActionsBtn')
$tabCmdsPanel = $wpfRoot.FindName('FfEdTabCmdsPanel')
$tabActionsPanel = $wpfRoot.FindName('FfEdTabActionsPanel')
$templateBar = $wpfRoot.FindName('FfEdTemplateBar')
$actResetBtn = $wpfRoot.FindName('FfEdActReset')
$actWarn = $wpfRoot.FindName('FfEdActWarn')
$actAdHocBox = $wpfRoot.FindName('FfEdActAdHoc')
$actCopyBox = $wpfRoot.FindName('FfEdActCopy')
$actRefreshBox = $wpfRoot.FindName('FfEdActRefresh')
$actPinBox = $wpfRoot.FindName('FfEdActPin')
$actFullBox = $wpfRoot.FindName('FfEdActFull')
$actClipBox = $wpfRoot.FindName('FfEdActClip')
$actCalendarBox = $wpfRoot.FindName('FfEdActCalendar')
$actAdHocRec = $wpfRoot.FindName('FfEdActAdHocRec')
$actCopyRec = $wpfRoot.FindName('FfEdActCopyRec')
$actRefreshRec = $wpfRoot.FindName('FfEdActRefreshRec')
$actPinRec = $wpfRoot.FindName('FfEdActPinRec')
$actFullRec = $wpfRoot.FindName('FfEdActFullRec')
$actClipRec = $wpfRoot.FindName('FfEdActClipRec')
$actCalendarRec = $wpfRoot.FindName('FfEdActCalendarRec')
$actAdHocClr = $wpfRoot.FindName('FfEdActAdHocClr')
$actCopyClr = $wpfRoot.FindName('FfEdActCopyClr')
$actRefreshClr = $wpfRoot.FindName('FfEdActRefreshClr')
$actPinClr = $wpfRoot.FindName('FfEdActPinClr')
$actFullClr = $wpfRoot.FindName('FfEdActFullClr')
$actClipClr = $wpfRoot.FindName('FfEdActClipClr')
$actCalendarClr = $wpfRoot.FindName('FfEdActCalendarClr')
$actStopAudioBox = $wpfRoot.FindName('FfEdActStopAudio'); $actStopAudioRec = $wpfRoot.FindName('FfEdActStopAudioRec'); $actStopAudioClr = $wpfRoot.FindName('FfEdActStopAudioClr')
$actPauseLiveBox = $wpfRoot.FindName('FfEdActPauseLive'); $actPauseLiveRec = $wpfRoot.FindName('FfEdActPauseLiveRec'); $actPauseLiveClr = $wpfRoot.FindName('FfEdActPauseLiveClr')
$actMuteAudioBox = $wpfRoot.FindName('FfEdActMuteAudio'); $actMuteAudioRec = $wpfRoot.FindName('FfEdActMuteAudioRec'); $actMuteAudioClr = $wpfRoot.FindName('FfEdActMuteAudioClr')
$mouseHookChk = $wpfRoot.FindName('FfEdMouseHookChk')
$mouseX1Box = $wpfRoot.FindName('FfEdMouseX1')
$mouseX2Box = $wpfRoot.FindName('FfEdMouseX2')

Set-FfBrandBadge -Badge $edBrandBadge
Set-FfWpfBtnIconText -Button $addTemplateBtn -IconName 'plus' -Text 'Z szablonu' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $add -IconName 'plus' -Text 'Dodaj' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $duplicate -IconName 'copy' -Text 'Duplikuj' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $remove -IconName 'trash' -Text 'Usuń' -IconHex '#B4232A' -IconSize 11.5
Set-FfWpfBtnIconText -Button $importBtn -IconName 'folder' -Text 'Importuj profil' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $exportBtn -IconName 'folder' -Text 'Eksportuj profil' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $rollbackBtn -IconName 'undo' -Text 'Przywróć kopię zapasową' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $recordBtn -IconName 'wave' -Text 'Nagraj skrót' -IconHex '#5830C7' -IconSize 11.5
Set-FfWpfBtnIconText -Button $clearShortcutBtn -IconName 'close' -Text 'Wyczyść' -IconHex '#55556A' -IconSize 11
Set-FfWpfBtnIconText -Button $discardBtn -IconName 'undo' -Text 'Odrzuć zmiany' -IconHex '#55556A' -IconSize 11.5
Set-FfWpfBtnIconText -Button $save -IconName 'check' -Text 'Zapisz' -IconHex '#FFFFFF' -IconSize 12.5
foreach ($rb in @($actAdHocRec, $actCopyRec, $actRefreshRec, $actPinRec, $actFullRec, $actClipRec, $actCalendarRec, $actStopAudioRec, $actPauseLiveRec, $actMuteAudioRec)) {
    Set-FfWpfBtnIconText -Button $rb -IconName 'wave' -Text 'Nagraj' -IconHex '#5830C7' -IconSize 11
}

$builtinTemplates = @(Get-FirefliesCommandTemplates)
foreach ($tpl in $builtinTemplates) {
    $cbi = New-Object System.Windows.Controls.ComboBoxItem
    $cbi.Content = [string]$tpl.Name
    [void]$templateBox.Items.Add($cbi)
}
if ($templateBox.Items.Count -gt 0) { $templateBox.SelectedIndex = 0 }

$fgMutedBrush = New-FfWpfBrush '#6B6B80'
$fgAccentBrush = New-FfWpfBrush '#5830C7'
$fgErrBrush = New-FfWpfBrush '#B4232A'

$edState = [pscustomobject]@{
    Updating = $false
    Current = -1
    Dirty = $false
    Recording = $false
    RecordBox = $null
    RecordBtn = $null
    RecordDefaultText = 'Nagraj skr' + [char]0x00F3 + 't'
    ActiveTab = 'commands'
    VisibleIndices = (New-Object Collections.ArrayList)
}

$mouseActionOrder = @(Get-FirefliesAllowedMouseActions)
$actionFieldMap = @(
    @{ prop = 'adhocFocus';      label = ('Fokus w' + [char]0x0142 + 'asnego pytania'); box = $actAdHocBox;    rec = $actAdHocRec;    clr = $actAdHocClr }
    @{ prop = 'copyAnswer';      label = ('Kopiuj odpowied' + [char]0x017A);            box = $actCopyBox;     rec = $actCopyRec;     clr = $actCopyClr }
    @{ prop = 'refreshCapture';  label = 'Pobierz aktualny fragment';                   box = $actRefreshBox;  rec = $actRefreshRec;  clr = $actRefreshClr }
    @{ prop = 'togglePin';       label = ('Przypnij / odepnij kart' + [char]0x0119);   box = $actPinBox;      rec = $actPinRec;      clr = $actPinClr }
    @{ prop = 'openFull';        label = ('Pe' + [char]0x0142 + 'ny wynik');            box = $actFullBox;     rec = $actFullRec;     clr = $actFullClr }
    @{ prop = 'clipboardAssist'; label = 'Zaznaczony tekst / schowek';                  box = $actClipBox;     rec = $actClipRec;     clr = $actClipClr }
    @{ prop = 'openCalendar'; label = 'Kalendarz spotkan'; box = $actCalendarBox; rec = $actCalendarRec; clr = $actCalendarClr }
    @{ prop = 'stopAudio'; label = 'Zatrzymaj odczyt (audio)'; box = $actStopAudioBox; rec = $actStopAudioRec; clr = $actStopAudioClr }
    @{ prop = 'pauseLive'; label = ('Pauza / wzn' + [char]0x00F3 + 'w Live'); box = $actPauseLiveBox; rec = $actPauseLiveRec; clr = $actPauseLiveClr }
    @{ prop = 'muteAudio'; label = ('Wycisz / w' + [char]0x0142 + [char]0x0105 + 'cz d' + [char]0x017A + 'wi' + [char]0x0119 + 'k'); box = $actMuteAudioBox; rec = $actMuteAudioRec; clr = $actMuteAudioClr }
)

$setStatusMsg = {
    param([string]$Msg, $Brush = $null)
    if ($null -eq $Brush) { $Brush = $fgMutedBrush }
    $status.Foreground = $Brush
    $status.Text = $Msg
}.GetNewClosure()

$findComboIdx = {
    param($combo, [string]$val)
    for ($ci = 0; $ci -lt $combo.Items.Count; $ci++) {
        $item = $combo.Items[$ci]
        $txt = if ($item -is [System.Windows.Controls.ComboBoxItem]) { [string]$item.Content } else { [string]$item }
        if ($txt -ceq $val) { return $ci }
    }
    return -1
}.GetNewClosure()

$getComboVal = {
    param($combo, [string]$fallback = '')
    if ($combo.IsEditable) { return [string]$combo.Text }
    if ($combo.SelectedIndex -ge 0) {
        $item = $combo.SelectedItem
        if ($item -is [System.Windows.Controls.ComboBoxItem]) { return [string]$item.Content }
        return [string]$item
    }
    return $fallback
}.GetNewClosure()

$getComboTag = {
    param($combo, [string]$fallback = '')
    if ($null -ne $combo -and $combo.SelectedIndex -ge 0 -and
        $combo.SelectedItem -is [System.Windows.Controls.ComboBoxItem] -and
        $null -ne $combo.SelectedItem.Tag) {
        return [string]$combo.SelectedItem.Tag
    }
    return $fallback
}.GetNewClosure()

$setComboTag = {
    param($combo, [string]$tagVal, [string]$customLabel = '')
    if ($null -eq $combo) { return }
    for ($rm = $combo.Items.Count - 1; $rm -ge 0; $rm--) {
        $it = $combo.Items[$rm]
        if ($it -is [System.Windows.Controls.ComboBoxItem] -and $it.Uid -ceq 'ff-custom-tag') {
            $combo.Items.RemoveAt($rm)
        }
    }
    for ($ci = 0; $ci -lt $combo.Items.Count; $ci++) {
        $it = $combo.Items[$ci]
        if ($it -is [System.Windows.Controls.ComboBoxItem] -and [string]$it.Tag -ceq $tagVal) {
            $combo.SelectedIndex = $ci
            return
        }
    }
    if ($tagVal) {
        $cItem = New-Object System.Windows.Controls.ComboBoxItem
        $cItem.Uid = 'ff-custom-tag'
        $cItem.Tag = $tagVal
        $cItem.Content = $(if ($customLabel) { $customLabel } else { $tagVal })
        [void]$combo.Items.Add($cItem)
        $combo.SelectedIndex = $combo.Items.Count - 1
    } else {
        $combo.SelectedIndex = 0
    }
}.GetNewClosure()

$getActionShortcutsDraft = {
    $x1Idx = [Math]::Max(0, [Math]::Min($mouseActionOrder.Count - 1, [int]$mouseX1Box.SelectedIndex))
    $x2Idx = [Math]::Max(0, [Math]::Min($mouseActionOrder.Count - 1, [int]$mouseX2Box.SelectedIndex))
    ConvertTo-NormalizedFirefliesActionShortcuts ([pscustomobject]@{
        adhocFocus = [string]$actAdHocBox.Text
        copyAnswer = [string]$actCopyBox.Text
        refreshCapture = [string]$actRefreshBox.Text
        togglePin = [string]$actPinBox.Text
        openFull = [string]$actFullBox.Text
        openCalendar = [string]$actCalendarBox.Text
        clipboardAssist = [string]$actClipBox.Text
        stopAudio = [string]$actStopAudioBox.Text
        pauseLive = [string]$actPauseLiveBox.Text
        muteAudio = [string]$actMuteAudioBox.Text
        mouseHookEnabled = [bool]$mouseHookChk.IsChecked
        mouseXButton1 = [string]$mouseActionOrder[$x1Idx]
        mouseXButton2 = [string]$mouseActionOrder[$x2Idx]
    })
}.GetNewClosure()

$loadActionFields = {
    param($cfgObj)
    $norm = ConvertTo-NormalizedFirefliesActionShortcuts $cfgObj
    $edState.Updating = $true
    try {
        foreach ($row in $actionFieldMap) {
            $row.box.Text = [string]$norm.($row.prop)
        }
        $mouseHookChk.IsChecked = [bool]$norm.mouseHookEnabled
        $idx1 = [Array]::IndexOf($mouseActionOrder, [string]$norm.mouseXButton1)
        $idx2 = [Array]::IndexOf($mouseActionOrder, [string]$norm.mouseXButton2)
        $mouseX1Box.SelectedIndex = if ($idx1 -ge 0) { $idx1 } else { 0 }
        $mouseX2Box.SelectedIndex = if ($idx2 -ge 0) { $idx2 } else { 0 }
    } finally {
        $edState.Updating = $false
    }
}.GetNewClosure()

$saveActionFields = {
    return (& $getActionShortcutsDraft)
}.GetNewClosure()

$updateValidation = {
    $nameCounter.Text = ([string]$name.Text.Length) + '/80'
    $promptCounter.Text = ([string]$prompt.Text.Length) + '/12000'
    $activeCmdId = if ($edState.Current -ge 0 -and $edState.Current -lt $commands.Count) { [string]$commands[$edState.Current].Id } else { '' }
    $warn = Get-FirefliesShortcutWarning -Shortcut $shortcut.Text -Commands @($commands.ToArray()) -ExcludeId $activeCmdId
    $draftActions = & $getActionShortcutsDraft
    $actConflictLabel = ''
    if ($warn.valid -and $warn.normalized) {
        $uNorm = $warn.normalized.ToUpperInvariant()
        foreach ($row in $actionFieldMap) {
            $aSc = (ConvertTo-NormalizedFirefliesShortcut ([string]$draftActions.($row.prop))).ToUpperInvariant()
            if ($aSc -and $aSc -eq $uNorm) { $actConflictLabel = $row.label; break }
        }
    }
    $shortcutWarn.Foreground = $fgMutedBrush
    if (-not $warn.valid) {
        $shortcutWarn.Foreground = $fgErrBrush
        $shortcutWarn.Text = 'Nieprawidłowy format. Użyj Ctrl+Alt+(Shift)+F1..F24 lub A..Z / 0..9.'
    } elseif ($warn.conflictName) {
        $shortcutWarn.Foreground = $fgErrBrush
        $shortcutWarn.Text = 'Konflikt: skrót ' + $warn.normalized + ' używa aktywne polecenie „' + $warn.conflictName + '”.'
    } elseif ($actConflictLabel) {
        $shortcutWarn.Foreground = $fgErrBrush
        $shortcutWarn.Text = 'Konflikt: skr' + [char]0x00F3 + 't ' + $warn.normalized + ' jest przypisany do akcji karty (' + $actConflictLabel + ').'
    } elseif ($warn.altGr) {
        $shortcutWarn.Text = 'Uwaga: Ctrl+Alt+litera w polskim układzie koliduje z AltGr (rozważ Ctrl+Alt+cyfra lub F1..F12).'
    } else {
        $shortcutWarn.Text = if ($warn.normalized) { 'Skrót poprawny: ' + $warn.normalized } else { 'Brak skrótu (dostępne z listy / pigułek).' }
    }
    if ($null -ne $actWarn) {
        $snapCmds = New-Object Collections.ArrayList
        for ($ci = 0; $ci -lt $commands.Count; $ci++) {
            if ($ci -eq $edState.Current) {
                [void]$snapCmds.Add([pscustomobject]@{ Id = [string]$commands[$ci].Id; Name = $name.Text; Shortcut = $shortcut.Text; Enabled = [bool]$enabled.IsChecked })
            } else {
                [void]$snapCmds.Add($commands[$ci])
            }
        }
        try {
            [void](Assert-FirefliesActionShortcuts -ActionShortcuts $draftActions -Commands @($snapCmds.ToArray()))
            $altGrList = @()
            foreach ($row in $actionFieldMap) {
                $v = [string]$draftActions.($row.prop)
                if ($v -match '^Ctrl\+Alt\+[A-Z]$') { $altGrList += $v }
            }
            $actWarn.Foreground = $fgMutedBrush
            if ($altGrList.Count -gt 0) {
                $actWarn.Text = 'Wszystkie skr' + [char]0x00F3 + 'ty akcji s' + [char]0x0105 + ' unikalne. Uwaga AltGr (polskie znaki): ' + ($altGrList -join ', ') + '.'
            } else {
                $actWarn.Text = 'Wszystkie skr' + [char]0x00F3 + 'ty akcji s' + [char]0x0105 + ' unikalne i gotowe do zapisu.'
            }
        } catch {
            $actWarn.Foreground = $fgErrBrush
            $actWarn.Text = [string]$_.Exception.Message
        }
    }
    $countBadge.Text = 'Poleceń w profilu: ' + $commands.Count + $(if ($edState.Dirty) { '  |  Niezapisane zmiany' } else { '' })
}.GetNewClosure()

$saveFields = {
    if ($edState.Current -ge 0 -and $edState.Current -lt $commands.Count) {
        $c = $commands[$edState.Current]
        $normShortcut = ConvertTo-NormalizedFirefliesShortcut $shortcut.Text
        $shortcut.Text = $normShortcut
        $c.Name = $name.Text
        $c.Prompt = $prompt.Text
        $c.Shortcut = $normShortcut
        $c.Enabled = [bool]$enabled.IsChecked
        $pVal = if ($profileBox.SelectedIndex -eq 1) { 'short' } else { 'extended' }
        $oVal = switch ($outBox.SelectedIndex) { 1 { 'widget' } 2 { 'full' } default { 'both' } }
        $sVal = switch ($styleBox.SelectedIndex) { 1 { 'structured' } 2 { 'table' } default { 'plain' } }
        $lVal = & $getComboVal $langBox 'auto'
        $acVal = [bool]$autoCopyChk.IsChecked
        $rVal = ConvertTo-NormalizedFirefliesRole ([string]$roleBox.Text)
        $mVal = ConvertTo-NormalizedFirefliesModel ([string]$modelBox.Text)
        $eVal = switch ($reasoningBox.SelectedIndex) { 1 { 'none' } 2 { 'low' } 3 { 'medium' } 4 { 'high' } 5 { 'xhigh' } default { 'auto' } }
        $unVal = [bool]$useNotionChk.IsChecked
        $nmVal = & $getComboVal $notionModeBox 'auto'
        $nlVal = [int](& $getComboVal $notionLimitBox '5')
        $lenVal = & $getComboTag $lengthBox 'standard'
        $trigVal = & $getComboTag $triggerBox 'manual'
        $winStr = & $getComboTag $windowBox ''
        $winVal = if ($winStr -match '^(30|60|120)$') { [int]$winStr } else { $null }
        $hideStr = & $getComboTag $autoHideBox '14'
        $hideInt = 14
        [void][int]::TryParse($hideStr, [ref]$hideInt)
        $coolStr = & $getComboTag $cooldownBox ''
        $coolInt = 0
        $coolVal = if ($coolStr -ne '' -and [int]::TryParse($coolStr, [ref]$coolInt)) { $coolInt } else { $null }
        $costStr = & $getComboTag $maxCostBox ''
        $costDouble = 0.0
        $costVal = if ($costStr -ne '' -and [double]::TryParse($costStr, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$costDouble) -and $costDouble -gt 0) { [math]::Round($costDouble, 4) } else { $null }
        $aaVal = [bool]$autoAudioChk.IsChecked
        $wpVal = ConvertTo-NormalizedFirefliesTag ([string]$workProfileBox.Text) 'all'
        $catVal = ConvertTo-NormalizedFirefliesTag ([string]$categoryBox.Text) 'ogólne'
        $favVal = [bool]$favoriteChk.IsChecked
        foreach ($kv in @{ Profile = $pVal; OutputMode = $oVal; Style = $sVal; Language = $lVal; Length = $lenVal; TriggerMode = $trigVal; WindowSeconds = $winVal; AutoHideSeconds = $hideInt; CooldownSeconds = $coolVal; MaxCostUsd = $costVal; AutoAudio = $aaVal; WorkProfile = $wpVal; Category = $catVal; Favorite = $favVal; Role = $rVal; Model = $mVal; ReasoningEffort = $eVal; AutoCopy = $acVal; UseNotion = $unVal; NotionMode = $nmVal; NotionLimit = $nlVal }.GetEnumerator()) {
            if ($null -eq $c.PSObject.Properties[$kv.Key]) { $c | Add-Member -NotePropertyName $kv.Key -NotePropertyValue $kv.Value }
            else { $c.($kv.Key) = $kv.Value }
        }
    }
}.GetNewClosure()

$loadSelected = {
    $edState.Updating = $true
    try {
        if ($edState.Current -ge 0 -and $edState.Current -lt $commands.Count) {
            $c = ConvertTo-NormalizedFirefliesCommand $commands[$edState.Current]
            $commands[$edState.Current] = $c
            $name.Text = $c.Name
            $prompt.Text = $c.Prompt
            $shortcut.Text = $c.Shortcut
            $enabled.IsChecked = [bool]$c.Enabled
            $profileBox.SelectedIndex = if ($c.Profile -eq 'short') { 1 } else { 0 }
            $outBox.SelectedIndex = switch ($c.OutputMode) { 'widget' { 1 } 'full' { 2 } default { 0 } }
            $styleBox.SelectedIndex = switch ($c.Style) { 'structured' { 1 } 'table' { 2 } default { 0 } }
            $li = & $findComboIdx $langBox ([string]$c.Language)
            $langBox.SelectedIndex = if ($li -ge 0) { $li } else { 0 }
            $modelBox.Text = [string]$c.Model
            if ($null -ne $modelPh) {
                $modelPh.Visibility = if ([string]::IsNullOrWhiteSpace([string]$modelBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            }
            $reasoningBox.SelectedIndex = switch ([string]$c.ReasoningEffort) {
                'none' { 1 } 'low' { 2 } 'medium' { 3 } 'high' { 4 } 'xhigh' { 5 } default { 0 }
            }
            $roleIdx = switch ([string]$c.Role) {
                'auto' { 0 } 'neutral' { 1 } 'pm' { 2 } 'service-manager' { 3 } 'pm-sm' { 4 } 'tech-lead' { 5 } default { -1 }
            }
            if ($roleIdx -ge 0) { $roleBox.SelectedIndex = $roleIdx }
            else { $roleBox.SelectedIndex = -1; $roleBox.Text = [string]$c.Role }
            $autoCopyChk.IsChecked = [bool]$c.AutoCopy
            & $setComboTag $lengthBox ([string]$c.Length) ([string]$c.Length)
            & $setComboTag $triggerBox ([string]$c.TriggerMode) ([string]$c.TriggerMode)
            $winTag = if ($null -ne $c.WindowSeconds) { [string]$c.WindowSeconds } else { '' }
            & $setComboTag $windowBox $winTag $(if ($winTag) { "$winTag s" } else { '' })
            $hideTag = [string]$c.AutoHideSeconds
            & $setComboTag $autoHideBox $hideTag ("$hideTag s")
            $coolTag = if ($null -ne $c.CooldownSeconds) { [string]$c.CooldownSeconds } else { '' }
            & $setComboTag $cooldownBox $coolTag $(if ($coolTag) { "$coolTag s" } else { '' })
            $costTag = if ($null -ne $c.MaxCostUsd) { ([double]$c.MaxCostUsd).ToString([System.Globalization.CultureInfo]::InvariantCulture) } else { '' }
            & $setComboTag $maxCostBox $costTag $(if ($costTag) { "`$$costTag" } else { '' })
            $autoAudioChk.IsChecked = [bool]$c.AutoAudio
            $workProfileBox.Text = [string]$c.WorkProfile
            $categoryBox.Text = [string]$c.Category
            $favoriteChk.IsChecked = [bool]$c.Favorite
            $useNotionChk.IsChecked = [bool]$c.UseNotion
            $nmi = & $findComboIdx $notionModeBox ([string]$c.NotionMode)
            $notionModeBox.SelectedIndex = if ($nmi -ge 0) { $nmi } else { 0 }
            $nli = & $findComboIdx $notionLimitBox ([string]$c.NotionLimit)
            $notionLimitBox.SelectedIndex = if ($nli -ge 0) { $nli } else { 4 }
        }
    } finally { $edState.Updating = $false }
    & $updateValidation
}.GetNewClosure()

$refreshList = {
    param([int]$targetModelIndex)
    $edState.Updating = $true
    $list.Items.Clear()
    $edState.VisibleIndices.Clear()
    $q = ([string]$searchBox.Text).Trim()
    $fWp = (& $getComboTag $filterProfileBox 'all').ToLowerInvariant()
    $fCat = (& $getComboTag $filterCategoryBox 'all').ToLowerInvariant()
    $fFav = [bool]$filterFavChk.IsChecked
    $selListIdx = -1
    for ($i = 0; $i -lt $commands.Count; $i++) {
        $c = $commands[$i]
        $cWp = (ConvertTo-NormalizedFirefliesTag ([string]$c.WorkProfile) 'all').ToLowerInvariant()
        $cCat = (ConvertTo-NormalizedFirefliesTag ([string]$c.Category) 'ogólne').ToLowerInvariant()
        if ($fWp -ne 'all' -and $cWp -ne 'all' -and $cWp -ne $fWp) { continue }
        if ($fCat -ne 'all' -and $cCat -ne $fCat) { continue }
        if ($fFav -and -not [bool]$c.Favorite) { continue }
        if ($q) {
            $hay = ([string]$c.Name + ' ' + [string]$c.Shortcut + ' ' + [string]$c.Id + ' ' + [string]$c.Role + ' ' + [string]$c.Model + ' ' + [string]$c.WorkProfile + ' ' + [string]$c.Category + ' ' + [string]$c.Prompt)
            if ($hay.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
        }
        [void]$edState.VisibleIndices.Add($i)
        $favPrefix = if ($c.Favorite) { '★ ' } else { '' }
        $prefix = if ($c.Enabled) { '' } else { '[wył.] ' }
        $lbl = $favPrefix + $prefix + [string]$c.Name
        if ($c.Shortcut) { $lbl += ' [' + [string]$c.Shortcut + ']' }
        [void]$list.Items.Add($lbl)
        if ($i -eq $targetModelIndex) { $selListIdx = $list.Items.Count - 1 }
    }
    $edState.Updating = $false
    if ($selListIdx -ge 0) { $list.SelectedIndex = $selListIdx }
    elseif ($list.Items.Count -gt 0) { $list.SelectedIndex = 0 }
    else { $edState.Current = -1 }
    if ($list.SelectedIndex -ge 0) {
        $edState.Current = [int]$edState.VisibleIndices[$list.SelectedIndex]
        & $loadSelected
    }
    & $updateValidation
}.GetNewClosure()

$markDirty = {
    if (-not $edState.Updating) {
        $edState.Dirty = $true
        & $updateValidation
    }
}.GetNewClosure()

$name.Add_TextChanged($markDirty)
$prompt.Add_TextChanged($markDirty)
$shortcut.Add_TextChanged($markDirty)
$enabled.Add_Checked($markDirty); $enabled.Add_Unchecked($markDirty)
$autoCopyChk.Add_Checked($markDirty); $autoCopyChk.Add_Unchecked($markDirty)
$autoAudioChk.Add_Checked($markDirty); $autoAudioChk.Add_Unchecked($markDirty)
$favoriteChk.Add_Checked($markDirty); $favoriteChk.Add_Unchecked($markDirty)
$useNotionChk.Add_Checked($markDirty); $useNotionChk.Add_Unchecked($markDirty)
foreach ($cb in @($profileBox, $outBox, $styleBox, $langBox, $modelBox, $reasoningBox, $roleBox, $lengthBox, $triggerBox, $windowBox, $autoHideBox, $cooldownBox, $maxCostBox, $notionModeBox, $notionLimitBox, $workProfileBox, $categoryBox)) {
    $cb.Add_SelectionChanged($markDirty)
}
$workProfileBox.AddHandler([System.Windows.Controls.Primitives.TextBoxBase]::TextChangedEvent, [System.Windows.Controls.TextChangedEventHandler]$markDirty)
$categoryBox.AddHandler([System.Windows.Controls.Primitives.TextBoxBase]::TextChangedEvent, [System.Windows.Controls.TextChangedEventHandler]$markDirty)
foreach ($fcb in @($filterProfileBox, $filterCategoryBox)) {
    $fcb.Add_SelectionChanged({ & $refreshList $edState.Current }.GetNewClosure())
}
$filterFavChk.Add_Checked({ & $refreshList $edState.Current }.GetNewClosure())
$filterFavChk.Add_Unchecked({ & $refreshList $edState.Current }.GetNewClosure())
$syncModelPh = {
    if ($null -ne $modelPh) {
        $modelPh.Visibility = if ([string]::IsNullOrWhiteSpace([string]$modelBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    }
}.GetNewClosure()
$modelBox.Add_SelectionChanged($syncModelPh)
$modelBox.AddHandler([System.Windows.Controls.Primitives.TextBoxBase]::TextChangedEvent, [System.Windows.Controls.TextChangedEventHandler]{
    & $syncModelPh
    & $markDirty $args[0] $args[1]
}.GetNewClosure())
$roleBox.AddHandler([System.Windows.Controls.Primitives.TextBoxBase]::TextChangedEvent, [System.Windows.Controls.TextChangedEventHandler]$markDirty)

$stopRecording = {
    param([bool]$Silent = $true)
    if (-not $edState.Recording) { return }
    $prevBtn = $edState.RecordBtn
    $prevDef = $edState.RecordDefaultText
    $edState.Recording = $false
    $edState.RecordBox = $null
    $edState.RecordBtn = $null
    if ($null -ne $prevBtn) {
        $sz = if ($prevBtn -eq $recordBtn) { 11.5 } else { 11 }
        Set-FfWpfBtnIconText -Button $prevBtn -IconName 'wave' -Text $prevDef -IconHex '#5830C7' -IconSize $sz
    }
    if (-not $Silent) {
        & $setStatusMsg ('Zatrzymano nagrywanie skr' + [char]0x00F3 + 'tu.') $fgMutedBrush
    }
}.GetNewClosure()

$toggleRecordTarget = {
    param($targetBox, $targetBtn, [string]$defaultText)
    if ($edState.Recording -and [object]::ReferenceEquals($edState.RecordBtn, $targetBtn)) {
        & $stopRecording $false
        return
    }
    & $stopRecording $true
    $edState.Recording = $true
    $edState.RecordBox = $targetBox
    $edState.RecordBtn = $targetBtn
    $edState.RecordDefaultText = $defaultText
    $sz = if ($targetBtn -eq $recordBtn) { 11.5 } else { 11 }
    Set-FfWpfBtnIconText -Button $targetBtn -IconName 'wave' -Text 'Nasluch (Esc)' -IconHex '#FFFFFF' -IconSize $sz
    & $setStatusMsg ('Naci' + [char]0x015B + 'nij kombinacj' + [char]0x0119 + ' Ctrl+Alt+(Shift)+klawisz (F1..F24, A..Z, 0..9). Esc anuluje.') $fgAccentBrush
}.GetNewClosure()

$switchTab = {
    param([string]$TabName = 'commands')
    & $stopRecording $true
    if ($TabName -ceq 'actions') {
        $edState.ActiveTab = 'actions'
        $tabCmdsPanel.Visibility = [System.Windows.Visibility]::Collapsed
        $tabActionsPanel.Visibility = [System.Windows.Visibility]::Visible
        $templateBar.Visibility = [System.Windows.Visibility]::Collapsed
        $tabCmdsBtn.Style = $win.TryFindResource('FfEdSecBtn')
        $tabActionsBtn.Style = $win.TryFindResource('FfEdPrimaryBtn')
    } else {
        $edState.ActiveTab = 'commands'
        $tabActionsPanel.Visibility = [System.Windows.Visibility]::Collapsed
        $tabCmdsPanel.Visibility = [System.Windows.Visibility]::Visible
        $templateBar.Visibility = [System.Windows.Visibility]::Visible
        $tabCmdsBtn.Style = $win.TryFindResource('FfEdPrimaryBtn')
        $tabActionsBtn.Style = $win.TryFindResource('FfEdSecBtn')
    }
    & $updateValidation
}.GetNewClosure()

$tabCmdsBtn.Add_Click({ & $switchTab 'commands' }.GetNewClosure())
$tabActionsBtn.Add_Click({ & $switchTab 'actions' }.GetNewClosure())

# Embedded in the main window the editor gets about 700-800 DIP. Two fixed columns
# (285 DIP list + editor) clipped the shortcut row there, so below 880 DIP the command
# list sits above the editor in one column.
$cmdsListCard = $wpfRoot.FindName('FfEdListCard')
$cmdsEditorCard = $wpfRoot.FindName('FfEdEditorCard')
$cmdsHeaderGrid = $templateBar.Parent
while ($cmdsHeaderGrid.RowDefinitions.Count -lt 3) { $cmdsHeaderGrid.RowDefinitions.Add((New-Object System.Windows.Controls.RowDefinition -Property @{ Height = [System.Windows.GridLength]::Auto })) }
$cmdsLayout = @{ Narrow = $null }
$applyCmdsLayout = {
    param([double]$Width)
    if ($Width -le 0) { return }
    $narrow = $Width -lt 880
    if ($cmdsLayout.Narrow -eq $narrow) { return }
    $cmdsLayout.Narrow = $narrow
    $cols = $tabCmdsPanel.ColumnDefinitions
    $rows = $tabCmdsPanel.RowDefinitions
    $star = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
    if ($narrow) {
        $cols[0].Width = $star
        $cols[1].Width = New-Object System.Windows.GridLength(0)
        $cols[2].Width = New-Object System.Windows.GridLength(0)
        $rows[0].Height = [System.Windows.GridLength]::Auto
        $rows[1].Height = $star
        [System.Windows.Controls.Grid]::SetRow($cmdsEditorCard, 1)
        [System.Windows.Controls.Grid]::SetColumn($cmdsEditorCard, 0)
        $cmdsEditorCard.Margin = New-Object System.Windows.Thickness(0, 12, 0, 0)
        $cmdsListCard.MaxHeight = 300
        # Template picker gets its own row under the tabs instead of wrapping beside them.
        [System.Windows.Controls.Grid]::SetRow($templateBar, 2)
        [System.Windows.Controls.Grid]::SetColumn($templateBar, 0)
        [System.Windows.Controls.Grid]::SetColumnSpan($templateBar, 3)
    } else {
        $cols[0].Width = New-Object System.Windows.GridLength(285)
        $cols[1].Width = New-Object System.Windows.GridLength(14)
        $cols[2].Width = $star
        $rows[0].Height = $star
        $rows[1].Height = [System.Windows.GridLength]::Auto
        [System.Windows.Controls.Grid]::SetRow($cmdsEditorCard, 0)
        [System.Windows.Controls.Grid]::SetColumn($cmdsEditorCard, 2)
        $cmdsEditorCard.Margin = New-Object System.Windows.Thickness(0)
        $cmdsListCard.ClearValue([System.Windows.FrameworkElement]::MaxHeightProperty)
        [System.Windows.Controls.Grid]::SetRow($templateBar, 1)
        [System.Windows.Controls.Grid]::SetColumn($templateBar, 1)
        [System.Windows.Controls.Grid]::SetColumnSpan($templateBar, 2)
    }
}.GetNewClosure()
$tabCmdsPanel.Add_SizeChanged({ param($s, $e) & $applyCmdsLayout $e.NewSize.Width }.GetNewClosure())

foreach ($row in $actionFieldMap) {
    $rBox = $row.box
    $rRec = $row.rec
    $rClr = $row.clr
    $rBox.Add_TextChanged($markDirty)
    $rClr.Add_Click(({
        & $stopRecording $false
        $rBox.Text = ''
        $edState.Dirty = $true
        & $updateValidation
    }).GetNewClosure())
}
$mouseHookChk.Add_Checked($markDirty); $mouseHookChk.Add_Unchecked($markDirty)
$mouseX1Box.Add_SelectionChanged($markDirty)
$mouseX2Box.Add_SelectionChanged($markDirty)
$actResetBtn.Add_Click({
    & $stopRecording $false
    & $loadActionFields (Get-DefaultFirefliesActionShortcuts)
    $edState.Dirty = $true
    & $updateValidation
    & $setStatusMsg ('Przywr' + [char]0x00F3 + 'cono domy' + [char]0x015B + 'lne skr' + [char]0x00F3 + 'ty akcji (Q/K/R/P/F).') $fgAccentBrush
}.GetNewClosure())

$showEdDialog = {
    param(
        [string]$Title,
        [string]$Message,
        [string]$Buttons = 'Ok',
        [string]$Tone = 'Info',
        [string]$OkLabel = 'OK',
        [string]$YesLabel = 'Tak',
        [string]$NoLabel = 'Nie',
        [string]$CancelLabel = 'Anuluj'
    )
    return (Show-FfWpfConfirmDialog -OwnerForm $(if ($Embedded) { $OwnerForm } else { $win }) -Title $Title -Message $Message -Buttons $Buttons -Tone $Tone -OkLabel $OkLabel -YesLabel $YesLabel -NoLabel $NoLabel -CancelLabel $CancelLabel)
}.GetNewClosure()

$searchBox.Add_TextChanged({
    $searchPh.Visibility = if ([string]::IsNullOrEmpty($searchBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    if ($edState.Current -ge 0) { & $saveFields }
    & $refreshList $edState.Current
}.GetNewClosure())

$list.Add_SelectionChanged({
    if ($edState.Updating -or $list.SelectedIndex -lt 0) { return }
    & $saveFields
    $edState.Current = [int]$edState.VisibleIndices[$list.SelectedIndex]
    & $loadSelected
}.GetNewClosure())

$add.Add_Click({
    & $saveFields
    $newCmd = [pscustomobject]@{ Id = ('custom_' + [guid]::NewGuid().ToString('N').Substring(0, 12)); Name = 'Nowe polecenie'; Prompt = ''; Shortcut = ''; Enabled = $false; Profile = 'extended'; OutputMode = 'both'; Language = 'auto'; Style = 'plain'; Length = 'standard'; Role = 'auto'; Model = ''; ReasoningEffort = 'auto'; TriggerMode = 'manual'; AutoCopy = $false; AutoHideSeconds = 14 }
    [void]$commands.Add($newCmd)
    $edState.Dirty = $true
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$addTemplateBtn.Add_Click({
    if ($templateBox.SelectedIndex -lt 0 -or $templateBox.SelectedIndex -ge $builtinTemplates.Count) { return }
    & $saveFields
    $tpl = $builtinTemplates[$templateBox.SelectedIndex]
    $candId = [string]$tpl.Id
    $existingIds = @($commands | ForEach-Object { ([string]$_.Id).ToLowerInvariant() })
    if ($candId.ToLowerInvariant() -in $existingIds) {
        $candId = $candId + '_' + [guid]::NewGuid().ToString('N').Substring(0, 6)
    }
    $clone = [pscustomobject]@{
        Id = $candId; Name = [string]$tpl.Name; Prompt = [string]$tpl.Prompt; Shortcut = ''; Enabled = $false
        Profile = [string]$tpl.Profile; OutputMode = [string]$tpl.OutputMode; Language = [string]$tpl.Language
        Style = [string]$tpl.Style; Length = [string]$tpl.Length
        Role = $(if ($null -ne $tpl.PSObject.Properties['Role'] -and [string]$tpl.Role) { [string]$tpl.Role } else { 'auto' })
        Model = $(if ($null -ne $tpl.PSObject.Properties['Model']) { [string]$tpl.Model } else { '' })
        ReasoningEffort = $(if ($null -ne $tpl.PSObject.Properties['ReasoningEffort'] -and [string]$tpl.ReasoningEffort) { [string]$tpl.ReasoningEffort } else { 'auto' })
        TriggerMode = 'manual'; AutoCopy = $false; AutoHideSeconds = 14
        UseNotion = $(if ($null -ne $tpl.PSObject.Properties['UseNotion']) { [bool]$tpl.UseNotion } else { $false })
        NotionMode = $(if ($null -ne $tpl.PSObject.Properties['NotionMode']) { [string]$tpl.NotionMode } else { 'auto' })
        NotionLimit = $(if ($null -ne $tpl.PSObject.Properties['NotionLimit']) { [int]$tpl.NotionLimit } else { 5 })
    }
    [void]$commands.Add($clone)
    $edState.Dirty = $true
    & $setStatusMsg ('Dodano szablon „' + $clone.Name + '” (domyślnie wyłączony bez skrótu — możesz go dostosować i włączyć).') $fgAccentBrush
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$duplicate.Add_Click({
    if ($edState.Current -lt 0) { return }
    & $saveFields
    $src = $commands[$edState.Current]
    $clone = [pscustomobject]@{
        Id = ('custom_' + [guid]::NewGuid().ToString('N').Substring(0, 12))
        Name = (([string]$src.Name).Trim() + ' (kopia)').Substring(0, [Math]::Min(80, ([string]$src.Name).Trim().Length + 8))
        Prompt = [string]$src.Prompt
        Shortcut = ''
        Enabled = $false
        Profile = [string]$src.Profile
        OutputMode = [string]$src.OutputMode
        Language = [string]$src.Language
        Style = [string]$src.Style
        Length = $(if ($null -ne $src.PSObject.Properties['Length'] -and [string]$src.Length) { [string]$src.Length } else { 'standard' })
        Role = $(if ($null -ne $src.PSObject.Properties['Role'] -and [string]$src.Role) { [string]$src.Role } else { 'auto' })
        Model = $(if ($null -ne $src.PSObject.Properties['Model']) { [string]$src.Model } else { '' })
        ReasoningEffort = $(if ($null -ne $src.PSObject.Properties['ReasoningEffort'] -and [string]$src.ReasoningEffort) { [string]$src.ReasoningEffort } else { 'auto' })
        TriggerMode = [string]$src.TriggerMode
        AutoCopy = $false
        AutoHideSeconds = $src.AutoHideSeconds
        WindowSeconds = $(if ($null -ne $src.PSObject.Properties['WindowSeconds']) { $src.WindowSeconds } else { $null })
        CooldownSeconds = $(if ($null -ne $src.PSObject.Properties['CooldownSeconds']) { $src.CooldownSeconds } else { $null })
        MaxCostUsd = $(if ($null -ne $src.PSObject.Properties['MaxCostUsd']) { $src.MaxCostUsd } else { $null })
        AutoAudio = $false
        WorkProfile = $(if ($null -ne $src.PSObject.Properties['WorkProfile'] -and [string]$src.WorkProfile) { [string]$src.WorkProfile } else { 'all' })
        Category = $(if ($null -ne $src.PSObject.Properties['Category'] -and [string]$src.Category) { [string]$src.Category } else { 'ogólne' })
        Favorite = $false
        UseNotion = $(if ($null -ne $src.PSObject.Properties['UseNotion']) { [bool]$src.UseNotion } else { $false })
        NotionMode = $(if ($null -ne $src.PSObject.Properties['NotionMode'] -and [string]$src.NotionMode) { [string]$src.NotionMode } else { 'auto' })
        NotionLimit = $(if ($null -ne $src.PSObject.Properties['NotionLimit'] -and [int]$src.NotionLimit -gt 0) { [int]$src.NotionLimit } else { 5 })
    }
    [void]$commands.Add($clone)
    $edState.Dirty = $true
    & $setStatusMsg 'Zduplikowano polecenie (bezpiecznie wyłączone i bez skrótu).' $fgMutedBrush
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$remove.Add_Click({
    if ($edState.Current -lt 0) { return }
    if ($commands.Count -le 1) {
        [void](& $showEdDialog 'FF Assistant' 'Pozostaw co najmniej jedno polecenie.' 'Ok' 'Warning' 'Rozumiem')
        return
    }
    $target = $commands[$edState.Current]
    if (-not $PassThru) {
        $confirm = & $showEdDialog 'Potwierdź usunięcie' ('Usunąć polecenie „' + [string]$target.Name + '”?') 'YesNo' 'Danger' 'OK' 'Usuń' 'Anuluj'
        if ($confirm -ne 'Yes') { return }
    }
    $index = $edState.Current
    $commands.RemoveAt($index)
    $edState.Dirty = $true
    $edState.Current = -1
    & $refreshList ([Math]::Min($index, $commands.Count - 1))
}.GetNewClosure())

$clearShortcutBtn.Add_Click({
    & $stopRecording $true
    $shortcut.Text = ''
    $edState.Dirty = $true
    & $updateValidation
}.GetNewClosure())

$recordBtn.Add_Click({
    & $toggleRecordTarget $shortcut $recordBtn ('Nagraj skr' + [char]0x00F3 + 't')
}.GetNewClosure())

foreach ($row in $actionFieldMap) {
    $rBox = $row.box
    $rRec = $row.rec
    $rRec.Add_Click(({ & $toggleRecordTarget $rBox $rRec 'Nagraj' }).GetNewClosure())
}

$keyboardTarget = if ($Embedded) { $win.Content } else { $wpfRoot }
$keyboardTarget.Add_PreviewKeyDown({
    if ($edState.Recording) {
        $_.Handled = $true
        $wk = if ($_.Key -eq [System.Windows.Input.Key]::System) { $_.SystemKey } else { $_.Key }
        if ($wk -eq [System.Windows.Input.Key]::Escape) {
            & $stopRecording $true
            & $setStatusMsg ('Anulowano nagrywanie skr' + [char]0x00F3 + 'tu.') $fgMutedBrush
            return
        }
        $modsList = @([System.Windows.Input.Key]::LeftCtrl, [System.Windows.Input.Key]::RightCtrl, [System.Windows.Input.Key]::LeftAlt, [System.Windows.Input.Key]::RightAlt, [System.Windows.Input.Key]::LeftShift, [System.Windows.Input.Key]::RightShift, [System.Windows.Input.Key]::LWin, [System.Windows.Input.Key]::RWin)
        if ($wk -in $modsList) { return }
        $mods = [System.Windows.Input.Keyboard]::Modifiers
        $hasCtrl = ($mods -band [System.Windows.Input.ModifierKeys]::Control) -eq [System.Windows.Input.ModifierKeys]::Control
        $hasAlt = ($mods -band [System.Windows.Input.ModifierKeys]::Alt) -eq [System.Windows.Input.ModifierKeys]::Alt
        $hasShift = ($mods -band [System.Windows.Input.ModifierKeys]::Shift) -eq [System.Windows.Input.ModifierKeys]::Shift
        if (-not ($hasCtrl -and $hasAlt)) {
            & $setStatusMsg ('Wymagany skr' + [char]0x00F3 + 't z Ctrl+Alt (+ opcjonalnie Shift), np. Ctrl+Alt+F8.') $fgErrBrush
            return
        }
        $token = ''
        if ($wk -ge [System.Windows.Input.Key]::A -and $wk -le [System.Windows.Input.Key]::Z) { $token = $wk.ToString().ToUpperInvariant() }
        elseif ($wk -ge [System.Windows.Input.Key]::D0 -and $wk -le [System.Windows.Input.Key]::D9) { $token = ([string][int]($wk - [System.Windows.Input.Key]::D0)) }
        elseif ($wk -ge [System.Windows.Input.Key]::NumPad0 -and $wk -le [System.Windows.Input.Key]::NumPad9) { $token = ([string][int]($wk - [System.Windows.Input.Key]::NumPad0)) }
        elseif ($wk -ge [System.Windows.Input.Key]::F1 -and $wk -le [System.Windows.Input.Key]::F24) { $token = $wk.ToString().ToUpperInvariant() }
        if (-not $token) {
            & $setStatusMsg ('Nieobs' + [char]0x0142 + 'ugiwany klawisz. U' + [char]0x017C + 'yj A..Z, 0..9 lub F1..F24.') $fgErrBrush
            return
        }
        $captured = 'Ctrl+Alt+' + $(if ($hasShift) { 'Shift+' } else { '' }) + $token
        $normCap = ConvertTo-NormalizedFirefliesShortcut $captured
        $targetInput = if ($null -ne $edState.RecordBox) { $edState.RecordBox } else { $shortcut }
        $targetInput.Text = $normCap
        & $stopRecording $true
        $edState.Dirty = $true
        & $updateValidation
        & $setStatusMsg ('Nagrano skr' + [char]0x00F3 + 't: ' + $normCap + '. Kliknij Zapisz, aby utrwali' + [char]0x0107 + '.') $fgMutedBrush
        return
    }
    if (-not $Embedded -and $_.Key -eq [System.Windows.Input.Key]::Escape) { $win.Close() }
}.GetNewClosure())

$persistAllConfig = {
    & $saveFields
    $cmdArray = @($commands.ToArray())
    $draftActions = & $saveActionFields
    [void](Assert-FirefliesCommands $cmdArray)
    [void](Assert-FirefliesActionShortcuts -ActionShortcuts $draftActions -Commands $cmdArray)
    Save-FirefliesCommands -Path $ConfigPath -Commands $cmdArray
    Save-FirefliesActionShortcuts -Path $ActionShortcutsPath -ActionShortcuts $draftActions -Commands $cmdArray
    $edState.Dirty = $false
}.GetNewClosure()

$save.Add_Click({
    try {
        & $persistAllConfig
        if ($OnSaved) { & $OnSaved }
        & $refreshList $edState.Current
        & $setStatusMsg 'Zapisano konfigurację poleceń i skrótów akcji (z kopią .bak).' $fgAccentBrush
    } catch {
        & $setStatusMsg ([string]$_.Exception.Message) $fgErrBrush
        if (-not $PassThru) {
            [void](& $showEdDialog 'Nie zapisano konfiguracji' ([string]$_.Exception.Message) 'Ok' 'Warning' 'OK')
        }
    }
}.GetNewClosure())

$discardBtn.Add_Click({
    try {
        & $stopRecording $true
        $commands.Clear()
        foreach ($c in @(Read-FirefliesCommands $ConfigPath)) { [void]$commands.Add($c) }
        & $loadActionFields (Read-FirefliesActionShortcuts -Path $ActionShortcutsPath)
        $edState.Dirty = $false
        $edState.Current = -1
        & $refreshList 0
        & $setStatusMsg 'Odrzucono niezapisane zmiany i wczytano plik z dysku.' $fgMutedBrush
    } catch {
        & $setStatusMsg ([string]$_.Exception.Message) $fgErrBrush
    }
}.GetNewClosure())

$exportBtn.Add_Click({
    $dlg = New-Object Microsoft.Win32.SaveFileDialog
    $dlg.Filter = 'Plik JSON (*.json)|*.json'
    $dlg.FileName = 'ff-commands-export.json'
    try {
        if ($(if ($Embedded) { $dlg.ShowDialog() } else { $dlg.ShowDialog($win) }) -eq $true) {
            & $saveFields
            $previewJson = Get-FirefliesExportJson -Commands @($commands.ToArray())
            $previewWindow = New-FirefliesExportPreviewWindow -Json $previewJson
            if ($previewWindow.ShowDialog() -ne $true) {
                & $setStatusMsg 'Anulowano eksport.' $fgMutedBrush
                return
            }
            if ((Get-FirefliesExportJson -Commands @($commands.ToArray())) -cne $previewJson) {
                throw 'Polecenia zmieniły się podczas podglądu. Uruchom eksport ponownie.'
            }
            Export-FirefliesCommands -Path $dlg.FileName -Commands @($commands.ToArray())
            & $setStatusMsg 'Wyeksportowano polecenia. Sprawdź treść przed udostępnieniem — może zawierać dane poufne.' $fgAccentBrush
        }
    } catch {
        & $setStatusMsg ([string]$_.Exception.Message) $fgErrBrush
    }
}.GetNewClosure())

$importBtn.Add_Click({
    $dlg = New-Object Microsoft.Win32.OpenFileDialog
    $dlg.Filter = 'Plik JSON (*.json)|*.json'
    try {
        if ($(if ($Embedded) { $dlg.ShowDialog() } else { $dlg.ShowDialog($win) }) -eq $true) {
            $imported = @(Import-FirefliesCommands -SourcePath $dlg.FileName -TargetPath $ConfigPath)
            $commands.Clear()
            foreach ($c in $imported) { [void]$commands.Add($c) }
            $edState.Dirty = $false
            $edState.Current = -1
            & $refreshList 0
            & $setStatusMsg ('Zaimportowano i zweryfikowano ' + $commands.Count + ' poleceń (poprzednia wersja w .bak).') $fgAccentBrush
        }
    } catch {
        & $setStatusMsg ('Import odrzucony (nie zmieniono pliku): ' + [string]$_.Exception.Message) $fgErrBrush
    }
}.GetNewClosure())

$rollbackBtn.Add_Click({
    try {
        $restored = @(Restore-FirefliesCommandsBackup -Path $ConfigPath)
        $commands.Clear()
        foreach ($c in $restored) { [void]$commands.Add($c) }
        $edState.Dirty = $false
        $edState.Current = -1
        & $refreshList 0
        & $setStatusMsg 'Przywrócono poprzednią konfigurację z kopii .bak.' $fgAccentBrush
    } catch {
        & $setStatusMsg ([string]$_.Exception.Message) $fgErrBrush
    }
}.GetNewClosure())

$win.Add_Closing({
    if ($PassThru -or -not $edState.Dirty) { return }
    $ans = & $showEdDialog 'Niezapisane zmiany' 'Masz niezapisane zmiany w poleceniach. Zapisać przed zamknięciem?' 'YesNoCancel' 'Question' 'OK' 'Zapisz' 'Odrzuć zmiany' 'Anuluj'
    if ($ans -eq 'Cancel') { $_.Cancel = $true; return }
    if ($ans -eq 'Yes') {
        try { & $persistAllConfig }
        catch { [void](& $showEdDialog 'Błąd zapisu' ([string]$_.Exception.Message) 'Ok' 'Warning' 'OK'); $_.Cancel = $true }
    }
}.GetNewClosure())

& $loadActionFields $actionShortcuts
& $refreshList 0
if ($PassThru) {
    return [pscustomobject]@{
        Window = $win
        EditorState = $edState
        PersistAll = $persistAllConfig
        DiscardBtn = $discardBtn
        WpfRoot = $wpfRoot
        Commands = $commands
        ActionShortcutsPath = $ActionShortcutsPath
        SearchBox = $searchBox
        ListBox = $list
        NameBox = $name
        PromptBox = $prompt
        ShortcutBox = $shortcut
        RecordBtn = $recordBtn
        DuplicateBtn = $duplicate
        TemplateBox = $templateBox
        AddTemplateBtn = $addTemplateBtn
        SaveBtn = $save
        StatusLabel = $status
        WarningLabel = $shortcutWarn
        OutputBox = $outBox
        StyleBox = $styleBox
        LangBox = $langBox
        ModelBox = $modelBox
        ReasoningBox = $reasoningBox
        RoleBox = $roleBox
        LengthBox = $lengthBox
        TriggerModeBox = $triggerBox
        WindowSecondsBox = $windowBox
        AutoHideBox = $autoHideBox
        CooldownBox = $cooldownBox
        MaxCostBox = $maxCostBox
        AutoAudioBox = $autoAudioChk
        WorkProfileBox = $workProfileBox
        CategoryBox = $categoryBox
        FavoriteBox = $favoriteChk
        FilterProfileBox = $filterProfileBox
        FilterCategoryBox = $filterCategoryBox
        FilterFavBox = $filterFavChk
        AutoCopyBox = $autoCopyChk
        UseNotionBox = $useNotionChk
        NotionModeBox = $notionModeBox
        NotionLimitBox = $notionLimitBox
        TabCommandsBtn = $tabCmdsBtn
        TabActionsBtn = $tabActionsBtn
        TabCommandsPanel = $tabCmdsPanel
        TabActionsPanel = $tabActionsPanel
        ActionAdHocBox = $actAdHocBox
        ActionCopyBox = $actCopyBox
        ActionRefreshBox = $actRefreshBox
        ActionPinBox = $actPinBox
        ActionFullBox = $actFullBox
        ActionClipBox = $actClipBox
        ActionResetBtn = $actResetBtn
        ActionWarningLabel = $actWarn
        MouseHookCheck = $mouseHookChk
        MouseX1Box = $mouseX1Box
        MouseX2Box = $mouseX2Box
    }
}
[void]$win.ShowDialog()
