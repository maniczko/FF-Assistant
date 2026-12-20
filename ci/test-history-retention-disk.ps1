#requires -Version 5.1
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\LocalHistoryStore.ps1')
$dir = Join-Path ([IO.Path]::GetTempPath()) ('ff-retention-check-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($dir)
try {
    $paths = Get-FfLocalHistoryPaths -BaseDir $dir
    [void](Save-FfLocalHistorySettings -SettingsPath $paths.SettingsPath -DataPath $paths.DataPath -Enabled $true -RetentionDays 7)
    $now = [DateTime]::UtcNow
    [void](Add-FfLocalHistoryEntry -CommandId 'test' -Title 'Old' -AnswerText 'old entry' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc $now.AddDays(-8))
    $visible = @(Get-FfLocalHistoryEntries -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc $now)
    if ($visible.Count -ne 0) { throw 'Expired entry remains visible' }
    $cipher = [IO.File]::ReadAllBytes($paths.DataPath)
    Add-Type -AssemblyName System.Security
    $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $diskJson = [Text.Encoding]::UTF8.GetString($plain)
    if ($diskJson -notmatch '^\[\s*\]$') { throw 'Expired entry remains stored on disk' }
    # An unreadable history must never be replaced by a new empty history.
    [IO.File]::WriteAllBytes($paths.DataPath, [byte[]](1,2,3))
    $failed = $false
    try { [void](Add-FfLocalHistoryEntry -CommandId 'test' -Title 'New' -AnswerText 'new' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath) } catch { $failed = $true }
    if (-not $failed -or [IO.File]::ReadAllBytes($paths.DataPath).Length -ne 3) { throw 'Unreadable history was overwritten' }
    [void](Clear-FfLocalHistory -DataPath $paths.DataPath)

    # Separate processes must not overwrite one another's read-modify-write.
    $store = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\LocalHistoryStore.ps1'
    $jobs = @(1..5 | ForEach-Object {
        $number = $_
        Start-Job -ArgumentList $store, $paths.DataPath, $paths.SettingsPath, $number -ScriptBlock {
            param($storePath, $dataPath, $settingsPath, $number)
            $ErrorActionPreference = 'Stop'
            . $storePath
            try { Add-FfLocalHistoryEntry -CommandId 'test' -Title ("Entry $number") -AnswerText 'safe' -DataPath $dataPath -SettingsPath $settingsPath }
            catch { throw ($_.Exception.ToString() + ' at ' + $_.ScriptStackTrace) }
        }
    })
    try {
        if (@($jobs | Wait-Job -Timeout 45 | Where-Object State -ne 'Completed').Count -ne 0 -or @($jobs | Where-Object State -ne 'Completed').Count -ne 0) { throw 'Concurrent history writes did not complete' }
        foreach ($job in $jobs) { [void](Receive-Job -Job $job -ErrorAction Stop) }
        $all = @(Get-FfLocalHistoryEntries -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath)
        if ($all.Count -ne 5) { throw "Concurrent writes lost entries: $($all.Count)" }
    } finally { $jobs | Remove-Job -Force -ErrorAction SilentlyContinue }
    Write-Output 'PASS: history retention and concurrent writes.'
} finally {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
