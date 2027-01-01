$ErrorActionPreference='Stop'
. .\apps\desktop-windows-test\WpfNotification.ps1
$probe=@{calls=0}
$card=New-FfWpfNotification -Desktop -OnSubmitAdHoc ({param($q,$n,$f,$only) $probe.calls++;$probe.q=$q;$probe.only=$only}.GetNewClosure())
try {
$c=$card.Context.Controls
($card.Window.FindName('AdHocInputBox')).Text='Vastint'
$card.Window.FindName('AdHocNotionOnlyToggle').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
$card.Window.FindName('AdHocSendBtn').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
$card.Window.FindName('AdHocNotionOnlyToggle').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($probe.calls -ne 1 -or $probe.q -ne 'Vastint' -or !$probe.only){throw 'Notion route failed'}
($card.Window.FindName('AdHocInputBox')).Text='Meeting'
$card.Window.FindName('AdHocSendBtn').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($probe.calls -ne 2 -or $probe.q -ne 'Meeting' -or $probe.only){throw 'Normal route failed'}
'PASS widget routing'
} finally { & $card.Close }
