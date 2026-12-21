#requires -Version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff066-export-import.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'apps\desktop-windows-test\Commands.ps1')

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff066-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $safeCmd = [pscustomobject]@{ Id='custom-1'; Name='Bezpieczny'; Prompt='Podsumuj ustalenia z fragmentu.'; Shortcut='Ctrl+Alt+5'; Enabled=$true }
    $exportOk = Get-FirefliesExportJson -Commands @($safeCmd)
    if ($exportOk -notmatch '"Id":\s*"custom-1"') { throw 'Expected valid JSON export.' }

    # 1) Block credentials pasted inside Prompt
    foreach ($secret in @(
        'Uzyj klucza sk-proj-abcdefghijklmnopqrstuvwxyz123456',
        'Token ntn_1234567890abcdefghijklmnop',
        'Naglowek Bearer abcdefghijklmnopqrstuvwxyz12345'
    )) {
        $blocked = $false
        try {
            $badCmd = [pscustomobject]@{ Id='leak-sec'; Name='Test'; Prompt=$secret; Shortcut=''; Enabled=$true }
            [void](Get-FirefliesExportJson -Commands @($badCmd))
        } catch { $blocked = $true }
        if (-not $blocked) { throw "Credential inside Prompt was not blocked: $secret" }
    }

    # 2) Block transcript-like timestamped or multi-speaker excerpts pasted inside Prompt
    foreach ($transcriptText in @(
        "10:15 Jan: Spotkanie testowe`n10:16 Anna: Potwierdzam",
        "Jan Kowalski: Zgadzam sie na termin`nAnna Nowak: Wysylam oferte jutro"
    )) {
        $blockedTx = $false
        try {
            $txCmd = [pscustomobject]@{ Id='leak-tx'; Name='Test'; Prompt=$transcriptText; Shortcut=''; Enabled=$true }
            [void](Get-FirefliesExportJson -Commands @($txCmd))
        } catch { $blockedTx = $true }
        if (-not $blockedTx) { throw 'Transcript dialogue inside Prompt must be blocked from export.' }
    }

    # 3) Failed import (malformed JSON / invalid schema) must keep target commands.json untouched
    $targetPath = Join-Path $tmpDir 'commands.json'
    Save-FirefliesCommands -Path $targetPath -Commands @($safeCmd)
    $beforeBytes = [IO.File]::ReadAllText($targetPath, [Text.Encoding]::UTF8)

    foreach ($badBody in @(
        '{ broken json',
        '[{"Id":"bad id with spaces","Name":"X","Prompt":"P"}]'
    )) {
        $badImportPath = Join-Path $tmpDir ('bad-' + [guid]::NewGuid().ToString('N') + '.json')
        [IO.File]::WriteAllText($badImportPath, $badBody, [Text.Encoding]::UTF8)
        $rejected = $false
        try { [void](Import-FirefliesCommands -SourcePath $badImportPath -TargetPath $targetPath) } catch { $rejected = $true }
        if (-not $rejected) { throw "Invalid import file should have been rejected: $badBody" }
    }
    $afterBytes = [IO.File]::ReadAllText($targetPath, [Text.Encoding]::UTF8)
    if ($afterBytes -cne $beforeBytes) { throw 'Failed import modified existing commands library!' }

    Write-Output 'PASS: FF-066 export secret/transcript guards & atomic schema-validated import verified.'
} finally {
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
