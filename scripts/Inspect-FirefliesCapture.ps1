#requires -Version 5.1
<# Read-only capability probe. Does not invoke controls or read document text,
clipboard, credentials or transcription. Emits counts and booleans only. #>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$result=[ordered]@{schemaVersion=1;mode='read-only';processCount=0;windowCount=0;documentCount=0;activeRecordingCount=0;copyCount=0;transcriptCount=0;notesToggleCount=0;errorCode=$null}
$details=New-Object System.Collections.Generic.List[object]
try {
 $processes=@(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
 $result.processCount=$processes.Count
 if($processes.Count -gt 0){
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $ae=[System.Windows.Automation.AutomationElement];$scope=[System.Windows.Automation.TreeScope]
  foreach($window in $ae::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)){
   if($window.Current.Name -notin @('Live Assist','Fireflies.ai')){continue}
   if(-not ($processes.Id -contains $window.Current.ProcessId) -or $window.Current.IsOffscreen){continue}
   $result.windowCount++
   $docCondition=New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
   foreach($doc in $window.FindAll($scope::Descendants,$docCondition)){
    $result.documentCount++
    $detail=[ordered]@{window=$window.Current.Name;document=$result.documentCount;controls=@{};patterns=@{text=0;value=0;readonlyValue=0}}
    # Count supported patterns only. Do not read names, values or text here:
    # descendants may contain sensitive meeting data.
    foreach($node in $doc.FindAll($scope::Descendants,[System.Windows.Automation.Condition]::TrueCondition)) {
     $pattern=$null
     if($node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)){$detail.patterns.text++}
     $pattern=$null
     if($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)){
      $detail.patterns.value++
      if($pattern.Current.IsReadOnly){$detail.patterns.readonlyValue++}
     }
    }
    foreach($name in @('Stop recording','Copy','Copy transcript','Transcript','Notes','Search')){
     $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$name)
     $items=@($doc.FindAll($scope::Descendants,$condition) | Where-Object {$_.Current.IsEnabled})
     $count=$items.Count
     $controls=@()
     foreach($item in $items){
      $pattern=$null;$toggle='unavailable';$invoke=$false
      if($item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)){$toggle=[string]$pattern.Current.ToggleState}
      $pattern=$null
      if($item.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$invoke=$true}
      $controls+=@{type=$item.Current.ControlType.ProgrammaticName;offscreen=$item.Current.IsOffscreen;invoke=$invoke;toggle=$toggle}
     }
     $detail.controls[$name]=$controls
     switch($name){'Stop recording' {$result.activeRecordingCount += $count} 'Copy' {$result.copyCount += $count} 'Copy transcript' {$result.copyCount += $count} 'Transcript' {$result.transcriptCount += $count} 'Notes' {$result.notesToggleCount += $count}}
    }
    $details.Add([pscustomobject]$detail)
   }
  }
 }
} catch {$result.errorCode='inspection_failed'}
$result.details=@($details.ToArray())
$result | ConvertTo-Json -Compress -Depth 8
if($result.errorCode){exit 1}
