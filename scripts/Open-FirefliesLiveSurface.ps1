#requires -Version 5.1
# Opens Fireflies Live Assist when Fireflies Desktop has an active recording without an open pill.
param([switch]$Daemon)
$ErrorActionPreference = 'Stop'

function Invoke-FfMinimizeLiveWindowOnce {
    try {
        $ids = @(Get-FfProcessIds)
        if (-not $ids.Count) { return '{"ok":false,"code":"fireflies_not_running"}' }
        Initialize-FfCollapseWin32
        $pidCond = New-FfPidCondition -ProcessIds $ids
        $wins = @([System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $pidCond))
        $minimized = $false
        foreach ($w in $wins) {
            $name = ''
            try { $name = [string]$w.Current.Name } catch { continue }
            if ($name -notmatch '^Fireflies(?:\.ai)?$') { continue }
            $rect = $w.Current.BoundingRectangle
            if ([double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width) -or $rect.Width -lt 300) { continue }
            $hwnd = [IntPtr]::Zero
            try { $hwnd = [IntPtr][int64]$w.Current.NativeWindowHandle } catch { continue }
            if ($hwnd -ne [IntPtr]::Zero -and (Test-Path 'Type:\FfCollapseWin32')) {
                [void][FfCollapseWin32]::ShowWindowAsync($hwnd, 6)
                $minimized = $true
            }
        }
        if (-not $minimized) {
            # Fallback using Get-Process MainWindowHandle for Fireflies.ai if Win32 type alias wasn't initialized
            if (-not ('FfMinWin32' -as [type])) {
                Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FfMinWin32 { [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); }' -ErrorAction SilentlyContinue
            }
            foreach ($w in $wins) {
                $name = ''
                try { $name = [string]$w.Current.Name } catch { continue }
                if ($name -notmatch '^Fireflies(?:\.ai)?$') { continue }
                $rect = $w.Current.BoundingRectangle
                if ([double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width) -or $rect.Width -lt 300) { continue }
                $hwnd = [IntPtr]::Zero
                try { $hwnd = [IntPtr][int64]$w.Current.NativeWindowHandle } catch { continue }
                if ($hwnd -ne [IntPtr]::Zero) {
                    [void][FfMinWin32]::ShowWindowAsync($hwnd, 6)
                    $minimized = $true
                }
            }
        }
        return ('{"ok":' + $(if ($minimized) { 'true' } else { 'false' }) + '}')
    } catch {
        return '{"ok":false,"code":"minimize_failed"}'
    }
}

function Invoke-FfOpenLiveSurfaceOnce {
    try {
        $ids = @(Get-FfProcessIds)
        if (-not $ids.Count) {
            return '{"ok":false,"code":"fireflies_not_running"}'
        }
        $res = Invoke-FfOpenLiveSurface -ProcessIds $ids -TimeoutMs 4500
        $payload = [ordered]@{
            ok = [bool]$res.ok
            code = $(if ($res.code) { [string]$res.code } else { $null })
        }
        if ($null -ne $res.meta) { $payload.meta = $res.meta }
        return ($payload | ConvertTo-Json -Compress -Depth 6)
    } catch {
        return '{"ok":false,"code":"open_failed"}'
    }
}

try {
    . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
    if ($Daemon) {
        [Console]::InputEncoding = [Text.Encoding]::UTF8
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        [Console]::Out.WriteLine('{"ev":"ready"}')
        [Console]::Out.Flush()
        while ($null -ne ($line = [Console]::In.ReadLine())) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            $msg = $null
            try { $msg = $line | ConvertFrom-Json } catch { continue }
            $cmd = if ($msg.cmd) { [string]$msg.cmd } elseif ($msg.op) { [string]$msg.op } else { '' }
            if ($cmd -eq 'ping') {
                [Console]::Out.WriteLine('{"ev":"pong"}')
                [Console]::Out.Flush()
            } elseif ($cmd -eq 'open') {
                [Console]::Out.WriteLine((Invoke-FfOpenLiveSurfaceOnce))
                [Console]::Out.Flush()
            } elseif ($cmd -eq 'minimize') {
                [Console]::Out.WriteLine((Invoke-FfMinimizeLiveWindowOnce))
                [Console]::Out.Flush()
            } elseif ($cmd -eq 'exit' -or $cmd -eq 'quit') {
                break
            }
        }
        exit 0
    }
    [Console]::Out.WriteLine((Invoke-FfOpenLiveSurfaceOnce))
} catch {
    [Console]::Out.WriteLine('{"ok":false,"code":"open_failed"}')
}
