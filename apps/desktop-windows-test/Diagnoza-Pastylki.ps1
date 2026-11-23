#requires -version 5.1
# Read-only: no clipboard, transcript contents, activation, or API requests.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ae=[System.Windows.Automation.AutomationElement]
$scope=[System.Windows.Automation.TreeScope]
$cond=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,'Live Assist')
$wins=$ae::RootElement.FindAll($scope::Children,$cond)
Write-Output "LIVE_ASSIST_WINDOWS=$($wins.Count)"
for($i=0;$i -lt $wins.Count;$i++){
 try {
  $win=$wins.Item($i)
  $proc=Get-Process -Id $win.Current.ProcessId -ErrorAction Stop
  $isFireflies=$proc.ProcessName -ieq 'Fireflies'
  Write-Output "WINDOW=$i FIREFLIES=$isFireflies OFFSCREEN=$($win.Current.IsOffscreen)"
  if(!$isFireflies){continue}
  foreach($name in @('Stop recording','Notes','Transcript','Search','Copy')){
   $filter=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$name)
   $elements=$win.FindAll($scope::Descendants,$filter)
   $enabled=0;$onscreen=0;$toggle=0;$toggleOff=0;$toggleOn=0;$invoke=0
   foreach($item in $elements){
    if($item.Current.IsEnabled){$enabled++};if(!$item.Current.IsOffscreen){$onscreen++}
    $pattern=$null
    if($item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)){
     $toggle++;if($pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::Off){$toggleOff++};if($pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On){$toggleOn++}
    }
    $pattern=$null;if($item.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$invoke++}
   }
   $label=switch($name){'Stop recording'{'STOP'}'Notes'{'NOTES'}'Transcript'{'TRANSCRIPT'}'Search'{'SEARCH'}'Copy'{'COPY'}}
   Write-Output "$label TOTAL=$($elements.Count) ENABLED=$enabled ONSCREEN=$onscreen TOGGLE=$toggle OFF=$toggleOff ON=$toggleOn INVOKE=$invoke"
  }
 } catch {Write-Output 'WINDOW_INSPECTION_ERROR'}
}
