#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
$form = New-Object Windows.Forms.Form
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $state = $form.Tag.TestAutoScheduleState
    $review = New-FirefliesDeltaReviewWindow -Review ([pscustomobject]@{ Message='test'; ProcessedText='previous private text'; CandidateText='current private text' })
    $state.DeltaReviewWindow = $review
    $review.Show()
    & $form.Tag.SimulateSessionLock
    if ($review.IsVisible -or $review.Tag.Processed.Text -or $review.Tag.Candidate.Text -or $null -ne $state.DeltaReviewWindow) {
        throw 'Session lock did not close and clear the delta review window.'
    }
    Write-Output 'PASS: session lock closes and clears the comparison.'
} finally { $form.Close(); $form.Dispose() }
