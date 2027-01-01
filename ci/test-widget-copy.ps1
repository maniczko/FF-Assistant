#requires -Version 5.1
# Standalone WPF card. No application launch, real clipboard writes or network.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
$probe=@{ok=$false;calls=0}
$card=New-FfWpfNotification -Desktop -OnFreshCapture {} -OnSubmitAdHoc {} -OnCopy ({$probe.calls++;return $probe.ok}.GetNewClosure())
try {
    $controls=$card.Context.Controls
    $button=$controls.CopyBtn
    $badge=$controls.CopiedBadge
    $invoke={ $button.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent)) }
    & $card.SetState 'Waiting' 'No response yet' '' $false $false $true
    & $invoke
    if($probe.calls){ throw 'Busy copy allowed' }
    $commands=1..5|ForEach-Object {[pscustomobject]@{Id="test$_";Name="Long command $_"}}
    & $card.SetCommands $commands 'test1' $true
    & $card.SetState 'French' ('A long sentence with many words. '*180) ('Source '*15) $true $false $false 'test1' $true $true
    $root=$card.Context.Window.Content
    foreach($height in 580,460){
        $size=[Windows.Size]::new(508,$height)
        $root.Measure($size)
        $root.Arrange([Windows.Rect]::new($size))
        $root.UpdateLayout()
        foreach($control in @($button,$controls.FullBtn,$controls.FreshBtn,$controls.BodyScroll)){
            $pos=$control.TranslatePoint([Windows.Point]::new(0,0),$root)
            if($control.ActualHeight -le 0 -or $pos.Y+$control.ActualHeight -gt $height+1 -or $pos.X+$control.ActualWidth -gt 509){throw "Clipped control $($control.Name) $height"}
        }
        if($controls.BodyScroll.ScrollableHeight -le 0){throw 'Answer body must scroll'}
    }
    & $invoke
    if($probe.calls -ne 1 -or $badge.Child.Text -like 'Skopiowano*'){throw 'False success'}
    $probe.ok=$true
    & $invoke
    if($probe.calls -ne 2 -or $badge.Visibility -ne 'Visible' -or $badge.Child.Text -notlike 'Skopiowano*'){throw 'Missing success'}
    & $card.SetState 'Next' 'New result' '' $true
    if($badge.Visibility -ne 'Collapsed'){throw 'Stale badge'}
    # Use the real UI payload selection, substituting only the clipboard write.
    $src=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\apps\desktop-windows-test\LiveManualUi.ps1'))
    $start=$src.IndexOf('$copyAnswerToClipboard = {')
    $end=$src.IndexOf('$openNotionWritePreview = {',$start)
    $code=$src.Substring($start,$end-$start).Replace('[Windows.Forms.Clipboard]::SetText($payload)','$probe.payload = $payload')
    if($code.Contains('Clipboard]::')){throw 'Unexpected clipboard access'}
    $state=@{LastAnswer='Excerpt';LastMarkdown='**Result** '+('detail '*800)+'END'}
    $Status=@{Text=''}
    . ([scriptblock]::Create($code))
    if(!(& $copyAnswerToClipboard $false) -or $probe.payload -ne ('Result '+('detail '*800)+'END')){throw 'Incomplete result'}
    $state.LastAnswer='Earlier'
    $state.LastMarkdown='## Earlier'
    if(!(& $copyAnswerToClipboard $false) -or $probe.payload -cne 'Earlier'){throw 'Stale previous result'}
    'PASS: long answer, scroll, copy, failure, success, plain text and next card'
    $start=$src.IndexOf('if ($msg.PSObject.Properties[''manual''] -and $msg.manual')
    $end=$src.IndexOf('} elseif (-not $state.LastAnswer)', $start)
    $repeat=[scriptblock]::Create($src.Substring($start,$end-$start)+'}')
    $msg=[pscustomobject]@{manual=$true;commandId='translate-fr';previousAnswer='**Bonjour**'}
    $state.Connected=$true
    $state.LastCommandId='translate-fr'
    $state.LastCommandTitle='French'
    $state.HasCapturedContext=$true
    $syncCardHistoryControls={}
    $presentNotice={ & $card.SetState @args }
    $state.SessionLocked=$true
    & $repeat
    if($state.LastAnswer -ne 'Earlier'){throw 'Locked screen restored answer'}
    $state.SessionLocked=$false
    & $repeat
    if($state.LastMarkdown -ne '**Bonjour**' -or $state.LastSourceLabel -notlike 'Bez zmian*' -or
       !$controls.CopyBtn.IsEnabled -or !$controls.FullBtn.IsEnabled){throw 'Repeat card missing result or controls'}
    if(!(& $copyAnswerToClipboard $false) -or $probe.payload -ne 'Bonjour'){throw 'Repeat copy failed'}
    $start=$src.IndexOf('if ($isDesktop -and $Rerun -and $state.CapturedFromFireflies')
    $end=$src.IndexOf('if ($technical -and $Rerun)', $start)
    $route=[scriptblock]::Create($src.Substring($start,$end-$start))
    $isDesktop=$true
    foreach($tray in @($true,$false)){
        $state.MinimizedToTray=$tray
        $state.TrayRefreshDue=!$tray
        $Rerun=$true
        $RefreshFragment=$false
        . $route
        if($Rerun -or !$RefreshFragment){throw 'Tray used old recording handle'}
    }
    $state.CapturedFromFireflies=$false
    $Rerun=$true
    $RefreshFragment=$false
    . $route
    if(!$Rerun -or $RefreshFragment){throw 'Tray switched away from clipboard'}
    $state.AnswerHistory=[Collections.ArrayList]::new()
    $state.CapturedFromFireflies=$true
    $state.IncrementalCard=$true
    $start=$src.IndexOf('$recordAnswerHistory = {')
    $end=$src.IndexOf('$state.OnHistoryBridge =',$start)
    $block=$src.Substring($start,$end-$start)
    # Isolate the in-memory history from optional disk persistence.
    $block=$block.Replace('if (Get-Command Add-FfLocalHistoryEntry -CommandType Function -ErrorAction SilentlyContinue)', 'if ($false)')
    . ([scriptblock]::Create($block))
    & $recordAnswerHistory 'French' 'Bonjour' '**Bonjour**' 'Live' 'translate-fr' $true $true $true
    & $recordAnswerHistory 'Summary' 'Summary' 'Summary' 'Live' 'summarize' $true $true $true
    & $repeat
    if ($state.HistoryIndex -ne 0){throw 'Repeat points at summary'}
    & $navigateHistory 1
    if ($state.LastCommandId -ne 'summarize' -or $state.LastAnswer -ne 'Summary'){throw 'History forward'}
    & $navigateHistory -1
    if ($state.LastCommandId -ne 'translate-fr' -or $state.LastMarkdown -ne '**Bonjour**'){throw 'History backward'}
    'PASS: repeat and history command identity'
    'PASS: unchanged result, lock guard, copy, tray refresh and clipboard isolation'
} finally { & $card.Close }
