#requires -Version 5.1
<#
Read-only FF Assistant test preflight. No API calls, clipboard access, microphone,
credential reading or writes unless -OutputPath is explicitly supplied.
Optional -InstalledRoot compares only known historical program file names by SHA256;
it never scans or exports commands.json, transcripts, tokens or local user data.
#>
[CmdletBinding()]
param(
    [string]$InstalledRoot = '',
    [string]$OutputPath = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$messages = New-Object System.Collections.Generic.List[string]
$ok = $true
$nodeVersion = 'not_found'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if ($null -eq $node) {
    $messages.Add('node_not_found')
    $ok = $false
} else {
    try {
        $versionLine = (& $node.Source --version 2>$null | Select-Object -First 1)
        if ($versionLine -match '^v(\d+)\.(\d+)\.(\d+)$') {
            $nodeVersion = $versionLine
            if ([int]$matches[1] -lt 20) { $messages.Add('node_below_20'); $ok = $false }
        } else { $messages.Add('node_version_unrecognized'); $ok = $false }
    } catch { $messages.Add('node_version_unavailable'); $ok = $false }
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
    if (-not (Test-Path -LiteralPath (Join-Path $root $rel) -PathType Leaf)) {
        $messages.Add('missing_project_file:' + $rel); $ok = $false
    }
}
$parseErrors = 0
$parseErrorDetails = New-Object 'System.Collections.Generic.List[object]'
$paths = @('apps\desktop-windows-test', 'legacy', 'scripts', 'ci', 'integration')
foreach ($rel in $paths) {
    $dir = Join-Path $root $rel
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { continue }
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -File -Recurse -Filter '*.ps1')) {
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
}
if ($parseErrors -ne 0) { $messages.Add('powershell_parse_errors'); $ok = $false }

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
    ready = $ok
    platform = if ($windows) { 'windows' } else { 'other' }
    powerShell = $psVersion
    node = $nodeVersion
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
