#requires -Version 5.1
# FF-011 experiment: repaint nudges for the Fireflies pill. ASCII-only source.
# Observed 24.11.2026 (Fireflies Desktop 2.0.9): after FF Assistant opened and closed the panel
# through UI Automation, the collapsed pill stayed grey ("frozen") until the user hovered it
# with the mouse. Hypothesis: the transparent window is not repainted when its state changes
# while the real cursor is elsewhere. None of these nudges moves the real cursor, injects
# system-wide input or activates a window. They are OFF unless FF_CAPTURE_REPAINT (worker)
# or the experiment script selects one. No text is read or written.

if (-not ('FfPaintWin32' -as [type])) {
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class FfPaintWin32 {
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
 [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr h, IntPtr r, IntPtr rgn, uint flags);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
 [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
}
"@
}

$script:FfRepaintModes = @('redraw', 'framechanged', 'resize', 'hover')

# Per-monitor DPI awareness for this thread only, so that UI Automation and Win32 agree on
# physical pixels. Returns the previous context (zero when unsupported).
function Use-FfPhysicalPixels {
    try { return [FfPaintWin32]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) } catch { return [IntPtr]::Zero }
}

function Undo-FfPhysicalPixels {
    param([IntPtr]$Previous)
    if ($Previous -ne [IntPtr]::Zero) { try { [void][FfPaintWin32]::SetThreadDpiAwarenessContext($Previous) } catch { } }
}

function Get-FfWindowHandle {
    param($Window)
    try { return [IntPtr]::new([int]$Window.Current.NativeWindowHandle) } catch { return [IntPtr]::Zero }
}

# Screen point (physical pixels) at the centre of a visible element, e.g. the Notes button while
# the bar is shown. Used only to aim the hover nudge at the pill instead of an empty area.
function Get-FfHoverHint {
    param($Element)
    if ($null -eq $Element) { return $null }
    $previous = Use-FfPhysicalPixels
    try {
        $r = $Element.Current.BoundingRectangle
        if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { return $null }
        return @{ x = [int]($r.Left + $r.Width / 2); y = [int]($r.Top + $r.Height / 2) }
    } catch {
        return $null
    } finally {
        Undo-FfPhysicalPixels $previous
    }
}

# True when the real mouse cursor is inside the Fireflies window (the experiment is then invalid).
function Test-FfCursorOverWindow {
    param($Window)
    $h = Get-FfWindowHandle $Window
    if ($h -eq [IntPtr]::Zero) { return $false }
    $previous = Use-FfPhysicalPixels
    try {
        $p = New-Object FfPaintWin32+POINT
        $r = New-Object FfPaintWin32+RECT
        if (-not [FfPaintWin32]::GetCursorPos([ref]$p)) { return $false }
        if (-not [FfPaintWin32]::GetWindowRect($h, [ref]$r)) { return $false }
        return ($p.X -ge $r.Left -and $p.X -lt $r.Right -and $p.Y -ge $r.Top -and $p.Y -lt $r.Bottom)
    } catch {
        return $false
    } finally {
        Undo-FfPhysicalPixels $previous
    }
}

# Apply one nudge to the Fireflies window. Returns the mode applied, 'off' or 'failed'.
# Phase (hover only): 'enter' posts the mouse moves, 'leave' posts the leave, 'full' both.
function Invoke-FfRepaintNudge {
    param($Window, [string]$Mode, $Hint = $null, [string]$Phase = 'full')
    if ($Mode -notin $script:FfRepaintModes) { return 'off' }
    $h = Get-FfWindowHandle $Window
    if ($h -eq [IntPtr]::Zero -or -not [FfPaintWin32]::IsWindow($h)) { return 'failed' }
    $previous = Use-FfPhysicalPixels
    try {
        if ($Mode -eq 'redraw') {
            # RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME
            if (-not [FfPaintWin32]::RedrawWindow($h, [IntPtr]::Zero, [IntPtr]::Zero, 0x585)) { return 'failed' }
        } elseif ($Mode -eq 'framechanged') {
            # SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOOWNERZORDER
            if (-not [FfPaintWin32]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x237)) { return 'failed' }
        } elseif ($Mode -eq 'resize') {
            # One pixel wider for a moment, then the original size (SWP_NOMOVE | SWP_NOZORDER |
            # SWP_NOACTIVATE | SWP_NOOWNERZORDER). Position is never changed.
            $r = New-Object FfPaintWin32+RECT
            if (-not [FfPaintWin32]::GetWindowRect($h, [ref]$r)) { return 'failed' }
            $width = $r.Right - $r.Left
            $height = $r.Bottom - $r.Top
            if ($width -le 0 -or $height -le 0) { return 'failed' }
            [void][FfPaintWin32]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, ($width + 1), $height, 0x216)
            Start-Sleep -Milliseconds 60
            if (-not [FfPaintWin32]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, $width, $height, 0x216)) { return 'failed' }
        } elseif ($Mode -eq 'hover') {
            # Window messages only: the real cursor does not move and no other window gets input.
            $c = New-Object FfPaintWin32+RECT
            if (-not [FfPaintWin32]::GetClientRect($h, [ref]$c)) { return 'failed' }
            $x = [int](($c.Right - $c.Left) / 2)
            $y = [int](($c.Bottom - $c.Top) / 2)
            if ($null -ne $Hint) {
                $s = New-Object FfPaintWin32+POINT
                $s.X = [int]$Hint.x
                $s.Y = [int]$Hint.y
                if ([FfPaintWin32]::ScreenToClient($h, [ref]$s) -and $s.X -ge 0 -and $s.Y -ge 0 -and $s.X -lt $c.Right -and $s.Y -lt $c.Bottom) {
                    $x = $s.X
                    $y = $s.Y
                }
            }
            if ($Phase -ne 'leave') {
                [void][FfPaintWin32]::PostMessage($h, 0x0200, [IntPtr]::Zero, [IntPtr]::new((($y -band 0xFFFF) * 65536) + ($x -band 0xFFFF)))
                Start-Sleep -Milliseconds 120
                [void][FfPaintWin32]::PostMessage($h, 0x0200, [IntPtr]::Zero, [IntPtr]::new((($y -band 0xFFFF) * 65536) + (($x + 1) -band 0xFFFF)))
            }
            if ($Phase -ne 'enter') {
                Start-Sleep -Milliseconds 250
                [void][FfPaintWin32]::PostMessage($h, 0x02A3, [IntPtr]::Zero, [IntPtr]::Zero)
            }
        }
        return $Mode
    } catch {
        return 'failed'
    } finally {
        Undo-FfPhysicalPixels $previous
    }
}
