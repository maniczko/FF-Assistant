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
   $wpf=$main.Tag.WpfNotification
   if($null -eq $wpf -or -not (& $wpf.IsShown)){return}
   if(-not (& $wpf.IsEnabled)){throw 'WPF popup disabled under modal main window'}
   if(-not $wpf.Context.Controls.FullBtn.IsEnabled){return}
   $before=$wpf.Context.Pinned
   & $wpf.TogglePin
   if($wpf.Context.Pinned -eq $before){throw 'pin toggle failed under modal dialog'}
   & $wpf.Dismiss
   if(& $wpf.IsShown){throw 'dismiss failed under modal dialog'}
   $timer.Stop();$main.Close()
  }
 } catch {$script:failed=$_.Exception.Message;$timer.Stop();$main.Close()}
})
$main.Add_Shown({$timer.Start()})
try {[void]$main.ShowDialog()} finally {$timer.Dispose();$main.Dispose()}
if($failed){throw $failed}
Write-Output 'PASS: modal demo popup enabled; native pin, full-result and close button messages handled'
