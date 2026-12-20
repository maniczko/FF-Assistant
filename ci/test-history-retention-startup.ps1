#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$tempDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-history-start-' + [guid]::NewGuid().ToString('N'))
$previousLocalAppData = $env:LOCALAPPDATA
[void][IO.Directory]::CreateDirectory($tempDir)
$env:LOCALAPPDATA = $tempDir
$form = $null
try {
    . (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
    $paths = Get-FfLocalHistoryPaths -BaseDir (Join-Path $tempDir 'FfAssistant-P0')
    [void](Save-FfLocalHistorySettings -SettingsPath $paths.SettingsPath -DataPath $paths.DataPath -Enabled $true -RetentionDays 7)
    [void](Add-FfLocalHistoryEntry -CommandId 'test' -Title 'Expired' -AnswerText 'old' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc ([DateTime]::UtcNow.AddDays(-8)))
    $form = New-Object Windows.Forms.Form
    $status = New-Object Windows.Forms.Label
    $preview = New-Object Windows.Forms.TextBox
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    $cleaned = $false
    do {
        [Windows.Forms.Application]::DoEvents()
        $cipher = [IO.File]::ReadAllBytes($paths.DataPath)
        $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        $cleaned = ([Text.Encoding]::UTF8.GetString($plain) -match '^\[\s*\]$')
        if (-not $cleaned) { Start-Sleep -Milliseconds 100 }
    } while (-not $cleaned -and [DateTime]::UtcNow -lt $deadline)
    if (-not $cleaned) { throw 'Startup did not prune expired history' }
    Write-Output 'PASS: startup prunes expired history.'
} finally {
    if ($form) { $form.Close(); $form.Dispose() }
    $env:LOCALAPPDATA = $previousLocalAppData
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}
