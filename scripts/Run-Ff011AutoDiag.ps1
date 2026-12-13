#requires -Version 5.1
# FF-011 automated single-console diagnostic: Win32 baseline -> UIA cycle -> post-collapse Win32 & PrintWindow -> optional live fix probes.
# ASCII-only source. No transcript text or titles saved.
[CmdletBinding()]
param([string]$OutFile = '')
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')
. (Join-Path $PSScriptRoot 'Inspect-FfPillWin32.ps1')

if (-not ('FfAutoFixWin32' -as [type])) {
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FfAutoFixWin32 {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr hWnd, IntPtr lprcUpdate, IntPtr hrgnUpdate, uint flags);
    [DllImport("user32.dll")] public static extern bool UpdateWindow(IntPtr hWnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong32(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] public static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] public static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    [DllImport("dwmapi.dll")] public static extern int DwmFlush();
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    public static long GetExStyle(IntPtr hWnd) {
        return IntPtr.Size == 8 ? GetWindowLongPtr64(hWnd, -20).ToInt64() : (long)GetWindowLong32(hWnd, -20);
    }
    public static void SetExStyle(IntPtr hWnd, long style) {
        if (IntPtr.Size == 8) { SetWindowLongPtr64(hWnd, -20, new IntPtr(style)); }
        else { SetWindowLong32(hWnd, -20, unchecked((int)style)); }
    }
    public static string RestoreFg(IntPtr targetHwnd) {
        if (targetHwnd == IntPtr.Zero) return "zero";
        IntPtr curFg = GetForegroundWindow();
        if (curFg == targetHwnd) return "already";
        if (SetForegroundWindow(targetHwnd)) return "direct:ok";
        uint dummy;
        uint fgTid = curFg != IntPtr.Zero ? GetWindowThreadProcessId(curFg, out dummy) : 0;
        uint myTid = GetCurrentThreadId();
        uint tgtTid = GetWindowThreadProcessId(targetHwnd, out dummy);
        bool a1 = false, a2 = false;
        try {
            if (fgTid != 0 && fgTid != myTid) a1 = AttachThreadInput(myTid, fgTid, true);
            if (tgtTid != 0 && tgtTid != myTid && tgtTid != fgTid) a2 = AttachThreadInput(myTid, tgtTid, true);
            bool sw = SetForegroundWindow(targetHwnd);
            bool bt = BringWindowToTop(targetHwnd);
            return "attached:a1=" + a1 + ",a2=" + a2 + ",sw=" + sw + ",bt=" + bt + ",eq=" + (GetForegroundWindow() == targetHwnd);
        } finally {
            if (a2) AttachThreadInput(myTid, tgtTid, false);
            if (a1) AttachThreadInput(myTid, fgTid, false);
        }
    }
}
"@
}

function Find-FfUnderlayAndRenderChild {
    param([IntPtr]$PillHwnd, [int[]]$Pids)
    $found = @{ underlay = [IntPtr]::Zero; uRect = $null; underlayCount = 0; renderChild = [IntPtr]::Zero; d3dChild = [IntPtr]::Zero; children = [Collections.Generic.List[IntPtr]]::new() }
    $cbTop = [FfAutoFixWin32+EnumProc]{
        param($h, $l)
        [uint32]$p = 0; [void][FfAutoFixWin32]::GetWindowThreadProcessId($h, [ref]$p)
        if ([int]$p -notin $Pids -or -not [FfAutoFixWin32]::IsWindowVisible($h)) { return $true }
        $cls = [Text.StringBuilder]::new(128); [void][FfAutoFixWin32]::GetClassName($h, $cls, 128)
        if ($cls.ToString() -eq 'FirefliesDockGlassUnderlay') {
            $found.underlayCount++
            if ($found.underlay -eq [IntPtr]::Zero) {
                $r = New-Object FfAutoFixWin32+RECT
                if ([FfAutoFixWin32]::GetWindowRect($h, [ref]$r)) {
                    $found.underlay = $h; $found.uRect = $r
                }
            }
        }
        return $true
    }
    [void][FfAutoFixWin32]::EnumWindows($cbTop, [IntPtr]::Zero)
    [GC]::KeepAlive($cbTop)
    if ($PillHwnd -ne [IntPtr]::Zero) {
        $cbChild = [FfAutoFixWin32+EnumProc]{
            param($ch, $l)
            [void]$found.children.Add($ch)
            $cls = [Text.StringBuilder]::new(128); [void][FfAutoFixWin32]::GetClassName($ch, $cls, 128)
            $name = $cls.ToString()
            if ($name -eq 'Chrome_RenderWidgetHostHWND' -and $found.renderChild -eq [IntPtr]::Zero) { $found.renderChild = $ch }
            if ($name -eq 'Intermediate D3D Window' -and $found.d3dChild -eq [IntPtr]::Zero) { $found.d3dChild = $ch }
            return $true
        }
        [void][FfAutoFixWin32]::EnumChildWindows($PillHwnd, $cbChild, [IntPtr]::Zero)
        [GC]::KeepAlive($cbChild)
    }
    return $found
}

function Send-FfHoverMove {
    param([IntPtr]$Hwnd, [int]$ScreenX, [int]$ScreenY, [switch]$Leave, [int]$DelayMs = 40)
    if ($Hwnd -eq [IntPtr]::Zero) { return $false }
    $pt = New-Object FfAutoFixWin32+POINT
    $pt.X = $ScreenX; $pt.Y = $ScreenY
    if (-not [FfAutoFixWin32]::ScreenToClient($Hwnd, [ref]$pt)) { return $false }
    $lp = [IntPtr]::new((($pt.Y -band 0xFFFF) * 65536) + ($pt.X -band 0xFFFF))
    [void][FfAutoFixWin32]::PostMessage($Hwnd, 0x0200, [IntPtr]::Zero, $lp)
    if ($Leave) {
        Start-Sleep -Milliseconds $DelayMs
        [void][FfAutoFixWin32]::PostMessage($Hwnd, 0x02A3, [IntPtr]::Zero, [IntPtr]::Zero)
    }
    return $true
}

function Invoke-FfChildRepaint {
    param([IntPtr]$PillHwnd, [IntPtr[]]$Children, [switch]$ToggleTransparent)
    $targets = [Collections.Generic.List[IntPtr]]::new()
    foreach ($c in $Children) {
        if ($c -ne [IntPtr]::Zero) { [void]$targets.Add($c) }
    }
    if ($PillHwnd -ne [IntPtr]::Zero) { [void]$targets.Add($PillHwnd) }
    if ($targets.Count -eq 0) { return 'no_targets' }
    $saved = [Collections.Generic.List[hashtable]]::new()
    $swpFlags = [uint32]0x0037
    $rdwFlags = [uint32]0x0785
    try {
        if ($ToggleTransparent) {
            foreach ($h in $targets) {
                $ex = [FfAutoFixWin32]::GetExStyle($h)
                if (($ex -band 0x20L) -ne 0) {
                    [void]$saved.Add(@{ hwnd = $h; ex = $ex })
                    [FfAutoFixWin32]::SetExStyle($h, ($ex -band (-bnot 0x20L)))
                    [void][FfAutoFixWin32]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, $swpFlags)
                }
            }
        }
        foreach ($h in $targets) {
            [void][FfAutoFixWin32]::RedrawWindow($h, [IntPtr]::Zero, [IntPtr]::Zero, $rdwFlags)
            [void][FfAutoFixWin32]::UpdateWindow($h)
            [void][FfAutoFixWin32]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, $swpFlags)
        }
        [void][FfAutoFixWin32]::DwmFlush()
        if ($ToggleTransparent -and $saved.Count -gt 0) { Start-Sleep -Milliseconds 120 }
    } finally {
        if ($ToggleTransparent -and $saved.Count -gt 0) {
            foreach ($item in $saved) {
                [FfAutoFixWin32]::SetExStyle($item.hwnd, $item.ex)
                [void][FfAutoFixWin32]::SetWindowPos($item.hwnd, [IntPtr]::Zero, 0, 0, 0, 0, $swpFlags)
                [void][FfAutoFixWin32]::RedrawWindow($item.hwnd, [IntPtr]::Zero, [IntPtr]::Zero, $rdwFlags)
            }
            [void][FfAutoFixWin32]::DwmFlush()
        }
    }
    return ('targets=' + $targets.Count + ' toggled=' + $saved.Count)
}

function Get-FfMarginPoint {
    param($PillRect, $UnderlayRect)
    $mx = $PillRect.L + 12
    $my = $PillRect.B - 18
    if ($my -le $PillRect.T) { $my = $PillRect.T + 10 }
    if ($null -ne $UnderlayRect -and $mx -ge $UnderlayRect.L -and $mx -le $UnderlayRect.R -and $my -ge $UnderlayRect.T -and $my -le $UnderlayRect.B) {
        $mx = $PillRect.R - 12
    }
    return @{ x = $mx; y = $my }
}

function Get-FfNamedButtonDiag {
    param($Window, [string]$Name)
    $bt = [System.Windows.Automation.ControlType]::Button
    $btns = @(Find-FfNamed $Window $Name | Where-Object { $_.Current.ControlType -eq $bt })
    $desc = @()
    foreach ($b in $btns) {
        $tgl = Get-FfToggle $b
        $inv = $null
        [void]$b.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)
        $tState = if ($null -ne $tgl) { [string]$tgl.Current.ToggleState } else { 'none' }
        $r = $b.Current.BoundingRectangle
        $desc += ('en=' + $b.Current.IsEnabled + ',off=' + $b.Current.IsOffscreen + ',inv=' + ($null -ne $inv) + ',tgl=' + $tState + ',rect=' + [int]$r.Left + ',' + [int]$r.Top + ',' + [int]$r.Width + 'x' + [int]$r.Height)
    }
    return @{ buttons = $btns; summary = ($Name + '[' + $btns.Count + ']:(' + ($desc -join ';') + ')') }
}

function Invoke-FfCaptureAndCollapse {
    param([ValidateSet('minimize', 'liveassist', 'notes', 'notes_stay', 'notes_return')][string]$CollapseMode, [int]$WaitOpenMs = 2000)
    $res = @{ ok = $false; note = ''; pillHwnd = [IntPtr]::Zero; uRect = $null; buttonDiag = '' }
    $startObs = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
    if (-not $startObs.ok -or [string]$startObs.state.panel -ne 'collapsed') {
        $res.note = 'not_collapsed:' + $(if ($startObs.ok) { $startObs.state.panel } else { $startObs.code })
        return $res
    }
    try { $res.pillHwnd = [IntPtr]::new([int]$startObs.window.Current.NativeWindowHandle) } catch { }
    $preTargets = Find-FfUnderlayAndRenderChild -PillHwnd $res.pillHwnd -Pids @(Get-FfProcessIds)
    $res.uRect = $preTargets.uRect
    try {
        $toggle = Get-FfToggle $startObs.notes
        if ($null -eq $toggle) { throw 'notes_toggle_missing' }
        $toggle.Toggle()
        $openedAt = [DateTime]::UtcNow
        $open = Wait-FfTargetPanel -Target $startObs.target -Panel 'expanded'
        if ($null -eq $open) { throw 'expand_failed' }
        $walkDiag = 'skipped'
        if ($CollapseMode -ne 'notes_stay') {
            if ($open.state.tab -ne 'transcript') {
                if ($null -eq $open.transcript -or -not (Invoke-FfElement $open.transcript)) { throw 'tab_switch_failed' }
                $open = Wait-FfTargetPanel -Target $startObs.target -Panel 'expanded' -Tab 'transcript'
                if ($null -eq $open) { throw 'tab_switch_failed' }
            }
            $read = Get-FfTranscriptTokens -Window $open.window -ExpectedRecordingId ([string]$startObs.target.recordingId)
            $walkDiag = [string]$read.diag
            $read = $null
        }
        $elapsed = [int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds
        $waitMs = [int][Math]::Max(0, $WaitOpenMs - $elapsed)
        if ($waitMs -gt 0) { Start-Sleep -Milliseconds $waitMs }

        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if (-not $now.ok -or -not (Test-FfSameTarget $now.target $startObs.target)) { throw 'target_changed' }
        if ($CollapseMode -eq 'notes_return') {
            $notesTabs = @(Find-FfNamed $now.window 'Notes' | Where-Object {
                $_.Current.IsEnabled -and -not $_.Current.IsOffscreen -and $null -eq (Get-FfToggle $_)
            })
            if ($notesTabs.Count -ne 1 -or -not (Invoke-FfElement $notesTabs[0])) { throw ('notes_tab_return_failed_cnt=' + $notesTabs.Count) }
            $backObs = Wait-FfTargetPanel -Target $startObs.target -Panel 'expanded' -Tab 'other' -TimeoutMs 2500
            if ($null -eq $backObs) { throw 'notes_tab_return_timeout' }
            Start-Sleep -Milliseconds 300
            $now = $backObs
        }

        $dMin = Get-FfNamedButtonDiag -Window $now.window -Name 'Minimize'
        $dLa = Get-FfNamedButtonDiag -Window $now.window -Name 'Live Assist'
        $dNotes = Get-FfNamedButtonDiag -Window $now.window -Name 'Notes'
        $res.buttonDiag = $dMin.summary + ' | ' + $dLa.summary + ' | ' + $dNotes.summary

        if ($CollapseMode -eq 'minimize') {
            if ($dMin.buttons.Count -ne 1 -or -not (Invoke-FfElement $dMin.buttons[0])) { throw 'minimize_invoke_failed' }
        } elseif ($CollapseMode -eq 'liveassist') {
            if ($dLa.buttons.Count -ne 1) { throw 'liveassist_btn_missing' }
            $laTgl = Get-FfToggle $dLa.buttons[0]
            if ($null -ne $laTgl) { $laTgl.Toggle() }
            elseif (-not (Invoke-FfElement $dLa.buttons[0])) { throw 'liveassist_invoke_failed' }
        } else {
            $toggle2 = Get-FfToggle $now.notes
            if ($null -eq $toggle2) { throw 'notes_toggle_missing_after' }
            $toggle2.Toggle()
        }

        $closed = Wait-FfTargetPanel -Target $startObs.target -Panel 'collapsed' -TimeoutMs 4500
        if ($null -eq $closed) {
            $afterFail = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            $afterStr = if ($afterFail.ok) { 'panel=' + $afterFail.state.panel + ',tab=' + $afterFail.state.tab } else { 'err=' + $afterFail.code + '/' + $afterFail.detail }
            throw ('collapse_unconfirmed_' + $afterStr)
        }
        $res.ok = $true
        $res.note = 'ok mode=' + $CollapseMode + ' openMs=' + [int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds + ' walk=' + $walkDiag
    } catch {
        $res.note = 'err mode=' + $CollapseMode + ' msg=' + $_.Exception.Message
    }
    return $res
}

function Wait-FfTargetPanel {
    param($Target, [string]$Panel, [string]$Tab = '', [int]$TimeoutMs = 4500)
    $end = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    do {
        Start-Sleep -Milliseconds 150
        $now = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if ($now.ok -and (Test-FfSameTarget $now.target $Target) -and [string]$now.state.panel -eq $Panel -and
            (!$Tab -or [string]$now.state.tab -eq $Tab)) { return $now }
    } while ([DateTime]::UtcNow -lt $end)
    return $null
}

if (!$OutFile -and $env:LOCALAPPDATA) {
    $OutFile = Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'ff011-auto-diag.txt'
}

$log = [Collections.Generic.List[string]]::new()
$log.Add(('FF-011 Auto Diagnostic ' + [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss')))

Write-Host ''
Write-Host 'FF Assistant - zautomatyzowana diagnostyka FF-011 (1 okno, ok. 1 min).'
Write-Host 'Wymagane: aktywne TESTOWE nagranie w Fireflies, pastylka zwinieta i normalna.'
Write-Host 'Ustaw to okno tak, aby NIE zaslanialo pastylki, i odsun kursor na dol ekranu.'

$ready = $false
for ($try = 1; $try -le 3; $try++) {
    $ans = ([string](Read-Host 'Nacisnij Enter, gdy jestes gotowy (k = zakoncz)')).Trim().ToLowerInvariant()
    if ($ans -eq 'k') { exit 130 }
    # Snapshot BEFORE any UIA call? Check processes first, wait for collapsed UIA only if needed.
    $probe = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
    if ($probe.ok -and [string]$probe.state.panel -eq 'collapsed') { $ready = $true; break }
    $why = if ($probe.ok) { 'panel=' + $probe.state.panel } else { [string]$probe.code + ' ' + [string]$probe.detail }
    Write-Host ('Nie mozna zaczac: ' + $why + '. Rozpocznij nagranie testowe i zwin Notes.')
}
if (-not $ready) { Write-Host 'Przerwano: brak gotowej zwinietej pastylki.'; exit 1 }

$lookStart = ([string](Read-Host '1/3 Jak teraz wyglada zwinieta pastylka? [Enter=normalna, s=szara]')).Trim().ToLowerInvariant()
if ($lookStart -eq '') { $lookStart = 'n' }

Write-Host '[1/3] Zapisywanie wzorca Win32 w stanie poczatkowym...'
$log.AddRange((Get-FfWin32Snapshot -Tag ('baseline_before=' + $lookStart)))

function Invoke-FfGreyProbes {
    param([IntPtr]$PillHwnd, [Collections.Generic.List[string]]$Log, [string]$InitialLook, [IntPtr]$ConsoleHwnd = [IntPtr]::Zero)
    $curLook = $InitialLook
    if ($PillHwnd -eq [IntPtr]::Zero -or $curLook -ne 's') { return $curLook }
    $prevDpi = [FfWin32Probe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
    try {
        $targets = Find-FfUnderlayAndRenderChild -PillHwnd $PillHwnd -Pids @(Get-FfProcessIds)
        $pr = New-Object FfAutoFixWin32+RECT
        if ($null -eq $targets.uRect -or -not [FfAutoFixWin32]::GetWindowRect($PillHwnd, [ref]$pr)) {
            $Log.Add('grey_probes_error=no_underlay_or_rect')
            return $curLook
        }
        $savedURect = $targets.uRect
        $w = $pr.R - $pr.L
        $h = $pr.B - $pr.T
        $marginPt = Get-FfMarginPoint -PillRect $pr -UnderlayRect $savedURect
        $Log.Add('grey_probes_targets children=' + $targets.children.Count + ' render=' + $targets.renderChild + ' d3d=' + $targets.d3dChild + ' pillRect=' + $pr.L + ',' + $pr.T + ',' + $w + 'x' + $h + ' uRect=' + $savedURect.L + ',' + $savedURect.T + ',' + ($savedURect.R - $savedURect.L) + 'x' + ($savedURect.B - $savedURect.T) + ' margin=' + $marginPt.x + ',' + $marginPt.y)

        if ($curLook -eq 's') {
            Write-Host '  [Probe W1] Opoznione ShowWindow(HIDE 250ms -> SW_SHOWNOACTIVATE + TOPMOST)...'
            try {
                [void][FfAutoFixWin32]::ShowWindow($PillHwnd, 0)
                Start-Sleep -Milliseconds 250
            } finally {
                [void][FfAutoFixWin32]::ShowWindow($PillHwnd, 4)
                [void][FfAutoFixWin32]::SetWindowPos($PillHwnd, [IntPtr]::new(-1), 0, 0, 0, 0, [uint32]0x0053)
                [void][FfAutoFixWin32]::DwmFlush()
            }
            Start-Sleep -Milliseconds 500
            $Log.AddRange((Get-FfWin32Snapshot -Tag 'probeW1_delayed_show' -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W1 ShowWindow(250ms)] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=panel Notes]')).Trim().ToLowerInvariant()
            $Log.Add('probeW1_look=' + $curLook)
        }

        if ($curLook -eq 's' -and $w -gt 100 -and $h -gt 50) {
            Write-Host '  [Probe W2] Opozniony Resize (+4px przez 300ms -> przywrocenie dokladnego W,H)...'
            try {
                [void][FfAutoFixWin32]::SetWindowPos($PillHwnd, [IntPtr]::Zero, 0, 0, ($w + 4), $h, [uint32]0x0016)
                [void][FfAutoFixWin32]::DwmFlush()
                Start-Sleep -Milliseconds 300
            } finally {
                [void][FfAutoFixWin32]::SetWindowPos($PillHwnd, [IntPtr]::Zero, 0, 0, $w, $h, [uint32]0x0016)
                [void][FfAutoFixWin32]::DwmFlush()
            }
            Start-Sleep -Milliseconds 500
            $Log.AddRange((Get-FfWin32Snapshot -Tag 'probeW2_delayed_resize' -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W2 Resize(300ms)] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=panel Notes]')).Trim().ToLowerInvariant()
            $Log.Add('probeW2_look=' + $curLook)
        }

        if ($curLook -eq 's') {
            Write-Host '  [Probe W3] Focus bounce + UIA SetFocus + PostMessage WM_DWMCOMPOSITIONCHANGED / WM_PAINT...'
            $fgBefore = [FfAutoFixWin32]::GetForegroundWindow()
            try {
                [void][FfAutoFixWin32]::SetForegroundWindow($PillHwnd)
                Start-Sleep -Milliseconds 150
                try {
                    $obsF = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
                    if ($obsF.ok -and $null -ne $obsF.notes) { $obsF.notes.SetFocus() }
                } catch { }
                [void][FfAutoFixWin32]::PostMessage($PillHwnd, [uint32]0x031E, [IntPtr]::Zero, [IntPtr]::Zero)
                [void][FfAutoFixWin32]::PostMessage($PillHwnd, [uint32]0x0088, [IntPtr]::Zero, [IntPtr]::Zero)
                [void][FfAutoFixWin32]::PostMessage($PillHwnd, [uint32]0x000F, [IntPtr]::Zero, [IntPtr]::Zero)
                if ($targets.renderChild -ne [IntPtr]::Zero) {
                    [void][FfAutoFixWin32]::PostMessage($targets.renderChild, [uint32]0x000F, [IntPtr]::Zero, [IntPtr]::Zero)
                }
                if ($targets.d3dChild -ne [IntPtr]::Zero) {
                    [void][FfAutoFixWin32]::PostMessage($targets.d3dChild, [uint32]0x000F, [IntPtr]::Zero, [IntPtr]::Zero)
                }
                [void][FfAutoFixWin32]::DwmFlush()
                Start-Sleep -Milliseconds 150
            } finally {
                if ($fgBefore -ne [IntPtr]::Zero -and $fgBefore -ne $PillHwnd) {
                    [void][FfAutoFixWin32]::SetForegroundWindow($fgBefore)
                }
            }
            Start-Sleep -Milliseconds 450
            $Log.AddRange((Get-FfWin32Snapshot -Tag 'probeW3_focus_wm_paint' -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W3 Focus+DWM] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=panel Notes]')).Trim().ToLowerInvariant()
            $Log.Add('probeW3_look=' + $curLook)
        }

        if ($curLook -eq 's') {
            Write-Host '  [Probe W4] DwmSetWindowAttribute DWMWA_CLOAK (200ms)...'
            try {
                [int]$cloakOn = 1
                [void][FfAutoFixWin32]::DwmSetWindowAttribute($PillHwnd, 13, [ref]$cloakOn, 4)
                [void][FfAutoFixWin32]::DwmFlush()
                Start-Sleep -Milliseconds 200
            } finally {
                [int]$cloakOff = 0
                [void][FfAutoFixWin32]::DwmSetWindowAttribute($PillHwnd, 13, [ref]$cloakOff, 4)
                [void][FfAutoFixWin32]::DwmFlush()
            }
            Start-Sleep -Milliseconds 500
            $Log.AddRange((Get-FfWin32Snapshot -Tag 'probeW4_dwm_cloak' -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W4 DWM Cloak] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=panel Notes]')).Trim().ToLowerInvariant()
            $Log.Add('probeW4_look=' + $curLook)
        }

        if ($curLook -eq 's' -and $targets.renderChild -ne [IntPtr]::Zero) {
            Write-Host '  [Probe W5a] Wake renderChild -> Notes.Toggle() gdy pasek aktywny -> hover-exit w margines...'
            $ux = $savedURect.L + 20
            $uy = $savedURect.T + 20
            [void](Send-FfHoverMove -Hwnd $targets.renderChild -ScreenX $ux -ScreenY $uy)
            Start-Sleep -Milliseconds 500
            $midObs = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            $midDesc = if ($midObs.ok) { 'panel=' + $midObs.state.panel + ',tab=' + $midObs.state.tab } else { 'code=' + $midObs.code }
            $tglState = 'none'
            $w5Action = 'none'
            if ($midObs.ok -and $null -ne $midObs.notes) {
                $tMid = Get-FfToggle $midObs.notes
                if ($null -ne $tMid) {
                    $tglState = [string]$tMid.Current.ToggleState
                    if ([string]$midObs.state.panel -eq 'expanded' -or $tglState -eq 'On') {
                        $tMid.Toggle()
                        $w5Action = 'notes_toggled'
                    }
                }
            }
            Start-Sleep -Milliseconds 550
            [void](Send-FfHoverMove -Hwnd $targets.renderChild -ScreenX $marginPt.x -ScreenY $marginPt.y -Leave)
            [void](Send-FfHoverMove -Hwnd $PillHwnd -ScreenX $marginPt.x -ScreenY $marginPt.y -Leave)
            Start-Sleep -Milliseconds 650
            $Log.AddRange((Get-FfWin32Snapshot -Tag ('probeW5a_wake_notes_exit mid=' + $midDesc + ' tgl=' + $tglState + ' act=' + $w5Action) -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W5a Wake+Notes+Exit] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=panel Notes]')).Trim().ToLowerInvariant()
            $Log.Add('probeW5a_look=' + $curLook)
        }

        if (($curLook -eq 'b' -or $curLook -eq 'p') -and $targets.renderChild -ne [IntPtr]::Zero) {
            Write-Host '  [Probe W5b] Bar/Notes nadal widoczny: UIA Minimize.SetFocus + VK_SPACE (bez wspolrzednych kliku) + hover-exit...'
            $obsB = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            $w5bUsed = 'none'
            if ($obsB.ok) {
                $dMinB = Get-FfNamedButtonDiag -Window $obsB.window -Name 'Minimize'
                $Log.Add('probeW5b_btns: ' + $dMinB.summary)
                if ($dMinB.buttons.Count -eq 1 -and $dMinB.buttons[0].Current.IsEnabled) {
                    try {
                        $dMinB.buttons[0].SetFocus()
                        Start-Sleep -Milliseconds 80
                        [void][FfAutoFixWin32]::PostMessage($targets.renderChild, [uint32]0x0100, [IntPtr]::new(0x20), [IntPtr]::Zero)
                        Start-Sleep -Milliseconds 40
                        [void][FfAutoFixWin32]::PostMessage($targets.renderChild, [uint32]0x0101, [IntPtr]::new(0x20), [IntPtr]::Zero)
                        $w5bUsed = 'min_focus_space'
                    } catch { $w5bUsed = 'err:' + $_.Exception.Message }
                }
            }
            Start-Sleep -Milliseconds 500
            [void](Send-FfHoverMove -Hwnd $targets.renderChild -ScreenX $marginPt.x -ScreenY $marginPt.y -Leave)
            [void](Send-FfHoverMove -Hwnd $PillHwnd -ScreenX $marginPt.x -ScreenY $marginPt.y -Leave)
            Start-Sleep -Milliseconds 650
            $Log.AddRange((Get-FfWin32Snapshot -Tag ('probeW5b_min_space_exit used=' + $w5bUsed) -SkipPrintWindow))
            $curLook = ([string](Read-Host '  [Probe W5b Minimize SetFocus+Space] Wyglad? [n=normalna zwinieta, s=szara, b=pasek, p=panel]')).Trim().ToLowerInvariant()
            $Log.Add('probeW5b_look=' + $curLook)
        }
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfWin32Probe]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
    return $curLook
}

function Restore-FfForegroundAndHoverExit {
    param([IntPtr]$PillHwnd, [IntPtr]$ConsoleHwnd, [int[]]$Pids, [Collections.Generic.List[string]]$Log, [string]$TagPrefix)
    $prevDpi = [FfWin32Probe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
    try {
        $t = Find-FfUnderlayAndRenderChild -PillHwnd $PillHwnd -Pids $Pids
        $pr = New-Object FfAutoFixWin32+RECT
        if ([FfAutoFixWin32]::GetWindowRect($PillHwnd, [ref]$pr)) {
            $m = Get-FfMarginPoint -PillRect $pr -UnderlayRect $t.uRect
            if ($t.renderChild -ne [IntPtr]::Zero) {
                [void](Send-FfHoverMove -Hwnd $t.renderChild -ScreenX $m.x -ScreenY $m.y)
                Start-Sleep -Milliseconds 40
                [void](Send-FfHoverMove -Hwnd $t.renderChild -ScreenX ($m.x + 2) -ScreenY ($m.y + 2) -Leave)
            }
            [void](Send-FfHoverMove -Hwnd $PillHwnd -ScreenX $m.x -ScreenY $m.y -Leave)
        }
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfWin32Probe]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
    Start-Sleep -Milliseconds 150
    $fgRes = [FfAutoFixWin32]::RestoreFg($ConsoleHwnd)
    $endEx = [DateTime]::UtcNow.AddMilliseconds(1500)
    $exNow = 0L
    $exMs = 0
    $started = [DateTime]::UtcNow
    do {
        Start-Sleep -Milliseconds 120
        $exNow = [FfAutoFixWin32]::GetExStyle($PillHwnd)
        $exMs = [int]([DateTime]::UtcNow - $started).TotalMilliseconds
        if (($exNow -band 0x20L) -ne 0) { break }
    } while ([DateTime]::UtcNow -lt $endEx)
    $nowFg = [FfAutoFixWin32]::GetForegroundWindow()
    $Log.Add($TagPrefix + '_fg_ex: fg=(' + $fgRes + ',eqNow=' + ($nowFg -eq $ConsoleHwnd) + ') ex=0x' + $exNow.ToString('X') + ' exMs=' + $exMs)
    return @{ fgMatch = ($nowFg -eq $ConsoleHwnd); hasTransparent = (($exNow -band 0x20L) -ne 0); ex = $exNow }
}

function Invoke-FfDirectMinimizeCycle {
    param([ValidateSet('direct_invoke', 'direct_space')][string]$Mode, [IntPtr]$ConsoleHwnd, [Collections.Generic.List[string]]$Log, [string]$Tag)
    $out = @{ ok = $false; pillHwnd = [IntPtr]::Zero; hasTransparent = $false; fgMatch = $false; ulCount = -1 }
    $pids = @(Get-FfProcessIds)
    $startObs = Get-FfObservation -ProcessIds $pids
    if (-not $startObs.ok -or [string]$startObs.state.panel -ne 'collapsed') {
        $Log.Add($Tag + ': err=not_collapsed')
        return $out
    }
    $pillHwnd = [IntPtr]::Zero
    try { $pillHwnd = [IntPtr]::new([int]$startObs.window.Current.NativeWindowHandle) } catch { }
    $out.pillHwnd = $pillHwnd
    $prevDpi = [FfWin32Probe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
    try {
        $targets = Find-FfUnderlayAndRenderChild -PillHwnd $pillHwnd -Pids $pids
        if ($null -eq $targets.uRect -or $targets.renderChild -eq [IntPtr]::Zero) {
            $Log.Add($Tag + ': err=no_targets')
            return $out
        }
        $ux = $targets.uRect.L + [int](($targets.uRect.R - $targets.uRect.L) / 2)
        $uy = $targets.uRect.T + [int](($targets.uRect.B - $targets.uRect.T) / 2)

        $toggle = Get-FfToggle $startObs.notes
        if ($null -eq $toggle) { throw 'notes_toggle_missing' }
        $toggle.Toggle()
        $openedAt = [DateTime]::UtcNow
        $open = Wait-FfTargetPanel -Target $startObs.target -Panel 'expanded'
        if ($null -eq $open) { throw 'expand_failed' }
        if ($open.state.tab -ne 'transcript') {
            if ($null -eq $open.transcript -or -not (Invoke-FfElement $open.transcript)) { throw 'tab_switch_failed' }
            $open = Wait-FfTargetPanel -Target $startObs.target -Panel 'expanded' -Tab 'transcript'
            if ($null -eq $open) { throw 'tab_switch_failed' }
        }
        $read = Get-FfTranscriptTokens -Window $open.window -ExpectedRecordingId ([string]$startObs.target.recordingId)
        $walkDiag = [string]$read.diag
        $read = $null
        $elapsed = [int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds
        $waitMs = [int][Math]::Max(0, 1800 - $elapsed)
        if ($waitMs -gt 0) { Start-Sleep -Milliseconds $waitMs }

        # Step 1: Wake hover bar on Chrome_RenderWidgetHostHWND and wait until Minimize becomes onscreen.
        [void](Send-FfHoverMove -Hwnd $targets.renderChild -ScreenX $ux -ScreenY $uy)
        $minBtn = $null
        $endWake = [DateTime]::UtcNow.AddMilliseconds(1600)
        do {
            Start-Sleep -Milliseconds 100
            $wObs = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            if ($wObs.ok) {
                $dM = Get-FfNamedButtonDiag -Window $wObs.window -Name 'Minimize'
                if ($dM.buttons.Count -eq 1 -and $dM.buttons[0].Current.IsEnabled -and -not $dM.buttons[0].Current.IsOffscreen) {
                    $minBtn = $dM.buttons[0]
                    $Log.Add($Tag + '_awake_min: ' + $dM.summary)
                    break
                }
            }
        } while ([DateTime]::UtcNow -lt $endWake)
        if ($null -eq $minBtn) { throw 'minimize_not_onscreen' }

        # Step 2: Collapse directly via Minimize without intermediate Notes.Toggle().
        if ($Mode -eq 'direct_invoke') {
            if (-not (Invoke-FfElement $minBtn)) { throw 'minimize_invoke_failed' }
        } else {
            $minBtn.SetFocus()
            Start-Sleep -Milliseconds 80
            [void][FfAutoFixWin32]::PostMessage($targets.renderChild, [uint32]0x0100, [IntPtr]::new(0x20), [IntPtr]::Zero)
            Start-Sleep -Milliseconds 40
            [void][FfAutoFixWin32]::PostMessage($targets.renderChild, [uint32]0x0101, [IntPtr]::new(0x20), [IntPtr]::Zero)
        }

        # Wait until UIA says collapsed AND only 1 FirefliesDockGlassUnderlay remains.
        $endCol = [DateTime]::UtcNow.AddMilliseconds(2800)
        $collapsed = $false
        $ulCnt = -1
        do {
            Start-Sleep -Milliseconds 120
            $cObs = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
            $uNow = Find-FfUnderlayAndRenderChild -PillHwnd $pillHwnd -Pids @(Get-FfProcessIds)
            $ulCnt = $uNow.underlayCount
            if ($cObs.ok -and [string]$cObs.state.panel -eq 'collapsed' -and $ulCnt -eq 1) {
                $collapsed = $true
                break
            }
        } while ([DateTime]::UtcNow -lt $endCol)
        $out.ulCount = $ulCnt
        if (-not $collapsed) { throw ('minimize_collapse_timeout_ul=' + $ulCnt) }

        # Step 3: Margin hover-exit + RestoreFg -> verify WS_EX_TRANSPARENT.
        $rf = Restore-FfForegroundAndHoverExit -PillHwnd $pillHwnd -ConsoleHwnd $ConsoleHwnd -Pids @(Get-FfProcessIds) -Log $Log -TagPrefix $Tag
        $out.hasTransparent = $rf.hasTransparent
        $out.fgMatch = $rf.fgMatch
        $Log.Add($Tag + ': ok=True mode=' + $Mode + ' openMs=' + [int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds + ' ul=' + $ulCnt + ' walk=' + $walkDiag)
        $out.ok = $true
    } catch {
        $Log.Add($Tag + ': err=' + $_.Exception.Message)
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfWin32Probe]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
    return $out
}

$consoleHwnd = [FfAutoFixWin32]::GetForegroundWindow()

Write-Host '[2/4] Test D0: bezposrednie Minimize.Invoke() po wybudzeniu paska (bez Notes.Toggle)...'
$rD0 = Invoke-FfDirectMinimizeCycle -Mode 'direct_invoke' -ConsoleHwnd $consoleHwnd -Log $log -Tag 'cycle_D0_invoke'
$log.AddRange((Get-FfWin32Snapshot -Tag 'probeD0_after_invoke'))

$winDirectMode = ''
if ($rD0.ok) {
    $lookD0 = ([string](Read-Host '2/4 [Test D0 Minimize.Invoke] Wyglad pastylki? [n=normalna zwinieta, s=szara, b=pasek, p=Notes]')).Trim().ToLowerInvariant()
    $log.Add('probeD0_look=' + $lookD0)
    if ($lookD0 -eq 'n') { $winDirectMode = 'direct_invoke' }
} else {
    Write-Host '  D0 (Minimize.Invoke) nie zwinelo panelu -> ratunek przez Minimize.SetFocus + VK_SPACE...'
    $prevDpiR = [FfWin32Probe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
    try {
        $obsR = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
        if ($obsR.ok) {
            $tR = Find-FfUnderlayAndRenderChild -PillHwnd $rD0.pillHwnd -Pids @(Get-FfProcessIds)
            $dMR = Get-FfNamedButtonDiag -Window $obsR.window -Name 'Minimize'
            if ($dMR.buttons.Count -eq 1 -and $tR.renderChild -ne [IntPtr]::Zero) {
                $dMR.buttons[0].SetFocus()
                Start-Sleep -Milliseconds 80
                [void][FfAutoFixWin32]::PostMessage($tR.renderChild, [uint32]0x0100, [IntPtr]::new(0x20), [IntPtr]::Zero)
                Start-Sleep -Milliseconds 40
                [void][FfAutoFixWin32]::PostMessage($tR.renderChild, [uint32]0x0101, [IntPtr]::new(0x20), [IntPtr]::Zero)
                Start-Sleep -Milliseconds 500
                [void](Restore-FfForegroundAndHoverExit -PillHwnd $rD0.pillHwnd -ConsoleHwnd $consoleHwnd -Pids @(Get-FfProcessIds) -Log $log -TagPrefix 'd0_rescue')
                $log.AddRange((Get-FfWin32Snapshot -Tag 'probeD0_rescue'))
            }
        }
    } finally {
        if ($prevDpiR -ne [IntPtr]::Zero) { try { [void][FfWin32Probe]::SetThreadDpiAwarenessContext($prevDpiR) } catch { } }
    }
}

if (-not $winDirectMode) {
    $chkNow = Get-FfObservation -ProcessIds @(Get-FfProcessIds)
    $uChk = Find-FfUnderlayAndRenderChild -PillHwnd $rD0.pillHwnd -Pids @(Get-FfProcessIds)
    if (-not $chkNow.ok -or [string]$chkNow.state.panel -ne 'collapsed' -or $uChk.underlayCount -ne 1) {
        [void](Read-Host 'Zwin prosze recznie do normalnej pastylki (Minimize [-]) i nacisnij Enter przed seria 5 cykli')
    }
    $winDirectMode = 'direct_space'
}

Write-Host ('[3/4] Seria 5 kolejnych cykli trybem: ' + $winDirectMode + ' (bez przerw miedzy cyklami)...')
$passCount = 0
for ($i = 1; $i -le 5; $i++) {
    Write-Host ('  Cykl ' + $i + '/5...')
    $ci = Invoke-FfDirectMinimizeCycle -Mode $winDirectMode -ConsoleHwnd $consoleHwnd -Log $log -Tag ('series_' + $winDirectMode + '_' + $i)
    Start-Sleep -Milliseconds 350
    $log.AddRange((Get-FfWin32Snapshot -Tag ('series_' + $i + '_snap')))
    if (-not $ci.ok -or -not $ci.hasTransparent) {
        Write-Host ('  Przerwano na cyklu ' + $i + ' (ok=' + $ci.ok + ' exTrans=' + $ci.hasTransparent + ' fgMatch=' + $ci.fgMatch + ' ul=' + $ci.ulCount + ')')
        break
    }
    $passCount++
    if ($i -lt 5) { Start-Sleep -Milliseconds 450 }
}

$log.Add('series_summary: mode=' + $winDirectMode + ' pass=' + $passCount + '/5')
$lookEnd = ([string](Read-Host ('4/4 Po ' + $passCount + ' cyklach: jak wyglada pastylka? [n=normalna zwinieta, s=szara, b=pasek, p=panel]'))).Trim().ToLowerInvariant()
$log.Add('series_end_look=' + $lookEnd)
if ($lookEnd -eq 'n') {
    $hvEnd = ([string](Read-Host '4b/4 Krotko najedz kursorem na pastylke (BEZ klikania) i zjedz. Co sie stalo? [o=tylko pasek i wraca do normalnej, n=otworzylo Notes, s=zostala szara]')).Trim().ToLowerInvariant()
    $log.Add('series_manual_hover=' + $hvEnd)
}

$text = ($log -join "`r`n") + "`r`n"
if ($OutFile) {
    $dir = Split-Path -Parent $OutFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
    [IO.File]::WriteAllText($OutFile, $text, [Text.UTF8Encoding]::new($false))
    Write-Host ''
    Write-Host ('Zapisano kompletny raport: ' + $OutFile)
}
