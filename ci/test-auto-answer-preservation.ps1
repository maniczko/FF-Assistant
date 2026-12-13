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
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $condition) { return }
        Start-Sleep -Milliseconds 30
    } while ([DateTime]::UtcNow -lt $until)
    throw "Timeout $step`: $($status.Text)"
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
    $fast = $form.Controls.Find('FfFastModeCheck',$true)[0]
    $wpf = $form.Tag.WpfNotification
    $start.PerformClick()
    Wait-ForUi { $hint.Enabled } 'connect'
    $fast.Checked = $true
    $hint.PerformClick()
    Wait-ForUi { $hint.Enabled -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'manual answer'
    $old = $wpf.Context.PlainText
    if (-not $old) { throw 'Missing original answer.' }
    Start-Sleep -Milliseconds 1300
    & $form.Tag.TestAutoQuestions
    if ($wpf.Context.PlainText -cne $old -or -not $wpf.Context.Controls.CopyBtn.IsEnabled) { throw 'Previous answer lost at automatic start.' }
    Wait-ForUi { $hint.Enabled -and $wpf.Context.ActiveCommandId -eq 'suggest-questions' -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'new automatic answer'
    $suggestion = $wpf.Context.PlainText
    if (-not $suggestion) { throw 'Missing automatic answer.' }
    Start-Sleep -Milliseconds 1300
    & $form.Tag.TestAutoQuestions
    Wait-ForUi { $hint.Enabled -and $status.Text -like 'Brak nowego*' } 'duplicate'
    if (-not (& $wpf.IsShown) -or $wpf.Context.PlainText -cne $suggestion -or -not $wpf.Context.Controls.CopyBtn.IsEnabled) {
        throw 'Duplicate automatic check did not preserve the answer and copy action.'
    }
    Write-Output 'PASS: automatic checks preserve the previous answer and copy action, replace it on success, and keep it when context is unchanged.'
} finally { $form.Close(); $form.Dispose(); [Windows.Forms.Application]::DoEvents() }
