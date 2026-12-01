#requires -Version 5.1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
$script:adHocClicks = 0
$script:autoClicks = 0
$surface = New-FfWpfMainSurface -IsDesktop $true -OnAdHoc { $script:adHocClicks++ } -OnAutoQuestions { $script:autoClicks++; return $true }
$surface.Controls.BtnAdHoc.IsEnabled = $true
$surface.Controls.BtnAutoQuestions.IsEnabled = $true
$surface.Controls.BtnAdHoc.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$surface.Controls.BtnAutoQuestions.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
if ($script:adHocClicks -ne 1 -or $script:autoClicks -ne 1) { throw 'Question control callback failed' }
if ([string]$surface.Controls.BtnAutoQuestions.Content -ne 'Auto pytania: WL.') { throw 'Automatic question state not shown' }
Write-Output 'PASS: one-time command and automatic question controls'
