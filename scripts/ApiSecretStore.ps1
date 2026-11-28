#requires -Version 5.1
# FF-029: Windows DPAPI (CurrentUser) API key storage, masking, format check, and env fallback.

Add-Type -AssemblyName System.Security

function Get-FfDefaultApiSecretPath {
    [CmdletBinding()]
    param([string]$ProfileDirName = 'FfAssistant-P0')
    $localApp = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($localApp)) {
        $localApp = [Environment]::GetFolderPath('LocalApplicationData')
    }
    return [IO.Path]::Combine($localApp, $ProfileDirName, 'openai-api-key.dpapi')
}

function ConvertTo-FfMaskedSecret {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Secret = '')
    $trimmed = ([string]$Secret).Trim()
    if (-not $trimmed) { return '' }
    if ($trimmed.Length -le 8) { return '***' }
    $prefixLen = if ($trimmed.StartsWith('sk-proj-', [StringComparison]::Ordinal)) { 8 } elseif ($trimmed.StartsWith('sk-', [StringComparison]::Ordinal)) { 3 } else { 2 }
    if ($trimmed.Length -le ($prefixLen + 4)) { return '***' + $trimmed.Substring($trimmed.Length - 2) }
    return ($trimmed.Substring(0, $prefixLen) + '...' + $trimmed.Substring($trimmed.Length - 4))
}

function Test-FfOpenAiKeyFormat {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$ApiKey = '')
    $trimmed = ([string]$ApiKey).Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) { return $false }
    if ($trimmed.Length -lt 16 -or $trimmed.Length -gt 512) { return $false }
    if ($trimmed -match '[\s\x00-\x1F\x7F]') { return $false }
    return $true
}

function Save-FfOpenAiApiKey {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$ApiKey,
        [string]$SecretPath = ''
    )
    $trimmed = ([string]$ApiKey).Trim()
    if (-not (Test-FfOpenAiKeyFormat -ApiKey $trimmed)) {
        throw 'Nieprawidłowy format klucza API OpenAI (min. 16 znaków bez spacji).'
    }
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    $dir = [IO.Path]::GetDirectoryName($path)
    if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $plainBytes = [Text.Encoding]::UTF8.GetBytes($trimmed)
    $protectedBytes = [System.Security.Cryptography.ProtectedData]::Protect(
        $plainBytes,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [Array]::Clear($plainBytes, 0, $plainBytes.Length)
    $tmp = [IO.Path]::Combine($dir, ('.secret-' + [guid]::NewGuid().ToString('N') + '.tmp'))
    $bak = [IO.Path]::Combine($dir, ('.secret-' + [guid]::NewGuid().ToString('N') + '.bak'))
    try {
        [IO.File]::WriteAllBytes($tmp, $protectedBytes)
        if ([IO.File]::Exists($path)) {
            [IO.File]::Replace($tmp, $path, $bak)
        } else {
            [IO.File]::Move($tmp, $path)
        }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
        if ([IO.File]::Exists($bak)) { [IO.File]::Delete($bak) }
    }
    return [pscustomobject]@{
        Saved = $true
        Source = 'dpapi'
        Masked = (ConvertTo-FfMaskedSecret -Secret $trimmed)
        Path = $path
    }
}

function Read-FfOpenAiApiKey {
    [CmdletBinding()]
    param(
        [string]$SecretPath = '',
        [switch]$PreferEnv
    )
    if ($PreferEnv) {
        $envVal = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'Process')
        if ([string]::IsNullOrWhiteSpace($envVal)) {
            $envVal = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User')
        }
        if (Test-FfOpenAiKeyFormat -ApiKey $envVal) {
            return ([string]$envVal).Trim()
        }
    }
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    if ([IO.File]::Exists($path)) {
        try {
            $blob = [IO.File]::ReadAllBytes($path)
            if ($blob -and $blob.Length -gt 0) {
                $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
                    $blob,
                    $null,
                    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
                )
                try {
                    $decoded = ([Text.Encoding]::UTF8.GetString($plainBytes)).Trim()
                    if (Test-FfOpenAiKeyFormat -ApiKey $decoded) { return $decoded }
                } finally {
                    [Array]::Clear($plainBytes, 0, $plainBytes.Length)
                }
            }
        } catch {
            return ''
        }
    }
    if (-not $PreferEnv) {
        $envFallback = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'Process')
        if ([string]::IsNullOrWhiteSpace($envFallback)) {
            $envFallback = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User')
        }
        if (Test-FfOpenAiKeyFormat -ApiKey $envFallback) {
            return ([string]$envFallback).Trim()
        }
    }
    return ''
}

function Get-FfOpenAiApiKeyStatus {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    $dpapiVal = Read-FfOpenAiApiKey -SecretPath $path
    if ([IO.File]::Exists($path) -and -not [string]::IsNullOrWhiteSpace($dpapiVal)) {
        return [pscustomobject]@{
            HasKey = $true
            Source = 'dpapi'
            Masked = (ConvertTo-FfMaskedSecret -Secret $dpapiVal)
            Path = $path
        }
    }
    $envVal = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'Process')
    if ([string]::IsNullOrWhiteSpace($envVal)) {
        $envVal = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User')
    }
    if (Test-FfOpenAiKeyFormat -ApiKey $envVal) {
        return [pscustomobject]@{
            HasKey = $true
            Source = 'env'
            Masked = (ConvertTo-FfMaskedSecret -Secret $envVal)
            Path = $path
        }
    }
    return [pscustomobject]@{
        HasKey = $false
        Source = 'none'
        Masked = ''
        Path = $path
    }
}

function Remove-FfOpenAiApiKey {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    if ([IO.File]::Exists($path)) {
        [IO.File]::Delete($path)
        return $true
    }
    return $false
}
