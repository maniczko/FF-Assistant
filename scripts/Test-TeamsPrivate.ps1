#requires -Version 5.1
# Offline receiver check. Only synthetic strings, no automatic sharing or recording.
$ErrorActionPreference='Stop'
$env:FF_PRIVATE_DISPLAY='1'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
Initialize-FfWpfRuntime
$public=[Windows.Window]::new()
$public.Title='FF Assistant | Test Teams'
$public.WindowStartupLocation='CenterScreen'
$public.Width=900
$public.Height=610
$public.Background=[Windows.Media.Brushes]::MidnightBlue
$panel=[Windows.Controls.StackPanel]::new()
$panel.Margin='24'
$public.Content=$panel
$clock=[Windows.Controls.TextBlock]::new()
$clock.FontSize=26
$clock.Foreground=[Windows.Media.Brushes]::White
$panel.Children.Add($clock) | Out-Null
$info=[Windows.Controls.TextBlock]::new()
$info.Text='Odbiorca powinien widziec zegar i niebieskie tlo. Zamknij to okno po tescie.'
$info.Foreground=[Windows.Media.Brushes]::LightBlue
$info.FontSize=15
$panel.Children.Add($info) | Out-Null
$timer=[Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[TimeSpan]::FromSeconds(1)
$timer.Add_Tick({$clock.Text='TEST PUBLICZNY   '+(Get-Date -Format 'HH:mm:ss')})
$card=New-FfWpfNotification -Desktop -AutoHideSeconds 600 -OnFullResult {
    $viewer=New-FfWpfFullResultWindow -Title 'Test prywatny' -Markdown 'FIOLET 82 - tylko prezenter'
    $viewer.Window.Owner=$public
    [void]$viewer.Window.ShowDialog()
}
$public.Add_ContentRendered({
    $card.Window.Left=$public.Left+30
    $card.Window.Top=$public.Top+110
    & $card.SetState 'Test prywatny' 'ZIELONY 47 - tylko prezenter' 'Dane testowe' $false $false $false 'test' $false $true
    & $card.Present
    if (!(& $card.IsShown)) { $info.Text='Nie pokazano karty. Wynik testu jest niewazny.' }
})
try {
    $timer.Start()
    [void]$public.ShowDialog()
} finally {
    $timer.Stop()
    & $card.Close
}
