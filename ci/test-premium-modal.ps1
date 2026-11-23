#requires -Version 5.1
$ErrorActionPreference='Stop'
if([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA'){throw 'STA required'}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FfModalProbe {
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
}
'@
$root=Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
$main=New-Object Windows.Forms.Form
$status=New-Object Windows.Forms.Label
$main.Controls.Add($status)
Register-FfLiveManualUi -Form $main -Status $status -Root $root
$timer=New-Object Windows.Forms.Timer
$timer.Interval=100
$phase=0;$ticks=0;$failed=$null
$timer.Add_Tick({
 try {
  $script:ticks++
  if($script:ticks -gt 150){throw 'timeout'}
  $start=$main.Controls.Find('FfLiveStartButton',$true)[0]
  $hint=$main.Controls.Find('FfLiveHintButton',$true)[0]
  if($script:phase -eq 0){$start.PerformClick();$script:phase=1}
  elseif($script:phase -eq 1 -and $hint.Enabled){$hint.PerformClick();$script:phase=2}
  elseif($script:phase -eq 2){
   $popups=@([Windows.Forms.Application]::OpenForms | Where-Object {$_.GetType().Name -eq 'FfLiveHintPopup' -and $_.IsShown})
   if($popups.Count -ne 1){return}
   $popup=$popups[0];$button=$popup.Controls.Find('FfCloseButton',$true)[0]
   if(-not [FfModalProbe]::IsWindowEnabled($popup.Handle)){throw 'popup disabled under modal main window'}
   if(-not [FfModalProbe]::IsWindowEnabled($button.Handle)){throw 'close button disabled under modal main window'}
   $full=$popup.Controls.Find('FfFullResultButton',$true)[0]
   if(-not $full.Enabled){return}
   $pin=$popup.Controls.Find('FfPinButton',$true)[0];$before=$popup.TopMost
   [void][FfModalProbe]::SendMessage($pin.Handle,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
   if($popup.TopMost -eq $before){throw 'native pin button click failed'}
   [void][FfModalProbe]::SendMessage($full.Handle,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
   $result=@([Windows.Forms.Application]::OpenForms | Where-Object {$_.Text -eq 'Ff Assistant - wynik'})
   if($result.Count -ne 1){throw 'native full-result button click failed'}
   $result[0].Close()
   [void][FfModalProbe]::SendMessage($button.Handle,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
   if($popup.IsShown){throw 'native button click did not close popup'}
   $timer.Stop();$main.Close()
  }
 } catch {$script:failed=$_.Exception.Message;$timer.Stop();$main.Close()}
})
$main.Add_Shown({$timer.Start()})
try {[void]$main.ShowDialog()} finally {$timer.Dispose();$main.Dispose()}
if($failed){throw $failed}
Write-Output 'PASS: modal demo popup enabled; native pin, full-result and close button messages handled'
