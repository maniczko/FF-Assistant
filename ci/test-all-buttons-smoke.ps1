#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Run with -STA.' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class FfButtonTestWin32 {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    public static List<IntPtr> GetVisibleWindowsForPid(uint targetPid) {
        var list = new List<IntPtr>();
        EnumWindows((h, lp) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == targetPid && IsWindowVisible(h)) list.Add(h);
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
'@

$origLocalAppData = $env:LOCALAPPDATA
$tmpTestAppData = ''
$tempRootPrefix = [IO.Path]::GetTempPath().TrimEnd('\')
if ([string]::IsNullOrWhiteSpace($origLocalAppData) -or (-not $origLocalAppData.StartsWith($tempRootPrefix, [StringComparison]::OrdinalIgnoreCase))) {
    $tmpTestAppData = Join-Path ([IO.Path]::GetTempPath()) ('ff-btns-smoke-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($tmpTestAppData)
    $env:LOCALAPPDATA = $tmpTestAppData
}

$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')

$script:launchedProcesses = [Collections.Generic.List[object]]::new()
function script:Start-Process {
    param(
        [Parameter(Position = 0)][string]$FilePath,
        $ArgumentList = $null,
        [string]$WindowStyle = '',
        [switch]$PassThru
    )
    $argsStr = if ($ArgumentList -is [array]) { $ArgumentList -join ' ' } else { [string]$ArgumentList }
    [void]$script:launchedProcesses.Add([pscustomobject]@{
        FilePath = $FilePath
        ArgumentList = $argsStr
    })
    if ($PassThru) {
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = 'cmd.exe'
        $psi.Arguments = '/c exit 0'
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $p = [Diagnostics.Process]::Start($psi)
        [void]$p.WaitForExit(3000)
        return $p
    }
}

function Log-Step([string]$Msg) {
    [Console]::Out.WriteLine($Msg)
    [Console]::Out.Flush()
}

function Invoke-WpfClick {
    param($Button, [string]$Label)
    Log-Step "[CLICK] $Label"
    if ($null -eq $Button) { throw "Missing WPF button: $Label" }
    if (-not $Button.IsEnabled) { throw "WPF button unexpectedly disabled: $Label" }
    $Button.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    [System.Windows.Forms.Application]::DoEvents()
}

function Pump-Ui([int]$Ms = 150) {
    $until = [DateTime]::UtcNow.AddMilliseconds($Ms)
    do {
        [System.Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 25
    } while ([DateTime]::UtcNow -lt $until)
}

function Wait-Until([scriptblock]$Cond, [string]$Step, [int]$TimeoutSec = 14) {
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
    do {
        [System.Windows.Forms.Application]::DoEvents()
        if (& $Cond) { return }
        Start-Sleep -Milliseconds 30
    } while ([DateTime]::UtcNow -lt $until)
    throw "Button smoke timeout [$Step]"
}

function Invoke-WithModalCloser {
    param(
        [scriptblock]$Trigger,
        [string[]]$TargetButtonNames = @('AdCancelBtn','KeyCloseBtn','BdCloseBtn','CbCancelBtn','NpCancelBtn'),
        [string[]]$PreClickButtonNames = @(),
        [string]$StepName = 'modal'
    )
    Write-Host "[STEP] Modal trigger: $StepName"
    $script:modalHandled = $false
    $script:preClicked = [Collections.Generic.HashSet[string]]::new()
    $modalTimer = New-Object System.Windows.Forms.Timer
    $modalTimer.Interval = 120
    $modalTimer.Add_Tick({
        if ($script:modalHandled) { $modalTimer.Stop(); return }
        foreach ($hwnd in [FfButtonTestWin32]::GetVisibleWindowsForPid([uint32]$PID)) {
            $src = [System.Windows.Interop.HwndSource]::FromHwnd($hwnd)
            if ($null -eq $src -or $null -eq $src.RootVisual) { continue }
            $fe = $src.RootVisual -as [System.Windows.FrameworkElement]
            if ($null -eq $fe) { continue }
            foreach ($pre in $PreClickButtonNames) {
                if ($script:preClicked.Contains($pre)) { continue }
                $pb = $fe.FindName($pre)
                if ($null -ne $pb -and $pb.IsEnabled) {
                    [void]$script:preClicked.Add($pre)
                    $pb.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
                }
            }
            foreach ($closeName in $TargetButtonNames) {
                $cb = $fe.FindName($closeName)
                if ($null -ne $cb) {
                    $script:modalHandled = $true
                    $modalTimer.Stop()
                    $cb.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
                    return
                }
            }
        }
    })
    $modalTimer.Start()
    try {
        & $Trigger
        Pump-Ui 150
        if (-not $script:modalHandled) { throw "Modal dialog did not expose expected close button [$StepName]" }
        Write-Host "[OK] Modal closed: $StepName"
    } finally {
        $modalTimer.Stop()
        $modalTimer.Dispose()
    }
}

function Find-WpfDescendantsByType {
    param($Root, [Type]$Type)
    $out = [Collections.Generic.List[object]]::new()
    if ($null -eq $Root) { return $out }
    $q = [Collections.Generic.Queue[object]]::new()
    $q.Enqueue($Root)
    while ($q.Count -gt 0) {
        $cur = $q.Dequeue()
        if ($cur -is $Type) { [void]$out.Add($cur) }
        if ($cur -is [System.Windows.DependencyObject]) {
            $cnt = [System.Windows.Media.VisualTreeHelper]::GetChildrenCount($cur)
            for ($i = 0; $i -lt $cnt; $i++) {
                $q.Enqueue([System.Windows.Media.VisualTreeHelper]::GetChild($cur, $i))
            }
        }
    }
    return $out
}

$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(1060, 690)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$preview.ReadOnly = $true
$preview.SetBounds(20, 130, 640, 250)
$form.Controls.AddRange(@($status, $preview))

$clickedReport = [Collections.Generic.List[string]]::new()

try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    Wait-Until { $null -ne $form.Tag.WpfMainHost } 'mount-wpf-main'

    $main = $form.Tag.WpfMainHost
    $ctrl = $main.Controls
    $wpf = $form.Tag.WpfNotification
    $sessState = & $form.Tag.GetSessionState
    $sessState.ShowLiveConfirmFn = { param($t,$m,$i,$y,$n) return $true }
    $fixActionsCalled = [Collections.Generic.List[string]]::new()

    # 1. Start Session via BtnSession
    Invoke-WpfClick $ctrl.BtnSession 'Main.BtnSession(Start)'
    [void]$clickedReport.Add('Main.BtnSession(Start)')
    Wait-Until { $sessState.Connected -and $ctrl.BtnHint.IsEnabled } 'connected'

    # 2. Click Command Pills on Main surface
    $pills = @($ctrl.CommandPills.Children)
    if ($pills.Count -lt 2) { throw 'Expected at least 2 command pills on main surface.' }
    for ($pi = 0; $pi -lt $pills.Count; $pi++) {
        Invoke-WpfClick $pills[$pi] ("Main.CommandPill[$pi]")
        [void]$clickedReport.Add("Main.CommandPill[$pi]")
    }
    Invoke-WpfClick $pills[0] 'Main.CommandPill[0]-restore'

    # 3. Preview flow: BtnHint -> BtnSlice -> BtnRestoreSlice -> BtnCancel -> BtnHint -> BtnApprove
    Invoke-WpfClick $ctrl.BtnHint 'Main.BtnHint'
    [void]$clickedReport.Add('Main.BtnHint')
    Wait-Until { $ctrl.BtnApprove.IsEnabled -and $ctrl.PreviewBox.Text } 'preview-loaded'
    $origPreview = $ctrl.PreviewBox.Text
    $ctrl.PreviewBox.Select(0, [Math]::Min(12, $origPreview.Length))
    Invoke-WpfClick $ctrl.BtnSlice 'Main.BtnSlice'
    [void]$clickedReport.Add('Main.BtnSlice')
    Invoke-WpfClick $ctrl.BtnRestoreSlice 'Main.BtnRestoreSlice'
    [void]$clickedReport.Add('Main.BtnRestoreSlice')
    Invoke-WpfClick $ctrl.BtnCancel 'Main.BtnCancel'
    [void]$clickedReport.Add('Main.BtnCancel')
    Wait-Until { $ctrl.BtnHint.IsEnabled -and -not $ctrl.BtnApprove.IsEnabled } 'preview-cancelled'

    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    Invoke-WpfClick $ctrl.BtnHint 'Main.BtnHint-2'
    Wait-Until { $ctrl.BtnApprove.IsEnabled } 'preview-2'
    Invoke-WpfClick $ctrl.BtnApprove 'Main.BtnApprove'
    [void]$clickedReport.Add('Main.BtnApprove')
    Wait-Until { (& $wpf.IsShown) -and $wpf.Context.Controls.CopyBtn.IsEnabled } 'answer-shown'

    # 4. ToggleFast on/off
    $ctrl.ToggleFast.IsChecked = $true
    Pump-Ui 60
    $ctrl.ToggleFast.IsChecked = $false
    Pump-Ui 60
    [void]$clickedReport.Add('Main.ToggleFast')

    # 5. Coach & Calendar top-level buttons (embedded inside FF Assistant WebView2, or fallback to Start-MeetingCalendar.ps1)
    $launchBeforeCoach = $script:launchedProcesses.Count
    Invoke-WpfClick $ctrl.BtnCoach 'Main.BtnCoach'
    [void]$clickedReport.Add('Main.BtnCoach')
    Pump-Ui 120
    $coachEmbeddedOk = ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.State.IsCoach)
    $coachFallbackOk = ($script:launchedProcesses.Count -gt $launchBeforeCoach -and $script:launchedProcesses[$script:launchedProcesses.Count - 1].ArgumentList -match 'Start-MeetingCalendar\.ps1.*-Coach')
    if (-not $coachEmbeddedOk -and -not $coachFallbackOk) {
        throw 'Main.BtnCoach did not open embedded Coach or fallback Start-MeetingCalendar.ps1 -Coach.'
    }
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    Invoke-WpfClick $ctrl.BtnCalendar 'Main.BtnCalendar'
    [void]$clickedReport.Add('Main.BtnCalendar')
    Pump-Ui 120
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    # 6. UnifiedEditor via BtnCommands, nav back button & ToneView button!
    Invoke-WpfClick $ctrl.BtnCommands 'Main.BtnCommands'
    [void]$clickedReport.Add('Main.BtnCommands')
    Pump-Ui 100
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    # 7. BtnEmotion switches to Tone view -> ToneRunBtn -> EmotionForm -> CloseBtn -> Assistant back button
    Invoke-WpfClick $ctrl.BtnEmotion 'Main.BtnEmotion'
    [void]$clickedReport.Add('Main.BtnEmotion')
    Pump-Ui 100
    if (-not $sessState.UnifiedEditor.State.IsTone) { throw 'Main.BtnEmotion did not open UnifiedEditor Tone view.' }
    $editorButtons = @(Find-WpfDescendantsByType -Root $main.Root -Type ([System.Windows.Controls.Button]))
    $toneRunBtn = @($editorButtons | Where-Object { [string]$_.Content -eq ('Uruchom analiz' + [char]0x0119 + ' tonu') })[0]
    if ($null -eq $toneRunBtn) { throw 'Missing tone analysis run button inside UnifiedEditor.' }
    Invoke-WithModalCloser -StepName 'UnifiedEditor.ToneRunBtn(opt-in)' -TargetButtonNames @('CfgYesBtn') -Trigger {
        Invoke-WpfClick $toneRunBtn 'UnifiedEditor.ToneRunBtn'
    }
    [void]$clickedReport.Add('UnifiedEditor.ToneRunBtn')
    Wait-Until { $null -ne $sessState.EmotionForm -and -not $sessState.EmotionForm.IsDisposed } 'tone-run-opened-emotion'
    Invoke-WpfClick $sessState.EmotionForm.Controls.CloseBtn 'EmotionForm.CloseBtn'
    [void]$clickedReport.Add('EmotionForm.CloseBtn')
    $navPanel = $main.Root.FindName('MainNavigation')
    $navChildren = if ($navPanel -and $navPanel.Child -and $navPanel.Child.Children) { @($navPanel.Child.Children) } else { @() }
    if ($navChildren.Count -gt 0 -and ($navChildren[0] -is [System.Windows.Controls.Button])) {
        Invoke-WpfClick $navChildren[0] 'MainNavigation.BackToAssistant'
        [void]$clickedReport.Add('MainNavigation.BackToAssistant')
    } elseif ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    # 8. Modal dialogs + Settings tab (Sterowanie sesja & Diagnostyka hidden on main Asystent until BtnSettings clicked!)
    if ($ctrl.SessionRail.Visibility -ne 'Collapsed') {
        throw 'SessionRail (Sterowanie sesja / Diagnostyka) must be collapsed on main Asystent view.'
    }
    Invoke-WithModalCloser -StepName 'Main.BtnAdHoc' -Trigger { Invoke-WpfClick $ctrl.BtnAdHoc 'Main.BtnAdHoc' }
    [void]$clickedReport.Add('Main.BtnAdHoc')
    Invoke-WpfClick $ctrl.BtnSettings 'Main.BtnSettings'
    [void]$clickedReport.Add('Main.BtnSettings')
    Pump-Ui 100
    if (-not $sessState.UnifiedEditor.State.IsSettings -or $ctrl.SessionRail.Visibility -ne 'Visible') {
        throw 'Main.BtnSettings did not show embedded Settings view with SessionRail.'
    }
    Invoke-WithModalCloser -StepName 'Main.BtnApiKey' -Trigger { Invoke-WpfClick $ctrl.BtnApiKey 'Main.BtnApiKey' }
    [void]$clickedReport.Add('Main.BtnApiKey')
    Invoke-WithModalCloser -StepName 'Main.BtnDiagOpenAi' -Trigger { Invoke-WpfClick $ctrl.BtnDiagOpenAi 'Main.BtnDiagOpenAi' }
    [void]$clickedReport.Add('Main.BtnDiagOpenAi')
    Invoke-WithModalCloser -StepName 'Main.BtnDiagBudgetNotion' -PreClickButtonNames @('BdOpenDirBtn','BdPricingBtn') -Trigger { Invoke-WpfClick $ctrl.BtnDiagBudgetNotion 'Main.BtnDiagBudgetNotion' }
    [void]$clickedReport.Add('Main.BtnDiagBudgetNotion')
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    # 9. BtnKnowledge + internal buttons (Sync, Config, Search, Reset/Notice buttons)
    Invoke-WpfClick $ctrl.BtnKnowledge 'Main.BtnKnowledge'
    [void]$clickedReport.Add('Main.BtnKnowledge')
    Wait-Until { $null -ne $sessState.KnowledgeForm -and -not $sessState.KnowledgeForm.IsDisposed } 'knowledge-open'
    $knCtrl = $sessState.KnowledgeForm.Controls
    foreach ($knBtnName in @('SyncBtn','SearchBtn','DiscoverBtn','ToggleCtrl7Btn')) {
        if ($knCtrl.ContainsKey($knBtnName) -and $null -ne $knCtrl[$knBtnName] -and $knCtrl[$knBtnName].IsEnabled) {
            Invoke-WpfClick $knCtrl[$knBtnName] ("Knowledge.$knBtnName")
            [void]$clickedReport.Add("Knowledge.$knBtnName")
        }
    }
    $knWin = $sessState.KnowledgeForm.Window
    foreach ($knName in @('KnTabConfigBtn','KnTabSearchBtn','KnTestConnBtn')) {
        $b = $knWin.FindName($knName)
        if ($null -ne $b -and $b.IsEnabled) {
            Invoke-WpfClick $b ("Knowledge.$knName")
            [void]$clickedReport.Add("Knowledge.$knName")
        }
    }
    if ($null -ne $sessState.KnowledgeForm -and $null -ne $sessState.KnowledgeForm.Close) {
        & $sessState.KnowledgeForm.Close
    } else {
        Log-Step "[WARN] KnowledgeForm already null/closed (Connected=$($sessState.Connected), Status=$($status.Text))"
    }
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }
    Pump-Ui 100

    # 10. BtnProductivity (embedded in UnifiedEditor) + all 5 tabs & actions (SaveNotionBtn -> modal cancel, CopyBtn, WeeklyBtn, AnalyzeBtn)
    Invoke-WpfClick $ctrl.BtnProductivity 'Main.BtnProductivity'
    [void]$clickedReport.Add('Main.BtnProductivity')
    Wait-Until { $null -ne $sessState.ProductivityForm -and -not $sessState.ProductivityForm.IsDisposed } 'productivity-open'
    if (-not $sessState.UnifiedEditor.State.IsProductivity) {
        throw 'Main.BtnProductivity did not embed inside UnifiedEditor.'
    }
    $prWin = $sessState.ProductivityForm.Window
    foreach ($prBtnName in @('PrTabClosingBtn','PrTabCommitBtn','PrTabRiskBtn','PrTabFollowBtn','PrTabCoachBtn','PrWeeklyBtn','PrAnalyzeBtn','PrCopyBtn')) {
        $pb = $prWin.FindName($prBtnName)
        if ($null -ne $pb -and $pb.IsEnabled) {
            Invoke-WpfClick $pb ("Productivity.$prBtnName")
            [void]$clickedReport.Add("Productivity.$prBtnName")
            Pump-Ui 60
        }
    }
    $prSaveNotion = $prWin.FindName('PrSaveNotionBtn')
    if ($null -ne $prSaveNotion -and $prSaveNotion.IsEnabled) {
        Invoke-WithModalCloser -StepName 'Productivity.PrSaveNotionBtn' -PreClickButtonNames @('NwInspectBtn') -TargetButtonNames @('NwCancelBtn') -Trigger {
            Invoke-WpfClick $prSaveNotion 'Productivity.PrSaveNotionBtn'
        }
        [void]$clickedReport.Add('Productivity.PrSaveNotionBtn')
    }
    $prClose = $prWin.FindName('PrCloseBtn')
    Invoke-WpfClick $prClose 'Productivity.PrCloseBtn'
    [void]$clickedReport.Add('Productivity.PrCloseBtn')
    if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
        [void](& $sessState.UnifiedEditor.Leave)
    }

    # 11. Memory Bar: ToggleAutoMemory, BtnViewMemory, BtnResetMemory, ToggleMemory
    if ($ctrl.ToggleAutoMemory) {
        $ctrl.ToggleAutoMemory.IsChecked = $true; Pump-Ui 60
        $ctrl.ToggleAutoMemory.IsChecked = $false; Pump-Ui 60
        [void]$clickedReport.Add('Main.ToggleAutoMemory')
    }
    if ($ctrl.BtnViewMemory) {
        Invoke-WpfClick $ctrl.BtnViewMemory 'Main.BtnViewMemory'
        [void]$clickedReport.Add('Main.BtnViewMemory')
        Wait-Until { $null -ne $sessState.MemoryTimelineForm -and -not $sessState.MemoryTimelineForm.IsDisposed } 'memory-timeline-open'
        & $sessState.MemoryTimelineForm.Close
        Pump-Ui 60
    }
    if ($ctrl.BtnResetMemory) {
        Invoke-WpfClick $ctrl.BtnResetMemory 'Main.BtnResetMemory'
        [void]$clickedReport.Add('Main.BtnResetMemory')
    }

    # 12. BtnWrapUp -> Tabs, Copy, QuickEn, Productivity, Coach handoff (WuCoachBtn!), Close
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    Invoke-WpfClick $ctrl.BtnWrapUp 'Main.BtnWrapUp'
    [void]$clickedReport.Add('Main.BtnWrapUp')
    Wait-Until { $null -ne $sessState.WrapUpForm -and -not $sessState.WrapUpForm.IsDisposed -and $null -ne $sessState.LastWrapUpData } 'wrapup-open'
    $wuCtrl = $sessState.WrapUpForm.Controls
    foreach ($wuBtn in @('TabSummaryBtn','TabActionsBtn','TabEmailBtn','CopyBtn','CoachBtn')) {
        if ($wuCtrl.ContainsKey($wuBtn) -and $null -ne $wuCtrl[$wuBtn] -and $wuCtrl[$wuBtn].IsEnabled -and $wuCtrl[$wuBtn].Visibility -eq 'Visible') {
            $beforeCnt = $script:launchedProcesses.Count
            Invoke-WpfClick $wuCtrl[$wuBtn] ("WrapUp.$wuBtn")
            [void]$clickedReport.Add("WrapUp.$wuBtn")
            if ($wuBtn -eq 'CoachBtn') {
                Pump-Ui 80
                $wuCoachOk = ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.State.IsCoach) -or ($script:launchedProcesses.Count -gt $beforeCnt -and $script:launchedProcesses[$script:launchedProcesses.Count - 1].ArgumentList -match 'Start-MeetingCalendar\.ps1.*-Coach')
                if (-not $wuCoachOk) {
                    throw 'WrapUp.CoachBtn did not open Coach.'
                }
                if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
                    [void](& $sessState.UnifiedEditor.Leave)
                }
            }
        }
    }
    Invoke-WpfClick $wuCtrl.CloseBtn 'WrapUp.CloseBtn'
    [void]$clickedReport.Add('WrapUp.CloseBtn')

    # 13. Clipboard Assist & Picker (isolated via TestClipboardOverride, no real OS clipboard contention)
    $form.Tag['TestClipboardOverride'] = 'Synthetic clipboard snippet for button smoke test'
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    Invoke-WpfClick $ctrl.BtnClipboardAssist 'Main.BtnClipboardAssist'
    [void]$clickedReport.Add('Main.BtnClipboardAssist')
    Wait-Until { $ctrl.BtnApprove.IsEnabled -or ($ctrl.BtnClipboardPick.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest) } 'clipboard-assist-ready'
    if ($ctrl.BtnApprove.IsEnabled) {
        Invoke-WpfClick $ctrl.BtnApprove 'Main.BtnApprove(afterClipboardAssist)'
    }
    Wait-Until { $ctrl.BtnClipboardPick.IsEnabled -and -not $sessState.ActiveHint -and -not $sessState.DesktopRequest } 'clipboard-assist-done'
    Start-Sleep -Milliseconds 1350
    $sessState.LastAskUtc = [DateTime]::UtcNow.AddSeconds(-5)
    Invoke-WithModalCloser -StepName 'Main.BtnClipboardPick' -TargetButtonNames @('CbCancelBtn') -Trigger {
        Invoke-WpfClick $ctrl.BtnClipboardPick 'Main.BtnClipboardPick'
    }
    [void]$clickedReport.Add('Main.BtnClipboardPick')

    # 14. AutoQuestions + Interval + Role + DiagFireflies + FooterFix + Export + MinimizeTray
    Invoke-WpfClick $ctrl.BtnAutoQuestions 'Main.BtnAutoQuestions(on)'
    Invoke-WpfClick $ctrl.BtnAutoQuestions 'Main.BtnAutoQuestions(off)'
    [void]$clickedReport.Add('Main.BtnAutoQuestions')
    $ctrl.AutoInterval.SelectedIndex = 0; $ctrl.AutoInterval.SelectedIndex = 1
    $ctrl.AutoRole.SelectedIndex = 2; $ctrl.AutoRole.SelectedIndex = 0
    [void]$clickedReport.Add('Main.AutoInterval+AutoRole')
    $form.Tag['TestFixHandler'] = { param($aid) [void]$fixActionsCalled.Add([string]$aid) }.GetNewClosure()
    Invoke-WpfClick $ctrl.BtnDiagFireflies 'Main.BtnDiagFireflies'
    [void]$clickedReport.Add('Main.BtnDiagFireflies')
    if ($fixActionsCalled.Count -lt 1) { throw 'Main.BtnDiagFireflies did not dispatch diag fix action.' }
    if ($ctrl.BtnFooterFix -and $ctrl.BtnFooterFix.Visibility -eq 'Visible' -and $ctrl.BtnFooterFix.IsEnabled) {
        Invoke-WpfClick $ctrl.BtnFooterFix 'Main.BtnFooterFix'
        [void]$clickedReport.Add('Main.BtnFooterFix')
    }
    if ($ctrl.BtnExport -and $ctrl.BtnExport.Visibility -eq 'Visible' -and $ctrl.BtnExport.IsEnabled) {
        Invoke-WpfClick $ctrl.BtnExport 'Main.BtnExport'
        [void]$clickedReport.Add('Main.BtnExport')
    }
    Invoke-WpfClick $ctrl.BtnMinimizeTray 'Main.BtnMinimizeTray'
    [void]$clickedReport.Add('Main.BtnMinimizeTray')
    Pump-Ui 80
    if ($form.Tag.RestoreFromTray) { & $form.Tag.RestoreFromTray }
    Pump-Ui 80

    # 15. Notification Card buttons + FullResult Window buttons
    if (-not (& $wpf.IsShown)) { & $wpf.Present; Pump-Ui 100 }
    $cCtrl = $wpf.Context.Controls
    if ($cCtrl.CopyBtn.IsEnabled) { Invoke-WpfClick $cCtrl.CopyBtn 'Card.CopyBtn'; [void]$clickedReport.Add('Card.CopyBtn') }
    Invoke-WpfClick $cCtrl.PinBtn 'Card.PinBtn'; Invoke-WpfClick $cCtrl.PinBtn 'Card.PinBtn(unpin)'
    [void]$clickedReport.Add('Card.PinBtn')
    if ($cCtrl.FullBtn.IsEnabled) {
        Invoke-WpfClick $cCtrl.FullBtn 'Card.FullBtn'
        [void]$clickedReport.Add('Card.FullBtn')
        Wait-Until { $null -ne $sessState.FullForm -and -not $sessState.FullForm.IsDisposed } 'fullform-open'
        $fWin = $sessState.FullForm.Window
        foreach ($fbName in @('CopyPlainBtn','CopyMdBtn','EditToggleBtn')) {
            $fb = $fWin.FindName($fbName)
            if ($null -ne $fb -and $fb.IsEnabled) {
                Invoke-WpfClick $fb ("FullForm.$fbName")
                [void]$clickedReport.Add("FullForm.$fbName")
            }
        }
        $saveN = $fWin.FindName('SaveNotionBtn')
        if ($null -ne $saveN -and $saveN.IsEnabled) {
            Invoke-WithModalCloser -StepName 'FullForm.SaveNotionBtn' -PreClickButtonNames @('NwInspectBtn') -TargetButtonNames @('NwCancelBtn') -Trigger {
                Invoke-WpfClick $saveN 'FullForm.SaveNotionBtn'
            }
            [void]$clickedReport.Add('FullForm.SaveNotionBtn')
        }
        Invoke-WpfClick ($fWin.FindName('FullCloseBtn')) 'FullForm.CloseBtn'
        [void]$clickedReport.Add('FullForm.CloseBtn')
    }
    Invoke-WpfClick $cCtrl.CloseBtn 'Card.CloseBtn'
    [void]$clickedReport.Add('Card.CloseBtn')

    # 16. TrayMenu items (including Coach & Calendar, and Exit last)
    if ($sessState.TrayMenu) {
        $coachMi = @($sessState.TrayMenu.Items | Where-Object { [string]$_.Text -eq 'Coach' })[0]
        if ($null -eq $coachMi) { throw 'Missing Coach item in TrayMenu.' }
        $beforeTrayCoach = $script:launchedProcesses.Count
        $coachMi.PerformClick()
        Pump-Ui 120
        [void]$clickedReport.Add('TrayMenu.ExecutiveCoach')
        $trayCoachOk = ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.State.IsCoach) -or ($script:launchedProcesses.Count -gt $beforeTrayCoach)
        if (-not $trayCoachOk) { throw 'TrayMenu.ExecutiveCoach did not open Coach.' }
        if ($sessState.UnifiedEditor -and $sessState.UnifiedEditor.Leave) {
            [void](& $sessState.UnifiedEditor.Leave)
        }

        $calMi = @($sessState.TrayMenu.Items | Where-Object { [string]$_.Text -match 'Kalendarz' })[0]
        if ($null -ne $calMi) { $calMi.PerformClick(); Pump-Ui 80; [void]$clickedReport.Add('TrayMenu.Kalendarz') }
    }

    # 17. Stop Session via BtnSession
    Invoke-WpfClick $ctrl.BtnSession 'Main.BtnSession(Stop)'
    [void]$clickedReport.Add('Main.BtnSession(Stop)')
    Wait-Until { -not $sessState.Connected -and $ctrl.BtnSession.IsEnabled } 'disconnected'

    Write-Host ("PASS: All desktop UI buttons clicked without error (" + $clickedReport.Count + " actions verified): " + ($clickedReport -join ', '))
} finally {
    if ($form -and -not $form.IsDisposed) {
        try { $form.Close() } catch {}
        try { $form.Dispose() } catch {}
    }
    $env:LOCALAPPDATA = $origLocalAppData
    if ($tmpTestAppData -and [IO.Directory]::Exists($tmpTestAppData)) {
        Remove-Item -LiteralPath $tmpTestAppData -Recurse -Force -ErrorAction SilentlyContinue
    }
}
