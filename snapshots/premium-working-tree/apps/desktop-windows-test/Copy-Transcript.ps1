#requires -version 5.1
# Experimental: may expand a collapsed pill; it intentionally does not collapse it
# again because earlier restoration attempts left Fireflies frozen.
# 0=clipboard changed and has text (not proof of provenance),
# 1=preconditions failed, 2=action may have run but clipboard was not confirmed.
$ErrorActionPreference='Stop'
$invoked=$false
try {
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA' }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type @'
using System.Runtime.InteropServices;
public static class FFGV4CopyNative { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }
'@
    . (Join-Path $PSScriptRoot 'CopyTargetSelection.ps1')
    $ae=[System.Windows.Automation.AutomationElement]
    $scope=[System.Windows.Automation.TreeScope]
    function Get-CopyCandidates {
    $allWindows=$ae::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)
    $items=@()
    foreach($window in $allWindows) {
        $name=$window.Current.Name
        if($name -notin @('Live Assist','Fireflies.ai')){continue}
        $process=Get-Process -Id $window.Current.ProcessId -ErrorAction Stop
        if($process.ProcessName -ine 'Fireflies' -or $window.Current.IsOffscreen){continue}
        $view=if($name -eq 'Live Assist'){'pill'}else{'full'}
        $docCondition=New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
        foreach($doc in $window.FindAll($scope::Descendants,$docCondition)) {
            function Find-Usable([string]$itemName,[object]$controlType) {
                $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$itemName)
                $matches=@()
                foreach($item in $doc.FindAll($scope::Descendants,$condition)) {
                    if((Test-FirefliesControlUsable -View $view -Enabled $item.Current.IsEnabled -Offscreen $item.Current.IsOffscreen) -and ($null -eq $controlType -or $item.Current.ControlType -eq $controlType)){$matches += $item}
                }
                return $matches
            }
            $stop=@(Find-Usable 'Stop recording' ([System.Windows.Automation.ControlType]::Button))
            $copyName=if($view -eq 'pill'){'Copy'}else{'Copy transcript'}
            $copy=@(Find-Usable $copyName ([System.Windows.Automation.ControlType]::Button))
            $tabType=if($view -eq 'pill'){[System.Windows.Automation.ControlType]::Button}else{[System.Windows.Automation.ControlType]::TabItem}
            $tabs=@(Find-Usable 'Transcript' $tabType)
            $search=@()
            if($view -eq 'pill'){$search=@(Find-Usable 'Search' ([System.Windows.Automation.ControlType]::Button))}
            $items += [pscustomobject]@{View=$view;ProcessName=$process.ProcessName;Visible=$true;StopCount=$stop.Count;CopyCount=$copy.Count;TranscriptCount=$tabs.Count;SearchCount=$search.Count;Document=$doc;CopyElement=if($copy.Count -eq 1){$copy[0]}else{$null}}
        }
    }
    return $items
    }
    $candidates=@(Get-CopyCandidates)
    $target=Select-FirefliesCopyTarget -Candidates $candidates
    if($null -eq $target) {
        # A collapsed pill is expanded only if it is the sole observed active
        # recording and the Notes toggle can unambiguously be read as Off.
        $active=Select-FirefliesExpandablePill -Candidates $candidates
        if($null -eq $active){throw 'PRECONDITIONS'}
        $doc=$active.Document
        $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,'Notes')
        $toggles=@()
        foreach($item in $doc.FindAll($scope::Descendants,$condition)) {
            $p=$null
            if((Test-FirefliesControlUsable -View 'pill' -Enabled $item.Current.IsEnabled -Offscreen $item.Current.IsOffscreen) -and $item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$p)){$toggles += $p}
        }
        if($toggles.Count -ne 1 -or $toggles[0].Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw 'PRECONDITIONS'}
        $toggles[0].Toggle()
        # Never hide the pane again: restoring it previously froze Fireflies.
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        $transcript=$null
        do {
            $now=@(Get-CopyCandidates | Where-Object {$_.View -eq 'pill' -and $_.StopCount -eq 1 -and $_.TranscriptCount -eq 1})
            if($now.Count -eq 1){$transcript=$now[0];break}
            Start-Sleep -Milliseconds 100
        } while([DateTime]::UtcNow -lt $deadline)
        if($null -eq $transcript){throw 'PILL_OPENING_FAILED'}
        if($transcript.SearchCount -ne 1) {
            $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,'Transcript')
            $tabs=@()
            foreach($item in $transcript.Document.FindAll($scope::Descendants,$condition)) {
                if((Test-FirefliesControlUsable -View 'pill' -Enabled $item.Current.IsEnabled -Offscreen $item.Current.IsOffscreen) -and $item.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button){$tabs += $item}
            }
            if($tabs.Count -ne 1){throw 'TRANSCRIPT_AMBIGUOUS'}
            $p=$null
            if(!$tabs[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$p)){throw 'TRANSCRIPT_UNAVAILABLE'}
            $p.Invoke()
        }
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        do {
            $target=Select-FirefliesCopyTarget -Candidates @(Get-CopyCandidates)
            if($null -ne $target){break}
            Start-Sleep -Milliseconds 100
        } while([DateTime]::UtcNow -lt $deadline)
    }
    if($null -eq $target){throw 'PRECONDITIONS'}
    $pattern=$null
    if(!$target.CopyElement.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){throw 'INVOKE'}
    $before=[FFGV4CopyNative]::GetClipboardSequenceNumber()
    $invoked=$true
    $pattern.Invoke()
    $deadline=[DateTime]::UtcNow.AddSeconds(6)
    do {Start-Sleep -Milliseconds 100;$after=[FFGV4CopyNative]::GetClipboardSequenceNumber()} while($before -eq $after -and [DateTime]::UtcNow -lt $deadline)
    if($before -eq $after -or ![Windows.Forms.Clipboard]::ContainsText() -or [string]::IsNullOrWhiteSpace([Windows.Forms.Clipboard]::GetText())){throw 'CLIPBOARD'}
    Write-Output 'SKOPIOWANO_DO_WERYFIKACJI';exit 0
} catch {
    if($invoked){Write-Output 'KOPIOWANIE_NIEPOTWIERDZONE';exit 2}
    Write-Output 'OTWORZ_AKTYWNA_TRANSKRYPCJE';exit 1
}
