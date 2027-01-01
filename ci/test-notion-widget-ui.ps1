#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\apps\desktop-windows-test'
. (Join-Path $root 'Commands.ps1')
. (Join-Path $root 'WpfNotification.ps1')
. (Join-Path $PSScriptRoot '..\scripts\WpfDialogs.ps1')

function Invoke-Click($b) {
    $b.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}

$local = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) ('ff-notion-widget-test-' + [guid]::NewGuid().ToString('N'))

$submitted = [Collections.Generic.List[object]]::new()
$saved = [Collections.Generic.List[object]]::new()
$instantCalls = [Collections.Generic.List[string]]::new()
$titleQueries = [Collections.Generic.List[string]]::new()
$outlineCalls = [Collections.Generic.List[object]]::new()

$card = New-FfWpfNotification -Desktop `
    -OnSubmitAdHoc ({
        param([string]$q, [bool]$useNotion = $false, [bool]$followUp = $false, [bool]$notionOnly = $false)
        $submitted.Add([pscustomobject]@{ Query = $q; UseNotion = $useNotion; FollowUp = $followUp; NotionOnly = $notionOnly })
    }.GetNewClosure()) `
    -OnQuickSaveNotion ({
        param([string]$t, [string]$b)
        $saved.Add([pscustomobject]@{ Title = $t; Body = $b })
    }.GetNewClosure()) `
    -OnInstantLookup ({
        param([string]$q)
        $instantCalls.Add($q)
    }.GetNewClosure()) `
    -OnRequestTitles ({
        param([string]$prefix)
        $titleQueries.Add($prefix)
    }.GetNewClosure()) `
    -OnOpenNotionOutline ({
        param([string]$pid, [string]$t, [string]$u)
        $outlineCalls.Add([pscustomobject]@{ PageId = $pid; Title = $t; Url = $u })
    }.GetNewClosure())

try {
    $win = $card.Window
    $notionToggle = $win.FindName('AdHocNotionToggle')
    $notionOnlyToggle = $win.FindName('AdHocNotionOnlyToggle')
    $quickPills = $win.FindName('NotionQuickPills')
    $inputBox = $win.FindName('AdHocInputBox')
    $sendBtn = $win.FindName('AdHocSendBtn')
    $quickSaveBtn = $win.FindName('QuickSaveNotionBtn')
    $sourcesPanel = $win.FindName('NotionSourcesPanel')
    $sourcesBar = $win.FindName('NotionSourcesBar')

    if ($null -eq $notionToggle -or $null -eq $notionOnlyToggle -or $null -eq $quickPills -or $null -eq $quickSaveBtn) {
        throw 'Missing Notion widget controls'
    }
    if ($quickPills.Visibility -ne [Windows.Visibility]::Collapsed) {
        throw 'Quick pills should start collapsed before Notion mode is enabled'
    }
    if ($quickPills.Children.Count -ne 4) {
        throw ('Expected 4 Notion quick pills, got ' + $quickPills.Children.Count)
    }

    # 1. Enable + Notion -> quick pills appear; enable Tylko Notion -> submits notionOnly=$true
    & $card.SetState 'Odpowiedz' 'Ustalono budzet 120k PLN.' 'Notion (indeks niepelny)' $true $false $false 'adhoc' $true $true @(
        [pscustomobject]@{ title = 'Vastint Q1'; url = 'https://www.notion.so/p1'; meetingDate = '2026-12-20'; evidenceKind = 'decision'; snippet = 'Budzet 120k zatwierdzony.' },
        [pscustomobject]@{ title = 'Notatka bez daty'; url = 'https://www.notion.so/p2'; meetingDate = ''; evidenceKind = 'property_metadata'; snippet = '' }
    ) @(
        [pscustomobject]@{ summary = 'Rozbieznosc daty wdrozenia' }
    )

    Invoke-Click $notionOnlyToggle
    if ($quickPills.Visibility -ne [Windows.Visibility]::Visible) {
        throw 'Quick pills should be visible in Tylko Notion mode'
    }
    $inputBox.Text = 'Jakie ustalenia dla Vastint?'
    Invoke-Click $sendBtn
    if ($submitted.Count -ne 1 -or -not $submitted[0].UseNotion -or -not $submitted[0].NotionOnly -or $submitted[0].Query -ne 'Jakie ustalenia dla Vastint?') {
        throw 'Tylko Notion submit did not route with NotionOnly=$true'
    }

    # 2. Quick pill click dispatches Notion query
    Invoke-Click $quickPills.Children[0]
    if ($submitted.Count -ne 2 -or -not $submitted[1].UseNotion -or -not $submitted[1].NotionOnly -or $submitted[1].Query -notmatch 'ostatnim spotkaniu') {
        throw 'Quick pill click did not dispatch expected Notion query'
    }

    # 3. Error preserves last submitted question in AdHocInputBox
    $inputBox.Text = ''
    & $card.SetState 'Blad' 'Przekroczono limit czasu.' 'Notion' $false $false $false 'adhoc' $true $false @() @() 'retry_notion' 'Ponow'
    if ([string]::IsNullOrWhiteSpace($inputBox.Text)) {
        throw 'Error state did not restore LastSubmittedAdHoc into AdHocInputBox'
    }

    # 4. Enriched sources: Polish evidenceKind, brak daty, snippet, Konflikt, Indeks niepelny
    & $card.SetState 'Odpowiedz' 'Ustalono budzet 120k PLN.' 'Notion (indeks niepelny)' $true $false $false 'adhoc' $true $true @(
        [pscustomobject]@{ title = 'Vastint Q1'; url = 'https://www.notion.so/p1'; meetingDate = '2026-12-20'; evidenceKind = 'decision'; snippet = 'Budzet 120k zatwierdzony.' },
        [pscustomobject]@{ title = 'Notatka bez daty'; url = 'https://www.notion.so/p2'; meetingDate = ''; evidenceKind = 'property_metadata'; snippet = '' }
    ) @(
        [pscustomobject]@{ summary = 'Rozbieznosc daty wdrozenia' }
    )
    if ($sourcesBar.Visibility -ne [Windows.Visibility]::Visible) {
        throw 'NotionSourcesBar should be visible'
    }
    $chip1Tip = [string]$sourcesPanel.Children[0].ToolTip
    $chip2Tip = [string]$sourcesPanel.Children[1].ToolTip
    if ($chip1Tip -notmatch '2026-12-20' -or $chip1Tip -notmatch 'Decyzja' -or $chip1Tip -notmatch 'Budzet 120k') {
        throw ('Unexpected chip1 tooltip: ' + $chip1Tip)
    }
    if ($chip2Tip -notmatch 'brak daty' -or $chip2Tip -notmatch ('W' + [char]0x0142 + 'a' + [char]0x015B + 'ciwo' + [char]0x015B + [char]0x0107)) {
        throw ('Unexpected chip2 tooltip: ' + $chip2Tip)
    }
    $badgeTexts = @($sourcesPanel.Children | Where-Object { $_ -is [Windows.Controls.Border] } | ForEach-Object { [string]$_.Child.Text })
    if (-not ($badgeTexts -contains 'Konflikt (1)')) {
        throw 'Missing Konflikt (1) badge'
    }
    if (-not ($badgeTexts -contains ('Indeks niepe' + [char]0x0142 + 'ny'))) {
        throw 'Missing Indeks niepelny badge'
    }

    # 5. + Zapisz quick save triggers preview callback (Zero Auto-Write)
    if ($quickSaveBtn.Visibility -ne [Windows.Visibility]::Visible -or -not $quickSaveBtn.IsEnabled) {
        throw 'QuickSaveNotionBtn should be visible and enabled on ready answer'
    }
    Invoke-Click $quickSaveBtn
    if ($saved.Count -ne 1 -or $saved[0].Title -ne 'Odpowiedz' -or $saved[0].Body -notmatch '120k PLN') {
        throw 'QuickSaveNotionBtn callback payload mismatch'
    }

    # 6. Turning off + Notion hides quick pills and clears Tylko Notion
    Invoke-Click $notionToggle
    if ($quickPills.Visibility -ne [Windows.Visibility]::Collapsed) {
        throw 'Turning off + Notion should hide quick pills'
    }

    # 7. N-DOC-06: Ctrl+Alt+N default shortcut + SetAdHocNotionOnly
    $defSc = Get-DefaultFirefliesActionShortcuts
    if ([string]$defSc.notionOnlyFocus -cne 'Ctrl+Alt+N') {
        throw ('Expected default notionOnlyFocus Ctrl+Alt+N, got ' + $defSc.notionOnlyFocus)
    }
    & $card.SetAdHocNotionOnly $true
    $instantBtn = $win.FindName('AdHocInstantBtn')
    if ($instantBtn.Visibility -ne [Windows.Visibility]::Visible) {
        throw 'AdHocInstantBtn should be visible in Tylko Notion mode'
    }

    # 8. N-DOC-02: @autocomplete triggers OnRequestTitles and shows NotionAutoCompleteBar
    $acBar = $win.FindName('NotionAutoCompleteBar')
    $acList = $win.FindName('NotionAutoCompleteList')
    $inputBox.Text = '@spec'
    if ($titleQueries.Count -lt 1 -or $titleQueries[$titleQueries.Count - 1] -ne 'spec') {
        throw 'Typing @spec did not trigger OnRequestTitles'
    }
    & $card.SetNotionTitleSuggestions @(
        [pscustomobject]@{ title = 'Specyfikacja SLA'; meetingDate = '2026-12-18'; sourceRole = 'knowledge_base'; pinned = $true }
    )
    if ($acBar.Visibility -ne [Windows.Visibility]::Visible -or $acList.Items.Count -ne 1) {
        throw 'NotionAutoCompleteBar did not display suggestions'
    }

    # 9. N-DOC-03: Szybko button invokes OnInstantLookup ($0, no LLM)
    $inputBox.Text = '@"Specyfikacja SLA" #SLA'
    Invoke-Click $instantBtn
    if ($instantCalls.Count -ne 1 -or $instantCalls[0] -notmatch 'Specyfikacja SLA') {
        throw 'Szybko button did not invoke OnInstantLookup'
    }

    # 10. N-DOC-08: Pinned docs render pills and insert @"Title"
    & $card.SetNotionPinnedDocs @('Specyfikacja SLA')
    $pinnedPanel = $win.FindName('NotionPinnedPills')
    if ($pinnedPanel.Visibility -ne [Windows.Visibility]::Visible -or $pinnedPanel.Children.Count -ne 1) {
        throw 'NotionPinnedPills did not render pinned doc pill'
    }
    Invoke-Click $pinnedPanel.Children[0]
    if ($inputBox.Text -notmatch 'Specyfikacja SLA') {
        throw 'Clicking pinned doc pill did not insert @"Specyfikacja SLA"'
    }

    # 11. N-DOC-09: Source chip with pageId triggers OnOpenNotionOutline + Outline dialog renders sections
    & $card.SetState 'Odpowiedz' 'Tresci SLA.' 'Notion' $true $false $false 'adhoc' $true $true @(
        [pscustomobject]@{ pageId = '22222222-2222-4222-8222-222222222201'; title = 'Specyfikacja SLA'; url = 'https://www.notion.so/kb1'; meetingDate = '2026-12-18'; evidenceKind = 'note' }
    ) @()
    Invoke-Click $sourcesPanel.Children[0]
    if ($outlineCalls.Count -ne 1 -or $outlineCalls[0].PageId -ne '22222222-2222-4222-8222-222222222201') {
        throw 'Clicking N1 chip with pageId did not invoke OnOpenNotionOutline'
    }
    $dlg = Show-FfWpfNotionOutlineDialog -Title 'Specyfikacja SLA' -Url 'https://www.notion.so/kb1' -MeetingDate '2026-12-18' -Sections @(
        [pscustomobject]@{ headingPath = 'Wsparcie > Czasy reakcji'; text = 'P1: 15 minut' }
    ) -PassThru
    if ($dlg.OutlineList.Items.Count -ne 1 -or $dlg.SectionBodyBox.Text -notmatch '15 minut') {
        throw 'Outline dialog failed to render section list and body'
    }
    $dlg.Window.Close()

    'PASS: notion modes, 4 quick pills, input preservation, enriched sources, quick save, @autocomplete, instant lookup, Ctrl+Alt+N, pinned docs, outline'
} finally {
    $env:LOCALAPPDATA = $local
    & $card.Close
}
