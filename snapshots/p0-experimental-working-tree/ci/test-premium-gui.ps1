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
 $created=@([Windows.Forms.Application]::OpenForms | Where-Object {$_.GetType().Name -eq 'FfLiveHintPopup'})
 if ($created.Count -ne 1 -or $created[0].IsShown) { throw 'widget should start hidden' }
 $start.PerformClick();Wait-Until {$hint.Enabled}
 $main.Activate();[void]$inputBox.Focus();[Windows.Forms.Application]::DoEvents()
 if (-not $inputBox.Focused) { throw 'typing target did not receive initial focus before first display' }
 $hint.PerformClick();Wait-Until { @([Windows.Forms.Application]::OpenForms | Where-Object {$_.GetType().Name -eq 'FfLiveHintPopup' -and $_.Visible}).Count -eq 1 }
 if (-not $inputBox.Focused) { throw 'widget stole focus on first display' }
 $popup=@([Windows.Forms.Application]::OpenForms | Where-Object {$_.GetType().Name -eq 'FfLiveHintPopup' -and $_.Visible})[0]
 Wait-Until {$popup.Controls.Find('FfLiveCopyButton',$true)[0].Enabled}
 $answer=$popup.Controls.Find('FfLiveHintText',$true)[0]
 if([string]::IsNullOrWhiteSpace($answer.Text)){throw 'missing answer'}
 $original=$answer.Text
 $unicode='Polski: '+[char]0x017C+[char]0x00F3+[char]0x0142+'; English: test; Francais: '+[char]0x00E9+[char]0x00E8
 $long=($unicode+' - ')*25;$answer.Text=$long;[Windows.Forms.Application]::DoEvents()
 if($answer.Text -cne $long -or $answer.Height -le $answer.Parent.ClientSize.Height -or -not $answer.Parent.AutoScroll){throw 'long or Unicode result not scrollable'}
 $answer.Text=$original;[Windows.Forms.Application]::DoEvents()
 if(-not $SkipFocus){
 $main.Activate();[void]$inputBox.Focus();[Windows.Forms.Application]::DoEvents()
 if(-not $inputBox.Focused){throw 'typing target did not receive initial focus'}
 for($n=0;$n -lt 20;$n++){
  $popup.Dismiss();$popup.Present();[Windows.Forms.Application]::DoEvents()
  if(-not $inputBox.Focused){throw ('widget stole focus on iteration '+$n+'; mainFocused='+$main.ContainsFocus+'; popupFocused='+$popup.ContainsFocus)}
  $inputBox.AppendText('x')
 }
 if($inputBox.Text.Length -ne 20){throw ('typing simulation lost characters; received=' + $inputBox.Text.Length)}
 }
 foreach($name in @('FfLiveCopyButton','FfFullResultButton','FfPinButton','FfCloseButton')){if($popup.Controls.Find($name,$true).Count -ne 1){throw ('missing '+$name)}}
 [void](New-Item -ItemType Directory -Path $OutputDir -Force)
 $bitmap=New-Object Drawing.Bitmap($popup.Width,$popup.Height)
 $popup.DrawToBitmap($bitmap,(New-Object Drawing.Rectangle(0,0,$popup.Width,$popup.Height)))
 $bitmap.Save((Join-Path $OutputDir 'widget-success.png'),[Drawing.Imaging.ImageFormat]::Png);$bitmap.Dispose()
 $pin=$popup.Controls.Find('FfPinButton',$true)[0];$before=$popup.TopMost;$pin.PerformClick();if($popup.TopMost -eq $before){throw 'pin failed'}
 $full=$popup.Controls.Find('FfFullResultButton',$true)[0];$full.PerformClick()
 if(@([Windows.Forms.Application]::OpenForms | Where-Object {$_.Text -eq 'Ff Assistant - wynik'}).Count -ne 1){throw 'full view failed'}
 $popup.Controls.Find('FfCloseButton',$true)[0].PerformClick();if($popup.IsShown){throw 'close failed'}
 $popup.Present();[Windows.Forms.Application]::DoEvents();if(-not $popup.IsShown){throw 'reopening after close failed'}
 $popup.Controls.Find('FfCloseButton',$true)[0].PerformClick();if($popup.IsShown){throw 'second close failed'}
 Write-Output 'PASS: synthetic demo widget: visible answer, pin, same-result full view, close; screenshot saved'
} finally {$main.Close();$main.Dispose()}
