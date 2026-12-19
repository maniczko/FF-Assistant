#requires -Version 5.1
# Isolated worker: never writes transcript to logs or disk. Clipboard is intentionally not restored.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class FFClipboardCopy {
 [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
 [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
}
"@
function Capture {
 try {
  $procs=@(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
  if (!$procs.Count) { return @{ok=$false;code='fireflies_not_running'} }
  $ae=[System.Windows.Automation.AutomationElement]; $scope=[System.Windows.Automation.TreeScope]; $ct=[System.Windows.Automation.ControlType]
  $named=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Live Assist')
  $wins=@($ae::RootElement.FindAll($scope::Children,$named) | Where-Object {$_.Current.ProcessId -in $procs.Id -and !$_.Current.IsOffscreen})
  if ($wins.Count -ne 1) { return @{ok=$false;code='source_unconfirmed'} }
  $win=$wins[0]
  function ButtonSnapshot($root) {
   $cond=[System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$ct::Button)
   @($root.FindAll($scope::Descendants,$cond) | Where-Object {$_.Current.IsEnabled -and !$_.Current.IsOffscreen})
  }
  $buttons=@(ButtonSnapshot $win)
  $stops=@($buttons | Where-Object {$_.Current.Name -eq 'Stop recording'}); $tabs=@($buttons | Where-Object {$_.Current.Name -eq 'Transcript'}); $search=@($buttons | Where-Object {$_.Current.Name -eq 'Search'}); $copies=@($buttons | Where-Object {$_.Current.Name -eq 'Copy'})
  if ($stops.Count -eq 0) {return @{ok=$false;code='no_active_recording'}}
  if ($tabs.Count -eq 0 -or $search.Count -eq 0 -or $copies.Count -eq 0) {return @{ok=$false;code='transcript_tab_required'}}
  if ($stops.Count -ne 1 -or $tabs.Count -ne 1 -or $search.Count -ne 1 -or $copies.Count -ne 1) {return @{ok=$false;code='source_unconfirmed'}}
  $source=($stops[0].GetRuntimeId() -join '.')
  $pattern=$null
  if (!$copies[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {return @{ok=$false;code='source_unconfirmed'}}
  $before=[FFClipboardCopy]::GetClipboardSequenceNumber()
  $pattern.Invoke()
  $deadline=[DateTime]::UtcNow.AddSeconds(3)
  do {Start-Sleep -Milliseconds 75; $seq=[FFClipboardCopy]::GetClipboardSequenceNumber()} while ($seq -eq $before -and [DateTime]::UtcNow -lt $deadline)
  if ($seq -eq $before) {return @{ok=$false;code='source_unconfirmed'}}
  Start-Sleep -Milliseconds 200
  if ($seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='source_unconfirmed'}}
  $owner=[FFClipboardCopy]::GetClipboardOwner(); [uint32]$ownerPid=0
  if ($owner -eq [IntPtr]::Zero) {return @{ok=$false;code='source_unconfirmed'}}
  [void][FFClipboardCopy]::GetWindowThreadProcessId($owner,[ref]$ownerPid)
  if ($ownerPid -notin $procs.Id) {return @{ok=$false;code='source_unconfirmed'}}
  if (![Windows.Forms.Clipboard]::ContainsText()) {return @{ok=$false;code='source_unconfirmed'}}
  $value=[Windows.Forms.Clipboard]::GetText()
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 500000 -or $seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='source_unconfirmed'}}
  $buttonsAfter=@(ButtonSnapshot $win); $after=@($buttonsAfter | Where-Object {$_.Current.Name -eq 'Stop recording'}); $copiesAfter=@($buttonsAfter | Where-Object {$_.Current.Name -eq 'Copy'}); $searchAfter=@($buttonsAfter | Where-Object {$_.Current.Name -eq 'Search'})
    # Copy may temporarily change its accessible name after invocation.
  # A missing Copy is acceptable only after a uniquely identified invocation;
  # a different or ambiguous Copy remains an error.
  $copyConflict = $copiesAfter.Count -gt 1 -or ($copiesAfter.Count -eq 1 -and !$copiesAfter[0].Equals($copies[0]))
  $winsAfter=@($ae::RootElement.FindAll($scope::Children,$named) | Where-Object {$_.Current.ProcessId -in $procs.Id -and !$_.Current.IsOffscreen})
  if ($winsAfter.Count -ne 1 -or !$winsAfter[0].Equals($win) -or $after.Count -ne 1 -or !$after[0].Equals($stops[0]) -or $copyConflict -or $searchAfter.Count -ne 1 -or $seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='source_unconfirmed'}}
  return @{ok=$true;sourceId=$source;clipboardText=$value}
 } catch {return @{ok=$false;code='capture_unavailable'}}
}
while ($null -ne ($request=[Console]::ReadLine())) {
 if ($request -ne 'capture') {break}
 $result=Capture
 [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 6))
 $result=$null
}


