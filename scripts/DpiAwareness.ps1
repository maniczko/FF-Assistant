#requires -Version 5.1
# Production readiness R1-10: sharp text at 125% / 150% scaling.
# powershell.exe declares no DPI awareness, so its windows were created DPI-unaware and Windows
# stretched them as bitmaps (blurry text). The UI process declares itself system-DPI-aware before
# its first window: WinForms and WPF on .NET Framework support that fully (sizes and screen
# coordinates are already converted with Get-FfSystemDpiScale). Per-monitor awareness is not used:
# neither toolkit rescales on .NET Framework when a window moves to a monitor with another scale.
# FF_DPI_AWARENESS=unaware keeps the old behaviour (escape hatch).

if (-not ('FfDpiAwarenessWin32' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FfDpiAwarenessWin32 {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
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
