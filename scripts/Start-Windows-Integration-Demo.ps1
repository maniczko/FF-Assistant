#requires -Version 5.1
<# Safe launch of the derived app. This does not install anything, configure
   startup, register hotkeys, or launch Fireflies; contains an explicit mock button.
#>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root = Split-Path -Parent $PSScriptRoot
$entry=Join-Path $root 'apps\desktop-windows-test\FirefliesGPT.ps1'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Missing test app' }
# Always run STA; -File avoids executing untrusted arbitrary command text.
& powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File $entry
if ($LASTEXITCODE -ne 0) { throw ('Test app exited with status ' + $LASTEXITCODE) }
