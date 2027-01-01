#requires -Version 5.1
# Production readiness R1-10: sharp text at 125% / 150% scaling.
# powershell.exe declares no DPI awareness, so its windows were created DPI-unaware and Windows
# stretched them as bitmaps (blurry text). The UI process declares itself system-DPI-aware before
# its first window: WinForms and WPF on .NET Framework support that fully (sizes and screen
# coordinates are already converted with Get-FfSystemDpiScale). Per-monitor awareness is not used:
# neither toolkit rescales on .NET Framework when a window moves to a monitor with another scale.
# FF_DPI_AWARENESS=unaware keeps the old behaviour (escape hatch).

param([switch]$DesktopHost)
$dpiAndShellTypesMissing = (-not ('FfDpiAwarenessWin32' -as [type]))
if ($dpiAndShellTypesMissing) {
    $batchedWin32Cs = @'
using System;
using System.Runtime.InteropServices;
public static class FfDpiAwarenessWin32 {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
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
    public static void ApplyNoActivateStyle(IntPtr hWnd) { SetNoActivate(hWnd, true); }
}
public static class FfAppIdentityWin32 {
    [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Sequential)] public struct PROPVARIANT { public ushort vt; public ushort r1; public ushort r2; public ushort r3; public IntPtr ptr; public IntPtr ptr2; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PROPERTYKEY pkey);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        int Commit();
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll")] public static extern int GetCurrentProcessExplicitAppUserModelID(out IntPtr appId);
    [DllImport("shell32.dll")] public static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, out IPropertyStore propertyStore);
    [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", EntryPoint="SetClassLongPtr", SetLastError=true)] private static extern IntPtr SetClassLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    [DllImport("user32.dll", EntryPoint="SetClassLong", SetLastError=true)] private static extern uint SetClassLong32(IntPtr hWnd, int nIndex, uint dwNewLong);
    public static void SetClassIcon(IntPtr hwnd, IntPtr bigIcon, IntPtr smallIcon) {
        if (hwnd == IntPtr.Zero) return;
        if (bigIcon != IntPtr.Zero) {
            SendMessage(hwnd, 0x0080, new IntPtr(1), bigIcon);
            if (IntPtr.Size == 8) SetClassLongPtr64(hwnd, -14, bigIcon);
            else SetClassLong32(hwnd, -14, unchecked((uint)bigIcon.ToInt32()));
        }
        if (smallIcon != IntPtr.Zero) {
            SendMessage(hwnd, 0x0080, IntPtr.Zero, smallIcon);
            if (IntPtr.Size == 8) SetClassLongPtr64(hwnd, -34, smallIcon);
            else SetClassLong32(hwnd, -34, unchecked((uint)smallIcon.ToInt32()));
        }
    }
    private static void SetProp(IPropertyStore ps, Guid fmtid, uint pid, string val) {
        if (string.IsNullOrEmpty(val)) return;
        PROPERTYKEY k = new PROPERTYKEY { fmtid = fmtid, pid = pid };
        PROPVARIANT pv = new PROPVARIANT { vt = 31, ptr = Marshal.StringToCoTaskMemUni(val) };
        try { ps.SetValue(ref k, ref pv); } finally { if (pv.ptr != IntPtr.Zero) Marshal.FreeCoTaskMem(pv.ptr); }
    }
    public static bool SetWindowIdentity(IntPtr hwnd, string appId, string iconResource, string displayName) {
        if (hwnd == IntPtr.Zero) return false;
        try {
            Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
            IPropertyStore ps;
            if (SHGetPropertyStoreForWindow(hwnd, ref iid, out ps) != 0 || ps == null) return false;
            try {
                Guid g = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
                SetProp(ps, g, 5, appId); SetProp(ps, g, 3, iconResource); SetProp(ps, g, 4, displayName);
                ps.Commit(); return true;
            } finally { Marshal.ReleaseComObject(ps); }
        } catch { return false; }
    }
    public static string Get() {
        IntPtr p;
        if (GetCurrentProcessExplicitAppUserModelID(out p) != 0 || p == IntPtr.Zero) { return null; }
        try { return Marshal.PtrToStringUni(p); } finally { Marshal.FreeCoTaskMem(p); }
    }
}
public static class FfDwmChromeWin32 {
    [DllImport("user32.dll", SetLastError=true)] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    public static bool TryExclude(IntPtr hwnd) {
        uint actual;
        return SetWindowDisplayAffinity(hwnd, 0x11) && GetWindowDisplayAffinity(hwnd, out actual) && actual == 0x11;
    }
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool DestroyIcon(IntPtr hIcon);
}
'@
    # Reuse the host's literal C# blocks (LiveManualUi + FfProcessLifecycle) in one assembly
    # and cache the compiled .dll by SHA-256 in %LOCALAPPDATA%\FfAssistant-P0\cache so warm
    # startups skip csc.exe completely. Falls back cleanly to in-memory Add-Type if unavailable.
    $tryLoadCachedAssembly = {
        param(
            [string]$Prefix,
            [string]$SourceCode,
            [string[]]$RefAssemblies,
            [string]$VerifyTypeName
        )
        if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { return $false }
        try {
            $cacheDir = Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'cache'
            $sha = [System.Security.Cryptography.SHA256]::Create()
            try {
                $hashBytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($SourceCode))
            } finally { $sha.Dispose() }
            $hashHex = ([BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant().Substring(0, 16)
            $dllPath = Join-Path $cacheDir ($Prefix + '-' + $hashHex + '.dll')
            if ([IO.File]::Exists($dllPath)) {
                $fi = New-Object IO.FileInfo($dllPath)
                if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                    [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                    return ($null -ne ($VerifyTypeName -as [type]))
                }
                return $false
            }
            if (-not [IO.Directory]::Exists($cacheDir)) { [void][IO.Directory]::CreateDirectory($cacheDir) }
            $tmpDll = $dllPath + '.' + $PID + '.tmp.dll'
            try {
                if ($RefAssemblies -and $RefAssemblies.Count -gt 0) {
                    Add-Type -TypeDefinition $SourceCode -ReferencedAssemblies $RefAssemblies -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
                } else {
                    Add-Type -TypeDefinition $SourceCode -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
                }
                if (-not [IO.File]::Exists($dllPath)) {
                    try { [IO.File]::Move($tmpDll, $dllPath) } catch {}
                }
                if ([IO.File]::Exists($dllPath)) {
                    $fi2 = New-Object IO.FileInfo($dllPath)
                    if (($fi2.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                        [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                        return ($null -ne ($VerifyTypeName -as [type]))
                    }
                }
            } finally {
                if ([IO.File]::Exists($tmpDll)) { try { [IO.File]::Delete($tmpDll) } catch {} }
            }
        } catch {}
        return $false
    }

    $compiledHost = $false
    if ($DesktopHost -and !('FfLiveHotkeyFilter' -as [type]) -and !('FfChildJobManager' -as [type])) {
        $repoRoot = Split-Path -Parent $PSScriptRoot
        $uiPath = Join-Path $repoRoot 'apps\desktop-windows-test\LiveManualUi.ps1'
        if ([IO.File]::Exists($uiPath)) {
            $native = [regex]::Match([IO.File]::ReadAllText($uiPath), "(?s)Add-Type\s+-TypeDefinition\s+@'\s*\n(.*?)\r?\n'@")
            if ($native.Success -and $native.Groups[1].Value.Contains('class FfLiveHotkeyFilter')) {
                $shellTypes = $batchedWin32Cs.Substring($batchedWin32Cs.IndexOf('public static class FfDpiAwarenessWin32'))
                $combinedCs = "using System.Xml;`n" + $native.Groups[1].Value + [Environment]::NewLine + $shellTypes
                $jobPath = Join-Path $repoRoot 'scripts\FfProcessLifecycle.ps1'
                if ([IO.File]::Exists($jobPath)) {
                    $jobMatch = [regex]::Match([IO.File]::ReadAllText($jobPath), "(?s)\`$script:FfJobManagerCs\s*=\s*@'\s*\n(.*?)\r?\n'@")
                    if ($jobMatch.Success -and $jobMatch.Groups[1].Value.Contains('public static class FfChildJobManager')) {
                        $jobIdx = $jobMatch.Groups[1].Value.IndexOf('public static class FfChildJobManager')
                        if ($jobIdx -ge 0) {
                            $combinedCs = $combinedCs + [Environment]::NewLine + $jobMatch.Groups[1].Value.Substring($jobIdx)
                        }
                    }
                }
                $wpfPath = Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1'
                if ([IO.File]::Exists($wpfPath) -and !('FfWpfMotionXml' -as [type])) {
                    $wpfMatch = [regex]::Match([IO.File]::ReadAllText($wpfPath), "(?s)FfWpfMotionXml\s*=\s*@'\s*\n(.*?)\r?\n'@")
                    if ($wpfMatch.Success -and $wpfMatch.Groups[1].Value.Contains('public static class FfWpfMotionXml')) {
                        $combinedCs = $combinedCs + [Environment]::NewLine + $wpfMatch.Groups[1].Value
                    }
                }
                $hostRefs = @('System.Windows.Forms','System.Drawing','System.Xml')
                if (& $tryLoadCachedAssembly 'ff-desktop-host' $combinedCs $hostRefs 'FfLiveHotkeyFilter') {
                    $compiledHost = $true
                } else {
                    Add-Type -TypeDefinition $combinedCs -ReferencedAssemblies $hostRefs -ErrorAction Stop
                    $compiledHost = $true
                }
            }
        }
    }
    if (!$compiledHost) {
        if (-not (& $tryLoadCachedAssembly 'ff-dpi-win32' $batchedWin32Cs @() 'FfDpiAwarenessWin32')) {
            Add-Type -TypeDefinition $batchedWin32Cs
        }
    }
}

# Returns the awareness of the calling thread: 0 unaware, 1 system aware, 2 per-monitor aware, -1 unknown.
function global:Get-FfDpiAwareness {
    try { return [FfDpiAwarenessWin32]::GetAwarenessFromDpiAwarenessContext([FfDpiAwarenessWin32]::GetThreadDpiAwarenessContext()) } catch { return -1 }
}

# Must run before the process creates its first window. Returns the resulting awareness.
function global:Enable-FfProcessDpiAwareness {
    if ([string]$env:FF_DPI_AWARENESS -eq 'unaware') { return (Get-FfDpiAwareness) }
    if ((Get-FfDpiAwareness) -ge 1) { return (Get-FfDpiAwareness) }
    $done = $false
    # Windows 10 1703+: DPI_AWARENESS_CONTEXT_SYSTEM_AWARE (-2).
    try { $done = [FfDpiAwarenessWin32]::SetProcessDpiAwarenessContext([IntPtr]::new(-2)) } catch {}
    # Windows 8.1+: PROCESS_SYSTEM_DPI_AWARE (1).
    if (-not $done) { try { $done = ([FfDpiAwarenessWin32]::SetProcessDpiAwareness(1) -eq 0) } catch {} }
    if (-not $done) { try { [void][FfDpiAwarenessWin32]::SetProcessDPIAware() } catch {} }
    return (Get-FfDpiAwareness)
}
