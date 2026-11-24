#requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\FfAssistant-P0'))

$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $PSScriptRoot
$build = Get-Content -LiteralPath (Join-Path $source 'BUILD.json') -Raw | ConvertFrom-Json
if ($build.version -notmatch '^0\.8\.2-p0\.[0-9]+$' -or $build.commit -notmatch '^[a-f0-9]{40}$') {
    throw 'Invalid FF Assistant P0 build manifest.'
}
$target = Join-Path $InstallRoot ($build.version + '-' + $build.commit.Substring(0,8))
if (Test-Path -LiteralPath $target) { throw ('This experimental build is already installed: ' + $target) }
$files = @('BUILD.json','README-DESKTOP-P0.md','FF-P0-STAN-I-ODBIOR.md','RUN-DESKTOP-P0.cmd',
    'RUN-DESKTOP-P0-OFFLINE.cmd','DIAGNOSTYKA-ODCZYT-P0.cmd','apps','integration','modules','scripts')
foreach ($file in $files) {
    if (!(Test-Path -LiteralPath (Join-Path $source $file))) { throw 'Incomplete P0 package. Extract the entire ZIP.' }
}
$null = New-Item -ItemType Directory -Path $target
foreach ($file in $files) {
    Copy-Item -LiteralPath (Join-Path $source $file) -Destination $target -Recurse
}
Write-Output ('FF Assistant P0 installed: ' + $target)
Write-Output ('Launcher: ' + (Join-Path $target 'RUN-DESKTOP-P0.cmd'))
