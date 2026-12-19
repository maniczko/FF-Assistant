#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$portable = Join-Path $root 'runtime\node-v22.16.0-win-x64'
if (-not (Test-Path -LiteralPath (Join-Path $portable 'node.exe'))) {
    $portable = Join-Path $root 'runtime\node-v22.16.0-win-arm64'
}
if (Test-Path -LiteralPath (Join-Path $portable 'node.exe')) {
    $env:Path = $portable + ';' + $env:Path
}
& powershell.exe -NoLogo -NoProfile -STA -File (Join-Path $root 'scripts\Start-Windows-LiveManual.ps1')
if ($LASTEXITCODE -ne 0) { throw ('Test host failed with exit code ' + $LASTEXITCODE) }