#requires -Version 5.1
# FF-062: Opt-in local encrypted (DPAPI CurrentUser) result history with retention control and overwrite-on-delete.

function global:Get-FfLocalHistoryDefaultDir {
    param([bool]$IsDesktop = $true)
    $sub = if ($IsDesktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    $root = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [IO.Path]::GetTempPath() }
    return (Join-Path $root $sub)
}

function global:Get-FfLocalHistoryPaths {
    param([string]$BaseDir = '')
    $dir = if (-not [string]::IsNullOrWhiteSpace($BaseDir)) { $BaseDir } else { Get-FfLocalHistoryDefaultDir }
    return [pscustomobject]@{
        Directory = $dir
        SettingsPath = (Join-Path $dir 'history-settings.json')
        DataPath = (Join-Path $dir 'history.dpapi')
    }
}

function global:Get-FfLocalHistorySettings {
    param([string]$SettingsPath = '')
    $p = if (-not [string]::IsNullOrWhiteSpace($SettingsPath)) { $SettingsPath } else { (Get-FfLocalHistoryPaths).SettingsPath }
    $defaults = [pscustomobject]@{ Enabled = $false; RetentionDays = 7 }
    if (-not [IO.File]::Exists($p)) { return $defaults }
    try {
        $raw = [IO.File]::ReadAllText($p, [Text.Encoding]::UTF8)
        $obj = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
        $enabled = if ($null -ne $obj -and $null -ne $obj.PSObject.Properties['Enabled']) { [bool]$obj.Enabled } else { $false }
        $days = 7
        if ($null -ne $obj -and $null -ne $obj.PSObject.Properties['RetentionDays']) {
            $parsed = 7
            if ([int]::TryParse([string]$obj.RetentionDays, [ref]$parsed)) {
                $days = [Math]::Max(0, [Math]::Min(365, $parsed))
            }
        }
        return [pscustomobject]@{ Enabled = $enabled; RetentionDays = $days }
    } catch {
        return $defaults
    }
}

function global:Move-FfAtomicFileReplace {
    param(
        [Parameter(Mandatory=$true)][string]$TempPath,
        [Parameter(Mandatory=$true)][string]$DestPath
    )
    if ([IO.File]::Exists($DestPath)) {
        $bak = $DestPath + '.bak-' + [guid]::NewGuid().ToString('N')
        try {
            [IO.File]::Replace($TempPath, $DestPath, $bak, $true)
        } finally {
            if ([IO.File]::Exists($bak)) { [IO.File]::Delete($bak) }
        }
    } else {
        [IO.File]::Move($TempPath, $DestPath)
    }
}

function global:Save-FfLocalHistorySettingsCore {
    param(
        [string]$SettingsPath = '',
        [string]$DataPath = '',
        [bool]$Enabled = $false,
        [int]$RetentionDays = 7
    )
    $paths = Get-FfLocalHistoryPaths
    $sp = if (-not [string]::IsNullOrWhiteSpace($SettingsPath)) { $SettingsPath } else { $paths.SettingsPath }
    $dp = if (-not [string]::IsNullOrWhiteSpace($DataPath)) { $DataPath } else { $paths.DataPath }
    $days = [Math]::Max(0, [Math]::Min(365, $RetentionDays))
    $dir = [IO.Path]::GetDirectoryName($sp)
    if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $obj = [ordered]@{ Enabled = [bool]$Enabled; RetentionDays = $days; UpdatedAtUtc = [DateTime]::UtcNow.ToString('o') }
    $json = ConvertTo-Json -InputObject $obj -Depth 3
    $tmp = $sp + '.tmp-' + [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding($false)))
    Move-FfAtomicFileReplace -TempPath $tmp -DestPath $sp
    if (-not $Enabled -and [IO.File]::Exists($dp)) {
        [void](Clear-FfLocalHistory -DataPath $dp)
    }
    return [pscustomobject]@{ Enabled = [bool]$Enabled; RetentionDays = $days }
}

function global:Select-FfRetainedHistoryEntries {
    param(
        [object[]]$Entries = @(),
        [int]$RetentionDays = 7,
        [datetime]$NowUtc = [DateTime]::UtcNow
    )
    $days = [Math]::Max(0, [Math]::Min(365, $RetentionDays))
    if ($days -eq 0) { return @() }
    $cutoff = $NowUtc.ToUniversalTime().AddDays(-$days)
    $kept = New-Object 'System.Collections.Generic.List[object]'
    foreach ($item in @($Entries)) {
        if ($null -eq $item) { continue }
        $dt = [DateTime]::MinValue
        if (-not [DateTime]::TryParse([string]$item.RecordedAtUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$dt)) {
            continue
        }
        if ($dt.ToUniversalTime() -ge $cutoff) {
            [void]$kept.Add($item)
        }
    }
    $arr = @($kept.ToArray())
    if ($arr.Count -gt 200) {
        $arr = @($arr | Select-Object -Last 200)
    }
    return $arr
}

function global:Get-FfLocalHistoryEntriesCore {
    param(
        [string]$DataPath = '',
        [string]$SettingsPath = '',
        [datetime]$NowUtc = [DateTime]::UtcNow
    )
    $paths = Get-FfLocalHistoryPaths
    $dp = if (-not [string]::IsNullOrWhiteSpace($DataPath)) { $DataPath } else { $paths.DataPath }
    $settings = Get-FfLocalHistorySettings -SettingsPath $SettingsPath
    if (-not $settings.Enabled -or -not [IO.File]::Exists($dp)) { return @() }
    try {
        Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
        $cipher = [IO.File]::ReadAllBytes($dp)
        if ($null -eq $cipher -or $cipher.Length -lt 16) { throw 'history_invalid' }
        $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        $json = [Text.Encoding]::UTF8.GetString($plainBytes)
        [Array]::Clear($plainBytes, 0, $plainBytes.Length)
        $parsed = ConvertFrom-Json -InputObject $json -ErrorAction Stop
        $parsed = @($parsed)
        $kept = @(Select-FfRetainedHistoryEntries -Entries $parsed -RetentionDays $settings.RetentionDays -NowUtc $NowUtc)
        if ($kept.Count -ne $parsed.Count) {
            $updatedJson = ConvertTo-Json -InputObject @($kept) -Depth 4
            $updatedBytes = [Text.Encoding]::UTF8.GetBytes($updatedJson)
            try {
                $updatedCipher = [System.Security.Cryptography.ProtectedData]::Protect($updatedBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
            } finally { [Array]::Clear($updatedBytes, 0, $updatedBytes.Length) }
            $tmp = $dp + '.tmp-' + [guid]::NewGuid().ToString('N')
            try {
                [IO.File]::WriteAllBytes($tmp, $updatedCipher)
                Move-FfAtomicFileReplace -TempPath $tmp -DestPath $dp
            } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
        }
        return $kept
    } catch {
        # Never turn an unreadable history into an empty one: the next write
        # would otherwise overwrite entries that may still be recoverable.
        throw 'history_read_failed'
    }
}

function global:Add-FfLocalHistoryEntryCore {
    param(
        [Parameter(Mandatory=$true)][string]$CommandId,
        [Parameter(Mandatory=$true)][string]$Title,
        [Parameter(Mandatory=$true)][string]$AnswerText,
        [string]$MarkdownText = '',
        [string]$SourceLabel = '',
        [string]$DataPath = '',
        [string]$SettingsPath = '',
        [datetime]$NowUtc = [DateTime]::UtcNow
    )
    $paths = Get-FfLocalHistoryPaths
    $dp = if (-not [string]::IsNullOrWhiteSpace($DataPath)) { $DataPath } else { $paths.DataPath }
    $settings = Get-FfLocalHistorySettings -SettingsPath $SettingsPath
    if (-not $settings.Enabled -or $settings.RetentionDays -le 0) {
        return [pscustomobject]@{ Saved = $false; Reason = 'history_disabled' }
    }
    $existing = @(Get-FfLocalHistoryEntries -DataPath $dp -SettingsPath $SettingsPath -NowUtc $NowUtc)
    $entry = [pscustomobject]@{
        Id = [guid]::NewGuid().ToString('N')
        RecordedAtUtc = $NowUtc.ToUniversalTime().ToString('o')
        CommandId = [string]$CommandId
        Title = ([string]$Title).Substring(0, [Math]::Min(160, ([string]$Title).Length))
        Answer = ([string]$AnswerText).Substring(0, [Math]::Min(4000, ([string]$AnswerText).Length))
        Markdown = ([string]$MarkdownText).Substring(0, [Math]::Min(8000, ([string]$MarkdownText).Length))
        Source = ([string]$SourceLabel).Substring(0, [Math]::Min(160, ([string]$SourceLabel).Length))
    }
    $combined = @(Select-FfRetainedHistoryEntries -Entries (@($existing) + @($entry)) -RetentionDays $settings.RetentionDays -NowUtc $NowUtc)
    Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
    $json = ConvertTo-Json -InputObject @($combined) -Depth 4
    $plainBytes = [Text.Encoding]::UTF8.GetBytes($json)
    $cipher = [System.Security.Cryptography.ProtectedData]::Protect($plainBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Array]::Clear($plainBytes, 0, $plainBytes.Length)
    $dir = [IO.Path]::GetDirectoryName($dp)
    if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $tmp = $dp + '.tmp-' + [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllBytes($tmp, $cipher)
    Move-FfAtomicFileReplace -TempPath $tmp -DestPath $dp
    return [pscustomobject]@{ Saved = $true; Count = $combined.Count; EntryId = $entry.Id }
}

function global:Clear-FfLocalHistoryCore {
    param([string]$DataPath = '')
    $paths = Get-FfLocalHistoryPaths
    $dp = if (-not [string]::IsNullOrWhiteSpace($DataPath)) { $DataPath } else { $paths.DataPath }
    if (-not [IO.File]::Exists($dp)) { return $false }
    try {
        $len = (Get-Item -LiteralPath $dp -ErrorAction Stop).Length
        if ($len -gt 0) {
            [IO.File]::WriteAllBytes($dp, (New-Object byte[] ([int][Math]::Min(262144, $len))))
        }
    } catch {}
    Remove-Item -LiteralPath $dp -Force -ErrorAction SilentlyContinue
    return (-not [IO.File]::Exists($dp))
}

# Serialize all read-modify-write operations across assistant processes in the
# same Windows session. The mutex is reentrant for nested calls on one thread.
function global:Invoke-FfHistoryLocked {
    param([string]$DataPath, [scriptblock]$Action)
    $path = if ([string]::IsNullOrWhiteSpace($DataPath)) { (Get-FfLocalHistoryPaths).DataPath } else { $DataPath }
    $canonical = [IO.Path]::GetFullPath($path).ToUpperInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($canonical))).Replace('-', '') } finally { $sha.Dispose() }
    $mutex = New-Object Threading.Mutex($false, ('Local\FfHistory-' + $key))
    $acquired = $false
    try {
        try { $acquired = $mutex.WaitOne(5000) } catch [Threading.AbandonedMutexException] { $acquired = $true }
        if (-not $acquired) { throw 'history_busy' }
        & $Action
    } finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function global:Get-FfLocalHistoryEntries {
    param([string]$DataPath = '', [string]$SettingsPath = '', [datetime]$NowUtc = [DateTime]::UtcNow)
    $historyArgs = @{ DataPath = $DataPath; SettingsPath = $SettingsPath; NowUtc = $NowUtc }
    Invoke-FfHistoryLocked -DataPath $DataPath -Action { Get-FfLocalHistoryEntriesCore @historyArgs }.GetNewClosure()
}
function global:Add-FfLocalHistoryEntry {
    param([Parameter(Mandatory=$true)][string]$CommandId, [Parameter(Mandatory=$true)][string]$Title,
        [Parameter(Mandatory=$true)][string]$AnswerText, [string]$MarkdownText = '', [string]$SourceLabel = '',
        [string]$DataPath = '', [string]$SettingsPath = '', [datetime]$NowUtc = [DateTime]::UtcNow)
    $historyArgs = @{ CommandId=$CommandId; Title=$Title; AnswerText=$AnswerText; MarkdownText=$MarkdownText; SourceLabel=$SourceLabel; DataPath=$DataPath; SettingsPath=$SettingsPath; NowUtc=$NowUtc }
    Invoke-FfHistoryLocked -DataPath $DataPath -Action { Add-FfLocalHistoryEntryCore @historyArgs }.GetNewClosure()
}
function global:Clear-FfLocalHistory {
    param([string]$DataPath = '')
    Invoke-FfHistoryLocked -DataPath $DataPath -Action { Clear-FfLocalHistoryCore -DataPath $DataPath }.GetNewClosure()
}
function global:Save-FfLocalHistorySettings {
    param([string]$SettingsPath = '', [string]$DataPath = '', [bool]$Enabled = $false, [int]$RetentionDays = 7)
    $historyArgs = @{ SettingsPath=$SettingsPath; DataPath=$DataPath; Enabled=$Enabled; RetentionDays=$RetentionDays }
    Invoke-FfHistoryLocked -DataPath $DataPath -Action { Save-FfLocalHistorySettingsCore @historyArgs }.GetNewClosure()
}
