#requires -Version 5.1
# Saves Fireflies API Key into Windows CurrentUser DPAPI store cleanly.

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'ApiSecretStore.ps1')

$sec = Read-Host -Prompt 'Wklej Fireflies API Key (znaki ukryte)' -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
    $plain = ([System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)).Trim()
    Save-FfFirefliesApiKey -ApiKey $plain
} finally {
    if ($bstr -ne [IntPtr]::Zero) {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
    $plain = $null
}

Get-FfFirefliesApiKeyStatus | Format-List
