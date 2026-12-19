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
  if ($wins.Count -ne 1) { return @{ok=$false;code='window_count'} }
  $win=$wins[0]
  function FindButton($root,[string]$name) {
   $cond=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,$name)
   @($root.FindAll($scope::Descendants,$cond) | Where-Object {$_.Current.ControlType -eq $ct::Button -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen})
  }
  $stops=@(FindButton $win 'Stop recording'); $tabs=@(FindButton $win 'Transcript'); $search=@(FindButton $win 'Search'); $copies=@(FindButton $win 'Copy')
  if ($stops.Count -eq 0) {return @{ok=$false;code='no_active_recording'}}
  if ($tabs.Count -eq 0 -or $search.Count -eq 0 -or $copies.Count -eq 0) {return @{ok=$false;code='transcript_tab_required'}}
  if ($stops.Count -ne 1 -or $tabs.Count -ne 1 -or $search.Count -ne 1 -or $copies.Count -ne 1) {return @{ok=$false;code='button_count'}}
  $source=($stops[0].GetRuntimeId() -join '.')
  $pattern=$null
  if (!$copies[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {return @{ok=$false;code='copy_unavailable'}}
  $before=[FFClipboardCopy]::GetClipboardSequenceNumber()
  $pattern.Invoke()
  $deadline=[DateTime]::UtcNow.AddSeconds(3)
  do {Start-Sleep -Milliseconds 75; $seq=[FFClipboardCopy]::GetClipboardSequenceNumber()} while ($seq -eq $before -and [DateTime]::UtcNow -lt $deadline)
  if ($seq -eq $before) {return @{ok=$false;code='clipboard_unchanged'}}
  Start-Sleep -Milliseconds 200
  if ($seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='clipboard_unstable'}}
  $owner=[FFClipboardCopy]::GetClipboardOwner(); [uint32]$ownerPid=0
  if ($owner -eq [IntPtr]::Zero) {return @{ok=$false;code='owner_missing'}}
  [void][FFClipboardCopy]::GetWindowThreadProcessId($owner,[ref]$ownerPid)
  if ($ownerPid -notin $procs.Id) {return @{ok=$false;code='owner_not_fireflies'}}
  if (![Windows.Forms.Clipboard]::ContainsText()) {return @{ok=$false;code='clipboard_no_text'}}
  $value=[Windows.Forms.Clipboard]::GetText()
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 500000 -or $seq -ne [FFClipboardCopy]::GetClipboardSequenceNumber()) {return @{ok=$false;code='clipboard_invalid_or_changed'}}
  $after=@(FindButton $win 'Stop recording'); $copiesAfter=@(FindButton $win 'Copy'); $searchAfter=@(FindButton $win 'Search')
    $stopSame = ($after.Count -eq 1 -and $after[0].Equals($stops[0]))
  $copySame = ($copiesAfter.Count -eq 1 -and $copiesAfter[0].Equals($copies[0]))
  $clipboardSame = ($seq -eq [FFClipboardCopy]::GetClipboardSequenceNumber())
  if (!$stopSame -or !$copySame -or $searchAfter.Count -ne 1 -or !$clipboardSame) {
    return @{ok=$false;code='source_changed'; stopCount=$after.Count; stopSame=$stopSame; copyCount=$copiesAfter.Count; copySame=$copySame; searchCount=$searchAfter.Count; clipboardSame=$clipboardSame}
  }
  return @{ok=$true;code='copy_ok';chars=$value.Length}
 } catch {return @{ok=$false;code='capture_unavailable'}}
}
while ($null -ne ($request=[Console]::ReadLine())) {
 if ($request -ne 'capture') {break}
 $result=Capture
 [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 6))
 $result=$null
}


