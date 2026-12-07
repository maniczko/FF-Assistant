#requires -Version 5.1
<# Offline Windows PowerShell 5.1 smoke for the v0.5 WinForms integration.
   Does NOT show a GUI, register a global hotkey, launch Fireflies or OpenAI.
#>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$module=Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1'
if(!(Test-Path -LiteralPath $module -PathType Leaf)){throw 'Manual UI script missing'}
. $module
if(-not (Get-Command Register-FfLiveManualUi -CommandType Function -ErrorAction SilentlyContinue)){
 throw 'Manual UI function not loaded'
}
$source=Get-Content -LiteralPath $module -Raw
$pattern="(?s)Add-Type\s+-TypeDefinition\s+@'\s*\n(.*?)\r?\n'@"
$matched=[regex]::Match($source,$pattern)
if(-not $matched.Success){throw 'Native Win32 helper C# source not found'}
Add-Type -TypeDefinition $matched.Groups[1].Value -ReferencedAssemblies @('System.Windows.Forms','System.Drawing') -ErrorAction Stop
if(-not ('FfLiveHotkeyFilter' -as [type]) -or -not ('FfLiveHintPopup' -as [type])){
 throw 'Native hotkey and nonactivating popup failed to compile'
}
Write-Output 'PASS: PowerShell 5.1 manual UI function and Win32/WinForms helper compiled (no GUI or API)'
