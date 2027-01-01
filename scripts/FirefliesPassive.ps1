#requires -Version 5.1
# Read-only UIA. No input, window manipulation, clipboard, network or transcript files.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. "$PSScriptRoot\FirefliesUiaCommon.ps1"
. "$PSScriptRoot\FirefliesTranscriptTokens.ps1"
Add-Type -ReferencedAssemblies @('UIAutomationClient','UIAutomationTypes','WindowsBase') -TypeDefinition @"
using System;
using System.Threading;
using System.Windows.Automation;
public static class FfChanges {
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);
    static int revision;
    static AutomationElement root;
    public static int Revision { get {return Interlocked.CompareExchange(ref revision,0,0);} }
    static void Structure(object s,StructureChangedEventArgs e){Interlocked.Increment(ref revision);}
    static void Property(object s,AutomationPropertyChangedEventArgs e){Interlocked.Increment(ref revision);}
    public static void Detach(){
        if(root==null)return;
        try{Automation.RemoveStructureChangedEventHandler(root,Structure);}catch{}
        try{Automation.RemoveAutomationPropertyChangedEventHandler(root,Property);}catch{}
        root=null;
    }
    public static void Attach(AutomationElement r){
        if(root!=null && root.Equals(r))return;
        Detach();root=r;
        try {
            Automation.AddStructureChangedEventHandler(r,TreeScope.Subtree,Structure);
            Automation.AddAutomationPropertyChangedEventHandler(r,TreeScope.Subtree,Property,AutomationElement.NameProperty,AutomationElement.IsOffscreenProperty);
        } catch {Detach();throw;}
    }
}
"@
function Convert-FfDockRows {
    param($Nodes,[int]$Seconds=120)
    $out=[Collections.Generic.List[object]]::new()
    $speaker=''; $stamp=''; $last=-1; $at=0
    $words=[Collections.Generic.List[string]]::new()
    foreach($n in $Nodes) {
        $v=([string]$n.Cached.Name).Trim()
        if (!$v) {continue}
        if ($n.Cached.ControlType -eq $script:FfTokCT::Button) {
            if ($v -notmatch '^Rename (.{1,80})$') {return $null}
            $label=$Matches[1]
            if ($stamp -and $words.Count) {
                $out.Add(@{sec=$at;row=@($speaker,$stamp)+$words.ToArray()})
            } elseif ($speaker) {return $null}
            $speaker=$label; $stamp=''; $words.Clear()
        } elseif ($n.Cached.ControlType -eq $script:FfTokCT::Text) {
            if (!$speaker) {return $null}
            if (!$stamp) {
                if ($v -notmatch '^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)$') {return $null}
                $at=3600*[int]$Matches[1]+60*[int]$Matches[2]+[int]$Matches[3]
                if ($at -lt $last) {return $null}
                $last=$at; $stamp=$v
            } else {
                if ($v.Length -gt 1000) {return $null}
                $words.Add($v)
            }
        }
    }
    if (!$stamp -or !$words.Count) {return $null}
    $out.Add(@{sec=$at;row=@($speaker,$stamp)+$words.ToArray()})
    $rows=[Collections.Generic.List[object]]::new()
    foreach($r in $out){if($r.sec -ge ($last-$Seconds)){$rows.Add($r.row)}}
    return ,$rows.ToArray()
}


function Get-FfPassiveTarget {
    $ids=@(Get-FfProcessIds)
    if (!$ids.Count) {return}
    $windows=@(Get-FfLiveAssistWindows -ProcessIds $ids)
    if ($windows.Count -ne 1) {return}
    $w=$windows[0]
    $nativeHandle = [IntPtr]$w.Current.NativeWindowHandle
    if ($nativeHandle -ne [IntPtr]::Zero -and [FfChanges]::IsHungAppWindow($nativeHandle)) {
        return @{hung=$true}
    }
    if ($w.Current.IsOffscreen -or (Test-FfPausedRecording -Window $w)) {return}
    if ($w.Current.Name -eq 'Live Assist' -and (Test-FfDockedOpenFirefliesPill -Window $w)) {
        $buttons=@($w.FindAll($script:FfTokScope::Descendants,$script:FfHideRecordingBtnCond))
        $regions=@(Find-FfNamed $w 'Live transcript')
        if ($buttons.Count -ne 1 -or !$buttons[0].Current.IsEnabled -or $regions.Count -ne 1 -or
            $regions[0].Current.IsOffscreen -or $regions[0].Current.ControlType -ne $script:FfTokCT::Group) {return}
        return @{kind='dock';region=$regions[0];anchor=$buttons[0];window=$w}
    }
    if ($w.Current.Name -ne 'Fireflies.ai') {return}
    $obs=Get-FfObservation -ProcessIds $ids -WindowId (Get-FfRuntimeId $w) -SkipMissingProbe -SkipTabName
    if (!$obs.ok -or $obs.state.tab -ne 'transcript' -or !$obs.window.Equals($w)) {return}
    $surface=Get-FfTranscriptSurface -Window $w -Buckets $obs.buckets -TokenRead
    if (!$surface.ok -or !$surface.region -or $surface.region.Current.IsOffscreen) {return}
    return @{kind='panel';region=$surface.region;anchor=$surface.stop;window=$w;buckets=$obs.buckets}
}
$script:ffObservedProcess = ''
$script:panelSeq=0
$script:panelBase=$null
function Set-FfPanelDelta($frame) {
    $previous=$script:panelBase
    $script:panelBase=$null
    if (!$frame.ok -or !$frame.tokens -or $env:FF_SOAK_METRICS -eq '1') { return }
    $now=[Diagnostics.Stopwatch]::GetTimestamp()
    $script:panelSeq++
    $frame.panelSeq=$script:panelSeq
    $tokens=$frame.tokens
    $script:panelBase=@{key=$frame.key;hint=$frame.meetingHint;tokens=$tokens;seq=$frame.panelSeq;at=$now}
    if (!$previous -or $previous.key -cne $frame.key -or $previous.hint -cne $frame.meetingHint -or
        ($now-$previous.at) -gt 5*[Diagnostics.Stopwatch]::Frequency -or $frame.panelSeq % 10 -eq 0) { return }
    $prefix=0
    while ($prefix -lt $tokens.Count -and $prefix -lt $previous.tokens.Count -and
        [string]::Equals($tokens[$prefix],$previous.tokens[$prefix],[StringComparison]::Ordinal)) { $prefix++ }
    if ($prefix -lt 4) {return}
    $frame.baseSeq=$previous.seq
    $frame.prefix=$prefix
    $frame.tokens=@()
    if ($prefix -lt $tokens.Count) { $frame.tokens=@($tokens[$prefix..($tokens.Count-1)]) }
}
function Read-FfPassive($cmd) {
    $t=Get-FfPassiveTarget
    if (!$t) {return @{ok=$false;state='unavailable'}}
    if ($t.ContainsKey('hung')) {return @{ok=$false;state='hung'}}
    $rid=Get-FfRuntimeId $t.anchor
    $wid=Get-FfRuntimeId $t.window
    $processKey = [string]$t.window.Current.ProcessId
    if ($script:ffObservedProcess -ne $processKey) {
        $script:ffObservedProcess = $processKey
        $script:ffObservedVersion = 'unknown'
        try {
            $version = (Get-Process -Id ([int]$processKey) -ErrorAction Stop).MainModule.FileVersionInfo.FileVersion
            if ($version -match '^([0-9.]{1,32})') { $script:ffObservedVersion = $Matches[1] }
        } catch { }
    }
    $key=$processKey+'|'+$script:ffObservedVersion+'|'+$wid+'|'+$rid+'|'+$t.kind
    if (!$wid -or !$rid -or !$t.anchor.Current.IsEnabled) {return @{ok=$false}}
    if ($cmd -ne 'poll') {
        $same=$script:bound -and $script:bound.key -ceq $key -and $script:bound.anchor.Equals($t.anchor) -and
            $script:bound.region.Equals($t.region) -and $script:bound.anchor.Current.IsEnabled
        if (!$same) {return @{ok=$false;state='changed'}}
        if ($script:bound.hint -and (Get-FfExplicitMeetingIdHint -Window $t.window) -ne $script:bound.hint) {
            return @{ok=$false;state='changed'}
        }
        return @{ok=$true;key=$key;stable=($script:bound.revision -eq [FfChanges]::Revision)}
    }
    [FfChanges]::Attach($t.region)
    $revision=[FfChanges]::Revision
    $frame=@{ok=$true;sourceId=$rid;key=$key}
    if ($t.kind -eq 'dock') {
        $button=[System.Windows.Automation.PropertyCondition]::new($script:FfTokAE::ControlTypeProperty,$script:FfTokCT::Button)
        $filter=[System.Windows.Automation.OrCondition]::new($script:FfTokTextCond,$button)
        $act=$script:FfTokCacheReq.Activate()
        try {$nodes=$t.region.FindAll($script:FfTokScope::Descendants,$filter)} finally {$act.Dispose()}
        if (!$nodes.Count -or $nodes.Count -gt 1800) {return @{ok=$false}}
        $rows=Convert-FfDockRows -Nodes $nodes -Seconds 120
        if (!$rows -or !$rows.Count -or $rows.Count -gt 250) {return @{ok=$false}}
        $frame.rows=$rows
    } else {
        $read=Get-FfTranscriptTokens -Window $t.window -SurfaceBuckets $t.buckets -ExpectedRecordingId $rid -MaxChars 36000 -MaxTokens 1500
        if (!$read.ok -or $read.sourceId -ne $rid) {return @{ok=$false}}
        $frame.tokens=$read.tokens
        $hint=Get-FfExplicitMeetingIdHint -Window $t.window
        if ($hint) {$frame.meetingHint=$hint}
    }
    if ($revision -ne [FfChanges]::Revision -or !$t.anchor.Current.IsEnabled -or
        (Get-FfRuntimeId $t.anchor) -ne $rid -or $t.region.Current.IsOffscreen -or (Test-FfPausedRecording -Window $t.window)) {
        return @{ok=$false;state='updating'}
    }
    $script:bound=@{key=$key;hint=$frame.meetingHint;anchor=$t.anchor;region=$t.region;revision=$revision}
    return $frame
}
try {
    while ($null -ne ($line=[Console]::ReadLine())) {
        if ($line -notin @('poll','take','verify')) {break}
        if ($env:FF_SOAK_METRICS -eq '1') {
            $focus=[FfChanges]::GetForegroundWindow()
            $seq=[FfChanges]::GetClipboardSequenceNumber()
        }
        try {$result=Read-FfPassive $line} catch {$result=@{ok=$false;state='error'}}
        if ($env:FF_SOAK_METRICS -eq '1') {
            $result.focusChanged=($focus -ne [FfChanges]::GetForegroundWindow())
            $result.clipboardChanged=($seq -ne [FfChanges]::GetClipboardSequenceNumber())
            $result.rss=[Diagnostics.Process]::GetCurrentProcess().WorkingSet64
            if ($env:FF_SOAK_UI_PID) {
                try {
                    # Query numeric process data only. Do not collect command lines or titles.
                    $rootId=[int]$env:FF_SOAK_UI_PID
                    $ui=Get-Process -Id $rootId -ErrorAction Stop
                    if ($ui.ProcessName -notin @('powershell','pwsh')) { throw 'invalid desktop process' }
                    $started=$ui.StartTime.Ticks
                    if ($script:soakStarted -and $script:soakStarted -ne $started) { throw 'desktop restarted' }
                    $script:soakStarted=$started
                    $items=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize -OperationTimeoutSec 4 -ErrorAction Stop
                    $tree=@{$rootId=$true}
                    do {
                        $count=$tree.Count
                        foreach($item in $items){
                            if ($tree.ContainsKey([int]$item.ParentProcessId)) { $tree[[int]$item.ProcessId]=$true }
                        }
                    } while ($tree.Count -gt $count)
                    $members=@($items | Where-Object { $tree.ContainsKey([int]$_.ProcessId) })
                    if ($members.Count -lt 2 -or $members.Count -ne $tree.Count) { throw 'missing worker' }
                    $result.appBytes=[long](($members | Measure-Object WorkingSetSize -Sum).Sum)
                    $result.appProcesses=$members.Count
                } catch { $result.appBytes=0 }
            }
        }
        if ($line -eq 'poll') { Set-FfPanelDelta $result }
        if (!$result.ok) {$script:panelBase=$null;$script:bound=$null;[FfChanges]::Detach()}
        [Console]::Out.WriteLine((ConvertTo-Json -InputObject $result -Depth 6 -Compress))
        [Console]::Out.Flush()
        $result=$null
    }
} finally {[FfChanges]::Detach()}
