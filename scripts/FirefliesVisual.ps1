#requires -Version 5.1
# FF-011 measurement: does the COLLAPSED Fireflies pill look the same as before the operation?
# ASCII-only source. Observed 24.11.2026 (Fireflies Desktop 2.0.9): after FF Assistant closed the
# panel, the pill stayed a grey, empty rectangle until the user hovered it, while UI Automation
# reported the correct collapsed state. UI Automation cannot see that, so this file compares
# pictures instead: it copies the screen pixels inside the Fireflies window rectangle into memory,
# reduces them at once to a 32 x 8 grey-level thumbnail and compares two thumbnails.
# No image or pixel data is written, logged or sent anywhere; only summary numbers leave this
# file. Callers use it only while the panel is collapsed (no transcript is on screen then).
# The thresholds are NOT calibrated yet: the numbers are reported, not acted upon.

if (-not (Get-Command Get-FfWindowHandle -ErrorAction SilentlyContinue)) { . (Join-Path $PSScriptRoot 'FirefliesRepaint.ps1') }
Add-Type -AssemblyName System.Drawing
# Screen copy through Win32 BitBlt with SRCCOPY | CAPTUREBLT (layered windows such as the pill are
# included). Graphics.CopyFromScreen cannot be used for this: in .NET Framework (Windows PowerShell
# 5.1) it rejects the combined flags with InvalidEnumArgumentException, so in the first Windows run
# (24.11.2026, 0.8.3-p0.6) every picture failed with vis:base_capture_failed.
# CountVisible: visible top-level windows of the Fireflies processes with one class name, used to
# count the FirefliesDockGlassUnderlay windows (layout probe 24.11.2026: 1 while collapsed, 5 while
# the Transcript panel is open). Class names only; no title, text or pixels are returned.
if (-not ('FfVisualWin32' -as [type])) {
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class FfVisualWin32 {
 delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
 [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
 [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 public static bool CopyScreen(IntPtr dst, int x, int y, int w, int h) {
  IntPtr src = GetDC(IntPtr.Zero);
  if (src == IntPtr.Zero) return false;
  try { return BitBlt(dst, 0, 0, w, h, src, x, y, 0x40CC0020); } finally { ReleaseDC(IntPtr.Zero, src); }
 }
 public static int CountVisible(int[] pids, string cls) {
  int n = 0;
  EnumProc cb = delegate (IntPtr h, IntPtr l) {
   uint pid;
   GetWindowThreadProcessId(h, out pid);
   bool mine = false;
   foreach (int p in pids) { if ((uint)p == pid) { mine = true; break; } }
   if (!mine || !IsWindowVisible(h)) return true;
   StringBuilder sb = new StringBuilder(128);
   if (GetClassName(h, sb, sb.Capacity) > 0 && sb.ToString() == cls) n++;
   return true;
  };
  EnumWindows(cb, IntPtr.Zero);
  GC.KeepAlive(cb);
  return n;
 }
}
"@
}

$script:FfThumbW = 32
$script:FfThumbH = 8

# Returns @{ok; code; width; height; cells (in memory only); std}.
function Get-FfPillSignature {
    param($Window)
    $h = Get-FfWindowHandle $Window
    if ($h -eq [IntPtr]::Zero -or -not [FfPaintWin32]::IsWindow($h)) { return @{ ok = $false; code = 'no_handle' } }
    $previous = Use-FfPhysicalPixels
    $full = $null; $thumb = $null; $g = $null; $t = $null
    try {
        $r = New-Object FfPaintWin32+RECT
        if (-not [FfPaintWin32]::GetWindowRect($h, [ref]$r)) { return @{ ok = $false; code = 'no_rect' } }
        $w = $r.Right - $r.Left
        $hh = $r.Bottom - $r.Top
        if ($w -le 0 -or $hh -le 0) { return @{ ok = $false; code = 'empty_rect' } }
        if ($w -gt 2400 -or $hh -gt 1600) { return @{ ok = $false; code = 'too_large' } }
        $full = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
        $g = [System.Drawing.Graphics]::FromImage($full)
        $hdc = $g.GetHdc()
        $copied = $false
        try { $copied = [FfVisualWin32]::CopyScreen($hdc, $r.Left, $r.Top, $w, $hh) } finally { $g.ReleaseHdc($hdc) }
        if (-not $copied) { return @{ ok = $false; code = 'blt_failed' } }
        $thumb = New-Object System.Drawing.Bitmap($script:FfThumbW, $script:FfThumbH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $t = [System.Drawing.Graphics]::FromImage($thumb)
        $t.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
        $t.DrawImage($full, (New-Object System.Drawing.Rectangle(0, 0, $script:FfThumbW, $script:FfThumbH)))
        $n = $script:FfThumbW * $script:FfThumbH
        $cells = New-Object 'int[]' $n
        $sum = 0.0; $sumSq = 0.0; $i = 0
        for ($y = 0; $y -lt $script:FfThumbH; $y++) {
            for ($x = 0; $x -lt $script:FfThumbW; $x++) {
                $c = $thumb.GetPixel($x, $y)
                $v = [int][Math]::Round(0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)
                $cells[$i] = $v; $sum += $v; $sumSq += $v * $v; $i++
            }
        }
        $mean = $sum / $n
        $std = [Math]::Sqrt([Math]::Max(0.0, $sumSq / $n - $mean * $mean))
        return @{ ok = $true; code = $null; width = $w; height = $hh; cells = $cells; std = [int][Math]::Round($std) }
    } catch {
        # Exception type only (letters and digits), so the next run shows why, e.g. capture_failed_Win32Exception.
        $kind = ([string]$_.Exception.GetType().Name) -replace '[^A-Za-z0-9]', ''
        if ($kind.Length -gt 40) { $kind = $kind.Substring(0, 40) }
        return @{ ok = $false; code = ('capture_failed_' + $kind) }
    } finally {
        foreach ($d in @($t, $g, $thumb, $full)) { if ($null -ne $d) { try { $d.Dispose() } catch { } } }
        Undo-FfPhysicalPixels $previous
    }
}

# Number of visible FirefliesDockGlassUnderlay windows of the Fireflies processes, or -1.
# Reported next to the picture numbers (ul=before-after) to see whether a grey pill coincides with
# Fireflies leaving its panel backdrop windows in place after the panel was closed.
function Get-FfUnderlayCount {
    param([int[]]$ProcessIds)
    if ($null -eq $ProcessIds -or $ProcessIds.Count -eq 0) { return -1 }
    try { return [int][FfVisualWin32]::CountVisible([int[]]$ProcessIds, 'FirefliesDockGlassUnderlay') } catch { return -1 }
}

# Summary of two signatures for the diagnostics field, e.g. vis:d=41,c=78,s0=35,s1=3,sz=0,w=190,h=52
#   d  = mean absolute grey-level difference (0-255)   c  = percent of thumbnail cells that changed by more than 32
#   s0 = spread of grey levels before (a uniform grey rectangle has a very low spread), s1 = after
#   sz = 1 when the window size differs                 w, h = window size in physical pixels (after)
function Compare-FfPillSignature {
    param($Before, $After)
    if ($null -eq $Before -or -not $Before.ok) { return ('vis:base_' + $(if ($null -eq $Before) { 'missing' } else { [string]$Before.code })) }
    if ($null -eq $After -or -not $After.ok) { return ('vis:' + $(if ($null -eq $After) { 'missing' } else { [string]$After.code })) }
    $n = [Math]::Min($Before.cells.Length, $After.cells.Length)
    $total = 0; $changed = 0
    for ($i = 0; $i -lt $n; $i++) {
        $d = [Math]::Abs([int]$Before.cells[$i] - [int]$After.cells[$i])
        $total += $d
        if ($d -gt 32) { $changed++ }
    }
    $sz = $(if ($Before.width -ne $After.width -or $Before.height -ne $After.height) { 1 } else { 0 })
    return ('vis:d=' + [int][Math]::Round($total / [Math]::Max(1, $n)) + ',c=' + [int][Math]::Round(100.0 * $changed / [Math]::Max(1, $n)) +
        ',s0=' + $Before.std + ',s1=' + $After.std + ',sz=' + $sz + ',w=' + $After.width + ',h=' + $After.height)
}
