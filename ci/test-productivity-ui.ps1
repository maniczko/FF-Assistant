#requires -Version 5.1
# Offline PowerShell 5.1 WPF GUI & Desktop Demo contract test for FF-179 & FF-188..194 (ASCII-only).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework
$root = Split-Path -Parent $PSScriptRoot
# FF-119: an isolated (missing) profile file gives the defaults and never touches the user's settings.
$env:FF_SUGGESTION_PROFILE_FILE = Join-Path ([IO.Path]::GetTempPath()) ('ff-suggestion-profile-' + [guid]::NewGuid().ToString('N') + '.json')
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')

$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(900, 640)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$form.Controls.AddRange(@($status, $preview))

function Wait-UiState([scriptblock]$Condition, [string]$Step, [int]$Seconds = 10) {
    $until = [datetime]::UtcNow.AddSeconds($Seconds)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 40
    } while ([datetime]::UtcNow -lt $until)
    throw ('Productivity WPF test timeout at: ' + $Step)
}

try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $wpfMain = $form.Tag.WpfMainHost.Root
    $menu = $wpfMain.FindName('BtnSuggestions').ContextMenu

    # Verify default-off EN coach checkbox state in ContextMenu
    $enItem = @($menu.Items | Where-Object { $_ -is [System.Windows.Controls.MenuItem] -and ([string]$_.Header -like '*Wsparcie EN*') })[0]
    if ($null -eq $enItem) { throw 'Missing opt-in EN menu item in BtnSuggestions' }
    if ($enItem.IsChecked -ne $false) { throw 'Live EN coaching must be OFF by default in BtnSuggestions ContextMenu' }

    $negItem = @($menu.Items | Where-Object { $_ -is [System.Windows.Controls.MenuItem] -and ([string]$_.Header -like '*Negocjacje*') })[0]
    if ($null -eq $negItem -or $negItem.IsChecked -ne $true) { throw 'Missing enabled Negotiation category in BtnSuggestions ContextMenu' }

    # Start Desktop Demo worker and open Productivity + Knowledge windows
    $start = $form.Controls.Find('FfLiveStartButton', $true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton', $true)[0]
    $start.PerformClick()
    Wait-UiState { $hint.Enabled } 'desktop demo start'

    $form.Add_FormClosed({ })
    $openBriefTest = $form.Tag.WpfMainHost.Root.FindName('BtnKnowledge')
    if ($null -eq $openBriefTest) { throw 'Missing BtnKnowledge in WPF main host' }
    $topProdBtn = $wpfMain.FindName('BtnProductivity')
    if ($null -eq $topProdBtn -or $topProdBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Top-level BtnProductivity must be visible in Desktop main surface'
    }
    $topCoachBtn = $wpfMain.FindName('BtnCoach')
    if ($null -eq $topCoachBtn -or $topCoachBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Top-level BtnCoach must be visible in Desktop main surface'
    }
    $wpfMain.UpdateLayout()
    $footerBar = $wpfMain.FindName('FooterStatusText')
    $ptFooter = $footerBar.TranslatePoint([System.Windows.Point]::new(0, $footerBar.ActualHeight), $wpfMain)
    if ($ptFooter.Y -gt ($wpfMain.ActualHeight + 2)) {
        throw ('FooterStatusText clipped off bottom: Y=' + $ptFooter.Y + ' Height=' + $wpfMain.ActualHeight)
    }

    # Trigger Productivity window from ContextMenu item
    $prodMenuItem = @($menu.Items | Where-Object { $_ -is [System.Windows.Controls.MenuItem] -and ([string]$_.Header -like '*Panel produktyw*') })[0]
    if ($null -eq $prodMenuItem) { throw 'Missing Panel produktywnosci menu item' }
    try {
        $prodMenuItem.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.MenuItem]::ClickEvent))
    } catch {
        throw ('Menu click error: ' + $_.Exception.GetBaseException().Message + ' | Status=' + $status.Text)
    }
    try {
        Wait-UiState { ($status.Text -like '*Produktywn*') -or ($status.Text -like '*analiza offline*') } 'productivity.ready arrival' 12
    } catch {
        throw ($_.Exception.Message + ' | Status=' + $status.Text + ' | ProdForm=' + ($null -ne $form.Tag.GetSessionState) + ' | HasOpenProd=' + ($form.Tag.ContainsKey('OpenProductivityWindow')))
    }

    # Direct unit smoke of New-FfWpfProductivityWindow tabs & NotionWrite gate
    [void](Import-FfWpfDialogsModule)
    $saveCalled = $false
    $pw = New-FfWpfProductivityWindow -Client 'Acme' -MeetingTitle 'QA Demo' -OnSaveToNotion ({
        param($t, $doc, $cl)
        $script:saveCalled = $true
    })
    $mockPayload = [pscustomobject]@{
        client = 'Acme'
        meetingTitle = 'QA Demo'
        commitmentsView = [pscustomobject]@{
            items = @([pscustomobject]@{ id = 'c1'; direction = 'mine'; task = 'Wyslac specyfikacje'; owner = 'Iwo'; deadline = '2026-12-12'; status = 'open' })
            pendingDeadlineChanges = @()
        }
        risks = [pscustomobject]@{
            items = @([pscustomobject]@{ category = 'scope_creep'; kind = 'potential_risk'; crCandidate = $true; evidence = 'Poza zakresem'; question = 'CR?' })
        }
        followUp = [pscustomobject]@{
            emailDraft = [pscustomobject]@{ subject = 'Follow-up'; body = 'Szkic testowy' }
            notionUpdates = @([pscustomobject]@{ id = 'u1'; section = 'Decyzje'; after = '## Decyzje'; diffMarkdown = '+ ## Decyzje' })
        }
        english = [pscustomobject]@{ summaryPl = 'OK'; findings = @(); asrGlitches = @() }
        performance = [pscustomobject]@{ averageScore = 4.5; rubric = [pscustomobject]@{ goalClarity = [pscustomobject]@{ score = 5; note = 'Jasny cel' } } }
        closing = [pscustomobject]@{ markdown = '### Domkniecie' }
        projectReview = [pscustomobject]@{
            summary = 'Podsumowanie Service Managera (6 pol).'
            checklist = @(
                [pscustomobject]@{ name = 'Cel i zakres'; evidence = 'Potwierdzono zakres etapu 1' },
                [pscustomobject]@{ name = 'Ryzyka i blokery'; evidence = 'Opoznienie dostawcy sieciowego' },
                [pscustomobject]@{ name = 'Wlasciciele zadan'; evidence = 'Marek odpowiada za API' },
                [pscustomobject]@{ name = 'Terminy i kamienie'; evidence = '' },
                [pscustomobject]@{ name = 'Kryteria odbioru'; evidence = 'SLA 99.9% i testy CI' },
                [pscustomobject]@{ name = 'Kolejne kroki'; evidence = '' }
            )
        }
    }
    & $pw.UpdateAnalysis $mockPayload
    foreach ($tabName in @('PrTabCommitBtn', 'PrTabRiskBtn', 'PrTabFollowBtn', 'PrTabCoachBtn', 'PrTabClosingBtn')) {
        $btn = $pw.Window.FindName($tabName)
        if ($null -eq $btn) { throw ('Missing Productivity tab button: ' + $tabName) }
        $btn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    }
    # FF-299: verify all 6 Service Manager checklist checkboxes render, respond to real WPF click, and persist across tab switches
    $closingPanel = $pw.Window.FindName('PrContentPanel')
    $smBoxes = @($closingPanel.Children | Where-Object { $_ -is [System.Windows.Controls.CheckBox] })
    if ($smBoxes.Count -ne 6) {
        throw ('FF-299 expected 6 Service Manager checkboxes in PrTabClosingBtn, got ' + $smBoxes.Count)
    }
    if ($smBoxes[0].IsChecked -ne $true -or $smBoxes[3].IsChecked -ne $false -or $smBoxes[5].IsChecked -ne $false) {
        throw 'FF-299 initial evidence-based CheckBox states mismatch'
    }
    # Real WPF Toggle via CheckBoxAutomationPeer: uncheck item 0 (manual override true->false) and check item 3 (false->true)
    $peer0 = [System.Windows.Automation.Peers.CheckBoxAutomationPeer]::new($smBoxes[0])
    $peer0.GetPattern([System.Windows.Automation.Peers.PatternInterface]::Toggle).Toggle()
    $peer3 = [System.Windows.Automation.Peers.CheckBoxAutomationPeer]::new($smBoxes[3])
    $peer3.GetPattern([System.Windows.Automation.Peers.PatternInterface]::Toggle).Toggle()
    if ($smBoxes[0].IsChecked -ne $false -or $smBoxes[3].IsChecked -ne $true) {
        throw 'FF-299 manual CheckBox click toggle did not update IsChecked'
    }
    # Switch away across two other tabs and return to Closing -> manual overrides must survive
    $pw.Window.FindName('PrTabCommitBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $pw.Window.FindName('PrTabFollowBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $pw.Window.FindName('PrTabClosingBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $smBoxesAfter = @($closingPanel.Children | Where-Object { $_ -is [System.Windows.Controls.CheckBox] })
    if ($smBoxesAfter.Count -ne 6 -or $smBoxesAfter[0].IsChecked -ne $false -or $smBoxesAfter[1].IsChecked -ne $true -or $smBoxesAfter[3].IsChecked -ne $true -or $smBoxesAfter[5].IsChecked -ne $false) {
        throw 'FF-299 manual Service Manager checklist corrections did not persist after tab switch'
    }
    $pw.Window.FindName('PrTabFollowBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $followPanel = $pw.Window.FindName('PrContentPanel')
    $diffChk = @($followPanel.Children | Where-Object { $_ -is [System.Windows.Controls.CheckBox] })[0]
    if ($null -eq $diffChk) { throw 'Missing Follow-up Notion diff checkbox' }
    $diffChk.IsChecked = $true
    $pw.Window.FindName('PrTabRiskBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $pw.Window.FindName('PrTabFollowBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    $diffChkAfter = @($followPanel.Children | Where-Object { $_ -is [System.Windows.Controls.CheckBox] })[0]
    if ($null -eq $diffChkAfter -or $diffChkAfter.IsChecked -ne $true) {
        throw 'Follow-up diff checkbox selection lost state across tab switch'
    }
    $pw.Window.FindName('PrSaveNotionBtn').RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    if (-not $script:saveCalled) { throw 'PrSaveNotionBtn did not invoke OnSaveToNotion' }
    & $pw.Close

    # Direct smoke of New-FfWpfKnowledgeWindow KnBriefBtn & UpdateBrief
    [void](Import-FfNotionKnowledgeModule)
    $briefClicked = $false
    $kw = New-FfWpfKnowledgeWindow -IsDemo $true -OnBuildBrief ({ param($cl, $q) $script:briefClicked = $true })
    $bBtn = $kw.Window.FindName('KnBriefBtn')
    if ($null -eq $bBtn) { throw 'Missing KnBriefBtn in NotionKnowledgeWindow' }
    $bBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    if (-not $script:briefClicked) { throw 'KnBriefBtn did not invoke OnBuildBrief' }
    & $kw.UpdateBrief ([pscustomobject]@{ resolvedClient = 'Acme'; sources = @([pscustomobject]@{ title = 'Note'; url = 'https://www.notion.so/n1' }); markdown = '# Brief' })
    & $kw.Close

    # Smoke New-FfWpfWrapUpWindow WuCoachBtn handoff callback
    $script:coachHandoffTitle = ''
    $wu = New-FfWpfWrapUpWindow -Title 'Spotkanie Test' -SummaryMarkdown '## Decyzja' -NotionClient 'Alfa' -OnSendToCoach ({ param($t, $c) $script:coachHandoffTitle = "$t|$c" })
    $wuCoachBtn = $wu.Controls.CoachBtn
    if ($null -eq $wuCoachBtn -or $wuCoachBtn.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Missing visible WuCoachBtn in WrapUpWindow when OnSendToCoach is provided'
    }
    $wuCoachBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Button]::ClickEvent))
    if ($script:coachHandoffTitle -cne 'Spotkanie Test|Alfa') {
        throw ('WuCoachBtn callback mismatch: ' + $script:coachHandoffTitle)
    }
    & $wu.Close

    Write-Output 'PASS: FF-179 Brief & FF-188..194 Productivity WPF controls, default-off EN live coach, and Desktop Demo IPC verified'
} finally {
    $form.Close()
    $form.Dispose()
}
