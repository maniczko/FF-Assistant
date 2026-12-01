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
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    public static void ApplyNoActivateStyle(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return;
        if (IntPtr.Size == 8) {
            long ex = GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64();
            SetWindowLongPtr64(hWnd, GWL_EXSTYLE, new IntPtr(ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW));
        } else {
            int ex = GetWindowLong32(hWnd, GWL_EXSTYLE);
            SetWindowLong32(hWnd, GWL_EXSTYLE, ex | (int)WS_EX_NOACTIVATE | (int)WS_EX_TOOLWINDOW);
        }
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

function global:ConvertFrom-FfInlineMarkdown {
    param([string]$Text)
    $parts = [Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrEmpty($Text)) { return $parts }
    $regex = [regex]'(\*\*[^*]+\*\*|`[^`]+`|\*[^*\r\n]+\*)'
    $pos = 0
    foreach ($m in $regex.Matches($Text)) {
        if ($m.Index -gt $pos) {
            [void]$parts.Add(@{ text = $Text.Substring($pos, $m.Index - $pos); bold = $false; italic = $false; code = $false })
        }
        $tok = $m.Value
        if ($tok.StartsWith('**') -and $tok.EndsWith('**') -and $tok.Length -gt 4) {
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
        if ($trimmed -match '^\|(?:\s*:?-{2,}:?\s*\|)+\s*$') {
            continue
        }
        if ($trimmed -match '^\|(.+)\|\s*$') {
            $cells = @($trimmed.Trim('|').Split('|') | ForEach-Object { ($_.Trim() -replace '\*\*([^*]+)\*\*', '$1' -replace '`([^`]+)`', '$1' -replace '\*([^*\r\n]+)\*', '$1') })
            [void]$out.Add(($cells -join ' | '))
            continue
        }
        $clean = $trimmed -replace '^#{1,3}\s+', ''
        $clean = $clean -replace '^>\s*', ''
        if ($clean -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $clean = ([string][char]0x2022) + ' ' + $Matches[1]
        }
        $clean = $clean -replace '\*\*([^*]+)\*\*', '$1'
        $clean = $clean -replace '`([^`]+)`', '$1'
        $clean = $clean -replace '\*([^*\r\n]+)\*', '$1'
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
    $whiteBrush = New-FfWpfBrush '#F4F5FA'
    $baseFontSize = if ($FullDocument) { 14 } else { 13 }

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
        $tb.LineHeight = 19.5
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [void]$Panel.Children.Add($tb)
        return
    }

    if (-not $FullDocument -and $Text.Length -le 320 -and
        $Text.IndexOfAny([char[]]@("`r", "`n", '*', '`', '|', '#', '>')) -lt 0 -and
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
        $tb.LineHeight = 19.5
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [void]$Panel.Children.Add($tb)
        return
    }

    $Panel.Children.Clear()
    $headingBrush = New-FfWpfBrush '#D4C4FF'
    $h1Brush = New-FfWpfBrush '#EDE9FE'
    $bulletBrush = New-FfWpfBrush '#9F7AEA'
    $quoteBg = New-FfWpfBrush '#221E36'
    $quoteBorder = New-FfWpfBrush '#8F6EFF'
    $codeBg = New-FfWpfBrush '#111327'
    $codeBorder = New-FfWpfBrush '#3A3358'
    $codeFg = New-FfWpfBrush '#C4B5FD'
    $tblHeaderBg = New-FfWpfBrush '#252336'
    $tblRowAltBg = New-FfWpfBrush '#191B33'
    $tblBorder = New-FfWpfBrush '#363858'
    $lines = ($Text -replace "\r\n", "`n") -split "`n"
    $i = 0
    while ($i -lt $lines.Count) {
        $rawLine = $lines[$i]
        $line = $rawLine.TrimEnd()
        $trimmed = $line.TrimStart()

        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            $spacer = New-Object System.Windows.Controls.Border
            $spacer.Height = if ($FullDocument) { 8 } else { 6 }
            [void]$Panel.Children.Add($spacer)
            $i++
            continue
        }

        if ($trimmed -match '^```') {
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
            $cb.CornerRadius = New-Object System.Windows.CornerRadius(6)
            $cb.Padding = New-Object System.Windows.Thickness(10, 8, 10, 8)
            $cb.Margin = New-Object System.Windows.Thickness(0, 4, 0, 8)
            $ctb = New-Object System.Windows.Controls.TextBlock
            $ctb.Text = ($codeLines -join [Environment]::NewLine)
            $ctb.FontFamily = Get-FfWpfConsolasFont
            $ctb.FontSize = $baseFontSize - 1
            $ctb.Foreground = $codeFg
            $ctb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $cb.Child = $ctb
            [void]$Panel.Children.Add($cb)
            continue
        }

        if ($trimmed.StartsWith('|') -and $trimmed.EndsWith('|')) {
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
                $tBorder.CornerRadius = New-Object System.Windows.CornerRadius(6)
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
                        $cellBorder.Padding = New-Object System.Windows.Thickness(8, 5, 8, 5)
                        if ($rIdx -eq 0) { $cellBorder.Background = $tblHeaderBg }
                        elseif ($rIdx % 2 -eq 0) { $cellBorder.Background = $tblRowAltBg }
                        $cellText = New-Object System.Windows.Controls.TextBlock
                        $cellText.TextWrapping = [System.Windows.TextWrapping]::Wrap
                        $cellText.FontSize = $baseFontSize - 1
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
            }
            continue
        }

        if ($trimmed -match '^(#{1,3})\s+(.+)$') {
            $lvl = $Matches[1].Length
            $tb = New-Object System.Windows.Controls.TextBlock
            $tb.Text = $Matches[2]
            $tb.Foreground = if ($lvl -eq 1) { $h1Brush } else { $headingBrush }
            $tb.FontSize = if ($FullDocument) { if ($lvl -eq 1) { 17 } elseif ($lvl -eq 2) { 15 } else { 13.5 } } else { 13 }
            $tb.FontWeight = [System.Windows.FontWeights]::SemiBold
            $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            $tb.Margin = New-Object System.Windows.Thickness(0, $(if ($FullDocument) { 8 } else { 4 }), 0, 4)
            [void]$Panel.Children.Add($tb)
            $i++
            continue
        }

        if ($trimmed -match '^>\s*(.+)$') {
            $qb = New-Object System.Windows.Controls.Border
            $qb.Background = $quoteBg
            $qb.BorderBrush = $quoteBorder
            $qb.BorderThickness = New-Object System.Windows.Thickness(3, 0, 0, 0)
            $qb.CornerRadius = New-Object System.Windows.CornerRadius(0, 6, 6, 0)
            $qb.Padding = New-Object System.Windows.Thickness(10, 6, 10, 6)
            $qb.Margin = New-Object System.Windows.Thickness(0, 3, 0, 6)
            $qtb = New-Object System.Windows.Controls.TextBlock
            $qtb.Foreground = $whiteBrush
            $qtb.FontSize = $baseFontSize
            $qtb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            Add-FfInlineRuns -TextBlock $qtb -Content $Matches[1] -CodeFgBrush $codeFg
            $qb.Child = $qtb
            [void]$Panel.Children.Add($qb)
            $i++
            continue
        }

        $isBullet = $false
        $bulletGlyph = [string][char]0x2022
        $content = $trimmed
        if ($trimmed -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $isBullet = $true
            $content = $Matches[1]
        } elseif ($trimmed -match '^(\d+[\.\)])\s+(.+)$') {
            $isBullet = $true
            $bulletGlyph = $Matches[1]
            $content = $Matches[2]
        }
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = if ($FullDocument) { 21 } else { 19.5 }
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        Add-FfInlineRuns -TextBlock $tb -Content $content -CodeFgBrush $codeFg
        if ($isBullet) {
            $grid = New-Object System.Windows.Controls.Grid
            $grid.Margin = New-Object System.Windows.Thickness(0, 1, 0, 4)
            $c1 = New-Object System.Windows.Controls.ColumnDefinition
            $c1.Width = [System.Windows.GridLength]::Auto
            $c2 = New-Object System.Windows.Controls.ColumnDefinition
            $c2.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
            [void]$grid.ColumnDefinitions.Add($c1)
            [void]$grid.ColumnDefinitions.Add($c2)
            $dot = New-Object System.Windows.Controls.TextBlock
            $dot.Text = $bulletGlyph
            $dot.Foreground = $bulletBrush
            $dot.FontSize = $baseFontSize
            $dot.FontWeight = [System.Windows.FontWeights]::Bold
            $dot.Margin = New-Object System.Windows.Thickness(2, 0, 8, 0)
            [System.Windows.Controls.Grid]::SetColumn($dot, 0)
            [System.Windows.Controls.Grid]::SetColumn($tb, 1)
            [void]$grid.Children.Add($dot)
            [void]$grid.Children.Add($tb)
            [void]$Panel.Children.Add($grid)
        } else {
            $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
            [void]$Panel.Children.Add($tb)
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
        [scriptblock]$OnFreshCapture
    )
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant"
        Width="468"
        SizeToContent="Height"
        MaxHeight="540"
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
  </Window.Resources>
  <Border x:Name="CardRoot" Margin="12" CornerRadius="16" BorderThickness="1" BorderBrush="#489373FF">
    <Border.Background>
      <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
        <GradientStop Color="#F4191726" Offset="0"/>
        <GradientStop Color="#F012111C" Offset="1"/>
      </LinearGradientBrush>
    </Border.Background>
    <Border.Effect>
      <DropShadowEffect BlurRadius="22" ShadowDepth="6" Opacity="0.58" Color="#000000"/>
    </Border.Effect>
    <Grid Margin="16,13,16,13">
      <Grid.RowDefinitions>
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
        <Border Grid.Column="0" Width="22" Height="22" CornerRadius="7" Margin="0,0,9,0" VerticalAlignment="Center">
          <Border.Background>
            <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
              <GradientStop Color="#A855F7" Offset="0"/>
              <GradientStop Color="#6D28D9" Offset="1"/>
            </LinearGradientBrush>
          </Border.Background>
          <TextBlock Text="F" Foreground="White" FontWeight="Bold" FontSize="12" HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <StackPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <TextBlock x:Name="TitleText" Text="FF Assistant" Foreground="#EDE7FF" FontWeight="SemiBold" FontSize="13" VerticalAlignment="Center"/>
          <Border x:Name="CopiedBadge" Visibility="Collapsed" Margin="8,0,0,0" Padding="7,2" CornerRadius="9" Background="#2522C55E" BorderBrush="#6622C55E" BorderThickness="1" VerticalAlignment="Center">
            <TextBlock x:Name="CopiedBadgeText" Text="Skopiowano" Foreground="#86EFAC" FontSize="10.5" FontWeight="SemiBold"/>
          </Border>
        </StackPanel>
        <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
          <Button x:Name="PinBtn" Style="{StaticResource FfIconBtn}" Content="Przypnij" Margin="0,0,2,0"/>
          <Button x:Name="CloseBtn" Style="{StaticResource FfIconBtn}" Content="X" FontWeight="Bold"/>
        </StackPanel>
      </Grid>
      <!-- Subtle divider -->
      <Border Grid.Row="1" Height="1" Background="#24FFFFFF" Margin="0,0,0,10"/>
      <!-- Formatted scrollable response body -->
      <ScrollViewer x:Name="BodyScroll" Grid.Row="2" MaxHeight="310" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Margin="0,0,0,8">
        <StackPanel x:Name="BodyPanel"/>
      </ScrollViewer>
      <!-- Notion Source Attribution Strip -->
      <WrapPanel x:Name="NotionSourcesPanel" Grid.Row="3" Margin="0,0,0,4" Visibility="Collapsed"/>
      <!-- Quick command pills (re-run on same context) -->
      <WrapPanel x:Name="CommandPills" Grid.Row="4" Margin="0,2,0,4" Visibility="Collapsed"/>
      <!-- Footer -->
      <StackPanel Grid.Row="5">
        <Button x:Name="FreshBtn" Style="{StaticResource FfActionBtn}" Content="Pobierz aktualny fragment" HorizontalAlignment="Left" Visibility="Collapsed"/>
        <Grid Margin="0,4,0,0">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="*"/>
          </Grid.ColumnDefinitions>
          <StackPanel Grid.Column="0" Orientation="Horizontal">
            <Button x:Name="CopyBtn" Style="{StaticResource FfActionBtn}" Background="#6D4AD8" BorderBrush="#9B7BFF" Content="Kopiuj"/>
            <Button x:Name="FullBtn" Style="{StaticResource FfActionBtn}" Content="Pelny widok"/>
          </StackPanel>
          <TextBlock x:Name="SourceText" Grid.Column="1" Text="" Foreground="#9E97B5" FontSize="10.5" HorizontalAlignment="Right" VerticalAlignment="Center" TextTrimming="CharacterEllipsis"/>
        </Grid>
      </StackPanel>
    </Grid>
  </Border>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}

    $cardRoot = $win.FindName('CardRoot')
    $headerDrag = $win.FindName('HeaderDrag')
    $titleText = $win.FindName('TitleText')
    $copiedBadge = $win.FindName('CopiedBadge')
    $copiedBadgeText = $win.FindName('CopiedBadgeText')
    $pinBtn = $win.FindName('PinBtn')
    $closeBtn = $win.FindName('CloseBtn')
    $bodyScroll = $win.FindName('BodyScroll')
    $bodyPanel = $win.FindName('BodyPanel')
    $notionSourcesPanel = $win.FindName('NotionSourcesPanel')
    $commandPills = $win.FindName('CommandPills')
    $copyBtn = $win.FindName('CopyBtn')
    $fullBtn = $win.FindName('FullBtn')
    $sourceText = $win.FindName('SourceText')
    $freshBtn = $win.FindName('FreshBtn')
    if ($Desktop -and $OnFreshCapture) {
        $freshBtn.Visibility = [System.Windows.Visibility]::Visible
        $freshBtn.Add_Click({ & $OnFreshCapture }.GetNewClosure())
    }

    # Polish labels via ASCII code points (keeps source strictly ASCII for PS 5.1).
    $txtFull = 'Pe' + [char]0x0142 + 'ny wynik'
    $txtPin = 'Przypnij'
    $txtUnpin = 'Odepnij'
    $txtCopied = 'Skopiowano ' + [char]0x2713
    $fullBtn.Content = $txtFull
    $copiedBadgeText.Text = $txtCopied
    $closeBtn.Content = [string][char]0x2715

    $pos = Get-FfWpfSavedPosition -Desktop:$Desktop -Width 468 -Height 220
    $win.Left = $pos.x
    $win.Top = $pos.y
    if ($pos.screenWaHeight -gt 100) {
        $win.MaxHeight = [Math]::Max(260, [Math]::Min(540, ($pos.screenWaHeight - 48)))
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
        AutoHideSeconds = $AutoHideSeconds
        Timer = $null
        Commands = @()
        ActiveCommandId = ''
        PillButtons = @()
        PillSignature = ''
        LastPillActiveId = ''
        LastPillAllowClick = $null
        Desktop = [bool]$Desktop
        OnSwitchCommand = $OnSwitchCommand
        Controls = @{
            Title = $titleText
            BodyPanel = $bodyPanel
            BodyScroll = $bodyScroll
            CopiedBadge = $copiedBadge
            CopyBtn = $copyBtn
            FullBtn = $fullBtn
            PinBtn = $pinBtn
            CloseBtn = $closeBtn
            SourceText = $sourceText
            FreshBtn = $freshBtn
            CommandPills = $commandPills
            NotionSourcesPanel = $notionSourcesPanel
        }
    }

    $win.Add_SourceInitialized({
        $helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
        $ctx.Handle = $helper.Handle
        [FfWpfPopupWin32]::ApplyNoActivateStyle($ctx.Handle)
    }.GetNewClosure())

    $timer = New-Object System.Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds([Math]::Max(3, $AutoHideSeconds))
    $ctx.Timer = $timer

    $dismissImpl = {
        $timer.Stop()
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_HIDE)
        } elseif ($win.IsVisible) {
            $win.Hide()
        }
    }.GetNewClosure()

    $restartTimer = {
        $timer.Stop()
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy -and $ctx.AutoHideSeconds -gt 0) {
            $timer.Interval = [TimeSpan]::FromSeconds($ctx.AutoHideSeconds)
            $timer.Start()
        }
    }.GetNewClosure()

    $timer.Add_Tick({
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy) {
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
            & $dismissImpl
            if ($OnClose) { & $OnClose }
            $_.Handled = $true
        }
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

    $togglePin = {
        $ctx.Pinned = -not $ctx.Pinned
        $win.Topmost = $true
        $pinBtn.Content = if ($ctx.Pinned) { $txtUnpin } else { $txtPin }
        $pinBtn.Foreground = if ($ctx.Pinned) {
            New-FfWpfBrush '#C4B5FD'
        } else {
            New-FfWpfBrush '#B5AECB'
        }
        if ($ctx.Pinned) { $timer.Stop() } else { & $restartTimer }
    }.GetNewClosure()

    $pinBtn.Add_Click($togglePin)

    $closeBtn.Add_Click({
        & $dismissImpl
        if ($OnClose) { & $OnClose }
    }.GetNewClosure())

    $pillClickHandler = {
        param($sender, $e)
        $null = $e
        if ($ctx.OnSwitchCommand) { & $ctx.OnSwitchCommand ([string]$sender.Tag) }
    }.GetNewClosure()

    $pillActiveBg = New-FfWpfBrush '#4C388C'
    $pillActiveBorder = New-FfWpfBrush '#9F7AEA'
    $pillActiveFg = [System.Windows.Media.Brushes]::White
    $pillStyle = $win.FindResource('FfPillBtn')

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
                [object[]]$NotionConflicts = @()
            )
            $ctx.IsBusy = $Busy
            $ctx.PlainText = $Body
            $titleText.Text = $Title
            $sourceText.Text = $Source
            $sourceText.ToolTip = $Source
            $freshBtn.IsEnabled = -not $Busy
            $copyBtn.IsEnabled = $CanCopy
            $fullBtn.IsEnabled = ($CanCopy -or $CanFull)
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
                    $sb.Style = $pillStyle
                    $stitle = [string]$ns.title
                    if ($stitle.Length -gt 24) { $stitle = $stitle.Substring(0, 23) + [char]0x2026 }
                    $sb.Content = ('[N' + $srcIdx + '] ' + $stitle)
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
                    $warnBd.CornerRadius = New-Object System.Windows.CornerRadius(10)
                    $warnBd.Padding = New-Object System.Windows.Thickness(8, 3, 8, 3)
                    $warnBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 6)
                    $wt = New-Object System.Windows.Controls.TextBlock
                    $wt.Text = ('Konflikt (' + $ncArr.Count + ')')
                    $wt.Foreground = New-FfWpfBrush '#FBD38D'
                    $wt.FontSize = 11
                    $warnBd.Child = $wt
                    [void]$notionSourcesPanel.Children.Add($warnBd)
                }
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Visible
            } else {
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Collapsed
            }
            $bodyScroll.ScrollToTop()
            if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
            & $rebuildPills $ctx.Commands $ctx.ActiveCommandId ($AllowSwitch -and (-not $Busy))
            if ($Busy) { $timer.Stop() }
        }.GetNewClosure()
        SetStream = {
            param(
                [string]$Title = 'FF Assistant',
                [string]$Body = '',
                [string]$Source = '',
                [string]$ActiveCommandId = ''
            )
            $ctx.IsBusy = $true
            $ctx.PlainText = $Body
            $freshBtn.IsEnabled = $false
            if ($titleText.Text -cne $Title) { $titleText.Text = $Title }
            if ($sourceText.Text -cne $Source) { $sourceText.Text = $Source }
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
        }.GetNewClosure()
        TogglePin = $togglePin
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
        [scriptblock]$OnOpenNotionUrl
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
      <Border x:Name="FullPreviewBorder" Background="#1C1D39" BorderBrush="#32345B" BorderThickness="1" CornerRadius="10" Padding="16">
        <ScrollViewer x:Name="FullPreviewScroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="FullBodyPanel"/>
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
      </StackPanel>
      <Button x:Name="FullCloseBtn" Style="{StaticResource FfFullBtn}" HorizontalAlignment="Right" Margin="0" Content="Zamknij"/>
    </Grid>
  </Grid>
</Window>
'@
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}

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
            $cfTb.Text = ('Uwaga — sprzeczno' + [char]0x015B + 'ci: ' + ($cfParts -join '; '))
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
            $sBtn.Content = ('[N' + $idxN + '] ' + [string]$ns.title + ' (' + [string]$ns.meetingDate + ', ' + [string]$ns.evidenceKind + ')')
            $sBtn.Tag = [string]$ns.url
            $sBtn.Padding = New-Object System.Windows.Thickness(8, 3, 8, 3)
            $sBtn.Margin = New-Object System.Windows.Thickness(0, 0, 8, 2)
            $sBtn.Background = New-FfWpfBrush '#252745'
            $sBtn.Foreground = New-FfWpfBrush '#E2E4F5'
            $sBtn.BorderBrush = New-FfWpfBrush '#6D4AD8'
            $sBtn.BorderThickness = New-Object System.Windows.Thickness(1)
            $sBtn.FontSize = 11.5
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
            $editToggleBtn.Content = 'Podgl' + [char]0x0105 + 'd'
            [void]$editBox.Focus()
            $editBox.CaretIndex = $editBox.Text.Length
        } else {
            & $syncEdited
            $editBox.Visibility = [System.Windows.Visibility]::Collapsed
            $previewBorder.Visibility = [System.Windows.Visibility]::Visible
            $editToggleBtn.Content = 'Edytuj'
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
    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}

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
    $copyRewriteBtn.Content = 'Kopiuj redakcj' + [char]0x0119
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
        [scriptblock]$OnExport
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
  </Grid.Resources>

  <Grid Margin="22,16,22,16">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Header -->
    <StackPanel Grid.Row="0" Margin="0,0,0,12">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center" Margin="0,0,12,0">
          <Border Width="36" Height="36" CornerRadius="10" Margin="0,0,11,0">
            <Border.Background>
              <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                <GradientStop Color="#9B7BFF" Offset="0"/>
                <GradientStop Color="#6843E6" Offset="1"/>
              </LinearGradientBrush>
            </Border.Background>
            <TextBlock Text="F" Foreground="#FFFFFF" FontSize="19" FontWeight="Bold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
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
      <WrapPanel Orientation="Horizontal" Margin="0,10,0,0">
        <Button x:Name="BtnCommands" Style="{StaticResource FfSecondaryBtn}" Content="Polecenia" Padding="11,5" FontSize="12" Margin="0,0,8,0"/>
        <Button x:Name="BtnApiKey" Style="{StaticResource FfSecondaryBtn}" Padding="11,5" FontSize="12" Margin="0,0,8,0">
          <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
            <Ellipse x:Name="ApiKeyDot" Width="7" Height="7" Fill="#FBBF24" Margin="0,0,6,0" VerticalAlignment="Center"/>
            <TextBlock Text="Klucz API" VerticalAlignment="Center"/>
          </StackPanel>
        </Button>
        <Button x:Name="BtnEmotion" Style="{StaticResource FfSecondaryBtn}" Content="Ton (opt-in)" Padding="11,5" FontSize="12" Margin="0,0,8,0"/>
        <Button x:Name="BtnKnowledge" Style="{StaticResource FfSecondaryBtn}" Content="Wiedza (Notion)" Padding="11,5" FontSize="12"/>
      </WrapPanel>
    </StackPanel>

    <!-- Command & Trigger Dock -->
    <Border Grid.Row="1" Background="#17192D" BorderBrush="#2A2D4D" BorderThickness="1" CornerRadius="14" Padding="16,14" Margin="0,0,0,14">
      <Grid>
        <Grid.RowDefinitions>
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
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="*"/>
          </Grid.ColumnDefinitions>
          <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center">
            <Button x:Name="BtnHint" Style="{StaticResource FfPrimaryBtn}" Content="Podpowiedz" Margin="0,0,8,0" IsEnabled="False"/>
            <Button x:Name="BtnAdHoc" Style="{StaticResource FfSecondaryBtn}" Content="Wlasne polecenie" Margin="0,0,8,0" IsEnabled="False"/>
            <Button x:Name="BtnAutoQuestions" Style="{StaticResource FfSecondaryBtn}" Content="Auto pytania: wyl." Margin="0,0,8,0" IsEnabled="False"/>
            <Button x:Name="BtnCancel" Style="{StaticResource FfSecondaryBtn}" Content="Anuluj" IsEnabled="False"/>
          </StackPanel>
          <TextBlock Grid.Column="1" x:Name="ActiveCmdHint" Text="" Foreground="#9FA4C6" FontSize="12" HorizontalAlignment="Right" VerticalAlignment="Center" TextTrimming="CharacterEllipsis" Margin="14,0,0,0"/>
        </Grid>
        <WrapPanel Grid.Row="3" Orientation="Horizontal" Margin="0,10,0,0" VerticalAlignment="Center">
          <TextBlock Text="Auto pytania co:" Foreground="#C8CCE6" VerticalAlignment="Center" Margin="0,0,8,0"/>
          <ComboBox x:Name="AutoInterval" Width="82" SelectedIndex="1" Margin="0,0,12,0">
            <ComboBoxItem Content="1 min"/><ComboBoxItem Content="2 min"/><ComboBoxItem Content="5 min"/>
          </ComboBox>
          <TextBlock x:Name="AutoSchedule" Text="Automatyczne pytania wylaczone" Foreground="#A2A7C8" VerticalAlignment="Center"/>
        </WrapPanel>
      </Grid>
    </Border>

    <!-- Center Workspace: Ready Overview OR Preview & Slice -->
    <Grid Grid.Row="2">
      <!-- Ready / Shortcut Overview -->
      <Border x:Name="ReadyCard" Background="#16182B" BorderBrush="#262948" BorderThickness="1" CornerRadius="14" Padding="18">
        <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
          <StackPanel>
            <TextBlock x:Name="ReadyHeadline" Text="Gotowy do pracy w tle" Foreground="#F4F5FA" FontSize="15" FontWeight="SemiBold"/>
            <TextBlock x:Name="ReadyDesc" Text="" Foreground="#A2A7C8" FontSize="12.5" TextWrapping="Wrap" Margin="0,6,0,14"/>
            <TextBlock x:Name="ShortcutsHeader" Text="AKTYWNE SKROTY KLAWISZOWE" Foreground="#8F94BA" FontSize="11" FontWeight="Bold" Margin="0,0,0,8"/>
            <WrapPanel x:Name="ShortcutsOverviewPanel" Orientation="Horizontal"/>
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
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="FooterDot" Width="8" Height="8" Fill="#8E6BFF" Margin="0,0,9,0" VerticalAlignment="Center"/>
          <TextBlock x:Name="FooterStatusText" Text="Gotowy." Foreground="#D2D6EE" FontSize="12.5" TextWrapping="Wrap" VerticalAlignment="Center"/>
        </StackPanel>
      </Border>
      <Button Grid.Column="1" x:Name="BtnExport" Style="{StaticResource FfSecondaryBtn}" Content="Eksportuj pomiary" Visibility="Collapsed" VerticalAlignment="Center"/>
    </Grid>
  </Grid>
</Grid>
'@

    $reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
    $root = [Windows.Markup.XamlReader]::Load($reader)

    $modeBadgeTb = $root.FindName('ModeBadgeText')
    $connBadge = $root.FindName('ConnBadge')
    $connDot = $root.FindName('ConnDot')
    $connText = $root.FindName('ConnText')
    $headerSubtitle = $root.FindName('HeaderSubtitle')
    $btnCommands = $root.FindName('BtnCommands')
    $btnApiKey = $root.FindName('BtnApiKey')
    $apiKeyDot = $root.FindName('ApiKeyDot')
    $btnEmotion = $root.FindName('BtnEmotion')
    $btnKnowledge = $root.FindName('BtnKnowledge')
    $btnSession = $root.FindName('BtnSessionToggle')
    $cmdSectionLabel = $root.FindName('CmdSectionLabel')
    $toggleFast = $root.FindName('ToggleFastMode')
    $pillsPanel = $root.FindName('CommandPillsPanel')
    $btnHint = $root.FindName('BtnHint')
    $btnAdHoc = $root.FindName('BtnAdHoc')
    $btnAutoQuestions = $root.FindName('BtnAutoQuestions')
    $autoInterval = $root.FindName('AutoInterval')
    $autoSchedule = $root.FindName('AutoSchedule')
    $btnCancel = $root.FindName('BtnCancel')
    $activeCmdHint = $root.FindName('ActiveCmdHint')
    $readyCard = $root.FindName('ReadyCard')
    $readyHeadline = $root.FindName('ReadyHeadline')
    $readyDesc = $root.FindName('ReadyDesc')
    $shortcutsHeader = $root.FindName('ShortcutsHeader')
    $shortcutsPanel = $root.FindName('ShortcutsOverviewPanel')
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
    $btnExport = $root.FindName('BtnExport')

    # Set crisp Polish Unicode text cleanly from ASCII source
    $modeBadgeTb.Text = $ModeBadgeText
    $headerSubtitle.Text = 'Asystent spotka' + [char]0x0144 + ' na ' + [char]0x017C + 'ywo ' + [char]0x2022 + ' Fireflies Desktop + OpenAI'
    $cmdSectionLabel.Text = 'POLECENIA I SKR' + [char]0x00D3 + 'TY'
    $toggleFast.Content = 'Tryb szybki (1 skr' + [char]0x00F3 + 't ' + [char]0x2192 + ' OpenAI)'
    $toggleFast.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    $btnHint.Content = 'Podpowied' + [char]0x017A
    $btnSession.Content = $StartLabel
    $shortcutsHeader.Text = 'AKTYWNE SKR' + [char]0x00D3 + 'TY KLAWISZOWE'
    $previewHeader.Text = 'Podgl' + [char]0x0105 + 'd pobranej transkrypcji'
    $previewTip.Text = 'Zaznacz tekst, aby wys' + [char]0x0142 + 'a' + [char]0x0107 + ' tylko wycinek'
    $btnSlice.Content = 'Wy' + [char]0x015B + 'lij zaznaczenie'
    $btnRestoreSlice.Content = 'Ca' + [char]0x0142 + 'o' + [char]0x015B + [char]0x0107
    $btnApprove.Content = $ApproveLabel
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
    }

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
    }.GetNewClosure()

    $renderCommands = {
        param([object[]]$CommandDefs, [string]$ActiveId)
        $ctx.Commands = @($CommandDefs)
        if ($ActiveId) { $ctx.ActiveCommandId = $ActiveId }
        $pillsPanel.Children.Clear()
        $shortcutsPanel.Children.Clear()

        $activeTitle = ''
        $activeSc = ''
        $idx = 0
        foreach ($cmd in $ctx.Commands) {
            $cid = [string]$cmd.Id
            $cname = [string]$cmd.Name
            $csc = if ($cmd.PSObject.Properties['Shortcut']) { [string]$cmd.Shortcut } else { '' }
            $isAct = ($cid -ceq $ctx.ActiveCommandId)
            if ($isAct) { $activeTitle = $cname; $activeSc = $csc }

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

            if ($csc) {
                $chip = New-Object System.Windows.Controls.Border
                $chip.Background = New-FfWpfBrush '#1D1F38'
                $chip.BorderBrush = New-FfWpfBrush '#2F3257'
                $chip.BorderThickness = [System.Windows.Thickness]::new(1)
                $chip.CornerRadius = [System.Windows.CornerRadius]::new(10)
                $chip.Padding = [System.Windows.Thickness]::new(12, 8, 12, 8)
                $chip.Margin = [System.Windows.Thickness]::new(0, 0, 10, 10)
                $chipSp = New-Object System.Windows.Controls.StackPanel
                $chipSp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
                $keyBd = New-Object System.Windows.Controls.Border
                $keyBd.Background = New-FfWpfBrush '#2A224F'
                $keyBd.BorderBrush = New-FfWpfBrush '#5B49A8'
                $keyBd.BorderThickness = [System.Windows.Thickness]::new(1)
                $keyBd.CornerRadius = [System.Windows.CornerRadius]::new(6)
                $keyBd.Padding = [System.Windows.Thickness]::new(7, 2, 7, 2)
                $keyBd.Margin = [System.Windows.Thickness]::new(0, 0, 9, 0)
                $keyTb = New-Object System.Windows.Controls.TextBlock
                $keyTb.Text = $csc
                $keyTb.Foreground = New-FfWpfBrush '#D4C4FF'
                $keyTb.FontSize = 11.5
                $keyTb.FontWeight = [System.Windows.FontWeights]::SemiBold
                $keyBd.Child = $keyTb
                $nameTb = New-Object System.Windows.Controls.TextBlock
                $nameTb.Text = $cname
                $nameTb.Foreground = New-FfWpfBrush '#E6E8F7'
                $nameTb.FontSize = 12.5
                $nameTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
                [void]$chipSp.Children.Add($keyBd)
                [void]$chipSp.Children.Add($nameTb)
                $chip.Child = $chipSp
                [void]$shortcutsPanel.Children.Add($chip)
            }
            $idx++
        }

        if ($activeTitle) {
            $activeCmdHint.Text = if ($activeSc) { 'Wybrane: ' + $activeTitle + ' (' + $activeSc + ')' } else { 'Wybrane: ' + $activeTitle }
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
            [string]$ApiKeyMasked = ''
        )
        $ctx.Connected = $Connected
        $ctx.Busy = $CancelEnabled
        $ctx.FastMode = $FastChecked

        $connChanged = ($ctx.LastConnected -ne $Connected)
        $busyChanged = ($ctx.LastBusy -ne $CancelEnabled)
        if ($connChanged -or $busyChanged) {
            if ($Connected) {
                if ($connChanged) {
                    $btnSession.Content = 'Zatrzymaj'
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
                    $btnSession.Content = $ctx.StartLabel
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
    $btnAutoQuestions.Add_Click({
        if ($OnAutoQuestions) {
            $enabled = & $OnAutoQuestions
            $btnAutoQuestions.Content = if ($enabled) { 'Auto pytania: WL.' } else { 'Auto pytania: wyl.' }
        }
    }.GetNewClosure())
    $autoInterval.Add_SelectionChanged({
        if ($OnAutoIntervalChanged -and $autoInterval.SelectedIndex -ge 0) {
            $minutes = @(1,2,5)[$autoInterval.SelectedIndex]
            & $OnAutoIntervalChanged $minutes
        }
    }.GetNewClosure())
    $btnCancel.Add_Click({ if ($OnCancel) { & $OnCancel } }.GetNewClosure())
    $btnCommands.Add_Click({ if ($OnCommands) { & $OnCommands } }.GetNewClosure())
    $btnApiKey.Add_Click({ if ($OnApiKey) { & $OnApiKey } }.GetNewClosure())
    $btnEmotion.Add_Click({ if ($OnEmotion) { & $OnEmotion } }.GetNewClosure())
    $btnKnowledge.Add_Click({ if ($OnKnowledge) { & $OnKnowledge } }.GetNewClosure())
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
            BtnAutoQuestions = $btnAutoQuestions
            AutoInterval = $autoInterval
            AutoSchedule = $autoSchedule
            BtnCancel = $btnCancel
            BtnCommands = $btnCommands
            BtnApiKey = $btnApiKey
            BtnEmotion = $btnEmotion
            BtnKnowledge = $btnKnowledge
            ToggleFast = $toggleFast
            CommandPills = $pillsPanel
            ShortcutsPanel = $shortcutsPanel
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
    }
}
