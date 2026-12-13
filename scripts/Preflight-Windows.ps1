#requires -Version 5.1
<#
Read-only FF Assistant test preflight. No API calls, clipboard access, microphone,
credential reading or writes unless -OutputPath or -Fast cache validation is supplied.
Optional -InstalledRoot compares only known historical program file names by SHA256;
it never scans or exports commands.json, transcripts, tokens or local user data.
#>
[CmdletBinding()]
param(
    [string]$InstalledRoot = '',
    [string]$OutputPath = '',
    [switch]$Fast,
    [string]$CachePath = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$messages = New-Object System.Collections.Generic.List[string]
$ok = $true
$nodeVersion = 'not_found'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
$nodeStamp = ''
if ($null -eq $node) {
    $messages.Add('node_not_found')
    $ok = $false
} else {
    try {
        $nodeFile = [IO.FileInfo]::new($node.Source)
        if ($nodeFile.Exists) {
            $nodeStamp = $node.Source + '|' + $nodeFile.Length + '|' + $nodeFile.LastWriteTimeUtc.Ticks
        }
    } catch {}
}
$windows = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
if (-not $windows) { $messages.Add('windows_required'); $ok = $false }
$psVersion = [string]$PSVersionTable.PSVersion
if ($PSVersionTable.PSVersion.Major -ne 5) {
    $messages.Add('windows_powershell_5_required'); $ok = $false
}
$required = @(
    'apps\desktop-windows-test\FirefliesGPT.ps1',
    'apps\desktop-windows-test\LiveManualUi.ps1',
    'integration\live-manual.mjs',
    'modules\live-copilot\SHA256SUMS.txt',
    'integration\live\manual-hint-service.mjs'
)
foreach ($rel in $required) {
    if (-not [IO.File]::Exists((Join-Path $root $rel))) {
        $messages.Add('missing_project_file:' + $rel); $ok = $false
    }
}
function Get-FfScriptsList {
    param([string]$RepoRoot, [string[]]$SubDirs)
    $allFiles = New-Object 'System.Collections.Generic.List[IO.FileInfo]'
    foreach ($rel in $SubDirs) {
        $dir = Join-Path $RepoRoot $rel
        if (-not [IO.Directory]::Exists($dir)) { continue }
        $dirInfo = [IO.DirectoryInfo]::new($dir)
        foreach ($f in $dirInfo.GetFiles('*.ps1', [IO.SearchOption]::AllDirectories)) {
            [void]$allFiles.Add($f)
        }
    }
    $arr = $allFiles.ToArray()
    [Array]::Sort($arr, [Comparison[IO.FileInfo]]{ param($a, $b) [StringComparer]::OrdinalIgnoreCase.Compare($a.FullName, $b.FullName) })
    return ,$arr
}
function Get-FfScriptsMetaSignature {
    param([string]$RepoRoot, [IO.FileInfo[]]$Files)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $manifest = New-Object System.Text.StringBuilder
    try {
        foreach ($f in $Files) {
            $relPath = $f.FullName.Substring($RepoRoot.Length + 1).Replace('\', '/')
            [void]$manifest.Append($relPath).Append('|').Append($f.Length).Append('|').Append($f.LastWriteTimeUtc.Ticks).Append("`n")
        }
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($manifest.ToString()))
        return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}
function Get-FfScriptsFingerprint {
    param([string]$RepoRoot, [IO.FileInfo[]]$Files)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $manifest = New-Object System.Text.StringBuilder
    try {
        foreach ($f in $Files) {
            $relPath = $f.FullName.Substring($RepoRoot.Length + 1).Replace('\', '/')
            $fs = [IO.File]::OpenRead($f.FullName)
            try {
                $bytes = $sha.ComputeHash($fs)
            } finally {
                $fs.Dispose()
            }
            $hex = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
            [void]$manifest.Append($relPath).Append('|').Append($f.Length).Append('|').Append($hex).Append("`n")
        }
        $manifestBytes = [Text.Encoding]::UTF8.GetBytes($manifest.ToString())
        $totalBytes = $sha.ComputeHash($manifestBytes)
        $combined = [BitConverter]::ToString($totalBytes).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
    return [ordered]@{
        files = $Files
        count = $Files.Count
        hash = $combined
    }
}

$parseErrors = 0
$parseErrorDetails = New-Object 'System.Collections.Generic.List[object]'
$paths = @('apps\desktop-windows-test', 'legacy', 'scripts', 'ci', 'integration')
$scriptFiles = Get-FfScriptsList -RepoRoot $root -SubDirs $paths
$preflightMode = 'full'
$parsedFiles = $scriptFiles.Count

$useFastCache = [bool]$Fast -and [string]::IsNullOrWhiteSpace($InstalledRoot) -and ($env:FF_PREFLIGHT_NO_CACHE -ne '1')
$effectiveCachePath = if (-not [string]::IsNullOrWhiteSpace($CachePath)) {
    $CachePath
} elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'preflight-cache-v1.json'
} else {
    ''
}

$metaHash = if ($useFastCache) { Get-FfScriptsMetaSignature -RepoRoot $root -Files $scriptFiles } else { '' }
$fp = $null
$cacheHit = $false
$cached = $null
if ($useFastCache -and $ok -and $effectiveCachePath -and [IO.File]::Exists($effectiveCachePath)) {
    try {
        $cachedRaw = [IO.File]::ReadAllText($effectiveCachePath, [Text.Encoding]::UTF8)
        $cached = $cachedRaw | ConvertFrom-Json -ErrorAction Stop
        if ($null -ne $cached -and
            $cached.schemaVersion -eq 2 -and
            ([string]$cached.root -ceq $root) -and
            ([string]$cached.psVersion -ceq $psVersion) -and
            ([int]$cached.fileCount -eq $scriptFiles.Count) -and
            ([string]$cached.metaHash -ceq $metaHash) -and
            ([string]$cached.nodeStamp -ceq $nodeStamp) -and
            ([string]$cached.nodeVersion -match '^v(\d+)\.(\d+)\.(\d+)$') -and
            ([int]$matches[1] -ge 20) -and
            ([int]$cached.parseErrors -eq 0)) {
            $cacheHit = $true
            $preflightMode = 'fast-cache-hit'
            $parsedFiles = 0
            $nodeVersion = [string]$cached.nodeVersion
            $fp = [ordered]@{
                files = $scriptFiles
                count = $scriptFiles.Count
                hash = [string]$cached.scriptsHash
            }
        }
    } catch {
        $cacheHit = $false
    }
}

if (-not $cacheHit) {
    if ($null -ne $node) {
        try {
            $versionLine = (& $node.Source --version 2>$null | Select-Object -First 1)
            if ($versionLine -match '^v(\d+)\.(\d+)\.(\d+)$') {
                $nodeVersion = $versionLine
                if ([int]$matches[1] -lt 20) { $messages.Add('node_below_20'); $ok = $false }
            } else { $messages.Add('node_version_unrecognized'); $ok = $false }
        } catch { $messages.Add('node_version_unavailable'); $ok = $false }
    }
    $fp = Get-FfScriptsFingerprint -RepoRoot $root -Files $scriptFiles
    if ($useFastCache -and $null -ne $cached -and
        $cached.schemaVersion -eq 2 -and
        ([string]$cached.root -ceq $root) -and
        ([string]$cached.psVersion -ceq $psVersion) -and
        ([int]$cached.fileCount -eq $fp.count) -and
        ([string]$cached.scriptsHash -ceq $fp.hash) -and
        ([int]$cached.parseErrors -eq 0)) {
        $cacheHit = $true
        $preflightMode = 'fast-cache-hit'
        $parsedFiles = 0
    }
}

if (-not $cacheHit) {
    foreach ($f in $fp.files) {
        $tokens = $null; $errors = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName,[ref]$tokens,[ref]$errors)
        if ($null -ne $errors) {
            $parseErrors += $errors.Length
            foreach ($issue in @($errors)) {
                if ($parseErrorDetails.Count -lt 40) {
                    $parseErrorDetails.Add([ordered]@{
                        file = $f.FullName.Substring($root.Length + 1)
                        line = $issue.Extent.StartLineNumber
                        column = $issue.Extent.StartColumnNumber
                        message = [string]$issue.Message
                    })
                }
            }
        }
    }
    if ($parseErrors -ne 0) { $messages.Add('powershell_parse_errors'); $ok = $false }
    if ($useFastCache) {
        $preflightMode = 'fast-cache-refresh'
        if ($effectiveCachePath) {
            try {
                if ($ok -and $parseErrors -eq 0) {
                    $cacheDir = Split-Path -Parent $effectiveCachePath
                    if ($cacheDir -and -not [IO.Directory]::Exists($cacheDir)) {
                        [void][IO.Directory]::CreateDirectory($cacheDir)
                    }
                    $cacheObj = [ordered]@{
                        schemaVersion = 2
                        root = $root
                        psVersion = $psVersion
                        fileCount = $fp.count
                        scriptsHash = $fp.hash
                        metaHash = $metaHash
                        nodeStamp = $nodeStamp
                        nodeVersion = $nodeVersion
                        parseErrors = 0
                        updatedAtUtc = [DateTime]::UtcNow.ToString('o')
                    }
                    $cacheJson = ConvertTo-Json -InputObject $cacheObj -Depth 3
                    $tmpCache = $effectiveCachePath + '.' + ([Guid]::NewGuid().ToString('N')) + '.tmp'
                    [IO.File]::WriteAllText($tmpCache, $cacheJson, [Text.UTF8Encoding]::new($false))
                    try {
                        if ([IO.File]::Exists($effectiveCachePath)) { [IO.File]::Delete($effectiveCachePath) }
                        [IO.File]::Move($tmpCache, $effectiveCachePath)
                    } catch {
                        [IO.File]::WriteAllText($effectiveCachePath, $cacheJson, [Text.UTF8Encoding]::new($false))
                        try { if ([IO.File]::Exists($tmpCache)) { [IO.File]::Delete($tmpCache) } } catch {}
                    }
                } elseif ([IO.File]::Exists($effectiveCachePath)) {
                    [IO.File]::Delete($effectiveCachePath)
                }
            } catch {}
        }
    }
}

$comparison = [ordered]@{ requested = $false; matched = 0; mismatched = 0; missing = 0; note = 'not_requested' }
if (-not [string]::IsNullOrWhiteSpace($InstalledRoot)) {
    $comparison.requested = $true
    $comparison.note = 'This is a candidate comparison, not an automatic approval of installed baseline.'
    if (-not (Test-Path -LiteralPath $InstalledRoot -PathType Container)) {
        $comparison.note = 'installed_path_not_found'
        $ok = $false
    } else {
        $baseline = Join-Path $root 'legacy\v4-recovered-candidate'
        if (-not (Test-Path -LiteralPath $baseline -PathType Container)) {
            $comparison.note = 'reference_baseline_not_found'
            $ok = $false
        } else {
            # Compare only the known legacy .ps1 files by exact name; do not scan user folders.
            foreach ($f in @(Get-ChildItem -LiteralPath $baseline -File -Filter '*.ps1')) {
                $target = Join-Path $InstalledRoot $f.Name
                if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
                    $comparison.missing++
                } elseif ((Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash -eq
                          (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
                    $comparison.matched++
                } else { $comparison.mismatched++ }
            }
            if ($comparison.missing -gt 0 -or $comparison.mismatched -gt 0) {
                $messages.Add('installed_code_differs_from_candidate')
                $ok = $false
            }
        }
    }
}
$report = [ordered]@{
    schemaVersion = 1
    check = 'ff_windows_offline_preflight'
    mode = $preflightMode
    ready = $ok
    platform = if ($windows) { 'windows' } else { 'other' }
    powerShell = $psVersion
    node = $nodeVersion
    checkedFiles = $fp.count
    parsedFiles = $parsedFiles
    scriptsHash = $fp.hash
    parseErrors = $parseErrors
    parseErrorDetails = @($parseErrorDetails.ToArray())
    installedComparison = $comparison
    warnings = @($messages.ToArray())
    privacy = 'No network, clipboard, microphone or secret reads; comparison limited to known .ps1 names.'
}
$json = ConvertTo-Json -InputObject $report -Depth 6
if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
    $outParent = Split-Path -Parent $OutputPath
    if ($outParent -and -not (Test-Path -LiteralPath $outParent -PathType Container)) {
        throw 'Output directory must exist; nothing written.'
    }
    [IO.File]::WriteAllText($OutputPath,$json,[System.Text.UTF8Encoding]::new($false))
}
$json
if (-not $ok) { exit 1 }
