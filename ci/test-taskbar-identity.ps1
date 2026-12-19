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

$liveUi = [IO.File]::ReadAllText((Join-Path $app 'LiveManualUi.ps1'))
if (-not $liveUi.Contains('Set-FfFormBrandIcon')) { throw 'LiveManualUi.ps1 must apply the brand form icon before showing the main window' }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$testForm = New-Object Windows.Forms.Form
try {
    Set-FfFormBrandIcon -Form $testForm
    if ($null -eq $testForm.Icon) { throw 'Set-FfFormBrandIcon did not assign Form.Icon' }
    $null = $testForm.Handle
    $icoFile = Get-FfBrandIconFilePath
    if (-not $icoFile -or -not [IO.File]::Exists($icoFile)) { throw 'Brand .ico file was not materialized on disk' }
} finally {
    $testForm.Dispose()
}

$accCmd = [IO.File]::ReadAllText((Join-Path $root 'RUN-DESKTOP-ACCEPTANCE.cmd'))
if ($accCmd -match 'FF_P0_TECHNICAL=1') { throw 'RUN-DESKTOP-ACCEPTANCE.cmd must not force FF_P0_TECHNICAL=1 (blocks Kalendarz and Wiedza tabs)' }
$vbs = [IO.File]::ReadAllText((Join-Path $root 'scripts\Launch-DesktopHidden.vbs'))
if ($vbs -match 'FF_P0_TECHNICAL"\)\s*=\s*"1"') { throw 'Launch-DesktopHidden.vbs must not force FF_P0_TECHNICAL=1' }

'PASS: explicit AppUserModelID ' + $actual + ' + Form.Icon + relaunch icon before show; Kalendarz/Wiedza unlocked; editor process covered'
