#requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$OutputDir,[switch]$SkipFocus)
$ErrorActionPreference='Stop'
if([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA'){throw 'STA required'}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root=Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
$main=New-Object Windows.Forms.Form
$status=New-Object Windows.Forms.Label
$main.Controls.Add($status)
$inputBox=New-Object Windows.Forms.TextBox
$inputBox.Name='SyntheticTypingTarget';$inputBox.SetBounds(10,30,250,30);$main.Controls.Add($inputBox)
$main.Show()
Register-FfLiveManualUi -Form $main -Status $status -Root $root
$start=$main.Controls.Find('FfLiveStartButton',$true)[0]
$hint=$main.Controls.Find('FfLiveHintButton',$true)[0]
function Wait-Until([scriptblock]$Check,[int]$Timeout=12000){
 $until=[DateTime]::UtcNow.AddMilliseconds($Timeout)
 do{[Windows.Forms.Application]::DoEvents();if(& $Check){return};Start-Sleep -Milliseconds 30}while([DateTime]::UtcNow -lt $until)
 throw ('timeout: '+$status.Text)
}
try {
 $wpf = $main.Tag.WpfNotification
 if ($null -eq $wpf -or (& $wpf.IsShown)) { throw 'WPF notification should start hidden' }
 $start.PerformClick();Wait-Until {$hint.Enabled}
 $main.Activate();[void]$inputBox.Focus();[Windows.Forms.Application]::DoEvents()
 if (-not $inputBox.Focused) { throw 'typing target did not receive initial focus before first display' }
 $hint.PerformClick();Wait-Until { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled }
 if (-not $inputBox.Focused) { throw 'WPF widget stole focus on first display' }
 if([string]::IsNullOrWhiteSpace($wpf.Context.PlainText)){throw 'missing answer'}
 $original=$wpf.Context.PlainText
 $unicode=('## Podsumowanie' + "`n" + '- Polski: ' + [char]0x017C+[char]0x00F3+[char]0x0142+'; **English**: test; Francais: '+[char]0x00E9+[char]0x00E8)
 $long=($unicode+"`n")*8
 & $wpf.SetState 'Podsumuj' $long 'Test' $true $true $false 'summarize' $true
 [Windows.Forms.Application]::DoEvents()
 if($wpf.Context.Controls.BodyPanel.Children.Count -lt 8){throw 'formatted Markdown body did not render blocks'}
 if($wpf.Context.Controls.CommandPills.Children.Count -lt 2){throw 'quick command pills missing'}
 & $wpf.SetState 'Podsumuj' $original 'Test' $true $false $false 'summarize' $true
 [Windows.Forms.Application]::DoEvents()
 if(-not $SkipFocus){
 $main.Activate();[void]$inputBox.Focus();[Windows.Forms.Application]::DoEvents()
 if(-not $inputBox.Focused){throw 'typing target did not receive initial focus'}
 for($n=0;$n -lt 20;$n++){
  & $wpf.Dismiss;& $wpf.Present;[Windows.Forms.Application]::DoEvents()
  if(-not $inputBox.Focused){throw ('WPF widget stole focus on iteration '+$n)}
  $inputBox.AppendText('x')
 }
 if($inputBox.Text.Length -ne 20){throw ('typing simulation lost characters; received=' + $inputBox.Text.Length)}
 }
 [void](New-Item -ItemType Directory -Path $OutputDir -Force)
 $beforePin=$wpf.Context.Pinned;& $wpf.TogglePin;if($wpf.Context.Pinned -eq $beforePin){throw 'pin toggle failed'}
 & $wpf.Dismiss;[Windows.Forms.Application]::DoEvents();if(& $wpf.IsShown){throw 'close failed'}
 & $wpf.Present;[Windows.Forms.Application]::DoEvents();if(-not (& $wpf.IsShown)){throw 'reopening after close failed'}
 & $wpf.Dismiss;[Windows.Forms.Application]::DoEvents();if(& $wpf.IsShown){throw 'second close failed'}
 Write-Output 'PASS: WPF Fireflies notification: formatted Markdown, quick pills, zero focus steal (20/20), pin, close'
} finally {$main.Close();$main.Dispose()}
