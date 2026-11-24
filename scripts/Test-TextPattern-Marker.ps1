#requires -Version 5.1
<# Metadata-only diagnostic for a user-spoken synthetic marker.
   Never outputs UIA text, names, automation IDs or meeting content. #>
$ErrorActionPreference='Stop'
# Match a distinctive numeric marker to tolerate speech-recognition spelling.
$marker='2468'
$out=[ordered]@{mode='synthetic-marker';processCount=0;windowCount=0;documents=0;matches=@();errorCode=$null}
try {
 Add-Type -AssemblyName UIAutomationClient
 Add-Type -AssemblyName UIAutomationTypes
 $procs=@(Get-Process -Name Fireflies -ErrorAction SilentlyContinue)
 $out.processCount=$procs.Count
 $ae=[System.Windows.Automation.AutomationElement];$scope=[System.Windows.Automation.TreeScope]
 foreach($window in $ae::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)) {
  if($window.Current.Name -ne 'Live Assist' -or $window.Current.IsOffscreen -or -not ($procs.Id -contains $window.Current.ProcessId)){continue}
  $out.windowCount++
  $docCondition=New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
  foreach($doc in $window.FindAll($scope::Descendants,$docCondition)) {
   $out.documents++
   $nodes=$doc.FindAll($scope::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
   for($i=0;$i -lt $nodes.Count;$i++) {
    $node=$nodes.Item($i);$p=$null
    if(!$node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$p)){continue}
    $v=$p.DocumentRange.GetText(10000)
    if($null -ne $v -and $v.IndexOf($marker,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
     # Only structural types are reported; names and IDs may contain speech.
     $parents=@();$parent=$node
     for($level=0;$level -lt 5;$level++) {
      $parent=[System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($parent)
      if($null -eq $parent){break}
      $childScope=[System.Windows.Automation.TreeScope]::Children
      $children=$parent.FindAll($childScope,[System.Windows.Automation.Condition]::TrueCondition)
      $childTypes=@{}
      foreach($child in $children) {
       $typeName=$child.Current.ControlType.ProgrammaticName
       if(!$childTypes.ContainsKey($typeName)){$childTypes[$typeName]=0}
       $childTypes[$typeName]++
      }
      $anchors=@{}
      foreach($anchor in @('Stop recording','Transcript','Search','Copy')) {
       $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$anchor)
       $anchors[$anchor]=$parent.FindAll($scope::Descendants,$condition).Count
      }
      $parents+=@{type=$parent.Current.ControlType.ProgrammaticName;offscreen=$parent.Current.IsOffscreen;childTypes=$childTypes;anchors=$anchors}
      if($parent.Equals($doc)){break}
     }
     $out.matches+=@{document=$out.documents;ordinal=$i;type=$node.Current.ControlType.ProgrammaticName;offscreen=$node.Current.IsOffscreen;parents=$parents}
    }
    $v=$null
   }
  }
 }
} catch {$out.errorCode='inspection_failed'}
$out | ConvertTo-Json -Compress -Depth 6
if($out.errorCode){exit 1}
