#requires -Version 5.1
# Opens Fireflies Live Assist when Fireflies Desktop has an active recording without an open pill.
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
    $ids = @(Get-FfProcessIds)
    if (-not $ids.Count) {
        [Console]::Out.WriteLine('{"ok":false,"code":"fireflies_not_running"}')
        exit 0
    }
    $res = Invoke-FfOpenLiveSurface -ProcessIds $ids -TimeoutMs 4000
    $payload = [ordered]@{
        ok = [bool]$res.ok
        code = $(if ($res.code) { [string]$res.code } else { $null })
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($payload)
} catch {
    [Console]::Out.WriteLine('{"ok":false,"code":"open_failed"}')
}
