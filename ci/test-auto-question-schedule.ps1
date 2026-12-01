#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(700,540)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$form.Controls.AddRange(@($status,$preview))
function Wait-ForUi([scriptblock]$condition, [string]$step) {
    $until = [DateTime]::UtcNow.AddSeconds(12)
    do { [Windows.Forms.Application]::DoEvents(); if (& $condition) { return }; Start-Sleep -Milliseconds 30 } while ([DateTime]::UtcNow -lt $until)
    throw "Timeout $step`: $($status.Text)"
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
    $start.PerformClick()
    Wait-ForUi { $hint.Enabled -and $form.Tag.WpfMainHost } 'connect'
    $state = $form.Tag.TestAutoScheduleState
    $controls = $form.Tag.WpfMainHost.Controls
    if ($state.AutoQuestionsEnabled -or $state.AutoQuestionsMinutes -ne 2 -or $controls.AutoInterval.SelectedIndex -ne 1) { throw 'Incorrect default scheduling state' }
    if ($controls.AutoSchedule.Text -notmatch 'wy..czone') { throw 'Missing off state' }
    $state.AutoQuestionsEnabled = $true
    $state.AutoQuestionsDueUtc = [DateTime]::UtcNow.AddMinutes(2)
    foreach ($case in @(@(0,1),@(1,2),@(2,5))) {
        try { $controls.AutoInterval.SelectedIndex = $case[0] } catch { Write-Output $_.ScriptStackTrace; Write-Output $_.Exception.ToString(); throw }
        [Windows.Forms.Application]::DoEvents()
        $seconds = ($state.AutoQuestionsDueUtc - [DateTime]::UtcNow).TotalSeconds
        if ($state.AutoQuestionsMinutes -ne $case[1] -or $seconds -lt ($case[1] * 60 - 3) -or $seconds -gt ($case[1] * 60 + 1)) { throw "Incorrect interval $($case[1])" }
        if ($controls.AutoSchedule.Text -notmatch 'Nast.pna pr.ba za: \d\d:\d\d') { throw 'Missing countdown' }
    }
    $state.DesktopRequest = 'synthetic-busy'
    $state.AutoQuestionsDueUtc = [DateTime]::UtcNow.AddSeconds(-1)
    & $form.Tag.TestAutoScheduleTick
    if ($controls.AutoSchedule.Text -notmatch 'oczekuje' -or $state.DesktopRequest -ne 'synthetic-busy') { throw 'Busy operation was not deferred' }
    $state.DesktopRequest = ''
    $state.LastAskUtc = [DateTime]::MinValue
    & $form.Tag.TestAutoScheduleTick
    if (-not $state.DesktopRequest -or $state.AutoQuestionsDueUtc -lt [DateTime]::UtcNow.AddMinutes(4)) { throw 'Deferred request did not start or reschedule' }
    Wait-ForUi { -not $state.DesktopRequest } 'automatic result'
    $controls.BtnAutoQuestions.IsEnabled = $true
    $controls.BtnAutoQuestions.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    if ($state.AutoQuestionsEnabled -or $controls.AutoSchedule.Text -notmatch 'wy..czone') { throw 'Toggle did not stop schedule' }
    $state.AutoQuestionsEnabled = $true
    & $form.Tag.SimulateSessionLock
    [Windows.Forms.Application]::DoEvents()
    if ($state.AutoQuestionsEnabled -or $controls.AutoSchedule.Text -notmatch 'wy..czone') { throw 'Session lock did not reset schedule display' }
    Write-Output 'PASS: 1/2/5 minute selection, countdown, busy deferral, next attempt and lock cleanup.'
} finally { $form.Close(); $form.Dispose(); [Windows.Forms.Application]::DoEvents() }
