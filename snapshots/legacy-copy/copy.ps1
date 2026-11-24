param()
$ErrorActionPreference='Stop'
$copied=$false
try {
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required' }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type @'
using System.Runtime.InteropServices;
public static class FFClipSeq { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }
'@
    $ae=[System.Windows.Automation.AutomationElement]; $scope=[System.Windows.Automation.TreeScope]
    $filter=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Live Assist')
    $wins=$ae::RootElement.FindAll($scope::Children,$filter)
    if ($wins.Count -ne 1) { throw 'Live Assist unavailable' }
    $win=$wins.Item(0)
    $recording=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Stop recording')
    if ($win.FindAll($scope::Descendants,$recording).Count -ne 1) { throw 'Active recording not confirmed' }
    $transcriptFilter=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Transcript')
    $tabs=$win.FindAll($scope::Descendants,$transcriptFilter)
    $openedForCopy = ($tabs.Count -eq 0)
    $minFilter=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Minimize')
    $minBefore=$win.FindAll($scope::Descendants,$minFilter)
    $wasCollapsed = ($openedForCopy -and $minBefore.Count -eq 1 -and $minBefore.Item(0).Current.IsOffscreen)
    if ($tabs.Count -eq 0) {
        $notesFilter=[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,'Notes')
        $notes=$win.FindAll($scope::Descendants,$notesFilter); $toggle=$null; $matches=@()
        foreach ($el in $notes) { $pattern=$null; if ($el.Current.IsEnabled -and $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) { $matches += $pattern } }
        if ($matches.Count -ne 1) { throw 'Cannot identify Notes toggle' }
        $matches[0].Toggle()
        $end=[DateTime]::UtcNow.AddSeconds(4)
        do { Start-Sleep -Milliseconds 200; $tabs=$win.FindAll($scope::Descendants,$transcriptFilter) } while ($tabs.Count -eq 0 -and [DateTime]::UtcNow -lt $end)
    }
    function Invoke-One([string]$Name) {
        $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$Name)
        $items=$win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
        if ($items.Count -ne 1 -or -not $items.Item(0).Current.IsEnabled) { throw 'Control unavailable' }
        $pattern=$null
        if (-not $items.Item(0).TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { throw 'Invoke unavailable' }
        $pattern.Invoke()
    }
    Invoke-One 'Transcript'
    Start-Sleep -Milliseconds 500
    $before=[FFClipSeq]::GetClipboardSequenceNumber()
    Invoke-One 'Copy'
    $end=[DateTime]::UtcNow.AddSeconds(5)
    do { Start-Sleep -Milliseconds 100; $after=[FFClipSeq]::GetClipboardSequenceNumber() } while ($after -eq $before -and [DateTime]::UtcNow -lt $end)
    if ($after -eq $before -or -not [Windows.Forms.Clipboard]::ContainsText()) { throw 'Clipboard was not updated' }
    if ([string]::IsNullOrWhiteSpace([Windows.Forms.Clipboard]::GetText())) { throw 'Empty transcript' }
    $copied=$true
    if ($wasCollapsed) {
        Invoke-One 'Minimize'
        Start-Sleep -Milliseconds 400
        $minAfter=$win.FindAll($scope::Descendants,$minFilter)
        if ($minAfter.Count -ne 1 -or -not $minAfter.Item(0).Current.IsOffscreen) { exit 2 }
    }
    if ($openedForCopy -and -not $wasCollapsed) { exit 2 }
    exit 0
} catch { if ($copied) { exit 2 }; exit 1 }
