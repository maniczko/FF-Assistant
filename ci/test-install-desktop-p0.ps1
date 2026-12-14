#requires -Version 5.1
# Offline PowerShell 5.1 contract test for FF-045 / FF-046 installer, checksums, update, rollback & autostart.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $root 'scripts\Install-DesktopP0.ps1'

$tmpBase = Join-Path ([IO.Path]::GetTempPath()) ('ff-install-test-' + [guid]::NewGuid().ToString('N'))
$installRoot = Join-Path $tmpBase 'Programs'
$profileRoot = Join-Path $tmpBase 'Profile'
$startupDir = Join-Path $tmpBase 'Startup'
try {
    [void][IO.Directory]::CreateDirectory($profileRoot)
    $userCmdFile = Join-Path $profileRoot 'commands.json'
    $sentinel = '{"custom":"preserve-user-prompts"}'
    [IO.File]::WriteAllText($userCmdFile, $sentinel, [Text.UTF8Encoding]::new($false))

    # 1. Fresh install on 0.8.3-p0.12 BUILD.json
    $out1 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Autostart -AutostartStartupDir $startupDir
    if ([IO.File]::ReadAllText($userCmdFile) -cne $sentinel) { throw 'Fresh install modified user commands.json' }
    $mfPath = Join-Path $profileRoot 'INSTALL-MANIFEST.json'
    if (-not (Test-Path -LiteralPath $mfPath)) { throw 'Missing INSTALL-MANIFEST.json' }
    $mf1 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ($mf1.version -cne '0.8.3-p0.12') { throw ('Unexpected version: ' + $mf1.version) }
    $sumFile = Join-Path ([string]$mf1.currentTarget) 'INSTALL-CHECKSUMS.sha256'
    if (-not (Test-Path -LiteralPath $sumFile)) { throw ('Missing INSTALL-CHECKSUMS.sha256 at ' + $sumFile) }
    $firstLine = ([IO.File]::ReadAllLines($sumFile, [Text.Encoding]::UTF8) | Select-Object -First 1)
    if ($firstLine -notmatch '^[a-f0-9]{64}\s{2}\S+$') { throw ('Invalid checksum format: ' + $firstLine) }
    $shimPath = Join-Path $startupDir 'FfAssistantP0.cmd'
    if (-not (Test-Path -LiteralPath $shimPath)) { throw 'Missing autostart startup shim' }
    if (([IO.File]::ReadAllText($shimPath, [Text.Encoding]::UTF8)) -notmatch 'RUN-DESKTOP') { throw 'Autostart shim missing launcher' }
    $currShim = Join-Path $profileRoot 'Launch-Current.cmd'
    if (-not (Test-Path -LiteralPath $currShim)) { throw 'Missing persistent Launch-Current.cmd shim' }
    if (([IO.File]::ReadAllText($currShim, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf1.currentTarget)) {
        throw 'Launch-Current.cmd does not point to currentTarget on install'
    }

    # 2. Update preserves user config and creates rollback backup target
    $out2 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Update -AutostartStartupDir $startupDir
    if ([IO.File]::ReadAllText($userCmdFile, [Text.Encoding]::UTF8) -cne $sentinel) { throw 'Update modified user commands.json' }
    $mf2 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if (-not $mf2.previousTarget -or -not (Test-Path -LiteralPath ([string]$mf2.previousTarget))) {
        throw 'Update did not record valid previousTarget for rollback'
    }

    # 3. Rollback restores previous target without touching commands.json and updates autostart shim
    $out3 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -Rollback -AutostartStartupDir $startupDir
    $mf3 = [IO.File]::ReadAllText($mfPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ([string]$mf3.currentTarget -cne [string]$mf2.previousTarget) { throw 'Rollback did not switch currentTarget' }
    if ([IO.File]::ReadAllText($userCmdFile, [Text.Encoding]::UTF8) -cne $sentinel) { throw 'Rollback modified user commands.json' }
    if (([IO.File]::ReadAllText($shimPath, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf3.currentTarget)) {
        throw 'Rollback did not point autostart shim back to previous target'
    }
    if (([IO.File]::ReadAllText($currShim, [Text.Encoding]::UTF8)) -notmatch [regex]::Escape([string]$mf3.currentTarget)) {
        throw 'Rollback did not update Launch-Current.cmd back to previous target'
    }

    # 4. DisableAutostart removes startup shim
    $out4 = & $installer -InstallRoot $installRoot -ProfileRoot $profileRoot -DisableAutostart -AutostartStartupDir $startupDir
    if (Test-Path -LiteralPath $shimPath) { throw 'DisableAutostart failed to remove startup shim' }

    $null = $out1, $out2, $out3, $out4
    Write-Output 'PASS: Installer (0.8.3-p0.12), SHA-256 checksums, update config preservation, rollback, and autostart verified'
} finally {
    if (Test-Path -LiteralPath $tmpBase) { Remove-Item -LiteralPath $tmpBase -Recurse -Force -ErrorAction SilentlyContinue }
}