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
    $hint.PerformClick()
    Wait-ForUi {$approve.Enabled} 'preview-2'
    $approve.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'approve-2'
    if ($preview.Text) { throw 'Review text was not cleared.' }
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

    if ($wpf.Context.Controls.SourceText.Text -notmatch '^Poprzedni odczyt [0-9]{2}:[0-9]{2}:[0-9]{2}') { throw 'Missing reused capture time.' }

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
    $approve.PerformClick()
    Wait-ForUi { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'approve-slice'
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

    if (-not ($form.Tag -and $form.Tag.SimulateSessionLock)) {
        throw 'FF-087 missing SimulateSessionLock hook on $form.Tag'
    }
    $preview.Text = 'Poufny tekst spotkania do wyczyszczenia przy blokadzie ekranu'
    $approve.Enabled = $true
    [Windows.Forms.Application]::DoEvents()
    & $form.Tag.SimulateSessionLock
    [Windows.Forms.Application]::DoEvents()
    $copyAfterLock = $wpf.Context.Controls.CopyBtn
    $fullAfterLock = $wpf.Context.Controls.FullBtn
    $wpfShown = [bool](& $wpf.IsShown)
    if ($preview.Text -ne '' -or $approve.Enabled -ne $false -or $copyAfterLock.IsEnabled -ne $false -or $fullAfterLock.IsEnabled -ne $false -or $wpfShown) {
        throw ('FF-087 SimulateSessionLock did not clear UI state cleanly: previewLen=' + $preview.Text.Length + ', approve=' + $approve.Enabled + ', copy=' + $copyAfterLock.IsEnabled + ', full=' + $fullAfterLock.IsEnabled + ', wpfShown=' + $wpfShown)
    }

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

    'PASS: Desktop WPF Fireflies main window, preview/slice, fast mode, rerun pill, DPI layout, WPF card, G09 copy guard, FF-087 lock wipe, FF-061 ConversationState, FF-021 debounce, FF-029 DPAPI, FF-038 edit, and FF-056 Emotion verified.'
} finally { $form.Close(); $form.Dispose() }
