#requires -Version 5.1
# Fireflies-inspired modern WPF notification overlay (PowerShell 5.1 STA, ASCII-only source).
# Visual design: dark frosted card, subtle purple accent, formatted bullet/bold text,
# quick-command switch pills, auto-hide paused on hover, zero focus stealing (WS_EX_NOACTIVATE).

function global:Initialize-FfWpfRuntime {
    Add-Type -AssemblyName PresentationFramework
    Add-Type -AssemblyName PresentationCore
    Add-Type -AssemblyName WindowsBase
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    try { Add-Type -AssemblyName WindowsFormsIntegration } catch {}

    if (-not ('FfWpfPopupWin32' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FfWpfPopupWin32 {
    public const int GWL_EXSTYLE = -20;
    public const long WS_EX_NOACTIVATE = 0x08000000L;
    public const long WS_EX_TOOLWINDOW = 0x00000080L;
    public const int SW_HIDE = 0;
    public const int SW_SHOWNA = 8;
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    public static void SetNoActivate(IntPtr hWnd, bool noActivate) {
        if (hWnd == IntPtr.Zero) return;
        if (IntPtr.Size == 8) {
            long ex = GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64();
            long next = noActivate ? (ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) : ((ex & ~WS_EX_NOACTIVATE) | WS_EX_TOOLWINDOW);
            SetWindowLongPtr64(hWnd, GWL_EXSTYLE, new IntPtr(next));
        } else {
            int ex = GetWindowLong32(hWnd, GWL_EXSTYLE);
            int next = noActivate ? (ex | (int)WS_EX_NOACTIVATE | (int)WS_EX_TOOLWINDOW) : ((ex & ~(int)WS_EX_NOACTIVATE) | (int)WS_EX_TOOLWINDOW);
            SetWindowLong32(hWnd, GWL_EXSTYLE, next);
        }
    }
    public static void ApplyNoActivateStyle(IntPtr hWnd) {
        SetNoActivate(hWnd, true);
    }
}
'@
    }
}

if ($null -eq $global:FfBrushCache) { $global:FfBrushCache = @{} }
if ($null -eq $global:FfBrushConverter) { $global:FfBrushConverter = $null }
if ($null -eq $global:FfConsolasFont) { $global:FfConsolasFont = $null }

function global:Get-FfWpfConsolasFont {
    if ($null -eq $global:FfConsolasFont) {
        $global:FfConsolasFont = New-Object System.Windows.Media.FontFamily('Consolas')
    }
    return $global:FfConsolasFont
}

function global:New-FfWpfBrush {
    param([Parameter(Mandatory=$true)][string]$Hex)
    $key = $Hex.ToUpperInvariant()
    if ($null -eq $global:FfBrushCache) { $global:FfBrushCache = @{} }
    if ($global:FfBrushCache.ContainsKey($key)) { return $global:FfBrushCache[$key] }
    if ($null -eq $global:FfBrushConverter) {
        $global:FfBrushConverter = [System.Windows.Media.BrushConverter]::new()
    }
    $brush = $global:FfBrushConverter.ConvertFromString($Hex)
    if ($null -ne $brush -and $brush.CanFreeze -and -not $brush.IsFrozen) { $brush.Freeze() }
    $global:FfBrushCache[$key] = $brush
    return $brush
}

function global:Get-FfWpfIconSpec {
    param([string]$Name)
    switch ($Name) {
        'sparkles' { return @{ data = 'M7.5 1L9 5L13 6.5L9 8L7.5 12L6 8L2 6.5L6 5Z M12.5 9.5L13.1 11.1L14.7 11.7L13.1 12.3L12.5 13.9L11.9 12.3L10.3 11.7L11.9 11.1Z'; fill = $true } }
        'play'     { return @{ data = 'M4 2.5L12.5 7.5L4 12.5Z'; fill = $true } }
        'stop'     { return @{ data = 'M3.5 3.5H11.5V11.5H3.5Z'; fill = $true } }
        'sliders'  { return @{ data = 'M2 4H6 M9 4H13 M7.5 2.5V5.5 M2 8H8 M11 8H13 M9.5 6.5V9.5 M2 12H4 M7 12H13 M5.5 10.5V13.5'; fill = $false } }
        'key'      { return @{ data = 'M5 10.5A3 3 0 1 1 5 4.5A3 3 0 0 1 7.8 6.5H13.5V9H11.5V7.5H9.5V9H7.8A3 3 0 0 1 5 10.5Z'; fill = $false } }
        'wave'     { return @{ data = 'M2 8V6 M5 11.5V2.5 M8 9.5V4.5 M11 12.5V1.5 M13.5 8.5V5.5'; fill = $false } }
        'book'     { return @{ data = 'M7.5 4.2C6.1 3.2 4.1 2.8 2 3.2V12C4.1 11.6 6.1 12 7.5 13C8.9 12 10.9 11.6 13 12V3.2C10.9 2.8 8.9 3.2 7.5 4.2Z M7.5 4.2V13'; fill = $false } }
        'tray'     { return @{ data = 'M2.5 9.5V12C2.5 12.6 3 13 3.5 13H11.5C12 13 12.5 12.6 12.5 12V9.5 M7.5 2V9.5 M4.8 6.8L7.5 9.6L10.2 6.8'; fill = $false } }
        'chat'     { return @{ data = 'M2.5 3.5H12.5C13.1 3.5 13.5 3.9 13.5 4.5V10C13.5 10.6 13.1 11 12.5 11H6L3 13.5V11H2.5C1.9 11 1.5 10.6 1.5 10V4.5C1.5 3.9 1.9 3.5 2.5 3.5Z M5 7.2H10'; fill = $false } }
        'send'     { return @{ data = 'M13.5 2L6.8 8.7 M13.5 2L9.2 13.5L6.8 8.7L2 6.3Z'; fill = $false } }
        'refresh'  { return @{ data = 'M12.5 6.5A5 5 0 1 0 11.4 10.8 M12.8 2.8V6.6H9'; fill = $false } }
        'copy'     { return @{ data = 'M5 5H11.5C12.1 5 12.5 5.4 12.5 6V12.5C12.5 13.1 12.1 13.5 11.5 13.5H5C4.4 13.5 4 13.1 4 12.5V6C4 5.4 4.4 5 5 5Z M2.5 9.5H2C1.4 9.5 1 9.1 1 8.5V2.5C1 1.9 1.4 1.5 2 1.5H8.5C9.1 1.5 9.5 1.9 9.5 2.5V3'; fill = $false } }
        'expand'   { return @{ data = 'M9 2.5H12.5V6 M6 12.5H2.5V9 M12.5 2.5L8.2 6.8 M2.5 12.5L6.8 8.2'; fill = $false } }
        'pin'      { return @{ data = 'M9.5 2L13 5.5L11.5 7L11 9.5L8.5 12L6.5 10L3 13.5 M6 7.5L8.5 5L8 2.8L9.5 2 M5.5 7L3 9.5L6 10'; fill = $false } }
        'close'    { return @{ data = 'M3.5 3.5L11.5 11.5 M11.5 3.5L3.5 11.5'; fill = $false } }
        'search'   { return @{ data = 'M6.8 11.5A4.7 4.7 0 1 1 6.8 2.1A4.7 4.7 0 1 1 6.8 11.5Z M10.3 10.3L13.5 13.5'; fill = $false } }
        'check'    { return @{ data = 'M2.5 8L6 11.5L12.8 4'; fill = $false } }
        'plus'     { return @{ data = 'M7.5 2.5V12.5 M2.5 7.5H12.5'; fill = $false } }
        'trash'    { return @{ data = 'M3 4H12 M5.5 4V2.5H9.5V4 M4.2 4L4.8 12.5H10.2L10.8 4'; fill = $false } }
        'undo'     { return @{ data = 'M4.5 5.5H9.5A3.2 3.2 0 1 1 9.5 12H5 M4.5 5.5L7 3 M4.5 5.5L7 8'; fill = $false } }
        'folder'   { return @{ data = 'M2 4C2 3.4 2.4 3 3 3H6.2L7.6 4.5H12.5C13.1 4.5 13.5 4.9 13.5 5.5V11.5C13.5 12.1 13.1 12.5 12.5 12.5H3C2.4 12.5 2 12.1 2 11.5Z'; fill = $false } }
        'shield'   { return @{ data = 'M7.5 1.8L12.5 3.8V7.6C12.5 10.6 10.3 12.5 7.5 13.5C4.7 12.5 2.5 10.6 2.5 7.6V3.8Z'; fill = $false } }
        'link'     { return @{ data = 'M6 9L9 6 M4.5 7.5L3.3 8.7A2.1 2.1 0 1 0 6.3 11.7L7.5 10.5 M7.5 4.5L8.7 3.3A2.1 2.1 0 1 1 11.7 6.3L10.5 7.5'; fill = $false } }
        'external' { return @{ data = 'M8.5 2.5H12.5V6.5 M12.5 2.5L6.5 8.5 M10.5 8.8V11.5C10.5 12.1 10.1 12.5 9.5 12.5H3.5C2.9 12.5 2.5 12.1 2.5 11.5V5.5C2.5 4.9 2.9 4.5 3.5 4.5H6.2'; fill = $false } }
        'prev'     { return @{ data = 'M9.5 3L4.5 7.5L9.5 12'; fill = $false } }
        'next'     { return @{ data = 'M5.5 3L10.5 7.5L5.5 12'; fill = $false } }
        default    { return $null }
    }
}

function global:New-FfWpfIconPath {
    param(
        [Parameter(Mandatory=$true)][string]$Name,
        [double]$Size = 13,
        [string]$BrushHex = '#E3DAFF',
        [double]$StrokeThickness = 1.65
    )
    $spec = Get-FfWpfIconSpec $Name
    if ($null -eq $spec) { return $null }
    $p = New-Object System.Windows.Shapes.Path
    $p.Data = [System.Windows.Media.Geometry]::Parse($spec.data)
    $p.Width = $Size
    $p.Height = $Size
    $p.Stretch = [System.Windows.Media.Stretch]::Uniform
    $p.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $p.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    $p.SnapsToDevicePixels = $true
    $brush = New-FfWpfBrush $BrushHex
    if ($spec.fill) {
        $p.Fill = $brush
    } else {
        $p.Stroke = $brush
        $p.StrokeThickness = $StrokeThickness
        $p.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
        $p.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
        $p.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    }
    return $p
}

function global:Set-FfWpfBtnIconText {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Controls.Button]$Button,
        [string]$IconName = '',
        [string]$Text = '',
        [string]$IconHex = '#DFD6FF',
        [double]$IconSize = 13,
        [double]$Gap = 6,
        [string]$ShortcutTag = '',
        [string]$ShortcutBg = '#22FFFFFF',
        [string]$ShortcutFg = '#DFD6FF'
    )
    $icon = if ($IconName) { New-FfWpfIconPath -Name $IconName -Size $IconSize -BrushHex $IconHex } else { $null }
    if ($null -eq $icon -and -not $ShortcutTag) {
        $Button.Content = $Text
        return
    }
    $sp = New-Object System.Windows.Controls.StackPanel
    $sp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $sp.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    if ($null -ne $icon) {
        if ($Text) { $icon.Margin = New-Object System.Windows.Thickness(0, 0, $Gap, 0) }
        [void]$sp.Children.Add($icon)
    }
    if ($Text) {
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Text = $Text
        $tb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        [void]$sp.Children.Add($tb)
    }
    if ($ShortcutTag) {
        $kbdBd = New-Object System.Windows.Controls.Border
        $kbdBd.Background = New-FfWpfBrush $ShortcutBg
        $kbdBd.CornerRadius = New-Object System.Windows.CornerRadius(4)
        $kbdBd.Padding = New-Object System.Windows.Thickness(5, 1, 5, 1)
        $kbdBd.Margin = New-Object System.Windows.Thickness(7, 0, 0, 0)
        $kbdBd.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $kbdTb = New-Object System.Windows.Controls.TextBlock
        $kbdTb.Text = $ShortcutTag
        $kbdTb.FontFamily = Get-FfWpfConsolasFont
        $kbdTb.FontSize = 9.5
        $kbdTb.Foreground = New-FfWpfBrush $ShortcutFg
        $kbdTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $kbdBd.Child = $kbdTb
        [void]$sp.Children.Add($kbdBd)
    }
    $Button.Content = $sp
}

function global:Set-FfWpfNotionRefChipContent {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Controls.Button]$Button,
        [Parameter(Mandatory=$true)][string]$TagText,
        [Parameter(Mandatory=$true)][string]$TitleText,
        [double]$FontSize = 10.5
    )
    $sp = New-Object System.Windows.Controls.StackPanel
    $sp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $sp.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

    $tagBd = New-Object System.Windows.Controls.Border
    $tagBd.Background = New-FfWpfBrush '#143B47'
    $tagBd.BorderBrush = New-FfWpfBrush '#2B7A8E'
    $tagBd.BorderThickness = New-Object System.Windows.Thickness(1)
    $tagBd.CornerRadius = New-Object System.Windows.CornerRadius(3)
    $tagBd.Padding = New-Object System.Windows.Thickness(4, 0.5, 4, 0.5)
    $tagBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
    $tagBd.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

    $tagTb = New-Object System.Windows.Controls.TextBlock
    $tagTb.Text = $TagText
    $tagTb.Foreground = New-FfWpfBrush '#5EEAD4'
    $tagTb.FontFamily = Get-FfWpfConsolasFont
    $tagTb.FontSize = [Math]::Max(9.0, $FontSize - 1.0)
    $tagTb.FontWeight = [System.Windows.FontWeights]::SemiBold
    $tagTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $tagBd.Child = $tagTb
    [void]$sp.Children.Add($tagBd)

    $titleTb = New-Object System.Windows.Controls.TextBlock
    $titleTb.Text = $TitleText
    $titleTb.Foreground = New-FfWpfBrush '#CBEAE6'
    $titleTb.FontSize = $FontSize
    $titleTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [void]$sp.Children.Add($titleTb)

    $extIcon = New-FfWpfIconPath -Name 'external' -Size ([Math]::Max(8.5, $FontSize - 1.5)) -BrushHex '#5EEAD4' -StrokeThickness 1.65
    if ($null -ne $extIcon) {
        $extIcon.Margin = New-Object System.Windows.Thickness(5, 0, 1, 0)
        $extIcon.Opacity = 0.82
        [void]$sp.Children.Add($extIcon)
    }
    $Button.Content = $sp
}

function global:Get-FfWpfDarkControlStylesXaml {
    return @'
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="8"/>
      <Setter Property="MinWidth" Value="8"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="Transparent" Margin="2,4,2,4">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.Thumb>
                  <Thumb>
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border x:Name="thumbBd" Background="#3B3E68" CornerRadius="4"/>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True">
                            <Setter TargetName="thumbBd" Property="Background" Value="#6D54D8"/>
                          </Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBoxItem">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Padding" Value="9,6"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBoxItem">
            <Border x:Name="itemBd" Background="{TemplateBinding Background}" CornerRadius="6" Padding="{TemplateBinding Padding}" Margin="1">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsHighlighted" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#2D2754"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
              <Trigger Property="IsSelected" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#4A3594"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
                <Setter Property="FontWeight" Value="SemiBold"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBox">
      <Setter Property="Foreground" Value="#EEF0FA"/>
      <Setter Property="Background" Value="#1A1C34"/>
      <Setter Property="BorderBrush" Value="#363A63"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,5"/>
      <Setter Property="MinHeight" Value="30"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="SnapsToDevicePixels" Value="True"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBox">
            <Grid>
              <Border x:Name="comboBd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8"/>
              <ContentPresenter x:Name="ContentSite" IsHitTestVisible="False" Content="{TemplateBinding SelectionBoxItem}" ContentTemplate="{TemplateBinding SelectionBoxItemTemplate}" Margin="10,0,28,0" VerticalAlignment="Center" HorizontalAlignment="Left"/>
              <TextBox x:Name="PART_EditableTextBox" Visibility="Hidden" Background="Transparent" Foreground="#F4F5FA" CaretBrush="#A88BFF" SelectionBrush="#6D4AD8" BorderThickness="0" Padding="6,2,0,2" Margin="4,0,28,0" VerticalAlignment="Center" Focusable="True" IsReadOnly="{TemplateBinding IsReadOnly}"/>
              <ToggleButton x:Name="ToggleBtn" Focusable="False" ClickMode="Press" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" IsChecked="{Binding IsDropDownOpen, Mode=TwoWay, RelativeSource={RelativeSource TemplatedParent}}">
                <ToggleButton.Template>
                  <ControlTemplate TargetType="ToggleButton">
                    <Grid Background="Transparent">
                      <Path Data="M 0 0 L 4.5 4.5 L 9 0" Stroke="#B5A6FF" StrokeThickness="1.65" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round" HorizontalAlignment="Right" VerticalAlignment="Center" Margin="0,0,11,0"/>
                    </Grid>
                  </ControlTemplate>
                </ToggleButton.Template>
              </ToggleButton>
              <Popup x:Name="Popup" Placement="Bottom" IsOpen="{TemplateBinding IsDropDownOpen}" AllowsTransparency="True" Focusable="False" PopupAnimation="Slide">
                <Border x:Name="DropDownBorder" MinWidth="{TemplateBinding ActualWidth}" MaxHeight="{TemplateBinding MaxDropDownHeight}" Background="#15172D" BorderBrush="#524199" BorderThickness="1" CornerRadius="10" Margin="0,4,0,0" Padding="4">
                  <ScrollViewer SnapsToDevicePixels="True" VerticalScrollBarVisibility="Auto">
                    <StackPanel IsItemsHost="True" KeyboardNavigation.DirectionalNavigation="Contained"/>
                  </ScrollViewer>
                </Border>
              </Popup>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsEditable" Value="True">
                <Setter TargetName="PART_EditableTextBox" Property="Visibility" Value="Visible"/>
                <Setter TargetName="ContentSite" Property="Visibility" Value="Hidden"/>
                <Setter TargetName="ToggleBtn" Property="Width" Value="28"/>
                <Setter TargetName="ToggleBtn" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="comboBd" Property="Background" Value="#212442"/>
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#8E6BFF"/>
              </Trigger>
              <Trigger Property="IsDropDownOpen" Value="True">
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#A78BFA"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="comboBd" Property="Opacity" Value="0.55"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
'@
}

function global:Set-FfWpfWindowDarkChrome {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Window]$Window,
        [int]$CaptionColorRef = 0x001E100F,
        [int]$TextColorRef = 0x00FAF5F4,
        [int]$BorderColorRef = 0x00522D32
    )
    if (-not ('FfDwmChromeWin32' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FfDwmChromeWin32 {
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool DestroyIcon(IntPtr hIcon);
}
'@ -ErrorAction SilentlyContinue
    }
    $applyFn = {
        try {
            $helper = New-Object System.Windows.Interop.WindowInteropHelper($Window)
            $h = $helper.Handle
            if ($h -eq [IntPtr]::Zero) { return }
            [int]$dark = 1
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 19, [ref]$dark, 4)
            [int]$cap = $CaptionColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 35, [ref]$cap, 4)
            [int]$txt = $TextColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 36, [ref]$txt, 4)
            [int]$brd = $BorderColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 34, [ref]$brd, 4)
        } catch {}
    }.GetNewClosure()
    $Window.Add_SourceInitialized($applyFn)
    & $applyFn
}

function global:Set-FfWpfDialogOwner {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Window]$Window,
        [object]$Owner = $null
    )
    if ($Owner -is [System.Windows.Window]) {
        try {
            $Window.Owner = $Owner
            return
        } catch {}
    } elseif ($null -ne $Owner -and $Owner.PSObject.Properties['IsHandleCreated'] -and $Owner.IsHandleCreated) {
        try {
            [System.Windows.Interop.WindowInteropHelper]::new($Window).Owner = $Owner.Handle
            return
        } catch {}
    }
    $Window.WindowStartupLocation = [System.Windows.WindowStartupLocation]::CenterScreen
}

function global:ConvertFrom-FfInlineMarkdown {
    param([string]$Text)
    $parts = [Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrEmpty($Text)) { return $parts }
    $regex = [regex]'(\*\*[^*\r\n]+?\*\*|__[^_\r\n]+?__|`[^`\r\n]+?`|\*[^*\r\n]+?\*)'
    $pos = 0
    foreach ($m in $regex.Matches($Text)) {
        if ($m.Index -gt $pos) {
            [void]$parts.Add(@{ text = $Text.Substring($pos, $m.Index - $pos); bold = $false; italic = $false; code = $false })
        }
        $tok = $m.Value
        if ((($tok.StartsWith('**') -and $tok.EndsWith('**')) -or ($tok.StartsWith('__') -and $tok.EndsWith('__'))) -and $tok.Length -gt 4) {
            [void]$parts.Add(@{ text = $tok.Substring(2, $tok.Length - 4); bold = $true; italic = $false; code = $false })
        } elseif ($tok.StartsWith('`') -and $tok.EndsWith('`') -and $tok.Length -gt 2) {
            [void]$parts.Add(@{ text = $tok.Substring(1, $tok.Length - 2); bold = $false; italic = $false; code = $true })
        } elseif ($tok.StartsWith('*') -and $tok.EndsWith('*') -and $tok.Length -gt 2) {
            [void]$parts.Add(@{ text = $tok.Substring(1, $tok.Length - 2); bold = $false; italic = $true; code = $false })
        } else {
            [void]$parts.Add(@{ text = $tok; bold = $false; italic = $false; code = $false })
        }
        $pos = $m.Index + $m.Length
    }
    if ($pos -lt $Text.Length) {
        [void]$parts.Add(@{ text = $Text.Substring($pos); bold = $false; italic = $false; code = $false })
    }
    return $parts
}

function global:ConvertFrom-FfInlineBold {
    param([string]$Text)
    return (ConvertFrom-FfInlineMarkdown -Text $Text)
}

function global:ConvertTo-FfPlainText {
    param([string]$Markdown)
    if ([string]::IsNullOrWhiteSpace($Markdown)) { return '' }
    $lines = ($Markdown -replace "\r\n", "`n") -split "`n"
    $out = [Collections.Generic.List[string]]::new()
    $inFence = $false
    foreach ($raw in $lines) {
        $line = $raw.TrimEnd()
        $trimmed = $line.Trim()
        if ($trimmed -match '^```') {
            $inFence = -not $inFence
            continue
        }
        if ($inFence) {
            [void]$out.Add($line)
            continue
        }
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne '') { [void]$out.Add('') }
            continue
        }
        if ($trimmed -match '^([-*_])\1{2,}\s*$') {
            if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne '') { [void]$out.Add('') }
            continue
        }
        if ($trimmed -match '^\|(?:\s*:?-{2,}:?\s*\|)+\s*$') {
            continue
        }
        if ($trimmed -match '^\|(.+)\|\s*$') {
            $cells = @($trimmed.Trim('|').Split('|') | ForEach-Object { ($_.Trim() -replace '\*\*([^*]+?)\*\*', '$1' -replace '__([^_]+?)__', '$1' -replace '`([^`]+?)`', '$1' -replace '\*([^*\r\n]+?)\*', '$1') })
            [void]$out.Add(($cells -join ' | '))
            continue
        }
        $expanded = $line -replace "`t", '  '
        $indentCount = $expanded.Length - $expanded.TrimStart().Length
        $clean = $trimmed -replace '^#{1,4}\s+', ''
        $clean = $clean -replace '^>\s*', ''
        if ($clean -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $prefix = if ($indentCount -ge 2) { '  ' + ([string][char]0x25E6) + ' ' } else { ([string][char]0x2022) + ' ' }
            $clean = $prefix + $Matches[1]
        } elseif ($indentCount -ge 2 -and $clean -match '^(\d+[\.\)])\s+(.+)$') {
            $clean = '  ' + $Matches[1] + ' ' + $Matches[2]
        }
        $clean = $clean -replace '\*\*([^*]+?)\*\*', '$1'
        $clean = $clean -replace '__([^_]+?)__', '$1'
        $clean = $clean -replace '`([^`]+?)`', '$1'
        $clean = $clean -replace '\*([^*\r\n]+?)\*', '$1'
        [void]$out.Add($clean)
    }
    while ($out.Count -gt 0 -and $out[$out.Count - 1] -eq '') { $out.RemoveAt($out.Count - 1) }
    return ($out -join [Environment]::NewLine)
}

function global:Add-FfInlineRuns {
    param(
        [System.Windows.Controls.TextBlock]$TextBlock,
        [string]$Content,
        $CodeFgBrush
    )
    [System.Windows.Media.TextOptions]::SetTextFormattingMode($TextBlock, [System.Windows.Media.TextFormattingMode]::Display)
    foreach ($seg in (ConvertFrom-FfInlineMarkdown $Content)) {
        $run = New-Object System.Windows.Documents.Run($seg.text)
        if ($seg.bold) {
            $run.FontWeight = [System.Windows.FontWeights]::SemiBold
            $run.Foreground = [System.Windows.Media.Brushes]::White
        }
        if ($seg.italic) {
            $run.FontStyle = [System.Windows.FontStyles]::Italic
        }
        if ($seg.code) {
            $run.FontFamily = Get-FfWpfConsolasFont
            if ($null -ne $CodeFgBrush) { $run.Foreground = $CodeFgBrush }
        }
        [void]$TextBlock.Inlines.Add($run)
    }
}

function global:Set-FfWpfFormattedBody {
    param(
        [System.Windows.Controls.StackPanel]$Panel,
        [string]$Text,
        [switch]$FullDocument,
        [switch]$PlainStream
    )
    if ([string]::IsNullOrWhiteSpace($Text)) {
        $Panel.Children.Clear()
        return
    }
    [System.Windows.Media.TextOptions]::SetTextFormattingMode($Panel, [System.Windows.Media.TextFormattingMode]::Display)
    [System.Windows.Media.TextOptions]::SetTextRenderingMode($Panel, [System.Windows.Media.TextRenderingMode]::ClearType)
    $whiteBrush = New-FfWpfBrush '#F2F1FA'
    $baseFontSize = if ($FullDocument) { 14 } else { 13 }
    $bodyLineHeight = if ($FullDocument) { 21.5 } else { 19.5 }

    if ($PlainStream) {
        if ($Panel.Children.Count -eq 1 -and
            $Panel.Children[0] -is [System.Windows.Controls.TextBlock] -and
            [string]$Panel.Children[0].Tag -ceq 'stream') {
            $existing = [System.Windows.Controls.TextBlock]$Panel.Children[0]
            if ($existing.Text -cne $Text) { $existing.Text = $Text }
            return
        }
        $Panel.Children.Clear()
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Tag = 'stream'
        $tb.Text = $Text
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [System.Windows.Media.TextOptions]::SetTextFormattingMode($tb, [System.Windows.Media.TextFormattingMode]::Display)
        [void]$Panel.Children.Add($tb)
        return
    }

    if (-not $FullDocument -and $Text.Length -le 320 -and
        $Text.IndexOfAny([char[]]@("`r", "`n", '*', '_', '`', '|', '#', '>')) -lt 0 -and
        $Text -notmatch '^\s*(?:[-*]|\u2022|\d+[\.\)])\s') {
        $plain = $Text.TrimEnd()
        if ($Panel.Children.Count -eq 1 -and
            $Panel.Children[0] -is [System.Windows.Controls.TextBlock] -and
            [string]$Panel.Children[0].Tag -ceq 'plain') {
            $existing = [System.Windows.Controls.TextBlock]$Panel.Children[0]
            if ($existing.Text -cne $plain) { $existing.Text = $plain }
            return
        }
        $Panel.Children.Clear()
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Tag = 'plain'
        $tb.Text = $plain
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [System.Windows.Media.TextOptions]::SetTextFormattingMode($tb, [System.Windows.Media.TextFormattingMode]::Display)
        [void]$Panel.Children.Add($tb)
        return
    }

    $Panel.Children.Clear()
    $headingBrush = New-FfWpfBrush '#E4DAFF'
    $h1Brush = New-FfWpfBrush '#F5F3FF'
    $h3Brush = New-FfWpfBrush '#C9BAFF'
    $accentBarBrush = New-FfWpfBrush '#8F6EFF'
    $ruleBrush = New-FfWpfBrush '#2F2B4D'
    $bulletBrush = New-FfWpfBrush '#A78BFA'
    $subBulletBrush = New-FfWpfBrush '#8E84B8'
    $numBrush = New-FfWpfBrush '#B794F4'
    $quoteBg = New-FfWpfBrush '#211D38'
    $quoteBorder = New-FfWpfBrush '#8F6EFF'
    $codeBg = New-FfWpfBrush '#111327'
    $codeBorder = New-FfWpfBrush '#3A3358'
    $codeFg = New-FfWpfBrush '#C4B5FD'
    $tblHeaderBg = New-FfWpfBrush '#282542'
    $tblRowAltBg = New-FfWpfBrush '#1B1D36'
    $tblBorder = New-FfWpfBrush '#393B60'
    $lines = ($Text -replace "\r\n", "`n") -split "`n"
    $i = 0
    $pendingGap = $false
    $lastBlockKind = ''
    $flushGap = {
        param([string]$nextKind)
        if ($pendingGap -and $Panel.Children.Count -gt 0 -and
            $lastBlockKind -notin @('heading', 'rule', 'quote', 'code', 'table') -and
            $nextKind -notin @('heading', 'rule')) {
            $spacer = New-Object System.Windows.Controls.Border
            $spacer.Height = if ($FullDocument) { 7 } else { 5 }
            [void]$Panel.Children.Add($spacer)
        }
        $pendingGap = $false
    }

    while ($i -lt $lines.Count) {
        $rawLine = $lines[$i]
        $line = $rawLine.TrimEnd()
        $trimmed = $line.TrimStart()

        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            $pendingGap = $true
            $i++
            continue
        }

        if ($trimmed -match '^([-*_])\1{2,}\s*$') {
            $pendingGap = $false
            $hr = New-Object System.Windows.Controls.Border
            $hr.Height = 1
            $hr.Background = $ruleBrush
            $hr.Margin = New-Object System.Windows.Thickness(0, 5, 0, 7)
            [void]$Panel.Children.Add($hr)
            $lastBlockKind = 'rule'
            $i++
            continue
        }

        if ($trimmed -match '^```') {
            & $flushGap 'code'
            $codeLines = [Collections.Generic.List[string]]::new()
            $i++
            while ($i -lt $lines.Count) {
                $cl = $lines[$i].TrimEnd()
                if ($cl.TrimStart() -match '^```') { $i++; break }
                [void]$codeLines.Add($cl)
                $i++
            }
            $cb = New-Object System.Windows.Controls.Border
            $cb.Background = $codeBg
            $cb.BorderBrush = $codeBorder
            $cb.BorderThickness = New-Object System.Windows.Thickness(1)
            $cb.CornerRadius = New-Object System.Windows.CornerRadius(8)
            $cb.Padding = New-Object System.Windows.Thickness(11, 8, 11, 8)
            $cb.Margin = New-Object System.Windows.Thickness(0, 4, 0, 8)
            $ctb = New-Object System.Windows.Controls.TextBlock
            $ctb.Text = ($codeLines -join [Environment]::NewLine)
            $ctb.FontFamily = Get-FfWpfConsolasFont
            $ctb.FontSize = $baseFontSize - 1
            $ctb.Foreground = $codeFg
            $ctb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [System.Windows.Media.TextOptions]::SetTextFormattingMode($ctb, [System.Windows.Media.TextFormattingMode]::Display)
            $cb.Child = $ctb
            [void]$Panel.Children.Add($cb)
            $lastBlockKind = 'code'
            continue
        }

        if ($trimmed.StartsWith('|') -and $trimmed.EndsWith('|')) {
            & $flushGap 'table'
            $tableRows = [Collections.Generic.List[object]]::new()
            while ($i -lt $lines.Count) {
                $tl = $lines[$i].Trim()
                if (-not ($tl.StartsWith('|') -and $tl.EndsWith('|'))) { break }
                if ($tl -notmatch '^\|(?:\s*:?-{2,}:?\s*\|)+\s*$') {
                    $cells = @($tl.Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                    [void]$tableRows.Add($cells)
                }
                $i++
            }
            if ($tableRows.Count -gt 0) {
                $colCount = 1
                foreach ($r in $tableRows) { if ($r.Count -gt $colCount) { $colCount = $r.Count } }
                $tBorder = New-Object System.Windows.Controls.Border
                $tBorder.BorderBrush = $tblBorder
                $tBorder.BorderThickness = New-Object System.Windows.Thickness(1)
                $tBorder.CornerRadius = New-Object System.Windows.CornerRadius(8)
                $tBorder.Margin = New-Object System.Windows.Thickness(0, 4, 0, 8)
                $grid = New-Object System.Windows.Controls.Grid
                for ($cIdx = 0; $cIdx -lt $colCount; $cIdx++) {
                    $cd = New-Object System.Windows.Controls.ColumnDefinition
                    $cd.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
                    [void]$grid.ColumnDefinitions.Add($cd)
                }
                for ($rIdx = 0; $rIdx -lt $tableRows.Count; $rIdx++) {
                    $rd = New-Object System.Windows.Controls.RowDefinition
                    $rd.Height = [System.Windows.GridLength]::Auto
                    [void]$grid.RowDefinitions.Add($rd)
                    $rowCells = $tableRows[$rIdx]
                    for ($cIdx = 0; $cIdx -lt $colCount; $cIdx++) {
                        $cellBorder = New-Object System.Windows.Controls.Border
                        $cellBorder.BorderBrush = $tblBorder
                        $cellBorder.BorderThickness = New-Object System.Windows.Thickness($(if ($cIdx -gt 0) { 1 } else { 0 }), $(if ($rIdx -gt 0) { 1 } else { 0 }), 0, 0)
                        $cellBorder.Padding = New-Object System.Windows.Thickness(9, 6, 9, 6)
                        if ($rIdx -eq 0) { $cellBorder.Background = $tblHeaderBg }
                        elseif ($rIdx % 2 -eq 0) { $cellBorder.Background = $tblRowAltBg }
                        $cellText = New-Object System.Windows.Controls.TextBlock
                        $cellText.TextWrapping = [System.Windows.TextWrapping]::Wrap
                        $cellText.FontSize = $baseFontSize - 1
                        $cellText.LineHeight = if ($FullDocument) { 19 } else { 17.5 }
                        $cellText.Foreground = if ($rIdx -eq 0) { $headingBrush } else { $whiteBrush }
                        if ($rIdx -eq 0) { $cellText.FontWeight = [System.Windows.FontWeights]::SemiBold }
                        $val = if ($cIdx -lt $rowCells.Count) { [string]$rowCells[$cIdx] } else { '' }
                        Add-FfInlineRuns -TextBlock $cellText -Content $val -CodeFgBrush $codeFg
                        $cellBorder.Child = $cellText
                        [System.Windows.Controls.Grid]::SetRow($cellBorder, $rIdx)
                        [System.Windows.Controls.Grid]::SetColumn($cellBorder, $cIdx)
                        [void]$grid.Children.Add($cellBorder)
                    }
                }
                $tBorder.Child = $grid
                [void]$Panel.Children.Add($tBorder)
                $lastBlockKind = 'table'
            }
            continue
        }

        if ($trimmed -match '^(#{1,4})\s+(.+)$') {
            $pendingGap = $false
            $lvl = $Matches[1].Length
            $hText = $Matches[2].Trim()
            $topPad = if ($Panel.Children.Count -eq 0) { 0 } elseif ($FullDocument) { 10 } else { 6 }
            $tb = New-Object System.Windows.Controls.TextBlock
            $tb.Foreground = if ($lvl -eq 1) { $h1Brush } elseif ($lvl -eq 2) { $headingBrush } else { $h3Brush }
            $tb.FontSize = if ($FullDocument) {
                if ($lvl -eq 1) { 17.5 } elseif ($lvl -eq 2) { 15.5 } else { 14 }
            } else {
                if ($lvl -eq 1) { 14.5 } elseif ($lvl -eq 2) { 13.5 } else { 13 }
            }
            $tb.FontWeight = [System.Windows.FontWeights]::SemiBold
            $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            Add-FfInlineRuns -TextBlock $tb -Content $hText -CodeFgBrush $codeFg
            if ($lvl -le 2) {
                $hGrid = New-Object System.Windows.Controls.Grid
                $hGrid.Margin = New-Object System.Windows.Thickness(0, $topPad, 0, 4)
                $hc1 = New-Object System.Windows.Controls.ColumnDefinition
                $hc1.Width = [System.Windows.GridLength]::Auto
                $hc2 = New-Object System.Windows.Controls.ColumnDefinition
                $hc2.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
                [void]$hGrid.ColumnDefinitions.Add($hc1)
                [void]$hGrid.ColumnDefinitions.Add($hc2)
                $bar = New-Object System.Windows.Controls.Border
                $bar.Width = 3
                $bar.CornerRadius = New-Object System.Windows.CornerRadius(1.5)
                $bar.Background = $accentBarBrush
                $bar.Margin = New-Object System.Windows.Thickness(0, 2, 8, 2)
                [System.Windows.Controls.Grid]::SetColumn($bar, 0)
                [System.Windows.Controls.Grid]::SetColumn($tb, 1)
                [void]$hGrid.Children.Add($bar)
                [void]$hGrid.Children.Add($tb)
                [void]$Panel.Children.Add($hGrid)
            } else {
                $tb.Margin = New-Object System.Windows.Thickness(0, $topPad, 0, 3)
                [void]$Panel.Children.Add($tb)
            }
            $lastBlockKind = 'heading'
            $i++
            continue
        }

        if ($trimmed -match '^>\s*(.*)$') {
            & $flushGap 'quote'
            $qLines = [Collections.Generic.List[string]]::new()
            while ($i -lt $lines.Count) {
                $ql = $lines[$i].Trim()
                if ($ql -notmatch '^>\s*(.*)$') { break }
                if ($Matches[1]) { [void]$qLines.Add($Matches[1]) }
                $i++
            }
            if ($qLines.Count -gt 0) {
                $qb = New-Object System.Windows.Controls.Border
                $qb.Background = $quoteBg
                $qb.BorderBrush = $quoteBorder
                $qb.BorderThickness = New-Object System.Windows.Thickness(3, 0, 0, 0)
                $qb.CornerRadius = New-Object System.Windows.CornerRadius(0, 8, 8, 0)
                $qb.Padding = New-Object System.Windows.Thickness(11, 7, 11, 7)
                $qb.Margin = New-Object System.Windows.Thickness(0, 4, 0, 7)
                $qStack = New-Object System.Windows.Controls.StackPanel
                for ($qi = 0; $qi -lt $qLines.Count; $qi++) {
                    $qtb = New-Object System.Windows.Controls.TextBlock
                    $qtb.Foreground = $whiteBrush
                    $qtb.FontSize = $baseFontSize
                    $qtb.LineHeight = $bodyLineHeight
                    $qtb.TextWrapping = [System.Windows.TextWrapping]::Wrap
                    if ($qi -lt ($qLines.Count - 1)) { $qtb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 3) }
                    Add-FfInlineRuns -TextBlock $qtb -Content $qLines[$qi] -CodeFgBrush $codeFg
                    [void]$qStack.Children.Add($qtb)
                }
                $qb.Child = $qStack
                [void]$Panel.Children.Add($qb)
                $lastBlockKind = 'quote'
            }
            continue
        }

        & $flushGap 'body'
        $expanded = $line -replace "`t", '  '
        $indentSpaces = $expanded.Length - $expanded.TrimStart().Length
        $indentLevel = [Math]::Min(3, [int][Math]::Floor($indentSpaces / 2))
        $isBullet = $false
        $isOrdered = $false
        $bulletGlyph = if ($indentLevel -gt 0) { [string][char]0x25E6 } else { [string][char]0x2022 }
        $content = $trimmed
        if ($trimmed -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $isBullet = $true
            $content = $Matches[1]
        } elseif ($trimmed -match '^(\d+[\.\)])\s+(.+)$') {
            $isBullet = $true
            $isOrdered = $true
            $bulletGlyph = $Matches[1]
            $content = $Matches[2]
        }
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        Add-FfInlineRuns -TextBlock $tb -Content $content -CodeFgBrush $codeFg
        if ($isBullet) {
            $grid = New-Object System.Windows.Controls.Grid
            $leftIndent = $indentLevel * 14
            $grid.Margin = New-Object System.Windows.Thickness($leftIndent, 1, 0, 4)
            $c1 = New-Object System.Windows.Controls.ColumnDefinition
            $c1.Width = [System.Windows.GridLength]::Auto
            $c2 = New-Object System.Windows.Controls.ColumnDefinition
            $c2.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
            [void]$grid.ColumnDefinitions.Add($c1)
            [void]$grid.ColumnDefinitions.Add($c2)
            $dot = New-Object System.Windows.Controls.TextBlock
            $dot.Text = $bulletGlyph
            $dot.Foreground = if ($isOrdered) { $numBrush } elseif ($indentLevel -gt 0) { $subBulletBrush } else { $bulletBrush }
            $dot.FontSize = if ($isOrdered) { $baseFontSize - 0.5 } else { $baseFontSize }
            $dot.FontWeight = [System.Windows.FontWeights]::SemiBold
            if ($isOrdered) {
                if ($bulletGlyph.Length -gt 2) { $dot.MinWidth = 18 }
                $dot.Margin = New-Object System.Windows.Thickness(1, 0, 4.5, 0)
            } else {
                $dot.Margin = New-Object System.Windows.Thickness(2, 0, 6.5, 0)
            }
            [System.Windows.Media.TextOptions]::SetTextFormattingMode($dot, [System.Windows.Media.TextFormattingMode]::Display)
            [System.Windows.Controls.Grid]::SetColumn($dot, 0)
            [System.Windows.Controls.Grid]::SetColumn($tb, 1)
            [void]$grid.Children.Add($dot)
            [void]$grid.Children.Add($tb)
            [void]$Panel.Children.Add($grid)
            $lastBlockKind = 'list'
        } else {
            $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
            [void]$Panel.Children.Add($tb)
            $lastBlockKind = 'paragraph'
        }
        $i++
    }
}

function global:Get-FfSystemDpiScale {
    try {
        $g = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
        try { return [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() }
    } catch {}
    return 1.0
}

function global:Get-FfWpfSavedPosition {
    param([switch]$Desktop, [double]$Width = 468, [double]$Height = 240)
    $folder = if ($Desktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    $path = Join-Path (Join-Path $env:LOCALAPPDATA $folder) 'widget-position.json'
    $dpiScale = Get-FfSystemDpiScale
    $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $waLeft = [double]$wa.Left / $dpiScale
    $waTop = [double]$wa.Top / $dpiScale
    $waRight = [double]$wa.Right / $dpiScale
    $waBottom = [double]$wa.Bottom / $dpiScale
    $defaultX = [Math]::Max($waLeft + 16, $waRight - $Width - 20)
    $defaultY = $waTop + 72
    $defaultHeight = $waBottom - $waTop
    try {
        if ([IO.File]::Exists($path)) {
            $v = [IO.File]::ReadAllText($path, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
            $rx = [double]$v.x; $ry = [double]$v.y
            $pt = New-Object Drawing.Point([int][Math]::Round(($rx + ($Width / 2.0)) * $dpiScale), [int][Math]::Round(($ry + 24) * $dpiScale))
            $matchedScreen = $null
            foreach ($s in [Windows.Forms.Screen]::AllScreens) {
                if ($s.Bounds.Contains($pt)) { $matchedScreen = $s; break }
            }
            if ($null -ne $matchedScreen) {
                $scr = $matchedScreen.WorkingArea
                $sL = [double]$scr.Left / $dpiScale; $sR = [double]$scr.Right / $dpiScale
                $sT = [double]$scr.Top / $dpiScale; $sB = [double]$scr.Bottom / $dpiScale
                $x = [Math]::Max($sL + 8, [Math]::Min($rx, $sR - $Width - 8))
                $y = [Math]::Max($sT + 8, [Math]::Min($ry, $sB - $Height - 8))
                return @{ x = [double]$x; y = [double]$y; saved = $true; screenWaHeight = [double]($sB - $sT) }
            }
        }
    } catch {}
    return @{ x = [double]$defaultX; y = [double]$defaultY; saved = $false; screenWaHeight = [double]$defaultHeight }
}

function global:Save-FfWpfPosition {
    param([double]$Left, [double]$Top, [switch]$Desktop)
    $profile = if ($Desktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    try {
        $folder = Join-Path $env:LOCALAPPDATA $profile
        [void](New-Item -ItemType Directory -Path $folder -Force)
        $data = @{ x = [int][Math]::Round($Left); y = [int][Math]::Round($Top) } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path $folder 'widget-position.json'), $data, [Text.UTF8Encoding]::new($false))
    } catch {}
}

function global:New-FfWpfNotification {
    param(
        [switch]$Desktop,
        [int]$AutoHideSeconds = 14,
        [scriptblock]$OnCopy,
        [scriptblock]$OnFullResult,
        [scriptblock]$OnSwitchCommand,
        [scriptblock]$OnClose,
        [scriptblock]$OnOpenNotionUrl,
        [scriptblock]$OnFreshCapture,
        [scriptblock]$OnErrorAction,
        [scriptblock]$OnSubmitAdHoc,
        [scriptblock]$OnHistoryStep,
        [scriptblock]$OnSelectAmbiguousClient
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant"
        Width="508"
        SizeToContent="Height"
        MaxHeight="580"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        ShowActivated="False"
        Topmost="True"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfPillBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#D8D3E8"/>
      <Setter Property="Background" Value="#252336"/>
      <Setter Property="BorderBrush" Value="#3D3856"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,4"/>
      <Setter Property="Margin" Value="0,0,6,6"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="12" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#3A3358"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.68"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfActionBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#EFEBF8"/>
      <Setter Property="Background" Value="#2C2742"/>
      <Setter Property="BorderBrush" Value="#4C4170"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="11,5"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#43386B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#9B7BFF"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.4"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfIconBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#B5AECB"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="7,3"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#2D2A40"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfNotionRefBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#CBEAE6"/>
      <Setter Property="Background" Value="#0C212A"/>
      <Setter Property="BorderBrush" Value="#225568"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="5,2.5,6,2.5"/>
      <Setter Property="Margin" Value="0,0,6,4"/>
      <Setter Property="FontSize" Value="10.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="5" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#12313E"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#38BDF8"/>
                <Setter Property="Foreground" Value="#F0FDFA"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    __FF_CARD_SCROLLBAR__
  </Window.Resources>
  <Grid Margin="12" UseLayoutRounding="True" SnapsToDevicePixels="True">
    <Border CornerRadius="16" Background="#EA12111C" IsHitTestVisible="False">
      <Border.Effect>
        <DropShadowEffect BlurRadius="22" ShadowDepth="6" Opacity="0.58" Color="#000000"/>
      </Border.Effect>
    </Border>
    <Border x:Name="CardRoot" CornerRadius="16" BorderThickness="1" BorderBrush="#489373FF" TextOptions.TextFormattingMode="Display" TextOptions.TextRenderingMode="ClearType">
      <Border.Background>
        <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
          <GradientStop Color="#F6191726" Offset="0"/>
          <GradientStop Color="#F212111C" Offset="1"/>
        </LinearGradientBrush>
      </Border.Background>
      <Grid Margin="16,13,16,13">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>
      <!-- Header (draggable) -->
      <Grid x:Name="HeaderDrag" Grid.Row="0" Background="Transparent" Margin="0,0,0,9">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Border x:Name="HeaderBrandBadge" Grid.Column="0" Width="24" Height="24" CornerRadius="7" Margin="0,0,9,0" VerticalAlignment="Center">
          <Border.Background>
            <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
              <GradientStop Color="#A855F7" Offset="0"/>
              <GradientStop Color="#6D28D9" Offset="1"/>
            </LinearGradientBrush>
          </Border.Background>
        </Border>
        <Grid Grid.Column="1" VerticalAlignment="Center" Margin="0,0,6,0">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="TitleText" Grid.Column="0" Text="FF Assistant" Foreground="#EDE7FF" FontWeight="SemiBold" FontSize="13" VerticalAlignment="Center" TextTrimming="CharacterEllipsis"/>
          <Border x:Name="CopiedBadge" Grid.Column="1" Visibility="Collapsed" Margin="7,0,0,0" Padding="7,2" CornerRadius="9" Background="#2522C55E" BorderBrush="#6622C55E" BorderThickness="1" VerticalAlignment="Center">
            <TextBlock x:Name="CopiedBadgeText" Text="Skopiowano" Foreground="#86EFAC" FontSize="10.5" FontWeight="SemiBold"/>
          </Border>
        </Grid>
        <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
          <Border x:Name="HistoryNavPanel" Visibility="Collapsed" Background="#1D1A30" BorderBrush="#353054" BorderThickness="1" CornerRadius="7" Padding="2,1" Margin="0,0,6,0" VerticalAlignment="Center">
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <Button x:Name="HistPrevBtn" Style="{StaticResource FfIconBtn}" Padding="4,2" Margin="0"/>
              <TextBlock x:Name="HistCounterText" Text="1/1" Foreground="#C4BCE0" FontSize="10" FontFamily="Consolas" VerticalAlignment="Center" Margin="3,0,3,0"/>
              <Button x:Name="HistNextBtn" Style="{StaticResource FfIconBtn}" Padding="4,2" Margin="0"/>
            </StackPanel>
          </Border>
          <Button x:Name="PinBtn" Style="{StaticResource FfIconBtn}" Content="Przypnij" Margin="0,0,2,0"/>
          <Button x:Name="CloseBtn" Style="{StaticResource FfIconBtn}" Content="X" FontWeight="Bold"/>
        </StackPanel>
      </Grid>
      <!-- Subtle divider -->
      <Border Grid.Row="1" Height="1" Background="#24FFFFFF" Margin="0,0,0,10"/>
      <!-- Formatted scrollable response body -->
      <ScrollViewer x:Name="BodyScroll" Grid.Row="2" MaxHeight="340" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Padding="0,0,4,0" Margin="0,0,0,8">
        <StackPanel x:Name="BodyPanel" Margin="0,0,4,0"/>
      </ScrollViewer>
      <!-- Notion Source Attribution Strip -->
      <Border x:Name="NotionSourcesBar" Grid.Row="3" Visibility="Collapsed" Margin="0,2,0,6" Padding="0,6,0,2" BorderBrush="#232138" BorderThickness="0,1,0,0">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="*"/>
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="NotionSourcesLabel" Grid.Column="0" Text="ZRODLA" Foreground="#5EEAD4" FontSize="9.5" FontWeight="SemiBold" VerticalAlignment="Top" Margin="0,5,8,4" Opacity="0.85"/>
          <WrapPanel x:Name="NotionSourcesPanel" Grid.Column="1" Visibility="Collapsed"/>
        </Grid>
      </Border>
      <!-- Quick command pills (re-run on same context) -->
      <WrapPanel x:Name="CommandPills" Grid.Row="4" Margin="0,2,0,4" Visibility="Collapsed"/>
      <!-- Inline custom prompt bar (keeps layout cohesive, activates only on explicit click) -->
      <Border x:Name="AdHocPanel" Grid.Row="5" Background="#1B182C" BorderBrush="#3F3666" BorderThickness="1" CornerRadius="10" Padding="8,5" Margin="0,2,0,8" Visibility="Collapsed" Cursor="IBeam">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <Grid Grid.Column="0" VerticalAlignment="Center">
            <TextBlock x:Name="AdHocPlaceholder" Text="Wlasne pytanie..." Foreground="#7D769D" FontSize="11.5" Margin="4,0,4,0" VerticalAlignment="Center" IsHitTestVisible="False" TextTrimming="CharacterEllipsis"/>
            <TextBox x:Name="AdHocInputBox"
                     Focusable="False"
                     IsTabStop="False"
                     Background="Transparent"
                     Foreground="#F3F0FF"
                     CaretBrush="#A88BFF"
                     SelectionBrush="#6D4AD8"
                     BorderThickness="0"
                     FontSize="11.5"
                     Padding="2,1"
                     VerticalAlignment="Center"
                     AcceptsReturn="False"
                     TextWrapping="Wrap"
                     MaxHeight="52"
                     VerticalScrollBarVisibility="Auto"
                     MaxLength="2000"/>
          </Grid>
          <Button Grid.Column="1" x:Name="AdHocFollowUpToggle" Style="{StaticResource FfPillBtn}" Content="Do odp." Padding="8,3.5" Margin="6,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False" Visibility="Collapsed"/>
          <Button Grid.Column="2" x:Name="AdHocNotionToggle" Style="{StaticResource FfPillBtn}" Content="+ Notion" Padding="8,3.5" Margin="6,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False"/>
          <Button Grid.Column="3" x:Name="AdHocSendBtn" Style="{StaticResource FfActionBtn}" Background="#5B3DB8" BorderBrush="#8B6EFF" Padding="10,4" Margin="6,0,0,0" Content="Zapytaj" VerticalAlignment="Center"/>
        </Grid>
      </Border>
      <!-- Footer -->
      <StackPanel Grid.Row="6">
        <Border x:Name="NotionAmbiguousBar" Background="#251C3D" BorderBrush="#9F7AEA" BorderThickness="1" CornerRadius="8" Padding="8,6" Margin="0,0,0,8" Visibility="Collapsed">
          <StackPanel>
            <TextBlock x:Name="NotionAmbiguousLabel" Text="Wybierz klienta Notion:" Foreground="#DDD6FE" FontSize="11" FontWeight="SemiBold" Margin="0,0,0,5"/>
            <WrapPanel x:Name="NotionCandidatesPanel" Orientation="Horizontal"/>
          </StackPanel>
        </Border>
        <WrapPanel Orientation="Horizontal">
          <Button x:Name="FreshBtn" Style="{StaticResource FfActionBtn}" Content="Pobierz aktualny fragment" Margin="0,0,8,6" Visibility="Collapsed"/>
          <Button x:Name="ErrorActionBtn" Style="{StaticResource FfActionBtn}" Background="#4A2736" BorderBrush="#F87171" Foreground="#FFE4E6" Content="" Margin="0,0,8,6" Visibility="Collapsed"/>
        </WrapPanel>
        <Grid Margin="0,4,0,0">
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <StackPanel Grid.Row="0" Orientation="Horizontal">
            <Button x:Name="CopyBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0,0,6,0" Background="#6D4AD8" BorderBrush="#9B7BFF" Content="Kopiuj"/>
            <Button x:Name="FullBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0" Content="Pelny widok"/>
          </StackPanel>
          <TextBlock x:Name="SourceText" Grid.Row="1" Text="" Foreground="#9E97B5" FontSize="10.5" Margin="0,5,0,0" HorizontalAlignment="Left" TextWrapping="Wrap" Visibility="Collapsed"/>
        </Grid>
      </StackPanel>
    </Grid>
    </Border>
  </Grid>
</Window>
'@
    $darkStylesXml = Get-FfWpfDarkControlStylesXaml
    $xaml = $xaml.Replace('__FF_CARD_SCROLLBAR__', $darkStylesXml)
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

    $cardRoot = $win.FindName('CardRoot')
    $headerBrandBadge = $win.FindName('HeaderBrandBadge')
    $headerDrag = $win.FindName('HeaderDrag')
    $titleText = $win.FindName('TitleText')
    $copiedBadge = $win.FindName('CopiedBadge')
    $copiedBadgeText = $win.FindName('CopiedBadgeText')
    $historyNavPanel = $win.FindName('HistoryNavPanel')
    $histPrevBtn = $win.FindName('HistPrevBtn')
    $histCounterText = $win.FindName('HistCounterText')
    $histNextBtn = $win.FindName('HistNextBtn')
    $pinBtn = $win.FindName('PinBtn')
    $closeBtn = $win.FindName('CloseBtn')
    $bodyScroll = $win.FindName('BodyScroll')
    $bodyPanel = $win.FindName('BodyPanel')
    $notionSourcesBar = $win.FindName('NotionSourcesBar')
    $notionSourcesLabel = $win.FindName('NotionSourcesLabel')
    $notionSourcesPanel = $win.FindName('NotionSourcesPanel')
    $commandPills = $win.FindName('CommandPills')
    $copyBtn = $win.FindName('CopyBtn')
    $fullBtn = $win.FindName('FullBtn')
    $sourceText = $win.FindName('SourceText')
    $freshBtn = $win.FindName('FreshBtn')
    $errorActionBtn = $win.FindName('ErrorActionBtn')
    $adHocPanel = $win.FindName('AdHocPanel')
    $adHocPlaceholder = $win.FindName('AdHocPlaceholder')
    $adHocInputBox = $win.FindName('AdHocInputBox')
    $adHocFollowUpToggle = $win.FindName('AdHocFollowUpToggle')
    $adHocNotionToggle = $win.FindName('AdHocNotionToggle')
    $adHocSendBtn = $win.FindName('AdHocSendBtn')
    $notionAmbiguousBar = $win.FindName('NotionAmbiguousBar')
    $notionAmbiguousLabel = $win.FindName('NotionAmbiguousLabel')
    $notionCandidatesPanel = $win.FindName('NotionCandidatesPanel')
    if ($null -ne $headerBrandBadge) {
        $headerBrandBadge.Child = New-FfWpfIconPath -Name 'sparkles' -Size 13 -BrushHex '#FFFFFF'
    }
    if ($Desktop -and $OnFreshCapture) {
        $freshBtn.Visibility = [System.Windows.Visibility]::Visible
        $freshBtn.Add_Click({ & $OnFreshCapture }.GetNewClosure())
    }
    if ($Desktop -and $OnSubmitAdHoc) {
        $adHocPanel.Visibility = [System.Windows.Visibility]::Visible
    }

    # Polish labels via ASCII code points (keeps source strictly ASCII for PS 5.1).
    $txtFull = 'Pe' + [char]0x0142 + 'ny wynik'
    if ($null -ne $notionSourcesLabel) {
        $notionSourcesLabel.Text = [string][char]0x0179 + 'R' + [char]0x00D3 + 'D' + [char]0x0141 + 'A'
    }
    $txtPin = 'Przypnij'
    $txtUnpin = 'Odepnij'
    $txtCopied = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $fullBtn -IconName 'expand' -Text $txtFull -IconHex '#DFD6FF' -IconSize 12
    Set-FfWpfBtnIconText -Button $adHocSendBtn -IconName 'send' -Text 'Zapytaj' -IconHex '#FFFFFF' -IconSize 12
    $adHocSendBtn.ToolTip = ('Wy' + [char]0x015B + 'lij w' + [char]0x0142 + 'asne pytanie (Enter)')
    if ($null -ne $adHocNotionToggle) {
        $adHocNotionToggle.ToolTip = ('Do' + [char]0x0142 + [char]0x0105 + 'cz wiedz' + [char]0x0119 + ' z notatek Notion do w' + [char]0x0142 + 'asnego pytania')
    }
    if ($null -ne $adHocFollowUpToggle) {
        $adHocFollowUpToggle.ToolTip = ('Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' z karty (zamiast zaczyna' + [char]0x0107 + ' od nowa)')
    }
    Set-FfWpfBtnIconText -Button $pinBtn -IconName 'pin' -Text $txtPin -IconHex '#B5AECB' -IconSize 11.5
    if ($null -ne $histPrevBtn) {
        $histPrevBtn.Content = New-FfWpfIconPath -Name 'prev' -Size 10 -BrushHex '#D6D0EC' -StrokeThickness 1.8
        $histPrevBtn.ToolTip = ('Poprzednia podpowied' + [char]0x017A + ' w sesji')
    }
    if ($null -ne $histNextBtn) {
        $histNextBtn.Content = New-FfWpfIconPath -Name 'next' -Size 10 -BrushHex '#D6D0EC' -StrokeThickness 1.8
        $histNextBtn.ToolTip = ('Nast' + [char]0x0119 + 'pna podpowied' + [char]0x017A + ' w sesji')
    }
    $copiedBadgeText.Text = $txtCopied
    $closeBtn.Content = New-FfWpfIconPath -Name 'close' -Size 11.5 -BrushHex '#B5AECB' -StrokeThickness 1.8
    $closeBtn.ToolTip = 'Zamknij'

    $pos = Get-FfWpfSavedPosition -Desktop:$Desktop -Width 508 -Height 220
    $win.Left = $pos.x
    $win.Top = $pos.y
    if ($pos.screenWaHeight -gt 100) {
        $win.MaxHeight = [Math]::Max(260, [Math]::Min(580, ($pos.screenWaHeight - 48)))
    }

    $ctx = [pscustomobject]@{
        Window = $win
        Handle = [IntPtr]::Zero
        Initialized = $false
        Closing = $false
        Pinned = $false
        Hovered = $false
        IsBusy = $false
        PlainText = ''
        LastStreamSource = ''
        AutoHideSeconds = $AutoHideSeconds
        Timer = $null
        Commands = @()
        ActiveCommandId = ''
        PillButtons = @()
        PillSignature = ''
        LastPillActiveId = ''
        LastPillAllowClick = $null
        Desktop = [bool]$Desktop
        ErrorActionId = ''
        EditingAdHoc = $false
        UseNotionForAdHoc = $false
        FollowUpForAdHoc = $false
        FollowUpAvailable = $false
        AdHocShortcutLabel = 'Ctrl+Alt+Q'
        LastSubmittedAdHoc = ''
        PrevForegroundHandle = [IntPtr]::Zero
        HistoryCurrent = 0
        HistoryTotal = 0
        OnSwitchCommand = $OnSwitchCommand
        Controls = @{
            Title = $titleText
            BodyPanel = $bodyPanel
            BodyScroll = $bodyScroll
            CopiedBadge = $copiedBadge
            HistoryNavPanel = $historyNavPanel
            HistPrevBtn = $histPrevBtn
            HistCounterText = $histCounterText
            HistNextBtn = $histNextBtn
            CopyBtn = $copyBtn
            FullBtn = $fullBtn
            PinBtn = $pinBtn
            CloseBtn = $closeBtn
            SourceText = $sourceText
            FreshBtn = $freshBtn
            ErrorActionBtn = $errorActionBtn
            AdHocPanel = $adHocPanel
            AdHocInput = $adHocInputBox
            AdHocPlaceholder = $adHocPlaceholder
            AdHocFollowUpToggle = $adHocFollowUpToggle
            AdHocNotionToggle = $adHocNotionToggle
            AdHocSendBtn = $adHocSendBtn
            NotionAmbiguousBar = $notionAmbiguousBar
            NotionCandidatesPanel = $notionCandidatesPanel
            CommandPills = $commandPills
            NotionSourcesPanel = $notionSourcesPanel
        }
    }

    $applyActionShortcuts = {
        param($ActionShortcuts = $null)
        $pick = {
            param([string]$prop, [string]$fallback)
            if ($null -eq $ActionShortcuts) { return $fallback }
            $p = $ActionShortcuts.PSObject.Properties[$prop]
            if ($null -eq $p -or $null -eq $p.Value) { return $fallback }
            return ([string]$p.Value).Trim()
        }
        $scAdHoc = & $pick 'adhocFocus' 'Ctrl+Alt+Q'
        $scCopy = & $pick 'copyAnswer' 'Ctrl+Alt+K'
        $scRefresh = & $pick 'refreshCapture' 'Ctrl+Alt+R'
        $scPin = & $pick 'togglePin' 'Ctrl+Alt+P'
        $scFull = & $pick 'openFull' 'Ctrl+Alt+F'
        $ctx.AdHocShortcutLabel = $scAdHoc
        $adHocPlaceholder.Text = if ($ctx.FollowUpForAdHoc) {
            'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } elseif ($scAdHoc) {
            'W' + [char]0x0142 + 'asne pytanie (' + $scAdHoc + ') ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } else {
            'W' + [char]0x0142 + 'asne pytanie ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        }
        Set-FfWpfBtnIconText -Button $copyBtn -IconName 'copy' -Text 'Kopiuj' -IconHex '#FFFFFF' -IconSize 12 -ShortcutTag $scCopy -ShortcutBg '#3E2578' -ShortcutFg '#F5F3FF'
        $copyBtn.ToolTip = 'Kopiuj odpowied' + [char]0x017A + ' do schowka' + $(if ($scCopy) { ' (' + $scCopy + ')' } else { '' })
        Set-FfWpfBtnIconText -Button $freshBtn -IconName 'refresh' -Text 'Pobierz aktualny fragment' -IconHex '#C4B5FD' -IconSize 12 -ShortcutTag $scRefresh -ShortcutBg '#2A2546' -ShortcutFg '#C4B5FD'
        $freshBtn.ToolTip = 'Od' + [char]0x015B + 'wie' + [char]0x017C + ': pobierz aktualny fragment z Fireflies' + $(if ($scRefresh) { ' (' + $scRefresh + ')' } else { '' })
        $pinBtn.ToolTip = 'Przypnij / odepnij kart' + [char]0x0119 + ' nad innymi oknami' + $(if ($scPin) { ' (' + $scPin + ')' } else { '' })
        $fullBtn.ToolTip = 'Pe' + [char]0x0142 + 'ny widok i lokalna edycja' + $(if ($scFull) { ' (' + $scFull + ')' } else { '' })
    }.GetNewClosure()
    & $applyActionShortcuts $null

    $win.Add_SourceInitialized({
        $helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
        $ctx.Handle = $helper.Handle
        [FfWpfPopupWin32]::ApplyNoActivateStyle($ctx.Handle)
    }.GetNewClosure())

    $timer = New-Object System.Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds([Math]::Max(3, $AutoHideSeconds))
    $ctx.Timer = $timer

    $restorePreviousForeground = {
        $prev = $ctx.PrevForegroundHandle
        $ctx.PrevForegroundHandle = [IntPtr]::Zero
        if ($prev -ne [IntPtr]::Zero -and $prev -ne $ctx.Handle -and [FfWpfPopupWin32]::IsWindow($prev)) {
            [void][FfWpfPopupWin32]::SetForegroundWindow($prev)
        }
    }.GetNewClosure()

    $endAdHocFocus = {
        $ctx.EditingAdHoc = $false
        $adHocInputBox.Focusable = $false
        if ($adHocInputBox.IsKeyboardFocusWithin) {
            [System.Windows.Input.Keyboard]::ClearFocus()
        }
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [FfWpfPopupWin32]::SetNoActivate($ctx.Handle, $true)
        }
        $adHocPanel.BorderBrush = New-FfWpfBrush '#3F3666'
        $adHocPanel.Background = New-FfWpfBrush '#1B182C'
    }.GetNewClosure()

    $activateAdHocFocus = {
        if ($ctx.IsBusy -or (-not $adHocInputBox.IsEnabled)) { return }
        $timer.Stop()
        if (-not $ctx.EditingAdHoc -and $ctx.Handle -ne [IntPtr]::Zero) {
            $fg = [FfWpfPopupWin32]::GetForegroundWindow()
            if ($fg -ne [IntPtr]::Zero -and $fg -ne $ctx.Handle) {
                $ctx.PrevForegroundHandle = $fg
            }
        }
        $ctx.EditingAdHoc = $true
        $adHocInputBox.Focusable = $true
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [FfWpfPopupWin32]::SetNoActivate($ctx.Handle, $false)
            [void][FfWpfPopupWin32]::SetForegroundWindow($ctx.Handle)
        }
        $win.Topmost = $true
        try { [void]$win.Activate() } catch {}
        [void]$adHocInputBox.Focus()
        [void][System.Windows.Input.Keyboard]::Focus($adHocInputBox)
        $adHocInputBox.CaretIndex = $adHocInputBox.Text.Length
    }.GetNewClosure()

    $presentCardAdHocFocus = {
        if ($ctx.IsBusy) { return }
        $adHocInputBox.IsEnabled = $true
        $adHocSendBtn.IsEnabled = $true
        $adHocPanel.Opacity = 1.0
        if (-not $ctx.Initialized) {
            $win.Show()
            $ctx.Initialized = $true
        }
        if ([string]::IsNullOrWhiteSpace($ctx.PlainText) -and $bodyPanel.Children.Count -eq 0) {
            $titleText.Text = 'W' + [char]0x0142 + 'asne pytanie'
            $hintBody = 'Wpisz pytanie poni' + [char]0x017C + 'ej i zatwierd' + [char]0x017A + ' Enterem ' + [char]0x2014 + ' asystent pobierze aktualny fragment i odpowie.'
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $hintBody
        }
        if ($ctx.Handle -ne [IntPtr]::Zero -and -not [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_SHOWNA)
        } elseif (-not $win.IsVisible) {
            $win.Show()
        }
        & $activateAdHocFocus
    }.GetNewClosure()

    $dismissImpl = {
        & $endAdHocFocus
        $timer.Stop()
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_HIDE)
        } elseif ($win.IsVisible) {
            $win.Hide()
        }
    }.GetNewClosure()

    $restartTimer = {
        $timer.Stop()
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy -and -not $ctx.EditingAdHoc -and $ctx.AutoHideSeconds -gt 0) {
            $timer.Interval = [TimeSpan]::FromSeconds($ctx.AutoHideSeconds)
            $timer.Start()
        }
    }.GetNewClosure()

    $timer.Add_Tick({
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy -and -not $ctx.EditingAdHoc) {
            & $dismissImpl
        } else {
            $timer.Stop()
        }
    }.GetNewClosure())

    $cardRoot.Add_MouseEnter({
        $ctx.Hovered = $true
        $timer.Stop()
    }.GetNewClosure())

    $cardRoot.Add_MouseLeave({
        $ctx.Hovered = $false
        if ($ctx.Handle -ne [IntPtr]::Zero -and [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            & $restartTimer
        }
    }.GetNewClosure())

    $headerDrag.Add_MouseLeftButtonDown({
        if ($_.LeftButton -eq [System.Windows.Input.MouseButtonState]::Pressed) {
            try { $win.DragMove() } catch {}
            Save-FfWpfPosition -Left $win.Left -Top $win.Top -Desktop:$ctx.Desktop
        }
    }.GetNewClosure())

    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            if ($ctx.EditingAdHoc) {
                $wasIdlePrompt = (-not $copyBtn.IsEnabled -and [string]::IsNullOrEmpty($ctx.PlainText) -and [string]::IsNullOrEmpty($adHocInputBox.Text))
                & $endAdHocFocus
                if ($wasIdlePrompt) { & $dismissImpl }
                & $restorePreviousForeground
                $_.Handled = $true
                return
            }
            & $dismissImpl
            if ($OnClose) { & $OnClose }
            $_.Handled = $true
            return
        }
        if ([System.Windows.Input.Keyboard]::Modifiers -eq ([System.Windows.Input.ModifierKeys]::Control -bor [System.Windows.Input.ModifierKeys]::Alt)) {
            if ($_.Key -eq [System.Windows.Input.Key]::Q -and $adHocPanel.Visibility -eq [System.Windows.Visibility]::Visible) {
                & $presentCardAdHocFocus
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::K -and $copyBtn.IsEnabled -and $OnCopy) {
                & $OnCopy
                $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::R -and -not $ctx.IsBusy -and $freshBtn.IsEnabled -and $OnFreshCapture) {
                & $endAdHocFocus
                & $OnFreshCapture
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::P) {
                & $togglePin
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::F -and $fullBtn.IsEnabled -and $OnFullResult) {
                & $OnFullResult
                $_.Handled = $true
            }
        }
    }.GetNewClosure())

    $pillActiveBg = New-FfWpfBrush '#4C388C'
    $pillActiveBorder = New-FfWpfBrush '#9F7AEA'
    $pillActiveFg = [System.Windows.Media.Brushes]::White
    $pillStyle = $win.FindResource('FfPillBtn')
    $notionRefStyle = $win.FindResource('FfNotionRefBtn')

    $setPillActiveVisual = {
        param($pillBtn, [bool]$active)
        if ($null -eq $pillBtn) { return }
        if ($active) {
            $pillBtn.Background = $pillActiveBg
            $pillBtn.BorderBrush = $pillActiveBorder
            $pillBtn.Foreground = $pillActiveFg
        } else {
            $pillBtn.ClearValue([System.Windows.Controls.Control]::BackgroundProperty)
            $pillBtn.ClearValue([System.Windows.Controls.Control]::BorderBrushProperty)
            $pillBtn.ClearValue([System.Windows.Controls.Control]::ForegroundProperty)
        }
    }.GetNewClosure()

    $syncAdHocPlaceholder = {
        $scA = [string]$ctx.AdHocShortcutLabel
        $adHocPlaceholder.Text = if ($ctx.FollowUpForAdHoc) {
            'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } elseif ($scA) {
            'W' + [char]0x0142 + 'asne pytanie (' + $scA + ') ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } else {
            'W' + [char]0x0142 + 'asne pytanie ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        }
    }.GetNewClosure()

    $syncAdHocNotionUi = {
        & $setPillActiveVisual $adHocNotionToggle ([bool]$ctx.UseNotionForAdHoc)
        & $setPillActiveVisual $adHocFollowUpToggle ([bool]$ctx.FollowUpForAdHoc)
        & $syncAdHocPlaceholder
    }.GetNewClosure()
    & $syncAdHocNotionUi

    $setCardSource = {
        param([string]$TextValue = '')
        if ($sourceText.Text -cne $TextValue) { $sourceText.Text = $TextValue }
        if ([string]$sourceText.ToolTip -cne $TextValue) { $sourceText.ToolTip = $TextValue }
        $vis = if ([string]::IsNullOrWhiteSpace($TextValue)) { [System.Windows.Visibility]::Collapsed } else { [System.Windows.Visibility]::Visible }
        if ($sourceText.Visibility -ne $vis) { $sourceText.Visibility = $vis }
    }.GetNewClosure()

    $setNotionCandidatesImpl = {
        param([object[]]$Candidates = @())
        if ($null -eq $notionAmbiguousBar -or $null -eq $notionCandidatesPanel) { return }
        $notionCandidatesPanel.Children.Clear()
        $cleanList = @($Candidates | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        if ($cleanList.Count -eq 0) {
            $notionAmbiguousBar.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        if ($null -ne $notionAmbiguousLabel) {
            $notionAmbiguousLabel.Text = ('Wykryto kilku pasuj' + [char]0x0105 + 'cych klient' + [char]0x00F3 + 'w Notion ' + [char]0x2014 + ' wybierz, aby ponowi' + [char]0x0107 + ':')
        }
        $candCb = $OnSelectAmbiguousClient
        $candIdx = 0
        foreach ($cand in $cleanList) {
            if ($candIdx -ge 8) { break }
            $cb = New-Object System.Windows.Controls.Button
            $cb.Style = $pillStyle
            $cb.Content = $cand
            $cb.Tag = @{ candidate = $cand; bar = $notionAmbiguousBar; panel = $notionCandidatesPanel; cb = $OnSelectAmbiguousClient }
            $cb.Focusable = $false
            $cb.IsTabStop = $false
            $cb.Margin = New-Object System.Windows.Thickness(0, 0, 6, 4)
            $cb.Add_Click({
                param($sender, $e)
                $null = $e
                $meta = $sender.Tag
                if ($null -ne $meta.bar) { $meta.bar.Visibility = [System.Windows.Visibility]::Collapsed }
                if ($null -ne $meta.panel) { $meta.panel.Children.Clear() }
                if ($meta.cb -and $meta.candidate) { & $meta.cb ([string]$meta.candidate) }
            }.GetNewClosure())
            [void]$notionCandidatesPanel.Children.Add($cb)
            $candIdx++
        }
        $notionAmbiguousBar.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure()

    $submitAdHocPrompt = {
        if ($ctx.IsBusy) { return }
        $cleaned = [regex]::Replace([string]$adHocInputBox.Text, '[\x00-\x1F\x7F\s]+', ' ').Trim()
        if ($cleaned.Length -gt 2000) {
            $cleaned = $cleaned.Substring(0, 2000).Trim()
        }
        if (-not $cleaned) {
            & $activateAdHocFocus
            return
        }
        $ctx.LastSubmittedAdHoc = $cleaned
        $adHocInputBox.Text = ''
        & $endAdHocFocus
        & $restorePreviousForeground
        if ($OnSubmitAdHoc) { & $OnSubmitAdHoc $cleaned ([bool]$ctx.UseNotionForAdHoc) ([bool]$ctx.FollowUpForAdHoc) }
    }.GetNewClosure()

    $adHocPanel.Add_PreviewMouseLeftButtonDown({
        param($sender, $e)
        $null = $sender
        $null = $e
        if ($adHocSendBtn.IsMouseOver -or ($null -ne $adHocNotionToggle -and $adHocNotionToggle.IsMouseOver) -or ($null -ne $adHocFollowUpToggle -and $adHocFollowUpToggle.IsMouseOver)) { return }
        if (-not $adHocInputBox.IsKeyboardFocusWithin) {
            & $activateAdHocFocus
        }
    }.GetNewClosure())

    if ($null -ne $adHocFollowUpToggle) {
        $adHocFollowUpToggle.Add_Click({
            if (-not $ctx.FollowUpAvailable) { return }
            $ctx.FollowUpForAdHoc = -not [bool]$ctx.FollowUpForAdHoc
            & $syncAdHocNotionUi
        }.GetNewClosure())
    }

    if ($null -ne $adHocNotionToggle) {
        $adHocNotionToggle.Add_Click({
            $ctx.UseNotionForAdHoc = -not [bool]$ctx.UseNotionForAdHoc
            & $syncAdHocNotionUi
        }.GetNewClosure())
    }

    $adHocInputBox.Add_GotKeyboardFocus({
        $adHocPanel.BorderBrush = New-FfWpfBrush '#9B7BFF'
        $adHocPanel.Background = New-FfWpfBrush '#231E3A'
    }.GetNewClosure())

    $adHocInputBox.Add_LostKeyboardFocus({
        & $endAdHocFocus
        if ($ctx.Handle -ne [IntPtr]::Zero -and [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            & $restartTimer
        }
    }.GetNewClosure())

    $adHocInputBox.Add_TextChanged({
        $adHocPlaceholder.Visibility = if ([string]::IsNullOrEmpty($adHocInputBox.Text)) {
            [System.Windows.Visibility]::Visible
        } else {
            [System.Windows.Visibility]::Collapsed
        }
    }.GetNewClosure())

    $adHocInputBox.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Return) {
            $_.Handled = $true
            & $submitAdHocPrompt
        } elseif ($_.Key -eq [System.Windows.Input.Key]::Up -and [string]::IsNullOrEmpty($adHocInputBox.Text) -and -not [string]::IsNullOrEmpty($ctx.LastSubmittedAdHoc)) {
            $adHocInputBox.Text = $ctx.LastSubmittedAdHoc
            $adHocInputBox.CaretIndex = $adHocInputBox.Text.Length
            $_.Handled = $true
        }
    }.GetNewClosure())

    $adHocSendBtn.Add_Click({
        & $submitAdHocPrompt
    }.GetNewClosure())

    $win.Add_Closing({
        if (-not $ctx.Closing) {
            $_.Cancel = $true
            & $dismissImpl
        }
    }.GetNewClosure())

    $copyBtn.Add_Click({
        if ($OnCopy) {
            & $OnCopy
            $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
        }
    }.GetNewClosure())

    $fullBtn.Add_Click({
        if ($OnFullResult) { & $OnFullResult }
    }.GetNewClosure())

    $errorActionBtn.Add_Click({
        if ($OnErrorAction -and $ctx.ErrorActionId) { & $OnErrorAction ([string]$ctx.ErrorActionId) }
    }.GetNewClosure())

    $togglePin = {
        $ctx.Pinned = -not $ctx.Pinned
        $win.Topmost = $true
        $pinHex = if ($ctx.Pinned) { '#C4B5FD' } else { '#B5AECB' }
        Set-FfWpfBtnIconText -Button $pinBtn -IconName 'pin' -Text $(if ($ctx.Pinned) { $txtUnpin } else { $txtPin }) -IconHex $pinHex -IconSize 11.5
        $pinBtn.Foreground = New-FfWpfBrush $pinHex
        if ($ctx.Pinned) { $timer.Stop() } else { & $restartTimer }
    }.GetNewClosure()

    $pinBtn.Add_Click($togglePin)

    $syncHistNavUi = {
        if ($null -eq $historyNavPanel) { return }
        if ($ctx.HistoryTotal -le 1) {
            $historyNavPanel.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        $historyNavPanel.Visibility = [System.Windows.Visibility]::Visible
        $histCounterText.Text = ([string]$ctx.HistoryCurrent + '/' + [string]$ctx.HistoryTotal)
        $histPrevBtn.IsEnabled = (-not $ctx.IsBusy) -and ($ctx.HistoryCurrent -gt 1)
        $histNextBtn.IsEnabled = (-not $ctx.IsBusy) -and ($ctx.HistoryCurrent -lt $ctx.HistoryTotal)
        $histPrevBtn.Opacity = if ($histPrevBtn.IsEnabled) { 1.0 } else { 0.35 }
        $histNextBtn.Opacity = if ($histNextBtn.IsEnabled) { 1.0 } else { 0.35 }
    }.GetNewClosure()

    if ($null -ne $histPrevBtn) {
        $histPrevBtn.Add_Click({
            if (-not $ctx.IsBusy -and $OnHistoryStep) { & $OnHistoryStep -1 }
        }.GetNewClosure())
    }
    if ($null -ne $histNextBtn) {
        $histNextBtn.Add_Click({
            if (-not $ctx.IsBusy -and $OnHistoryStep) { & $OnHistoryStep 1 }
        }.GetNewClosure())
    }

    $closeBtn.Add_Click({
        & $dismissImpl
        if ($OnClose) { & $OnClose }
    }.GetNewClosure())

    $pillClickHandler = {
        param($sender, $e)
        $null = $e
        if ($ctx.OnSwitchCommand) { & $ctx.OnSwitchCommand ([string]$sender.Tag) }
    }.GetNewClosure()

    $rebuildPills = {
        param([object[]]$Items, [string]$ActiveId, [bool]$AllowClick)
        if ($null -eq $Items -or $Items.Count -lt 2) {
            $commandPills.Children.Clear()
            $ctx.PillButtons = @()
            $ctx.PillSignature = ''
            $ctx.LastPillActiveId = ''
            $ctx.LastPillAllowClick = $null
            $commandPills.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        $entries = [Collections.Generic.List[object]]::new()
        $sigParts = [Collections.Generic.List[string]]::new()
        $shown = 0
        foreach ($item in $Items) {
            if ($shown -ge 6) { break }
            $cid = [string]$item.Id
            $label = [string]$item.Name
            if ($label.Length -gt 24) { $label = $label.Substring(0, 23) + [char]0x2026 }
            [void]$entries.Add(@{ Id = $cid; Label = $label })
            [void]$sigParts.Add($cid + '=' + $label)
            $shown++
        }
        $sig = ($sigParts -join "`n")
        $rebuilt = $false
        if ($ctx.PillSignature -cne $sig -or $ctx.PillButtons.Count -ne $entries.Count) {
            $commandPills.Children.Clear()
            $btns = [Collections.Generic.List[object]]::new()
            foreach ($entry in $entries) {
                $b = New-Object System.Windows.Controls.Button
                $b.Style = $pillStyle
                $b.Content = $entry.Label
                $b.Tag = $entry.Id
                $b.Add_Click($pillClickHandler)
                [void]$commandPills.Children.Add($b)
                [void]$btns.Add($b)
            }
            $ctx.PillButtons = @($btns)
            $ctx.PillSignature = $sig
            $ctx.LastPillActiveId = ''
            $ctx.LastPillAllowClick = $null
            $rebuilt = $true
        }
        if ($rebuilt -or $ctx.LastPillAllowClick -ne $AllowClick) {
            foreach ($b in $ctx.PillButtons) { $b.IsEnabled = $AllowClick }
            $ctx.LastPillAllowClick = $AllowClick
        }
        if ($rebuilt -or $ctx.LastPillActiveId -cne $ActiveId) {
            foreach ($b in $ctx.PillButtons) {
                if ([string]$b.Tag -ceq $ActiveId) {
                    $b.Background = $pillActiveBg
                    $b.BorderBrush = $pillActiveBorder
                    $b.Foreground = $pillActiveFg
                } else {
                    $b.ClearValue([System.Windows.Controls.Control]::BackgroundProperty)
                    $b.ClearValue([System.Windows.Controls.Control]::BorderBrushProperty)
                    $b.ClearValue([System.Windows.Controls.Control]::ForegroundProperty)
                }
            }
            $ctx.LastPillActiveId = $ActiveId
        }
        if ($commandPills.Visibility -ne [System.Windows.Visibility]::Visible) {
            $commandPills.Visibility = [System.Windows.Visibility]::Visible
        }
    }.GetNewClosure()

    $api = [pscustomobject]@{
        Context = $ctx
        Window = $win
        Prepare = {
            if (-not $ctx.Initialized) {
                $win.Opacity = 0
                $win.Show()
                $ctx.Initialized = $true
                & $dismissImpl
                $win.Opacity = 1
            }
        }.GetNewClosure()
        Present = {
            if (-not $ctx.Initialized) {
                $win.Show()
                $ctx.Initialized = $true
            }
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_SHOWNA)
            } else {
                $win.Show()
            }
            & $restartTimer
        }.GetNewClosure()
        Dismiss = $dismissImpl
        Close = {
            $ctx.Closing = $true
            $timer.Stop()
            try { $win.Close() } catch {}
        }.GetNewClosure()
        IsShown = {
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                return [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)
            }
            return [bool]$win.IsVisible
        }.GetNewClosure()
        IsEnabled = {
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                return [FfWpfPopupWin32]::IsWindowEnabled($ctx.Handle)
            }
            return $true
        }.GetNewClosure()
        SetCommands = {
            param([object[]]$Items, [string]$ActiveId = '', [bool]$AllowSwitch = $false)
            $ctx.Commands = @($Items)
            $ctx.ActiveCommandId = $ActiveId
            & $rebuildPills $ctx.Commands $ActiveId $AllowSwitch
        }.GetNewClosure()
        SetState = {
            param(
                [string]$Title = 'FF Assistant',
                [string]$Body = '',
                [string]$Source = '',
                [bool]$CanCopy = $false,
                [bool]$Copied = $false,
                [bool]$Busy = $false,
                [string]$ActiveCommandId = '',
                [bool]$AllowSwitch = $false,
                [bool]$CanFull = $false,
                [object[]]$NotionSources = @(),
                [object[]]$NotionConflicts = @(),
                [string]$ErrorActionId = '',
                [string]$ErrorActionLabel = ''
            )
            $ctx.IsBusy = $Busy
            $ctx.PlainText = $Body
            $ctx.ErrorActionId = $ErrorActionId
            if ($Busy) { & $endAdHocFocus }
            $titleText.Text = $Title
            & $setCardSource $Source
            $freshBtn.IsEnabled = -not $Busy
            $adHocInputBox.IsEnabled = -not $Busy
            $adHocSendBtn.IsEnabled = -not $Busy
            if ($null -ne $adHocNotionToggle) { $adHocNotionToggle.IsEnabled = -not $Busy }
            $followUpAvail = ($CanCopy -or $AllowSwitch) -and (-not $Busy) -and (-not [string]::IsNullOrWhiteSpace($Body)) -and ([string]::IsNullOrWhiteSpace($ErrorActionId))
            $ctx.FollowUpAvailable = $followUpAvail
            if (-not $followUpAvail) { $ctx.FollowUpForAdHoc = $false }
            if ($null -ne $adHocFollowUpToggle) {
                $adHocFollowUpToggle.IsEnabled = $followUpAvail
                $adHocFollowUpToggle.Visibility = if ($followUpAvail) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            }
            & $syncAdHocNotionUi
            $adHocPanel.Opacity = if ($Busy) { 0.68 } else { 1.0 }
            & $setNotionCandidatesImpl @()
            $adHocSendBtn.ToolTip = if ($ctx.FollowUpForAdHoc) {
                'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' z karty'
            } elseif ($AllowSwitch) {
                'Zadaj pytanie na aktualnie pobranym fragmencie'
            } else {
                'Pobierze aktualny fragment i odpowie na pytanie'
            }
            $copyBtn.IsEnabled = $CanCopy
            $fullBtn.IsEnabled = ($CanCopy -or $CanFull)
            if (-not [string]::IsNullOrWhiteSpace($ErrorActionId) -and -not [string]::IsNullOrWhiteSpace($ErrorActionLabel)) {
                $errorActionBtn.Content = $ErrorActionLabel
                $errorActionBtn.Visibility = [System.Windows.Visibility]::Visible
                $errorActionBtn.IsEnabled = -not $Busy
            } else {
                $errorActionBtn.Content = ''
                $errorActionBtn.Visibility = [System.Windows.Visibility]::Collapsed
            }
            $copiedBadge.Visibility = if ($Copied) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Body
            $notionSourcesPanel.Children.Clear()
            $nsArr = @($NotionSources | Where-Object { $null -ne $_ })
            $ncArr = @($NotionConflicts | Where-Object { $null -ne $_ })
            if ($nsArr.Count -gt 0 -or $ncArr.Count -gt 0) {
                $nOpenCb = $OnOpenNotionUrl
                $srcIdx = 1
                foreach ($ns in $nsArr) {
                    if ($srcIdx -gt 3) { break }
                    $sb = New-Object System.Windows.Controls.Button
                    $sb.Style = $notionRefStyle
                    $stitle = [string]$ns.title
                    if ($stitle.Length -gt 24) { $stitle = $stitle.Substring(0, 23) + [char]0x2026 }
                    Set-FfWpfNotionRefChipContent -Button $sb -TagText ('N' + $srcIdx) -TitleText $stitle -FontSize 10.5
                    $sb.Tag = [string]$ns.url
                    $sb.ToolTip = ([string]$ns.title + ' (' + [string]$ns.meetingDate + ', ' + [string]$ns.evidenceKind + ')')
                    $sb.Add_Click({
                        param($sender, $e)
                        if ($nOpenCb -and $sender.Tag) { & $nOpenCb ([string]$sender.Tag) }
                    }.GetNewClosure())
                    [void]$notionSourcesPanel.Children.Add($sb)
                    $srcIdx++
                }
                if ($ncArr.Count -gt 0) {
                    $warnBd = New-Object System.Windows.Controls.Border
                    $warnBd.Background = New-FfWpfBrush '#362418'
                    $warnBd.BorderBrush = New-FfWpfBrush '#D69E2E'
                    $warnBd.BorderThickness = New-Object System.Windows.Thickness(1)
                    $warnBd.CornerRadius = New-Object System.Windows.CornerRadius(5)
                    $warnBd.Padding = New-Object System.Windows.Thickness(7, 2, 7, 2)
                    $warnBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 4)
                    $wt = New-Object System.Windows.Controls.TextBlock
                    $wt.Text = ('Konflikt (' + $ncArr.Count + ')')
                    $wt.Foreground = New-FfWpfBrush '#FBD38D'
                    $wt.FontSize = 10.5
                    $warnBd.Child = $wt
                    [void]$notionSourcesPanel.Children.Add($warnBd)
                }
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Visible
                if ($null -ne $notionSourcesBar) { $notionSourcesBar.Visibility = [System.Windows.Visibility]::Visible }
            } else {
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Collapsed
                if ($null -ne $notionSourcesBar) { $notionSourcesBar.Visibility = [System.Windows.Visibility]::Collapsed }
            }
            $bodyScroll.ScrollToTop()
            if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
            & $rebuildPills $ctx.Commands $ctx.ActiveCommandId ($AllowSwitch -and (-not $Busy))
            if ($Busy) { $timer.Stop() }
            & $syncHistNavUi
        }.GetNewClosure()
        SetStream = {
            param(
                [string]$Title = 'FF Assistant',
                [string]$Body = '',
                [string]$Source = '',
                [string]$ActiveCommandId = ''
            )
            $alreadyStreaming = ($ctx.IsBusy -and $bodyPanel.Children.Count -eq 1 -and
                $bodyPanel.Children[0] -is [System.Windows.Controls.TextBlock] -and
                [string]$bodyPanel.Children[0].Tag -ceq 'stream')
            $ctx.IsBusy = $true
            $ctx.PlainText = $Body
            if ($alreadyStreaming) {
                $existingStream = [System.Windows.Controls.TextBlock]$bodyPanel.Children[0]
                if ($existingStream.Text -cne $Body) {
                    $existingStream.Text = $Body
                    $bodyScroll.ScrollToEnd()
                }
                if ($titleText.Text -cne $Title) { $titleText.Text = $Title }
                if ($ctx.LastStreamSource -cne $Source) {
                    $ctx.LastStreamSource = $Source
                    & $setCardSource $Source
                }
                if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
                if ($ctx.LastPillAllowClick -ne $false -or $ctx.LastPillActiveId -cne $ctx.ActiveCommandId) {
                    & $rebuildPills $ctx.Commands $ctx.ActiveCommandId $false
                }
                return
            }
            $ctx.ErrorActionId = ''
            $ctx.LastStreamSource = $Source
            & $endAdHocFocus
            $freshBtn.IsEnabled = $false
            $adHocInputBox.IsEnabled = $false
            $adHocSendBtn.IsEnabled = $false
            if ($null -ne $adHocNotionToggle) { $adHocNotionToggle.IsEnabled = $false }
            $ctx.FollowUpAvailable = $false
            if ($null -ne $adHocFollowUpToggle) { $adHocFollowUpToggle.IsEnabled = $false }
            $adHocPanel.Opacity = 0.68
            & $setNotionCandidatesImpl @()
            $errorActionBtn.Content = ''
            $errorActionBtn.Visibility = [System.Windows.Visibility]::Collapsed
            if ($titleText.Text -cne $Title) { $titleText.Text = $Title }
            & $setCardSource $Source
            if ($copyBtn.IsEnabled) { $copyBtn.IsEnabled = $false }
            if ($fullBtn.IsEnabled) { $fullBtn.IsEnabled = $false }
            if ($copiedBadge.Visibility -ne [System.Windows.Visibility]::Collapsed) {
                $copiedBadge.Visibility = [System.Windows.Visibility]::Collapsed
            }
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Body -PlainStream
            $bodyScroll.ScrollToEnd()
            if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
            if ($ctx.LastPillAllowClick -ne $false -or $ctx.LastPillActiveId -cne $ctx.ActiveCommandId) {
                & $rebuildPills $ctx.Commands $ctx.ActiveCommandId $false
            }
            $timer.Stop()
            & $syncHistNavUi
        }.GetNewClosure()
        SetHistory = {
            param([int]$Current = 0, [int]$Total = 0)
            $ctx.HistoryCurrent = [Math]::Max(0, $Current)
            $ctx.HistoryTotal = [Math]::Max(0, $Total)
            & $syncHistNavUi
        }.GetNewClosure()
        SetAdHocNotion = {
            param([bool]$Enabled = $false)
            $ctx.UseNotionForAdHoc = [bool]$Enabled
            & $syncAdHocNotionUi
        }.GetNewClosure()
        SetNotionCandidates = $setNotionCandidatesImpl
        SetActionShortcuts = $applyActionShortcuts
        TogglePin = $togglePin
        SubmitAdHoc = $submitAdHocPrompt
        FocusAdHoc = $presentCardAdHocFocus
        EndAdHocFocus = $endAdHocFocus
        MarkCopied = { $copiedBadge.Visibility = [System.Windows.Visibility]::Visible }.GetNewClosure()
    }
    return $api
}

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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfFullBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
        <TextBlock x:Name="FullTitle" Text="FF Assistant" Foreground="#F4F5FA" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="FullSource" Text="" Foreground="#B6B8CE" FontSize="12" Margin="0,3,0,0"/>
      </StackPanel>
      <Border x:Name="FullCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#1E3A2F" BorderBrush="#38A169" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="FullCopiedText" Text="Skopiowano" Foreground="#81E6D9" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <Grid Grid.Row="1">
      <Border x:Name="FullPreviewBorder" Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="18,14,18,14" TextOptions.TextFormattingMode="Display" TextOptions.TextRenderingMode="ClearType">
        <ScrollViewer x:Name="FullPreviewScroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="FullBodyPanel" Margin="0,0,4,0"/>
        </ScrollViewer>
      </Border>
      <TextBox x:Name="FullEditBox"
               Visibility="Collapsed"
               AcceptsReturn="True"
               TextWrapping="Wrap"
               VerticalScrollBarVisibility="Auto"
               Background="#171832"
               Foreground="#F4F5FA"
               CaretBrush="#F4F5FA"
               BorderBrush="#5F5696"
               BorderThickness="1"
               Padding="14"
               FontFamily="Consolas, Segoe UI"
               FontSize="13"/>
    </Grid>
    <Border x:Name="FullNotionBox" Grid.Row="2" Visibility="Collapsed" Background="#16182F" BorderBrush="#393D6B" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,10,0,0">
      <StackPanel x:Name="FullNotionStack"/>
    </Border>
    <TextBlock x:Name="FullNote" Grid.Row="3" Text="" Foreground="#B6B8CE" FontSize="11.5" Margin="0,10,0,10" TextWrapping="Wrap"/>
    <Grid Grid.Row="4">
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="CopyPlainBtn" Style="{StaticResource FfFullBtn}" Background="#7552E8" BorderBrush="#9B7BFF" Content="Kopiuj tekst"/>
        <Button x:Name="CopyMdBtn" Style="{StaticResource FfFullBtn}" Content="Kopiuj Markdown"/>
        <Button x:Name="EditToggleBtn" Style="{StaticResource FfFullBtn}" Content="Edytuj"/>
        <Button x:Name="SaveNotionBtn" Style="{StaticResource FfFullBtn}" Content="Zapisz do Notion" Visibility="Collapsed"/>
      </StackPanel>
      <Button x:Name="FullCloseBtn" Style="{StaticResource FfFullBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

    $dpiScale = Get-FfSystemDpiScale
    $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $waW = [double]$wa.Width / $dpiScale
    $waH = [double]$wa.Height / $dpiScale
    if ($win.Width -gt ($waW - 40)) { $win.Width = [Math]::Max(460, $waW - 40) }
    if ($win.Height -gt ($waH - 48)) { $win.Height = [Math]::Max(340, $waH - 48) }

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
        $hdr.Foreground = New-FfWpfBrush '#D4C4FF'
        $hdr.FontWeight = [System.Windows.FontWeights]::SemiBold
        $hdr.FontSize = 12.5
        $hdr.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
        [void]$fullNotionStack.Children.Add($hdr)
        if ($ncList.Count -gt 0) {
            $cfTb = New-Object System.Windows.Controls.TextBlock
            $cfParts = @()
            foreach ($cf in $ncList) { $cfParts += ([string]$cf.newer.title + ' vs ' + [string]$cf.older.title + ' [' + [string]$cf.reason + ']') }
            $cfTb.Text = ('Uwaga ' + [char]0x2014 + ' sprzeczno' + [char]0x015B + 'ci: ' + ($cfParts -join '; '))
            $cfTb.Foreground = New-FfWpfBrush '#FBD38D'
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
            Set-FfWpfNotionRefChipContent -Button $sBtn -TagText ('N' + $idxN) -TitleText ([string]$ns.title + ' (' + [string]$ns.meetingDate + ', ' + [string]$ns.evidenceKind + ')') -FontSize 11
            $sBtn.Tag = [string]$ns.url
            $sBtn.Padding = New-Object System.Windows.Thickness(6, 3, 7, 3)
            $sBtn.Margin = New-Object System.Windows.Thickness(0, 0, 8, 2)
            $sBtn.Background = New-FfWpfBrush '#0C212A'
            $sBtn.Foreground = New-FfWpfBrush '#CBEAE6'
            $sBtn.BorderBrush = New-FfWpfBrush '#225568'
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
    Set-FfWpfBtnIconText -Button $copyMdBtn -IconName 'copy' -Text 'Kopiuj Markdown' -IconHex '#DFD6FF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#DFD6FF' -IconSize 12.5
    if ($null -ne $saveNotionBtn -and $null -ne $OnSaveNotion) {
        $saveNotionBtn.Visibility = [System.Windows.Visibility]::Visible
        Set-FfWpfBtnIconText -Button $saveNotionBtn -IconName 'book' -Text 'Zapisz do Notion' -IconHex '#9EEAD9' -IconSize 12.5
    }
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11.5
    $editBox.Text = $Markdown
    $plainText = ConvertTo-FfPlainText -Markdown $Markdown
    Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Markdown -FullDocument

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
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $latest -FullDocument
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
            Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd') -IconHex '#DFD6FF' -IconSize 12.5
            [void]$editBox.Focus()
            $editBox.CaretIndex = $editBox.Text.Length
        } else {
            & $syncEdited
            $editBox.Visibility = [System.Windows.Visibility]::Collapsed
            $previewBorder.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editToggleBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#DFD6FF' -IconSize 12.5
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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfEmoBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
        <TextBlock x:Name="EmoTitle" Text="Analiza tonu (Emotion)" Foreground="#F4F5FA" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="EmoSource" Text="" Foreground="#B6B8CE" FontSize="12" Margin="0,3,0,0"/>
      </StackPanel>
      <Border x:Name="EmoCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#1E3A2F" BorderBrush="#38A169" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="EmoCopiedText" Text="Skopiowano" Foreground="#81E6D9" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <ScrollViewer Grid.Row="1" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
      <StackPanel>
        <Border Background="#1B1F3A" BorderBrush="#464972" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,0,0,10">
          <TextBlock x:Name="EmoDisclaimer" Foreground="#C8CCE4" FontSize="12" TextWrapping="Wrap"/>
        </Border>
        <Border x:Name="EmoUncertaintyAlert" Background="#2E2216" BorderBrush="#D69E2E" BorderThickness="1" CornerRadius="8" Padding="10" Margin="0,0,0,10" Visibility="Collapsed">
          <TextBlock x:Name="EmoUncertaintyAlertText" Foreground="#FBD38D" FontSize="12.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
        </Border>
        <Border Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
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
              <TextBlock Text="TON" Foreground="#9B9FBA" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoToneValue" Foreground="#F4F5FA" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="0" Grid.Column="1" Margin="0,0,0,8">
              <TextBlock Text="WALENCJA" Foreground="#9B9FBA" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoValenceValue" Foreground="#F4F5FA" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="1" Grid.Column="0" Margin="0,0,10,0">
              <TextBlock Text="INTENSYWNOSC" Foreground="#9B9FBA" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoIntensityValue" Foreground="#F4F5FA" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Row="1" Grid.Column="1">
              <TextBlock Text="NIEPEWNOSC" Foreground="#9B9FBA" FontSize="11" FontWeight="SemiBold"/>
              <TextBlock x:Name="EmoUncertaintyValue" Foreground="#F4F5FA" FontSize="13.5" FontWeight="SemiBold" TextWrapping="Wrap"/>
            </StackPanel>
          </Grid>
        </Border>
        <Border Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
          <StackPanel x:Name="EmoEvidencePanel"/>
        </Border>
        <Border Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,10">
          <StackPanel x:Name="EmoRisksPanel"/>
        </Border>
        <Border Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="14" Margin="0,0,0,4">
          <StackPanel>
            <TextBlock x:Name="EmoRewriteHeader" Text="Neutralna / asertywna redakcja" Foreground="#F4F5FA" FontSize="13" FontWeight="SemiBold" Margin="0,0,0,6"/>
            <TextBox x:Name="EmoRewriteBox" AcceptsReturn="True" TextWrapping="Wrap" MinHeight="64" Background="#151630" Foreground="#F4F5FA" CaretBrush="#F4F5FA" BorderBrush="#464972" BorderThickness="1" Padding="10" FontSize="13"/>
          </StackPanel>
        </Border>
      </StackPanel>
    </ScrollViewer>
    <Grid Grid.Row="2" Margin="0,12,0,0">
      <Button x:Name="CopyRewriteBtn" Style="{StaticResource FfEmoBtn}" HorizontalAlignment="Left" Background="#7552E8" BorderBrush="#9B7BFF" Content="Kopiuj redakcje"/>
      <Button x:Name="EmoCloseBtn" Style="{StaticResource FfEmoBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

    $dpiScale = Get-FfSystemDpiScale
    $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $waW = [double]$wa.Width / $dpiScale
    $waH = [double]$wa.Height / $dpiScale
    if ($win.Width -gt ($waW - 40)) { $win.Width = [Math]::Max(460, $waW - 40) }
    if ($win.Height -gt ($waH - 48)) { $win.Height = [Math]::Max(360, $waH - 48) }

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
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11.5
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
        $uncAlertTb.Text = 'Wysoka niepewno' + [char]0x015B + [char]0x0107 + ' lub brak dostatecznych danych ' + [char]0x2014 + ' interpretuj wynik ostro' + [char]0x017C + 'nie i opieraj si' + [char]0x0119 + ' na kontek' + [char]0x015B + 'cie ca' + [char]0x0142 + 'ej rozmowy.'
    }

    $addSectionHeading = {
        param($panel, [string]$label)
        $h = New-Object System.Windows.Controls.TextBlock
        $h.Text = $label
        $h.Foreground = (New-FfWpfBrush '#F4F5FA')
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
        $emptyEv.Foreground = (New-FfWpfBrush '#FBD38D')
        $emptyEv.FontSize = 12.5
        $emptyEv.TextWrapping = [System.Windows.TextWrapping]::Wrap
        [void]$evidencePanel.Children.Add($emptyEv)
    } else {
        foreach ($ev in $evList) {
            $quoteBorder = New-Object System.Windows.Controls.Border
            $quoteBorder.BorderBrush = (New-FfWpfBrush '#9373FF')
            $quoteBorder.BorderThickness = [System.Windows.Thickness]::new(3, 0, 0, 0)
            $quoteBorder.Background = (New-FfWpfBrush '#161730')
            $quoteBorder.Padding = [System.Windows.Thickness]::new(10, 6, 8, 6)
            $quoteBorder.Margin = [System.Windows.Thickness]::new(0, 2, 0, 6)
            $sp = New-Object System.Windows.Controls.StackPanel
            $qt = New-Object System.Windows.Controls.TextBlock
            $qt.Text = '"' + [string]$ev.quote + '"'
            $qt.Foreground = (New-FfWpfBrush '#E2E4F5')
            $qt.FontStyle = [System.Windows.FontStyles]::Italic
            $qt.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [void]$sp.Children.Add($qt)
            if ($ev.observation) {
                $ob = New-Object System.Windows.Controls.TextBlock
                $ob.Text = [string]$ev.observation
                $ob.Foreground = (New-FfWpfBrush '#B6B8CE')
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
        $noneTb.Foreground = (New-FfWpfBrush '#B6B8CE')
        $noneTb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        [void]$risksPanel.Children.Add($noneTb)
    } else {
        foreach ($r in $riskList) {
            $rt = New-Object System.Windows.Controls.TextBlock
            $rt.Text = ([string][char]0x2022) + ' Ryzyko: ' + [string]$r
            $rt.Foreground = (New-FfWpfBrush '#F4F5FA')
            $rt.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $rt.Margin = [System.Windows.Thickness]::new(0, 0, 0, 3)
            [void]$risksPanel.Children.Add($rt)
        }
        foreach ($c in $coachList) {
            $ct = New-Object System.Windows.Controls.TextBlock
            $ct.Text = ([string][char]0x2022) + ' Wskaz' + [char]0x00F3 + 'wka: ' + [string]$c
            $ct.Foreground = (New-FfWpfBrush '#C7BAFF')
            $ct.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $ct.Margin = [System.Windows.Thickness]::new(0, 2, 0, 2)
            [void]$risksPanel.Children.Add($ct)
        }
    }

    $rewriteBox.Text = $Rewrite
    if ([string]::IsNullOrWhiteSpace($Rewrite)) {
        $copyRewriteBtn.IsEnabled = $false
    }
    $rewriteBox.Add_TextChanged({
        $copyRewriteBtn.IsEnabled = -not [string]::IsNullOrWhiteSpace([string]$rewriteBox.Text)
    }.GetNewClosure())

    $stateObj = [pscustomobject]@{
        Window = $win
        IsDisposed = $false
        Controls = @{
            DisclaimerText = $disclaimerTb
            UncertaintyAlert = $uncAlert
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
        $txt = [string]$rewriteBox.Text
        if (-not [string]::IsNullOrWhiteSpace($txt) -and $OnCopyRewrite) {
            & $OnCopyRewrite $txt
            $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
        }
    }.GetNewClosure())
    $closeBtn.Add_Click({ $win.Close() }.GetNewClosure())

    return $stateObj
}

function global:Set-FfWindowDarkChrome {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Forms.Form]$Form,
        [int]$CaptionColorRef = 0x001E100F,
        [int]$TextColorRef = 0x00FAF5F4,
        [int]$BorderColorRef = 0x004F2E2B
    )
    if (-not ('FfDwmChromeWin32' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FfDwmChromeWin32 {
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool DestroyIcon(IntPtr hIcon);
}
'@ -ErrorAction SilentlyContinue
    }
    try {
        $bmp = New-Object System.Drawing.Bitmap(32, 32)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
            $g.Clear([System.Drawing.Color]::Transparent)
            $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
            $r = 8
            $gp.AddArc(1, 1, $r * 2, $r * 2, 180, 90)
            $gp.AddArc(30 - $r * 2, 1, $r * 2, $r * 2, 270, 90)
            $gp.AddArc(30 - $r * 2, 30 - $r * 2, $r * 2, $r * 2, 0, 90)
            $gp.AddArc(1, 30 - $r * 2, $r * 2, $r * 2, 90, 90)
            $gp.CloseFigure()
            $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                ([System.Drawing.Rectangle]::new(0, 0, 32, 32)),
                ([System.Drawing.Color]::FromArgb(156, 122, 255)),
                ([System.Drawing.Color]::FromArgb(104, 67, 230)),
                45.0
            )
            try { $g.FillPath($grad, $gp) } finally { $grad.Dispose(); $gp.Dispose() }
            $fnt = New-Object System.Drawing.Font('Segoe UI', 16, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
            $sf = New-Object System.Drawing.StringFormat
            $sf.Alignment = [System.Drawing.StringAlignment]::Center
            $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
            try { $g.DrawString('F', $fnt, [System.Drawing.Brushes]::White, ([System.Drawing.RectangleF]::new(0, 1, 32, 31)), $sf) } finally { $fnt.Dispose(); $sf.Dispose() }
        } finally {
            $g.Dispose()
        }
        $hIcon = $bmp.GetHicon()
        try {
            $tmpIcon = [System.Drawing.Icon]::FromHandle($hIcon)
            $clonedIcon = $tmpIcon.Clone()
            $Form.Icon = $clonedIcon
            $tmpIcon.Dispose()
        } finally {
            [void][FfDwmChromeWin32]::DestroyIcon($hIcon)
            $bmp.Dispose()
        }
    } catch {}

    $applyDwm = {
        try {
            $h = $Form.Handle
            if ($h -eq [IntPtr]::Zero) { return }
            [int]$dark = 1
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 19, [ref]$dark, 4)
            [int]$cap = $CaptionColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 35, [ref]$cap, 4)
            [int]$txt = $TextColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 36, [ref]$txt, 4)
            [int]$brd = $BorderColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 34, [ref]$brd, 4)
        } catch {}
    }.GetNewClosure()

    if ($Form.IsHandleCreated) { & $applyDwm }
    $Form.Add_HandleCreated($applyDwm)
}

function global:New-FfWpfMainSurface {
    param(
        [string]$ModeBadgeText = 'Desktop Live',
        [bool]$IsDesktop = $true,
        [bool]$HasExport = $false,
        [string]$StartLabel = 'Uruchom Desktop',
        [string]$ApproveLabel = 'Wyslij do OpenAI',
        [scriptblock]$OnStart,
        [scriptblock]$OnStop,
        [scriptblock]$OnHint,
        [scriptblock]$OnAdHoc,
        [scriptblock]$OnAutoQuestions,
        [scriptblock]$OnAutoIntervalChanged,
        [scriptblock]$OnAutoRoleChanged,
        [scriptblock]$OnCancel,
        [scriptblock]$OnSelectCommand,
        [scriptblock]$OnCommands,
        [scriptblock]$OnApiKey,
        [scriptblock]$OnEmotion,
        [scriptblock]$OnKnowledge,
        [scriptblock]$OnToggleFast,
        [scriptblock]$OnSlice,
        [scriptblock]$OnRestoreSlice,
        [scriptblock]$OnApprove,
        [scriptblock]$OnExport,
        [scriptblock]$OnMinimizeToTray,
        [scriptblock]$OnDiagAction,
        [scriptblock]$OnClipboardAssist,
        [scriptblock]$OnClipboardChooser,
        [scriptblock]$OnWrapUp,
        [scriptblock]$OnToggleMemory,
        [scriptblock]$OnToggleAutoMemory,
        [scriptblock]$OnResetMemory,
        [scriptblock]$OnViewMemory
    )
    Initialize-FfWpfRuntime

    $xaml = @'
<Grid xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
      xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
      TextElement.FontFamily="Segoe UI"
      SnapsToDevicePixels="True"
      UseLayoutRounding="True"
      TextOptions.TextFormattingMode="Display">
  <Grid.Background>
    <LinearGradientBrush StartPoint="0,0" EndPoint="0.3,1">
      <GradientStop Color="#0F101E" Offset="0"/>
      <GradientStop Color="#141528" Offset="0.6"/>
      <GradientStop Color="#111223" Offset="1"/>
    </LinearGradientBrush>
  </Grid.Background>
  <Grid.Resources>
    __FF_MAIN_DARK_STYLES__

    <Style x:Key="FfPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#A58BFF"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="16,8"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#8E6BFF" Offset="0"/>
            <GradientStop Color="#6A45E6" Offset="1"/>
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
                <Setter TargetName="bd" Property="BorderBrush" Value="#C4B2FF"/>
                <Setter TargetName="bd" Property="Opacity" Value="0.94"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Opacity" Value="0.85"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#1C1E33"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#2A2D4A"/>
                <Setter Property="Foreground" Value="#5E6282"/>
                <Setter Property="Cursor" Value="Arrow"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="FfSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="#1E2038"/>
      <Setter Property="BorderBrush" Value="#34375C"/>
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
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#242744"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#17182B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#242740"/>
                <Setter Property="Foreground" Value="#555978"/>
                <Setter Property="Cursor" Value="Arrow"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="FfDangerBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="Foreground" Value="#FCA5A5"/>
      <Setter Property="Background" Value="#2E1926"/>
      <Setter Property="BorderBrush" Value="#7A3248"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#3E2031"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#F87171"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#17182B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#242740"/>
                <Setter Property="Foreground" Value="#555978"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="FfToggleSwitch" TargetType="CheckBox">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <Border x:Name="track" Width="38" Height="21" CornerRadius="10.5" Background="#262947" BorderBrush="#3E426D" BorderThickness="1" Margin="0,0,9,0">
                <Ellipse x:Name="knob" Width="15" Height="15" Fill="#B4B8D4" HorizontalAlignment="Left" Margin="2,0,2,0"/>
              </Border>
              <ContentPresenter VerticalAlignment="Center"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="track" Property="Background" Value="#7C5CFF"/>
                <Setter TargetName="track" Property="BorderBrush" Value="#A78BFA"/>
                <Setter TargetName="knob" Property="Fill" Value="#FFFFFF"/>
                <Setter TargetName="knob" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="track" Property="BorderBrush" Value="#B8A3FF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="FfAutoQBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center">
                <Path Data="M2 8V6 M5 11.5V2.5 M8 9.5V4.5 M11 12.5V1.5 M13.5 8.5V5.5" Width="13" Height="13" Stretch="Uniform" Stroke="#B5A6FF" StrokeThickness="1.65" StrokeStartLineCap="Round" StrokeEndLineCap="Round" Margin="0,0,7,0" VerticalAlignment="Center"/>
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </StackPanel>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#17182B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#242740"/>
                <Setter Property="Foreground" Value="#555978"/>
                <Setter Property="Cursor" Value="Arrow"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="FfDiagPillBtn" TargetType="Button">
      <Setter Property="Background" Value="#141628"/>
      <Setter Property="BorderBrush" Value="#2D3154"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Foreground" Value="#D4D8F0"/>
      <Setter Property="Padding" Value="9,3"/>
      <Setter Property="FontSize" Value="11"/>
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
                <Setter TargetName="bd" Property="BorderBrush" Value="#7C5CFF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Grid.Resources>

  <Grid Margin="22,14,22,12">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Header -->
    <StackPanel Grid.Row="0" Margin="0,0,0,10">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center" Margin="0,0,12,0">
          <Border x:Name="MainBrandBadge" Width="36" Height="36" CornerRadius="10" Margin="0,0,11,0">
            <Border.Background>
              <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                <GradientStop Color="#9B7BFF" Offset="0"/>
                <GradientStop Color="#6843E6" Offset="1"/>
              </LinearGradientBrush>
            </Border.Background>
          </Border>
          <StackPanel VerticalAlignment="Center">
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <TextBlock Text="FF Assistant" Foreground="#F8F9FC" FontSize="17" FontWeight="SemiBold" VerticalAlignment="Center"/>
              <Border x:Name="ModeBadge" Background="#251F46" BorderBrush="#4C3E8F" BorderThickness="1" CornerRadius="10" Padding="8,2" Margin="9,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="ModeBadgeText" Text="Desktop Live" Foreground="#D4C4FF" FontSize="11" FontWeight="SemiBold"/>
              </Border>
              <Border x:Name="ConnBadge" Background="#1D2036" BorderBrush="#33375A" BorderThickness="1" CornerRadius="10" Padding="8,2" Margin="7,0,0,0" VerticalAlignment="Center">
                <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                  <Ellipse x:Name="ConnDot" Width="7" Height="7" Fill="#8B90B5" Margin="0,0,6,0" VerticalAlignment="Center"/>
                  <TextBlock x:Name="ConnText" Text="Gotowy" Foreground="#C8CCE6" FontSize="11" FontWeight="SemiBold"/>
                </StackPanel>
              </Border>
            </StackPanel>
            <TextBlock x:Name="HeaderSubtitle" Text="Fireflies Desktop + OpenAI" Foreground="#8C91B4" FontSize="11.5" Margin="0,2,0,0" TextTrimming="CharacterEllipsis"/>
          </StackPanel>
        </StackPanel>
        <Button Grid.Column="1" x:Name="BtnSessionToggle" Style="{StaticResource FfPrimaryBtn}" Content="Uruchom Desktop" VerticalAlignment="Center"/>
      </Grid>
      <Border Background="#141628" BorderBrush="#242742" BorderThickness="1" CornerRadius="11" Padding="8,5" Margin="0,9,0,0">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <WrapPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center" Margin="0,0,8,0">
            <Button x:Name="BtnCommands" Style="{StaticResource FfSecondaryBtn}" Content="Polecenia" Padding="9,4" FontSize="11.5" Margin="0,0,6,0"/>
            <Button x:Name="BtnApiKey" Style="{StaticResource FfSecondaryBtn}" Visibility="Collapsed" Padding="9,4" FontSize="11.5" Margin="0,0,6,0">
              <StackPanel x:Name="BtnApiKeyInner" Orientation="Horizontal" VerticalAlignment="Center">
                <Ellipse x:Name="ApiKeyDot" Width="7" Height="7" Fill="#FBBF24" Margin="0,0,6,0" VerticalAlignment="Center"/>
                <TextBlock Text="Klucz API" VerticalAlignment="Center"/>
              </StackPanel>
            </Button>
            <Button x:Name="BtnEmotion" Style="{StaticResource FfSecondaryBtn}" Content="Ton" Padding="9,4" FontSize="11.5" Margin="0,0,6,0"/>
            <Button x:Name="BtnKnowledge" Style="{StaticResource FfSecondaryBtn}" Content="Wiedza" Padding="9,4" FontSize="11.5" Margin="0,0,6,0"/>
            <Button x:Name="BtnMinimizeTray" Style="{StaticResource FfSecondaryBtn}" Content="Do traya" Padding="9,4" FontSize="11.5"/>
          </WrapPanel>
          <WrapPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center" HorizontalAlignment="Right">
            <Button x:Name="BtnDiagFireflies" Style="{StaticResource FfDiagPillBtn}" Padding="8,3.5" FontSize="11" Margin="0,0,6,0">
              <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                <Ellipse x:Name="DiagFirefliesDot" Width="6.5" Height="6.5" Fill="#8B90B5" Margin="0,0,5,0" VerticalAlignment="Center"/>
                <TextBlock x:Name="DiagFirefliesText" Text="Fireflies UIA: ..." VerticalAlignment="Center"/>
              </StackPanel>
            </Button>
            <Button x:Name="BtnDiagOpenAi" Style="{StaticResource FfDiagPillBtn}" Padding="8,3.5" FontSize="11" Margin="0,0,6,0">
              <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                <Ellipse x:Name="DiagOpenAiDot" Width="6.5" Height="6.5" Fill="#8B90B5" Margin="0,0,5,0" VerticalAlignment="Center"/>
                <TextBlock x:Name="DiagOpenAiText" Text="OpenAI: ..." VerticalAlignment="Center"/>
              </StackPanel>
            </Button>
            <Button x:Name="BtnDiagBudgetNotion" Style="{StaticResource FfDiagPillBtn}" Padding="8,3.5" FontSize="11" Margin="0">
              <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                <Ellipse x:Name="DiagBudgetDot" Width="6.5" Height="6.5" Fill="#8B90B5" Margin="0,0,5,0" VerticalAlignment="Center"/>
                <TextBlock x:Name="DiagBudgetText" Text="Budzet/Notion: ..." VerticalAlignment="Center"/>
              </StackPanel>
            </Button>
          </WrapPanel>
        </Grid>
      </Border>
    </StackPanel>

    <!-- Command & Trigger Dock -->
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2A2D4D" BorderThickness="1" CornerRadius="14" Padding="15,12" Margin="0,0,0,10">
      <Grid>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>
        <Grid Grid.Row="0" Margin="0,0,0,10">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBlock Grid.Column="0" x:Name="CmdSectionLabel" Text="POLECENIA" Foreground="#8F94BA" FontSize="11" FontWeight="Bold" VerticalAlignment="Center"/>
          <CheckBox Grid.Column="1" x:Name="ToggleFastMode" Style="{StaticResource FfToggleSwitch}" Content="Tryb szybki (1 skrot)" VerticalAlignment="Center"/>
        </Grid>

        <WrapPanel Grid.Row="1" x:Name="CommandPillsPanel" Orientation="Horizontal" Margin="0,0,0,12"/>

        <Grid Grid.Row="2">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <WrapPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center">
            <Button x:Name="BtnHint" Style="{StaticResource FfPrimaryBtn}" Content="Podpowiedz" Margin="0,0,8,4" IsEnabled="False"/>
            <Button x:Name="BtnAdHoc" Style="{StaticResource FfSecondaryBtn}" Content="Wlasne polecenie" Margin="0,0,8,4" IsEnabled="False"/>
            <Button x:Name="BtnClipboardAssist" Style="{StaticResource FfSecondaryBtn}" Content="Ze schowka" Margin="0,0,4,4" IsEnabled="False" Visibility="Collapsed"/>
            <Button x:Name="BtnClipboardPick" Style="{StaticResource FfSecondaryBtn}" Content="..." Padding="10,7" Margin="0,0,8,4" IsEnabled="False" Visibility="Collapsed"/>
            <Button x:Name="BtnWrapUp" Style="{StaticResource FfSecondaryBtn}" Content="Podsumuj spotkanie" Margin="0,0,8,4" IsEnabled="False" Visibility="Collapsed"/>
            <Button x:Name="BtnAutoQuestions" Style="{StaticResource FfAutoQBtn}" Content="Auto pytania: wyl." Margin="0,0,8,4" IsEnabled="False"/>
            <Button x:Name="BtnCancel" Style="{StaticResource FfSecondaryBtn}" Content="Anuluj" Margin="0,0,8,4" IsEnabled="False"/>
          </WrapPanel>
          <TextBlock Grid.Column="1" x:Name="ActiveCmdHint" Text="" Foreground="#9FA4C6" FontSize="12" HorizontalAlignment="Right" VerticalAlignment="Center" TextTrimming="CharacterEllipsis" Margin="14,0,0,4"/>
        </Grid>
        <WrapPanel Grid.Row="3" Orientation="Horizontal" Margin="0,6,0,0" VerticalAlignment="Center">
          <TextBlock Text="Auto pytania co:" Foreground="#C8CCE6" VerticalAlignment="Center" Margin="0,0,8,0"/>
          <ComboBox x:Name="AutoInterval" Width="82" SelectedIndex="1" Margin="0,0,12,0">
            <ComboBoxItem Content="1 min"/><ComboBoxItem Content="2 min"/><ComboBoxItem Content="5 min"/>
          </ComboBox>
          <TextBlock Text="Rola:" Foreground="#C8CCE6" VerticalAlignment="Center" Margin="0,0,6,0"/>
          <ComboBox x:Name="AutoRole" Width="154" SelectedIndex="0" Margin="0,0,12,0">
            <ComboBoxItem Content="PM / Service Mgr"/>
            <ComboBoxItem Content="Project Manager"/>
            <ComboBoxItem Content="Service Manager"/>
            <ComboBoxItem Content="Tech Lead"/>
            <ComboBoxItem Content="Ogolna (brak roli)"/>
          </ComboBox>
          <TextBlock x:Name="AutoSchedule" Text="Automatyczne pytania wylaczone" Foreground="#A2A7C8" VerticalAlignment="Center"/>
        </WrapPanel>
        <WrapPanel x:Name="MemoryBar" Grid.Row="4" Orientation="Horizontal" Margin="0,8,0,0" VerticalAlignment="Center" Visibility="Collapsed">
          <CheckBox x:Name="ToggleMemory" Style="{StaticResource FfToggleSwitch}" Content="Pamiec spotkania" IsChecked="True" VerticalAlignment="Center" Margin="0,0,12,0"/>
          <CheckBox x:Name="ToggleAutoMemory" Style="{StaticResource FfToggleSwitch}" Content="Auto bufor (0 API)" IsChecked="False" VerticalAlignment="Center" Margin="0,0,12,0"/>
          <TextBlock x:Name="MemoryStatusText" Text="0 wypowiedzi (RAM)" Foreground="#9FA4C6" FontSize="11.5" VerticalAlignment="Center" Margin="0,0,10,0"/>
          <Button x:Name="BtnViewMemory" Style="{StaticResource FfSecondaryBtn}" Content="Podglad osi czasu" Padding="9,3" FontSize="11" Margin="0,0,6,0" IsEnabled="False" VerticalAlignment="Center"/>
          <Button x:Name="BtnResetMemory" Style="{StaticResource FfSecondaryBtn}" Content="Resetuj pamiec" Padding="9,3" FontSize="11" IsEnabled="False" VerticalAlignment="Center"/>
        </WrapPanel>
      </Grid>
    </Border>

    <!-- Center Workspace: Ready Overview OR Preview & Slice -->
    <Grid Grid.Row="2">
      <!-- Ready / Session Configuration Overview -->
      <Border x:Name="ReadyCard" Background="#16182B" BorderBrush="#262948" BorderThickness="1" CornerRadius="14" Padding="16,12">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel>
            <TextBlock x:Name="ReadyHeadline" Text="Gotowy do pracy w tle" Foreground="#F4F5FA" FontSize="14.5" FontWeight="SemiBold"/>
            <TextBlock x:Name="ReadyDesc" Text="" Foreground="#A2A7C8" FontSize="12" TextWrapping="Wrap" Margin="0,4,0,10"/>
            <Grid>
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
              <Border Grid.Column="0" Background="#1A1C34" BorderBrush="#2F335C" BorderThickness="1" CornerRadius="10" Padding="11,8" Margin="0,0,6,0">
                <StackPanel>
                  <TextBlock x:Name="SummaryCmdHdr" Text="AKTYWNE POLECENIE" Foreground="#8F94BA" FontSize="10.5" FontWeight="Bold"/>
                  <TextBlock x:Name="SummaryCmdTitle" Text="-" Foreground="#F4F5FA" FontSize="12.5" FontWeight="SemiBold" Margin="0,3,0,2" TextTrimming="CharacterEllipsis"/>
                  <TextBlock x:Name="SummaryModelInfo" Text="" Foreground="#B6A8FF" FontSize="11.5" TextWrapping="Wrap"/>
                </StackPanel>
              </Border>
              <Border Grid.Column="1" Background="#1A1C34" BorderBrush="#2F335C" BorderThickness="1" CornerRadius="10" Padding="11,8" Margin="3,0,3,0">
                <StackPanel>
                  <TextBlock x:Name="SummaryCapHdr" Text="TRYB PRACY" Foreground="#8F94BA" FontSize="10.5" FontWeight="Bold"/>
                  <TextBlock x:Name="SummaryCapTitle" Text="-" Foreground="#F4F5FA" FontSize="12.5" FontWeight="SemiBold" Margin="0,3,0,2" TextTrimming="CharacterEllipsis"/>
                  <TextBlock x:Name="SummaryCapSub" Text="" Foreground="#9BA0C4" FontSize="11.5" TextWrapping="Wrap"/>
                </StackPanel>
              </Border>
              <Border Grid.Column="2" Background="#1A1C34" BorderBrush="#2F335C" BorderThickness="1" CornerRadius="10" Padding="11,8" Margin="6,0,0,0">
                <StackPanel>
                  <TextBlock x:Name="SummaryAutoHdr" Text="AUTO PYTANIA" Foreground="#8F94BA" FontSize="10.5" FontWeight="Bold"/>
                  <TextBlock x:Name="SummaryAutoTitle" Text="-" Foreground="#F4F5FA" FontSize="12.5" FontWeight="SemiBold" Margin="0,3,0,2" TextTrimming="CharacterEllipsis"/>
                  <TextBlock x:Name="SummaryAutoSub" Text="" Foreground="#9BA0C4" FontSize="11.5" TextWrapping="Wrap"/>
                </StackPanel>
              </Border>
            </Grid>
          </StackPanel>
        </ScrollViewer>
      </Border>

      <!-- Transcript Preview & Slice -->
      <Border x:Name="PreviewCard" Visibility="Collapsed" Background="#17192D" BorderBrush="#524496" BorderThickness="1" CornerRadius="14" Padding="16">
        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <Grid Grid.Row="0" Margin="0,0,0,10">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center">
              <TextBlock x:Name="PreviewHeader" Text="Podglad pobranej transkrypcji" Foreground="#F4F5FA" FontSize="14" FontWeight="SemiBold" VerticalAlignment="Center"/>
              <Border Background="#242744" BorderBrush="#393D66" BorderThickness="1" CornerRadius="8" Padding="8,2" Margin="10,0,0,0" VerticalAlignment="Center">
                <TextBlock x:Name="PreviewCharCount" Text="0 zn." Foreground="#C4B5FD" FontSize="11" FontWeight="SemiBold"/>
              </Border>
            </StackPanel>
            <TextBlock Grid.Column="1" x:Name="PreviewTip" Text="Zaznacz tekst, aby przyciac zakres" Foreground="#8F94BA" FontSize="11.5" VerticalAlignment="Center"/>
          </Grid>

          <Border Grid.Row="1" Background="#101222" BorderBrush="#2C2F52" BorderThickness="1" CornerRadius="10" Padding="4">
            <TextBox x:Name="PreviewTextBox"
                     IsReadOnly="True"
                     AcceptsReturn="True"
                     TextWrapping="Wrap"
                     VerticalScrollBarVisibility="Auto"
                     HorizontalScrollBarVisibility="Disabled"
                     Background="Transparent"
                     Foreground="#F4F5FA"
                     CaretBrush="#9B7BFF"
                     SelectionBrush="#6D4AD8"
                     BorderThickness="0"
                     Padding="10,8"
                     FontSize="13.5"/>
          </Border>

          <Grid Grid.Row="2" Margin="0,12,0,0">
            <StackPanel Orientation="Horizontal" HorizontalAlignment="Left">
              <Button x:Name="BtnSlice" Style="{StaticResource FfSecondaryBtn}" Content="Wyslij zaznaczenie" Margin="0,0,8,0" IsEnabled="False"/>
              <Button x:Name="BtnRestoreSlice" Style="{StaticResource FfSecondaryBtn}" Content="Calosc" IsEnabled="False"/>
            </StackPanel>
            <Button x:Name="BtnApprove" Style="{StaticResource FfPrimaryBtn}" HorizontalAlignment="Right" Content="Wyslij do OpenAI" IsEnabled="False"/>
          </Grid>
        </Grid>
      </Border>
    </Grid>

    <!-- Footer Status Bar -->
    <Grid Grid.Row="3" Margin="0,12,0,0">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>
      <Border Grid.Column="0" Background="#141628" BorderBrush="#242742" BorderThickness="1" CornerRadius="10" Padding="12,8" Margin="0,0,10,0">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <Grid Grid.Column="0" VerticalAlignment="Center">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="*"/>
            </Grid.ColumnDefinitions>
            <Ellipse x:Name="FooterDot" Grid.Column="0" Width="8" Height="8" Fill="#8E6BFF" Margin="0,0,9,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="FooterStatusText" Grid.Column="1" Text="Gotowy." Foreground="#D2D6EE" FontSize="12.5" TextWrapping="Wrap" VerticalAlignment="Center" ToolTip="Gotowy."/>
          </Grid>
          <Button Grid.Column="1" x:Name="BtnFooterFix" Style="{StaticResource FfSecondaryBtn}" Background="#4A2736" BorderBrush="#F87171" Foreground="#FFE4E6" Content="" Padding="10,4" FontSize="11.5" Margin="10,0,0,0" Visibility="Collapsed" VerticalAlignment="Center"/>
        </Grid>
      </Border>
      <Button Grid.Column="1" x:Name="BtnExport" Style="{StaticResource FfSecondaryBtn}" Content="Eksportuj pomiary" Visibility="Collapsed" VerticalAlignment="Center"/>
    </Grid>
  </Grid>
</Grid>
'@

    $xaml = $xaml.Replace('__FF_MAIN_DARK_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $root = [Windows.Markup.XamlReader]::Load($reader)

    $mainBrandBadge = $root.FindName('MainBrandBadge')
    $modeBadgeTb = $root.FindName('ModeBadgeText')
    $connBadge = $root.FindName('ConnBadge')
    $connDot = $root.FindName('ConnDot')
    $connText = $root.FindName('ConnText')
    $headerSubtitle = $root.FindName('HeaderSubtitle')
    $btnCommands = $root.FindName('BtnCommands')
    $btnApiKey = $root.FindName('BtnApiKey')
    $btnApiKeyInner = $root.FindName('BtnApiKeyInner')
    $apiKeyDot = $root.FindName('ApiKeyDot')
    $btnEmotion = $root.FindName('BtnEmotion')
    $btnKnowledge = $root.FindName('BtnKnowledge')
    $btnMinimizeTray = $root.FindName('BtnMinimizeTray')
    $btnDiagFireflies = $root.FindName('BtnDiagFireflies')
    $diagFirefliesDot = $root.FindName('DiagFirefliesDot')
    $diagFirefliesText = $root.FindName('DiagFirefliesText')
    $btnDiagOpenAi = $root.FindName('BtnDiagOpenAi')
    $diagOpenAiDot = $root.FindName('DiagOpenAiDot')
    $diagOpenAiText = $root.FindName('DiagOpenAiText')
    $btnDiagBudgetNotion = $root.FindName('BtnDiagBudgetNotion')
    $diagBudgetDot = $root.FindName('DiagBudgetDot')
    $diagBudgetText = $root.FindName('DiagBudgetText')
    $btnSession = $root.FindName('BtnSessionToggle')
    $cmdSectionLabel = $root.FindName('CmdSectionLabel')
    $toggleFast = $root.FindName('ToggleFastMode')
    $pillsPanel = $root.FindName('CommandPillsPanel')
    $btnHint = $root.FindName('BtnHint')
    $btnAdHoc = $root.FindName('BtnAdHoc')
    $btnClipboardAssist = $root.FindName('BtnClipboardAssist')
    $btnClipboardPick = $root.FindName('BtnClipboardPick')
    $btnWrapUp = $root.FindName('BtnWrapUp')
    $btnAutoQuestions = $root.FindName('BtnAutoQuestions')
    $autoInterval = $root.FindName('AutoInterval')
    $autoRole = $root.FindName('AutoRole')
    $autoSchedule = $root.FindName('AutoSchedule')
    $memoryBar = $root.FindName('MemoryBar')
    $toggleMemory = $root.FindName('ToggleMemory')
    $toggleAutoMemory = $root.FindName('ToggleAutoMemory')
    $memoryStatusText = $root.FindName('MemoryStatusText')
    $btnViewMemory = $root.FindName('BtnViewMemory')
    $btnResetMemory = $root.FindName('BtnResetMemory')
    $btnCancel = $root.FindName('BtnCancel')
    $activeCmdHint = $root.FindName('ActiveCmdHint')
    $readyCard = $root.FindName('ReadyCard')
    $readyHeadline = $root.FindName('ReadyHeadline')
    $readyDesc = $root.FindName('ReadyDesc')
    $summaryCmdTitle = $root.FindName('SummaryCmdTitle')
    $summaryModelInfo = $root.FindName('SummaryModelInfo')
    $summaryCapTitle = $root.FindName('SummaryCapTitle')
    $summaryCapSub = $root.FindName('SummaryCapSub')
    $summaryAutoTitle = $root.FindName('SummaryAutoTitle')
    $summaryAutoSub = $root.FindName('SummaryAutoSub')
    $previewCard = $root.FindName('PreviewCard')
    $previewHeader = $root.FindName('PreviewHeader')
    $previewCharCount = $root.FindName('PreviewCharCount')
    $previewTip = $root.FindName('PreviewTip')
    $previewBox = $root.FindName('PreviewTextBox')
    $btnSlice = $root.FindName('BtnSlice')
    $btnRestoreSlice = $root.FindName('BtnRestoreSlice')
    $btnApprove = $root.FindName('BtnApprove')
    $footerDot = $root.FindName('FooterDot')
    $footerStatus = $root.FindName('FooterStatusText')
    $btnFooterFix = $root.FindName('BtnFooterFix')
    $btnExport = $root.FindName('BtnExport')

    if ($null -ne $mainBrandBadge) {
        $mainBrandBadge.Child = New-FfWpfIconPath -Name 'sparkles' -Size 19 -BrushHex '#FFFFFF'
    }
    if ($null -ne $btnApiKeyInner) {
        $keyIco = New-FfWpfIconPath -Name 'key' -Size 12 -BrushHex '#DFD6FF'
        if ($null -ne $keyIco) {
            $keyIco.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
            [void]$btnApiKeyInner.Children.Insert(1, $keyIco)
        }
    }

    # Set crisp Polish Unicode text and Fireflies icons cleanly from ASCII source
    $modeBadgeTb.Text = $ModeBadgeText
    $headerSubtitle.Text = 'Asystent spotka' + [char]0x0144 + ' na ' + [char]0x017C + 'ywo ' + [char]0x2022 + ' Fireflies Desktop + OpenAI'
    $cmdSectionLabel.Text = 'POLECENIA I SKR' + [char]0x00D3 + 'TY'
    $toggleFast.Content = 'Tryb szybki (1 skr' + [char]0x00F3 + 't ' + [char]0x2192 + ' OpenAI)'
    $toggleFast.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    Set-FfWpfBtnIconText -Button $btnCommands -IconName 'sliders' -Text 'Polecenia' -IconHex '#C4B5FD' -IconSize 11
    Set-FfWpfBtnIconText -Button $btnEmotion -IconName 'wave' -Text 'Ton' -IconHex '#C4B5FD' -IconSize 11
    Set-FfWpfBtnIconText -Button $btnKnowledge -IconName 'book' -Text 'Wiedza' -IconHex '#C4B5FD' -IconSize 11
    Set-FfWpfBtnIconText -Button $btnMinimizeTray -IconName 'tray' -Text 'Do traya' -IconHex '#C4B5FD' -IconSize 11
    $btnEmotion.ToolTip = 'Analiza tonu wypowiedzi (opt-in)'
    $btnKnowledge.ToolTip = 'Przegl' + [char]0x0105 + 'darka notatek Notion (tylko odczyt)'
    Set-FfWpfBtnIconText -Button $btnHint -IconName 'sparkles' -Text ('Podpowied' + [char]0x017A) -IconHex '#FFFFFF' -IconSize 13
    Set-FfWpfBtnIconText -Button $btnAdHoc -IconName 'chat' -Text ('W' + [char]0x0142 + 'asne polecenie') -IconHex '#C4B5FD' -IconSize 12.5
    $btnAdHoc.ToolTip = ('Jednorazowe w' + [char]0x0142 + 'asne pytanie (skr' + [char]0x00F3 + 't na karcie: Ctrl+Alt+Q, Enter wysy' + [char]0x0142 + 'a)')
    if ($null -ne $btnClipboardAssist) {
        $btnClipboardAssist.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnClipboardAssist -IconName 'copy' -Text 'Ze schowka' -IconHex '#C4B5FD' -IconSize 12
        $btnClipboardAssist.ToolTip = ('Przetw' + [char]0x00F3 + 'rz tekst ze schowka lub zaznaczenia poza spotkaniem')
    }
    if ($null -ne $btnClipboardPick) {
        $btnClipboardPick.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnClipboardPick -IconName 'sliders' -Text 'Akcja...' -IconHex '#C4B5FD' -IconSize 11
        $btnClipboardPick.ToolTip = ('Wybierz konkretn' + [char]0x0105 + ' akcj' + [char]0x0119 + ' lub wpisz pytanie dla tekstu ze schowka')
    }
    if ($null -ne $btnWrapUp) {
        $btnWrapUp.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnWrapUp -IconName 'book' -Text 'Podsumuj spotkanie' -IconHex '#9EEAD9' -IconSize 12
        $btnWrapUp.ToolTip = ('Wygeneruj podsumowanie spotkania (MoM), Action Items i szkic maila follow-up')
    }
    if ($null -ne $memoryBar) {
        $memoryBar.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    }
    if ($null -ne $toggleMemory) {
        $toggleMemory.Content = ('Pami' + [char]0x0119 + [char]0x0107 + ' spotkania (Running Context)')
    }
    if ($null -ne $toggleAutoMemory) {
        $toggleAutoMemory.Content = 'Auto bufor (0 API)'
        $toggleAutoMemory.ToolTip = ('Co 2 min lokalnie pobiera now' + [char]0x0105 + ' tre' + [char]0x015B + [char]0x0107 + ' z Fireflies wy' + [char]0x0142 + [char]0x0105 + 'cznie do pami' + [char]0x0119 + 'ci RAM (bez OpenAI). Mo' + [char]0x017C + 'e na chwil' + [char]0x0119 + ' rozwin' + [char]0x0105 + [char]0x0107 + ' panel Fireflies.')
    }
    if ($null -ne $btnViewMemory) {
        Set-FfWpfBtnIconText -Button $btnViewMemory -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd osi czasu') -IconHex '#C4B5FD' -IconSize 11
    }
    if ($null -ne $btnResetMemory) {
        Set-FfWpfBtnIconText -Button $btnResetMemory -IconName 'undo' -Text ('Resetuj pami' + [char]0x0119 + [char]0x0107) -IconHex '#C4B5FD' -IconSize 11
    }
    Set-FfWpfBtnIconText -Button $btnCancel -IconName 'close' -Text 'Anuluj' -IconHex '#B6B8CE' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $btnSession -IconName 'play' -Text $StartLabel -IconHex '#FFFFFF' -IconSize 11.5
    $previewHeader.Text = 'Podgl' + [char]0x0105 + 'd pobranej transkrypcji'
    $previewTip.Text = 'Zaznacz tekst, aby wys' + [char]0x0142 + 'a' + [char]0x0107 + ' tylko wycinek'
    Set-FfWpfBtnIconText -Button $btnSlice -IconName 'copy' -Text ('Wy' + [char]0x015B + 'lij zaznaczenie') -IconHex '#C4B5FD' -IconSize 12
    Set-FfWpfBtnIconText -Button $btnRestoreSlice -IconName 'undo' -Text ('Ca' + [char]0x0142 + 'o' + [char]0x015B + [char]0x0107) -IconHex '#C4B5FD' -IconSize 12
    Set-FfWpfBtnIconText -Button $btnApprove -IconName 'send' -Text $ApproveLabel -IconHex '#FFFFFF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $btnExport -IconName 'folder' -Text 'Eksportuj pomiary' -IconHex '#C4B5FD' -IconSize 12
    if ($HasExport) { $btnExport.Visibility = [System.Windows.Visibility]::Visible }

    $ctx = [pscustomobject]@{
        Connected = $false
        Busy = $false
        FastMode = $false
        StartLabel = $StartLabel
        Commands = @()
        ActiveCommandId = ''
        SuppressToggle = $false
        ForcePreview = $false
        LastConnected = $null
        LastBusy = $null
        LastHasApiKey = $null
        LastReadyKey = ''
        LastStatusKind = ''
        LastShowPreview = $null
        LastDiagKey = ''
        LastFooterFixKey = ''
        FooterFixActionId = ''
        FirefliesDiagActionId = 'fireflies_launch'
        OpenAiDiagActionId = 'open_api_key'
        BudgetDiagActionId = 'open_budget_config'
    }

    $applyDiodeUi = {
        param($Btn, $Dot, $Tb, $Info)
        if ($null -eq $Info -or $null -eq $Btn) { return '' }
        $lvl = if ($Info.PSObject.Properties['Level']) { [string]$Info.Level } else { 'idle' }
        $lbl = if ($Info.PSObject.Properties['Label']) { [string]$Info.Label } else { '' }
        $dtl = if ($Info.PSObject.Properties['Detail']) { [string]$Info.Detail } else { '' }
        $act = if ($Info.PSObject.Properties['ActionId']) { [string]$Info.ActionId } else { '' }
        if ($lbl -and $Tb.Text -cne $lbl) { $Tb.Text = $lbl }
        if ([string]$Btn.ToolTip -cne $dtl) { $Btn.ToolTip = $dtl }
        switch ($lvl) {
            'ok' {
                $Dot.Fill = New-FfWpfBrush '#4ADE80'
                $Btn.Background = New-FfWpfBrush '#142E25'
                $Btn.BorderBrush = New-FfWpfBrush '#286B51'
                $Btn.Foreground = New-FfWpfBrush '#A7F3D0'
            }
            'warn' {
                $Dot.Fill = New-FfWpfBrush '#FBBF24'
                $Btn.Background = New-FfWpfBrush '#2C2214'
                $Btn.BorderBrush = New-FfWpfBrush '#926119'
                $Btn.Foreground = New-FfWpfBrush '#FDE68A'
            }
            'err' {
                $Dot.Fill = New-FfWpfBrush '#F87171'
                $Btn.Background = New-FfWpfBrush '#361722'
                $Btn.BorderBrush = New-FfWpfBrush '#B9384F'
                $Btn.Foreground = New-FfWpfBrush '#FECDD3'
            }
            default {
                $Dot.Fill = New-FfWpfBrush '#8B90B5'
                $Btn.Background = New-FfWpfBrush '#141628'
                $Btn.BorderBrush = New-FfWpfBrush '#2D3154'
                $Btn.Foreground = New-FfWpfBrush '#C8CCE6'
            }
        }
        return $act
    }.GetNewClosure()

    $pillTplXml = '<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" TargetType="Button"><Border Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="10" Padding="{TemplateBinding Padding}"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border></ControlTemplate>'
    $pillTemplate = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader ([xml]$pillTplXml)))
    $dangerBtnStyle = $root.FindResource('FfDangerBtn')
    $primaryBtnStyle = $root.FindResource('FfPrimaryBtn')

    $refreshReadyCopy = {
        if ($ctx.Connected) {
            $readyHeadline.Text = if ($IsDesktop) { 'Asystent gotowy. Nagranie jest sprawdzane przy odczycie.' } else { 'Sesja aktywna' }
            if ($IsDesktop -and $ctx.FastMode) {
                $readyDesc.Text = 'Tryb szybki aktywny: naci' + [char]0x015B + 'nij dowolny skr' + [char]0x00F3 + 't (lub przycisk Logitech Options+), aby natychmiast pobra' + [char]0x0107 + ' transkrypcj' + [char]0x0119 + ', wys' + [char]0x0142 + 'a' + [char]0x0107 + ' j' + [char]0x0105 + ' do OpenAI i skopiowa' + [char]0x0107 + ' wynik.'
            } elseif ($IsDesktop) {
                $readyDesc.Text = 'Tryb podgl' + [char]0x0105 + 'du aktywny: po klikni' + [char]0x0119 + 'ciu Podpowied' + [char]0x017A + ' lub u' + [char]0x017C + 'yciu skr' + [char]0x00F3 + 'tu zobaczysz tu fragment transkrypcji do sprawdzenia i ewentualnego przyci' + [char]0x0119 + 'cia przed wys' + [char]0x0142 + 'aniem.'
            } else {
                $readyDesc.Text = 'Sesja demonstracyjna gotowa: wybierz polecenie powy' + [char]0x017C + 'ej i kliknij Podpowied' + [char]0x017A + ' lub u' + [char]0x017C + 'yj skr' + [char]0x00F3 + 'tu klawiszowego.'
            }
        } else {
            $readyHeadline.Text = 'Rozpocznij sesj' + [char]0x0119 + ', aby aktywowa' + [char]0x0107 + ' skr' + [char]0x00F3 + 'ty'
            $readyDesc.Text = 'Kliknij ' + $ctx.StartLabel + ' w prawym g' + [char]0x00F3 + 'rnym rogu. Po po' + [char]0x0142 + [char]0x0105 + 'czeniu skr' + [char]0x00F3 + 'ty globalne dzia' + [char]0x0142 + 'aj' + [char]0x0105 + ' z ka' + [char]0x017C + 'dego okna (r' + [char]0x00F3 + 'wnie' + [char]0x017C + ' w tle podczas spotkania).'
        }
        if ($IsDesktop -and $ctx.FastMode) {
            if ($null -ne $summaryCapTitle) { $summaryCapTitle.Text = 'Tryb szybki (1 klik / skr' + [char]0x00F3 + 't)' }
            if ($null -ne $summaryCapSub) { $summaryCapSub.Text = 'Bezpo' + [char]0x015B + 'rednio do OpenAI i karty' }
        } elseif ($IsDesktop) {
            if ($null -ne $summaryCapTitle) { $summaryCapTitle.Text = 'Podgl' + [char]0x0105 + 'd przed wys' + [char]0x0142 + 'aniem' }
            if ($null -ne $summaryCapSub) { $summaryCapSub.Text = 'Sprawdzenie lub przyci' + [char]0x0119 + 'cie tekstu' }
        } else {
            if ($null -ne $summaryCapTitle) { $summaryCapTitle.Text = 'Sesja Demo (offline)' }
            if ($null -ne $summaryCapSub) { $summaryCapSub.Text = 'Bez po' + [char]0x0142 + [char]0x0105 + 'czenia z OpenAI / Fireflies' }
        }
        $ivLbl = if ($null -ne $autoInterval -and $autoInterval.SelectedIndex -ge 0) { 'Co ' + @('1 min','2 min','5 min')[$autoInterval.SelectedIndex] } else { 'Co 2 min' }
        $rlLbl = if ($null -ne $autoRole -and $autoRole.SelectedIndex -ge 0) { [string]$autoRole.SelectedItem.Content } else { 'PM / Service Mgr' }
        $autoOn = ([string]$btnAutoQuestions.Content -ceq 'Auto pytania: WL.')
        if ($null -ne $summaryAutoTitle) {
            $summaryAutoTitle.Text = if ($autoOn) { 'Aktywne (' + $ivLbl + ')' } else { 'Wy' + [char]0x0142 + [char]0x0105 + 'czone' }
        }
        if ($null -ne $summaryAutoSub) {
            $summaryAutoSub.Text = 'Rola: ' + $rlLbl
        }
    }.GetNewClosure()

    $renderCommands = {
        param([object[]]$CommandDefs, [string]$ActiveId)
        $ctx.Commands = @($CommandDefs)
        if ($ActiveId) { $ctx.ActiveCommandId = $ActiveId }
        $pillsPanel.Children.Clear()

        $activeTitle = ''
        $activeSc = ''
        $activeModel = ''
        $activeEffort = ''
        $idx = 0
        foreach ($cmd in $ctx.Commands) {
            $cid = [string]$cmd.Id
            $cname = [string]$cmd.Name
            $csc = if ($cmd.PSObject.Properties['Shortcut']) { [string]$cmd.Shortcut } else { '' }
            $isAct = ($cid -ceq $ctx.ActiveCommandId)
            if ($isAct) {
                $activeTitle = $cname
                $activeSc = $csc
                $activeModel = if ($cmd.PSObject.Properties['Model']) { [string]$cmd.Model } else { '' }
                $activeEffort = if ($cmd.PSObject.Properties['ReasoningEffort']) { [string]$cmd.ReasoningEffort } else { 'auto' }
            }

            $pillBtn = New-Object System.Windows.Controls.Button
            $pillBtn.Margin = [System.Windows.Thickness]::new(0, 0, 8, 8)
            $pillBtn.Padding = [System.Windows.Thickness]::new(12, 7, 12, 7)
            $pillBtn.Cursor = [System.Windows.Input.Cursors]::Hand
            $pillBtn.BorderThickness = [System.Windows.Thickness]::new(1)
            $pillBtn.Background = if ($isAct) { New-FfWpfBrush '#2B2252' } else { New-FfWpfBrush '#1F213B' }
            $pillBtn.BorderBrush = if ($isAct) { New-FfWpfBrush '#9373FF' } else { New-FfWpfBrush '#33365A' }
            $pillBtn.Foreground = if ($isAct) { New-FfWpfBrush '#FFFFFF' } else { New-FfWpfBrush '#D6D9EE' }
            $pillBtn.FontSize = 12.5
            $pillBtn.FontWeight = if ($isAct) { [System.Windows.FontWeights]::SemiBold } else { [System.Windows.FontWeights]::Normal }
            $pillBtn.Template = $pillTemplate

            $sp = New-Object System.Windows.Controls.StackPanel
            $sp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
            $lbl = New-Object System.Windows.Controls.TextBlock
            $lbl.Text = $cname
            $lbl.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
            [void]$sp.Children.Add($lbl)
            if ($csc) {
                $scBorder = New-Object System.Windows.Controls.Border
                $scBorder.Background = if ($isAct) { New-FfWpfBrush '#42337A' } else { New-FfWpfBrush '#141629' }
                $scBorder.BorderBrush = if ($isAct) { New-FfWpfBrush '#7B61DB' } else { New-FfWpfBrush '#2D3054' }
                $scBorder.BorderThickness = [System.Windows.Thickness]::new(1)
                $scBorder.CornerRadius = [System.Windows.CornerRadius]::new(5)
                $scBorder.Padding = [System.Windows.Thickness]::new(6, 1, 6, 1)
                $scBorder.Margin = [System.Windows.Thickness]::new(8, 0, 0, 0)
                $scTb = New-Object System.Windows.Controls.TextBlock
                $scTb.Text = $csc
                $scTb.Foreground = if ($isAct) { New-FfWpfBrush '#E3DAFF' } else { New-FfWpfBrush '#9BA0C4' }
                $scTb.FontSize = 11
                $scTb.FontWeight = [System.Windows.FontWeights]::SemiBold
                $scBorder.Child = $scTb
                [void]$sp.Children.Add($scBorder)
            }
            $pillBtn.Content = $sp
            $capturedIdx = $idx
            $capturedId = $cid
            $cbSelect = $OnSelectCommand
            $pillBtn.Add_Click({
                if ($cbSelect) { & $cbSelect $capturedIdx $capturedId }
            }.GetNewClosure())
            [void]$pillsPanel.Children.Add($pillBtn)
            $idx++
        }

        if ($activeTitle) {
            $mdlShow = if ($activeModel) { $activeModel } else { 'gpt-5.4-mini (domy' + [char]0x015B + 'lny)' }
            $effShow = if ($activeEffort -and $activeEffort -cne 'auto') { ' ' + [char]0x00B7 + ' ' + $activeEffort } else { '' }
            $activeCmdHint.Text = 'Wybrane: ' + $activeTitle + $(if ($activeSc) { ' (' + $activeSc + ')' } else { '' }) + $(if ($activeModel -or ($activeEffort -and $activeEffort -cne 'auto')) { '  [' + $mdlShow + $effShow + ']' } else { '' })
            if ($null -ne $summaryCmdTitle) {
                $summaryCmdTitle.Text = $activeTitle + $(if ($activeSc) { ' (' + $activeSc + ')' } else { '' })
            }
            if ($null -ne $summaryModelInfo) {
                $effTxt = if ($activeEffort -and $activeEffort -cne 'auto') { $activeEffort } else { 'auto (none)' }
                $summaryModelInfo.Text = 'Model: ' + $mdlShow + ' ' + [char]0x00B7 + ' Moc: ' + $effTxt
            }
        } else {
            $activeCmdHint.Text = ''
        }
    }.GetNewClosure()

    $syncState = {
        param(
            [bool]$Connected,
            [bool]$StartEnabled,
            [bool]$StopEnabled,
            [bool]$HintEnabled,
            [bool]$CancelEnabled,
            [bool]$FastChecked,
            [bool]$ApproveEnabled,
            [bool]$SliceEnabled,
            [bool]$RestoreEnabled,
            [string]$StatusText,
            [string]$PreviewText,
            [bool]$HasApiKey,
            [string]$ApiKeyMasked = '',
            [object]$DiagState = $null,
            [string]$FooterActionId = '',
            [string]$FooterActionLabel = ''
        )
        $ctx.Connected = $Connected
        $ctx.Busy = $CancelEnabled
        $ctx.FastMode = $FastChecked

        $connChanged = ($ctx.LastConnected -ne $Connected)
        $busyChanged = ($ctx.LastBusy -ne $CancelEnabled)
        if ($connChanged -or $busyChanged) {
            if ($Connected) {
                if ($connChanged) {
                    Set-FfWpfBtnIconText -Button $btnSession -IconName 'stop' -Text 'Zatrzymaj' -IconHex '#FCA5A5' -IconSize 11.5
                    $btnSession.Style = $dangerBtnStyle
                }
                $btnSession.IsEnabled = $StopEnabled
                if ($CancelEnabled) {
                    $connBadge.Background = New-FfWpfBrush '#261F45'
                    $connBadge.BorderBrush = New-FfWpfBrush '#7C5CFF'
                    $connDot.Fill = New-FfWpfBrush '#A78BFA'
                    $connText.Text = 'Przetwarzam' + [char]0x2026
                    $connText.Foreground = New-FfWpfBrush '#E3DAFF'
                } else {
                    $connBadge.Background = New-FfWpfBrush '#142E25'
                    $connBadge.BorderBrush = New-FfWpfBrush '#286B51'
                    $connDot.Fill = New-FfWpfBrush '#4ADE80'
                    $connText.Text = if ($IsDesktop) { 'Asystent aktywny' } else { 'Po' + [char]0x0142 + [char]0x0105 + 'czono' }
                    $connText.Foreground = New-FfWpfBrush '#86EFAC'
                }
            } else {
                if ($connChanged) {
                    Set-FfWpfBtnIconText -Button $btnSession -IconName 'play' -Text $ctx.StartLabel -IconHex '#FFFFFF' -IconSize 11.5
                    $btnSession.Style = $primaryBtnStyle
                    $connBadge.Background = New-FfWpfBrush '#1D2036'
                    $connBadge.BorderBrush = New-FfWpfBrush '#33375A'
                    $connDot.Fill = New-FfWpfBrush '#8B90B5'
                    $connText.Text = 'Gotowy'
                    $connText.Foreground = New-FfWpfBrush '#C8CCE6'
                }
                $btnSession.IsEnabled = $StartEnabled
            }
            $ctx.LastConnected = $Connected
            $ctx.LastBusy = $CancelEnabled
        } else {
            if ($Connected) { $btnSession.IsEnabled = $StopEnabled } else { $btnSession.IsEnabled = $StartEnabled }
        }

        $btnHint.IsEnabled = $HintEnabled
        $btnAdHoc.IsEnabled = $HintEnabled -and $IsDesktop
        if ($null -ne $btnClipboardAssist) { $btnClipboardAssist.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $btnClipboardPick) { $btnClipboardPick.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $btnWrapUp) { $btnWrapUp.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $toggleMemory) { $toggleMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $toggleAutoMemory) { $toggleAutoMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $btnViewMemory) { $btnViewMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $btnResetMemory) { $btnResetMemory.IsEnabled = $Connected -and $IsDesktop }
        $btnAutoQuestions.IsEnabled = $Connected -and $IsDesktop
        $btnCancel.IsEnabled = $CancelEnabled
        $btnApprove.IsEnabled = $ApproveEnabled
        $btnSlice.IsEnabled = $SliceEnabled
        $btnRestoreSlice.IsEnabled = $RestoreEnabled

        $ctx.SuppressToggle = $true
        try { if ($toggleFast.IsChecked -ne $FastChecked) { $toggleFast.IsChecked = $FastChecked } } finally { $ctx.SuppressToggle = $false }

        if ($ctx.LastHasApiKey -ne $HasApiKey) {
            $apiKeyDot.Fill = if ($HasApiKey) { New-FfWpfBrush '#4ADE80' } else { New-FfWpfBrush '#FBBF24' }
            $ctx.LastHasApiKey = $HasApiKey
        }
        $tipTxt = if ($HasApiKey -and $ApiKeyMasked) { 'Klucz API: ' + $ApiKeyMasked } elseif ($HasApiKey) { 'Klucz API skonfigurowany' } else { 'Kliknij, aby zapisa' + [char]0x0107 + ' klucz OpenAI (DPAPI)' }
        if ([string]$btnApiKey.ToolTip -cne $tipTxt) { $btnApiKey.ToolTip = $tipTxt }

        $showPreview = $ApproveEnabled -or (-not [string]::IsNullOrWhiteSpace($PreviewText) -and $IsDesktop)
        if ($showPreview) {
            if ($previewBox.Text -cne $PreviewText) { $previewBox.Text = $PreviewText }
            $cntTxt = ([string]$PreviewText.Length) + ' zn.'
            if ($previewCharCount.Text -cne $cntTxt) { $previewCharCount.Text = $cntTxt }
            if ($ctx.LastShowPreview -ne $true) {
                $readyCard.Visibility = [System.Windows.Visibility]::Collapsed
                $previewCard.Visibility = [System.Windows.Visibility]::Visible
                $ctx.LastShowPreview = $true
            }
        } else {
            if ($previewBox.Text) { $previewBox.Text = '' }
            if ($ctx.LastShowPreview -ne $false) {
                $previewCard.Visibility = [System.Windows.Visibility]::Collapsed
                $readyCard.Visibility = [System.Windows.Visibility]::Visible
                $ctx.LastShowPreview = $false
            }
        }

        $nextFooter = if ([string]::IsNullOrWhiteSpace($StatusText)) { 'Gotowy.' } else { $StatusText }
        if ($footerStatus.Text -cne $nextFooter) { $footerStatus.Text = $nextFooter }
        if ([string]$footerStatus.ToolTip -cne $nextFooter) { $footerStatus.ToolTip = $nextFooter }
        $fixKey = "$FooterActionId|$FooterActionLabel"
        if ($ctx.LastFooterFixKey -cne $fixKey) {
            $ctx.FooterFixActionId = $FooterActionId
            if (-not [string]::IsNullOrWhiteSpace($FooterActionId) -and -not [string]::IsNullOrWhiteSpace($FooterActionLabel)) {
                $btnFooterFix.Content = $FooterActionLabel
                $btnFooterFix.Visibility = [System.Windows.Visibility]::Visible
            } else {
                $btnFooterFix.Content = ''
                $btnFooterFix.Visibility = [System.Windows.Visibility]::Collapsed
            }
            $ctx.LastFooterFixKey = $fixKey
        }
        if ($null -ne $DiagState) {
            $ffD = $DiagState.Fireflies
            $oaD = $DiagState.OpenAi
            $bnD = $DiagState.BudgetNotion
            $diagKey = (@(
                [string]$ffD.Level, [string]$ffD.Label, [string]$ffD.ActionId,
                [string]$oaD.Level, [string]$oaD.Label, [string]$oaD.ActionId,
                [string]$bnD.Level, [string]$bnD.Label, [string]$bnD.ActionId
            ) -join '|')
            if ($ctx.LastDiagKey -cne $diagKey) {
                $ctx.FirefliesDiagActionId = & $applyDiodeUi $btnDiagFireflies $diagFirefliesDot $diagFirefliesText $ffD
                $ctx.OpenAiDiagActionId = & $applyDiodeUi $btnDiagOpenAi $diagOpenAiDot $diagOpenAiText $oaD
                $ctx.BudgetDiagActionId = & $applyDiodeUi $btnDiagBudgetNotion $diagBudgetDot $diagBudgetText $bnD
                $ctx.LastDiagKey = $diagKey
            }
        }
        $statusKind = if ($StatusText -match 'b' + [char]0x0142 + [char]0x0105 + 'd|Brak|odrzuc|Nie uda|niepoprawn') {
            'err'
        } elseif ($CancelEnabled) {
            'busy'
        } elseif ($Connected) {
            'ok'
        } else {
            'idle'
        }
        if ($ctx.LastStatusKind -cne $statusKind) {
            $footerDot.Fill = switch ($statusKind) {
                'err' { New-FfWpfBrush '#F87171' }
                'busy' { New-FfWpfBrush '#A78BFA' }
                'ok' { New-FfWpfBrush '#4ADE80' }
                default { New-FfWpfBrush '#8E6BFF' }
            }
            $ctx.LastStatusKind = $statusKind
        }
        $readyKey = "$Connected|$FastChecked"
        if ($ctx.LastReadyKey -cne $readyKey) {
            & $refreshReadyCopy
            $ctx.LastReadyKey = $readyKey
        }
    }.GetNewClosure()

    $btnSession.Add_Click({
        if ($ctx.Connected) { if ($OnStop) { & $OnStop } }
        else { if ($OnStart) { & $OnStart } }
    }.GetNewClosure())
    $btnHint.Add_Click({ if ($OnHint) { & $OnHint } }.GetNewClosure())
    $btnAdHoc.Add_Click({ if ($OnAdHoc) { & $OnAdHoc } }.GetNewClosure())
    if ($null -ne $btnClipboardAssist) {
        $btnClipboardAssist.Add_Click({ if ($OnClipboardAssist) { & $OnClipboardAssist } }.GetNewClosure())
    }
    if ($null -ne $btnClipboardPick) {
        $btnClipboardPick.Add_Click({ if ($OnClipboardChooser) { & $OnClipboardChooser } }.GetNewClosure())
    }
    if ($null -ne $btnWrapUp) {
        $btnWrapUp.Add_Click({ if ($OnWrapUp) { & $OnWrapUp } }.GetNewClosure())
    }
    if ($null -ne $toggleMemory) {
        $toggleMemory.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleMemory) { & $OnToggleMemory $true } }.GetNewClosure())
        $toggleMemory.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleMemory) { & $OnToggleMemory $false } }.GetNewClosure())
    }
    if ($null -ne $toggleAutoMemory) {
        $toggleAutoMemory.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleAutoMemory) { & $OnToggleAutoMemory $true } }.GetNewClosure())
        $toggleAutoMemory.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleAutoMemory) { & $OnToggleAutoMemory $false } }.GetNewClosure())
    }
    if ($null -ne $btnViewMemory) {
        $btnViewMemory.Add_Click({ if ($OnViewMemory) { & $OnViewMemory } }.GetNewClosure())
    }
    if ($null -ne $btnResetMemory) {
        $btnResetMemory.Add_Click({ if ($OnResetMemory) { & $OnResetMemory } }.GetNewClosure())
    }

    $setMemoryStats = {
        param($stats = $null)
        if ($null -eq $memoryStatusText) { return }
        if ($null -eq $stats) {
            $memoryStatusText.Text = '0 wypowiedzi (RAM)'
            if ($null -ne $toggleAutoMemory) {
                $ctx.SuppressToggle = $true
                try { $toggleAutoMemory.IsChecked = $false } finally { $ctx.SuppressToggle = $false }
            }
            return
        }
        $en = if ($null -ne $stats.PSObject.Properties['enabled']) { [bool]$stats.enabled } else { $true }
        $cnt = if ($null -ne $stats.PSObject.Properties['utteranceCount']) { [int]$stats.utteranceCount } else { 0 }
        $ch = if ($null -ne $stats.PSObject.Properties['totalChars']) { [int]$stats.totalChars } else { 0 }
        if ($null -ne $toggleMemory) {
            $ctx.SuppressToggle = $true
            try { if ($toggleMemory.IsChecked -ne $en) { $toggleMemory.IsChecked = $en } } finally { $ctx.SuppressToggle = $false }
        }
        if (-not $en -and $null -ne $toggleAutoMemory -and $toggleAutoMemory.IsChecked -eq $true) {
            $ctx.SuppressToggle = $true
            try { $toggleAutoMemory.IsChecked = $false } finally { $ctx.SuppressToggle = $false }
        }
        if (-not $en) {
            $memoryStatusText.Text = ('Wy' + [char]0x0142 + [char]0x0105 + 'czona')
        } elseif ($cnt -eq 0) {
            $memoryStatusText.Text = '0 wypowiedzi (RAM)'
        } else {
            $spList = if ($null -ne $stats.PSObject.Properties['speakers'] -and $null -ne $stats.speakers) { @($stats.speakers) } else { @() }
            $spTxt = if ($spList.Count -gt 0) { ' ' + [char]0x2022 + ' uczestnicy: ' + $spList.Count } else { '' }
            $memoryStatusText.Text = ([string]$cnt + ' linii (' + [string]$ch + ' zn.)' + $spTxt)
        }
    }.GetNewClosure()
    $btnAutoQuestions.Add_Click({
        if ($OnAutoQuestions) {
            $enabled = & $OnAutoQuestions
            $btnAutoQuestions.Content = if ($enabled) { 'Auto pytania: WL.' } else { 'Auto pytania: wyl.' }
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    $autoInterval.Add_SelectionChanged({
        if ($OnAutoIntervalChanged -and $autoInterval.SelectedIndex -ge 0) {
            $minutes = @(1,2,5)[$autoInterval.SelectedIndex]
            & $OnAutoIntervalChanged $minutes
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    if ($null -ne $autoRole -and $autoRole.Items.Count -ge 5) {
        $autoRole.Items[4].Content = ('Og' + [char]0x00F3 + 'lna (brak roli)')
    }
    $autoRole.Add_SelectionChanged({
        if ($OnAutoRoleChanged -and $autoRole.SelectedIndex -ge 0) {
            $roles = @('pm-sm', 'pm', 'service-manager', 'tech-lead', 'neutral')
            & $OnAutoRoleChanged $roles[$autoRole.SelectedIndex]
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    $btnCancel.Add_Click({ if ($OnCancel) { & $OnCancel } }.GetNewClosure())
    $btnCommands.Add_Click({ if ($OnCommands) { & $OnCommands } }.GetNewClosure())
    $btnApiKey.Add_Click({ if ($OnApiKey) { & $OnApiKey } }.GetNewClosure())
    $btnEmotion.Add_Click({ if ($OnEmotion) { & $OnEmotion } }.GetNewClosure())
    $btnKnowledge.Add_Click({ if ($OnKnowledge) { & $OnKnowledge } }.GetNewClosure())
    $btnMinimizeTray.Add_Click({ if ($OnMinimizeToTray) { & $OnMinimizeToTray } }.GetNewClosure())
    $btnDiagFireflies.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.FirefliesDiagActionId) { [string]$ctx.FirefliesDiagActionId } else { 'fireflies_launch' }) } }.GetNewClosure())
    $btnDiagOpenAi.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.OpenAiDiagActionId) { [string]$ctx.OpenAiDiagActionId } else { 'open_api_key' }) } }.GetNewClosure())
    $btnDiagBudgetNotion.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.BudgetDiagActionId) { [string]$ctx.BudgetDiagActionId } else { 'open_budget_config' }) } }.GetNewClosure())
    $btnFooterFix.Add_Click({ if ($OnDiagAction -and $ctx.FooterFixActionId) { & $OnDiagAction ([string]$ctx.FooterFixActionId) } }.GetNewClosure())
    $toggleFast.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleFast) { & $OnToggleFast $true } }.GetNewClosure())
    $toggleFast.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleFast) { & $OnToggleFast $false } }.GetNewClosure())
    $btnSlice.Add_Click({
        if ($OnSlice) { & $OnSlice ([int]$previewBox.SelectionStart) ([int]$previewBox.SelectionLength) }
    }.GetNewClosure())
    $btnRestoreSlice.Add_Click({ if ($OnRestoreSlice) { & $OnRestoreSlice } }.GetNewClosure())
    $btnApprove.Add_Click({ if ($OnApprove) { & $OnApprove } }.GetNewClosure())
    $btnExport.Add_Click({ if ($OnExport) { & $OnExport } }.GetNewClosure())

    return [pscustomobject]@{
        Root = $root
        Context = $ctx
        Controls = @{
            BtnSession = $btnSession
            BtnHint = $btnHint
            BtnAdHoc = $btnAdHoc
            BtnClipboardAssist = $btnClipboardAssist
            BtnClipboardPick = $btnClipboardPick
            BtnWrapUp = $btnWrapUp
            ToggleMemory = $toggleMemory
            ToggleAutoMemory = $toggleAutoMemory
            MemoryStatusText = $memoryStatusText
            BtnViewMemory = $btnViewMemory
            BtnResetMemory = $btnResetMemory
            BtnAutoQuestions = $btnAutoQuestions
            AutoInterval = $autoInterval
            AutoRole = $autoRole
            AutoSchedule = $autoSchedule
            BtnCancel = $btnCancel
            BtnCommands = $btnCommands
            BtnApiKey = $btnApiKey
            BtnEmotion = $btnEmotion
            BtnKnowledge = $btnKnowledge
            BtnMinimizeTray = $btnMinimizeTray
            BtnDiagFireflies = $btnDiagFireflies
            DiagFirefliesDot = $diagFirefliesDot
            DiagFirefliesText = $diagFirefliesText
            BtnDiagOpenAi = $btnDiagOpenAi
            DiagOpenAiDot = $diagOpenAiDot
            DiagOpenAiText = $diagOpenAiText
            BtnDiagBudgetNotion = $btnDiagBudgetNotion
            DiagBudgetDot = $diagBudgetDot
            DiagBudgetText = $diagBudgetText
            BtnFooterFix = $btnFooterFix
            ToggleFast = $toggleFast
            CommandPills = $pillsPanel
            ShortcutsPanel = $null
            ReadyCard = $readyCard
            PreviewCard = $previewCard
            PreviewBox = $previewBox
            BtnSlice = $btnSlice
            BtnRestoreSlice = $btnRestoreSlice
            BtnApprove = $btnApprove
            FooterStatus = $footerStatus
            ConnText = $connText
            BtnExport = $btnExport
        }
        SetCommands = $renderCommands
        SyncState = $syncState
        SetMemoryStats = $setMemoryStats
    }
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
        Title="FF Assistant - Wlasne polecenie"
        Width="560"
        SizeToContent="Height"
        MinWidth="460"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    __FF_DLG_STYLES__
    <Style x:Key="FfDlgPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#A58BFF"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="16,8"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#8E6BFF" Offset="0"/>
            <GradientStop Color="#6A45E6" Offset="1"/>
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
                <Setter TargetName="bd" Property="BorderBrush" Value="#C4B2FF"/>
                <Setter TargetName="bd" Property="Opacity" Value="0.93"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfDlgSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="#1E2038"/>
      <Setter Property="BorderBrush" Value="#34375C"/>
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
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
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
            <GradientStop Color="#9B7BFF" Offset="0"/>
            <GradientStop Color="#6843E6" Offset="1"/>
          </LinearGradientBrush>
        </Border.Background>
      </Border>
      <StackPanel VerticalAlignment="Center">
        <TextBlock x:Name="AdHeaderTitle" Text="Wlasne polecenie" Foreground="#F4F5FA" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="AdHeaderSub" Text="" Foreground="#9FA4C6" FontSize="11.5"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#343760" BorderThickness="1" CornerRadius="10" Padding="6" Margin="0,0,0,12">
      <Grid>
        <TextBlock x:Name="AdPlaceholder" Text="" Foreground="#7D769D" FontSize="13" Margin="8,6,8,6" IsHitTestVisible="False" TextWrapping="Wrap"/>
        <TextBox x:Name="AdPromptBox" MinHeight="74" MaxHeight="130" AcceptsReturn="False" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="Transparent" Foreground="#F4F5FA" CaretBrush="#A88BFF" SelectionBrush="#6D4AD8" BorderThickness="0" Padding="6,4" FontSize="13" MaxLength="2000"/>
      </Grid>
    </Border>
    <Grid Grid.Row="2" Margin="0,0,0,14">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <TextBlock Grid.Column="0" Text="Rola / perspektywa:" Foreground="#C8CCE6" FontSize="12.5" VerticalAlignment="Center" Margin="0,0,10,0"/>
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
    $xaml = $xaml.Replace('__FF_DLG_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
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
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#C8CCE6' -IconSize 11.5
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
        Title="FF Assistant - Klucz API OpenAI (DPAPI)"
        Width="510"
        SizeToContent="Height"
        MinWidth="440"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    __FF_KEY_STYLES__
    <Style x:Key="FfKeyPrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#A58BFF"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="15,8"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Background">
        <Setter.Value>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#8E6BFF" Offset="0"/>
            <GradientStop Color="#6A45E6" Offset="1"/>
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
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="#1E2038"/>
      <Setter Property="BorderBrush" Value="#34375C"/>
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
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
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
      <Border x:Name="KeyIconBadge" Width="28" Height="28" CornerRadius="8" Background="#251F46" BorderBrush="#4C3E8F" BorderThickness="1" Margin="0,0,10,0"/>
      <StackPanel VerticalAlignment="Center">
        <TextBlock Text="Klucz API OpenAI (DPAPI)" Foreground="#F4F5FA" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="KeySubTitle" Text="Szyfrowany lokalny magazyn Windows CurrentUser" Foreground="#9FA4C6" FontSize="11.5"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2D3158" BorderThickness="1" CornerRadius="9" Padding="11,8" Margin="0,0,0,12">
      <TextBlock x:Name="KeyCurrentLbl" Text="" Foreground="#D4C4FF" FontSize="12.5" TextWrapping="Wrap"/>
    </Border>
    <StackPanel Grid.Row="2" Margin="0,0,0,10">
      <TextBlock x:Name="KeyInputLbl" Text="Nowy klucz API:" Foreground="#B6B8CE" FontSize="12" Margin="0,0,0,6"/>
      <Border Background="#17192D" BorderBrush="#393D6B" BorderThickness="1" CornerRadius="9" Padding="4">
        <PasswordBox x:Name="KeyPwdBox" Background="Transparent" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderThickness="0" Padding="6,4" FontSize="13"/>
      </Border>
    </StackPanel>
    <TextBlock x:Name="KeyMsgLbl" Grid.Row="3" Text="" Foreground="#A2A7C8" FontSize="12" TextWrapping="Wrap" Margin="0,0,0,14"/>
    <Grid Grid.Row="4">
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="KeySaveBtn" Style="{StaticResource FfKeyPrimaryBtn}" Content="Zapisz (DPAPI)" Margin="0,0,8,0"/>
        <Button x:Name="KeyClearBtn" Style="{StaticResource FfKeySecondaryBtn}" Content="Usun z DPAPI"/>
      </StackPanel>
      <Button x:Name="KeyCloseBtn" Style="{StaticResource FfKeySecondaryBtn}" Content="Zamknij" HorizontalAlignment="Right"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_KEY_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

    $badge = $win.FindName('KeyIconBadge')
    $curLbl = $win.FindName('KeyCurrentLbl')
    $pwdBox = $win.FindName('KeyPwdBox')
    $msgLbl = $win.FindName('KeyMsgLbl')
    $saveBtn = $win.FindName('KeySaveBtn')
    $clearBtn = $win.FindName('KeyClearBtn')
    $closeBtn = $win.FindName('KeyCloseBtn')

    $win.Title = 'FF Assistant ' + [char]0x2014 + ' Klucz API OpenAI (DPAPI)'
    if ($null -ne $badge) { $badge.Child = New-FfWpfIconPath -Name 'key' -Size 14 -BrushHex '#C4B5FD' }
    Set-FfWpfBtnIconText -Button $saveBtn -IconName 'check' -Text 'Zapisz (DPAPI)' -IconHex '#FFFFFF' -IconSize 12.5
    Set-FfWpfBtnIconText -Button $clearBtn -IconName 'trash' -Text ('Usu' + [char]0x0144 + ' z DPAPI') -IconHex '#FCA5A5' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11.5

    $refreshStatus = {
        $cur = if ($OnGetStatus) { & $OnGetStatus } else { $null }
        if ($null -ne $cur -and $cur.HasKey) {
            $curLbl.Text = 'Aktywny klucz (' + [string]$cur.Source + '): ' + [string]$cur.Masked
            $curLbl.Foreground = New-FfWpfBrush '#86EFAC'
        } else {
            $curLbl.Text = 'Brak skonfigurowanego klucza API OpenAI.'
            $curLbl.Foreground = New-FfWpfBrush '#FDE68A'
        }
    }.GetNewClosure()
    & $refreshStatus

    $saveBtn.Add_Click({
        try {
            if ($OnSaveKey) {
                $saved = & $OnSaveKey ([string]$pwdBox.Password)
                $pwdBox.Password = ''
                & $refreshStatus
                $msgLbl.Foreground = New-FfWpfBrush '#86EFAC'
                $msgLbl.Text = 'Zapisano klucz w bezpiecznym magazynie Windows (DPAPI).'
            }
        } catch {
            $msgLbl.Foreground = New-FfWpfBrush '#FCA5A5'
            $msgLbl.Text = [string]$_.Exception.Message
        }
    }.GetNewClosure())
    $clearBtn.Add_Click({
        try {
            $removed = if ($OnClearKey) { & $OnClearKey } else { $false }
            & $refreshStatus
            $msgLbl.Foreground = New-FfWpfBrush '#C8CCE6'
            $msgLbl.Text = if ($removed) { 'Usuni' + [char]0x0119 + 'to klucz z magazynu DPAPI.' } else { 'Brak zapisanego pliku DPAPI do usuni' + [char]0x0119 + 'cia.' }
        } catch {
            $msgLbl.Foreground = New-FfWpfBrush '#FCA5A5'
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
        Title="FF Assistant - Budzet i cennik modelu"
        Width="600"
        SizeToContent="Height"
        MinWidth="500"
        WindowStartupLocation="CenterOwner"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="FfBdSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="#1E2038"/>
      <Setter Property="BorderBrush" Value="#34375C"/>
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
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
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
      <Border x:Name="BdIconBadge" Width="28" Height="28" CornerRadius="8" Background="#251F46" BorderBrush="#4C3E8F" BorderThickness="1" Margin="0,0,10,0"/>
      <StackPanel VerticalAlignment="Center">
        <TextBlock x:Name="BdTitle" Text="Budzet i cennik modelu" Foreground="#F4F5FA" FontSize="15" FontWeight="SemiBold"/>
        <TextBlock x:Name="BdStatusSub" Text="" Foreground="#9FA4C6" FontSize="11.5" TextWrapping="Wrap"/>
      </StackPanel>
    </StackPanel>
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2D3158" BorderThickness="1" CornerRadius="10" Padding="14,12" Margin="0,0,0,14">
      <TextBlock x:Name="BdDetails" Text="" Foreground="#E2E4F5" FontSize="12.5" LineHeight="20" TextWrapping="Wrap"/>
    </Border>
    <Grid Grid.Row="2">
      <WrapPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="BdOpenDirBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Folder config" Margin="0,0,6,0"/>
        <Button x:Name="BdPricingBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Cennik OpenAI" Margin="0,0,6,0"/>
        <Button x:Name="BdRenewBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Przedluz o 30 dni" Background="#173835" BorderBrush="#2D7A72" Foreground="#CCFBF1" Margin="0,0,6,0" Visibility="Collapsed"/>
        <Button x:Name="BdNotionBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Wiedza (Notion)"/>
      </WrapPanel>
      <Button x:Name="BdCloseBtn" Style="{StaticResource FfBdSecondaryBtn}" Content="Zamknij" HorizontalAlignment="Right"/>
    </Grid>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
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
    if ($null -ne $badge) { $badge.Child = New-FfWpfIconPath -Name 'shield' -Size 14 -BrushHex '#C4B5FD' }
    $titleTb.Text = 'Bud' + [char]0x017C + 'et i cennik modelu'

    $renderBudgetSummary = {
        param($curSum)
        $statusStr = if (-not $curSum.Exists) {
            'Brak pliku bud' + [char]0x017C + 'etu: ' + $curSum.BudgetPath
        } elseif (-not $curSum.ValidJson) {
            'Niepoprawny JSON konfiguracji bud' + [char]0x017C + 'etu'
        } elseif ($curSum.Expired) {
            'WYGAS' + [char]0x0141 + ' (' + $curSum.ValidUntil + ') ' + [char]0x2014 + ' sprawd' + [char]0x017A + ' stawki i od' + [char]0x015B + 'wie' + [char]0x017C + ' cennik OpenAI!'
        } elseif ($curSum.DaysLeft -le 7) {
            'UWAGA: wygasa za ' + $curSum.DaysLeft + ' dni (' + $curSum.ValidUntil + ') ' + [char]0x2014 + ' zweryfikuj cennik OpenAI.'
        } else {
            'Aktywny ' + [char]0x2014 + ' wa' + [char]0x017C + 'ny do ' + $curSum.ValidUntil + ' (pozosta' + [char]0x0142 + 'o ' + $curSum.DaysLeft + ' dni)'
        }
        $subTb.Text = $statusStr
        $subTb.Foreground = if ($curSum.Expired -or -not $curSum.Exists -or -not $curSum.ValidJson) {
            New-FfWpfBrush '#FCA5A5'
        } elseif ($curSum.DaysLeft -le 7) {
            New-FfWpfBrush '#FCD34D'
        } else {
            New-FfWpfBrush '#86EFAC'
        }
        $detailsTb.Text = @(
            'Domy' + [char]0x015B + 'lny model: ' + $(if ($curSum.ModelId) { $curSum.ModelId } else { 'nieznany' })
            ('Koszt dzienny: $' + $curSum.SpentDayUsd + ' / $' + $curSum.MaxDayUsd + ' USD (' + $curSum.DayRequests + ' zapyta' + [char]0x0144 + ' dzisiaj)')
            'Plik bud' + [char]0x017C + 'etu: ' + $curSum.BudgetPath
            'Licznik lokalny: ' + $(if ($curSum.LedgerPath) { $curSum.LedgerPath } else { 'brak' })
        ) -join [Environment]::NewLine
        if ($null -ne $renewBtn) {
            $canRenew = ($null -ne $OnRenewBudget) -and $curSum.Exists -and $curSum.ValidJson
            $renewBtn.Visibility = if ($canRenew) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
    }.GetNewClosure()

    & $renderBudgetSummary $Summary

    Set-FfWpfBtnIconText -Button $dirBtn -IconName 'folder' -Text 'Folder config' -IconHex '#C4B5FD' -IconSize 12
    Set-FfWpfBtnIconText -Button $pricingBtn -IconName 'shield' -Text 'Cennik OpenAI' -IconHex '#C4B5FD' -IconSize 11.5
    if ($null -ne $renewBtn) {
        Set-FfWpfBtnIconText -Button $renewBtn -IconName 'refresh' -Text ('Od' + [char]0x015B + 'wie' + [char]0x017C + ' (+30 dni)') -IconHex '#9EEAD9' -IconSize 11.5
        $renewBtn.ToolTip = ('Potwierdza sprawdzenie aktualnych stawek OpenAI i od' + [char]0x015B + 'wie' + [char]0x017C + 'a dat' + [char]0x0119 + ' wa' + [char]0x017C + 'no' + [char]0x015B + 'ci pliku bud' + [char]0x017C + 'etu o 29 dni.')
    }
    Set-FfWpfBtnIconText -Button $notionBtn -IconName 'book' -Text 'Wiedza (Notion)' -IconHex '#C4B5FD' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11.5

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
                $subTb.Foreground = New-FfWpfBrush '#FCA5A5'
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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="FfCfgSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="#1E2038"/>
      <Setter Property="BorderBrush" Value="#34375C"/>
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
                <Setter TargetName="bd" Property="Background" Value="#2A2D4F"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8E6BFF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfCfgPrimaryBtn" TargetType="Button" BasedOn="{StaticResource FfCfgSecondaryBtn}">
      <Setter Property="Foreground" Value="#FFFFFF"/>
      <Setter Property="Background" Value="#6D4AD8"/>
      <Setter Property="BorderBrush" Value="#9B7BFF"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#7D5CE8"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#B9A2FF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfCfgDangerBtn" TargetType="Button" BasedOn="{StaticResource FfCfgSecondaryBtn}">
      <Setter Property="Foreground" Value="#FFE4E6"/>
      <Setter Property="Background" Value="#7F1D1D"/>
      <Setter Property="BorderBrush" Value="#EF4444"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#991B1B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#FCA5A5"/>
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
      <Border x:Name="CfgIconBadge" Width="30" Height="30" CornerRadius="8" Background="#251F46" BorderBrush="#4C3E8F" BorderThickness="1" Margin="0,0,10,0"/>
      <TextBlock x:Name="CfgTitle" Text="FF Assistant" Foreground="#F4F5FA" FontSize="15" FontWeight="SemiBold" VerticalAlignment="Center" TextWrapping="Wrap"/>
    </StackPanel>
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2D3158" BorderThickness="1" CornerRadius="10" Padding="14,12" Margin="0,0,0,16">
      <TextBlock x:Name="CfgMessage" Text="" Foreground="#E2E4F5" FontSize="12.5" LineHeight="19" TextWrapping="Wrap"/>
    </Border>
    <StackPanel Grid.Row="2" Orientation="Horizontal" HorizontalAlignment="Right">
      <Button x:Name="CfgCancelBtn" Style="{StaticResource FfCfgSecondaryBtn}" Content="Anuluj" Margin="0,0,8,0" Visibility="Collapsed"/>
      <Button x:Name="CfgNoBtn" Style="{StaticResource FfCfgSecondaryBtn}" Content="Nie" Margin="0,0,8,0" Visibility="Collapsed"/>
      <Button x:Name="CfgYesBtn" Style="{StaticResource FfCfgPrimaryBtn}" Content="OK"/>
    </StackPanel>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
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
        'Warning'  { @{ name = 'shield';   bg = '#2E2318'; bd = '#6D4B28'; fg = '#FBBF24' } }
        'Danger'   { @{ name = 'trash';    bg = '#331A24'; bd = '#7F1D1D'; fg = '#FCA5A5' } }
        'Question' { @{ name = 'sparkles'; bg = '#251F46'; bd = '#4C3E8F'; fg = '#C4B5FD' } }
        default    { @{ name = 'shield';   bg = '#251F46'; bd = '#4C3E8F'; fg = '#C4B5FD' } }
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
        Set-FfWpfBtnIconText -Button $yesBtn -IconName $(if ($Tone -eq 'Danger') { 'trash' } else { 'check' }) -Text $YesLabel -IconHex $(if ($Tone -eq 'Danger') { '#FFE4E6' } else { '#FFFFFF' }) -IconSize 12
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
        [scriptblock]$OnOpenNotionUrl = $null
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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfWuBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
      <Setter Property="Background" Value="#6D4AD8"/>
      <Setter Property="BorderBrush" Value="#9B7BFF"/>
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
        <TextBlock x:Name="WuTitleText" Text="Podsumowanie spotkania" Foreground="#F4F5FA" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
        <TextBlock x:Name="WuMetaText" Text="" Foreground="#B6B8CE" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
      </StackPanel>
      <Border x:Name="WuCopiedBadge" Grid.Column="1" VerticalAlignment="Top" Background="#1E3A2F" BorderBrush="#38A169" BorderThickness="1" CornerRadius="9" Padding="9,3" Visibility="Collapsed">
        <TextBlock x:Name="WuCopiedText" Text="Skopiowano" Foreground="#81E6D9" FontSize="11.5" FontWeight="SemiBold"/>
      </Border>
    </Grid>
    <StackPanel Grid.Row="1" Orientation="Horizontal" Margin="0,0,0,8">
      <Button x:Name="WuTabSummaryBtn" Style="{StaticResource FfWuPrimaryBtn}" Content="Podsumowanie (MoM)"/>
      <Button x:Name="WuTabActionsBtn" Style="{StaticResource FfWuBtn}" Content="Action Items"/>
      <Button x:Name="WuTabEmailBtn" Style="{StaticResource FfWuBtn}" Content="Szkic maila" Margin="0"/>
    </StackPanel>
    <Border x:Name="WuRefineBar" Grid.Row="2" Background="#16182E" BorderBrush="#2D3158" BorderThickness="1" CornerRadius="9" Padding="9,7" Margin="0,0,0,10">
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
          <TextBox x:Name="WuRefineBox" Background="#101222" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,5" FontSize="12" VerticalContentAlignment="Center"/>
          <TextBlock x:Name="WuRefinePh" Text="Korekta / np. przetlumacz na EN, skroc maila..." Foreground="#7D82A8" FontSize="11.5" Margin="10,0,8,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
        </Grid>
        <ComboBox x:Name="WuModelCombo" Grid.Column="1" Width="138" Margin="0,0,8,0" VerticalAlignment="Center" ToolTip="Model do przeliczenia">
          <ComboBoxItem Content="Domyslny" Tag=""/>
          <ComboBoxItem Content="gpt-5.4-mini" Tag="gpt-5.4-mini"/>
          <ComboBoxItem Content="gpt-5.4 (glebszy)" Tag="gpt-5.4"/>
          <ComboBoxItem Content="gpt-5.4-nano" Tag="gpt-5.4-nano"/>
          <ComboBoxItem Content="gpt-4.1" Tag="gpt-4.1"/>
        </ComboBox>
        <CheckBox x:Name="WuNotionChk" Grid.Column="2" Content="+ Notion" Foreground="#DFD6FF" VerticalAlignment="Center" Margin="0,0,8,0"/>
        <Button x:Name="WuRefineBtn" Grid.Column="3" Style="{StaticResource FfWuPrimaryBtn}" Content="Przelicz" Padding="11,5" FontSize="12" Margin="0,0,6,0"/>
        <Button x:Name="WuQuickEnBtn" Grid.Column="4" Style="{StaticResource FfWuBtn}" Content="EN" Padding="9,5" FontSize="11.5" Margin="0,0,6,0"/>
        <Button x:Name="WuQuickShortBtn" Grid.Column="5" Style="{StaticResource FfWuBtn}" Content="Krocej" Padding="9,5" FontSize="11.5" Margin="0"/>
      </Grid>
    </Border>
    <Grid Grid.Row="3">
      <Border x:Name="WuPreviewBorder" Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="18,14">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="WuBodyPanel" Margin="0,0,4,0"/>
        </ScrollViewer>
      </Border>
      <TextBox x:Name="WuEditBox"
               Visibility="Collapsed"
               AcceptsReturn="True"
               TextWrapping="Wrap"
               VerticalScrollBarVisibility="Auto"
               Background="#171832"
               Foreground="#F4F5FA"
               CaretBrush="#F4F5FA"
               BorderBrush="#5F5696"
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
        <Button x:Name="WuSaveNotionBtn" Style="{StaticResource FfWuBtn}" Background="#173835" BorderBrush="#2D7A72" Foreground="#CCFBF1" Content="Zapisz do Notion" Margin="0,0,8,4"/>
        <Button x:Name="WuOpenNotionBtn" Style="{StaticResource FfWuBtn}" Background="#1E3A5F" BorderBrush="#3B82F6" Foreground="#DBEAFE" Content="Otworz w Notion" Margin="0,0,8,4" Visibility="Collapsed"/>
      </WrapPanel>
      <Button x:Name="WuCloseBtn" Style="{StaticResource FfWuBtn}" HorizontalAlignment="Right" Margin="0,0,0,4" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_WU_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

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
        Set-FfWpfBtnIconText -Button $openNotionBtn -IconName 'book' -Text ('Otw' + [char]0x00F3 + 'rz w Notion') -IconHex '#93C5FD' -IconSize 12
    }

    $copiedText.Text = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $copyTabBtn -IconName 'copy' -Text ('Kopiuj zak' + [char]0x0142 + 'adk' + [char]0x0119) -IconHex '#FFFFFF' -IconSize 12
    Set-FfWpfBtnIconText -Button $copyAllBtn -IconName 'copy' -Text 'Kopiuj raport MD' -IconHex '#DFD6FF' -IconSize 12
    Set-FfWpfBtnIconText -Button $editBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#DFD6FF' -IconSize 12
    Set-FfWpfBtnIconText -Button $saveNotionBtn -IconName 'book' -Text 'Zapisz do Notion' -IconHex '#9EEAD9' -IconSize 12
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11.5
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
            Set-FfWpfBtnIconText -Button $editBtn -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd') -IconHex '#DFD6FF' -IconSize 12
        } else {
            $editBox.Visibility = [System.Windows.Visibility]::Collapsed
            $previewBorder.Visibility = [System.Windows.Visibility]::Visible
            Set-FfWpfBtnIconText -Button $editBtn -IconName 'sliders' -Text 'Edytuj' -IconHex '#DFD6FF' -IconSize 12
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $curText -FullDocument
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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfNwBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
      <Setter Property="Background" Value="#1E6B61"/>
      <Setter Property="BorderBrush" Value="#38B2A3"/>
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
      <TextBlock x:Name="NwHeaderTitle" Text="Podglad zapisu do Notion" Foreground="#F4F5FA" FontSize="16" FontWeight="SemiBold"/>
      <TextBlock x:Name="NwHeaderSub" Text="Zapis nastapi dopiero po kliknieciu Zatwierdz i zapisz." Foreground="#9FA4C6" FontSize="12" Margin="0,2,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2D3158" BorderThickness="1" CornerRadius="10" Padding="12" Margin="0,0,0,10">
      <StackPanel>
        <TextBlock Text="Miejsce docelowe w Notion:" Foreground="#C4B5FD" FontSize="11.5" FontWeight="SemiBold" Margin="0,0,0,5"/>
        <ComboBox x:Name="NwTargetCombo" Margin="0,0,0,8"/>
        <Grid Margin="0,0,0,6">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="120"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBox x:Name="NwTargetIdBox" Grid.Column="0" Background="#101222" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="7,5" Margin="0,0,8,0" ToolTip="URL lub ID bazy/strony Notion"/>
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
          <TextBlock x:Name="NwModeHint" Grid.Column="0" Text="" Foreground="#9FA4C6" FontSize="11.5" VerticalAlignment="Center" TextWrapping="Wrap"/>
          <CheckBox x:Name="NwRememberChk" Grid.Column="1" Content="Zapamietaj jako domyslny cel" Foreground="#D6D9EE" FontSize="11.5" VerticalAlignment="Center"/>
        </Grid>
        <Border x:Name="NwSchemaBorder" Background="#121428" BorderBrush="#2A2E52" BorderThickness="1" CornerRadius="7" Padding="8,6" Margin="0,8,0,0" Visibility="Collapsed">
          <TextBlock x:Name="NwSchemaText" Text="" Foreground="#A5F3FC" FontSize="11.5" TextWrapping="Wrap"/>
        </Border>
      </StackPanel>
    </Border>
    <Grid Grid.Row="2" Margin="0,0,0,8">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="2*"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="110"/>
      </Grid.ColumnDefinitions>
      <TextBox x:Name="NwTitleBox" Grid.Column="0" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Tytul wpisu / naglowka"/>
      <TextBox x:Name="NwClientBox" Grid.Column="1" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Klient (opcjonalnie)"/>
      <TextBox x:Name="NwDateBox" Grid.Column="2" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" ToolTip="Data (RRRR-MM-DD)"/>
    </Grid>
    <Grid x:Name="NwExtraGrid" Grid.Row="3" Margin="0,0,0,10">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="150"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>
      <TextBox x:Name="NwProjectBox" Grid.Column="0" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" Margin="0,0,8,0" ToolTip="Projekt / Obszar (opcjonalnie)"/>
      <ComboBox x:Name="NwStatusCombo" Grid.Column="1" IsEditable="True" Margin="0,0,8,0" ToolTip="Status wpisu w bazie Notion (opcjonalnie)"/>
      <TextBox x:Name="NwTagsBox" Grid.Column="2" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" ToolTip="Tagi oddzielone przecinkiem (opcjonalnie)"/>
    </Grid>
    <Grid Grid.Row="4" Margin="0,0,0,12">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
      </Grid.RowDefinitions>
      <TextBlock x:Name="NwBodyHdr" Grid.Row="0" Text="Dokladna tresc do wyslania (mozesz jeszcze poprawic):" Foreground="#B6B8CE" FontSize="11.5" Margin="0,0,0,5"/>
      <TextBox x:Name="NwBodyBox" Grid.Row="1" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="#101222" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#393D6B" BorderThickness="1" Padding="10,8" FontFamily="Consolas, Segoe UI" FontSize="12.5"/>
    </Grid>
    <Grid Grid.Row="5">
      <TextBlock x:Name="NwErrText" Text="" Foreground="#FCA5A5" FontSize="11.5" VerticalAlignment="Center" HorizontalAlignment="Left" TextWrapping="Wrap" MaxWidth="340"/>
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
        <Button x:Name="NwCancelBtn" Style="{StaticResource FfNwBtn}" Content="Anuluj" Margin="0,0,8,0"/>
        <Button x:Name="NwConfirmBtn" Style="{StaticResource FfNwPrimaryBtn}" Content="Zatwierdz i zapisz w Notion"/>
      </StackPanel>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_NW_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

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
        Set-FfWpfBtnIconText -Button $inspectBtn -IconName 'refresh' -Text 'Sprawd' + [char]0x017A + ' kolumny' -IconHex '#C4B5FD' -IconSize 11.5
        if ($null -eq $OnInspectTarget) { $inspectBtn.Visibility = [System.Windows.Visibility]::Collapsed }
    }
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#C8CCE6' -IconSize 11.5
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
            $schemaText.Foreground = New-FfWpfBrush '#C4B5FD'
            $schemaBorder.Visibility = [System.Windows.Visibility]::Visible
        }
        try {
            $insRes = & $OnInspectTarget ([pscustomobject]@{ id = $cid; kind = $kStr; label = '' })
            if ($null -eq $insRes -or $insRes.ok -ne $true) {
                $failCode = if ($null -ne $insRes -and $insRes.PSObject.Properties['code']) { [string]$insRes.code } else { 'inspection_unavailable' }
                if ($null -ne $schemaText) {
                    $schemaText.Text = 'Nie uda' + [char]0x0142 + 'o si' + [char]0x0119 + ' pobra' + [char]0x0107 + ' kolumn (' + $failCode + ').'
                    $schemaText.Foreground = New-FfWpfBrush '#FCD34D'
                }
                return
            }
            if ($insRes.PSObject.Properties['appendMode'] -and $insRes.appendMode -eq $true) {
                if ($null -ne $schemaText) {
                    $schemaText.Text = 'Strona docelowa: ' + [string]$insRes.title + ' (dopisanie blok' + [char]0x00F3 + 'w na ko' + [char]0x0144 + 'cu strony).'
                    $schemaText.Foreground = New-FfWpfBrush '#86EFAC'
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
                $schemaText.Foreground = New-FfWpfBrush '#A5F3FC'
            }
        } catch {
            if ($null -ne $schemaText) {
                $schemaText.Text = 'B' + [char]0x0142 + [char]0x0105 + 'd odczytu kolumn: ' + [string]$_.Exception.Message
                $schemaText.Foreground = New-FfWpfBrush '#FCA5A5'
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
        Title="FF Assistant - Pamiec spotkania (RAM)"
        Width="760"
        Height="580"
        MinWidth="560"
        MinHeight="420"
        WindowStartupLocation="CenterScreen"
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfMemBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
      <Setter Property="Background" Value="#6D4AD8"/>
      <Setter Property="BorderBrush" Value="#9B7BFF"/>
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
      <TextBlock x:Name="MemTitle" Text="Os czasu biezacego spotkania (wylacznie w RAM)" Foreground="#F4F5FA" FontSize="16" FontWeight="SemiBold"/>
      <TextBlock x:Name="MemStatsText" Text="" Foreground="#A2A7C8" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <Grid Grid.Row="1" Margin="0,0,0,10">
      <TextBox x:Name="MemSearchBox" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="9,6" FontSize="12.5"/>
      <TextBlock x:Name="MemSearchPh" Text="Filtruj wypowiedzi po frazie lub osobie..." Foreground="#7D82A8" FontSize="12" Margin="11,0,0,0" VerticalAlignment="Center" IsHitTestVisible="False"/>
    </Grid>
    <ListBox x:Name="MemListBox" Grid.Row="2" Background="#14162B" Foreground="#ECEDFA" BorderBrush="#2E3258" BorderThickness="1" Padding="6" FontSize="12.5" ScrollViewer.HorizontalScrollBarVisibility="Disabled"/>
    <Grid Grid.Row="3" Margin="0,12,0,0">
      <WrapPanel Orientation="Horizontal" HorizontalAlignment="Left">
        <Button x:Name="MemRefreshBtn" Style="{StaticResource FfMemBtn}" Content="Odswiez teraz (0 API)"/>
        <Button x:Name="MemDeleteBtn" Style="{StaticResource FfMemBtn}" Content="Usun zaznaczona" IsEnabled="False"/>
        <Button x:Name="MemResetBtn" Style="{StaticResource FfMemBtn}" Content="Resetuj RAM"/>
        <Button x:Name="MemWrapUpBtn" Style="{StaticResource FfMemPrimaryBtn}" Content="Podsumuj spotkanie"/>
      </WrapPanel>
      <Button x:Name="MemCloseBtn" Style="{StaticResource FfMemBtn}" Content="Zamknij" HorizontalAlignment="Right" Margin="0"/>
    </Grid>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_MEM_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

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
    Set-FfWpfBtnIconText -Button $refreshBtn -IconName 'refresh' -Text ('Od' + [char]0x015B + 'wie' + [char]0x017C + ' teraz (0 API)') -IconHex '#C4B5FD' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $deleteBtn -IconName 'close' -Text ('Usu' + [char]0x0144 + ' zaznaczon' + [char]0x0105) -IconHex '#FCA5A5' -IconSize 11
    Set-FfWpfBtnIconText -Button $resetBtn -IconName 'undo' -Text 'Resetuj RAM' -IconHex '#C4B5FD' -IconSize 11
    Set-FfWpfBtnIconText -Button $wrapBtn -IconName 'book' -Text 'Podsumuj spotkanie' -IconHex '#FFFFFF' -IconSize 11.5
    Set-FfWpfBtnIconText -Button $closeBtn -IconName 'close' -Text 'Zamknij' -IconHex '#C8CCE6' -IconSize 11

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
        Background="#111327"
        Foreground="#F4F5FA"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfCbBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F4F5FA"/>
      <Setter Property="Background" Value="#252745"/>
      <Setter Property="BorderBrush" Value="#464972"/>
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
                <Setter TargetName="bd" Property="Background" Value="#363965"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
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
      <Setter Property="Background" Value="#6D4AD8"/>
      <Setter Property="BorderBrush" Value="#9B7BFF"/>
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
      <TextBlock x:Name="CbHeader" Text="Przetworz tekst poza spotkaniem" Foreground="#F4F5FA" FontSize="15.5" FontWeight="SemiBold"/>
      <TextBlock x:Name="CbSourceInfo" Text="" Foreground="#A2A7C8" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <TextBox x:Name="CbTextBox" Grid.Row="1" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Background="#14162B" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#393D6B" BorderThickness="1" Padding="10,8" FontSize="12.5" Margin="0,0,0,12"/>
    <StackPanel Grid.Row="2" Margin="0,0,0,10">
      <TextBlock x:Name="CbCmdHdr" Text="Wybierz akcje 1 kliknieciem:" Foreground="#C4B5FD" FontSize="11.5" FontWeight="SemiBold" Margin="0,0,0,6"/>
      <WrapPanel x:Name="CbCommandButtons" Orientation="Horizontal"/>
      <Grid Margin="0,4,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <TextBox x:Name="CbAdHocBox" Grid.Column="0" Background="#17192D" Foreground="#F4F5FA" CaretBrush="#A88BFF" BorderBrush="#464972" BorderThickness="1" Padding="8,6" Margin="0,0,8,0"/>
        <CheckBox x:Name="CbNotionChk" Grid.Column="1" Content="+ Notion" Foreground="#DFD6FF" VerticalAlignment="Center" Margin="0,0,8,0"/>
        <Button x:Name="CbSendAdHocBtn" Grid.Column="2" Style="{StaticResource FfCbPrimaryBtn}" Content="Wyslij wlasne" Margin="0"/>
      </Grid>
    </StackPanel>
    <Button x:Name="CbCancelBtn" Grid.Row="3" Style="{StaticResource FfCbBtn}" Content="Anuluj" HorizontalAlignment="Right" Margin="0"/>
  </Grid>
</Window>
'@
    $xaml = $xaml.Replace('__FF_CB_STYLES__', (Get-FfWpfDarkControlStylesXaml))
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win
    Set-FfWpfDialogOwner -Window $win -Owner $OwnerForm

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
    Set-FfWpfBtnIconText -Button $cancelBtn -IconName 'close' -Text 'Anuluj' -IconHex '#C8CCE6' -IconSize 11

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
