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
$preview.ReadOnly = $true
$preview.SetBounds(20,130,640,250)
$form.Controls.AddRange(@($status,$preview))
function Wait-ForUi([scriptblock]$condition) {
    $until = [DateTime]::UtcNow.AddSeconds(10)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $condition) { return }
        Start-Sleep -Milliseconds 30
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Desktop UI did not reach the expected state.'
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
    $approve = $form.Controls.Find('FfDesktopApprove',$true)[0]
    $cancel = $form.Controls.Find('FfLiveCancelButton',$true)[0]
    $popup = @([Windows.Forms.Application]::OpenForms | Where-Object {$_.GetType().Name -eq 'FfLiveHintPopup'})[0]
    $copy = $popup.Controls.Find('FfLiveCopyButton',$true)[0]
    $start.PerformClick()
    Wait-ForUi {$hint.Enabled}
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled}
    if ($preview.Text -notmatch '\?') { throw 'Missing reviewed question.' }
    if ($copy.Enabled) { throw 'Answer enabled before approval.' }
    $cancel.PerformClick()
    Wait-ForUi {$hint.Enabled}
    if ($preview.Text -or $copy.Enabled) { throw 'Stale data after cancellation.' }
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled}
    $approve.PerformClick()
    Wait-ForUi {$popup.IsShown -and $copy.Enabled}
    if ($preview.Text) { throw 'Review text was not cleared.' }
    'PASS: WinForms button, preview, cancel, approval and widget using synthetic fixture and mock response.'
} finally { $form.Close(); $form.Dispose() }
