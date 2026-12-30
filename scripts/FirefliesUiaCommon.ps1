#requires -Version 5.1
# Shared UI Automation helpers for FirefliesCaptureWorker.ps1 and Restore-FirefliesState.ps1.
# ASCII-only source. Never writes transcript or clipboard text to disk, logs or stderr.
# Never moves the physical cursor, never clicks by screen coordinates, and never injects
# global synthetic input. Panel expand uses Notes TogglePattern; tabs use Invoke/SelectionItem;
# collapse uses window-targeted hover wake plus UIA Minimize InvokePattern (FF-011 fix
# verified 6/6 on Fireflies Desktop 2.0.10) with margin hover-exit, foreground restore,
# and safe Notes Toggle fallback.

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Initialize-FfCollapseWin32 {
    if ('FfUiaCollapseWin32' -as [type]) { return }
    Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FfUiaCollapseWin32 {
    [DllImport("user32.dll")] public static extern int CountClipboardFormats();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr w, IntPtr l, uint flags, uint ms, out UIntPtr result);
    public static bool Responsive(IntPtr h) {
        UIntPtr result;
        return h != IntPtr.Zero && SendMessageTimeout(h,0,UIntPtr.Zero,IntPtr.Zero,0x22,180,out result) != IntPtr.Zero;
    }
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromRect(ref RECT rect, uint flags);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hAfter, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr h, int nIndex);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr h, int nIndex);
    public static long GetExStyle(IntPtr h) {
        return IntPtr.Size == 8 ? GetWindowLongPtr64(h, -20).ToInt64() : (long)GetWindowLong32(h, -20);
    }
    public static bool RestoreFg(IntPtr targetHwnd) {
        if (targetHwnd == IntPtr.Zero || !IsWindow(targetHwnd)) return false;
        IntPtr curFg = GetForegroundWindow();
        if (curFg == targetHwnd) return true;
        if (SetForegroundWindow(targetHwnd) && GetForegroundWindow() == targetHwnd) return true;
        uint dummy;
        uint fgTid = curFg != IntPtr.Zero ? GetWindowThreadProcessId(curFg, out dummy) : 0;
        uint myTid = GetCurrentThreadId();
        uint tgtTid = GetWindowThreadProcessId(targetHwnd, out dummy);
        bool a1 = false, a2 = false;
        try {
            if (fgTid != 0 && fgTid != myTid) a1 = AttachThreadInput(myTid, fgTid, true);
            if (tgtTid != 0 && tgtTid != myTid && tgtTid != fgTid) a2 = AttachThreadInput(myTid, tgtTid, true);
            SetForegroundWindow(targetHwnd);
            BringWindowToTop(targetHwnd);
            return GetForegroundWindow() == targetHwnd;
        } finally {
            if (a2) AttachThreadInput(myTid, tgtTid, false);
            if (a1) AttachThreadInput(myTid, fgTid, false);
        }
    }
    public static void ScanCollapseTargets(IntPtr pillHwnd, int[] pids, bool skipRenderChild, out IntPtr underlay, out RECT uRect, out RECT dockRect, out bool hasDockRect, out int underlayCount, out IntPtr renderChild) {
        IntPtr u = IntPtr.Zero;
        RECT ur = new RECT();
        RECT dr = new RECT();
        bool hasDr = false;
        int count = 0;
        IntPtr rc = IntPtr.Zero;
        var sb = new StringBuilder(128);
        EnumWindows((h, l) => {
            uint pid = 0;
            GetWindowThreadProcessId(h, out pid);
            int ipid = (int)pid;
            bool matchPid = false;
            if (pids != null) {
                for (int i = 0; i < pids.Length; i++) {
                    if (pids[i] == ipid) { matchPid = true; break; }
                }
            }
            if (!matchPid || !IsWindowVisible(h)) return true;
            sb.Length = 0;
            if (GetClassName(h, sb, 128) > 0 && sb.ToString() == "FirefliesDockGlassUnderlay") {
                count++;
                RECT r;
                if (GetWindowRect(h, out r)) {
                    if (u == IntPtr.Zero) { u = h; ur = r; }
                    int height = r.B - r.T;
                    uint dpi = 96;
                    try { uint d = GetDpiForWindow(h); if (d > 0) dpi = d; } catch {}
                    int maxDockH = Math.Max(110, (int)Math.Ceiling(110.0 * dpi / 96.0));
                    if (!hasDr && height > 10 && height <= maxDockH) { dr = r; hasDr = true; }
                }
            }
            return true;
        }, IntPtr.Zero);
        if (!skipRenderChild && pillHwnd != IntPtr.Zero) {
            EnumChildWindows(pillHwnd, (ch, l) => {
                sb.Length = 0;
                if (GetClassName(ch, sb, 128) > 0 && sb.ToString() == "Chrome_RenderWidgetHostHWND" && rc == IntPtr.Zero) {
                    rc = ch;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }
        underlay = u; uRect = ur; dockRect = dr; hasDockRect = hasDr; underlayCount = count; renderChild = rc;
    }
}
"@
}

$script:FfAE = [System.Windows.Automation.AutomationElement]
$script:FfScope = [System.Windows.Automation.TreeScope]
$script:FfCT = [System.Windows.Automation.ControlType]
$script:FfSurfaceCond = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Stop recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Transcript'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Notes'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Search'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Copy'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Copy transcript'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Find in transcript'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Show transcript and AskFred'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Hide transcript and AskFred')
))
$script:FfLiveAssistCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Live Assist')
$script:FfLiveWindowCond = [System.Windows.Automation.OrCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Live Assist'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Fireflies.ai')
)
$script:FfShowControlsBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Show meeting controls'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
)
$script:FfOpenFirefliesBtnCond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Open Fireflies'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
))
$script:FfHideRecordingBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Hide. Recording continues'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
)
$script:FfBtnCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
$script:FfLiveTagCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'LIVE')
$script:FfDocCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Document)
$script:FfStopBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Stop recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
)
$script:FfStopEnabledCond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Stop recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
))
$script:FfRecordingBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
)
$script:FfRecordingEnabledCond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
))
$script:FfAnyStopEnabledCond = [System.Windows.Automation.OrCondition]::new(
    $script:FfStopEnabledCond,
    $script:FfRecordingEnabledCond
)
$script:FfResumeBtnCond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Resume'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
))
$script:FfGenNotesBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Generate Notes'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
)
$script:FfMinVisCond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Minimize'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsOffscreenProperty, $false),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
))
$script:FfStopCacheReq = [System.Windows.Automation.CacheRequest]::new()
$script:FfStopCacheReq.Add($script:FfAE::IsEnabledProperty)
$script:FfStopCacheReq.TreeScope = $script:FfScope::Element
$script:FfStopCacheReq.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
$script:FfHoverCond = [System.Windows.Automation.OrCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Stop recording'),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Minimize')
)
$script:FfStopAndMinCond = [System.Windows.Automation.OrCondition]::new($script:FfStopBtnCond, $script:FfMinVisCond)
$script:FfWindowCacheReq = [System.Windows.Automation.CacheRequest]::new()
$script:FfWindowCacheReq.Add($script:FfAE::ProcessIdProperty)
$script:FfWindowCacheReq.Add($script:FfAE::NameProperty)
$script:FfWindowCacheReq.Add($script:FfAE::IsOffscreenProperty)
$script:FfWindowCacheReq.Add($script:FfAE::NativeWindowHandleProperty)
$script:FfWindowCacheReq.TreeScope = $script:FfScope::Element
$script:FfWindowCacheReq.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
$script:FfMeetingIdHintCache = @{}
$script:FfScanRootCache = @{}
$script:FfSurfaceCacheRequest = [System.Windows.Automation.CacheRequest]::new()
$script:FfSurfaceCacheRequest.Add($script:FfAE::NameProperty)
$script:FfSurfaceCacheRequest.Add($script:FfAE::ControlTypeProperty)
$script:FfSurfaceCacheRequest.Add($script:FfAE::IsEnabledProperty)
$script:FfSurfaceCacheRequest.Add($script:FfAE::IsOffscreenProperty)
$script:FfSurfaceCacheRequest.TreeScope = $script:FfScope::Element
$script:FfSurfaceCacheRequest.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition

$script:FfTabBtnCond = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.OrCondition]::new(
        [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::TabItem),
        [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
    ),
    [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsOffscreenProperty, $false)
)

function Set-FfCachedScanRootFromElement {
    param($Window, $Element)
    try {
        if ($null -eq $Window -or $null -eq $Element) { return $null }
        if ([string]$Window.Current.Name -ne 'Fireflies.ai') { return $null }
        $docType = $script:FfCT::Document
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $doc = $Element
        while ($null -ne $doc -and $doc.Current.ControlType -ne $docType -and -not $doc.Equals($Window)) {
            $doc = $walker.GetParent($doc)
        }
        if ($null -ne $doc -and $doc.Current.ControlType -eq $docType) {
            $key = Get-FfRuntimeId $Window
            if ($key) {
                if ($script:FfScanRootCache.Count -gt 16) { $script:FfScanRootCache.Clear() }
                $script:FfScanRootCache[$key] = @{ root = $doc; until = [DateTime]::UtcNow.AddSeconds(10) }
            }
            return $doc
        }
    } catch { }
    return $null
}

function Resolve-FfSurfaceScanRoot {
    param($Window)
    try {
        if ([string]$Window.Current.Name -ne 'Fireflies.ai') { return $Window }
        $docType = $script:FfCT::Document
        $key = Get-FfRuntimeId $Window
        if ($key -and $script:FfScanRootCache.ContainsKey($key)) {
            $entry = $script:FfScanRootCache[$key]
            if ($null -ne $entry -and [DateTime]::UtcNow -lt $entry.until -and $null -ne $entry.root) {
                try {
                    if ($entry.root.Current.ControlType -eq $docType) { return $entry.root }
                } catch { }
            }
            $script:FfScanRootCache.Remove($key)
        }
        $stopEl = $Window.FindFirst($script:FfScope::Descendants, $script:FfAnyStopEnabledCond)
        if ($null -eq $stopEl) { $stopEl = $Window.FindFirst($script:FfScope::Descendants, $script:FfStopEnabledCond) }
        if ($null -eq $stopEl) { $stopEl = $Window.FindFirst($script:FfScope::Descendants, $script:FfStopBtnCond) }
        if ($null -eq $stopEl) { $stopEl = $Window.FindFirst($script:FfScope::Descendants, $script:FfRecordingBtnCond) }
        if ($null -eq $stopEl) { return $Window }
        $cachedDoc = Set-FfCachedScanRootFromElement -Window $Window -Element $stopEl
        if ($null -ne $cachedDoc) { return $cachedDoc }
    } catch { }
    return $Window
}

function Find-FfSurfaceBucketed {
    param($Window)
    $scanRoot = Resolve-FfSurfaceScanRoot -Window $Window
    $buttonType = $script:FfCT::Button
    $tabType = $script:FfCT::TabItem
    $editType = $script:FfCT::Edit
    $stops = [Collections.Generic.List[object]]::new()
    $recStops = [Collections.Generic.List[object]]::new()
    $transcript = [Collections.Generic.List[object]]::new()
    $notes = [Collections.Generic.List[object]]::new()
    $search = [Collections.Generic.List[object]]::new()
    $copy = [Collections.Generic.List[object]]::new()
    $showSidebar = [Collections.Generic.List[object]]::new()
    $hideSidebar = [Collections.Generic.List[object]]::new()
    $found = $null
    $activation = $script:FfSurfaceCacheRequest.Activate()
    try { $found = $scanRoot.FindAll($script:FfScope::Descendants, $script:FfSurfaceCond) } finally { $activation.Dispose() }
    foreach ($el in $found) {
        $name = [string]$el.Cached.Name
        $ct = $el.Cached.ControlType
        $onScreen = (-not [bool]$el.Cached.IsOffscreen)
        $vis = ([bool]$el.Cached.IsEnabled -and $onScreen)
        switch ($name) {
            'Stop recording' { if ($ct -eq $buttonType) { [void]$stops.Add($el) } }
            'Recording' { if ($ct -eq $buttonType) { [void]$recStops.Add($el) } }
            'Transcript' { if (($ct -eq $buttonType -or $ct -eq $tabType) -and $vis) { [void]$transcript.Add($el) } }
            'Notes' { if ([bool]$el.Cached.IsEnabled -and $null -ne (Get-FfToggle $el)) { [void]$notes.Add($el) } }
            'Search' { if ($ct -eq $buttonType -and $vis) { [void]$search.Add($el) } }
            'Find in transcript' { if ($ct -eq $editType -and $vis) { [void]$search.Add($el) } }
            'Copy' { if ($ct -eq $buttonType -and $vis) { [void]$copy.Add($el) } }
            'Copy transcript' { if ($ct -eq $buttonType -and $onScreen) { [void]$copy.Add($el) } }
            'Show transcript and AskFred' { if ($ct -eq $buttonType -and $vis) { [void]$showSidebar.Add($el) } }
            'Hide transcript and AskFred' { if ($ct -eq $buttonType -and $vis) { [void]$hideSidebar.Add($el) } }
        }
    }
    $effectiveStops = if ($stops.Count -gt 0) { $stops.ToArray() } else { $recStops.ToArray() }
    return @{
        scanRoot = $scanRoot
        stops = @($effectiveStops)
        transcript = @($transcript.ToArray())
        notes = @($notes.ToArray())
        search = @($search.ToArray())
        copy = @($copy.ToArray())
        showSidebar = @($showSidebar.ToArray())
        hideSidebar = @($hideSidebar.ToArray())
    }
}

function Test-FfActiveRecording {
    param(
        [int[]]$ProcessIds,
        [string]$ExpectedRecordingId = '',
        [string]$WindowId = '',
        [switch]$AllowDockedV2,
        [string]$ExpectedMeetingHint = ''
    )
    if (!$ProcessIds.Count) { return @{ ok = $false; code = 'fireflies_not_running' } }
    $windows = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds -WindowId $WindowId)
    if ($WindowId -and !$windows.Count) { return @{ ok = $false; code = 'target_gone' } }
    if (!$windows.Count) { return @{ ok = $false; code = 'no_active_recording' } }
    if ($windows.Count -gt 1) { return @{ ok = $false; code = 'multiple_windows' } }
    $stops = $null
    $recStops = $null
    $stopAct = $script:FfStopCacheReq.Activate()
    try {
        $stops = @($windows[0].FindAll($script:FfScope::Descendants, $script:FfStopBtnCond))
        if (!$stops.Count) {
            $recStops = @($windows[0].FindAll($script:FfScope::Descendants, $script:FfRecordingBtnCond))
        }
    } finally { $stopAct.Dispose() }
    if ($stops -and $stops.Count -gt 0) {
        if ($stops.Count -gt 1) { return @{ ok = $false; code = 'multiple_controls' } }
        if (-not [bool]$stops[0].Cached.IsEnabled) { return @{ ok = $false; code = 'no_active_recording' } }
        $rid = Get-FfRuntimeId $stops[0]
        if ($ExpectedRecordingId -and $rid -ne $ExpectedRecordingId) {
            return @{ ok = $false; code = 'source_changed' }
        }
        return @{ ok = $true; code = $null; windowId = (Get-FfRuntimeId $windows[0]); recordingId = $rid }
    }
    if ($recStops -and $recStops.Count -gt 0) {
        if ($recStops.Count -gt 1) { return @{ ok = $false; code = 'multiple_controls' } }
        if (-not [bool]$recStops[0].Cached.IsEnabled) { return @{ ok = $false; code = 'no_active_recording' } }
        $rid = Get-FfRuntimeId $recStops[0]
        if ($AllowDockedV2) {
            if ($ExpectedMeetingHint) {
                $curHint = Get-FfExplicitMeetingIdHint -Window $windows[0]
                if ($curHint -and $curHint -ne $ExpectedMeetingHint) {
                    return @{ ok = $false; code = 'source_changed' }
                }
            }
            return @{ ok = $true; code = $null; windowId = (Get-FfRuntimeId $windows[0]); recordingId = $rid }
        }
        if ($ExpectedRecordingId -and $rid -ne $ExpectedRecordingId) {
            return @{ ok = $false; code = 'source_changed' }
        }
        return @{ ok = $true; code = $null; windowId = (Get-FfRuntimeId $windows[0]); recordingId = $rid }
    }
    if ($AllowDockedV2 -and (Test-FfDockedOpenFirefliesPill -Window $windows[0]) -and -not (Test-FfPausedRecording -Window $windows[0])) {
        if ($ExpectedMeetingHint) {
            $curHint = Get-FfExplicitMeetingIdHint -Window $windows[0]
            if ($curHint -and $curHint -ne $ExpectedMeetingHint) {
                return @{ ok = $false; code = 'source_changed' }
            }
        }
        return @{ ok = $true; code = $null; windowId = (Get-FfRuntimeId $windows[0]); recordingId = 'docked:open_fireflies' }
    }
    return @{ ok = $false; code = 'no_active_recording' }
}

$script:FfLastOpenLiveWindow = $null

function Get-FfProcessIds {
    @(Get-Process -Name Fireflies -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
}

function Test-FfPillReturned {
    param([int[]]$ProcessIds)
    $pillCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, 'Live Assist')
    $cond = [System.Windows.Automation.AndCondition]::new((New-FfPidCondition -ProcessIds $ProcessIds),$pillCond)
    $found = @($script:FfAE::RootElement.FindAll($script:FfScope::Children,$cond))
    if ($found.Count -ne 1) { return $false }
    $h = [IntPtr][int64]$found[0].Current.NativeWindowHandle
    if (!$h -or ![FfUiaCollapseWin32]::IsWindowVisible($h) -or [FfUiaCollapseWin32]::IsIconic($h)) { return $false }
    $rect = New-Object FfUiaCollapseWin32+RECT
    if (![FfUiaCollapseWin32]::GetWindowRect($h,[ref]$rect) -or [FfUiaCollapseWin32]::MonitorFromRect([ref]$rect,0) -eq [IntPtr]::Zero) { return $false }
    if (!(Test-FfDockedOpenFirefliesPill -Window $found[0])) {return $false}
    if (![FfUiaCollapseWin32]::Responsive($h) -or (Test-FfPausedRecording -Window $found[0])) {return $false}
    $script:FfReturnedPill=$found[0]
    return $true
}

function Invoke-FfMinimizeLiveWindow {
    param([int[]]$ProcessIds)
    $lease = $script:FfHideLease
    $script:FfHideLease = $null
    try {
        if (!$lease -or ([DateTime]::UtcNow - $lease.at).TotalSeconds -gt 4) { return @{ok=$false;code='no_hide_target'} }
        $ids = @(Get-FfProcessIds)
        if ($lease.target.pid -notin $ids) { return @{ok=$false;code='target_gone'} }
        Initialize-FfCollapseWin32
        $hwnd = $lease.handle
        $now = Get-FfObservation -ProcessIds $ids -WindowId $lease.target.windowId -SkipMissingProbe
        if (!$now.ok -or !(Test-FfSameTarget $now.target $lease.target) -or
            !(Test-FfSameState $now.state $lease.before) -or
            $now.window.Current.Name -ne 'Fireflies.ai' -or
            [IntPtr][int64]$now.window.Current.NativeWindowHandle -ne $hwnd) {
            return @{ok=$false;code='hide_target_changed'}
        }
        $rect = New-Object FfUiaCollapseWin32+RECT
        if (![FfUiaCollapseWin32]::GetWindowRect($hwnd,[ref]$rect) -or
            ($rect.R-$rect.L) -lt 300 -or ($rect.R-$rect.L) -gt ($rect.B-$rect.T)) {
            return @{ok=$false;code='not_sidebar'}
        }
        # SW_SHOWMINNOACTIVE. Never move or click the pointer or stop recording.
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $retried = $false
        $requested = $false
        do {
            $hidden = [FfUiaCollapseWin32]::IsIconic($hwnd) -or ![FfUiaCollapseWin32]::IsWindowVisible($hwnd)
            if ($hidden) {
                if (Test-FfPillReturned @($lease.target.pid)) { return @{ok=$true;code=$null} }
            } elseif (!$requested -or (!$retried -and $watch.ElapsedMilliseconds -ge 380)) {
                if ($watch.ElapsedMilliseconds -ge 380) { $retried=$true }
                [uint32]$owner=0
                [void][FfUiaCollapseWin32]::GetWindowThreadProcessId($hwnd,[ref]$owner)
                if ($owner -ne $lease.target.pid -or !$now.stop.Current.IsEnabled -or
                    (Get-FfRuntimeId $now.stop) -ne $lease.target.recordingId) { return @{ok=$false;code='hide_target_changed'} }
                $requested = $true
                [void][FfUiaCollapseWin32]::ShowWindowAsync($hwnd,7)
            }
            Start-Sleep -Milliseconds 55
        } while ($watch.ElapsedMilliseconds -lt 1150)
        return @{ok=$false;code=$(if ($hidden) {'pill_unconfirmed'} else {'sidebar_visible'})}
    } catch { return @{ok=$false;code='minimize_failed'} }
}

function Get-FfRuntimeId {
    param($Element)
    return ($Element.GetRuntimeId() -join '.')
}

# FF-060: Read-only probe for any explicit Fireflies URL/UUID exposed on non-speech window/hyperlink elements.
# Never reads or emits raw speech text. Returns empty string if UIA exposes no cloud meeting identifier.
function Get-FfExplicitMeetingIdHint {
    param($Window, [string]$CacheKey = '')
    if ($null -eq $Window) { return '' }
    $effectiveKey = $CacheKey
    if ($effectiveKey -match '^([^|]+)\|') { $effectiveKey = 'win:' + $Matches[1] }
    if ($effectiveKey -and $script:FfMeetingIdHintCache.ContainsKey($effectiveKey)) {
        $entry = $script:FfMeetingIdHintCache[$effectiveKey]
        if ($entry.hint -or ([DateTime]::UtcNow -lt $entry.until)) { return [string]$entry.hint }
    }
    $foundHint = ''
    try {
        $autoId = [string]$Window.Current.AutomationId
        if ($autoId -match '([A-Za-z0-9_-]{12,48})' -and $autoId -notmatch '^(?:Chrome|Root|LiveAssist|Electron)') {
            if ($autoId -match '^[0-9A-Za-z]{20,36}$' -or $autoId -match '^[a-fA-F0-9-]{36}$') {
                $foundHint = $Matches[0]
            }
        }
        if (-not $foundHint) {
            $hintRoot = Resolve-FfSurfaceScanRoot -Window $Window
            $hlCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Hyperlink)
            $links = @($hintRoot.FindAll($script:FfScope::Descendants, $hlCond))
            foreach ($lnk in $links) {
                $cand = [string]$lnk.Current.Name
                if ($cand -match 'fireflies\.ai/(?:view|live)/([A-Za-z0-9_-]{8,64})') { $foundHint = $Matches[1]; break }
                $vp = $null
                if ($lnk.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                    $val = [string]$vp.Current.Value
                    if ($val -match 'fireflies\.ai/(?:view|live)/([A-Za-z0-9_-]{8,64})') { $foundHint = $Matches[1]; break }
                }
            }
        }
    } catch { }
    if ($effectiveKey) {
        if ($script:FfMeetingIdHintCache.Count -gt 32) { $script:FfMeetingIdHintCache.Clear() }
        $script:FfMeetingIdHintCache[$effectiveKey] = @{ hint = $foundHint; until = [DateTime]::UtcNow.AddSeconds(60) }
    }
    return $foundHint
}

function Test-FfVisible {
    param($Element)
    try { return ([bool]$Element.Current.IsEnabled -and -not [bool]$Element.Current.IsOffscreen) } catch { return $false }
}

function Find-FfNamed {
    param($Root, [string]$Name)
    $condition = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::NameProperty, $Name)
    return @($Root.FindAll($script:FfScope::Descendants, $condition))
}

function Get-FfToggle {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { return $pattern }
    return $null
}

function Test-FfSelected {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
        return [bool]$pattern.Current.IsSelected
    }
    $tog = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tog)) {
        return ([int]$tog.Current.ToggleState -eq 1)
    }
    return $false
}

function Invoke-FfElement {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); return $true }
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); return $true }
    return $false
}

function New-FfPidCondition {
    param([int[]]$ProcessIds)
    if ($null -eq $ProcessIds -or $ProcessIds.Count -eq 0) { return $null }
    if ($ProcessIds.Count -eq 1) {
        return [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ProcessIdProperty, [int]$ProcessIds[0])
    }
    $conds = New-Object 'System.Collections.Generic.List[System.Windows.Automation.Condition]'
    foreach ($pidVal in $ProcessIds) {
        [void]$conds.Add([System.Windows.Automation.PropertyCondition]::new($script:FfAE::ProcessIdProperty, [int]$pidVal))
    }
    return [System.Windows.Automation.OrCondition]::new($conds.ToArray())
}

function Get-FfLiveAssistWindows {
    param([int[]]$ProcessIds, [string]$WindowId = '')
    $pidCond = New-FfPidCondition -ProcessIds $ProcessIds
    if ($null -eq $pidCond) { return @() }
    $searchCond = [System.Windows.Automation.AndCondition]::new($pidCond, $script:FfLiveWindowCond)
    $foundWins = $null
    $winAct = $script:FfWindowCacheReq.Activate()
    try { $foundWins = $script:FfAE::RootElement.FindAll($script:FfScope::Children, $searchCond) } finally { $winAct.Dispose() }
    $all = @($foundWins)
    if ($WindowId) {
        $byId = @($all | Where-Object { (Get-FfRuntimeId $_) -eq $WindowId })
        $visById = @($byId | Where-Object { -not $_.Cached.IsOffscreen })
        if ($visById.Count -gt 0 -or $byId.Count -eq 0) { return $visById }
        $all = $byId
    }
    $laAll = @($all | Where-Object { [string]$_.Cached.Name -eq 'Live Assist' })
    $laVisible = @($laAll | Where-Object { -not $_.Cached.IsOffscreen })
    if ($laVisible.Count -eq 0 -and $laAll.Count -gt 0) {
        # Collapsed Fireflies 2.x overlay can sit at Top=-12 with WS_EX_TRANSPARENT; if UIA marks
        # it IsOffscreen, confirm via Win32 visibility and physical bounds instead of failing closed.
        Initialize-FfCollapseWin32
        $prevDpi = [IntPtr]::Zero
        try {
            try { $prevDpi = [FfUiaCollapseWin32]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) } catch { $prevDpi = [IntPtr]::Zero }
            $win32Visible = @()
            foreach ($w in $laAll) {
                try {
                    $h = [IntPtr]::new([int]$w.Cached.NativeWindowHandle)
                    if ($h -eq [IntPtr]::Zero -or -not [FfUiaCollapseWin32]::IsWindowVisible($h)) { continue }
                    $r = New-Object FfUiaCollapseWin32+RECT
                    if ([FfUiaCollapseWin32]::GetWindowRect($h, [ref]$r) -and
                        ($r.R - $r.L) -ge 100 -and ($r.B - $r.T) -ge 40 -and
                        [FfUiaCollapseWin32]::MonitorFromRect([ref]$r, 0) -ne [IntPtr]::Zero) {
                        $win32Visible += $w
                    }
                } catch { }
            }
            $laVisible = $win32Visible
        } finally {
            if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfUiaCollapseWin32]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
        }
    }
    if ($WindowId) {
        $ffById = @($all | Where-Object { [string]$_.Cached.Name -eq 'Fireflies.ai' -and -not $_.Cached.IsOffscreen })
        return @($laVisible + $ffById)
    }
    if ($laVisible.Count -eq 1 -and (Test-FfDockedOpenFirefliesPill -Window $laVisible[0])) {
        # In Fireflies 2.1.2 Electron reparents live_window into the docked Live Assist bar on blur;
        # avoid scanning the background Fireflies.ai workspace Dashboard DOM (saves ~50-80 ms per probe).
        return $laVisible
    }
    $ffLive = @()
    $ffCandidates = @($all | Where-Object { [string]$_.Cached.Name -eq 'Fireflies.ai' -and -not $_.Cached.IsOffscreen })
    foreach ($w in $ffCandidates) {
        $stopEl = $w.FindFirst($script:FfScope::Descendants, $script:FfAnyStopEnabledCond)
        if ($null -ne $stopEl) {
            [void](Set-FfCachedScanRootFromElement -Window $w -Element $stopEl)
            $ffLive += $w
        }
    }
    if ($laVisible.Count -eq 1 -and $ffLive.Count -eq 0) { return $laVisible }
    if ($laVisible.Count -eq 0 -and $ffLive.Count -eq 1) { return $ffLive }
    return @($laVisible + $ffLive)
}

# Detect Fireflies 2.0.13 active-recording launchers inside main 'Fireflies.ai' window
# when 'Live Assist' is closed and the resting Talk pill controls are inert/unmounted.
function Find-FfMainOpenLiveState {
    param($Window)
    $result = @{ hasRecording = $false; targets = @() }
    if ($null -eq $Window) { return $result }
    $btns = $null
    $activation = $script:FfSurfaceCacheRequest.Activate()
    try { $btns = $Window.FindAll($script:FfScope::Descendants, $script:FfBtnCond) } finally { $activation.Dispose() }
    if ($null -eq $btns) { return $result }
    $hasTakeNotes = $false
    $timerAny = $null
    $timerEnabledVis = $null
    $timerEnabledAny = $null
    $viewNotesVis = $null
    $viewNotesAny = $null
    foreach ($b in $btns) {
        $bName = ''
        try { $bName = ([string]$b.Cached.Name).Trim() } catch { $bName = '' }
        if ($bName -ceq 'Take Notes') {
            $hasTakeNotes = $true
        } elseif ($bName -ceq 'View Notes') {
            if ($b.Cached.IsEnabled) {
                if ($null -eq $viewNotesAny) { $viewNotesAny = $b }
                if (-not $b.Cached.IsOffscreen -and $null -eq $viewNotesVis) { $viewNotesVis = $b }
            }
        } elseif ($bName -match '^\d{1,2}:\d{2}(:\d{2})?$') {
            if ($null -eq $timerAny) { $timerAny = $b }
            if ($b.Cached.IsEnabled) {
                if ($null -eq $timerEnabledAny) { $timerEnabledAny = $b }
                if (-not $b.Cached.IsOffscreen -and $null -eq $timerEnabledVis) { $timerEnabledVis = $b }
            }
        }
    }
    if ($hasTakeNotes) { return $result }
    $hasLiveTag = $false
    if ($null -ne $viewNotesAny) {
        try { $hasLiveTag = ($null -ne $Window.FindFirst($script:FfScope::Descendants, $script:FfLiveTagCond)) } catch { $hasLiveTag = $false }
    }
    if ($null -eq $timerAny -and -not $hasLiveTag) { return $result }
    $result.hasRecording = $true
    $targets = New-Object 'System.Collections.Generic.List[object]'
    if ($null -ne $timerEnabledVis) { [void]$targets.Add($timerEnabledVis) }
    elseif ($null -ne $timerEnabledAny) { [void]$targets.Add($timerEnabledAny) }
    if ($hasLiveTag) {
        if ($null -ne $viewNotesVis) { [void]$targets.Add($viewNotesVis) }
        elseif ($null -ne $viewNotesAny) { [void]$targets.Add($viewNotesAny) }
    }
    $result.targets = $targets.ToArray()
    return $result
}

function Test-FfPausedRecording {
    param($Window)
    if ($null -eq $Window) { return $false }
    try {
        if ($null -eq $Window.FindFirst($script:FfScope::Descendants, $script:FfResumeBtnCond)) { return $false }
        return ($null -ne $Window.FindFirst($script:FfScope::Descendants, $script:FfGenNotesBtnCond))
    } catch { return $false }
}

# Why no visible Live Assist window was found. Returns a short code only (never a window title):
# no_window, window_offscreen, live_panel_closed,windows=N, recording_paused,windows=N, no_assist_window,windows=N or probe_failed.
function Get-FfNoWindowDetail {
    param([int[]]$ProcessIds)
    try {
        $all = @($script:FfAE::RootElement.FindAll($script:FfScope::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
            $_.Current.ProcessId -in $ProcessIds
        })
        if (!$all.Count) { return 'no_window' }
        if (@($all | Where-Object { [string]$_.Current.Name -eq 'Live Assist' }).Count) { return 'window_offscreen' }
        $hasShowControls = $false
        $hasPaused = $false
        $smallWins = @()
        $mainWins = @()
        foreach ($w in $all) {
            $wTitle = ''
            try { $wTitle = [string]$w.Current.Name } catch { $wTitle = '' }
            if ($wTitle -eq 'Fireflies.ai') { $mainWins += $w } else { $smallWins += $w }
        }
        foreach ($w in @($smallWins + $mainWins)) {
            try {
                if ($null -ne $w.FindFirst($script:FfScope::Descendants, $script:FfShowControlsBtnCond)) {
                    $hasShowControls = $true
                    break
                }
            } catch { }
        }
        if (-not $hasShowControls) {
            foreach ($w in $mainWins) {
                try {
                    if (Test-FfPausedRecording -Window $w) {
                        $hasPaused = $true
                        break
                    }
                    $mainLive = Find-FfMainOpenLiveState -Window $w
                    if ($mainLive.hasRecording) {
                        $hasShowControls = $true
                        break
                    }
                } catch { }
            }
        }
        if ($hasShowControls) { return ('live_panel_closed,windows=' + $all.Count) }
        if ($hasPaused) { return ('recording_paused,windows=' + $all.Count) }
        return ('no_assist_window,windows=' + $all.Count)
    } catch { return 'probe_failed' }
}

function Find-FfSurfaceNamedFallback {
    param($Window)
    $scanRoot = Resolve-FfSurfaceScanRoot -Window $Window
    $buttonType = $script:FfCT::Button
    $tabType = $script:FfCT::TabItem
    $editType = $script:FfCT::Edit
    $stops = @(Find-FfNamed $scanRoot 'Stop recording' | Where-Object { $_.Current.ControlType -eq $buttonType })
    if (!$stops.Count) {
        $stops = @(Find-FfNamed $scanRoot 'Recording' | Where-Object { $_.Current.ControlType -eq $buttonType })
    }
    $transcript = @(Find-FfNamed $scanRoot 'Transcript' | Where-Object {
        ($_.Current.ControlType -eq $buttonType -or $_.Current.ControlType -eq $tabType) -and (Test-FfVisible $_)
    })
    $notes = @(Find-FfNamed $scanRoot 'Notes' | Where-Object { $_.Current.IsEnabled -and $null -ne (Get-FfToggle $_) })
    $search = @(
        @(Find-FfNamed $scanRoot 'Search' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) }) +
        @(Find-FfNamed $scanRoot 'Find in transcript' | Where-Object { $_.Current.ControlType -eq $editType -and (Test-FfVisible $_) })
    )
    $copy = @(
        @(Find-FfNamed $scanRoot 'Copy' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) }) +
        @(Find-FfNamed $scanRoot 'Copy transcript' | Where-Object { $_.Current.ControlType -eq $buttonType -and -not [bool]$_.Current.IsOffscreen })
    )
    $showSidebar = @(Find-FfNamed $scanRoot 'Show transcript and AskFred' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) })
    $hideSidebar = @(Find-FfNamed $scanRoot 'Hide transcript and AskFred' | Where-Object { $_.Current.ControlType -eq $buttonType -and (Test-FfVisible $_) })
    return @{ scanRoot = $scanRoot; stops = $stops; transcript = $transcript; notes = $notes; search = $search; copy = $copy; showSidebar = $showSidebar; hideSidebar = $hideSidebar }
}

function Get-FfStopMissingProbe {
    param($Window, [int[]]$ProcessIds)
    try {
        Initialize-FfCollapseWin32
        $prevDpi = [IntPtr]::Zero
        $sz = '0x0'
        try {
            $prevDpi = [FfUiaCollapseWin32]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
            $hw = [IntPtr]::new([int]$Window.Current.NativeWindowHandle)
            $rc = New-Object FfUiaCollapseWin32+RECT
            if ($hw -ne [IntPtr]::Zero -and [FfUiaCollapseWin32]::GetWindowRect($hw, [ref]$rc)) {
                $sz = ([string]($rc.R - $rc.L)) + 'x' + ([string]($rc.B - $rc.T))
            }
        } catch { } finally {
            if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfUiaCollapseWin32]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
        }
        $btCond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::ControlTypeProperty, $script:FfCT::Button)
        $btnCnt = @($Window.FindAll($script:FfScope::Descendants, $btCond)).Count
        $srCnt = @(Find-FfNamed $Window 'Stop recording').Count
        $rcCnt = @(Find-FfNamed $Window 'Recording').Count
        $nCnt = @(Find-FfNamed $Window 'Notes').Count
        $trCnt = @(Find-FfNamed $Window 'Transcript').Count
        $laAll = @($script:FfAE::RootElement.FindAll($script:FfScope::Children, $script:FfLiveAssistCond) | Where-Object {
            $_.Current.ProcessId -in $ProcessIds
        }).Count
        return ('sz=' + $sz + ',w=' + $laAll + ',b=' + $btnCnt + ',sr=' + $srCnt + ',rc=' + $rcCnt + ',n=' + $nCnt + ',t=' + $trCnt)
    } catch { return 'probe=err' }
}

function Invoke-FfHoverWake {
    param([int[]]$ProcessIds, [switch]$Leave, [switch]$Alt)
    try {
        $wins = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds)
        if ($wins.Count -ne 1) { return $false }
        $h = [IntPtr]::new([int]$wins[0].Current.NativeWindowHandle)
        if ($h -eq [IntPtr]::Zero) { return $false }
        $t = Get-FfCollapseTargets -PillHwnd $h -ProcessIds $ProcessIds
        if ($t.renderChild -eq [IntPtr]::Zero) { return $false }
        if ($Alt) {
            $pr = New-Object FfUiaCollapseWin32+RECT
            if (-not [FfUiaCollapseWin32]::GetWindowRect($h, [ref]$pr) -or ($pr.R - $pr.L) -le 40) { return $false }
            return (Send-FfWindowHoverMessage -Hwnd $t.renderChild -ScreenX ($pr.L + [int](($pr.R - $pr.L) / 2)) -ScreenY ($pr.T + 28) -Leave:$Leave)
        }
        $anchor = Get-FfCollapsedPillAnchor -Window $wins[0] -ProcessIds $ProcessIds
        if ($null -eq $anchor) { return $false }
        return (Send-FfWindowHoverMessage -Hwnd $t.renderChild -ScreenX $anchor.x -ScreenY $anchor.y -Leave:$Leave)
    } catch { return $false }
}

# Observe the Live Assist window without changing it.
# Returns @{ok; code; detail; probe; window; target; state; stop; notes; transcript}
function Resolve-FfTabListScope {
    param($Window, $TranscriptElement)
    if ($null -eq $TranscriptElement) { return $null }
    $tabWalker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $curTabParent = $tabWalker.GetParent($TranscriptElement)
    for ($up = 0; $up -lt 3 -and $null -ne $curTabParent -and -not $curTabParent.Equals($Window); $up++) {
        $candAct = $script:FfSurfaceCacheRequest.Activate()
        $candBtns = $null
        try { $candBtns = $curTabParent.FindAll($script:FfScope::Descendants, $script:FfTabBtnCond) } finally { $candAct.Dispose() }
        if ($null -ne $candBtns -and $candBtns.Count -ge 2) {
            return @{ scope = $curTabParent; buttons = $candBtns }
        }
        $curTabParent = $tabWalker.GetParent($curTabParent)
    }
    return $null
}

function Get-FfObservation {
    param([int[]]$ProcessIds, [string]$WindowId = '', [switch]$SkipTabName, [switch]$SkipMissingProbe)
    if (!$ProcessIds.Count) { return @{ok = $false; code = 'fireflies_not_running' } }
    $fastWinId = $WindowId
    $usedOpenHint = $false
    if (-not $fastWinId -and $null -ne $script:FfLastOpenLiveWindow) {
        $openedSurface=$script:FfLastOpenLiveWindow
        $hintAge = ([DateTime]::UtcNow - $script:FfLastOpenLiveWindow.at).TotalMilliseconds
        $hintId = [string]$script:FfLastOpenLiveWindow.windowId
        $script:FfLastOpenLiveWindow = $null
        if ($hintAge -ge 0 -and $hintAge -le 600 -and $hintId) {
            $fastWinId = $hintId
            $usedOpenHint = $true
        }
    }
    $windows = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds -WindowId $fastWinId)
    if ($usedOpenHint -and !$windows.Count) {
        $windows = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds -WindowId $WindowId)
    }
    if ($WindowId -and !$windows.Count) { return @{ok = $false; code = 'target_gone' } }
    if (!$windows.Count) { return @{ok = $false; code = 'no_active_recording'; detail = (Get-FfNoWindowDetail $ProcessIds) } }
    if ($windows.Count -gt 1) { return @{ok = $false; code = 'multiple_windows' } }
    $window = $windows[0]
    $buttonType = $script:FfCT::Button
    $tabType = $script:FfCT::TabItem
    # A confirmed compact dock has no transcript surface to enumerate.
    if ($SkipMissingProbe -and !$WindowId -and !$usedOpenHint -and
        $window.Cached.Name -eq 'Live Assist' -and (Test-FfDockedOpenFirefliesPill -Window $window) -and
        !(Test-FfPausedRecording -Window $window)) {
        return @{ok=$false; code='no_active_recording'; detail='live_panel_closed'; probe='dock=open_fireflies'}
    }
    # Reuse only control references from this open, never the text or prior state.
    $buckets=$null
    if ($usedOpenHint -and $openedSurface.surface -and $openedSurface.stopId -and
        ([DateTime]::UtcNow-$openedSurface.at).TotalMilliseconds -lt 350) {
        try {
            $candidate=$openedSurface.surface
            $liveStop=$window.FindFirst($script:FfScope::Descendants,$script:FfAnyStopEnabledCond)
            if ($liveStop -and $liveStop.Equals($candidate.stops[0]) -and
                (Get-FfRuntimeId $liveStop) -eq $openedSurface.stopId -and
                (Get-FfRuntimeId $window) -eq $openedSurface.windowId -and
                $candidate.transcript.Count -eq 1 -and $candidate.transcript[0].Current.IsEnabled -and
                !$candidate.transcript[0].Current.IsOffscreen) { $buckets=$candidate }
        } catch { $buckets=$null }
    }
    if (!$buckets) { $buckets = Find-FfSurfaceBucketed -Window $window }
    if (!$buckets.stops.Count) {
        # Fast-path docked 2.1.2 Live Assist pill before running the 10-scan named fallback.
        if (Test-FfDockedOpenFirefliesPill -Window $window) {
            $dockProbe = $(if ($SkipMissingProbe) { 'dock=open_fireflies' } else { 'dock=open_fireflies,' + (Get-FfStopMissingProbe -Window $window -ProcessIds $ProcessIds) })
            return @{ok = $false; code = 'no_active_recording'; detail = 'live_panel_closed'; probe = $dockProbe }
        }
        $fallback = Find-FfSurfaceNamedFallback -Window $window
        if ($fallback.stops.Count) { $buckets = $fallback }
    }
    $stops = $buckets.stops
    if (!$stops.Count) {
        if (Test-FfPausedRecording -Window $window) {
            return @{ok = $false; code = 'no_active_recording'; detail = 'recording_paused'; probe = $(if ($SkipMissingProbe) { '' } else { (Get-FfStopMissingProbe -Window $window -ProcessIds $ProcessIds) }) }
        }
        return @{ok = $false; code = 'no_active_recording'; detail = 'no_stop_button'; probe = $(if ($SkipMissingProbe) { '' } else { (Get-FfStopMissingProbe -Window $window -ProcessIds $ProcessIds) }) }
    }
    if ($stops.Count -gt 1) { return @{ok = $false; code = 'multiple_controls' } }
    if (!$stops[0].Current.IsEnabled) { return @{ok = $false; code = 'no_active_recording'; detail = 'stop_disabled' } }
    $transcript = $buckets.transcript
    $notes = $buckets.notes
    $search = $buckets.search
    $copy = $buckets.copy
    $showSidebar = $buckets.showSidebar
    $hideSidebar = $buckets.hideSidebar
    if ($transcript.Count -gt 1 -or $notes.Count -gt 1 -or $search.Count -gt 1 -or $copy.Count -gt 1) {
        return @{ok = $false; code = 'multiple_controls'; detail = ('t=' + $transcript.Count + ',n=' + $notes.Count + ',search=' + $search.Count + ',copy=' + $copy.Count) }
    }
    $panel = $null; $tab = 'none'; $tabName = $null
    if ($transcript.Count -eq 1) {
        $panel = 'expanded'
        if ($search.Count -eq 1 -and $copy.Count -eq 1) {
            $tab = 'transcript'
        } else {
            $tab = 'other'
            if (-not $SkipTabName) {
                # Identify the visible selected tab only when it is unambiguous.
                # Scope first to the Transcript tab list ancestor so secondary tab bars
                # in Fireflies.ai (e.g. Notes views: AI Notes / My Notes) do not mask AskFred.
                $tabBtns = $null
                $scopedTabs = Resolve-FfTabListScope -Window $window -TranscriptElement $transcript[0]
                if ($null -ne $scopedTabs) {
                    $tabBtns = $scopedTabs.buttons
                } else {
                    $scanRoot = if ($null -ne $buckets.scanRoot) { $buckets.scanRoot } else { Resolve-FfSurfaceScanRoot -Window $window }
                    $tabAct = $script:FfSurfaceCacheRequest.Activate()
                    try { $tabBtns = $scanRoot.FindAll($script:FfScope::Descendants, $script:FfTabBtnCond) } finally { $tabAct.Dispose() }
                }
                $selected = @($tabBtns | Where-Object {
                    [bool]$_.Cached.IsEnabled -and -not [bool]$_.Cached.IsOffscreen -and
                    (Test-FfSelected $_) -and $_.Cached.Name -ne 'Transcript' -and
                    $_.Cached.Name.Length -gt 0 -and $_.Cached.Name.Length -le 40
                })
                if ($selected.Count -eq 1) {
                    $tabName = [string]$selected[0].Cached.Name
                } elseif ($selected.Count -eq 0 -and (Test-FfSelected $transcript[0])) {
                    $tabName = 'Transcript'
                }
            }
        }
    } elseif ($search.Count -eq 1 -and $copy.Count -eq 1 -and !$notes.Count) {
        $panel = 'expanded'
        $tab = 'transcript'
    } elseif ($notes.Count -eq 1 -and !$search.Count -and !$copy.Count) {
        $panel = 'collapsed'
    } elseif ($null -ne $showSidebar -and $showSidebar.Count -eq 1 -and !$search.Count -and !$copy.Count) {
        $panel = 'collapsed'
    } else {
        return @{ok = $false; code = 'panel_state_unknown' }
    }
    return @{
        ok = $true
        window = $window
        buckets = $buckets
        searchCount = $search.Count
        copyCount = $copy.Count
        stop = $stops[0]
        notes = $(if ($notes.Count) { $notes[0] } else { $null })
        showSidebar = $(if ($showSidebar -and $showSidebar.Count -eq 1) { $showSidebar[0] } else { $null })
        hideSidebar = $(if ($hideSidebar -and $hideSidebar.Count -eq 1) { $hideSidebar[0] } else { $null })
        transcript = $(if ($transcript.Count) { $transcript[0] } else { $null })
        target = [ordered]@{ pid = [int]$window.Current.ProcessId; windowId = (Get-FfRuntimeId $window); recordingId = (Get-FfRuntimeId $stops[0]) }
        state = [ordered]@{ panel = $panel; tab = $tab; tabName = $tabName }
    }
}

function Test-FfSameState {
    param($A, $B)
    if ($null -eq $A -or $null -eq $B) { return $false }
    if ([string]$A.panel -ne [string]$B.panel -or [string]$A.tab -ne [string]$B.tab) { return $false }
    if ($A.tabName -and $B.tabName -and [string]$A.tabName -ne [string]$B.tabName) { return $false }
    return $true
}

function Test-FfSameTarget {
    param($A, $B)
    return ($null -ne $A -and $null -ne $B -and [int]$A.pid -eq [int]$B.pid -and
        [string]$A.windowId -eq [string]$B.windowId -and [string]$A.recordingId -eq [string]$B.recordingId)
}

# Poll until the observed state matches $Want or the time limit passes.
function Wait-FfState {
    param([int[]]$ProcessIds, [string]$WindowId, $Want, [int]$TimeoutMs = 4000)
    $end = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(200, $TimeoutMs))
    $delays = @(15, 25, 45, 75, 120)
    $step = 0
    do {
        Start-Sleep -Milliseconds $delays[[Math]::Min($step, 4)]
        $step++
        $now = Get-FfObservation -ProcessIds $ProcessIds -WindowId $WindowId -SkipMissingProbe
        if ($now.ok -and (Test-FfSameState $now.state $Want)) { return $now }
    } while ([DateTime]::UtcNow -lt $end)
    return $null
}

function Get-FfCollapseTargets {
    param([IntPtr]$PillHwnd, [int[]]$ProcessIds, [switch]$SkipRenderChild)
    Initialize-FfCollapseWin32
    $u = [IntPtr]::Zero
    $ur = New-Object FfUiaCollapseWin32+RECT
    $dr = New-Object FfUiaCollapseWin32+RECT
    $hasDr = $false
    $cnt = 0
    $rc = [IntPtr]::Zero
    [FfUiaCollapseWin32]::ScanCollapseTargets($PillHwnd, $ProcessIds, [bool]$SkipRenderChild, [ref]$u, [ref]$ur, [ref]$dr, [ref]$hasDr, [ref]$cnt, [ref]$rc)
    return @{
        underlay = $u
        uRect = $(if ($u -ne [IntPtr]::Zero) { $ur } else { $null })
        dockRect = $(if ($hasDr) { $dr } else { $null })
        underlayCount = $cnt
        renderChild = $rc
    }
}

function Get-FfCollapsedPillAnchor {
    param($Window, [int[]]$ProcessIds)
    Initialize-FfCollapseWin32
    $prevDpi = [IntPtr]::Zero
    try {
        try { $prevDpi = [FfUiaCollapseWin32]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) } catch { $prevDpi = [IntPtr]::Zero }
        $pillHwnd = [IntPtr]::Zero
        try { $pillHwnd = [IntPtr]::new([int]$Window.Current.NativeWindowHandle) } catch { $pillHwnd = [IntPtr]::Zero }
        if ($pillHwnd -eq [IntPtr]::Zero) { return $null }
        $t = Get-FfCollapseTargets -PillHwnd $pillHwnd -ProcessIds $ProcessIds
        $rect = if ($null -ne $t.dockRect) { $t.dockRect } else { $t.uRect }
        if ($null -ne $rect) {
            return @{ x = $rect.L + [int](($rect.R - $rect.L) / 2); y = $rect.T + [int](($rect.B - $rect.T) / 2) }
        }
        $pr = New-Object FfUiaCollapseWin32+RECT
        if ([FfUiaCollapseWin32]::GetWindowRect($pillHwnd, [ref]$pr) -and ($pr.R - $pr.L) -gt 40) {
            return @{ x = $pr.L + [int](($pr.R - $pr.L) / 2); y = $pr.T + 36 }
        }
        return $null
    } catch {
        return $null
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfUiaCollapseWin32]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
}

function Send-FfWindowHoverMessage {
    param([IntPtr]$Hwnd, [int]$ScreenX, [int]$ScreenY, [switch]$Leave, [int]$DelayMs = 20)
    if ($Hwnd -eq [IntPtr]::Zero -or -not [FfUiaCollapseWin32]::IsWindow($Hwnd)) { return $false }
    $pt = New-Object FfUiaCollapseWin32+POINT
    $pt.X = $ScreenX; $pt.Y = $ScreenY
    if (-not [FfUiaCollapseWin32]::ScreenToClient($Hwnd, [ref]$pt)) { return $false }
    $lp1 = [IntPtr]::new((($pt.Y -band 0xFFFF) * 65536) + ($pt.X -band 0xFFFF))
    $lp2 = [IntPtr]::new((($pt.Y -band 0xFFFF) * 65536) + (($pt.X + 2) -band 0xFFFF))
    [void][FfUiaCollapseWin32]::PostMessage($Hwnd, [uint32]0x0200, [IntPtr]::Zero, $lp1)
    if ($DelayMs -gt 0) { Start-Sleep -Milliseconds $DelayMs }
    [void][FfUiaCollapseWin32]::PostMessage($Hwnd, [uint32]0x0200, [IntPtr]::Zero, $lp2)
    if ($Leave) {
        Start-Sleep -Milliseconds 25
        [void][FfUiaCollapseWin32]::PostMessage($Hwnd, [uint32]0x02A3, [IntPtr]::Zero, [IntPtr]::Zero)
    }
    return $true
}

# FF-011 collapse path verified 6/6 on Fireflies Desktop 2.0.10:
# wake top bar via window-targeted WM_MOUSEMOVE on Chrome_RenderWidgetHostHWND,
# collapse directly via UIA Minimize InvokePattern (with SetFocus + VK_SPACE fallback),
# send margin hover-exit, restore foreground window, and wait for WS_EX_TRANSPARENT.
$script:FfLastRestoreDiag = ''

function Invoke-FfDirectMinimizeCollapse {
    param($Now, $Target, [int[]]$ProcessIds, $HoverAnchor = $null, [IntPtr]$RestoreForeground = [IntPtr]::Zero, [int]$TimeoutMs = 4000)
    Initialize-FfCollapseWin32
    $script:FfLastRestoreDiag = ''
    $pillHwnd = [IntPtr]::Zero
    try { $pillHwnd = [IntPtr]::new([int]$Now.window.Current.NativeWindowHandle) } catch { $pillHwnd = [IntPtr]::Zero }
    if ($pillHwnd -eq [IntPtr]::Zero -or -not [FfUiaCollapseWin32]::IsWindow($pillHwnd)) { $script:FfLastRestoreDiag = 'dir:no_hwnd'; return $false }
    $prevDpi = [IntPtr]::Zero
    try {
        try { $prevDpi = [FfUiaCollapseWin32]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) } catch { $prevDpi = [IntPtr]::Zero }
        $targets = Get-FfCollapseTargets -PillHwnd $pillHwnd -ProcessIds $ProcessIds
        if ($targets.renderChild -eq [IntPtr]::Zero) { $script:FfLastRestoreDiag = 'dir:no_render'; return $false }
        $pr = New-Object FfUiaCollapseWin32+RECT
        if (-not [FfUiaCollapseWin32]::GetWindowRect($pillHwnd, [ref]$pr)) { $script:FfLastRestoreDiag = 'dir:no_rect'; return $false }
        $ux = 0; $uy = 0
        if ($null -ne $HoverAnchor -and $null -ne $HoverAnchor.x -and $null -ne $HoverAnchor.y) {
            $ux = [int]$HoverAnchor.x; $uy = [int]$HoverAnchor.y
        } elseif ($null -ne $targets.dockRect) {
            $ux = $targets.dockRect.L + [int](($targets.dockRect.R - $targets.dockRect.L) / 2)
            $uy = $targets.dockRect.T + [int](($targets.dockRect.B - $targets.dockRect.T) / 2)
        } else {
            $ux = $pr.L + [int](($pr.R - $pr.L) / 2)
            $uy = $pr.T + 36
        }

        # Step 1: Wake hover bar on Chrome_RenderWidgetHostHWND so Minimize is onscreen.
        [void](Send-FfWindowHoverMessage -Hwnd $targets.renderChild -ScreenX $ux -ScreenY $uy)
        $minBtn = $null
        $wakeEnd = [DateTime]::UtcNow.AddMilliseconds([Math]::Min(2000, [Math]::Max(800, [int]($TimeoutMs / 2))))
        $wakeTry = 0
        do {
            Start-Sleep -Milliseconds 45
            $wakeTry++
            if ($wakeTry -eq 6) {
                $altX = $pr.L + [int](($pr.R - $pr.L) / 2)
                $altY = $pr.T + 28
                [void](Send-FfWindowHoverMessage -Hwnd $targets.renderChild -ScreenX $altX -ScreenY $altY)
            }
            $wWins = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds -WindowId ([string]$Target.windowId))
            if ($wWins.Count -ne 1) { continue }
            $smFound = $null
            $smAct = $script:FfSurfaceCacheRequest.Activate()
            try { $smFound = @($wWins[0].FindAll($script:FfScope::Descendants, $script:FfStopAndMinCond)) } finally { $smAct.Dispose() }
            $hStops = [Collections.Generic.List[object]]::new()
            $hMins = [Collections.Generic.List[object]]::new()
            $bt = $script:FfCT::Button
            foreach ($el in $smFound) {
                $nm = [string]$el.Cached.Name
                if ($nm -eq 'Stop recording' -and $el.Cached.ControlType -eq $bt) {
                    [void]$hStops.Add($el)
                } elseif ($nm -eq 'Minimize' -and -not [bool]$el.Cached.IsOffscreen -and [bool]$el.Cached.IsEnabled) {
                    [void]$hMins.Add($el)
                }
            }
            if ($hStops.Count -ne 1 -or -not [bool]$hStops[0].Cached.IsEnabled -or (Get-FfRuntimeId $hStops[0]) -ne ([string]$Target.recordingId)) { continue }
            if ($hMins.Count -eq 1) {
                $minBtn = $hMins[0]
                break
            }
        } while ([DateTime]::UtcNow -lt $wakeEnd)
        if ($null -eq $minBtn) { $script:FfLastRestoreDiag = 'dir:no_min'; return $false }

        # Step 2: Collapse directly via UIA InvokePattern (fallback: SetFocus + VK_SPACE).
        $invoked = Invoke-FfElement $minBtn
        if (-not $invoked) {
            try {
                $minBtn.SetFocus()
                Start-Sleep -Milliseconds 50
                [void][FfUiaCollapseWin32]::PostMessage($targets.renderChild, [uint32]0x0100, [IntPtr]::new(0x20), [IntPtr]::Zero)
                Start-Sleep -Milliseconds 25
                [void][FfUiaCollapseWin32]::PostMessage($targets.renderChild, [uint32]0x0101, [IntPtr]::new(0x20), [IntPtr]::Zero)
                $invoked = $true
            } catch { $invoked = $false }
        }
        if (-not $invoked) { $script:FfLastRestoreDiag = 'dir:no_inv'; return $false }

        # Wait until UIA reports collapsed and at most 1 visible dock underlay remains.
        $colEnd = [DateTime]::UtcNow.AddMilliseconds([Math]::Min(2800, [Math]::Max(1200, $TimeoutMs)))
        $collapsed = $false
        $triedSpace = $false
        $ulPost = -1
        $tPost = $null
        do {
            Start-Sleep -Milliseconds 50
            $cObs = Get-FfObservation -ProcessIds $ProcessIds -WindowId ([string]$Target.windowId) -SkipTabName
            if ($cObs.ok -and (Test-FfSameTarget $cObs.target $Target) -and [string]$cObs.state.panel -eq 'collapsed') {
                $uNow = Get-FfCollapseTargets -PillHwnd $pillHwnd -ProcessIds $ProcessIds -SkipRenderChild
                $ulPost = [int]$uNow.underlayCount
                if ($ulPost -le 1) {
                    $tPost = $uNow
                    $tPost.renderChild = $targets.renderChild
                    $collapsed = $true
                    break
                }
            }
            if (-not $triedSpace -and ([DateTime]::UtcNow.AddMilliseconds(1200) -ge $colEnd)) {
                $triedSpace = $true
                try {
                    $minBtn.SetFocus()
                    Start-Sleep -Milliseconds 50
                    [void][FfUiaCollapseWin32]::PostMessage($targets.renderChild, [uint32]0x0100, [IntPtr]::new(0x20), [IntPtr]::Zero)
                    Start-Sleep -Milliseconds 25
                    [void][FfUiaCollapseWin32]::PostMessage($targets.renderChild, [uint32]0x0101, [IntPtr]::new(0x20), [IntPtr]::Zero)
                } catch { }
            }
        } while ([DateTime]::UtcNow -lt $colEnd)
        if (-not $collapsed) { $script:FfLastRestoreDiag = 'dir:col_to,ul=' + $ulPost; return $false }

        # Step 3: Margin hover-exit + restore foreground window + wait for WS_EX_TRANSPARENT.
        if ($null -eq $tPost) { $tPost = Get-FfCollapseTargets -PillHwnd $pillHwnd -ProcessIds $ProcessIds }
        $prPost = New-Object FfUiaCollapseWin32+RECT
        if ([FfUiaCollapseWin32]::GetWindowRect($pillHwnd, [ref]$prPost)) {
            $mx = $prPost.L + 24
            $my = $prPost.B - 12
            if ($null -ne $tPost.uRect -and $mx -ge $tPost.uRect.L -and $mx -le $tPost.uRect.R) {
                $mx = $prPost.R - 24
            }
            if ($tPost.renderChild -ne [IntPtr]::Zero) {
                [void](Send-FfWindowHoverMessage -Hwnd $tPost.renderChild -ScreenX $mx -ScreenY $my -DelayMs 15)
                [void](Send-FfWindowHoverMessage -Hwnd $tPost.renderChild -ScreenX ($mx + 2) -ScreenY ($my + 2) -Leave -DelayMs 15)
            }
            [void](Send-FfWindowHoverMessage -Hwnd $pillHwnd -ScreenX $mx -ScreenY $my -Leave -DelayMs 15)
        }
        Start-Sleep -Milliseconds 60
        if ($RestoreForeground -ne [IntPtr]::Zero) {
            [uint32]$fgPid = 0
            $curFg = [FfUiaCollapseWin32]::GetForegroundWindow()
            if ($curFg -ne [IntPtr]::Zero) { [void][FfUiaCollapseWin32]::GetWindowThreadProcessId($curFg, [ref]$fgPid) }
            if ($curFg -ne $RestoreForeground -and (([int]$fgPid -in $ProcessIds) -or ($fgPid -eq 0))) {
                [void][FfUiaCollapseWin32]::RestoreFg($RestoreForeground)
            }
        }
        $hasEx = 0
        $exEnd = [DateTime]::UtcNow.AddMilliseconds(1500)
        while ($true) {
            if (([FfUiaCollapseWin32]::GetExStyle($pillHwnd) -band 0x20L) -ne 0) { $hasEx = 1; break }
            if ([DateTime]::UtcNow -ge $exEnd) { break }
            Start-Sleep -Milliseconds 40
        }
        $script:FfLastRestoreDiag = 'dir:ok,ex=' + $hasEx + ',ul=' + $ulPost
        return $true
    } catch {
        $script:FfLastRestoreDiag = 'dir:err'
        return $false
    } finally {
        if ($prevDpi -ne [IntPtr]::Zero) { try { [void][FfUiaCollapseWin32]::SetThreadDpiAwarenessContext($prevDpi) } catch { } }
    }
}

# Undo only the changes FF Assistant made, and only if the user has not changed Fireflies since.
# $Before: state before the operation. $Left: state FF Assistant last put Fireflies into.
# Returns one of: not_needed, restored, user_changed, target_gone, unconfirmed.
function Restore-FfState {
    param($Target, $Before, $Left, [int]$TimeoutMs = 5000, [int]$SettleMs = 0, $HoverAnchor = $null, [IntPtr]$RestoreForeground = [IntPtr]::Zero)
    try {
        # FF-011: a panel opened moments ago is not closed at once; the wait comes BEFORE the state
        # checks, so a change the user makes meanwhile is still detected and never reverted.
        if ($SettleMs -gt 0 -and [string]$Before.panel -eq 'collapsed') { Start-Sleep -Milliseconds ([Math]::Min(3000, $SettleMs)) }
        $ids = @(Get-FfProcessIds)
        if ([int]$Target.pid -notin $ids) { return 'target_gone' }
        $now = Get-FfObservation -ProcessIds $ids -WindowId ([string]$Target.windowId)
        if (!$now.ok) { if ($now.code -eq 'target_gone') { return 'target_gone' } else { return 'unconfirmed' } }
        if (-not (Test-FfSameTarget $now.target $Target)) { return 'user_changed' }
        if (Test-FfSameState $now.state $Before) { return 'not_needed' }
        if (-not (Test-FfSameState $now.state $Left)) { return 'user_changed' }
        if ([string]$Before.panel -eq 'expanded' -and [string]$Before.tab -eq 'other') {
            if (-not $Before.tabName) { return 'unconfirmed' }
            $tabCt = $script:FfCT::TabItem
            $btnCt = $script:FfCT::Button
            $scopedTabs = Resolve-FfTabListScope -Window $now.window -TranscriptElement $now.transcript
            $tabSearchRoot = if ($null -ne $scopedTabs) { $scopedTabs.scope } else { $now.window }
            $tabs = @(Find-FfNamed $tabSearchRoot ([string]$Before.tabName) | Where-Object {
                (Test-FfVisible $_) -and ($_.Current.ControlType -eq $tabCt -or $_.Current.ControlType -eq $btnCt)
            })
            if ($tabs.Count -ne 1 -and -not $tabSearchRoot.Equals($now.window)) {
                $tabs = @(Find-FfNamed $now.window ([string]$Before.tabName) | Where-Object {
                    (Test-FfVisible $_) -and ($_.Current.ControlType -eq $tabCt -or $_.Current.ControlType -eq $btnCt)
                })
            }
            if ($tabs.Count -ne 1 -or -not (Invoke-FfElement $tabs[0])) { return 'unconfirmed' }
        } elseif ([string]$Before.panel -eq 'collapsed') {
            $script:FfLastRestoreDiag = ''
            if ($null -ne $now.notes) {
                $directOk = Invoke-FfDirectMinimizeCollapse -Now $now -Target $Target -ProcessIds $ids -HoverAnchor $HoverAnchor -RestoreForeground $RestoreForeground -TimeoutMs $TimeoutMs
                if ($directOk) { return 'restored' }
                $failDiag = $script:FfLastRestoreDiag
                $afterDirect = Get-FfObservation -ProcessIds $ids -WindowId ([string]$Target.windowId)
                if ($afterDirect.ok -and (Test-FfSameTarget $afterDirect.target $Target) -and (Test-FfSameState $afterDirect.state $Before)) {
                    $script:FfLastRestoreDiag = $(if ($failDiag) { $failDiag + ';dir:late_ok' } else { 'dir:late_ok' })
                    return 'restored'
                }
                $toggle = Get-FfToggle $now.notes
                if ($null -eq $toggle) { return 'unconfirmed' }
                $toggle.Toggle()
            } elseif ($null -ne $now.hideSidebar) {
                $failDiag = 'sb:hide'
                if (-not (Invoke-FfElement $now.hideSidebar)) { return 'unconfirmed' }
            } else {
                return 'unconfirmed'
            }
        } else {
            return 'unconfirmed'
        }
        $final = Wait-FfState -ProcessIds $ids -WindowId ([string]$Target.windowId) -Want $Before -TimeoutMs $TimeoutMs
        if ($null -eq $final -or -not (Test-FfSameTarget $final.target $Target)) {
            $script:FfLastRestoreDiag = $(if ($failDiag) { $failDiag + ';tgl:to' } else { 'tgl:to' })
            return 'unconfirmed'
        }
        $script:FfLastRestoreDiag = $(if ($failDiag) { $failDiag + ';tgl:ok' } else { 'tgl:ok' })
        return 'restored'
    } catch {
        return 'unconfirmed'
    }
}

# Detects Fireflies right-edge collapsed Live Assist dock pill (`Open Fireflies` + `Hide. Recording continues`).
function Test-FfDockedOpenFirefliesPill {
    param($Window)
    if ($null -eq $Window) { return $false }
    try {
        $openBtn = $Window.FindFirst($script:FfScope::Descendants, $script:FfOpenFirefliesBtnCond)
        if ($null -eq $openBtn) { return $false }
        $hideBtn = $Window.FindFirst($script:FfScope::Descendants, $script:FfHideRecordingBtnCond)
        return ($null -ne $hideBtn)
    } catch { return $false }
}

# Returns strictly allowlisted structural metadata (zero transcript text or arbitrary window titles).
function Get-FfDiagMeta {
    param([int[]]$ProcessIds)
    $winSummaries = New-Object 'System.Collections.Generic.List[object]'
    try {
        if (-not $ProcessIds.Count) {
            return [ordered]@{ pidCount = 0; winCount = 0; windows = @() }
        }
        $pidCond = New-FfPidCondition -ProcessIds $ProcessIds
        $wins = if ($null -ne $pidCond) { @($script:FfAE::RootElement.FindAll($script:FfScope::Children, $pidCond)) } else { @() }
        $hasWin32 = [bool]('FfUiaCollapseWin32' -as [type])
        $allowNames = @('Stop recording','Recording','Resume','Open Fireflies','Hide. Recording continues','Show meeting controls','Transcript','AskFred','Show transcript and AskFred','Hide transcript and AskFred','Find in transcript','Copy','Copy transcript','Search')
        $cond = [System.Windows.Automation.PropertyCondition]::new($script:FfAE::IsEnabledProperty, $true)
        foreach ($w in $wins) {
            $rawName = ''
            try { $rawName = [string]$w.Current.Name } catch { $rawName = '' }
            $kind = if ($rawName -eq 'Live Assist') { 'Live Assist' } elseif ($rawName -eq 'Fireflies.ai') { 'Fireflies.ai' } else { 'other' }
            $off = $false
            try { $off = [bool]$w.Current.IsOffscreen } catch {}
            $sz = ''
            if ($hasWin32) {
                try {
                    $hw = [IntPtr]::new([int]$w.Current.NativeWindowHandle)
                    $rc = New-Object FfUiaCollapseWin32+RECT
                    if ($hw -ne [IntPtr]::Zero -and [FfUiaCollapseWin32]::GetWindowRect($hw, [ref]$rc)) {
                        $sz = ([string]($rc.R - $rc.L)) + 'x' + ([string]($rc.B - $rc.T))
                    }
                } catch {}
            }
            $flags = [ordered]@{}
            try {
                $found = $null
                $act = $script:FfSurfaceCacheRequest.Activate()
                try { $found = $w.FindAll($script:FfScope::Descendants, $script:FfBtnCond) } finally { $act.Dispose() }
                foreach ($el in $found) {
                    $n = [string]$el.Cached.Name
                    if ($n -in $allowNames) {
                        $key = $n.Replace(' ', '_').Replace('.', '')
                        $flags[$key] = $(if ([bool]$el.Cached.IsEnabled -and -not [bool]$el.Cached.IsOffscreen) { 'on' } elseif ([bool]$el.Cached.IsEnabled) { 'offscreen' } else { 'disabled' })
                    }
                }
            } catch {}
            [void]$winSummaries.Add([ordered]@{ kind = $kind; off = $off; sz = $sz; controls = $flags })
        }
        return [ordered]@{ pidCount = $ProcessIds.Count; winCount = $wins.Count; windows = $winSummaries.ToArray() }
    } catch {
        return [ordered]@{ pidCount = $ProcessIds.Count; winCount = -1; windows = @() }
    }
}

# Explicit user fix action helper only (never called automatically by capture/restore workers):
# invokes Fireflies 2.0.13 / 2.1.2 live surface launchers ('Open Fireflies' docked pill,
# 'Show meeting controls', toolbar timer badge, or 'View Notes') via UIA InvokePattern.
function Invoke-FfOpenLiveSurface {
    param([int[]]$ProcessIds, [int]$TimeoutMs = 4500, [switch]$Background)
    if (!$ProcessIds.Count) { return @{ ok = $false; code = 'fireflies_not_running'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) } }
    $existing = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds)
    $invoked = $false
    $openedFromDock = $false
    if ($existing.Count -eq 1) {
        try {
            if ($null -ne $existing[0].FindFirst($script:FfScope::Descendants, $script:FfAnyStopEnabledCond)) {
                return @{ ok = $true; code = $null }
            }
        } catch { }
        if (Test-FfPausedRecording -Window $existing[0]) {
            return @{ ok = $false; code = 'recording_paused'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) }
        }
        if (Test-FfDockedOpenFirefliesPill -Window $existing[0]) {
            try {
                $openBtn = $existing[0].FindFirst($script:FfScope::Descendants, $script:FfOpenFirefliesBtnCond)
                if ($null -ne $openBtn -and (Invoke-FfElement $openBtn)) {
                    $invoked = $true
                    $openedFromDock = $true
                }
            } catch { }
        }
    }
    if (-not $invoked) {
        $pidCond = New-FfPidCondition -ProcessIds $ProcessIds
        $wins = if ($null -ne $pidCond) { @($script:FfAE::RootElement.FindAll($script:FfScope::Children, $pidCond)) } else { @() }
        $smallWins = @()
        $mainWins = @()
        foreach ($w in $wins) {
            $wTitle = ''
            try { $wTitle = [string]$w.Current.Name } catch { $wTitle = '' }
            if ($wTitle -eq 'Fireflies.ai') { $mainWins += $w } else { $smallWins += $w }
        }
        foreach ($w in $smallWins) {
            try {
                $btn = $w.FindFirst($script:FfScope::Descendants, $script:FfShowControlsBtnCond)
                if ($null -ne $btn -and (Invoke-FfElement $btn)) {
                    $invoked = $true
                    break
                }
            } catch { }
        }
        if (-not $invoked) {
            foreach ($w in $mainWins) {
                try {
                    if (Test-FfPausedRecording -Window $w) {
                        return @{ ok = $false; code = 'recording_paused'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) }
                    }
                    $btn = $w.FindFirst($script:FfScope::Descendants, $script:FfShowControlsBtnCond)
                    if ($null -ne $btn -and (Invoke-FfElement $btn)) {
                        $invoked = $true
                        break
                    }
                    $mainLive = Find-FfMainOpenLiveState -Window $w
                    foreach ($cand in $mainLive.targets) {
                        if ($null -ne $cand -and (Invoke-FfElement $cand)) {
                            $invoked = $true
                            break
                        }
                    }
                    if ($invoked) { break }
                } catch { }
            }
        }
    }
    if (-not $invoked) { return @{ ok = $false; code = 'no_active_recording'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) } }
    $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(500, $TimeoutMs))
    $sawWindowAt = [DateTime]::MinValue
    $openDelays = @(15, 20, 35, 50)
    $openStep = 0
    $stableRid = ''
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds $openDelays[[Math]::Min($openStep, 3)]
        $openStep++
        $liveNow = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds)
        if ($liveNow.Count -ge 1) {
            if ($sawWindowAt -eq [DateTime]::MinValue) { $sawWindowAt = [DateTime]::UtcNow }
            foreach ($lw in $liveNow) {
                try {
                    # Get-FfLiveAssistWindows already verified FfAnyStopEnabledCond on Fireflies.ai candidates.
                    if ([string]$lw.Cached.Name -eq 'Fireflies.ai') {
                        if ($Background) {
                            try {
                                $bgHwnd = [IntPtr][int64]$lw.Cached.NativeWindowHandle
                                if ($bgHwnd -ne [IntPtr]::Zero) {
                                    Initialize-FfCollapseWin32
                                    # Push behind user windows immediately without changing focus so Fireflies 2.1.2
                                    # keeps live_window mounted while hydration + tab_switch/read/restore run behind UI.
                                    [void][FfUiaCollapseWin32]::SetWindowPos($bgHwnd, [IntPtr]::new(1), 0, 0, 0, 0, [uint32]0x0013)
                                }
                            } catch { }
                        }
                        if ($openedFromDock) {
                            # Single-scan check on the cached live_window scan root: confirm panel controls are hydrated
                            # and Recording RuntimeId is settled across one tick so capture does not hit user_changed.
                            $lwBuckets = Find-FfSurfaceBucketed -Window $lw
                            if ($lwBuckets.stops.Count -ne 1 -or
                                ($lwBuckets.transcript.Count -ne 1 -and $lwBuckets.showSidebar.Count -ne 1 -and $lwBuckets.notes.Count -ne 1)) {
                                $stableRid = ''
                                continue
                            }
                            $curRid = Get-FfRuntimeId $lwBuckets.stops[0]
                            if ($stableRid -ne $curRid) {
                                $stableRid = $curRid
                                # Probe the same window again without another full desktop enumeration.
                                Start-Sleep -Milliseconds 20
                                $again = $lw.FindFirst($script:FfScope::Descendants,$script:FfAnyStopEnabledCond)
                                if (!$curRid -or !$again -or (Get-FfRuntimeId $again) -ne $curRid -or
                                    $lw.Current.IsOffscreen -or !$again.Current.IsEnabled) {
                                    $stableRid = ''
                                    continue
                                }
                            }
                        }
                        try {
                            $script:FfLastOpenLiveWindow = @{ at = [DateTime]::UtcNow; windowId = (Get-FfRuntimeId $lw); surface=$(if ($openedFromDock) {$lwBuckets}); stopId=$stableRid }
                        } catch { $script:FfLastOpenLiveWindow = $null }
                        return @{ ok = $true; code = $null }
                    }
                    if ($null -ne $lw.FindFirst($script:FfScope::Descendants, $script:FfAnyStopEnabledCond)) {
                        return @{ ok = $true; code = $null }
                    }
                } catch { }
            }
            if (-not $openedFromDock -and $liveNow.Count -eq 1 -and ([DateTime]::UtcNow - $sawWindowAt).TotalMilliseconds -ge 900) {
                return @{ ok = $true; code = $null }
            }
        }
    }
    $finalLive = @(Get-FfLiveAssistWindows -ProcessIds $ProcessIds)
    if ($openedFromDock) {
        foreach ($lw in $finalLive) {
            try {
                if ($null -ne $lw.FindFirst($script:FfScope::Descendants, $script:FfAnyStopEnabledCond)) {
                    return @{ ok = $true; code = $null }
                }
            } catch { }
        }
        return @{ ok = $false; code = 'open_failed'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) }
    }
    if ($finalLive.Count -eq 1) { return @{ ok = $true; code = $null } }
    return @{ ok = $false; code = 'no_active_recording'; meta = (Get-FfDiagMeta -ProcessIds $ProcessIds) }
}
