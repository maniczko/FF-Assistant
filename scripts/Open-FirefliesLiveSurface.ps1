#requires -Version 5.1
# Opens Fireflies Live Assist when Fireflies Desktop has an active recording without an open pill.
param([switch]$Daemon)
$ErrorActionPreference = 'Stop'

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
