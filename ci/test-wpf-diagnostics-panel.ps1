#requires -Version 5.1
# Automated -STA WPF UI verification for A-41 (10-probe diagnostics dialog),
# FF-309 (per-category suggestion quality table), and FF-307 (Stream Deck metadata).
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') {
    throw 'Run with powershell.exe -STA.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore

$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')

if (-not (Import-FfWpfDialogsModule)) {
    throw 'Failed to load scripts\WpfDialogs.ps1'
}

$sampleStats = [pscustomobject]@{
    type = 'desktop.stats'
    attempts = 12
    success = 11
    passive = 24
    p50 = 185
    p95 = 310
    helpful = 3
    unhelpful = 1
    gapMs = 240
    diagnosticSummary = 'Panel diagnostyczny (A-41) | Stan ogolny: OSTRZEZENIE'
    diagnosticPanel = [pscustomobject]@{
        overall = 'warn'
        counts = [pscustomobject]@{ ok = 8; warn = 1; error = 0; stale = 0; unknown = 1 }
        probes = @(
            [pscustomobject]@{ id = 'process'; label = 'Proces workera'; status = 'ok'; detailCode = 'ok'; ageMs = 2000 },
            [pscustomobject]@{ id = 'reader'; label = 'Czytnik transkrypcji'; status = 'ok'; detailCode = 'ok'; ageMs = 4000 },
            [pscustomobject]@{ id = 'ui'; label = 'Interfejs pulpitu'; status = 'ok'; detailCode = 'ok'; ageMs = 3000 },
            [pscustomobject]@{ id = 'api'; label = 'Usluga AI (API)'; status = 'ok'; detailCode = 'ok'; ageMs = 15000 },
            [pscustomobject]@{ id = 'notion'; label = 'Indeks Notion'; status = 'unknown'; detailCode = 'unknown'; ageMs = $null },
            [pscustomobject]@{ id = 'fireflies'; label = 'Fireflies Desktop'; status = 'ok'; detailCode = 'ok'; ageMs = 4000 },
            [pscustomobject]@{ id = 'audio'; label = 'Audio TTS'; status = 'ok'; detailCode = 'opt_in_off'; ageMs = 1000 },
            [pscustomobject]@{ id = 'budget'; label = 'Budzet i cennik'; status = 'ok'; detailCode = 'ok'; ageMs = 1000 },
            [pscustomobject]@{ id = 'hotkeys'; label = 'Skroty / USB-KVM'; status = 'warn'; detailCode = 'reregistered'; ageMs = 5000 },
            [pscustomobject]@{ id = 'storage'; label = 'Zapis lokalny i dziennik'; status = 'ok'; detailCode = 'ok'; ageMs = 1000 }
        )
    }
    suggestionQuality = [pscustomobject]@{
        containsConversationText = $false
        duplicateVotesBlocked = 2
        categories = @(
            [pscustomobject]@{ category = 'action'; shown = 3; rated = 2; helpful = 2; unhelpful = 0; unrated = 1; helpfulPctOfRated = 100.0; unhelpfulPctOfRated = 0.0; unratedPctOfShown = 33.3 },
            [pscustomobject]@{ category = 'risk'; shown = 2; rated = 2; helpful = 1; unhelpful = 1; unrated = 0; helpfulPctOfRated = 50.0; unhelpfulPctOfRated = 50.0; unratedPctOfShown = 0.0 },
            [pscustomobject]@{ category = 'question'; shown = 1; rated = 0; helpful = 0; unhelpful = 0; unrated = 1; helpfulPctOfRated = $null; unhelpfulPctOfRated = $null; unratedPctOfShown = 100.0 }
        )
        overall = [pscustomobject]@{ shown = 6; rated = 4; helpful = 3; unhelpful = 1; unrated = 2; helpfulPctOfRated = 75.0; unhelpfulPctOfRated = 25.0; unratedPctOfShown = 33.3 }
    }
    streamDeck = [pscustomobject]@{
        enabled = $true
        ready = $true
        origin = 'http://127.0.0.1:51999'
        header = 'X-FF-Suggestions'
        suggestionsState = 'active'
        hasOffer = $true
        offerCategory = 'risk'
        kvmReconnectCount = 2
    }
}

$script:copiedText = ''
$script:exportCalled = $false
$dlg = Show-FfWpfDiagnosticsDialog -StatsMessage $sampleStats `
    -LegacySummaryText 'Odczyty reczne Fireflies: 11/12' `
    -UiResourceLine 'UI i czytniki: 120 MB | Uchwyty: 420' `
    -MaxUiDelayMs 45 `
    -OnCopySummary ({ param($t) $script:copiedText = [string]$t }) `
    -OnExportReport ({ $script:exportCalled = $true }) `
    -PassThru

try {
    if ($null -eq $dlg -or $null -eq $dlg.Window) { throw 'Dialog failed to instantiate.' }
    if ($dlg.ProbeCount -ne 10) { throw ('Expected 10 A-41 probes, got ' + $dlg.ProbeCount) }
    if ($dlg.ProbesGrid.Children.Count -ne 10) { throw ('Expected 10 tiles in ProbesGrid, got ' + $dlg.ProbesGrid.Children.Count) }
    if ($dlg.OverallText.Text -notmatch '^OSTRZE') { throw ('Unexpected overall badge: ' + $dlg.OverallText.Text) }
    if ($dlg.QualityText.Text -notmatch 'action' -or $dlg.QualityText.Text -notmatch 'RAZEM') { throw 'Missing FF-309 category table rows.' }
    if ($dlg.QualityText.Text -notmatch '100\.0%' -or $dlg.QualityText.Text -notmatch '75\.0%') { throw 'Missing FF-309 percentage values.' }
    if ($dlg.QualityText.Text -match 'NaN') { throw 'FF-309 table rendered NaN on zero denominator.' }
    if ($dlg.StreamDeckText.Text -notmatch '127\.0\.0\.1:51999' -or $dlg.StreamDeckText.Text -notmatch 'X-FF-Suggestions' -or $dlg.StreamDeckText.Text -notmatch 'KVM/USB: 2') {
        throw ('Missing FF-307 Stream Deck fields: ' + $dlg.StreamDeckText.Text)
    }
    if ($dlg.DetailsText.Text -notmatch '120 MB' -or $dlg.DetailsText.Text -notmatch '45 ms') {
        throw 'Missing legacy session metrics in DetailsText.'
    }

    # Test Copy and Export buttons
    $dlg.CopyBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    $dlg.ExportBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    if ([string]::IsNullOrWhiteSpace($script:copiedText) -or $script:copiedText -notmatch 'FF-309' -or $script:copiedText -notmatch 'FF-307') {
        throw 'Copy summary button did not produce expected report.'
    }
    if (-not $script:exportCalled) { throw 'Export button did not invoke OnExportReport.' }
} finally {
    try { $dlg.Window.Close() } catch {}
}

# Verify clean fallback when Stream Deck is disabled (e.g. technical profile)
$offStats = [pscustomobject]@{
    diagnosticPanel = [pscustomobject]@{ overall = 'ok'; counts = [pscustomobject]@{ ok = 10; warn = 0; error = 0; stale = 0; unknown = 0 }; probes = @() }
    streamDeck = [pscustomobject]@{ enabled = $false; ready = $false }
}
$dlgOff = Show-FfWpfDiagnosticsDialog -StatsMessage $offStats -PassThru
try {
    if ($dlgOff.OverallText.Text -cne 'OK') { throw ('Expected OK badge, got ' + $dlgOff.OverallText.Text) }
    if ($dlgOff.StreamDeckText.Text -notmatch 'techniczny P0') { throw 'Expected disabled Stream Deck notice.' }
} finally {
    try { $dlgOff.Window.Close() } catch {}
}

Write-Output 'WPF_DIAGNOSTICS_PANEL_PASS: 10 probes (A-41), category quality table (FF-309), Stream Deck metadata (FF-307) verified.'
