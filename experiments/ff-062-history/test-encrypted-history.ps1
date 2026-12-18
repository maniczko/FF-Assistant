$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'EncryptedHistory.ps1')
$dir = Join-Path ([System.IO.Path]::GetTempPath()) ('ff062-test-' + [guid]::NewGuid().ToString('N'))
[System.IO.Directory]::CreateDirectory($dir) | Out-Null
try {
    $file = Join-Path $dir 'history.bin'
    $secret = 'synthetic-only-sample-381673'
    if (Write-EncryptedHistory -Path $file -Entries @(@{id='1';text=$secret})) { throw 'Default enabled' }
    if (Test-Path -LiteralPath $file) { throw 'Disabled store wrote a file' }
    if (-not (Write-EncryptedHistory -Path $file -Enabled $true -Entries @(@{id='1';text=$secret}))) { throw 'Write failed' }
    if ([System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes($file)).Contains($secret)) { throw 'Plaintext in storage' }
    $entries = @(Read-EncryptedHistory -Path $file)
    if ($entries.Count -ne 1 -or $entries[0].text -ne $secret) { throw 'Read mismatch' }
    Write-EncryptedHistory -Path $file -Enabled $true -Entries @(@{id='2';text='replacement'}) | Out-Null
    $entries = @(Read-EncryptedHistory -Path $file)
    if ($entries.Count -ne 1 -or $entries[0].id -ne '2') { throw 'Replacement failed' }
    [System.IO.File]::WriteAllBytes($file, [byte[]](1,2,3))
    $failed = $false
    try { Read-EncryptedHistory -Path $file | Out-Null } catch { $failed = $true }
    if (-not $failed) { throw 'Corrupt ciphertext accepted' }
    if (-not (Clear-EncryptedHistory -Path $file)) { throw 'Clear failed' }
    if (@(Read-EncryptedHistory -Path $file).Count -ne 0) { throw 'Empty history failed' }
    Write-Output 'PASS disabled, DPAPI roundtrip, plaintext check, replacement, corruption, delete'
} finally { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
