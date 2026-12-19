#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$marker = Join-Path $root '.ff-assistant-preview.json'
if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Installation marker not found. Refusing removal.' }
$manifest = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
if ($manifest.appId -ne 'ff-assistant-preview-0.8') { throw 'Invalid installation marker.' }
$allowedRoot = Join-Path $env:LOCALAPPDATA 'Programs\FfAssistant-Preview'
$absoluteRoot = [IO.Path]::GetFullPath($root)
if (-not $absoluteRoot.StartsWith(([IO.Path]::GetFullPath($allowedRoot) + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe install path.' }
Write-Host ('Uninstall Ff Assistant TEST from: ' + $absoluteRoot)
$confirm = Read-Host 'Enter USUN to confirm (does not touch original Fireflies GPT installation)'
if ($confirm -cne 'USUN') { Write-Host 'Cancelled.'; return }
foreach ($shortcut in @($manifest.shortcuts)) {
    if ($null -eq $shortcut) { continue }
    $path = [string]$shortcut
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        try {
            $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
            if ([string]$lnk.Arguments -like ('*' + $root + '*')) {
                Remove-Item -LiteralPath $path -Force
            }
        } catch { Write-Warning ('Shortcut not removed: ' + $_.Exception.Message) }
    }
}
Remove-Item -LiteralPath $absoluteRoot -Recurse -Force
Write-Host 'Uninstall completed.'