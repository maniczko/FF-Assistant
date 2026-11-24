#requires -Version 5.1
<# EXPERIMENTAL: expanded Transcript only. Run in a dedicated STA runspace.
   Never logs or writes transcript to disk. Clipboard provenance is heuristic;
   an unrelated concurrent clipboard write cannot be distinguished reliably. #>
function Get-FirefliesTranscript {
    [CmdletBinding()]
    param([ValidateRange(250,10000)][int]$TimeoutMs=3000)
    $ErrorActionPreference='Stop'
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { return @{ok=$false;code='sta_required'} }
    try {
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type -AssemblyName System.Windows.Forms
        if (-not ('FfCaptureClipboardSequence' -as [type])) {
            Add-Type 'using System.Runtime.InteropServices; public static class FfCaptureClipboardSequence { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }'
        }
        . (Join-Path $PSScriptRoot 'CopyTargetSelection.ps1')
        $ae=[System.Windows.Automation.AutomationElement]
        $scope=[System.Windows.Automation.TreeScope]
        $candidates=New-Object System.Collections.Generic.List[object]
        foreach($window in $ae::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)) {
            if($window.Current.Name -ne 'Live Assist' -or $window.Current.IsOffscreen){continue}
            $proc=Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue
            if(!$proc -or $proc.ProcessName -ine 'Fireflies'){continue}
            $condition=New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
            foreach($doc in $window.FindAll($scope::Descendants,$condition)) {
                $items=@{}
                foreach($name in @('Stop recording','Copy','Transcript','Search')) {
                    $condition=New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty,$name)
                    $items[$name]=@($doc.FindAll($scope::Descendants,$condition) | Where-Object {$_.Current.IsEnabled -and $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button})
                }
                $candidates.Add([pscustomobject]@{View='pill';ProcessName=$proc.ProcessName;Visible=$true;StopCount=$items['Stop recording'].Count;CopyCount=$items['Copy'].Count;TranscriptCount=$items['Transcript'].Count;SearchCount=$items['Search'].Count;CopyElement=if($items['Copy'].Count -eq 1){$items['Copy'][0]}else{$null}})
            }
        }
        $target=Select-FirefliesCopyTarget -Candidates @($candidates.ToArray())
        if(!$target){return @{ok=$false;code='no_unambiguous_expanded_transcript'}}
        $invoke=$null
        if(!$target.CopyElement.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){return @{ok=$false;code='copy_unavailable'}}
        # Preserve formats, not just text; never replace an unrelated newer copy.
        $before=[FfCaptureClipboardSequence]::GetClipboardSequenceNumber()
        $saved=[Windows.Forms.Clipboard]::GetDataObject()
        if([FfCaptureClipboardSequence]::GetClipboardSequenceNumber() -ne $before){return @{ok=$false;code='clipboard_changed'}}
        if($null -eq $saved){return @{ok=$false;code='clipboard_backup_unavailable'}}
        $changed=$null;$text=$null;$failure=$null;$restored=$false
        try {
            $invoke.Invoke()
            $watch=[Diagnostics.Stopwatch]::StartNew()
            do {
                Start-Sleep -Milliseconds 50
                $now=[FfCaptureClipboardSequence]::GetClipboardSequenceNumber()
            } while($now -eq $before -and $watch.ElapsedMilliseconds -lt $TimeoutMs)
            if($now -eq $before){$failure='copy_timeout'}
            else {
                $changed=$now
                if([Windows.Forms.Clipboard]::ContainsText()){$text=[Windows.Forms.Clipboard]::GetText()}
                if([FfCaptureClipboardSequence]::GetClipboardSequenceNumber() -ne $changed){$failure='clipboard_changed'}
                elseif([string]::IsNullOrWhiteSpace($text) -or $text.Contains([char]0)){$failure='empty_transcript'}
            }
        } catch {$failure='copy_failed'}
        finally {
            if($null -ne $changed -and [FfCaptureClipboardSequence]::GetClipboardSequenceNumber() -eq $changed) {
                try {[Windows.Forms.Clipboard]::SetDataObject($saved,$true);$restored=$true} catch {$failure='clipboard_restore_failed'}
            }
        }
        if($failure){return @{ok=$false;code=$failure}}
        if(!$restored){return @{ok=$false;code='clipboard_restore_unconfirmed'}}
        # A concurrent external copy could have produced the observed change.
        # Do not release or transmit the text until provenance is independently verified.
        return @{ok=$false;code='source_unconfirmed';clipboardRestored=$true}
    } catch {return @{ok=$false;code='capture_unavailable'}}
}
