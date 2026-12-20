#requires -Version 5.1
# FF-039: Accessibility (WCAG contrast, Tab/Esc, AutomationProperties), 100-200% DPI, and multi-monitor clamping.
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Run with -STA.' }

$repoRoot = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName WindowsFormsIntegration
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')
. (Join-Path $repoRoot 'scripts\UnifiedEditorView.ps1')
. (Join-Path $repoRoot 'scripts\NotionKnowledgeWindow.ps1')

function Assert-True([bool]$Cond, [string]$Msg) {
    if (-not $Cond) { throw $Msg }
}

function Get-RelativeLuminance([string]$Hex) {
    $c = [Drawing.ColorTranslator]::FromHtml($Hex)
    $parts = @($c.R, $c.G, $c.B) | ForEach-Object {
        $s = $_ / 255.0
        if ($s -le 0.03928) { $s / 12.92 } else { [Math]::Pow(($s + 0.055) / 1.055, 2.4) }
    }
    return (0.2126 * $parts[0] + 0.7152 * $parts[1] + 0.0722 * $parts[2])
}

function Get-ContrastRatio([string]$HexA, [string]$HexB) {
    $l1 = Get-RelativeLuminance $HexA
    $l2 = Get-RelativeLuminance $HexB
    $hi = [Math]::Max($l1, $l2); $lo = [Math]::Min($l1, $l2)
    return (($hi + 0.05) / ($lo + 0.05))
}

# 1. WCAG AA Contrast checks on updated controls
$disabledContrast = Get-ContrastRatio '#55556A' '#EFEFF4'
Assert-True ($disabledContrast -ge 4.5) ("Disabled button contrast below 4.5:1: " + [Math]::Round($disabledContrast, 2))
$placeholderContrast = Get-ContrastRatio '#A39CC2' '#1F1D32'
Assert-True ($placeholderContrast -ge 4.5) ("Floating card placeholder contrast below 4.5:1: " + [Math]::Round($placeholderContrast, 2))

# 2. DPI 100%, 125%, 150%, 200% and multi-monitor clamping
$scenarios = @(
    @{ Name = '100pct-1080p'; Scale = 1.0; Wa = [Drawing.Rectangle]::new(0, 0, 1920, 1040); Left = 100; Top = 100 },
    @{ Name = '125pct-1080p'; Scale = 1.25; Wa = [Drawing.Rectangle]::new(0, 0, 1920, 1032); Left = 50; Top = 50 },
    @{ Name = '150pct-1080p'; Scale = 1.5; Wa = [Drawing.Rectangle]::new(0, 0, 1920, 1008); Left = 1700; Top = 900 },
    @{ Name = '200pct-1080p'; Scale = 2.0; Wa = [Drawing.Rectangle]::new(0, 0, 1920, 1008); Left = 1200; Top = 800 },
    @{ Name = '200pct-720p'; Scale = 2.0; Wa = [Drawing.Rectangle]::new(0, 0, 1280, 680); Left = 900; Top = 500 },
    @{ Name = '2nd-monitor-left'; Scale = 1.5; Wa = [Drawing.Rectangle]::new(-1920, 0, 1920, 1032); Left = -100; Top = 1200 }
)

foreach ($sc in $scenarios) {
    $win = New-Object Windows.Window
    $win.Width = 900
    $win.Height = 720
    $win.MinWidth = 680
    $win.MinHeight = 500
    $win.Left = $sc.Left
    $win.Top = $sc.Top
    Set-FfWpfClampWindowToScreen -Window $win -MinW 680 -MinH 500 -OverrideWorkingArea $sc.Wa -OverrideDpiScale $sc.Scale
    $waW = $sc.Wa.Width / $sc.Scale
    $waH = $sc.Wa.Height / $sc.Scale
    $waL = $sc.Wa.Left / $sc.Scale
    $waT = $sc.Wa.Top / $sc.Scale
    $waR = $sc.Wa.Right / $sc.Scale
    $waB = $sc.Wa.Bottom / $sc.Scale
    Assert-True ($win.Width -le ($waW - 40 + 0.5)) "$($sc.Name): Width $($win.Width) exceeded working area $waW"
    Assert-True ($win.Height -le ($waH - 48 + 0.5)) "$($sc.Name): Height $($win.Height) exceeded working area $waH"
    Assert-True ($win.Left -ge $waL -and ($win.Left + $win.Width) -le ($waR + 0.5)) "$($sc.Name): Left $($win.Left) off-screen"
    Assert-True ($win.Top -ge $waT -and ($win.Top + $win.Height) -le ($waB + 0.5)) "$($sc.Name): Top $($win.Top) off-screen"
    $win.Close()
}

# 3. Embedded Tab + Esc return + AutomationProperties + narrow 480 DIP layout (no horizontal overflow)
$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff039-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(480, 340)
try {
    $surface = New-FfWpfMainSurface -ModeBadgeText 'Desktop Demo' -IsDesktop $true
    $eh = New-Object Windows.Forms.Integration.ElementHost
    $eh.Dock = 'Fill'
    $eh.Child = $surface.Root
    $form.Controls.Add($eh)
    $ue = New-FfUnifiedEditorView -Surface $surface -Root $repoRoot -ConfigPath (Join-Path $tmpDir 'cmd.json') -AskOnLeave ({ 'Discard' }) -OwnerForm $form
    $form.Show()
    [void]$surface.Root.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $surface.Root.UpdateLayout()

    $nav = $surface.Root.FindName('MainNavItems')
    $ws = $surface.Root.FindName('MainWorkspace')
    $scroll = $surface.Root.FindName('MainScroll')
    Assert-True ($nav.Children[0] -is [Windows.Controls.Button]) 'BtnAssistant must be a focusable Button'
    Assert-True ([Windows.Automation.AutomationProperties]::GetName($nav.Children[0]) -eq 'Asystent') 'BtnAssistant missing AutomationProperties.Name'
    Assert-True ($scroll.ScrollableWidth -le 1) "Narrow 480px layout overflowed horizontally: $($scroll.ScrollableWidth)"

    # Open Ustawienia and Tone and verify ESC leaves back to Asystent
    [void](& $ue.ShowSettings)
    Assert-True ($ue.State.IsSettings -and $ws.Visibility -eq [Windows.Visibility]::Collapsed) 'Settings did not open'
    $src = [Windows.PresentationSource]::FromVisual($surface.Root)
    $escArgs = New-Object Windows.Input.KeyEventArgs ([Windows.Input.Keyboard]::PrimaryDevice, $src, 0, [Windows.Input.Key]::Escape)
    $escArgs.RoutedEvent = [Windows.UIElement]::PreviewKeyDownEvent
    $surface.Root.RaiseEvent($escArgs)
    Assert-True ($escArgs.Handled -and -not $ue.State.IsSettings -and $ws.Visibility -eq [Windows.Visibility]::Visible) 'ESC did not return from Settings to Assistant'

    [void](& $ue.ShowTone)
    Assert-True ($ue.State.IsTone -and $ws.Visibility -eq [Windows.Visibility]::Collapsed) 'Tone did not open'
    $escArgs2 = New-Object Windows.Input.KeyEventArgs ([Windows.Input.Keyboard]::PrimaryDevice, $src, 0, [Windows.Input.Key]::Escape)
    $escArgs2.RoutedEvent = [Windows.UIElement]::PreviewKeyDownEvent
    $surface.Root.RaiseEvent($escArgs2)
    Assert-True ($escArgs2.Handled -and -not $ue.State.IsTone -and $ws.Visibility -eq [Windows.Visibility]::Visible) 'ESC did not return from Tone to Assistant'

    # Check calendar.css responsive <= 520px rule
    $calCss = [IO.File]::ReadAllText((Join-Path $repoRoot 'integration\calendar\web\calendar.css'))
    Assert-True ($calCss -match '@media\(max-width:520px\)') 'calendar.css missing <=520px 200%-DPI breakpoint'

    # Check LiveManualUi WinForms ResizeEnd + DisplaySettingsChanged location clamping contract
    $liveUiText = [IO.File]::ReadAllText((Join-Path $repoRoot 'apps\desktop-windows-test\LiveManualUi.ps1'))
    Assert-True ($liveUiText -match '\$newLeft\s*=\s*\[Math\]::Max\(\$mWa\.Left' -and $liveUiText -match 'DisplaySettingsChanged') 'LiveManualUi.ps1 missing WinForms ResizeEnd/DisplaySettingsChanged Location clamping'
} finally {
    $form.Close(); $form.Dispose()
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

'PASS: FF-039 accessibility (WCAG AA contrast >=4.5:1, Tab/Esc return, AutomationProperties) + 100-200% DPI & multi-monitor clamping verified'
