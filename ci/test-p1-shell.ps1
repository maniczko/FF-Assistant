#requires -Version 5.1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
function Invoke-Click($b) {
    $b.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}
function Invoke-Order($b,$i) {
    $b.ContextMenu.Items[$i].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
}
$old=$env:LOCALAPPDATA
$private=$env:FF_PRIVATE_DISPLAY
$env:LOCALAPPDATA=Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$env:FF_PRIVATE_DISPLAY='1'
$probe=@{}
$card=New-FfWpfNotification -Desktop -OnHistoryStep ({param($n) $probe.delta=$n}.GetNewClosure())
try {
    $defs=1..4|ForEach-Object {[pscustomobject]@{Id="c$_";Name="Cmd $_";Favorite=($_ -eq 2)}}
    & $card.SetCommands $defs 'c1' $true
    $main=New-FfWpfMainSurface -OnOrderChanged $card.SetOrder -OnSelectCommand ({param($i,$id) $probe.choice="$i/$id"}.GetNewClosure())
    & $main.SetCommands $defs 'c1'
    $r=$main.Root
    $size=[Windows.Size]::new(900,600)
    $r.Measure($size);$r.Arrange([Windows.Rect]::new($size));$r.UpdateLayout()
    $tiles=$main.Controls.CommandPills.Children
    if($r.FindName('PrivateBadge').Visibility -ne 'Visible'){throw 'Private badge'}
    Invoke-Click $tiles[0]
    if($probe.choice -ne '1/c2'){throw "Favorite index $($probe.choice)"}
    Invoke-Order $tiles[3] 0
    Invoke-Order $tiles[3] 0
    if($tiles[0].Tag -ne 'c3' -or $tiles[1].Tag -ne 'c4' -or $card.Context.Commands[0].Id -ne 'c3'){throw 'Command order'}
    Invoke-Click $tiles[0]
    if($probe.choice -ne '2/c3'){throw 'Original command'}
    Invoke-Click ($r.FindName('ToggleNavigation'))
    if($r.FindName('MainNavigation').Visibility -ne 'Collapsed'){throw 'Navigation'}
    Invoke-Click ($r.FindName('ChangeTheme'))
    if($r.Background.Color.R -gt 50){throw 'Dark'}
    $restored=New-FfWpfMainSurface
    & $restored.SetCommands $defs 'c1'
    if($restored.Root.Background.Color.R -gt 50 -or $restored.Controls.CommandPills.Children[0].Tag -ne 'c3'){throw 'Preferences'}
    Invoke-Click ($r.FindName('ChangeTheme'))
    Invoke-Click ($r.FindName('ChangeTheme'))
    if($r.Background.Color.R -lt 200){throw 'Light'}
    Invoke-Order $tiles[0] 1
    if($tiles[0].Tag -ne 'c2'){throw 'Reset'}
    & $card.SetState 'Test' "Existing`n`nAdded" 'Fireflies' $true $false $false 'c1' $true $true
    & $card.HighlightChanges 'Existing'
    $blocks=@($card.Window.FindName('BodyPanel').Children|Where-Object {$_ -is [Windows.Controls.TextBlock]})
    if($blocks.Count -lt 2 -or !$blocks[-1].Background -or $blocks[0].Background){throw 'Highlight'}
    & $card.SetHistory 2 2 @(@{Time='09:30';Title='Summary'},@{Time='09:40';Title='Translation'})
    Invoke-Click ($card.Window.FindName('HistoryListBtn'))
    if($card.Window.FindName('HistorySheet').Visibility -ne 'Visible'){throw 'Sheet'}
    Invoke-Click ($card.Window.FindName('HistoryRows').Children[1])
    if($probe.delta -ne -1){throw 'History click'}
    & $card.Invalidate 'clear' $false
    if($card.Window.FindName('HistoryRows').Children.Count){throw 'History retention'}
    'PASS: preferences, private indicator, command identity and order, themes, history, delta'
} finally {
    $env:LOCALAPPDATA=$old
    $env:FF_PRIVATE_DISPLAY=$private
    & $card.Close
}
