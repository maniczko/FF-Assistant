#requires -Version 5.1
# V1.1 Notion Knowledge Engine Windows PowerShell 5.1 UI, DPAPI, Allowlist & Integration CI test (ASCII-only).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot

. (Join-Path $root 'scripts\ApiSecretStore.ps1')
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')
function Import-HostFromLauncherScope {
    . (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
}
Import-HostFromLauncherScope
if (-not (Import-FfNotionKnowledgeModule)) { throw 'Lazy Notion module loader failed after launcher scope ended.' }

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-notion-ps-test-' + [guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($tmpDir)

    # 1. DPAPI Notion token storage (CurrentUser isolated temp path)
    $tokPath = Join-Path $tmpDir 'notion-token.dpapi'
    $saved = Save-FfNotionApiToken -Token 'secret_test_notion_integration_token_123456' -SecretPath $tokPath
    if (-not $saved.Saved -or $saved.Source -cne 'dpapi' -or $saved.Masked.Contains('123456')) {
        throw 'DPAPI Notion token save/mask check failed'
    }
    $readBack = Read-FfNotionApiToken -SecretPath $tokPath
    if ($readBack -cne 'secret_test_notion_integration_token_123456') {
        throw 'DPAPI Notion token round-trip failed'
    }
    $st = Get-FfNotionApiTokenStatus -SecretPath $tokPath
    if (-not $st.HasKey -or $st.Source -cne 'dpapi') { throw 'DPAPI status failed' }
    if (-not (Remove-FfNotionApiToken -SecretPath $tokPath)) { throw 'DPAPI token cleanup failed' }

    # 2. Safe Notion URL allowlist & config serialization
    if (-not (Test-FfSafeNotionUrl 'https://app.notion.com/p/416e1de1f67a8003bce0ff431967e1d3')) { throw 'Valid app.notion.com URL rejected' }
    if (Test-FfSafeNotionUrl 'http://notion.so/insecure') { throw 'HTTP Notion URL accepted' }
    if (Test-FfSafeNotionUrl 'javascript:alert(1)') { throw 'Unsafe scheme accepted' }
    $srcCfgPath = Join-Path $tmpDir 'notion-sources.json'
    $missingCfg = Read-FfNotionSourcesFile -Path $srcCfgPath
    if ($missingCfg.accessScope -cne 'allowlist') { throw 'Missing config must default to allowlist accessScope' }
    [IO.File]::WriteAllText($srcCfgPath, '{invalid', [Text.UTF8Encoding]::new($false))
    $invalidCfg = Read-FfNotionSourcesFile -Path $srcCfgPath
    if ($invalidCfg.accessScope -cne 'allowlist') { throw 'Invalid config must not widen accessScope' }
    Save-FfNotionSourcesFile -Path $srcCfgPath -Sources @()
    if ((Read-FfNotionSourcesFile -Path $srcCfgPath).accessScope -cne 'allowlist') { throw 'Default save must not widen accessScope' }
    Save-FfNotionSourcesFile -Path $srcCfgPath -AccessScope 'workspace' -Sources @()
    $wsCfg = Read-FfNotionSourcesFile -Path $srcCfgPath
    if ($wsCfg.accessScope -cne 'workspace' -or $wsCfg.sources.Count -ne 0) { throw 'Workspace scope save/read round-trip failed' }
    Save-FfNotionSourcesFile -Path $srcCfgPath -Sources @(
        [pscustomobject]@{ id = 'https://www.notion.so/416e1de1f67a8003bce0ff431967e1d3'; kind = 'page'; label = 'Fireflies'; clientHint = 'Klient Alfa'; projectHint = ''; enabled = $true }
    ) -Mapping @{ client = 'Konto|Klient'; project = 'Obszar'; date = 'Termin' }
    Save-FfNotionWriteTarget -Path $srcCfgPath -WriteTarget ([pscustomobject]@{ id = 'https://www.notion.so/55555555555545558555555555555501'; kind = 'database'; label = 'Baza Spotkan' })
    $loadedCfg = Read-FfNotionSourcesFile -Path $srcCfgPath
    if ($loadedCfg.accessScope -cne 'allowlist' -or $loadedCfg.sources.Count -ne 1 -or $loadedCfg.sources[0].id -cne '416e1de1-f67a-8003-bce0-ff431967e1d3' -or $loadedCfg.mapping.client -cne 'Konto|Klient' -or $null -eq $loadedCfg.writeTarget -or $loadedCfg.writeTarget.id -cne '55555555-5555-4555-8555-555555555501' -or $loadedCfg.writeTarget.kind -cne 'database') {
        throw 'Notion allowlist config, mapping, or writeTarget round-trip failed'
    }

    # 3. WPF Wiedza window rendering (status, workspace/allowlist radio toggle, discover picker, schema fields, conflict banner, AskAi)
    $script:askedAiQuery = ''
    $knWin = New-FfWpfKnowledgeWindow -SourcesConfigPath $srcCfgPath -IsDemo $true -OnOpenUrl { param($u) $null = $u } -OnAskAiNotion { param($q) $script:askedAiQuery = $q }
    try {
        if ($knWin.Controls.ScopeAllowlistRadio.IsChecked -ne $true) { throw 'Allowlist radio expected checked for non-empty allowlist config' }
        $knWin.Controls.ScopeWorkspaceRadio.IsChecked = $true
        if ($knWin.Controls.SourcesList.IsEnabled -ne $false) { throw 'Sources list must disable when workspace scope active' }
        & $knWin.UpdateDiscoveredSources ([pscustomobject]@{
            ok = $true
            items = @(
                [pscustomobject]@{ id = '55555555-5555-4555-8555-555555555501'; kind = 'database'; title = 'CRM Klienci' }
            )
        })
        if ($knWin.Controls.DiscoveredPanel.Visibility -ne [System.Windows.Visibility]::Visible -or $knWin.Controls.DiscoveredWrap.Children.Count -ne 1) {
            throw 'Discovered sources picker failed to render'
        }
        $knWin.Controls.DiscoveredWrap.Children[0].RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($knWin.AccessScope -cne 'allowlist' -or $knWin.Sources.Count -ne 2) {
            throw 'Clicking discovered source should switch back to allowlist and append source'
        }
        $knWin.Controls.MapClientBox.Text = ''
        & $knWin.UpdateConnectionTest ([pscustomobject]@{
            ok = $true;
            previews = @(
                [pscustomobject]@{ id = '416e1de1-f67a-8003-bce0-ff431967e1d3'; label = 'CRM'; accessible = $true; kindMismatch = $true; detectedKind = 'database'; schemaFields = @('Name','Konto','SLA'); suggestedMapping = [pscustomobject]@{ client = 'Konto'; project = 'Projekt'; date = 'Termin' } },
                [pscustomobject]@{ id = '99999999-9999-4999-8999-999999999901'; label = 'Brak'; accessible = $false; errorCode = 'notion_not_found' }
            )
        })
        if ($knWin.Controls.SchemaHintText.Text -notmatch 'Konto, SLA') { throw 'Detected schemaFields were not surfaced in SchemaHintText' }
        if ([string]$knWin.Sources[0].kind -cne 'database') { throw 'kindMismatch from UpdateConnectionTest should update source kind in UI' }
        if ($knWin.Controls.FooterMsg.Text -notmatch 'notion_not_found') { throw 'Inaccessible preview errorCode was not surfaced in FooterMsg' }
        if ($knWin.Controls.MapClientBox.Text -cne 'Konto') { throw 'suggestedMapping failed to prefill empty MapClientBox' }
        if ($knWin.Controls.MapProjectBox.Text -cne 'Obszar') { throw 'suggestedMapping must not overwrite explicit MapProjectBox' }
        $knNewId = $knWin.Window.FindName('KnNewSrcIdBox')
        $knNewKind = $knWin.Window.FindName('KnNewSrcKindBox')
        $knNewId.Text = 'https://www.notion.so/workspace/CRM-416e1de1f67a8003bce0ff431967e1d3?v=1234567890abcdef1234567890abcdef'
        if ([string]$knNewKind.SelectedItem -cne 'database') { throw 'Database ?v= URL should auto-select database kind' }
        $manyItems = 1..32 | ForEach-Object { [pscustomobject]@{ id = ('55555555-5555-4555-8555-5555555555' + $_.ToString('00')); kind = 'page'; title = ('Page ' + $_) } }
        & $knWin.UpdateDiscoveredSources ([pscustomobject]@{ ok = $true; items = $manyItems })
        if ($knWin.Controls.FooterMsg.Text -notmatch '32' -or $knWin.Controls.FooterMsg.Text -notmatch '30') { throw 'Discovered sources >30 overflow indicator missing' }
        $knWin.Controls.SearchBox.Text = 'Jakie SLA?'
        $knWin.Controls.AskAiBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($script:askedAiQuery -cne 'Jakie SLA?') { throw 'AskAiBtn callback did not forward query' }
        & $knWin.UpdateConnectionTest ([pscustomobject]@{ ok = $true; accessScope = 'workspace'; accessibleCount = 0; pagesDetected = 0; databasesDetected = 0 })
        if ($knWin.Controls.FooterMsg.Text -notmatch 'Connections') { throw 'Workspace 0-pages warning must explain Notion Connections' }
        & $knWin.UpdateConnectionTest ([pscustomobject]@{ ok = $true; accessScope = 'workspace'; accessibleCount = 15; pagesDetected = 12; databasesDetected = 3 })
        if ($knWin.Controls.FooterMsg.Text -notmatch '12 stron') { throw 'Workspace OK testConnection summary missing page count' }
        & $knWin.UpdateStatus ([pscustomobject]@{ state='synced'; accessScope='workspace'; noteCount=3; chunkCount=7; clients=@(); indexComplete=$false; lastSyncIncomplete=$true; truncatedPages=1; truncatedBlocks=2; errorCode='notion_rate_limited' })
        if ($knWin.Controls.IndexStatus.Text -notmatch ('indeks niepe' + [char]0x0142 + 'ny') -or $knWin.Controls.IndexStatus.Text -notmatch ('ostatnia synchronizacja niepe' + [char]0x0142 + 'na') -or $knWin.Controls.IndexStatus.Text -notmatch 'ograniczy') { throw 'Incomplete or rate-limit status not visible' }
        & $knWin.UpdateStatus ([pscustomobject]@{ state = 'synced'; accessScope = 'workspace'; noteCount = 3; chunkCount = 7; lastSyncedAt = '2026-11-28T07:00:00Z'; clients = @('Klient Alfa','Klient Beta'); pinnedClient = 'Klient Alfa'; errorCode = $null })
        $ixText = [string]$knWin.Controls.IndexStatus.Text
if ($ixText -notmatch 'Notatki: 3' -or $ixText -notmatch 'Stan: zsynchronizowano' -or $ixText -match 'T07:00:00Z' -or $ixText -notmatch 'Ostatnia synchronizacja: ') { throw ('Knowledge status render failed: ' + $ixText) }
        & $knWin.UpdateResults ([pscustomobject]@{
            ok = $true; indexVersion = 2; retrievalMs = 1.8;
            conflicts = @([pscustomobject]@{ reason = 'date_changed'; newer = @{ title = 'Nowsza'; meetingDate = '2026-11-26' }; older = @{ title = 'Starsza'; meetingDate = '2026-11-20' } });
            items = @([pscustomobject]@{ title = 'Wdrozenie CPA'; url = 'https://www.notion.so/11111111111141118111111111111101'; meetingDate = '2026-11-26'; client = 'Klient Alfa'; project = 'CPA'; evidenceKind = 'decision'; heading = 'Overview'; excerpt = 'Decyzja testowa.' })
        })
        if ($knWin.Controls.ResultsStack.Children.Count -ne 1 -or $knWin.Controls.ConflictBanner.Visibility -ne [System.Windows.Visibility]::Visible) {
            throw 'Knowledge results/conflict banner failed'
        }
    } finally {
        & $knWin.Close
    }

    # 4. Notification card Notion citation strip & Full Result sources panel
    $notice = New-FfWpfNotification -Desktop -AutoHideSeconds 10
    try {
        & $notice.SetState 'Test Notion' 'Odpowiedz testowa' 'Fireflies Desktop + Notion (1)' $true $false $false 'answer-short' $false $true @(
            [pscustomobject]@{ title = 'Spotkanie CPA'; url = 'https://www.notion.so/11111111111141118111111111111101'; meetingDate = '2026-11-26'; evidenceKind = 'decision' }
        ) @(
            [pscustomobject]@{ reason = 'date_changed'; newer = @{ title = 'A' }; older = @{ title = 'B' } }
        )
        if ($notice.Context.Controls.NotionSourcesPanel.Visibility -ne [System.Windows.Visibility]::Visible -or $notice.Context.Controls.NotionSourcesPanel.Children.Count -lt 2) {
            throw 'WPF Notification Notion source strip did not render'
        }
    } finally {
        & $notice.Close
    }

    $saveClick = [ref]$false
    $fullWin = New-FfWpfFullResultWindow -Title 'Wynik z Notion' -Source 'Desktop + Notion' -Markdown '- Punkt [N1]' -NotionClient 'Klient Alfa' -NotionSources @(
        [pscustomobject]@{ title = 'Spotkanie CPA'; url = 'https://www.notion.so/11111111111141118111111111111101'; meetingDate = '2026-11-26'; evidenceKind = 'decision' }
    ) -OnSaveNotion { param($d, $t, $c) $saveClick.Value = $true }
    try {
        if ($fullWin.Window.FindName('FullNotionBox').Visibility -ne [System.Windows.Visibility]::Visible) {
            throw 'FullResultWindow Notion source panel did not render'
        }
        if ($fullWin.Controls.SaveNotionBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
            throw 'FullResultWindow SaveNotionBtn should be visible when -OnSaveNotion is provided'
        }
        $fullWin.Controls.SaveNotionBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if (-not $saveClick.Value) { throw 'FullResultWindow SaveNotionBtn callback did not fire' }
    } finally {
        & $fullWin.Close
    }

    $script:wuSavedPayload = $null
    $script:wuRegenPayload = $null
    $script:wuOpenedUrl = ''
    $wuWin = New-FfWpfWrapUpWindow -Title 'Podsumowanie Krok 2' -SummaryMarkdown '- Decyzja A' -ActionItemsMarkdown '- [ ] Jan: Wyslac oferte' -EmailDraftMarkdown 'Czesc, wysylamy oferte.' -NotionClient 'Klient Alfa' -MemoryStats ([pscustomobject]@{ utteranceCount = 12 }) -OnSaveToNotion {
        param($nTitle, $nDoc, $nClient)
        $script:wuSavedPayload = [pscustomobject]@{ title = $nTitle; doc = $nDoc; client = $nClient }
    } -OnRegenerate {
        param($refInstr, $useNot, $modId)
        $script:wuRegenPayload = [pscustomobject]@{ instr = $refInstr; useNotion = $useNot; model = $modId }
    } -OnOpenNotionUrl {
        param($u)
        $script:wuOpenedUrl = [string]$u
    }
    try {
        if ($wuWin.Controls.SaveNotionBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
            throw 'WrapUpWindow SaveNotionBtn should be visible when -OnSaveToNotion is provided'
        }
        if ($wuWin.Controls.OpenNotionBtn.Visibility -ne [System.Windows.Visibility]::Collapsed) {
            throw 'WrapUpWindow OpenNotionBtn must stay hidden before saving to Notion'
        }
        $wuClick = [System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)
        $wuWin.Controls.TabActionsBtn.RaiseEvent($wuClick)
        if ($wuWin.ActiveTab -cne 'actions') { throw 'WrapUpWindow failed to switch to actions tab' }
        $wuWin.Controls.TabEmailBtn.RaiseEvent($wuClick)
        if ($wuWin.ActiveTab -cne 'email') { throw 'WrapUpWindow failed to switch to email tab' }
        $wuWin.Controls.NotionChk.IsChecked = $true
        $wuWin.Controls.ModelCombo.SelectedIndex = 2
        $wuWin.Controls.QuickEnBtn.RaiseEvent($wuClick)
        if ($null -eq $script:wuRegenPayload -or $script:wuRegenPayload.useNotion -ne $true -or $script:wuRegenPayload.model -cne 'gpt-5.4') {
            throw 'WrapUpWindow QuickEnBtn did not pass +Notion and gpt-5.4 model override to OnRegenerate'
        }
        & $wuWin.SetWrapUpData ([pscustomobject]@{
            title = 'Meeting Summary EN'
            summaryMarkdown = '- Decision A'
            actionItemsMarkdown = '- [ ] Jan: Send offer'
            emailDraftMarkdown = 'Subject: Summary'
            notionBodyMarkdown = '## Summary'
            notionClient = 'Klient Alfa'
            modelId = 'gpt-5.4'
            stats = [pscustomobject]@{ utteranceCount = 12 }
        })
        if ($wuWin.Title -cne 'Meeting Summary EN' -or -not $wuWin.Controls.RefineBtn.IsEnabled) {
            throw 'SetWrapUpData did not update WrapUpWindow in place or re-enable RefineBtn'
        }
        & $wuWin.SetNotionSavedStatus 'Zapisano OK' 'https://www.notion.so/11111111111141118111111111111101'
        if ($wuWin.Controls.OpenNotionBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
            throw 'SetNotionSavedStatus did not show OpenNotionBtn for safe HTTPS URL'
        }
        $wuWin.Controls.OpenNotionBtn.RaiseEvent($wuClick)
        if ($script:wuOpenedUrl -cne 'https://www.notion.so/11111111111141118111111111111101') {
            throw 'WrapUpWindow OpenNotionBtn did not forward saved Notion URL'
        }
        $wuWin.Controls.SaveNotionBtn.RaiseEvent($wuClick)
        if ($null -eq $script:wuSavedPayload -or $script:wuSavedPayload.title -cne 'Meeting Summary EN' -or $script:wuSavedPayload.doc -notmatch 'Action Items' -or $script:wuSavedPayload.client -cne 'Klient Alfa') {
            throw 'WrapUpWindow SaveNotionBtn did not forward updated title, document, and client'
        }
    } finally {
        & $wuWin.Close
    }

    $script:memDelIdx = -1
    $memWin = New-FfWpfMemoryTimelineWindow -Lines @(
        [pscustomobject]@{ index = 0; text = 'Anna: Ustalamy budzet 45k PLN.' },
        [pscustomobject]@{ index = 1; text = 'Piotr: Wysle draft do piatku.' }
    ) -Stats ([pscustomobject]@{ utteranceCount = 2; totalChars = 64; speakers = @('Anna', 'Piotr') }) -OnDeleteLine {
        param($idx)
        $script:memDelIdx = $idx
    }
    try {
        if ($memWin.Controls.ListBox.Items.Count -ne 2) { throw 'MemoryTimelineWindow did not populate 2 RAM lines' }
        $memWin.Controls.SearchBox.Text = 'Piotr'
        if ($memWin.Controls.ListBox.Items.Count -ne 1) { throw 'MemoryTimelineWindow SearchBox did not filter lines' }
        $memWin.Controls.ListBox.SelectedIndex = 0
        $memWin.Controls.DeleteBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($script:memDelIdx -ne 1) { throw ('MemoryTimelineWindow DeleteBtn expected index 1, got: ' + $script:memDelIdx) }
    } finally {
        & $memWin.Close
    }

    Write-Output 'PASS: V1.1 Notion Knowledge Engine DPAPI, allowlist, writeTarget, WPF Wiedza/WrapUp, and source citations verified'
} finally {
    if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force }
}
