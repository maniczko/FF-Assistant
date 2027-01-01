#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$origLocalAppData = $env:LOCALAPPDATA
$isolatedGuiAppData = ''
$tempBaseNorm = ([IO.Path]::GetFullPath([IO.Path]::GetTempPath())).TrimEnd('\', '/')
$curLocalNorm = if ($origLocalAppData) { try { ([IO.Path]::GetFullPath($origLocalAppData)).TrimEnd('\', '/') } catch { '' } } else { '' }
if (-not $curLocalNorm -or -not $curLocalNorm.StartsWith($tempBaseNorm, [StringComparison]::OrdinalIgnoreCase)) {
    $isolatedGuiAppData = Join-Path ([IO.Path]::GetTempPath()) ('ff-gui-test-appdata-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($isolatedGuiAppData)
    $env:LOCALAPPDATA = $isolatedGuiAppData
}
$savedClipboardHadText = $false
$savedClipboardText = ''
try {
    if ([Windows.Forms.Clipboard]::ContainsText()) {
        $savedClipboardText = [Windows.Forms.Clipboard]::GetText()
        $savedClipboardHadText = $true
    }
} catch {}
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(700,540)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$preview.ReadOnly = $true
$preview.SetBounds(20,130,640,250)
$form.Controls.AddRange(@($status,$preview))
$priorDemoMeeting = $env:FF_TEST_DEMO_MEETING
$env:FF_TEST_DEMO_MEETING = '1'
function Wait-ForUi([scriptblock]$condition, [string]$step = '') {
    $until = [DateTime]::UtcNow.AddSeconds(10)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $condition) { return }
        Start-Sleep -Milliseconds 30
    } while ([DateTime]::UtcNow -lt $until)
    $wpfInfo = if ($form.Tag -and $form.Tag.WpfNotification) {
        'cmd=' + $form.Tag.WpfNotification.Context.ActiveCommandId + ' body=' + $form.Tag.WpfNotification.Context.PlainText
    } else { 'no-wpf' }
    throw ("Desktop UI timeout [$step]: status=$($status.Text) $wpfInfo")
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    # Opening and closing the read-only delta review must not commit a fragment.
    $review1 = & $form.Tag.OpenDeltaReview -CurrentText 'First test fragment' -MeetingId 'test-meeting' -SourceVerified $true
    try { if ($review1.Review.Status -ne 'FIRST_REQUIRES_REVIEW') { throw 'Unexpected first review status.' } } finally { $review1.Window.Close() }
    $review2 = & $form.Tag.OpenDeltaReview -CurrentText 'First test fragment' -MeetingId 'test-meeting' -SourceVerified $true
    try { if ($review2.Review.Status -ne 'FIRST_REQUIRES_REVIEW') { throw 'Opening review committed an unapproved fragment.' } } finally { $review2.Window.Close() }
    $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
    $approve = $form.Controls.Find('FfDesktopApprove',$true)[0]
    $cancel = $form.Controls.Find('FfLiveCancelButton',$true)[0]
    $fast = $form.Controls.Find('FfFastModeCheck',$true)[0]
    $wpf = $form.Tag.WpfNotification
    $btnStop = $form.Controls.Find('FfLiveStopButton',$true)[0]
    $selector = $form.Controls.Find('FfLiveCommandSelector',$true)[0]
    if ($start.Right -gt $hint.Left -or $btnStop.Right -gt $cancel.Left -or
        $selector.Right -gt $form.ClientSize.Width -or $approve.Right -gt $form.ClientSize.Width) {
        throw 'Desktop WinForms controls overlap or exceed form width.'
    }
    $start.PerformClick()
    Wait-ForUi {$hint.Enabled} 'start'
    # 1. Preview mode flow (fast unchecked by default in Demo): preview -> cancel -> preview -> approve
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled} 'preview-1'
    if ($preview.Text -notmatch '\?') { throw 'Missing reviewed question.' }
    if ($wpf.Context.Controls.CopyBtn.IsEnabled) { throw 'Answer enabled before approval.' }
    $cancel.PerformClick()
    Wait-ForUi {$hint.Enabled} 'cancel-1'
    if ($preview.Text -or $wpf.Context.Controls.CopyBtn.IsEnabled) { throw 'Stale data after cancellation.' }
    $afterCancel = & $form.Tag.OpenDeltaReview -CurrentText 'Testowe wdrożenie jest gotowe.' -MeetingId 'ff-test-meeting-123' -SourceVerified $true
    try { if ($afterCancel.Review.Status -ne 'FIRST_REQUIRES_REVIEW') { throw 'Cancelled preview was committed.' } } finally { $afterCancel.Window.Close() }
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled} 'preview-2'
    # Compare performs a fresh source check before showing any prior content.
    $comparisonState = [pscustomobject]@{ Status = '' }
    $originalDeltaReview = $form.Tag.OpenDeltaReview
    $comparisonHook = {
        param($CurrentText, $MeetingId, $SourceVerified)
        $result = & $originalDeltaReview -CurrentText $CurrentText -MeetingId $MeetingId -SourceVerified $SourceVerified
        $comparisonState.Status = [string]$result.Review.Status
        $result.Window.Add_ContentRendered({ $this.Close() })
        return $result
    }.GetNewClosure()
    $form.Tag.OpenDeltaReview = $comparisonHook
    Wait-ForUi { $form.Tag.WpfMainHost -and $form.Tag.WpfMainHost.Controls.BtnComparePreview -and $form.Tag.WpfMainHost.Controls.BtnComparePreview.IsEnabled } 'compare-button'
    $form.Tag.WpfMainHost.Controls.BtnComparePreview.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-ForUi { $comparisonState.Status } 'compare-verified'
    if ($comparisonState.Status -ne 'FIRST_REQUIRES_REVIEW') { throw 'Comparison did not respect the cancelled preview.' }
    Write-Output 'PASS: compare button rechecked the source.'
    $form.Tag.OpenDeltaReview = $originalDeltaReview
    $approvedPreview = $preview.Text.Replace("`r`n", "`n")
    $approve.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'approve-2'
    $afterSuccess = & $form.Tag.OpenDeltaReview -CurrentText $approvedPreview -MeetingId 'ff-test-meeting-123' -SourceVerified $true
    try { if ($afterSuccess.Review.Status -ne 'NO_NEW_TEXT' -or $afterSuccess.Review.ProcessedText -cne $approvedPreview) { throw 'Successful approved preview was not committed exactly.' } } finally { $afterSuccess.Window.Close() }
    Write-Output 'PASS: approved delta state and cancellation.'
    if ($preview.Text) { throw 'Review text was not cleared.' }
    Start-Sleep -Milliseconds 1300
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled} 'compare-previous-preview'
    $comparisonState.Status = ''
    $form.Tag.OpenDeltaReview = $comparisonHook
    Wait-ForUi { $form.Tag.WpfMainHost.Controls.BtnComparePreview.IsEnabled } 'compare-previous-button'
    $form.Tag.WpfMainHost.Controls.BtnComparePreview.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-ForUi { $comparisonState.Status } 'compare-previous-verified'
    if ($comparisonState.Status -ne 'NO_NEW_TEXT') { throw 'Comparison did not use the previously approved text.' }
    $form.Tag.OpenDeltaReview = $originalDeltaReview
    $cancel.PerformClick()
    Wait-ForUi {$hint.Enabled} 'cancel-compare-previous'
    Write-Output 'PASS: previous approved text available after verification.'
    # 2. Fast mode flow: 1 click skips approval and displays WPF notification immediately
    Start-Sleep -Milliseconds 1300
    $fast.Checked = $true
    $hint.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled -and (-not $approve.Enabled) -and ($wpf.Context.ActiveCommandId -eq 'summarize') } 'fast-mode'
    # 3. Quick-command switch (rerun on already-captured context)
    Start-Sleep -Milliseconds 1300
    $frPill = @($wpf.Context.Controls.CommandPills.Children | Where-Object { [string]$_.Content -match 'francuski' })[0]
    if ($null -eq $frPill -or -not $frPill.IsEnabled) { throw 'Missing enabled quick-switch pill.' }
    $frPill.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-ForUi { $wpf.Context.Controls.CopyBtn.IsEnabled -and ($wpf.Context.PlainText -match ([string][char]0x00E9 + 'tapes|d' + [string][char]0x00E9 + 'ploiement')) } 'rerun-pill'

    if ($wpf.Context.Controls.SourceText.Text -notmatch '^(Nowy|Poprzedni) odczyt [0-9]{2}:[0-9]{2}:[0-9]{2}') { throw ('Missing capture time: ' + $wpf.Context.Controls.SourceText.Text) }

    # 4. Transcript slice selection & restore original (FF-027) + WPF Full Markdown viewer (FF-080 / FF-085)
    Start-Sleep -Milliseconds 1300
    $fast.Checked = $false
    $fresh = $wpf.Context.Controls.FreshBtn
    if (-not $fresh.IsEnabled -or $fresh.Visibility -ne 'Visible') { throw 'Missing fresh capture action.' }
    $fresh.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-ForUi {$approve.Enabled} 'preview-slice'
    $fullOrig = $preview.Text
    $sliceBtn = $form.Controls.Find('FfDesktopSliceBtn',$true)[0]
    $restoreBtn = $form.Controls.Find('FfDesktopRestoreSliceBtn',$true)[0]
    $qPos = $fullOrig.IndexOf('Jakie')
    if ($qPos -lt 1) { throw 'Expected second sentence in preview.' }
    $preview.Select($qPos, $fullOrig.Length - $qPos)
    $sliceBtn.PerformClick()
    if ($preview.Text.Length -ge $fullOrig.Length -or -not $restoreBtn.Enabled) { throw 'Slice selection did not trim preview.' }
    $restoreBtn.PerformClick()
    if ($preview.Text -cne $fullOrig -or $restoreBtn.Enabled) { throw 'Restore original failed.' }
    $preview.Select($qPos, $fullOrig.Length - $qPos)
    $sliceBtn.PerformClick()
    $approvedSlice = $preview.Text.Replace("`r`n", "`n")
    $approve.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'approve-slice'
    $afterSlice = & $form.Tag.OpenDeltaReview -CurrentText $approvedSlice -MeetingId 'ff-test-meeting-123' -SourceVerified $true
    try { if ($afterSlice.Review.Status -ne 'NO_NEW_TEXT' -or $afterSlice.Review.ProcessedText -cne $approvedSlice) { throw 'Approved slice was not committed exactly.' } } finally { $afterSlice.Window.Close() }
    Write-Output 'PASS: approved slice committed exactly.'
    if ($wpf.Context.Controls.SourceText.Text -notmatch '^Nowy odczyt [0-9]{2}:[0-9]{2}:[0-9]{2}') { throw 'Missing fresh capture time.' }

    # Open WPF Full Result viewer and test Markdown table + Plain Text conversion + copy buttons
    $sampleMd = "# Naglowek`n`n- **Wazne**: termin bez zmian (<script>alert(1)</script>)`n`n| Obszar | Wynik |`n| --- | --- |`n| Focus | PASS |`n`n> Uwaga testowa"
    $plainConv = ConvertTo-FfPlainText -Markdown $sampleMd
    if ($plainConv -notmatch 'Obszar \| Wynik' -or $plainConv -match '\| --- \|') { throw 'Plain text Markdown table conversion failed.' }
    $copiedSamples = New-Object Collections.ArrayList
    $editedSamples = New-Object Collections.ArrayList
    $fullWin = New-FfWpfFullResultWindow -Title 'Test Markdown' -Source 'Desktop Demo' -Markdown $sampleMd -OnCopyText { param($t) [void]$copiedSamples.Add('plain:' + $t) }.GetNewClosure() -OnCopyMarkdown { param($m) [void]$copiedSamples.Add('md:' + $m) }.GetNewClosure() -OnEdited { param($u) [void]$editedSamples.Add($u) }.GetNewClosure()
    try {
        & $fullWin.Show
        $fullWin.Controls.CopyPlainBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $fullWin.Controls.CopyMdBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($copiedSamples.Count -ne 2 -or -not $copiedSamples[0].StartsWith('plain:') -or -not $copiedSamples[1].StartsWith('md:')) {
            throw 'Full WPF copy callbacks did not fire separately for Plain Text and Markdown.'
        }
        $hasGrid = @($fullWin.Controls.BodyPanel.Children | Where-Object { $_ -is [System.Windows.Controls.Border] -and $_.Child -is [System.Windows.Controls.Grid] }).Count -gt 0
        if (-not $hasGrid) { throw 'Markdown table did not render into WPF Grid.' }

        # FF-038: Editable AI result without touching Fireflies or API
        $fullWin.Controls.EditToggleBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if (-not $fullWin.IsEditMode) { throw 'FF-038 EditToggleBtn did not activate edit mode.' }
        $fullWin.Controls.EditBox.Text = "# Zmieniony wynik`n`n- Poprawiony punkt"
        $fullWin.Controls.EditToggleBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($fullWin.IsEditMode -or $editedSamples.Count -ne 1 -or $editedSamples[0] -notmatch 'Zmieniony wynik') {
            throw 'FF-038 switching back from edit mode did not commit/render edited text.'
        }
        $fullWin.Controls.CopyPlainBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($copiedSamples[2] -notmatch 'Poprawiony punkt') {
            throw 'FF-038 CopyPlainBtn did not copy edited result.'
        }
    } finally {
        & $fullWin.Close
    }

    # FF-021: 20 rapid double-presses -> exactly 1 accepted request + 39 suppressed (debounce/busy)
    Start-Sleep -Milliseconds 1300
    $fast.Checked = $false
    $statsBefore = & $form.Tag.GetTriggerStats
    for ($pair = 0; $pair -lt 20; $pair++) {
        & $form.Tag.TriggerAsk 'summarize'
        & $form.Tag.TriggerAsk 'summarize'
    }
    Wait-ForUi { $approve.Enabled } 'ff021-double-tap-approve'
    $statsAfter = & $form.Tag.GetTriggerStats
    $accDelta = $statsAfter.Accepted - $statsBefore.Accepted
    $supDelta = $statsAfter.Suppressed - $statsBefore.Suppressed
    if ($accDelta -ne 1 -or $supDelta -ne 39) {
        throw ("FF-021 20 double-presses mismatch: accepted=$accDelta, suppressed=$supDelta")
    }
    $cancel.PerformClick()
    Wait-ForUi { $hint.Enabled } 'ff021-cleanup-cancel'

    # FF-029: Windows DPAPI secret storage, rotation, masking, and cleanup (isolated temp path)
    if (Test-FfOpenAiKeyFormat 'short bad') { throw 'FF-029 accepted invalid key format.' }
    $dpapiDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-dpapi-' + [guid]::NewGuid().ToString('N'))
    $dpapiPath = Join-Path $dpapiDir 'openai-key.dpapi'
    try {
        $s1 = Save-FfOpenAiApiKey -ApiKey 'sk-test-first-dpapi-key-123456' -SecretPath $dpapiPath
        $rawBytesText = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($dpapiPath))
        if ($rawBytesText -match 'sk-test-first-dpapi-key') { throw 'FF-029 DPAPI file exposed plaintext secret.' }
        if ((Read-FfOpenAiApiKey -SecretPath $dpapiPath) -cne 'sk-test-first-dpapi-key-123456') { throw 'FF-029 Read-FfOpenAiApiKey failed.' }
        $s2 = Save-FfOpenAiApiKey -ApiKey 'sk-test-rotated-dpapi-key-9988' -SecretPath $dpapiPath
        if ((Read-FfOpenAiApiKey -SecretPath $dpapiPath) -cne 'sk-test-rotated-dpapi-key-9988') { throw 'FF-029 key rotation failed.' }
        $st = Get-FfOpenAiApiKeyStatus -SecretPath $dpapiPath
        if (-not $st.HasKey -or $st.Source -cne 'dpapi' -or $st.Masked -cne 'sk-...9988') {
            throw ('FF-029 key status mismatch: ' + $st.Source + ' / ' + $st.Masked)
        }
        $null = $s1; $null = $s2
        if (-not (Remove-FfOpenAiApiKey -SecretPath $dpapiPath)) { throw 'FF-029 key removal returned false.' }
    } finally {
        if (Test-Path -LiteralPath $dpapiDir) { Remove-Item -LiteralPath $dpapiDir -Recurse -Force }
    }
    $hostKeyStatus = & $form.Tag.GetApiKeyStatus
    if ($null -eq $hostKeyStatus -or $null -eq $hostKeyStatus.PSObject.Properties['HasKey']) { throw 'FF-029 host GetApiKeyStatus failed.' }

    # FF-056: Emotion WPF window (normal grounded view + insufficient data alert view)
    $emoPayload = [pscustomobject]@{
        tone = @('rzeczowy', 'ostrożny')
        valence = 'neutralny'
        intensity = 'niska'
        uncertainty = 'średnia'
        insufficientEvidence = $false
        evidence = @([pscustomobject]@{ quote = 'Testowe wdrożenie jest gotowe.'; observation = 'Bezpośrednia deklaracja gotowości.' })
        communicationRisks = @('Brak daty odbioru')
        rewrite = 'Proszę potwierdzić termin odbioru do jutra.'
        coaching = @('Wskaż osobę odpowiedzialną')
    }
    $emoWin = & $form.Tag.OpenEmotionSample $emoPayload 'Ocena brzmienia bez diagnoz.'
    try {
        if ($emoWin.Controls.UncertaintyAlert.Visibility -ne [System.Windows.Visibility]::Collapsed) { throw 'FF-056 normal view should collapse uncertainty alert.' }
        if ($emoWin.Controls.EvidencePanel.Children.Count -lt 2) { throw 'FF-056 evidence quote not rendered.' }
        $emoWin.Controls.CopyRewriteBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($emoWin.Controls.CopiedBadge.Visibility -ne [System.Windows.Visibility]::Visible) { throw 'FF-056 CopyRewriteBtn did not mark copied.' }
    } finally {
        & $emoWin.Close
    }
    $emoLow = New-FfWpfEmotionWindow -Tone @('niejednoznaczny') -Uncertainty 'wysoka' -InsufficientEvidence $true -Evidence @() -Rewrite ''
    try {
        & $emoLow.Show
        if ($emoLow.Controls.UncertaintyAlert.Visibility -ne [System.Windows.Visibility]::Visible -or $emoLow.Controls.CopyRewriteBtn.IsEnabled -ne $false) {
            throw 'FF-056 insufficient-data view did not show alert or disable empty rewrite copy.'
        }
    } finally {
        & $emoLow.Close
    }
    if ($wpf -and $wpf.SetState) {
        & $wpf.SetState 'Przetlumacz (PL->FR)' 'Niepelny podglad odpowiedzi...' 'Desktop Demo' $false $false $false 'translate-fr' $true $true
        $copyCtrl = $wpf.Context.Controls.CopyBtn
        $fullCtrl = $wpf.Context.Controls.FullBtn
        if ($copyCtrl.IsEnabled -ne $false -or $fullCtrl.IsEnabled -ne $true) {
            throw ('FF-081 G09 failed: expected CopyBtn disabled and FullBtn enabled when shortAnswerIsComplete=false, got copy=' + $copyCtrl.IsEnabled + ', full=' + $fullCtrl.IsEnabled)
        }
        $bodyPanelCtrl = $wpf.Context.Controls.BodyPanel
        & $wpf.SetStream 'Krotka odpowiedz' 'Pierwszy token ' 'Fireflies Desktop - na zywo' 'answer-short'
        if ($copyCtrl.IsEnabled -ne $false -or $fullCtrl.IsEnabled -ne $false) {
            throw ('FF-167 G09 failed: CopyBtn and FullBtn must be disabled while streaming, got copy=' + $copyCtrl.IsEnabled + ', full=' + $fullCtrl.IsEnabled)
        }
        if ($bodyPanelCtrl.Children.Count -ne 1 -or [string]$bodyPanelCtrl.Children[0].Tag -cne 'stream' -or $bodyPanelCtrl.Children[0].Text -cne 'Pierwszy token ') {
            throw 'FF-167 failed: SetStream did not create reusable Tag=stream TextBlock.'
        }
        $streamTbRef = $bodyPanelCtrl.Children[0]
        & $wpf.SetStream 'Krotka odpowiedz' 'Pierwszy token drugi token' 'Fireflies Desktop - na zywo' 'answer-short'
        if (-not [object]::ReferenceEquals($streamTbRef, $bodyPanelCtrl.Children[0]) -or $streamTbRef.Text -cne 'Pierwszy token drugi token') {
            throw 'FF-167 failed: SetStream replaced TextBlock instead of updating in-place.'
        }
        if ($copyCtrl.IsEnabled -ne $false -or $fullCtrl.IsEnabled -ne $false) {
            throw 'FF-167 G09 failed: CopyBtn/FullBtn re-enabled unexpectedly mid-stream.'
        }
        & $wpf.SetState 'Krotka odpowiedz' '**Gotowa** odpowiedz' 'Fireflies Desktop' $true $false $false 'answer-short' $true $false
        if ($copyCtrl.IsEnabled -ne $true -or $fullCtrl.IsEnabled -ne $true -or ($bodyPanelCtrl.Children.Count -ge 1 -and [string]$bodyPanelCtrl.Children[0].Tag -ceq 'stream')) {
            throw 'FF-167 failed: SetState did not transition cleanly from stream back to Markdown.'
        }
    } else {
        throw 'Expected $wpf.SetState to be available in test-desktop-p0-gui.ps1'
    }

    if (-not ($form.Tag -and $form.Tag.GetSessionState -and $form.Tag.NormalizeAdHocInstruction)) {
        throw 'Missing GetSessionState / NormalizeAdHocInstruction hooks on $form.Tag'
    }
    $sessState = & $form.Tag.GetSessionState
    $normMixed = & $form.Tag.NormalizeAdHocInstruction ("  Wypisz`r`n`tkluczowe$([char]7) ustalenia`n`ti`trzyzyka  ")
    if ($normMixed -cne 'Wypisz kluczowe ustalenia i rzyzyka') {
        throw ('Ad-hoc normalization failed: got [' + $normMixed + ']')
    }
    $normBlank = & $form.Tag.NormalizeAdHocInstruction (" `r`n`t$([char]0x1F) ")
    if ($normBlank -cne '') {
        throw ('Ad-hoc whitespace normalization should produce empty string, got [' + $normBlank + ']')
    }
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $triggersBeforeAdHoc = $sessState.AcceptedTriggers
    & $form.Tag.TriggerAsk '' "  Wypisz`r`n`tkluczowe ustalenia  " 'pm-sm'
    Wait-ForUi { $sessState.AcceptedTriggers -gt $triggersBeforeAdHoc -and ($approve.Enabled -or ($sessState.LastCommandId -ceq 'adhoc' -and $wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest)) } 'adhoc-trigger'
    if ($approve.Enabled) {
        $approve.PerformClick()
        Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled -and ($wpf.Context.ActiveCommandId -ceq 'adhoc') } 'adhoc-approve'
    }
    if ($sessState.LastCommandId -cne 'adhoc' -or $sessState.LastAdHocInstruction -cne 'Wypisz kluczowe ustalenia' -or $sessState.LastAdHocRole -cne 'pm-sm') {
        throw ('Ad-hoc session memory mismatch: cmd=' + $sessState.LastCommandId + ', instr=' + $sessState.LastAdHocInstruction + ', role=' + $sessState.LastAdHocRole)
    }
    $selector.SelectedIndex = 0
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $triggersBeforeFresh = $sessState.AcceptedTriggers
    $fresh = $wpf.Context.Controls.FreshBtn
    $fresh.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-ForUi { $sessState.AcceptedTriggers -gt $triggersBeforeFresh -and ($approve.Enabled -or ($sessState.LastCommandId -ceq 'adhoc' -and $wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest)) } 'adhoc-fresh-capture'
    if ($approve.Enabled) {
        $approve.PerformClick()
        Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled -and ($wpf.Context.ActiveCommandId -ceq 'adhoc') } 'adhoc-fresh-approve'
    }
    if ($sessState.LastCommandId -cne 'adhoc' -or $wpf.Context.ActiveCommandId -cne 'adhoc' -or $sessState.LastAdHocInstruction -cne 'Wypisz kluczowe ustalenia' -or $sessState.LastAdHocRole -cne 'pm-sm') {
        throw ('FreshBtn reverted away from adhoc target: cmd=' + $sessState.LastCommandId + ', active=' + $wpf.Context.ActiveCommandId + ', instr=' + $sessState.LastAdHocInstruction)
    }

    if (-not ($form.Tag -and $form.Tag.SimulateSessionLock)) {
        throw 'FF-087 missing SimulateSessionLock hook on $form.Tag'
    }
    $preview.Text = 'Poufny tekst spotkania do wyczyszczenia przy blokadzie ekranu'
    $approve.Enabled = $true
    [Windows.Forms.Application]::DoEvents()
    $lockReviewData = [pscustomobject]@{ Message='test'; ProcessedText='previous private text'; CandidateText='current private text' }
    $lockReviewWindow = New-FirefliesDeltaReviewWindow -Review $lockReviewData
    $sessState.DeltaReviewWindow = $lockReviewWindow
    $lockReviewWindow.Show()
    & $form.Tag.SimulateSessionLock
    if ($lockReviewWindow.IsVisible -or $lockReviewWindow.Tag.Processed.Text -or $lockReviewWindow.Tag.Candidate.Text -or $null -ne $sessState.DeltaReviewWindow) {
        throw 'Session lock did not close and clear the delta review window.'
    }
    [Windows.Forms.Application]::DoEvents()
    $copyAfterLock = $wpf.Context.Controls.CopyBtn
    $fullAfterLock = $wpf.Context.Controls.FullBtn
    $wpfShown = [bool](& $wpf.IsShown)
    if ($preview.Text -ne '' -or $approve.Enabled -ne $false -or $copyAfterLock.IsEnabled -ne $false -or $fullAfterLock.IsEnabled -ne $false -or $wpfShown -or $sessState.LastAdHocInstruction -ne '' -or $sessState.LastAdHocRole -cne 'auto') {
        throw ('FF-087 SimulateSessionLock did not clear UI state cleanly: previewLen=' + $preview.Text.Length + ', approve=' + $approve.Enabled + ', copy=' + $copyAfterLock.IsEnabled + ', full=' + $fullAfterLock.IsEnabled + ', wpfShown=' + $wpfShown + ', adHocLen=' + $sessState.LastAdHocInstruction.Length + ', adHocRole=' + $sessState.LastAdHocRole)
    }
    # FF-132: unlock stays explicitly paused with no silent prewarm/restart until conscious user resume.
    & $form.Tag.SimulateSessionUnlock
    [Windows.Forms.Application]::DoEvents()
    if (-not $sessState.LivePaused -or -not $sessState.AwaitingExplicitResume) {
        throw 'FF-132 unlock must keep Live paused and await explicit resume.'
    }
    [void](& $form.Tag.TriggerLiveControl 'pause')
    Wait-ForUi { -not $sessState.LivePaused -and -not $sessState.AwaitingExplicitResume } 'ff132-explicit-resume'

    . (Join-Path $root 'apps\desktop-windows-test\ConversationState.ps1')
    $dNoId = Get-FirefliesDelta -CurrentText 'Jan: Czesc' -MeetingId '' -PreviousState $null
    $dChanged = Get-FirefliesDelta -CurrentText 'Jan: Nowe spotkanie' -MeetingId 'm2' -PreviousState ([pscustomobject]@{ MeetingId = 'm1'; Transcript = 'Jan: Stare'; Normalized = 'Jan: Stare' })
    $dPrior = Get-FirefliesDelta -CurrentText 'Zmieniono poprzedni wpis i dodano nowy tekst' -MeetingId 'm2' -PreviousState ([pscustomobject]@{ MeetingId = 'm2'; Transcript = 'Pierwotny tekst' })
    $dBoundary = Get-FirefliesDelta -CurrentText 'Jan: Rozpoczynam' -MeetingId 'm2' -PreviousState ([pscustomobject]@{ MeetingId = 'm2'; Transcript = 'Jan: Rozpocz' })
    $dNew = Get-FirefliesDelta -CurrentText 'Jan: Pierwsze zdanie. Anna: Drugie nowe zdanie.' -MeetingId 'm2' -PreviousState ([pscustomobject]@{ MeetingId = 'm2'; Transcript = 'Jan: Pierwsze zdanie.' })
    if ($dNoId.Status -cne 'NO_MEETING_ID' -or $dChanged.Status -cne 'MEETING_CHANGED' -or $dPrior.Status -cne 'PRIOR_CHANGED' -or $dBoundary.Status -cne 'UNCERTAIN_BOUNDARY' -or $dNew.Status -cne 'NEW_REQUIRES_REVIEW') {
        throw ('FF-061 Get-FirefliesDelta status mismatch: ' + (@($dNoId.Status, $dChanged.Status, $dPrior.Status, $dBoundary.Status, $dNew.Status) -join ', '))
    }

    $wpfMain = $form.Tag.WpfMainHost
    if ($null -eq $wpfMain -or $wpfMain.Controls.CommandPills.Children.Count -lt 4) {
        throw 'WPF Fireflies main host surface did not mount or populate command pills.'
    }
    if ($wpfMain.Controls.PreviewCard.Visibility -ne [System.Windows.Visibility]::Collapsed -or $wpfMain.Controls.ReadyCard.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'WPF main host did not return to ReadyCard cleanly after session lock.'
    }
    if (-not ($form.Tag -and $form.Tag.GetTrayState -and $form.Tag.RestoreFromTray)) {
        throw 'Missing tray state hooks on $form.Tag'
    }
    if ($null -eq $wpfMain.Controls.BtnMinimizeTray) {
        throw 'Missing BtnMinimizeTray button on WPF main host.'
    }
    $trayInit = & $form.Tag.GetTrayState
    if (-not $trayInit.HasTrayIcon -or -not $trayInit.TrayVisible -or $trayInit.MinimizedToTray) {
        throw ('Initial tray state unexpected: has=' + $trayInit.HasTrayIcon + ', vis=' + $trayInit.TrayVisible + ', min=' + $trayInit.MinimizedToTray)
    }
    $wpfMain.Controls.BtnMinimizeTray.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    [Windows.Forms.Application]::DoEvents()
    $trayMin = & $form.Tag.GetTrayState
    if (-not $trayMin.MinimizedToTray -or $trayMin.FormVisible -or -not $trayMin.TrayVisible) {
        throw ('BtnMinimizeTray did not hide window to tray cleanly: min=' + $trayMin.MinimizedToTray + ', formVis=' + $trayMin.FormVisible + ', trayVis=' + $trayMin.TrayVisible)
    }
    & $form.Tag.RestoreFromTray
    [Windows.Forms.Application]::DoEvents()
    $trayRestored = & $form.Tag.GetTrayState
    if ($trayRestored.MinimizedToTray -or -not $trayRestored.FormVisible -or $trayRestored.WindowState -cne 'Normal') {
        throw ('RestoreFromTray did not restore main window cleanly: min=' + $trayRestored.MinimizedToTray + ', formVis=' + $trayRestored.FormVisible + ', state=' + $trayRestored.WindowState)
    }
    $form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
    [Windows.Forms.Application]::DoEvents()
    $trayWinMin = & $form.Tag.GetTrayState
    if (-not $trayWinMin.MinimizedToTray -or $trayWinMin.FormVisible) {
        throw ('WindowState.Minimized did not hide window to tray: min=' + $trayWinMin.MinimizedToTray + ', formVis=' + $trayWinMin.FormVisible)
    }
    & $form.Tag.RestoreFromTray
    [Windows.Forms.Application]::DoEvents()
    $trayFinal = & $form.Tag.GetTrayState
    if ($trayFinal.MinimizedToTray -or -not $trayFinal.FormVisible -or $trayFinal.WindowState -cne 'Normal') {
        throw 'RestoreFromTray after WindowState.Minimized failed.'
    }

    if ($null -eq $wpfMain.Controls.BtnDiagFireflies -or $null -eq $wpfMain.Controls.BtnDiagOpenAi -or $null -eq $wpfMain.Controls.BtnDiagBudgetNotion -or $null -eq $wpfMain.Controls.BtnFooterFix -or $null -eq $wpf.Context.Controls.ErrorActionBtn) {
        throw 'Missing component readiness diodes or fix action buttons.'
    }
    if (-not $wpfMain.Controls.DiagFirefliesText.Text.StartsWith('Fireflies UIA:') -or
        -not $wpfMain.Controls.DiagOpenAiText.Text.StartsWith('OpenAI:') -or
        [string]::IsNullOrWhiteSpace($wpfMain.Controls.DiagBudgetText.Text)) {
        throw 'Readiness diodes did not populate labels.'
    }
    $dispatchedFixes = New-Object 'System.Collections.Generic.List[string]'
    $form.Tag.TestFixHandler = { param([string]$aid) [void]$dispatchedFixes.Add($aid) }.GetNewClosure()
    $form.Tag.TestComponentHealthOverride = @{
        Fireflies = [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: brak flagi'; Detail = 'Test FF warning'; ActionId = 'fireflies_launch' }
        OpenAi = [pscustomobject]@{ Level = 'err'; Label = 'OpenAI: zly klucz'; Detail = 'Test OA error'; ActionId = 'open_api_key' }
        BudgetNotion = [pscustomobject]@{ Level = 'err'; Label = 'Budzet: wygasl'; Detail = 'Test Budget error'; ActionId = 'open_budget_config' }
    }
    $sessState.ActiveFixActionId = 'fireflies_launch'
    $sessState.ActiveFixActionLabel = 'Uruchom Fireflies z obsluga odczytu'
    & $sessState.SyncWpfMainFn
    [Windows.Forms.Application]::DoEvents()
    if ($wpfMain.Controls.DiagFirefliesText.Text -cne 'Fireflies UIA: brak flagi' -or
        $wpfMain.Controls.DiagOpenAiText.Text -cne 'OpenAI: zly klucz' -or
        $wpfMain.Controls.DiagBudgetText.Text -cne 'Budzet: wygasl' -or
        $wpfMain.Controls.BtnFooterFix.Visibility -ne [System.Windows.Visibility]::Visible -or
        [string]$wpfMain.Controls.BtnFooterFix.Content -cne 'Uruchom Fireflies z obsluga odczytu') {
        throw ('Readiness diodes or BtnFooterFix mismatch: ff=' + $wpfMain.Controls.DiagFirefliesText.Text + ', oa=' + $wpfMain.Controls.DiagOpenAiText.Text + ', bn=' + $wpfMain.Controls.DiagBudgetText.Text + ', fixVis=' + $wpfMain.Controls.BtnFooterFix.Visibility)
    }
    $clickEv = [System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)
    $wpfMain.Controls.BtnDiagFireflies.RaiseEvent($clickEv)
    $wpfMain.Controls.BtnDiagOpenAi.RaiseEvent($clickEv)
    $wpfMain.Controls.BtnDiagBudgetNotion.RaiseEvent($clickEv)
    $wpfMain.Controls.BtnFooterFix.RaiseEvent($clickEv)
    & $wpf.SetState 'FF Assistant' 'OpenAI odrzucilo klucz.' 'Fireflies Desktop' $false $false $false '' $false $false @() @() 'open_api_key' 'Zmien klucz API'
    if ($wpf.Context.Controls.ErrorActionBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Floating notification ErrorActionBtn did not become visible.'
    }
    $wpf.Context.Controls.ErrorActionBtn.RaiseEvent($clickEv)
    & $wpf.SetStream 'Podpowiedz' 'Token...' 'OpenAI' 'answer-short'
    if ($wpf.Context.Controls.ErrorActionBtn.Visibility -ne [System.Windows.Visibility]::Collapsed) {
        throw 'Floating notification ErrorActionBtn did not collapse during stream.'
    }
    $expectedFixSeq = 'fireflies_launch,open_api_key,open_budget_config,fireflies_launch,open_api_key'
    $actualFixSeq = ($dispatchedFixes.ToArray() -join ',')
    if ($actualFixSeq -cne $expectedFixSeq) {
        throw ('Unexpected fix dispatch sequence: ' + $actualFixSeq)
    }
    $form.Tag.Remove('TestComponentHealthOverride')
    $form.Tag.Remove('TestFixHandler')
    $sessState.ActiveFixActionId = ''
    $sessState.ActiveFixActionLabel = ''
    & $sessState.SyncWpfMainFn
    if ($wpfMain.Controls.BtnFooterFix.Visibility -ne [System.Windows.Visibility]::Collapsed) {
        throw 'BtnFooterFix did not collapse when cleared.'
    }

    if (-not ($wpfMain.Controls.FooterStatus.Parent -is [System.Windows.Controls.Grid]) -or
        $wpfMain.Controls.FooterStatus.TextWrapping -ne [System.Windows.TextWrapping]::Wrap) {
        throw 'FooterStatus must wrap inside a finite-width Grid.'
    }
    if ($wpf.Context.Controls.SourceText.TextWrapping -ne [System.Windows.TextWrapping]::Wrap -or
        -not ($wpf.Context.Controls.SourceText.Parent -is [System.Windows.Controls.DockPanel] -or
              [System.Windows.Controls.Grid]::GetRow($wpf.Context.Controls.SourceText) -eq 1)) {
        throw 'Card SourceText must wrap cleanly in its toolbar container.'
    }
    $longDiagSource = 'Fireflies Desktop [obs:no_stop_button,sz=380x48,w=1,b=0,sr=0,n=0,t=0]'
    & $wpf.SetState 'FF Assistant' 'Nie wykryto nagrania.' $longDiagSource $false $false $false '' $false $false @() @() '' ''
    if ($wpf.Context.Controls.SourceText.Text -cne $longDiagSource -or
        [string]$wpf.Context.Controls.SourceText.ToolTip -cne $longDiagSource -or
        $wpf.Context.Controls.SourceText.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Card SourceText did not preserve full diagnostic source and tooltip.'
    }
    & $wpf.SetStream 'Podpowiedz' 'Strumien...' $longDiagSource 'answer-short'
    if ($wpf.Context.Controls.SourceText.Text -cne $longDiagSource -or
        [string]$wpf.Context.Controls.SourceText.ToolTip -cne $longDiagSource -or
        $wpf.Context.Controls.SourceText.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Card SourceText did not sync full source and tooltip during stream.'
    }
    & $wpf.SetState 'FF Assistant' 'Brak zrodla' '' $false $false $false '' $false $false @() @() '' ''
    if ($wpf.Context.Controls.SourceText.Visibility -ne [System.Windows.Visibility]::Collapsed) {
        throw 'Card SourceText did not collapse when source is empty.'
    }
    $prevStatus = $status.Text
    $status.Text = 'Test diag: ' + $longDiagSource
    & $sessState.SyncWpfMainFn
    if ($wpfMain.Controls.FooterStatus.Text -cne $status.Text -or
        [string]$wpfMain.Controls.FooterStatus.ToolTip -cne $status.Text) {
        throw 'FooterStatus did not sync full diagnostic status and tooltip.'
    }
    $status.Text = $prevStatus
    & $sessState.SyncWpfMainFn

    $form.Tag.TestComponentHealthOverride = @{
        Fireflies = [pscustomobject]@{ Level = 'ok'; Label = 'Fireflies UIA: OK'; Detail = 'Flags OK'; ActionId = 'fireflies_launch' }
    }
    $fixWhenFfOk = & $sessState.ResolveErrorActionFn 'no_active_recording' 'obs:no_stop_button'
    if ($null -ne $fixWhenFfOk -and -not [string]::IsNullOrWhiteSpace([string]$fixWhenFfOk.Id)) {
        throw ('ResolveErrorActionFn must suppress fireflies_launch when Fireflies UIA is OK on no_active_recording, got: ' + $fixWhenFfOk.Id)
    }
    $fixWhenNotRunning = & $sessState.ResolveErrorActionFn 'fireflies_not_running' ''
    if ($null -eq $fixWhenNotRunning -or $fixWhenNotRunning.Id -cne 'fireflies_launch') {
        throw 'ResolveErrorActionFn must keep fireflies_launch for fireflies_not_running even when override is ok.'
    }
    $form.Tag.TestComponentHealthOverride = @{
        Fireflies = [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: brak flagi'; Detail = 'No flag'; ActionId = 'fireflies_launch' }
    }
    $fixWhenFfWarn = & $sessState.ResolveErrorActionFn 'no_active_recording' 'obs:no_stop_button'
    if ($null -eq $fixWhenFfWarn -or $fixWhenFfWarn.Id -cne 'fireflies_launch') {
        throw 'ResolveErrorActionFn must offer fireflies_launch on no_active_recording when Fireflies UIA is warn.'
    }
    $form.Tag.Remove('TestComponentHealthOverride')
    if ($null -eq $form.Tag.MaybeAutoEnsureFireflies -or (& $form.Tag.MaybeAutoEnsureFireflies)) {
        throw 'MaybeAutoEnsureFireflies must be exposed and return false in Demo mode.'
    }
    if ($sessState.AutoFirefliesFixAttempted -or $null -ne $sessState.FirefliesFixProcess) {
        throw 'MaybeAutoEnsureFireflies must not mutate attempt flag or spawn fix process in Demo mode.'
    }
    & $sessState.SyncWpfMainFn

    if ($null -eq $wpf.Context.Controls.AdHocPanel -or $wpf.Context.Controls.AdHocPanel.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'AdHocPanel missing or not visible on desktop notification card.'
    }
    if ($wpf.Context.Controls.AdHocInput.Focusable -ne $false) {
        throw 'AdHocInput must start non-focusable to preserve zero-focus-steal.'
    }
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeCap = $sessState.AcceptedTriggers
    & $form.Tag.TriggerAsk 'summarize'
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeCap -and ($approve.Enabled -or ($sessState.HasCapturedContext -and $wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest)) } 'card-adhoc-seed'
    if ($approve.Enabled) {
        $approve.PerformClick()
        Wait-ForUi { (& $wpf.IsShown) -and $sessState.HasCapturedContext -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'card-adhoc-seed-approve'
    }
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeCardAdHoc = $sessState.AcceptedTriggers
    $wpf.Context.Controls.AdHocInput.Text = "  ocen`r`nspeakera 2  "
    if ($wpf.Context.Controls.AdHocPlaceholder.Visibility -ne [System.Windows.Visibility]::Collapsed) {
        throw 'AdHocPlaceholder did not hide when text entered.'
    }
    $wpf.Context.Controls.AdHocSendBtn.RaiseEvent($clickEv)
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeCardAdHoc -and (& $wpf.IsShown) -and ($sessState.LastCommandId -ceq 'adhoc') -and $wpf.Context.Controls.CopyBtn.IsEnabled -and (-not $sessState.ActiveHint) -and (-not $sessState.DesktopRequest) } 'card-adhoc-rerun'
    if ($sessState.LastAdHocInstruction -cne 'ocen speakera 2' -or
        $sessState.LastCommandTitle -notlike '*ocen speakera 2*' -or
        $wpf.Context.Controls.AdHocInput.Text -ne '' -or
        $wpf.Context.Controls.AdHocInput.Focusable -ne $false -or
        $wpf.Context.LastSubmittedAdHoc -cne 'ocen speakera 2') {
        throw ('Floating card ad-hoc submit state mismatch: instr=' + $sessState.LastAdHocInstruction + ', title=' + $sessState.LastCommandTitle + ', box=' + $wpf.Context.Controls.AdHocInput.Text + ', focusable=' + $wpf.Context.Controls.AdHocInput.Focusable)
    }

    $richMd = "## **Ocena** speakera`n`n- Glowny punkt`n- Punkt **nr 1**`n  - Podpunkt zagniezdzony`n1. Krok pierwszy`n---`n> Linia 1 cytatu`n> Linia 2 cytatu"
    & $wpf.SetState 'Ocena' $richMd 'Test' $true $false $false 'adhoc' $true $true
    [Windows.Forms.Application]::DoEvents()
    $bp = $wpf.Context.Controls.BodyPanel
    $hasRule = @($bp.Children | Where-Object { $_ -is [System.Windows.Controls.Border] -and $_.Height -eq 1 }).Count -eq 1
    $hasQuoteGroup = @($bp.Children | Where-Object { $_ -is [System.Windows.Controls.Border] -and $_.Child -is [System.Windows.Controls.StackPanel] -and $_.Child.Children.Count -eq 2 }).Count -eq 1
    $hasSubBullet = @($bp.Children | Where-Object { $_ -is [System.Windows.Controls.Grid] -and $_.Margin.Left -ge 14 }).Count -ge 1
    if (-not ($hasRule -and $hasQuoteGroup -and $hasSubBullet)) {
        throw ('Rich Markdown card layout check failed: rule=' + $hasRule + ', quoteGroup=' + $hasQuoteGroup + ', subBullet=' + $hasSubBullet)
    }
    $plainRendered = ConvertTo-FfPlainText -Markdown $richMd
    if ($plainRendered -match '---|\*\*') {
        throw ('ConvertTo-FfPlainText left raw Markdown tokens: ' + $plainRendered)
    }

    # Global action shortcut handlers: AdHoc focus (Ctrl+Alt+Q) + Enter, Copy (Ctrl+Alt+K), Refresh capture (Ctrl+Alt+R)
    & $form.Tag.TriggerActionHotkey '__ff_action:copy_answer'
    if ($wpf.Context.Controls.CopiedBadge.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw ('Ctrl+Alt+K action shortcut did not trigger copy badge on card: status=' + $status.Text + ', copyEn=' + $wpf.Context.Controls.CopyBtn.IsEnabled + ', ansLen=' + $sessState.LastAnswer.Length + ', mdLen=' + $sessState.LastMarkdown.Length + ', badge=' + $wpf.Context.Controls.CopiedBadge.Visibility)
    }
    $clipCheck = [Windows.Forms.Clipboard]::GetText()
    if ([string]::IsNullOrWhiteSpace($clipCheck)) {
        throw 'Ctrl+Alt+K action shortcut copied empty text.'
    }
    & $form.Tag.TriggerActionHotkey '__ff_action:adhoc_focus'
    [Windows.Forms.Application]::DoEvents()
    if (-not $wpf.Context.EditingAdHoc -or $wpf.Context.Controls.AdHocInput.Focusable -ne $true) {
        throw ('Ctrl+Alt+Q action shortcut did not activate AdHoc input focus: editing=' + $wpf.Context.EditingAdHoc + ', focusable=' + $wpf.Context.Controls.AdHocInput.Focusable)
    }
    Start-Sleep -Milliseconds 1400
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeHotkeyAdHoc = $sessState.AcceptedTriggers
    $wpf.Context.Controls.AdHocInput.Text = ('co ustali' + [char]0x0107 + ' po spotkaniu?')
    $enterArgs = [System.Windows.Input.KeyEventArgs]::new([System.Windows.Input.Keyboard]::PrimaryDevice, [System.Windows.PresentationSource]::FromVisual($wpf.Context.Controls.AdHocInput), 0, [System.Windows.Input.Key]::Return)
    $enterArgs.RoutedEvent = [System.Windows.UIElement]::PreviewKeyDownEvent
    $wpf.Context.Controls.AdHocInput.RaiseEvent($enterArgs)
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeHotkeyAdHoc -and (& $wpf.IsShown) -and ($sessState.LastCommandId -ceq 'adhoc') -and $wpf.Context.Controls.CopyBtn.IsEnabled -and (-not $sessState.ActiveHint) -and (-not $sessState.DesktopRequest) } 'card-hotkey-adhoc-enter'
    if ($wpf.Context.Controls.AdHocInput.Focusable -ne $false -or $sessState.LastAdHocInstruction -cne ('co ustali' + [char]0x0107 + ' po spotkaniu?')) {
        throw 'Enter submission after Ctrl+Alt+Q did not restore non-focusable state or preserve instruction.'
    }
    Start-Sleep -Milliseconds 1400
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeRefreshHk = $sessState.AcceptedTriggers
    & $form.Tag.TriggerActionHotkey '__ff_action:refresh_capture'
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeRefreshHk -and ($approve.Enabled -or ($wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest)) } 'card-hotkey-refresh'
    if ($approve.Enabled) {
        $approve.PerformClick()
        Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint } 'card-hotkey-refresh-approve'
    }

    $wasPinnedHk = [bool]$wpf.Context.Pinned
    & $form.Tag.TriggerActionHotkey '__ff_action:toggle_pin'
    Wait-ForUi { [bool]$wpf.Context.Pinned -ne $wasPinnedHk } 'card-hotkey-pin-toggle'
    & $form.Tag.TriggerActionHotkey '__ff_action:toggle_pin'
    Wait-ForUi { [bool]$wpf.Context.Pinned -eq $wasPinnedHk } 'card-hotkey-pin-restore'

    & $form.Tag.TriggerActionHotkey '__ff_action:open_full'
    Wait-ForUi { $null -ne $sessState.FullForm -and -not $sessState.FullForm.IsDisposed -and $sessState.FullForm.Window.IsVisible } 'card-hotkey-full-open'
    & $sessState.FullForm.Close
    [System.Windows.Forms.Application]::DoEvents()

    $fast.Checked = $false
    [System.Windows.Forms.Application]::DoEvents()
    $trayClickEv = New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)
    $wpfMain.Controls.BtnMinimizeTray.RaiseEvent($trayClickEv)
    Wait-ForUi { $sessState.MinimizedToTray -and -not $form.Visible } 'tray-minimize-before-preview'
    Start-Sleep -Milliseconds 1400
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeTrayPreview = $sessState.AcceptedTriggers
    & $form.Tag.TriggerAsk 'summarize'
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeTrayPreview -and $approve.Enabled -and -not $sessState.MinimizedToTray -and $form.Visible } 'preview-auto-restore-from-tray'
    $approve.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest } 'preview-after-tray-restore-complete'

    $histTotal = $sessState.AnswerHistory.Count
    if ($histTotal -lt 2) { throw "Expected at least 2 RAM history entries, got $histTotal." }
    if ($wpf.Context.Controls.HistoryNavPanel.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'HistoryNavPanel should be Visible when >= 2 answers exist in RAM history.'
    }
    if ($wpf.Context.Controls.HistCounterText.Text -cne "$histTotal/$histTotal") {
        throw "Unexpected initial history counter: $($wpf.Context.Controls.HistCounterText.Text)"
    }
    $latestHistTitle = $wpf.Context.Controls.Title.Text
    $latestHistAns = $sessState.LastAnswer
    $wpf.Context.Controls.HistPrevBtn.RaiseEvent($trayClickEv)
    Wait-ForUi { $sessState.HistoryIndex -eq ($histTotal - 2) } 'card-history-prev'
    if ($wpf.Context.Controls.HistCounterText.Text -cne "$($histTotal - 1)/$histTotal") {
        throw "History counter did not step back: $($wpf.Context.Controls.HistCounterText.Text)"
    }
    if ($sessState.LastAnswer -ceq $latestHistAns -and $wpf.Context.Controls.Title.Text -ceq $latestHistTitle) {
        throw 'History prev navigation did not switch displayed answer/title.'
    }
    $wpf.Context.Controls.HistNextBtn.RaiseEvent($trayClickEv)
    Wait-ForUi { $sessState.HistoryIndex -eq ($histTotal - 1) } 'card-history-next'
    if ($wpf.Context.Controls.HistCounterText.Text -cne "$histTotal/$histTotal" -or $sessState.LastAnswer -cne $latestHistAns -or $wpf.Context.Controls.Title.Text -cne $latestHistTitle) {
        throw 'History next navigation did not restore latest answer/title.'
    }

    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $wpf.Context.Controls.AdHocNotionToggle.RaiseEvent($trayClickEv)
    if ($wpf.Context.UseNotionForAdHoc -ne $true) { throw 'AdHocNotionToggle click did not enable UseNotionForAdHoc.' }
    $wpf.Context.Controls.AdHocInput.Text = 'Klient Alfa czy Klient Beta budzet'
    $trigBeforeNotionAdHoc = $sessState.AcceptedTriggers
    & $wpf.SubmitAdHoc
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeNotionAdHoc -and $wpf.Context.Controls.NotionAmbiguousBar.Visibility -eq [System.Windows.Visibility]::Visible -and $wpf.Context.Controls.NotionCandidatesPanel.Children.Count -ge 2 } 'card-adhoc-notion-ambiguous'
    $trigBeforePickCand = $sessState.AcceptedTriggers
    $wpf.Context.Controls.NotionCandidatesPanel.Children[0].RaiseEvent($trayClickEv)
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforePickCand -and (& $wpf.IsShown) -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest -and $wpf.Context.Controls.NotionSourcesPanel.Visibility -eq [System.Windows.Visibility]::Visible } 'card-notion-ambiguous-pick-retry'
    if ($wpf.Context.Controls.NotionAmbiguousBar.Visibility -ne [System.Windows.Visibility]::Collapsed -or -not $sessState.NotionClient) {
        throw 'Ambiguous candidate retry did not clear candidate bar or set NotionClient.'
    }

    if ($null -eq $sessState.TrayMenu -or -not ($sessState.TrayMenu.Renderer -is [FfDarkTrayRenderer])) {
        throw 'TrayMenu is missing dark FfDarkTrayRenderer.'
    }
    $actScPath = Get-FirefliesActionShortcutsPath -CommandsPath $form.Tag.ConfigPath
    $customActCfg = [pscustomobject]@{
        adhocFocus = 'Ctrl+Alt+F9'
        copyAnswer = 'Ctrl+Alt+F10'
        refreshCapture = 'Ctrl+Alt+R'
        togglePin = 'Ctrl+Alt+P'
        openFull = ''
        mouseHookEnabled = $false
        mouseXButton1 = 'toggle_pin'
        mouseXButton2 = 'none'
    }
    Save-FirefliesActionShortcuts -Path $actScPath -ActionShortcuts $customActCfg -Commands $sessState.CommandDefs
    $null = & $form.Tag.ReloadActionShortcuts
    if ($wpf.Context.Controls.AdHocPlaceholder.Text -notmatch 'Ctrl\+Alt\+F9') {
        throw ('Card AdHocPlaceholder did not update to custom shortcut: ' + $wpf.Context.Controls.AdHocPlaceholder.Text)
    }
    if ([bool](& $form.Tag.TriggerMouseAction 1)) {
        throw 'TriggerMouseAction must fail-closed when mouseHookEnabled is false.'
    }
    $customActCfg.mouseHookEnabled = $true
    Save-FirefliesActionShortcuts -Path $actScPath -ActionShortcuts $customActCfg -Commands $sessState.CommandDefs
    $null = & $form.Tag.ReloadActionShortcuts
    $pinBeforeMouse = [bool]$wpf.Context.Pinned
    if (-not [bool](& $form.Tag.TriggerMouseAction 1) -or ([bool]$wpf.Context.Pinned -eq $pinBeforeMouse)) {
        throw 'TriggerMouseAction XButton1 did not dispatch toggle_pin action.'
    }
    [void](& $form.Tag.TriggerMouseAction 1)
    Save-FirefliesActionShortcuts -Path $actScPath -ActionShortcuts (Get-DefaultFirefliesActionShortcuts) -Commands $sessState.CommandDefs
    $null = & $form.Tag.ReloadActionShortcuts

    # Krok 1: Card multi-turn Follow-up ("Dopytaj") on existing answer
    if ($wpf.Context.Controls.AdHocFollowUpToggle.Visibility -ne [System.Windows.Visibility]::Visible -or -not $wpf.Context.Controls.AdHocFollowUpToggle.IsEnabled) {
        throw 'AdHocFollowUpToggle (Dopytaj) should be visible and enabled after an answer.'
    }
    $wpf.Context.Controls.AdHocFollowUpToggle.RaiseEvent($trayClickEv)
    if ($wpf.Context.FollowUpForAdHoc -ne $true) { throw 'Clicking Dopytaj pill did not enable FollowUpForAdHoc.' }
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $wpf.Context.Controls.AdHocInput.Text = 'Skroc te odpowiedz do dwoch zdan dla zarzadu'
    $trigBeforeFollowUp = $sessState.AcceptedTriggers
    & $wpf.SubmitAdHoc
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeFollowUp -and (& $wpf.IsShown) -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest -and $sessState.LastSourceLabel -match 'Follow-up' } 'card-adhoc-followup'
    if ($wpf.Context.FollowUpForAdHoc -ne $false) { throw 'FollowUpForAdHoc should reset after submitting follow-up.' }

    # Krok 1: Clipboard / selection assist with PrivacyGate preview, approval & window title context
    $fast.Checked = $false
    [System.Windows.Forms.Application]::DoEvents()
    $form.Tag['TestClipboardOverride'] = 'Klient wymaga uruchomienia SSO do 15 stycznia.'
    $form.Tag['TestWindowTitleOverride'] = 'Outlook - Re: Oferta Q1'
    try {
        Start-Sleep -Milliseconds 1350
        $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
        $trigBeforeClip = $sessState.AcceptedTriggers
        $wpfMain.Controls.BtnClipboardAssist.RaiseEvent($trayClickEv)
        Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeClip -and $approve.Enabled -and $preview.Text -match 'SSO do 15 stycznia' } 'clipboard-assist-preview'
        $approve.PerformClick()
        Wait-ForUi { (& $wpf.IsShown) -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest -and $sessState.LastSourceLabel -match 'Schowek systemowy' -and $sessState.LastSourceLabel -match 'Outlook - Re: Oferta Q1' } 'clipboard-assist-complete'
    } finally {
        $null = $form.Tag.Remove('TestClipboardOverride')
        $null = $form.Tag.Remove('TestWindowTitleOverride')
    }

    # Krok 2: Running Context (MemoryBar) toggle, silent 0-API refresh, RAM timeline viewer & reset
    $fast.Checked = $true
    [System.Windows.Forms.Application]::DoEvents()
    if ($null -eq $sessState.LastMemoryStats -or [int]$sessState.LastMemoryStats.utteranceCount -lt 1 -or $wpfMain.Controls.MemoryStatusText.Text -notmatch 'linii') {
        throw ('Expected active Running Context memory stats, got: ' + $wpfMain.Controls.MemoryStatusText.Text)
    }
    $wpfMain.Controls.BtnResetMemory.RaiseEvent($trayClickEv)
    Wait-ForUi { $null -ne $sessState.LastMemoryStats -and [int]$sessState.LastMemoryStats.utteranceCount -eq 0 -and $wpfMain.Controls.MemoryStatusText.Text -eq '0 wypowiedzi (RAM)' } 'memory-bar-reset'

    # Silent auto-buffer refresh populates RAM with 0 OpenAI calls
    $wpfMain.Controls.ToggleAutoMemory.IsChecked = $true
    [System.Windows.Forms.Application]::DoEvents()
    & $form.Tag.TestAutoMemoryTick
    Wait-ForUi { $null -ne $sessState.LastMemoryStats -and [int]$sessState.LastMemoryStats.utteranceCount -ge 1 } 'memory-silent-auto-refresh'
    $wpfMain.Controls.ToggleAutoMemory.IsChecked = $false
    [System.Windows.Forms.Application]::DoEvents()

    # Open RAM Timeline Viewer and delete 1 line
    $memWin = & $form.Tag.OpenMemoryTimeline
    Wait-ForUi { $null -ne $sessState.MemoryTimelineForm -and -not $sessState.MemoryTimelineForm.IsDisposed -and $sessState.MemoryTimelineForm.Controls.ListBox.Items.Count -ge 1 } 'memory-timeline-open'
    $beforeDelCnt = $sessState.MemoryTimelineForm.Controls.ListBox.Items.Count
    $sessState.MemoryTimelineForm.Controls.ListBox.SelectedIndex = 0
    $sessState.MemoryTimelineForm.Controls.DeleteBtn.RaiseEvent($trayClickEv)
    Wait-ForUi { $sessState.MemoryTimelineForm.Controls.ListBox.Items.Count -lt $beforeDelCnt } 'memory-timeline-delete-line'
    & $sessState.MemoryTimelineForm.Close
    [System.Windows.Forms.Application]::DoEvents()

    # Repopulate memory cleanly via fast hint, then run Krok 2 Wrap-Up window + in-place EN refinement
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $trigBeforeMem = $sessState.AcceptedTriggers
    & $form.Tag.TriggerAsk 'summarize'
    Wait-ForUi { $sessState.AcceptedTriggers -gt $trigBeforeMem -and (& $wpf.IsShown) -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest -and $null -ne $sessState.LastMemoryStats -and [int]$sessState.LastMemoryStats.utteranceCount -ge 1 } 'repopulate-memory-for-wrapup'

    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $wpfMain.Controls.BtnWrapUp.RaiseEvent($trayClickEv)
    Wait-ForUi { $null -ne $sessState.WrapUpForm -and -not $sessState.WrapUpForm.IsDisposed -and $sessState.WrapUpForm.Window.IsVisible -and $null -ne $sessState.LastWrapUpData } 'wrapup-window-open'
    $sessState.WrapUpForm.Controls.TabActionsBtn.RaiseEvent($trayClickEv)
    [System.Windows.Forms.Application]::DoEvents()
    if ($sessState.WrapUpForm.ActiveTab -cne 'actions') { throw 'WrapUpForm did not switch to Action Items tab.' }
    $sessState.WrapUpForm.Controls.TabEmailBtn.RaiseEvent($trayClickEv)
    [System.Windows.Forms.Application]::DoEvents()
    if ($sessState.WrapUpForm.ActiveTab -cne 'email') { throw 'WrapUpForm did not switch to Email tab.' }
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    $sessState.WrapUpForm.Controls.ModelCombo.SelectedIndex = 2
    $sessState.WrapUpForm.Controls.QuickEnBtn.RaiseEvent($trayClickEv)
    Wait-ForUi { -not $sessState.ActiveHint -and -not $sessState.DesktopRequest -and $sessState.WrapUpForm.Title -match 'Meeting Summary' } 'wrapup-inplace-en-refine'
    & $sessState.WrapUpForm.Close
    [System.Windows.Forms.Application]::DoEvents()

    # Budget pricing validity helper (isolated temp file only, never mutates repo file)
    $budgetTmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-budget-test-' + [guid]::NewGuid().ToString('N'))
    try {
        [void][IO.Directory]::CreateDirectory($budgetTmpDir)
        $tmpBudget = Join-Path $budgetTmpDir 'temp-budget.json'
        Copy-Item -LiteralPath (Join-Path $root 'config\acceptance-budget-2026-11-24.json') -Destination $tmpBudget -Force
        $updBudget = Update-FfBudgetPricingValidity -Path $tmpBudget -ValidDays 29 -ReferenceUtc ([DateTime]::new(2026, 12, 4, 12, 0, 0, [DateTimeKind]::Utc))
        if ($updBudget.UpdatedAt -cne '2026-12-04' -or $updBudget.ValidUntil -cne '2027-01-02') {
            throw ('Unexpected renewed budget validity dates: ' + $updBudget.UpdatedAt + ' -> ' + $updBudget.ValidUntil)
        }
        $bakBudgets = @(Get-ChildItem -LiteralPath $budgetTmpDir -Filter 'budget-pricing-*.bak' -File)
        if ($bakBudgets.Count -lt 1) { throw 'Update-FfBudgetPricingValidity did not create .bak backup.' }
    } finally {
        if (Test-Path -LiteralPath $budgetTmpDir) {
            Remove-Item -LiteralPath $budgetTmpDir -Recurse -Force
        }
    }

    $trayTop = @($sessState.TrayMenu.Items | Where-Object { $_ -is [System.Windows.Forms.ToolStripMenuItem] })
    if ($trayTop.Count -gt 8) { throw ('TrayMenu top level should stay short (<= 8 items), got ' + $trayTop.Count) }
    $trayTexts = @($trayTop | ForEach-Object { [string]$_.Text; foreach ($sub in $_.DropDownItems) { [string]$sub.Text } })
    if (-not ($trayTexts | Where-Object { $_ -like 'Ze schowka*' }) -or -not ($trayTexts | Where-Object { $_ -like 'Podsumuj spotkanie*' })) {
        throw 'TrayMenu is missing Krok 1 / Krok 2 items.'
    }

    & $form.Tag.SimulateSessionLock
    Wait-ForUi { $sessState.AnswerHistory.Count -eq 0 -and $sessState.HistoryIndex -eq -1 -and $wpf.Context.Controls.HistoryNavPanel.Visibility -eq [System.Windows.Visibility]::Collapsed -and $wpf.Context.UseNotionForAdHoc -eq $false -and $sessState.LastAdHocUseNotion -eq $false -and $null -eq $sessState.LastWrapUpData -and ($null -eq $sessState.LastMemoryStats -or [int]$sessState.LastMemoryStats.utteranceCount -eq 0) -and $sessState.AutoMemoryEnabled -eq $false } 'lock-wipes-ram-history'
    if (-not $sessState.SessionLocked -or -not $sessState.ResumeOnUnlock) {
        throw 'SimulateSessionLock must set SessionLocked and ResumeOnUnlock flags while active.'
    }
    $sessState.LastHeartbeatUtc = [DateTime]::UtcNow.AddSeconds(-30)
    & $form.Tag.SimulateSessionUnlock
    if ($sessState.SessionLocked) { throw 'SimulateSessionUnlock must clear SessionLocked.' }
    if (([DateTime]::UtcNow - $sessState.LastHeartbeatUtc).TotalSeconds -ge 5) {
        throw 'SimulateSessionUnlock must refresh LastHeartbeatUtc to avoid false wake watchdog stop.'
    }
    if ($sessState.AnswerHistory.Count -ne 0 -or $sessState.AutoMemoryEnabled -or $sessState.AutoQuestionsEnabled -or $sessState.EmotionOptInConsented -or $sessState.LastAnswer) {
        throw 'SimulateSessionUnlock must preserve FF-087 lock wipe guarantees.'
    }

    'PASS: Desktop WPF Fireflies main window, preview/slice, fast mode, rerun pill, DPI layout, WPF card, G09 copy guard, FF-087 lock wipe, FF-061 ConversationState, FF-021 debounce, FF-029 DPAPI, FF-038 edit, tray minimize/restore, preview auto-restore, readiness diodes/fix actions, card ad-hoc prompt, card +Notion ambiguous picker, action hotkeys Q/K/R/P/F/V, RAM history nav, rich Markdown formatting, FF-056 Emotion, Krok 1 Follow-up + Clipboard Assist + Window Context, and Krok 2 Running Context Timeline + Silent Auto-Buffer + WrapUp Refine + Budget Renew verified.'
} finally {
    $form.Close(); $form.Dispose()
    $env:FF_TEST_DEMO_MEETING = $priorDemoMeeting
    try {
        if ($savedClipboardHadText) {
            [Windows.Forms.Clipboard]::SetText($savedClipboardText)
        }
    } catch {}
    if ($isolatedGuiAppData) {
        $env:LOCALAPPDATA = $origLocalAppData
        try { if (Test-Path -LiteralPath $isolatedGuiAppData) { Remove-Item -LiteralPath $isolatedGuiAppData -Recurse -Force -ErrorAction SilentlyContinue } } catch {}
    }
}
