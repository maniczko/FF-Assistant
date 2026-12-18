#requires -Version 5.1
# Actual WPF menu, JSONL worker, timer and notification. Synthetic desktop fixture only.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = Split-Path -Parent $PSScriptRoot
# FF-119: an isolated (missing) profile file gives the defaults and never touches the user's settings.
$env:FF_SUGGESTION_PROFILE_FILE = Join-Path ([IO.Path]::GetTempPath()) ('ff-suggestion-profile-' + [guid]::NewGuid().ToString('N') + '.json')
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(900,640)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline=$true
$form.Controls.AddRange(@($status,$preview))
function Wait-State([scriptblock]$Condition,[string]$Step,[int]$Seconds=10) {
    $until=[datetime]::UtcNow.AddSeconds($Seconds)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 40
    } while([datetime]::UtcNow -lt $until)
    $session = & $form.Tag.GetSessionState
    throw "Synthetic desktop failed at $Step (connected=$($session.Connected), tokenPresent=$([bool]$session.AutoToken), paused=$($session.AutoPaused), baselineReceived=$([bool]$session.AutoBaselineToken))"
}
function Test-CurrentBaseline {
    # The shared status label can be overwritten by unrelated readiness notifications.
    $session = & $form.Tag.GetSessionState
    return ($session.Connected -and $session.AutoToken -and $session.AutoBaselineToken -ceq $session.AutoToken -and -not $session.AutoPaused)
}
function Invoke-MenuItem($Item) {
    try { $Item.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.MenuItem]::ClickEvent)) }
    catch { throw ('Menu action {0}: {1} {2}' -f $Item.Header,$_.Exception.GetBaseException().Message,$_.Exception.InnerException.ErrorRecord.ScriptStackTrace) }
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $menu=$form.Tag.WpfMainHost.Root.FindName('BtnSuggestions').ContextMenu
    $start=$form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint=$form.Controls.Find('FfLiveHintButton',$true)[0]
    $start.PerformClick()
    Wait-State {$hint.Enabled} 'desktop start'
    $interval=@($menu.Items | Where-Object {[string]$_.Header -like 'Odst*'})[0]
    Invoke-MenuItem $interval.Items[0]
    $local=@($menu.Items | Where-Object {$_.Header -like '*lokalnie'})[0]
    Invoke-MenuItem $local
    Wait-State {Test-CurrentBaseline} 'baseline'
    $seq=[FfLiveHintPopup]::GetClipboardSequenceNumber()
    $card=$form.Tag.WpfNotification
    Wait-State {(& $card.IsShown) -and $card.Context.PlainText -like '*termin*'} 'local card' 38
    if ([FfLiveHintPopup]::GetClipboardSequenceNumber() -ne $seq) { throw 'Clipboard changed during local suggestion.' }
    $toggle=$card.Context.Window.FindName('AutoPauseBtn')
    $stopAuto=$card.Context.Window.FindName('AutoStopBtn')
    if (!$toggle.IsVisible -or !$stopAuto.IsVisible) { throw 'Missing controls on the suggestion card.' }
    $click=[System.Windows.Controls.Button]::ClickEvent
    $toggle.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    Wait-State {$status.Text -like '*paused*' -and $toggle.Tag -eq 'paused'} 'pause'
    if ($card.Context.PlainText -like '*termin*') { throw 'Paused card kept the old suggestion.' }
    $toggle.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    Wait-State {$toggle.Tag -eq 'active' -and $card.Context.PlainText -like '*wznowiona*'} 'resume'
    $stopAuto.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    Wait-State {$status.Text -like '*zatrzymane*'} 'stop'
    Invoke-MenuItem $local
    Wait-State {Test-CurrentBaseline} 'second baseline'
    $stopSession=$form.Controls.Find('FfLiveStopButton',$true)[0]
    $stopSession.PerformClick()
    Wait-State {$start.Enabled} 'stop desktop session'
    $start.PerformClick()
    Wait-State {$hint.Enabled} 'restart desktop session'
    Invoke-MenuItem $local
    Wait-State {Test-CurrentBaseline} 'start suggestions after restart'
    Invoke-MenuItem (@($menu.Items | Where-Object {$_.Header -like 'Zatrzymaj*'})[0])
    Wait-State {$status.Text -like '*zatrzymane*'} 'stop after restart'
    Write-Output 'PASS: WPF card -> Pause -> Resume -> Stop and restart desktop with suggestions. Clipboard unchanged.'
} finally { $form.Close();$form.Dispose() }
