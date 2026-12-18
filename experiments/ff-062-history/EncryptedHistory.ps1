# Standalone experimental store, not connected to the application.
Add-Type -AssemblyName System.Security

function Read-EncryptedHistory {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return @() }
    $encrypted = [System.IO.File]::ReadAllBytes($Path)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $json = [System.Text.Encoding]::UTF8.GetString($plain)
        $parsed = ConvertFrom-Json -InputObject $json -ErrorAction Stop
        if ($null -eq $parsed -or $parsed.version -ne 1 -or $null -eq $parsed.entries) { throw 'Invalid encrypted history format' }
        return @($parsed.entries)
    } finally { [Array]::Clear($plain, 0, $plain.Length) }
}

function Write-EncryptedHistory {
    param([Parameter(Mandatory=$true)][string]$Path, [AllowEmptyCollection()][object[]]$Entries, [bool]$Enabled = $false)
    if (-not $Enabled) { return $false }
    $parent = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath($Path))
    if (-not (Test-Path -LiteralPath $parent -PathType Container)) { throw 'History directory does not exist' }
    $json = ConvertTo-Json -InputObject @{ version = 1; entries = @($Entries) } -Depth 20 -Compress
    $plain = [System.Text.Encoding]::UTF8.GetBytes($json)
    try { $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser) }
    finally { [Array]::Clear($plain, 0, $plain.Length) }
    $temp = Join-Path $parent ('.history-' + [guid]::NewGuid().ToString('N') + '.tmp')
    $backup = $temp + '.bak'
    try {
        [System.IO.File]::WriteAllBytes($temp, $encrypted)
        if (Test-Path -LiteralPath $Path -PathType Leaf) { [System.IO.File]::Replace($temp, $Path, $backup) }
        else { [System.IO.File]::Move($temp, $Path) }
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
    }
    return $true
}

function Clear-EncryptedHistory {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (Test-Path -LiteralPath $Path -PathType Leaf) { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop }
    return (-not (Test-Path -LiteralPath $Path))
}
