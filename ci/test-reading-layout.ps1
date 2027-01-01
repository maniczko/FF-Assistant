#requires -Version 5.1
$ErrorActionPreference='Stop'
$root=Join-Path $PSScriptRoot '..\apps\desktop-windows-test'
. (Join-Path $root 'WpfNotification.ps1')
function Invoke-Click($b) {
    $b.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}
function Set-Size($r,$w,$h) {
    $s=[Windows.Size]::new($w,$h)
    $r.Measure($s)
    $r.Arrange([Windows.Rect]::new($s))
    $r.UpdateLayout()
}
$local=$env:LOCALAPPDATA
$env:LOCALAPPDATA=Join-Path ([IO.Path]::GetTempPath()) ('ff-card-test-'+[guid]::NewGuid().ToString('N'))
$events=[Collections.Generic.List[bool]]::new()
$card=New-FfWpfNotification -Desktop -OnSubmitAdHoc {} -OnFreshCapture ({param([bool]$preview=$false) $events.Add($preview)}.GetNewClosure())
try {
    $win=$card.Window
    $grip=$win.FindName('WidthGrip')
    $right=$win.Left+$win.Width
    $drag=[Windows.Controls.Primitives.DragDeltaEventArgs]::new(-40,0)
    $drag.RoutedEvent=[Windows.Controls.Primitives.Thumb]::DragDeltaEvent
    $grip.RaiseEvent($drag)
    if ($win.Width -ne 548 -or [Math]::Abs($win.Left+$win.Width-$right) -gt 1){throw 'Grip drag'}
    Save-FfWpfPosition -Desktop -Left $win.Left -Top $win.Top -Width $win.Width
    $saved=Get-FfWpfSavedPosition -Desktop -Width 508
    if ($saved.width -ne 548){throw 'Saved width'}
    $commands=1..5|ForEach-Object {[pscustomobject]@{Id="c$_";Name="Long command $_"}}
    & $card.SetCommands $commands 'c1' $true
    & $card.SetState 'Translation' ('sample '*900) 'Fireflies' $true $false $false 'translate-fr' $true $true
    Invoke-Click ($win.FindName('PreviewCaptureBtn'))
    Invoke-Click ($win.FindName('FreshBtn'))
    if (($events -join ',') -ne 'True,False'){throw 'Preview routing'}
    $range=$win.FindName('FullRange')
    if ($range.Visibility -ne 'Visible'){throw 'Missing range'}
    $range.IsChecked=$true
    Invoke-Click ($win.FindName('ViewModeBtn'))
    if ($range.IsChecked){throw 'Hidden range override'}
    foreach($height in 360,460,580){
        Set-Size $win.Content 508 $height
        $body=$win.FindName('BodyScroll')
        "Mini $height : $($body.ActualHeight)"
        if ($body.ActualHeight -lt 0.63*$height){throw 'Reading area'}
    }
    Invoke-Click ($win.FindName('ZoomTextBtn'))
    if ($win.FindName('BodyPanel').LayoutTransform.ScaleX -ne 1.15){throw 'Zoom'}
    Invoke-Click ($win.FindName('ViewModeBtn'))
    & $card.SetState 'Custom' 'Text' '' $true $false $false 'adhoc' $true $true
    if ($range.Visibility -ne 'Collapsed' -or $win.FindName('CardTools').Visibility -ne 'Visible'){throw 'Mode restore'}
    $full=New-FfWpfFullResultWindow -Title 'Title' -Markdown ('text '*600) -OnSaveNotion {} -OnCopyText {} -OnCopyMarkdown {}
    foreach($width in 500,520,650,800){
        $r=$full.Window.Content
        Set-Size $r $width 380
        $buttons=@()
        foreach($key in 'CopyPlainBtn','CopyMdBtn','EditToggleBtn','SaveNotionBtn','FullCloseBtn'){
            $b=$full.Window.FindName($key)
            $rect=[Windows.Rect]::new($b.TranslatePoint([Windows.Point]::new(0,0),$r),$b.RenderSize)
            if ($rect.Right -gt $width -or $rect.Bottom -gt 380 -or !$rect.Width){throw "$key clipped"}
            foreach($prev in $buttons){if ($prev.IntersectsWith($rect) -and [Windows.Rect]::Intersect($prev,$rect).Height -gt 0){throw "$key overlap"}}
            $buttons+=$rect
        }
    }
    $full.Window.Close()
    'PASS: full result, mini, zoom, range and preview'
} finally {
    $env:LOCALAPPDATA=$local
    & $card.Close
}
