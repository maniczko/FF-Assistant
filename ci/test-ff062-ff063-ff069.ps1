#requires -Version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff062-ff063-ff069.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'scripts\LocalHistoryStore.ps1')
. (Join-Path $repoRoot 'scripts\FirefliesDeltaReview.ps1')
. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')
Initialize-FfWpfRuntime
[void](Import-FfWpfDialogsModule)

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-history-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    # FF-062: off by default, encrypted CurrentUser DPAPI, retention expiration, wipe-on-clear
    $paths = Get-FfLocalHistoryPaths -BaseDir $tmpDir
    $defSet = Get-FfLocalHistorySettings -SettingsPath $paths.SettingsPath
    if ($defSet.Enabled) { throw 'FF-062: local history must be disabled by default.' }
    $skipSave = Add-FfLocalHistoryEntry -CommandId 'summarize' -Title 'Test' -AnswerText 'Poufna odpowiedz' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath
    if ($skipSave.Saved -or [IO.File]::Exists($paths.DataPath)) { throw 'FF-062: disabled history must not write disk.' }

    [void](Save-FfLocalHistorySettings -SettingsPath $paths.SettingsPath -DataPath $paths.DataPath -Enabled $true -RetentionDays 7)
    $now = [DateTime]::UtcNow
    [void](Add-FfLocalHistoryEntry -CommandId 'summarize' -Title 'Stary' -AnswerText 'Stary wpis testowy' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc ($now.AddDays(-10)))
    [void](Add-FfLocalHistoryEntry -CommandId 'summarize' -Title 'Biezacy' -AnswerText 'Aktualny poufny wpis testowy' -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc $now)
    $rawCipher = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($paths.DataPath))
    if ($rawCipher -match 'Aktualny poufny') { throw 'FF-062: plaintext leaked inside DPAPI file.' }
    $entries = @(Get-FfLocalHistoryEntries -DataPath $paths.DataPath -SettingsPath $paths.SettingsPath -NowUtc $now)
    if ($entries.Count -ne 1 -or $entries[0].Title -cne 'Biezacy') { throw "FF-062 retention filter failed, count=$($entries.Count)" }
    [void](Clear-FfLocalHistory -DataPath $paths.DataPath)
    if ([IO.File]::Exists($paths.DataPath)) { throw 'FF-062: Clear-FfLocalHistory did not remove history file.' }

    # FF-063: FirefliesDeltaReview fails closed on unverified/changed meeting and exposes read-only comparison window
    $unv = Get-FirefliesDeltaReview -CurrentText 'Nowy tekst' -MeetingId 'm1' -PreviousState $null -SourceVerified $false
    if ($unv.Status -cne 'SOURCE_UNVERIFIED' -or $unv.SendAllowed) { throw 'FF-063 must block unverified source.' }
    $prev = [pscustomobject]@{ MeetingId = 'm1'; Transcript = 'Pierwsza czesc.' }
    $newRev = Get-FirefliesDeltaReview -CurrentText "Pierwsza czesc.`nDruga czesc." -MeetingId 'm1' -PreviousState $prev -SourceVerified $true
    if ($newRev.Status -cne 'NEW_REQUIRES_REVIEW' -or $newRev.SendAllowed) { throw "FF-063 unexpected status: $($newRev.Status)" }
    $dlgRev = New-FirefliesDeltaReviewWindow -Review $newRev
    try {
        if (-not $dlgRev.Tag.Processed.IsReadOnly -or -not $dlgRev.Tag.Candidate.IsReadOnly) {
            throw 'FF-063 comparison boxes must be read-only.'
        }
    } finally { $dlgRev.Close() }

    # Only the matching successful request and confirmed recording may advance state.
    $pending = [pscustomobject]@{ OperationId = 'op1'; Text = 'zatwierdzony fragment' }
    $ready = [pscustomobject]@{ type = 'hint.ready'; operationId = 'op1'; approvedContextMatches = $true; meeting = [pscustomobject]@{ id = 'ff-12345678'; stability = 'confirmed_cloud_id' } }
    $committed = Resolve-FfApprovedDeltaState -Pending $pending -Hint $ready
    if ($committed.Transcript -cne $pending.Text -or $committed.MeetingId -cne 'ff-12345678') { throw 'FF-063: confirmed successful text was not committed.' }
    $different = Get-FirefliesDeltaReview -CurrentText 'nowe spotkanie' -MeetingId 'ff-abcdefgh' -PreviousState $committed -SourceVerified $true
    if ($different.Status -cne 'MEETING_CHANGED' -or $different.ProcessedText) { throw 'FF-063: prior meeting was exposed in a new meeting.' }
    $ready.operationId = 'other'
    if ($null -ne (Resolve-FfApprovedDeltaState -Pending $pending -Hint $ready)) { throw 'FF-063: another operation committed the preview.' }
    $ready.operationId = 'op1'; $ready.approvedContextMatches = $false
    if ($null -ne (Resolve-FfApprovedDeltaState -Pending $pending -Hint $ready)) { throw 'FF-063: mismatched processed text was committed.' }
    $ready.approvedContextMatches = $true; $ready.type = 'desktop.error'
    if ($null -ne (Resolve-FfApprovedDeltaState -Pending $pending -Hint $ready)) { throw 'FF-063: failed request committed the preview.' }
    $ready.type = 'hint.ready'
    $ready.approvedContextMatches = $true; $ready.meeting.stability = 'session_scoped'
    if ($null -ne (Resolve-FfApprovedDeltaState -Pending $pending -Hint $ready)) { throw 'FF-063: unverified meeting was committed.' }

    # FF-069 / FF-135: Quality Dashboard summary & WPF dialog period switcher
    $samples = @(
        [pscustomobject]@{ outcome = 'shown'; recorded_at_utc = $now.ToString('o'); capture_ms = 80; generation_ms = 390; card_paint_ms = 5.5; click_to_widget_ms = 500; app_working_set_mb = 75; worker_working_set_mb = 42 },
        [pscustomobject]@{ outcome = 'cancelled'; recorded_at_utc = $now.AddHours(-2).ToString('o'); capture_ms = 60 }
    )
    $qd = Show-FfWpfQualityDashboardDialog -Samples $samples -AcceptedTriggers 4 -SuppressedTriggers 1 -SpentUsd $null -PassThru
    try {
        if ($qd.Sub -and $false) {}
        if ($qd.StatsText.Text -notmatch 'Wyzwalacze przyjete: 4') { throw "FF-135 trigger counts missing: $($qd.StatsText.Text)" }
        if ($qd.LatencyText.Text -notmatch 'card_paint_ms') { throw 'FF-069/202 latency metric missing from dashboard.' }
        $qd.PeriodBox.SelectedIndex = 2 # Ostatnia godzina
        if ($qd.StatsText.Text -notmatch 'Pokazane: 1' -or $qd.StatsText.Text -notmatch 'Anulowane: 0') {
            throw "FF-069 period filter 'hour' did not filter samples: $($qd.StatsText.Text)"
        }
    } finally { $qd.Window.Close() }

    # A failed, missing or throwing history callback must not report deletion.
    foreach ($case in @('false', 'missing', 'throw', 'true')) {
        $clearCallback = switch ($case) {
            'false' { { return $false } }
            'throw' { { throw 'test failure' } }
            'true' { { return $true } }
            default { $null }
        }
        $dialog = Show-FfWpfQualityDashboardDialog -Samples @() -LocalHistoryEnabled $true -OnClearHistory $clearCallback -PassThru
        try {
            if ($dialog.HistoryInfo.Text -notmatch 'po uruchomieniu i co godzin') { throw 'FF-062: retention cleanup timing is missing.' }
            $dialog.ClearHistoryBtn.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Button]::ClickEvent)))
            if ($case -eq 'true') {
                if ($dialog.HistoryInfo.Text -notmatch '^Usuni') { throw 'FF-062: successful deletion was not reported.' }
            } elseif ($dialog.HistoryInfo.Text -notmatch '^Nie potwierdzono') {
                throw "FF-062: unconfirmed deletion reported as successful ($case)."
            }
        } finally { $dialog.Window.Close() }
    }

    Write-Output 'PASS: FF-062 DPAPI History + Retention, FF-063 Delta Review, and FF-069/135 Quality Dashboard verified.'
} finally {
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
