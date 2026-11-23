#requires -Version 5.1
<# Read-only capability probe. Does not invoke controls or read document text,
clipboard, credentials or transcription. Emits counts and booleans only. #>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$result=[ordered]@{schemaVersion=1;mode='read-only';processCount=0;windowCount=0;documentCount=0;activeRecordingCount=0;copyCount=0;transcriptCount=0;notesToggleCount=0;errorCode=$null}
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
    foreach($name in @('Stop recording','Copy','Copy transcript','Transcript','Notes')){
     $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$name)
     $count=@($doc.FindAll($scope::Descendants,$condition) | Where-Object {$_.Current.IsEnabled}).Count
     switch($name){'Stop recording' {$result.activeRecordingCount += $count} 'Copy' {$result.copyCount += $count} 'Copy transcript' {$result.copyCount += $count} 'Transcript' {$result.transcriptCount += $count} 'Notes' {$result.notesToggleCount += $count}}
    }
   }
  }
 }
} catch {$result.errorCode='inspection_failed'}
$result | ConvertTo-Json -Compress
if($result.errorCode){exit 1}
