#requires -Version 5.1
# FF-029 / FF-180: Windows DPAPI (CurrentUser) API key & token storage, masking, and env fallback.

Add-Type -AssemblyName System.Security

function global:Get-FfProfileSecretPath {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$FileName,
        [string]$ProfileDirName = 'FfAssistant-P0'
    )
    $localApp = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($localApp)) {
        $localApp = [Environment]::GetFolderPath('LocalApplicationData')
    }
    return [IO.Path]::Combine($localApp, $ProfileDirName, $FileName)
}

function global:ConvertTo-FfMaskedSecret {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Secret = '')
    $trimmed = ([string]$Secret).Trim()
    if (-not $trimmed) { return '' }
    if ($trimmed.Length -le 8) { return '***' }
    $prefixLen = if ($trimmed.StartsWith('sk-proj-', [StringComparison]::Ordinal)) { 8 } elseif ($trimmed.StartsWith('secret_', [StringComparison]::Ordinal)) { 7 } elseif ($trimmed.StartsWith('ntn_', [StringComparison]::Ordinal)) { 4 } elseif ($trimmed.StartsWith('sk-', [StringComparison]::Ordinal)) { 3 } else { 2 }
    if ($trimmed.Length -le ($prefixLen + 4)) { return '***' + $trimmed.Substring($trimmed.Length - 2) }
    return ($trimmed.Substring(0, $prefixLen) + '...' + $trimmed.Substring($trimmed.Length - 4))
}

function global:Test-FfSecretTokenFormat {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Secret = '')
    $trimmed = ([string]$Secret).Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) { return $false }
    if ($trimmed.Length -lt 16 -or $trimmed.Length -gt 512) { return $false }
    if ($trimmed -match '[\s\x00-\x1F\x7F]') { return $false }
    return $true
}

function global:Save-FfProtectedSecret {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$Secret,
        [Parameter(Mandatory=$true)][string]$Path,
        [string]$InvalidMessage = 'Nieprawidlowy format sekretu API (min. 16 znakow bez spacji).'
    )
    $trimmed = ([string]$Secret).Trim()
    if (-not (Test-FfSecretTokenFormat -Secret $trimmed)) { throw $InvalidMessage }
    $dir = [IO.Path]::GetDirectoryName($Path)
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
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, $bak) }
        else { [IO.File]::Move($tmp, $Path) }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
        if ([IO.File]::Exists($bak)) { [IO.File]::Delete($bak) }
    }
    return [pscustomobject]@{
        Saved = $true
        Source = 'dpapi'
        Masked = (ConvertTo-FfMaskedSecret -Secret $trimmed)
        Path = $Path
    }
}

function global:Read-FfEnvSecret {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$EnvVarName)
    $val = [Environment]::GetEnvironmentVariable($EnvVarName, 'Process')
    if ([string]::IsNullOrWhiteSpace($val)) {
        $val = [Environment]::GetEnvironmentVariable($EnvVarName, 'User')
    }
    if (Test-FfSecretTokenFormat -Secret $val) { return ([string]$val).Trim() }
    return ''
}

function global:Read-FfProtectedSecret {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)][string]$EnvVarName,
        [switch]$PreferEnv
    )
    if ($PreferEnv) {
        $ev = Read-FfEnvSecret -EnvVarName $EnvVarName
        if ($ev) { return $ev }
    }
    if ([IO.File]::Exists($Path)) {
        try {
            $blob = [IO.File]::ReadAllBytes($Path)
            if ($blob -and $blob.Length -gt 0) {
                $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
                    $blob,
                    $null,
                    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
                )
                try {
                    $decoded = ([Text.Encoding]::UTF8.GetString($plainBytes)).Trim()
                    if (Test-FfSecretTokenFormat -Secret $decoded) { return $decoded }
                } finally {
                    [Array]::Clear($plainBytes, 0, $plainBytes.Length)
                }
            }
        } catch {
            return ''
        }
    }
    if (-not $PreferEnv) {
        $ev = Read-FfEnvSecret -EnvVarName $EnvVarName
        if ($ev) { return $ev }
    }
    return ''
}

function global:Get-FfProtectedSecretStatus {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)][string]$EnvVarName
    )
    $dpapiVal = Read-FfProtectedSecret -Path $Path -EnvVarName $EnvVarName
    if ([IO.File]::Exists($Path) -and -not [string]::IsNullOrWhiteSpace($dpapiVal)) {
        return [pscustomobject]@{
            HasKey = $true
            Source = 'dpapi'
            Masked = (ConvertTo-FfMaskedSecret -Secret $dpapiVal)
            Path = $Path
        }
    }
    $envVal = Read-FfEnvSecret -EnvVarName $EnvVarName
    if ($envVal) {
        return [pscustomobject]@{
            HasKey = $true
            Source = 'env'
            Masked = (ConvertTo-FfMaskedSecret -Secret $envVal)
            Path = $Path
        }
    }
    return [pscustomobject]@{ HasKey = $false; Source = 'none'; Masked = ''; Path = $Path }
}

function global:Remove-FfProtectedSecret {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$Path)
    if ([IO.File]::Exists($Path)) { [IO.File]::Delete($Path); return $true }
    return $false
}

function global:Get-FfDefaultApiSecretPath {
    [CmdletBinding()]
    param([string]$ProfileDirName = 'FfAssistant-P0')
    return (Get-FfProfileSecretPath -FileName 'openai-api-key.dpapi' -ProfileDirName $ProfileDirName)
}
function global:Test-FfOpenAiKeyFormat {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$ApiKey = '')
    return (Test-FfSecretTokenFormat -Secret $ApiKey)
}
function global:Save-FfOpenAiApiKey {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$ApiKey, [string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    return (Save-FfProtectedSecret -Secret $ApiKey -Path $path -InvalidMessage 'Nieprawidlowy format klucza API OpenAI (min. 16 znakow bez spacji).')
}
function global:Read-FfOpenAiApiKey {
    [CmdletBinding()]
    param([string]$SecretPath = '', [switch]$PreferEnv)
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    return (Read-FfProtectedSecret -Path $path -EnvVarName 'OPENAI_API_KEY' -PreferEnv:$PreferEnv)
}
function global:Get-FfOpenAiApiKeyStatus {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    return (Get-FfProtectedSecretStatus -Path $path -EnvVarName 'OPENAI_API_KEY')
}
function global:Remove-FfOpenAiApiKey {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultApiSecretPath } else { $SecretPath }
    return (Remove-FfProtectedSecret -Path $path)
}

function global:Get-FfDefaultNotionSecretPath {
    [CmdletBinding()]
    param([string]$ProfileDirName = 'FfAssistant-P0')
    return (Get-FfProfileSecretPath -FileName 'notion-api-token.dpapi' -ProfileDirName $ProfileDirName)
}
function global:Test-FfNotionTokenFormat {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Token = '')
    return (Test-FfSecretTokenFormat -Secret $Token)
}
function global:Save-FfNotionApiToken {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$Token, [string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultNotionSecretPath } else { $SecretPath }
    return (Save-FfProtectedSecret -Secret $Token -Path $path -InvalidMessage 'Nieprawidlowy format tokena Notion (min. 16 znakow bez spacji).')
}
function global:Read-FfNotionApiToken {
    [CmdletBinding()]
    param([string]$SecretPath = '', [switch]$PreferEnv)
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultNotionSecretPath } else { $SecretPath }
    return (Read-FfProtectedSecret -Path $path -EnvVarName 'NOTION_API_KEY' -PreferEnv:$PreferEnv)
}
function global:Get-FfNotionApiTokenStatus {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultNotionSecretPath } else { $SecretPath }
    return (Get-FfProtectedSecretStatus -Path $path -EnvVarName 'NOTION_API_KEY')
}
function global:Remove-FfNotionApiToken {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultNotionSecretPath } else { $SecretPath }
    return (Remove-FfProtectedSecret -Path $path)
}

function global:Get-FfDefaultFirefliesSecretPath {
    [CmdletBinding()]
    param([string]$ProfileDirName = 'FfAssistant-P0')
    return (Get-FfProfileSecretPath -FileName 'fireflies-api-key.dpapi' -ProfileDirName $ProfileDirName)
}
function global:Save-FfFirefliesApiKey {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$ApiKey, [string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultFirefliesSecretPath } else { $SecretPath }
    return (Save-FfProtectedSecret -Secret $ApiKey -Path $path -InvalidMessage 'Nieprawidlowy format klucza API Fireflies (min. 16 znakow bez spacji).')
}
function global:Read-FfFirefliesApiKey {
    [CmdletBinding()]
    param([string]$SecretPath = '', [switch]$PreferEnv)
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultFirefliesSecretPath } else { $SecretPath }
    return (Read-FfProtectedSecret -Path $path -EnvVarName 'FIREFLIES_API_KEY' -PreferEnv:$PreferEnv)
}
function global:Get-FfFirefliesApiKeyStatus {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultFirefliesSecretPath } else { $SecretPath }
    return (Get-FfProtectedSecretStatus -Path $path -EnvVarName 'FIREFLIES_API_KEY')
}
function global:Remove-FfFirefliesApiKey {
    [CmdletBinding()]
    param([string]$SecretPath = '')
    $path = if ([string]::IsNullOrWhiteSpace($SecretPath)) { Get-FfDefaultFirefliesSecretPath } else { $SecretPath }
    return (Remove-FfProtectedSecret -Path $path)
}