#requires -Version 5.1
# Disposable independent UI smoke; does NOT modify the existing FirefliesGPT UI.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$hint=& (Join-Path $PSScriptRoot 'Invoke-LiveMockHint.ps1')
if(-not $hint -or $hint.origin -ne 'synthetic-fixture-only'){throw 'Unexpected mock data'}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form=New-Object System.Windows.Forms.Form
$form.Text='Ff Assistant — TEST integracji (mock)'
$form.Size=New-Object System.Drawing.Size(440,170)
$form.StartPosition='CenterScreen'
$form.TopMost=$false
$label=New-Object System.Windows.Forms.Label
$label.AutoSize=$false
$label.Location=New-Object System.Drawing.Point(16,17)
$label.Size=New-Object System.Drawing.Size(392,70)
$label.Text=[string]$hint.shortAnswer
$form.Controls.Add($label)
$copy=New-Object System.Windows.Forms.Button
$copy.Location=New-Object System.Drawing.Point(16,96)
$copy.Size=New-Object System.Drawing.Size(88,28)
$copy.Text='Kopiuj'
$copy.Add_Click({[System.Windows.Forms.Clipboard]::SetText($label.Text)})
$form.Controls.Add($copy)
[void]$form.ShowDialog()
$form.Dispose()
