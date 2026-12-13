#requires -Version 5.1
# Isolated worker: never writes transcript to logs or disk. Clipboard is intentionally not restored.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
. (Join-Path $PSScriptRoot 'Select-FirefliesFull.ps1')
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class FFClipboardCopy {
 [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
 [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
}
"@
function Capture {
 param([switch]$VerifyOnly)
 try {
  $procs=@(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
  if (!$procs.Count) { return @{ok=$false;code='fireflies_not_running'} }
  $ae=[System.Windows.Automation.AutomationElement]; $scope=[System.Windows.Automation.TreeScope]; $ct=[System.Windows.Automation.ControlType]
  function Snapshot($root,$type) {
   $cond=[System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$type)
   @($root.FindAll($scope::Descendants,$cond) | Where-Object {$_.Current.IsEnabled -and !$_.Current.IsOffscreen})
  }
  function IsSelected($el) {
   $p=$null
   if (!$el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$p)) {return $false}
   return [bool]$p.Current.IsSelected
  }
  $named=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Live Assist')
  $wins=@($ae::RootElement.FindAll($scope::Children,$named) | Where-Object {$_.Current.ProcessId -in $procs.Id -and !$_.Current.IsOffscreen})
  if ($wins.Count -gt 1) {return @{ok=$false;code='multiple_windows'}}
  $view='pill'; $ready=$false
  if ($wins.Count -eq 1) {
   $win=$wins[0]; $buttons=@(Snapshot $win $ct::Button)
   $stops=@($buttons | Where-Object {$_.Current.Name -eq 'Stop recording'}); $tabs=@($buttons | Where-Object {$_.Current.Name -eq 'Transcript'}); $search=@($buttons | Where-Object {$_.Current.Name -eq 'Search'}); $copies=@($buttons | Where-Object {$_.Current.Name -eq 'Copy'})
   if ($stops.Count -gt 1 -or $tabs.Count -gt 1 -or $search.Count -gt 1 -or $copies.Count -gt 1) {return @{ok=$false;code='multiple_controls'}}
   $ready=($stops.Count -eq 1 -and $tabs.Count -eq 1 -and $search.Count -eq 1 -and $copies.Count -eq 1)
  }
  if (!$ready) {
   # Full window: require a selected Transcript tab and a unique document.
   # Never expand a collapsed pill when restoring it has not been verified.
   $fullNamed=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Fireflies.ai')
   $fullWins=@($ae::RootElement.FindAll($scope::Children,$fullNamed) | Where-Object {$_.Current.ProcessId -in $procs.Id -and !$_.Current.IsOffscreen})
   $targets=@()
   foreach($candidateWin in $fullWins) {
    $documents=@(Snapshot $candidateWin $ct::Document)
    foreach($doc in $documents) {
     $btn=@(Snapshot $doc $ct::Button); $allTabs=@(Snapshot $doc $ct::TabItem)
     $cs=@($btn | Where-Object {$_.Current.Name -eq 'Stop recording'}); $cc=@($btn | Where-Object {$_.Current.Name -eq 'Copy transcript'}); $tt=@($allTabs | Where-Object {$_.Current.Name -eq 'Transcript'})
     $selected=($tt.Count -eq 1 -and (IsSelected $tt[0]))
     $targets += [pscustomobject]@{Window=$candidateWin;Document=$doc;Stops=$cs;Copies=$cc;Tabs=$tt;StopCount=$cs.Count;CopyCount=$cc.Count;TranscriptCount=$tt.Count;TranscriptSelected=$selected}
    }
   }
   $target=Select-FFFullTarget -Candidates $targets
   if ($null -eq $target) {return @{ok=$false;code='transcript_closed'}}
   $target=$target; $view='full'; $win=$target.Window; $document=$target.Document; $stops=@($target.Stops); $copies=@($target.Copies); $tabs=@($target.Tabs); $named=$fullNamed
  }
  $source=($stops[0].GetRuntimeId() -join '.')
  if ($VerifyOnly) {return @{ok=$true;verifiedSourceId=$source}}
  $pattern=$null
  if (!$copies[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {return @{ok=$false;code='copy_unavailable'}}
  $before=[FFClipboardCopy]::GetClipboardSequenceNumber()
  $pattern.Invoke()
  $deadline=[DateTime]::UtcNow.AddSeconds(3)
  do {Start-Sleep -Milliseconds 75; $seq=[FFClipboardCopy]::GetClipboardSequenceNumber()} while ($seq -eq $before -and [DateTime]::UtcNow -lt $deadline)
  if ($seq -eq $before) {return @{ok=$false;code='clipboard_unchanged'}}
  Start-Sleep -Milliseconds 200
  if ($seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='clipboard_changed'}}
  $owner=[FFClipboardCopy]::GetClipboardOwner(); [uint32]$ownerPid=0
  if ($owner -eq [IntPtr]::Zero) {return @{ok=$false;code='clipboard_owner_missing'}}
  [void][FFClipboardCopy]::GetWindowThreadProcessId($owner,[ref]$ownerPid)
  if ($ownerPid -notin $procs.Id) {return @{ok=$false;code='clipboard_owner_mismatch'}}
  if (![Windows.Forms.Clipboard]::ContainsText()) {return @{ok=$false;code='clipboard_empty'}}
  $value=[Windows.Forms.Clipboard]::GetText()
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 500000 -or $seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='source_unconfirmed'}}
  $checkRoot=if ($view -eq 'full') {$document} else {$win}
  $buttonsAfter=@(Snapshot $checkRoot $ct::Button)
  $after=@($buttonsAfter | Where-Object {$_.Current.Name -eq 'Stop recording'})
  $copyName=if ($view -eq 'full') {'Copy transcript'} else {'Copy'}
  $copiesAfter=@($buttonsAfter | Where-Object {$_.Current.Name -eq $copyName})
  $copyConflict=$copiesAfter.Count -gt 1 -or ($copiesAfter.Count -eq 1 -and !$copiesAfter[0].Equals($copies[0]))
  if ($view -eq 'full') {
   $tabsAfter=@(Snapshot $document $ct::TabItem | Where-Object {$_.Current.Name -eq 'Transcript'})
   $viewValid=($tabsAfter.Count -eq 1 -and $tabsAfter[0].Equals($tabs[0]) -and (IsSelected $tabsAfter[0]))
  } else {
   $searchAfter=@($buttonsAfter | Where-Object {$_.Current.Name -eq 'Search'})
   $viewValid=($searchAfter.Count -eq 1)
  }
  $winsAfter=@($ae::RootElement.FindAll($scope::Children,$named) | Where-Object {$_.Current.ProcessId -in $procs.Id -and !$_.Current.IsOffscreen})
  if ($winsAfter.Count -ne 1 -or !$winsAfter[0].Equals($win) -or $after.Count -ne 1 -or !$after[0].Equals($stops[0]) -or $copyConflict -or !$viewValid -or $seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='source_changed'}}
  return @{ok=$true;sourceId=$source;clipboardText=$value}
 } catch {return @{ok=$false;code='capture_unavailable'}}
}
while ($null -ne ($request=[Console]::ReadLine())) {
 if ($request -notin @('capture','verify')) {break}
 $result=Capture -VerifyOnly:($request -eq 'verify')
 [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 6))
 $result=$null
}


