# FF-116: the discreet offer pill - shows without taking focus, hands back only the offer id, and hides
# on accept, dismiss, its own expiry and a withdrawal of its own offer. ASCII-only source.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\apps\desktop-windows-test\WpfNotification.ps1')
$script:accepted = @(); $script:dismissed = @()
$pill = New-FfWpfOfferPill -OnAccept { param($id) $script:accepted += $id } -OnDismiss { param($id) $script:dismissed += $id }
$w = $pill.Context.Window
function Assert-True($cond, $msg) { if (-not $cond) { throw "FAIL: $msg" } }
function Invoke-Click($name) { $w.FindName($name).RaiseEvent((New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Button]::ClickEvent))) }

& $pill.Show 'o1' 'question' 30
$w.UpdateLayout()
Assert-True ($w.IsVisible -and -not $w.IsActive) 'pill is visible and does not take focus'
Assert-True ($w.ActualWidth -le 420 -and $w.ActualHeight -le 60) "pill stays small ($([int]$w.ActualWidth)x$([int]$w.ActualHeight))"
Assert-True ($w.FindName('PillText').Text -like 'Pytanie*') 'category label shown, no transcript text'
Invoke-Click 'AcceptBtn'
Assert-True ($script:accepted -join ',' -ceq 'o1') 'accept hands back the offer id'
Assert-True (-not $pill.Context.Shown) 'pill hides after accept'
Invoke-Click 'AcceptBtn'
Assert-True ($script:accepted.Count -eq 1) 'a second click after hiding sends nothing'

& $pill.Show 'o2' 'risk' 30
Invoke-Click 'DismissBtn'
Assert-True (($script:dismissed -join ',') -ceq 'o2' -and -not $pill.Context.Shown) 'dismiss hands back the id and hides'

& $pill.Show 'o3' 'action' 30
& $pill.Withdraw 'o2'
Assert-True $pill.Context.Shown 'withdrawing another offer keeps the pill'
& $pill.Show 'o4' 'action' 30
Assert-True ($pill.Context.OfferId -ceq 'o4') 'a newer offer replaces the shown one'
& $pill.Withdraw 'o4'
Assert-True (-not $pill.Context.Shown) 'withdrawing its own offer hides the pill'

& $pill.Show 'o5' 'question' 1
$deadline = [DateTime]::UtcNow.AddSeconds(4)
while ($pill.Context.Shown -and [DateTime]::UtcNow -lt $deadline) {
    [System.Windows.Threading.Dispatcher]::CurrentDispatcher.Invoke([Action]{}, [System.Windows.Threading.DispatcherPriority]::Background)
    Start-Sleep -Milliseconds 50
}
Assert-True (-not $pill.Context.Shown) 'pill hides on its own when the offer expires'
& $pill.Close
'PASS: offer pill (show without focus, accept, dismiss, withdraw, expiry)'