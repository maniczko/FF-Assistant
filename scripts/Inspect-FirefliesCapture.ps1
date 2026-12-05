#requires -Version 5.1
<# Read-only capability probe. Does not invoke controls or read document text,
clipboard, credentials or transcription. Emits counts and booleans only. #>
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$result=[ordered]@{schemaVersion=1;mode='read-only';processCount=0;windowCount=0;documentCount=0;activeRecordingCount=0;copyCount=0;transcriptCount=0;notesToggleCount=0;windowControls=@();errorCode=$null}
$details=New-Object System.Collections.Generic.List[object]
try {
 $processes=@(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
 $result.processCount=$processes.Count
 if($processes.Count -gt 0){
  . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
  $ae=[System.Windows.Automation.AutomationElement];$scope=[System.Windows.Automation.TreeScope]
  foreach($window in $ae::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)){
   if($window.Current.Name -notin @('Live Assist','Fireflies.ai')){continue}
   if(-not ($processes.Id -contains $window.Current.ProcessId) -or $window.Current.IsOffscreen){continue}
   $result.windowCount++
   # Test fixed control names across the whole window as well as within a
   # Document. Only counts are emitted; no arbitrary names or text are read.
   $kind = if ($window.Current.Name -eq 'Live Assist') { 'live_assist' } else { 'fireflies_ai' }
   $windowCounts=[ordered]@{kind=$kind;descendants=0;stop=0;transcript=0;notes=0;copy=0;search=0;buttons=0;documents=0}
   $windowCounts.descendants=$window.FindAll($scope::Descendants,[System.Windows.Automation.Condition]::TrueCondition).Count
   foreach($pair in @(@('stop','Stop recording'),@('transcript','Transcript'),@('notes','Notes'),@('copy','Copy'),@('search','Search'))){
    $c=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$pair[1])
    $windowCounts[$pair[0]]=$window.FindAll($scope::Descendants,$c).Count
   }
   foreach($pair in @(@('buttons',[System.Windows.Automation.ControlType]::Button),@('documents',[System.Windows.Automation.ControlType]::Document))){
    $c=New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,$pair[1])
    $windowCounts[$pair[0]]=$window.FindAll($scope::Descendants,$c).Count
   }
   if ($kind -eq 'live_assist' -and $windowCounts.stop -eq 0) {
    # Compare the top-level UIA tree with its first native Chromium renderer.
    # This is diagnostic evidence only; it never authorizes a capture.
    $renderer = [ordered]@{status='missing'; stopButtons=$null; documents=$null}
    try {
     $handle = [IntPtr]::new($window.Current.NativeWindowHandle)
     $targets = Get-FfCollapseTargets -PillHwnd $handle -ProcessIds $processes.Id
     if ($targets.renderChild -ne [IntPtr]::Zero) {
      [uint32]$ownerId = 0
      [void][FfUiaCollapseWin32]::GetWindowThreadProcessId($targets.renderChild, [ref]$ownerId)
      $renderer.status = 'owner_unconfirmed'
      if ($ownerId -in $processes.Id) {
       $child = $ae::FromHandle($targets.renderChild)
       $renderer.stopButtons = $child.FindAll($scope::Descendants,$script:FfStopBtnCond).Count
       $documentType = [System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$script:FfCT::Document)
       $renderer.documents = $child.FindAll($scope::Subtree,$documentType).Count
       $renderer.status = 'checked'
      }
     }
    } catch { $renderer.status = 'inspection_failed' }
    $windowCounts.renderer = $renderer
   }
   $result.windowControls+=([pscustomobject]$windowCounts)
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
