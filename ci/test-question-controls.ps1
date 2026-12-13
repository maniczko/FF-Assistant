#requires -Version 5.1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
$script:adHocClicks = 0
$script:autoClicks = 0
$script:selectedRoles = @()
$surface = New-FfWpfMainSurface -IsDesktop $true -OnAdHoc { $script:adHocClicks++ } -OnAutoQuestions { $script:autoClicks++; return $true } -OnAutoRoleChanged { param($r) $script:selectedRoles += $r }
$surface.Controls.BtnAdHoc.IsEnabled = $true
$surface.Controls.BtnAutoQuestions.IsEnabled = $true
$surface.Controls.BtnAdHoc.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$surface.Controls.BtnAutoQuestions.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$surface.Controls.AutoRole.SelectedIndex = 2
$surface.Controls.AutoRole.SelectedIndex = 1
if ($script:adHocClicks -ne 1 -or $script:autoClicks -ne 1) { throw 'Question control callback failed' }
if ([string]$surface.Controls.BtnAutoQuestions.Content -ne 'Auto pytania: WL.') { throw 'Automatic question state not shown' }
if (($script:selectedRoles -join ',') -ne 'service-manager,pm') { throw ('AutoRole callback mismatch: ' + ($script:selectedRoles -join ',')) }
Write-Output 'PASS: one-time command, automatic question controls and role selection'
