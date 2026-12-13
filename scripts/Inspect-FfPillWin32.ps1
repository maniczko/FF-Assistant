#requires -Version 5.1
# FF-011 passive Win32, DWM, PrintWindow and process diagnostic (no UIA, no cursor move, no text).
# ASCII-only source. Saves metadata-only lines to %LOCALAPPDATA%\FfAssistant-P0\ff011-win32-diag.txt.
[CmdletBinding()]
param(
    [string]$Label = 'snapshot',
    [string]$OutFile = '',
    [switch]$NonInteractive,
    [switch]$Stdout
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

if (-not ('FfWin32Probe' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class FfWin32Probe {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", EntryPoint = "GetWindowLong")] static extern int GetWindowLong32(IntPtr h, int idx);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")] static extern IntPtr GetWindowLongPtr64(IntPtr h, int idx);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int sz);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);

    public static long GetStyle(IntPtr h, int idx) {
        if (IntPtr.Size == 8) return GetWindowLongPtr64(h, idx).ToInt64();
        return (long)GetWindowLong32(h, idx);
    }

    public static bool CopyScreen(IntPtr dst, int x, int y, int w, int h) {
        IntPtr src = GetDC(IntPtr.Zero);
        if (src == IntPtr.Zero) return false;
        try { return BitBlt(dst, 0, 0, w, h, src, x, y, 0x40CC0020); }
        finally { ReleaseDC(IntPtr.Zero, src); }
    }

    public static string AnalyzeBitmap(Bitmap bmp, bool hasAlpha, int rx, int ry, int rw, int rh,
        out int outX, out int outY, out int outW, out int outH) {
        outX = 0; outY = 0; outW = 0; outH = 0;
        int w = bmp.Width, h = bmp.Height;
        if (w <= 0 || h <= 0) return "empty";
        Rectangle lockRect = new Rectangle(0, 0, w, h);
        BitmapData bd = bmp.LockBits(lockRect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            int stride = bd.Stride;
            byte[] buf = new byte[stride * h];
            Marshal.Copy(bd.Scan0, buf, 0, buf.Length);

            int minX = w, minY = h, maxX = -1, maxY = -1;
            int alphaCount = 0;
            if (hasAlpha) {
                for (int y = 0; y < h; y++) {
                    int row = y * stride;
                    for (int x = 0; x < w; x++) {
                        if (buf[row + x * 4 + 3] > 10) {
                            alphaCount++;
                            if (x < minX) minX = x;
                            if (y < minY) minY = y;
                            if (x > maxX) maxX = x;
                            if (y > maxY) maxY = y;
                        }
                    }
                }
                if (maxX >= minX && maxY >= minY) {
                    outX = minX; outY = minY; outW = maxX - minX + 1; outH = maxY - minY + 1;
                }
            }

            string full = MeasureRegion(buf, stride, 0, 0, w, h);
            string sub = "";
            if (rw > 0 && rh > 0 && rx >= 0 && ry >= 0 && rx + rw <= w && ry + rh <= h) {
                sub = " roi(" + rx + "," + ry + "," + rw + "x" + rh + ")={" + MeasureRegion(buf, stride, rx, ry, rw, rh) + "}";
            } else if (outW > 0 && outH > 0 && (outW < w || outH < h)) {
                sub = " alphaBox(" + outX + "," + outY + "," + outW + "x" + outH + ")={" + MeasureRegion(buf, stride, outX, outY, outW, outH) + "}";
            }
            string alphaInfo = hasAlpha ? (" alphaPct=" + Math.Round(100.0 * alphaCount / Math.Max(1, w * h), 2)) : "";
            return full + alphaInfo + sub;
        } finally {
            bmp.UnlockBits(bd);
        }
    }

    static string MeasureRegion(byte[] buf, int stride, int rx, int ry, int rw, int rh) {
        int[] hist = new int[256];
        long total = 0, edges = 0, chroma = 0;
        double sum = 0.0, sumSq = 0.0;
        for (int y = ry; y < ry + rh; y++) {
            int row = y * stride;
            int prev = -1;
            for (int x = rx; x < rx + rw; x++) {
                int idx = row + x * 4;
                int b = buf[idx], g = buf[idx + 1], r = buf[idx + 2];
                int lum = (int)Math.Round(0.299 * r + 0.587 * g + 0.114 * b);
                if (lum < 0) lum = 0; if (lum > 255) lum = 255;
                hist[lum]++;
                sum += lum; sumSq += (double)lum * lum; total++;
                if (prev >= 0 && Math.Abs(lum - prev) > 16) edges++;
                prev = lum;
                int ch = Math.Max(Math.Abs(r - g), Math.Max(Math.Abs(g - b), Math.Abs(r - b)));
                if (ch > 20) chroma++;
            }
        }
        if (total == 0) return "n=0";
        double mean = sum / total;
        double std = Math.Sqrt(Math.Max(0.0, sumSq / total - mean * mean));
        long c05 = (long)(total * 0.05), c95 = (long)(total * 0.95), acc = 0;
        int p05 = 0, p95 = 255;
        bool got05 = false;
        for (int i = 0; i < 256; i++) {
            acc += hist[i];
            if (!got05 && acc >= c05) { p05 = i; got05 = true; }
            if (acc >= c95) { p95 = i; break; }
        }
        return "mean=" + (int)Math.Round(mean) + " std=" + (int)Math.Round(std) +
            " p05=" + p05 + " p95=" + p95 +
            " edgePct=" + Math.Round(100.0 * edges / total, 2) +
            " chromaPct=" + Math.Round(100.0 * chroma / total, 2);
    }
}
"@
}

function Protect-FfPath {
    param([string]$Path)
    if ([string]::IsNullOrEmpty($Path)) { return '(null)' }
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $prof = [Environment]::GetFolderPath('UserProfile')
    if ($local -and $Path.StartsWith($local, [StringComparison]::OrdinalIgnoreCase)) {
        return ('%LOCALAPPDATA%' + $Path.Substring($local.Length))
    }
    if ($prof -and $Path.StartsWith($prof, [StringComparison]::OrdinalIgnoreCase)) {
        return ('%USERPROFILE%' + $Path.Substring($prof.Length))
    }
    return $Path
}

function Get-FfProfilePathDiagnosis {
    param([string]$Path)
    if ([string]::IsNullOrEmpty($Path)) { return 'empty_path' }
    $roots = @(foreach ($folder in 'ProgramFiles', 'ProgramFilesX86', 'LocalApplicationData') {
        $r = [Environment]::GetFolderPath($folder)
        if (!$r) { continue }
        if ($folder -eq 'LocalApplicationData') { Join-Path $r 'Programs'; Join-Path $r 'Fireflies'; Join-Path $r 'ai' }
        else { $r }
    })
    $reasons = @()
    if ($Path -notmatch '^[A-Z]:\\') { $reasons += 'drive_prefix_case' }
    if ([IO.Path]::GetFullPath($Path) -cne $Path) { $reasons += 'fullpath_case_mismatch' }
    if ([IO.Path]::GetFileName($Path) -cne 'Fireflies.exe') { $reasons += 'filename_case_mismatch' }
    if (!@($roots | Where-Object { $Path.StartsWith(($_.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase) }).Count) {
        $reasons += 'outside_allowed_roots'
    }
    try {
        if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveType -ne 'Fixed') { $reasons += 'drive_not_fixed' }
    } catch { $reasons += 'drive_check_failed' }
    for ($part = $Path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
        try {
            if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) {
                $reasons += ('reparse_at:' + (Protect-FfPath $part))
                break
            }
        } catch { $reasons += 'attr_check_failed'; break }
    }
    if (!$reasons.Count) { return 'ok' }
    return ($reasons -join ',')
}

function Get-FfWin32Snapshot {
    param([string]$Tag, [switch]$SkipPrintWindow)
    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add(('=== FF-011 Win32 Snapshot [' + $Tag + '] ' + [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss') + ' ==='))
    $prevDpi = [IntPtr]::Zero
    try { $prevDpi = [FfWin32Probe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) } catch { }
    try {
        $procs = @()
        $cimError = $null
        try {
            $procs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'Fireflies.exe'" -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine -OperationTimeoutSec 5 -ErrorAction Stop)
        } catch {
            $cimError = $_.Exception.GetType().Name
        }
        $pids = @()
        $paths = @()
        if ($procs.Count -gt 0) {
            $pids = @($procs | ForEach-Object { [int]$_.ProcessId })
            $paths = @($procs | ForEach-Object { $_.ExecutablePath } | Where-Object { $_ } | Sort-Object -Unique)
        } else {
            $gp = @(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
            $pids = @($gp | ForEach-Object { [int]$_.Id })
            $paths = @($gp | ForEach-Object { try { $_.MainModule.FileName } catch { $null } } | Where-Object { $_ } | Sort-Object -Unique)
        }
        if ($cimError) { $lines.Add(('cim: error=' + $cimError)) }
        $lines.Add(('processes: ' + $pids.Count))
        if ($pids.Count -gt 0) {
            try {
                $ver = (Get-Process -Id $pids[0] -ErrorAction Stop).MainModule.FileVersionInfo.ProductVersion
                $lines.Add(('version: ' + $ver))
            } catch { }
        }
        foreach ($ep in $paths) {
            $lines.Add(('image: path="' + (Protect-FfPath $ep) + '" p012_check=' + (Get-FfProfilePathDiagnosis $ep)))
        }
        foreach ($pr in $procs) {
            $cmd = [string]$pr.CommandLine
            $ptype = if ($cmd -match '--type=([a-z-]+)') { $Matches[1] } else { 'main' }
            $dis = if ($cmd -match '--disable-features=([^\s"]+)') { $Matches[1] } else { '-' }
            $lines.Add(('proc pid=' + $pr.ProcessId + ' ppid=' + $pr.ParentProcessId + ' type=' + $ptype + ' disable_features=' + $dis))
        }

        $fg = [FfWin32Probe]::GetForegroundWindow()
        [uint32]$fgPid = 0
        if ($fg -ne [IntPtr]::Zero) { [void][FfWin32Probe]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
        $fgCls = [Text.StringBuilder]::new(128)
        if ($fg -ne [IntPtr]::Zero) { [void][FfWin32Probe]::GetClassName($fg, $fgCls, 128) }
        $fgTxt = [Text.StringBuilder]::new(128)
        if ($fg -ne [IntPtr]::Zero) { [void][FfWin32Probe]::GetWindowText($fg, $fgTxt, 128) }
        $fgName = $fgTxt.ToString()
        $fgShown = if ($fgName -in @('Live Assist','Fireflies','Fireflies.ai','')) { '"' + $fgName + '"' } else { 'len=' + $fgName.Length }
        $lines.Add(('foreground: class=' + $fgCls.ToString() + ' name=' + $fgShown + ' pid=' + $fgPid + ' isFireflies=' + ([int]$fgPid -in $pids)))

        $pt = New-Object FfWin32Probe+POINT
        if ([FfWin32Probe]::GetCursorPos([ref]$pt)) {
            $lines.Add(('cursor: x=' + $pt.X + ' y=' + $pt.Y))
        }

        $state = @{ z = 0 }
        $cb = [FfWin32Probe+EnumProc]{
            param($h, $l)
            $state.z++
            [uint32]$p = 0
            [void][FfWin32Probe]::GetWindowThreadProcessId($h, [ref]$p)
            if ([int]$p -notin $pids) { return $true }
            $vis = [FfWin32Probe]::IsWindowVisible($h)
            $cls = [Text.StringBuilder]::new(128); [void][FfWin32Probe]::GetClassName($h, $cls, 128)
            $txt = [Text.StringBuilder]::new(128); [void][FfWin32Probe]::GetWindowText($h, $txt, 128)
            $t = $txt.ToString()
            $shown = if ($t -in @('Live Assist','Fireflies','Fireflies.ai','')) { '"' + $t + '"' } else { 'len=' + $t.Length }
            $r = New-Object FfWin32Probe+RECT
            [void][FfWin32Probe]::GetWindowRect($h, [ref]$r)
            $w = $r.R - $r.L; $hh = $r.B - $r.T
            $st = [FfWin32Probe]::GetStyle($h, -16)
            $ex = [FfWin32Probe]::GetStyle($h, -20)
            $clk = -1; [void][FfWin32Probe]::DwmGetWindowAttribute($h, 14, [ref]$clk, 4)
            $exNames = @()
            if ($ex -band 0x8) { $exNames += 'TOPMOST' }
            if ($ex -band 0x20) { $exNames += 'TRANSPARENT' }
            if ($ex -band 0x80) { $exNames += 'TOOLWINDOW' }
            if ($ex -band 0x80000) { $exNames += 'LAYERED' }
            if ($ex -band 0x200000) { $exNames += 'NOREDIR' }
            if ($ex -band 0x08000000) { $exNames += 'NOACTIVATE' }
            $lines.Add(('win z=' + $state.z + ' pid=' + $p + ' vis=' + $vis + ' cls=' + $cls.ToString() + ' name=' + $shown +
                ' rect=' + $r.L + ',' + $r.T + ',' + $w + 'x' + $hh +
                ' style=0x' + $st.ToString('X') + ' ex=0x' + $ex.ToString('X') + '[' + ($exNames -join ',') + '] cloak=' + $clk))

            if ($t -eq 'Live Assist') {
                $childCb = [FfWin32Probe+EnumProc]{
                    param($ch, $cl)
                    $cvis = [FfWin32Probe]::IsWindowVisible($ch)
                    $ccls = [Text.StringBuilder]::new(128); [void][FfWin32Probe]::GetClassName($ch, $ccls, 128)
                    $cr = New-Object FfWin32Probe+RECT; [void][FfWin32Probe]::GetWindowRect($ch, [ref]$cr)
                    $cst = [FfWin32Probe]::GetStyle($ch, -16); $cex = [FfWin32Probe]::GetStyle($ch, -20)
                    $lines.Add(('  child vis=' + $cvis + ' cls=' + $ccls.ToString() + ' rect=' + $cr.L + ',' + $cr.T + ',' + ($cr.R - $cr.L) + 'x' + ($cr.B - $cr.T) +
                        ' style=0x' + $cst.ToString('X') + ' ex=0x' + $cex.ToString('X')))
                    return $true
                }
                [void][FfWin32Probe]::EnumChildWindows($h, $childCb, [IntPtr]::Zero)
                [GC]::KeepAlive($childCb)
            }

            if ($vis -and ($cls.ToString() -eq 'FirefliesDockGlassUnderlay' -or $t -eq 'Live Assist') -and
                $w -gt 0 -and $hh -gt 0 -and $w -le 2600 -and $hh -le 1800) {
                $bScreen = $null; $gScreen = $null; $bPrint = $null; $gPrint = $null
                try {
                    # Capture screen with BitBlt BEFORE PrintWindow so PrintWindow cannot alter the state first.
                    $bScreen = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
                    $gScreen = [System.Drawing.Graphics]::FromImage($bScreen)
                    $dcScreen = $gScreen.GetHdc()
                    $bltOk = $false
                    try { $bltOk = [FfWin32Probe]::CopyScreen($dcScreen, $r.L, $r.T, $w, $hh) } finally { $gScreen.ReleaseHdc($dcScreen) }

                    $bPrint = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
                    $gPrint = [System.Drawing.Graphics]::FromImage($bPrint)
                    $gPrint.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
                    $pwOk = $false
                    if (-not $SkipPrintWindow) {
                        $dcPrint = $gPrint.GetHdc()
                        try { $pwOk = [FfWin32Probe]::PrintWindow($h, $dcPrint, 3) } finally { $gPrint.ReleaseHdc($dcPrint) }
                    }

                    [int]$ax = 0; [int]$ay = 0; [int]$aw = 0; [int]$ah = 0
                    $pwStats = if ($SkipPrintWindow) { 'skipped' } elseif ($pwOk) { [FfWin32Probe]::AnalyzeBitmap($bPrint, $true, 0, 0, 0, 0, [ref]$ax, [ref]$ay, [ref]$aw, [ref]$ah) } else { 'failed' }
                    [int]$bx = 0; [int]$by = 0; [int]$bw = 0; [int]$bh = 0
                    $bltStats = if ($bltOk) { [FfWin32Probe]::AnalyzeBitmap($bScreen, $false, $ax, $ay, $aw, $ah, [ref]$bx, [ref]$by, [ref]$bw, [ref]$bh) } else { 'failed' }
                    $lines.Add(('  bitblt(ok=' + $bltOk + '): ' + $bltStats))
                    $lines.Add(('  printwin(ok=' + $pwOk + '): ' + $pwStats))
                } finally {
                    foreach ($d in @($gScreen, $bScreen, $gPrint, $bPrint)) { if ($null -ne $d) { try { $d.Dispose() } catch { } } }
                }
            }
            return $true
        }
        [void][FfWin32Probe]::EnumWindows($cb, [IntPtr]::Zero)
        [GC]::KeepAlive($cb)
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfWin32Probe]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
    return ,$lines
}

if ($MyInvocation.InvocationName -ne '.') {
    if (-not $Stdout -and -not $OutFile -and $env:LOCALAPPDATA) {
        $OutFile = Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'ff011-win32-diag.txt'
    }

    $all = [Collections.Generic.List[string]]::new()
    if ($NonInteractive) {
        $all.AddRange((Get-FfWin32Snapshot -Tag $Label))
    } else {
        Write-Host 'FF-011: pasywna diagnostyka Win32 / DWM / PrintWindow (bez UIA, bez klikania, bez tekstu rozmow).'
        Write-Host 'Ustaw konsole tak, by nie zaslaniala pastylki Fireflies, i odsun kursor na dol ekranu.'
        $look1 = ([string](Read-Host '1) Jak teraz wyglada zwinieta pastylka? [n=normalna, s=szara, p=pasek, i=inna]')).Trim().ToLowerInvariant()
        $snap1 = Get-FfWin32Snapshot -Tag ('step1_before=' + $look1)
        $after1 = ([string](Read-Host '   Czy po samym pomiarze pastylka zmienila wyglad? [b=bez zmian, n=normalna, s=szara, p=pasek]')).Trim().ToLowerInvariant()
        $snap1.Add('after_measure=' + $after1)
        $all.AddRange($snap1)

        $more = ([string](Read-Host '2) Chcesz wykonac drugi pomiar (np. w drugim stanie - szarym lub normalnym)? [t=tak, Enter=zakoncz]')).Trim().ToLowerInvariant()
        if ($more -eq 't') {
            Write-Host 'Wykonaj operacje (np. w osobnym oknie uruchom TEST-ODMRAZANIE-PASTYLKI lub odmroz mysza i zjedz daleko).'
            $look2 = ([string](Read-Host '   Gdy pastylka jest gotowa, podaj jej obecny wyglad [n=normalna, s=szara, p=pasek, i=inna]')).Trim().ToLowerInvariant()
            $snap2 = Get-FfWin32Snapshot -Tag ('step2_before=' + $look2)
            $after2 = ([string](Read-Host '   Czy po drugim pomiarze pastylka zmienila wyglad? [b=bez zmian, n=normalna, s=szara, p=pasek]')).Trim().ToLowerInvariant()
            $snap2.Add('after_measure=' + $after2)
            $all.AddRange($snap2)
        }
    }

    $text = ($all -join "`r`n") + "`r`n"
    if ($OutFile) {
        $dir = Split-Path -Parent $OutFile
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
        [IO.File]::WriteAllText($OutFile, $text, [Text.UTF8Encoding]::new($false))
        Write-Host ('Zapisano raport: ' + $OutFile)
    } else {
        Write-Output $text
    }
}
