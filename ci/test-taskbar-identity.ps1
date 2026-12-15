#requires -Version 5.1
# Taskbar identity contract: FF windows must not group under powershell.exe (PowerShell icon).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'apps\desktop-windows-test'
. (Join-Path $app 'WpfNotification.ps1')

if (Get-FfProcessAppIdentity) { throw 'Fresh process unexpectedly has an explicit AppUserModelID' }
if (-not (Set-FfProcessAppIdentity)) { throw 'Set-FfProcessAppIdentity failed' }
$actual = Get-FfProcessAppIdentity
if ($actual -cne $global:FfTaskbarAppId) { throw ('Wrong AppUserModelID: ' + $actual) }
if ($null -eq (Get-FfBrandIconBytes)) { throw 'Brand window icon missing; taskbar would show a blank icon' }

$gpt = [IO.File]::ReadAllText((Join-Path $app 'FirefliesGPT.ps1'))
$setAt = $gpt.IndexOf('Set-FfProcessAppIdentity')
$runAt = $gpt.IndexOf('[Windows.Forms.Application]::Run($form)')
if ($setAt -lt 0 -or $runAt -lt 0 -or $setAt -gt $runAt) { throw 'FirefliesGPT.ps1 must set the taskbar identity before showing the main window' }
$editor = [IO.File]::ReadAllText((Join-Path $app 'Edytor-polecen.ps1'))
if (-not $editor.Contains('Set-FfProcessAppIdentity')) { throw 'Edytor-polecen.ps1 (separate process) must set the taskbar identity' }

'PASS: explicit AppUserModelID ' + $actual + ' set before the main window; editor process covered'
