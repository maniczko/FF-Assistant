#requires -Version 5.1
<#
FF-102/108 Windows TEST integration: one explicit, bounded manual Live session.
Default = synthetic demo; real Fireflies/OpenAI requires -AllowLive on the launcher,
three environment secrets, and a fresh YES confirmation before each session.
No automatic capture on startup, no clipboard reads, no microphone, no audio.
The legacy/v4-recovered-candidate source tree is never changed by this module.
#>

function global:Get-FfUiDelayAdvice([long]$DelayMs) {
    if ($DelayMs -ge 500) { return ' Opóźnienie interfejsu. Sprawdź obciążenie komputera i zamknij nieużywane okna.' }
    return ''
}

$processLifecycleScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\FfProcessLifecycle.ps1'
if ((-not (Test-Path 'Function:\Register-FfChildProcessInJob')) -and (Test-Path -LiteralPath $processLifecycleScript -PathType Leaf)) {
    . $processLifecycleScript
}
if (-not (Test-Path 'Function:\Read-FirefliesCommands')) {
    . (Join-Path $PSScriptRoot 'Commands.ps1')
}
if (-not (Test-Path 'Function:\New-FfWpfNotification')) {
    . (Join-Path $PSScriptRoot 'WpfNotification.ps1')
}
$apiSecretStoreScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\ApiSecretStore.ps1'
if ((-not (Test-Path 'Function:\Get-FfOpenAiApiKeyStatus')) -and (Test-Path -LiteralPath $apiSecretStoreScript -PathType Leaf)) {
    . $apiSecretStoreScript
}
$localHistoryScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\LocalHistoryStore.ps1'
if ((-not (Test-Path 'Function:\Add-FfLocalHistoryEntry')) -and (Test-Path -LiteralPath $localHistoryScript -PathType Leaf)) {
    . $localHistoryScript
}
$deltaReviewScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\FirefliesDeltaReview.ps1'
if ((-not (Test-Path 'Function:\Get-FirefliesDeltaReview')) -and (Test-Path -LiteralPath $deltaReviewScript -PathType Leaf)) {
    . $deltaReviewScript
}
$global:FfNotionWindowScriptPath = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\NotionKnowledgeWindow.ps1'
function global:Import-FfNotionKnowledgeModule {
    if (Test-Path 'Function:\New-FfWpfKnowledgeWindow') { return $true }
    if ($global:FfNotionWindowScriptPath -and [IO.File]::Exists($global:FfNotionWindowScriptPath)) {
        . $global:FfNotionWindowScriptPath
        return [bool](Test-Path 'Function:\New-FfWpfKnowledgeWindow')
    }
    return $false
}

# Keep the latest command configuration until a window is actually needed.
function global:New-FfDeferredNotice {
    param([scriptblock]$Create)
    $cache = @{ Instance=$null; Factory=$Create; Pending=@{}; Closed=$false }
    $ensure = {
        if ($cache.Closed) { return }
        if ($null -eq $cache.Instance) {
            $card = & $cache.Factory
            if ($null -eq $card) { throw 'Notification initialization failed' }
            $cache.Instance = $card
            $cache.Factory = $null
            foreach ($key in @('SetCommands','SetActionShortcuts','SetHistory','SetAutoPaused')) {
                if ($cache.Pending.ContainsKey($key)) {
                    $values = $cache.Pending[$key]
                    & $card.$key @values
                }
            }
            $cache.Pending.Clear()
        }
        return $cache.Instance
    }.GetNewClosure()
    $proxy = [pscustomobject]@{
        Close = {
            $cache.Closed = $true
            $cache.Factory = $null
            $cache.Pending.Clear()
            if ($cache.Instance) { & $cache.Instance.Close; $cache.Instance=$null }
        }.GetNewClosure()
        Dismiss = { if ($cache.Instance) { & $cache.Instance.Dismiss } }.GetNewClosure()
        IsShown = { if ($cache.Instance) { & $cache.Instance.IsShown } else { $false } }.GetNewClosure()
        Prepare = { if (!$cache.Instance -and !$cache.Closed) { $card=& $ensure; & $card.Prepare } }.GetNewClosure()
    }
    foreach ($method in @('SetCommands','SetActionShortcuts','SetHistory','SetAutoPaused')) {
        $proxy | Add-Member -NotePropertyName $method -NotePropertyValue ({
            if ($cache.Closed) { return }
            if ($cache.Instance) { & $cache.Instance.$method @args }
            else { $cache.Pending[$method]=$args }
        }.GetNewClosure())
    }
    foreach ($member in @('Context','Window','Present','Invalidate','IsEnabled','SetState','SetStream','SetAdHocNotion','SetAdHocNotionOnly','SetNotionTitleSuggestions','SetNotionPinnedDocs','SetNotionCandidates','SetBoundaryPrompt','TogglePin','SubmitAdHoc','FocusAdHoc','EndAdHocFocus','MarkCopied')) {
        $proxy | Add-Member -MemberType ScriptProperty -Name $member -Value ({
            $card=& $ensure
            if ($card) { return $card.$member }
        }.GetNewClosure())
    }
    return $proxy
}

function global:Register-FfLiveManualUi {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)]$Form,
        [Parameter(Mandatory=$true)]$Status,
        [Parameter(Mandatory=$true)][string]$Root,
        [switch]$AllowLive,
        [switch]$OpenAITest,
        [ValidateSet('','Demo','Live')][string]$DesktopMode = '',
        $DesktopPreview,
        [ValidateRange(15,100)][int]$ActivePollMs = 25,
        [System.Collections.Generic.List[object]]$LatencySamples,
        [object[]]$InitialDesktopCommands
    )
    $worker = Join-Path $Root 'integration\live-manual.mjs'
    if (Test-Path 'Function:\Set-FfProcessAppIdentity') { [void](Set-FfProcessAppIdentity) }
    if (Test-Path 'Function:\Set-FfFormBrandIcon') { Set-FfFormBrandIcon -Form $Form }
    $isLive = [bool]$AllowLive
    $isOpenAITest = [bool]$OpenAITest
    $isDesktop = [bool]$DesktopMode
    if ($isDesktop -and $DesktopMode -eq 'Live') {
        if (!($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootBudgetReady')) -and (Test-Path 'Function:\Initialize-FfUserBudgetConfig')) {
            try { [void](Initialize-FfUserBudgetConfig -Root $Root) } catch {}
        }
        if (!($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootPrepared')) -and (Test-Path 'Function:\Clear-FfCoachPendingHandoff')) {
            try { [void](Clear-FfCoachPendingHandoff) } catch {}
        }
        if (!($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootPrepared')) -and (Test-Path 'Function:\Invoke-FfPendingAudioDuckCleanup')) {
            try { [void](Invoke-FfPendingAudioDuckCleanup -Root $Root) } catch {}
        }
    }
    $technical = ($DesktopMode -eq 'Live' -and $env:FF_P0_TECHNICAL -eq '1')
    $defaultFastMode = ($isDesktop -and $DesktopMode -eq 'Live' -and -not $technical)
    if ($isDesktop -and ($isLive -or $isOpenAITest -or !$DesktopPreview)) { throw 'Invalid Desktop configuration.' }
    if ($isLive -and $isOpenAITest) { throw 'Choose one test mode.' }
    $measure = $env:FF_LATENCY -eq '1' -or $null -ne $LatencySamples
    $latencyMode = if ($isDesktop) {'fireflies_desktop'} elseif ($isLive) {'fireflies_live'} elseif ($isOpenAITest) {'openai_fixture'} else {'offline_demo'}
    if ($measure -and $null -eq $LatencySamples) {
        $LatencySamples = New-Object 'System.Collections.Generic.List[object]'
    }
    $traces = @{}
    $traceMeta = @{}
    $state = [pscustomobject]@{
        Process = $null
        PendingLine = $null
        Connected = $false
        AwaitingConnection = $false
        Stopping = $false
        StopDeadlineUtc = [DateTime]::MinValue
        StartDeadlineUtc = [DateTime]::MinValue
        Closing = $false
        InModalDialog = $false
        PendingBoundaryId = ''
        PendingBoundaryOp = ''
        DecideBoundaryFn = $null
        FullForm = $null
        LastAnswer = ''
        LastMarkdown = ''
        IncrementalCard = $false
        LastSourceLabel = ''
        LastClipboardSeq = [uint32]0
        FullCapturedPreview = ''
        PreviewSlice = $null
        LastHintJobId = ''
        LastCommandId = ''
        LastCommandTitle = ''
        LastAdHocInstruction = ''
        LastAdHocRole = 'auto'
        LastAdHocUseNotion = $false
        LastNotionCandidates = @()
        LastPromptSpec = $null
        PendingAmbiguousRetry = $null
        SelectAmbiguousClientFn = $null
        NotionSyncDue = $null
        NotionPreSyncSent = $false
        ActiveHint = $false
        PendingJobId = ''
        CancelRequested = $false
        LastHeartbeatUtc = [DateTime]::UtcNow
        LastHeartbeatCount = 0
        FastPollUntil = [DateTime]::MinValue
        ExportTask = $null
        DesktopRequest = ''
        ApprovalId = ''
        HasCapturedContext = $false
        LastCapturedUtc = [DateTime]::MinValue
        LastRequestWasRerun = $false
        StaleRerunRetried = $false
        FastModeConsented = $defaultFastMode
        AutoBaselineToken = ''
        AutoToken = ''
        AutoPaused = $false
        OnAutoControl = $null
    LivePaused = $false
    AudioMuted = $false
    OnLiveControlsMessage = $null
        ClearAutoResult = $null
        OfferPill = $null
        CreateOffer = $null
        LayoutApplied = $false
        LastAskUtc = [DateTime]::MinValue
        DebounceMs = 350
        AcceptedTriggers = 0
        SuppressedTriggers = 0
        EmotionForm = $null
        EmotionOptInConsented = $false
        KnowledgeForm = $null
        NotionSources = @()
        NotionConflicts = @()
        NotionClient = ''
        LastNotionStatus = $null
        LastInstantQuery = ''
        LastTitlesOpId = ''
        LastInstantOpId = ''
        LastOutlineOpId = ''
        WrapUpForm = $null
        LastWrapUpData = $null
        ProductivityForm = $null
        LastProductivityData = $null
        LastProductivityWeekly = $null
        LastBriefOpId = ''
        LastProductivityOpId = ''
        LastWeeklyOpId = ''
        LastMemoryStats = $null
        MemoryTimelineForm = $null
        LastMemoryLines = @()
        AutoMemoryEnabled = $false
        AutoMemoryTimer = $null
        LastExternalSource = ''
        LastExternalWindowTitle = ''
        ActiveMeetingWindowTitle = ''
        ActiveMeetingWindowUtc = [DateTime]::MinValue
        PendingWriteSchemaOpId = ''
        PendingWriteSchema = $null
        LastSearchOpId = ''
        PendingPreviewNotion = $null
        WpfMainSurface = $null
        WpfElementHost = $null
        SyncWpfMainFn = $null
        SyncWpfCommandsFn = $null
        UnifiedEditor = $null
        CommandDefs = @()
        OnCopyBridge = $null
        OnFullBridge = $null
        OnRefreshBridge = $null
        OnHistoryBridge = $null
        ShowLiveConfirmFn = $null
        AnswerHistory = (New-Object System.Collections.ArrayList)
        HistoryIndex = -1
        AutoQuestionsEnabled = $false
        AutoQuestionsOperation = ''
        AutoQuestionsTimer = $null
        AutoQuestionsMinutes = 2
        AutoQuestionsRole = 'pm-sm'
        AutoQuestionsDueUtc = [DateTime]::MinValue
        AutoScheduleUpdate = $null
        OnSwitchBridge = $null
        CachedKeyStatus = $null
        ShortcutReadyMs = $null
        WpfSyncQueued = $false
        LastBusyNoticeKey = ''
        DrainingStdout = $false
        StdoutWakeupHandler = $null
        DrainStdoutFn = $null
        StreamText = ''
        MaxUiDelayMs = 0
        WorkerRestartAt = [DateTime]::MinValue
        LastDisplayRecovery = [DateTime]::MinValue
        CompareWatch = $null
        InputSignature = $null
        CheckInputUtc = [DateTime]::MinValue
        ResourceCheckUtc = [DateTime]::MinValue
        ResourceSamples = New-Object System.Collections.Queue
        HeartbeatWarning = $false
        StreamSeq = 0
        StreamTitle = ''
        StreamSource = ''
        StreamTruncated = $false
        TrayIcon = $null
        TrayMenu = $null
        TrayOwnedIcon = $null
        TrayUsesBrandIcon = $false
        TrayLastFormIconHandle = [IntPtr]::Zero
        MinimizedToTray = $false
        TrayRefreshDue = $false
        CapturedFromFireflies = $false
        TrayBalloonShown = $false
        HideToTrayFn = $null
        RestoreFromTrayFn = $null
        SyncTrayFn = $null
        LastErrorCode = ''
        ActiveFixActionId = ''
        ActiveFixActionLabel = ''
        CachedFirefliesDiag = $null
        CachedFirefliesDiagUtc = [DateTime]::MinValue
        CachedBudgetDiag = $null
        CachedBudgetDiagUtc = [DateTime]::MinValue
        FirefliesFixProcess = $null
        FirefliesFixTimer = $null
        StartupT0Ms = $(if ([string]$env:FF_LAUNCH_T0_MS -match '^\d+$') { [long]$env:FF_LAUNCH_T0_MS } else { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() })
        UiRevealedMs = $null
        BootStages = $ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootStages')
        SaveBootTimes = $null
        UiShownMs = $null
        WorkerSpawnMs = $null
        WorkerReadyMs = $null
        CommandsEditorProcess = $null
        CommandsEditorTimer = $null
        ClipboardAssistTimer = $null
        AutoFirefliesFixAttempted = $false
        ActivateEvent = $null
        ShutdownEvent = $null
        ShutdownRequested = $false
        SessionLocked = $false
        PowerSuspended = $false
        ResumeOnUnlock = $false
        AwaitingExplicitResume = $false
        LocalHistoryDir = (Join-Path $(if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [IO.Path]::GetTempPath() }) $(if ($isDesktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }))
        LastCommittedDeltaState = $null
        PendingApprovedDelta = $null
        ComparePreviewPending = $false
        DeltaReviewWindow = $null
        InvokeFixFn = $null
        MaybeAutoEnsureFirefliesFn = $null
        ReaderWarning = $null
        GetFirefliesDiagFn = $null
        GetDiagnosticsFn = $null
        ResolveErrorActionFn = $null
        SubmitCardAdHocFn = $null
        SendCommandFn = $null
        OpenNotionWritePreviewFn = $null
        ActionShortcuts = $null
        MouseHook = $null
        StartSessionFn = $null
        PrepareNoticeFn = $null
        SetWidgetOrder = $null
    }

    $closeDeltaReview = {
        $window = $state.DeltaReviewWindow
        $state.DeltaReviewWindow = $null
        if ($null -ne $window) {
            try { $window.Tag.Processed.Clear(); $window.Tag.Candidate.Clear() } catch {}
            try { $window.Close() } catch {}
        }
    }.GetNewClosure()

    $commandsConfigPath = if ($isDesktop) {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'commands.json'
    } else {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-Preview') 'commands.json'
    }
    $actionShortcutsPath = Get-FirefliesActionShortcutsPath -CommandsPath $commandsConfigPath
    $notionConfigPath = if ($env:FF_NOTION_CONFIG_FILE) {
        [string]$env:FF_NOTION_CONFIG_FILE
    } else {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'notion-sources.json'
    }
    $loadCommandDefs = {
        param([object[]]$Initial)
        try {
            if ($isDesktop -and $Initial -and $Initial.Count) { $loaded = $Initial }
            else { $loaded = @(Read-FirefliesCommands $commandsConfigPath | Where-Object { $_.Enabled }) }
            if ($loaded.Count -gt 0) { $state.CommandDefs = $loaded }
            else { $state.CommandDefs = @(Get-DefaultFirefliesCommands) }
        } catch {
            $state.CommandDefs = @(Get-DefaultFirefliesCommands)
        }
        try {
            $state.ActionShortcuts = Read-FirefliesActionShortcuts -Path $actionShortcutsPath
        } catch {
            $state.ActionShortcuts = Get-DefaultFirefliesActionShortcuts
        }
    }.GetNewClosure()
    & $loadCommandDefs -Initial $InitialDesktopCommands

    $state.SaveBootTimes = {
        if ($null -eq $state.WorkerReadyMs -and $null -eq $state.UiRevealedMs) { return }
        $telPath = if (-not [string]::IsNullOrWhiteSpace($env:FF_STARTUP_TELEMETRY_PATH)) { $env:FF_STARTUP_TELEMETRY_PATH } else { Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'startup-telemetry.json' }
        try {
            $telDir = Split-Path -Parent $telPath
            if ($telDir -and -not [IO.Directory]::Exists($telDir)) { [void][IO.Directory]::CreateDirectory($telDir) }
            $telObj = [ordered]@{
                schemaVersion = 1
                mode = $latencyMode
                time_to_ui_ms = $state.UiShownMs
                time_to_worker_ms = $state.WorkerReadyMs
                time_to_worker_spawn_ms = $state.WorkerSpawnMs
                time_to_controls_ms = $state.UiRevealedMs
                stages_ms = $state.BootStages
                recordedAtUtc = [DateTime]::UtcNow.ToString('o')
            }
            $telJson = ($telObj | ConvertTo-Json -Depth 3)
            $tw = New-Object System.IO.StreamWriter($telPath, $false, [Text.UTF8Encoding]::new($false))
            try { $tw.Write($telJson) } finally { $tw.Dispose() }
        } catch {}
    }.GetNewClosure()
    # Hotkey registration is explicit and scoped to a running connected session;
    # unregistered on Stop/exit. Logitech Options+ may send these combinations.
    if (-not ('FfLiveHotkeyFilter' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public static class FfLatencyExport {
    public static System.Threading.Tasks.Task Save(string path, string json) {
        return System.Threading.Tasks.Task.Run(() =>
            System.IO.File.WriteAllText(path, json, new System.Text.UTF8Encoding(false)));
    }
}
public sealed class FfLiveHotkeyFilter : IMessageFilter, IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    private struct RawInputDevice { public IntPtr handle; public uint type; }
    [DllImport("user32.dll", SetLastError=true)]
    private static extern uint GetRawInputDeviceList([Out] RawInputDevice[] list, ref uint count, uint size);
    public static string InputSignature() {
        uint count=0, size=(uint)Marshal.SizeOf(typeof(RawInputDevice));
        if(GetRawInputDeviceList(null,ref count,size)!=0 || count>512) return null;
        RawInputDevice[] list=new RawInputDevice[count];
        uint found=GetRawInputDeviceList(list,ref count,size);
        if(found>list.Length)return null;
        var ids=new List<long>();
        for(int i=0;i<found;i++)ids.Add(list[i].handle.ToInt64());
        ids.Sort();
        return String.Join(",",ids);
    }
    const int WM_HOTKEY = 0x0312;
    const uint MOD_ALT = 0x0001, MOD_CONTROL = 0x0002, MOD_NOREPEAT = 0x4000;
    const int HOTKEY_ID = 0x4ff7;
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    private readonly IntPtr hwnd;
    private bool registered;
    private const int CALENDAR_ID = 0x4ff8;
    private bool calendarRegistered;
    public bool SetCalendar(uint mods, uint vk) {
        if (calendarRegistered) UnregisterHotKey(hwnd, CALENDAR_ID);
        calendarRegistered = vk != 0 && RegisterHotKey(hwnd, CALENDAR_ID, mods | MOD_NOREPEAT, vk);
        return vk == 0 || calendarRegistered;
    }
    private int nextId = 0x5000;
    private readonly Dictionary<int, string> commandMap = new Dictionary<int, string>();
    public string LastCommandId { get; private set; }
    public event EventHandler Pressed;
    public FfLiveHotkeyFilter(IntPtr h) { hwnd = h; LastCommandId = ""; }
    public bool Register() {
        if (registered) return true;
        registered = RegisterHotKey(hwnd, HOTKEY_ID, MOD_ALT | MOD_CONTROL | MOD_NOREPEAT, 0x37);
        return registered;
    }
    public bool RegisterCommand(string commandId, uint mods, uint vk) {
        if (string.IsNullOrEmpty(commandId)) return false;
        int id = nextId++;
        if (RegisterHotKey(hwnd, id, mods | MOD_NOREPEAT, vk)) {
            commandMap[id] = commandId;
            return true;
        }
        return false;
    }
    public void Unregister() {
        if (registered) { UnregisterHotKey(hwnd, HOTKEY_ID); registered = false; }
        foreach (int id in commandMap.Keys) { UnregisterHotKey(hwnd, id); }
        commandMap.Clear();
    }
    public bool PreFilterMessage(ref Message m) {
        if (m.Msg == WM_HOTKEY) {
            int wp = m.WParam.ToInt32();
            if (registered && wp == HOTKEY_ID) {
                LastCommandId = "";
                EventHandler h = Pressed;
                if (h != null) h(this, EventArgs.Empty);
                return true;
            }
            if (calendarRegistered && wp == CALENDAR_ID) {
                LastCommandId = "__ff_action:open_calendar";
                EventHandler h = Pressed;
                if (h != null) h(this, EventArgs.Empty);
                return true;
            }
            string cmdId;
            if (commandMap.TryGetValue(wp, out cmdId)) {
                LastCommandId = cmdId;
                EventHandler h = Pressed;
                if (h != null) h(this, EventArgs.Empty);
                return true;
            }
        }
        return false;
    }
    public void Dispose() { SetCalendar(0, 0); Unregister(); }
}
public sealed class FfMouseButtonHook : IDisposable {
    const int WH_MOUSE_LL = 14;
    const int WM_XBUTTONDOWN = 0x020B;
    const int WM_XBUTTONUP = 0x020C;
    delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Auto, SetLastError=true)]
    static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll", CharSet=CharSet.Auto, SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll", CharSet=CharSet.Auto, SetLastError=true)]
    static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet=CharSet.Auto, SetLastError=true)]
    static extern IntPtr GetModuleHandle(string lpModuleName);

    private readonly Control target;
    private readonly LowLevelMouseProc proc;
    private IntPtr hookId = IntPtr.Zero;
    private int lastTick = 0;
    public bool InterceptXButton1 { get; set; }
    public bool InterceptXButton2 { get; set; }
    public event EventHandler<int> XButtonPressed;
    public bool IsInstalled { get { return hookId != IntPtr.Zero; } }

    public FfMouseButtonHook(Control uiTarget) {
        target = uiTarget;
        proc = HookCallback;
    }
    public bool Install() {
        if (hookId != IntPtr.Zero) return true;
        IntPtr mod = GetModuleHandle(null);
        hookId = SetWindowsHookEx(WH_MOUSE_LL, proc, mod, 0);
        return hookId != IntPtr.Zero;
    }
    public void Uninstall() {
        if (hookId != IntPtr.Zero) {
            try { UnhookWindowsHookEx(hookId); } catch {}
            hookId = IntPtr.Zero;
        }
    }
    private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0) {
            int msg = wParam.ToInt32();
            if (msg == WM_XBUTTONDOWN || msg == WM_XBUTTONUP) {
                int mouseData = Marshal.ReadInt32(lParam, 8);
                int btn = (mouseData >> 16) & 0xFFFF;
                bool matched = (btn == 1 && InterceptXButton1) || (btn == 2 && InterceptXButton2);
                if (matched) {
                    if (msg == WM_XBUTTONDOWN) {
                        int now = Environment.TickCount;
                        if (unchecked(now - lastTick) >= 220) {
                            lastTick = now;
                            EventHandler<int> h = XButtonPressed;
                            if (h != null && target != null && !target.IsDisposed && target.IsHandleCreated) {
                                int capturedBtn = btn;
                                try { target.BeginInvoke(new Action(() => h(this, capturedBtn))); } catch {}
                            }
                        }
                    }
                    return (IntPtr)1;
                }
            }
        }
        return CallNextHookEx(hookId, nCode, wParam, lParam);
    }
    public void Dispose() { Uninstall(); }
}
public sealed class FfDarkTrayColorTable : ProfessionalColorTable {
    public override Color ToolStripDropDownBackground { get { return Color.FromArgb(20, 21, 40); } }
    public override Color MenuBorder { get { return Color.FromArgb(52, 56, 96); } }
    public override Color MenuItemBorder { get { return Color.FromArgb(142, 107, 255); } }
    public override Color MenuItemSelected { get { return Color.FromArgb(43, 47, 82); } }
    public override Color MenuItemSelectedGradientBegin { get { return Color.FromArgb(43, 47, 82); } }
    public override Color MenuItemSelectedGradientEnd { get { return Color.FromArgb(43, 47, 82); } }
    public override Color SeparatorDark { get { return Color.FromArgb(46, 50, 84); } }
    public override Color SeparatorLight { get { return Color.FromArgb(46, 50, 84); } }
    public override Color ImageMarginGradientBegin { get { return Color.FromArgb(20, 21, 40); } }
    public override Color ImageMarginGradientMiddle { get { return Color.FromArgb(20, 21, 40); } }
    public override Color ImageMarginGradientEnd { get { return Color.FromArgb(20, 21, 40); } }
}
public sealed class FfDarkTrayRenderer : ToolStripProfessionalRenderer {
    public FfDarkTrayRenderer() : base(new FfDarkTrayColorTable()) { RoundedEdges = false; }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        e.TextColor = e.Item.Enabled ? Color.FromArgb(244, 245, 250) : Color.FromArgb(120, 125, 160);
        base.OnRenderItemText(e);
    }
}
public sealed class FfLiveHintPopup : Form {
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l,int t,int r,int b,int w,int h);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [StructLayout(LayoutKind.Sequential)]
    struct UNICODE_STRING {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr hProcess, int cls, IntPtr buf, int len, out int retLen);
    public static string GetProcessCommandLine(int pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try {
            int ret = 0;
            NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out ret);
            if (ret <= 0 || ret > 131072) return null;
            IntPtr mem = System.Runtime.InteropServices.Marshal.AllocHGlobal(ret);
            try {
                int ret2 = 0;
                if (NtQueryInformationProcess(h, 60, mem, ret, out ret2) != 0) return null;
                var us = (UNICODE_STRING)System.Runtime.InteropServices.Marshal.PtrToStructure(mem, typeof(UNICODE_STRING));
                if (us.Buffer == IntPtr.Zero || us.Length == 0) return "";
                return System.Runtime.InteropServices.Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
            } finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(mem); }
        } catch { return null; } finally { CloseHandle(h); }
    }
    public static string GetForegroundWindowTitle() {
        try {
            IntPtr h = GetForegroundWindow();
            if (h == IntPtr.Zero) return "";
            int len = GetWindowTextLength(h);
            if (len <= 0) return "";
            var sb = new System.Text.StringBuilder(Math.Min(len + 1, 256));
            GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
        } catch { return ""; }
    }
    public static bool AreModifiersDown() {
        return ((GetAsyncKeyState(0x12) & 0x8000) != 0) || ((GetAsyncKeyState(0x10) & 0x8000) != 0);
    }
    public static bool WaitModifierKeysReleased(int maxWaitMs) {
        int waited = 0;
        while (waited < maxWaitMs) {
            if (!AreModifiersDown()) return true;
            System.Threading.Thread.Sleep(12);
            waited += 12;
        }
        return false;
    }
    public static void SendCtrlC() {
        keybd_event(0x12, 0, 2, UIntPtr.Zero); // release Alt just in case
        keybd_event(0x10, 0, 2, UIntPtr.Zero); // release Shift just in case
        keybd_event(0x11, 0, 0, UIntPtr.Zero); // Ctrl down
        keybd_event(0x43, 0, 0, UIntPtr.Zero); // C down
        System.Threading.Thread.Sleep(25);
        keybd_event(0x43, 0, 2, UIntPtr.Zero); // C up
        keybd_event(0x11, 0, 2, UIntPtr.Zero); // Ctrl up
    }
    public bool IsShown { get { return IsHandleCreated && IsWindowVisible(Handle); } }
    private bool initialized;
    public void Prepare() { Opacity = 0; Show(); initialized = true; Dismiss(); Opacity = 1; }
    public void Present() {
        if (!initialized) { initialized = true; Show(); }
        else ShowWindow(Handle, 8);
    }
    public void Dismiss() { if (IsHandleCreated) ShowWindow(Handle, 0); }
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,int m,int w,int l);
    protected override void OnSizeChanged(EventArgs e) { base.OnSizeChanged(e); IntPtr h=CreateRoundRectRgn(0,0,Width+1,Height+1,16,16); if(h!=IntPtr.Zero) { try { Region = System.Drawing.Region.FromHrgn(h); } finally { DeleteObject(h); } } }
    public void BeginDrag() { ReleaseCapture(); SendMessage(Handle, 0xA1, 2, 0); }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000000; return p; }
    }
}
public static class FfStdoutWakeup {
    public static void Notify(System.Threading.Tasks.Task<string> task, Control target, EventHandler onReady) {
        if (task == null || target == null || onReady == null) return;
        task.ContinueWith(_ => {
            try {
                if (!target.IsDisposed && target.IsHandleCreated) {
                    target.BeginInvoke(onReady, target, EventArgs.Empty);
                }
            } catch { }
        }, System.Threading.CancellationToken.None, System.Threading.Tasks.TaskContinuationOptions.ExecuteSynchronously, System.Threading.Tasks.TaskScheduler.Default);
    }
}
'@ -ReferencedAssemblies @('System.Windows.Forms','System.Drawing') -ErrorAction Stop
    }

    $parseShortcut = {
        param([string]$ShortcutText)
        $s = ([string]$ShortcutText).Trim().ToUpperInvariant()
        if ($s -notmatch '^CTRL\+ALT\+(SHIFT\+)?(F([1-9]|1[0-9]|2[0-4])|[A-Z0-9])$') { return $null }
        [uint32]$mods = 0x0001 -bor 0x0002
        if ($Matches[1]) { $mods = $mods -bor 0x0004 }
        $keyToken = $Matches[2]
        [uint32]$vk = 0
        if ($keyToken -match '^F(\d+)$') {
            $vk = [uint32](0x6F + [int]$Matches[1])
        } else {
            $vk = [uint32][byte][char]$keyToken[0]
        }
        return @{ mods = $mods; vk = $vk; label = $ShortcutText.Trim() }
    }.GetNewClosure()

    $btnStart = New-Object Windows.Forms.Button
    $btnStart.Name = 'FfLiveStartButton'
    $btnStart.Text = if ($isLive) {'Uruchom Live'} elseif ($isOpenAITest) {'Test OpenAI'} else {'Uruchom demo'}
    $btnStart.SetBounds(24,66,120,34)
    $btnStart.Anchor = 'Top, Right'
    $btnHint = New-Object Windows.Forms.Button
    $btnHint.Name = 'FfLiveHintButton'
    $btnHint.Text = 'Podpowiedź'
    $btnHint.SetBounds(152,66,124,34)
    $btnHint.Anchor = 'Top, Right'
    $btnHint.Enabled = $false
    $btnStop = New-Object Windows.Forms.Button
    $btnStop.Name = 'FfLiveStopButton'
    $btnStop.Text = 'Zatrzymaj'
    $btnStop.SetBounds(284,66,90,34)
    $btnStop.Anchor = 'Top, Right'
    $btnStop.Enabled = $false
    foreach ($control in @($btnStart,$btnHint,$btnStop)) {
        $control.FlatStyle = 'Flat'
        $control.BackColor = [Drawing.Color]::FromArgb(54,44,74)
        $control.ForeColor = [Drawing.Color]::White
        $control.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
        $control.Font = New-Object Drawing.Font('Segoe UI',9)
        $Form.Controls.Add($control)
    }
    $commands = @($state.CommandDefs | ForEach-Object { [string]$_.Id })
    $commandNames = @($state.CommandDefs | ForEach-Object { [string]$_.Name })
    $btnCancel = New-Object Windows.Forms.Button
    $btnCancel.Name = 'FfLiveCancelButton'
    $btnCancel.Text = 'Anuluj'
    $btnCancel.SetBounds(382,66,90,34)
    $btnCancel.Anchor = 'Top, Right'
    $btnCancel.Enabled = $false
    $btnCancel.FlatStyle = 'Flat'
    $btnCancel.BackColor = [Drawing.Color]::FromArgb(54,44,74)
    $btnCancel.ForeColor = [Drawing.Color]::White
    $Form.Controls.Add($btnCancel)
    $selector = New-Object Windows.Forms.ComboBox
    $selector.Name = 'FfLiveCommandSelector'
    $selector.SetBounds(480,66,190,34)
    $selector.Anchor = 'Top, Right'
    $selector.DropDownStyle = 'DropDownList'
    $selector.BackColor = [Drawing.Color]::FromArgb(36,34,46)
    $selector.ForeColor = [Drawing.Color]::White
    $selector.FlatStyle = 'Flat'
    $refreshCommandSelector = {
        $prevId = if ($selector.SelectedIndex -ge 0 -and $selector.SelectedIndex -lt $state.CommandDefs.Count) { [string]$state.CommandDefs[$selector.SelectedIndex].Id } else { '' }
        $selector.Items.Clear()
        foreach ($cmdDef in $state.CommandDefs) {
            $lbl = [string]$cmdDef.Name
            if ($cmdDef.Shortcut) { $lbl += ' (' + [string]$cmdDef.Shortcut + ')' }
            [void]$selector.Items.Add($lbl)
        }
        $selIdx = 0
        if ($prevId) {
            for ($k = 0; $k -lt $state.CommandDefs.Count; $k++) {
                if ([string]$state.CommandDefs[$k].Id -ceq $prevId) { $selIdx = $k; break }
            }
        }
        if ($selector.Items.Count -gt 0) { $selector.SelectedIndex = $selIdx }
    }.GetNewClosure()
    & $refreshCommandSelector
    $Form.Controls.Add($selector)

    $btnCommands = New-Object Windows.Forms.Button
    $btnCommands.Name = 'FfLiveCommandsButton'
    $btnCommands.Text = 'Polecenia'
    $btnCommands.SetBounds(24,106,94,28)
    $btnCommands.Anchor = 'Top, Left'
    $btnCommands.FlatStyle = 'Flat'
    $btnCommands.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnCommands.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnCommands.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
    $btnCommands.Font = New-Object Drawing.Font('Segoe UI',8.5)
    $Form.Controls.Add($btnCommands)

    $btnApiKey = New-Object Windows.Forms.Button
    $btnApiKey.Name = 'FfLiveApiKeyButton'
    $btnApiKey.Text = 'Klucz API'
    $btnApiKey.SetBounds(124,106,82,28)
    $btnApiKey.Anchor = 'Top, Left'
    $btnApiKey.FlatStyle = 'Flat'
    $btnApiKey.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnApiKey.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnApiKey.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
    $btnApiKey.Font = New-Object Drawing.Font('Segoe UI',8.5)
    $Form.Controls.Add($btnApiKey)

    $btnEmotion = New-Object Windows.Forms.Button
    $btnEmotion.Name = 'FfLiveEmotionButton'
    $btnEmotion.Text = 'Ton (opt-in)'
    $btnEmotion.SetBounds(212,106,92,28)
    $btnEmotion.Anchor = 'Top, Left'
    $btnEmotion.FlatStyle = 'Flat'
    $btnEmotion.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnEmotion.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnEmotion.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
    $btnEmotion.Font = New-Object Drawing.Font('Segoe UI',8.5)
    $Form.Controls.Add($btnEmotion)

    $btnKnowledge = New-Object Windows.Forms.Button
    $btnKnowledge.Name = 'FfLiveKnowledgeButton'
    $btnKnowledge.Text = 'Wiedza'
    $btnKnowledge.SetBounds(308,106,66,28)
    $btnKnowledge.Anchor = 'Top, Left'
    $btnKnowledge.FlatStyle = 'Flat'
    $btnKnowledge.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnKnowledge.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnKnowledge.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
    $btnKnowledge.Font = New-Object Drawing.Font('Segoe UI',8.5)
    $Form.Controls.Add($btnKnowledge)

    $chkFastMode = New-Object Windows.Forms.CheckBox
    $chkFastMode.Name = 'FfFastModeCheck'
    $chkFastMode.Text = 'Tryb szybki (1 skrót → OpenAI)'
    $chkFastMode.SetBounds(380,109,180,24)
    $chkFastMode.Anchor = 'Top, Left'
    $chkFastMode.ForeColor = [Drawing.Color]::FromArgb(215,205,245)
    $chkFastMode.Font = New-Object Drawing.Font('Segoe UI',8.5)
    $chkFastMode.Checked = $defaultFastMode
    $chkFastMode.Enabled = -not $technical
    $chkFastMode.Visible = $isDesktop
    if ($isDesktop) { $Form.Controls.Add($chkFastMode) }
    if ($DesktopMode -eq 'Live' -and -not $technical -and [string]$env:FF_FAST_MODE_CONSENT -eq '0' -and
        [string]$env:FF_STARTUP_BENCH_EXIT -ne '1' -and [string]$env:FF_NO_GUI_PROMPTS -ne '1' -and
        (Test-Path 'Function:\Read-FfUiPreferences')) {
        try {
            $savedPrefs = Read-FfUiPreferences
            if ($savedPrefs.FastModeConsented -ne $true) {
                $state.FastModeConsented = $false
            }
        } catch {}
    }

    $lblHotkeys = New-Object Windows.Forms.Label
    $lblHotkeys.Name = 'FfHotkeySummary'
    $lblHotkeys.SetBounds(524,111,146,22)
    $lblHotkeys.Anchor = 'Top, Right'
    $lblHotkeys.TextAlign = 'MiddleRight'
    $lblHotkeys.ForeColor = [Drawing.Color]::FromArgb(165,156,195)
    $lblHotkeys.Font = New-Object Drawing.Font('Segoe UI',8)
    $updateHotkeyHint = {
        $scList = @($state.CommandDefs | Where-Object { $_.Shortcut } | ForEach-Object { [string]$_.Shortcut })
        $lblHotkeys.Text = if ($scList.Count -gt 0) { 'Skróty: ' + ($scList -join ', ') } else { 'Skrót: Ctrl+Alt+7' }
    }.GetNewClosure()
    & $updateHotkeyHint
    $Form.Controls.Add($lblHotkeys)

    if ($null -ne $DesktopPreview -and $DesktopPreview.Top -lt 146) {
        $shift = 152 - $DesktopPreview.Top
        $DesktopPreview.Top = 152
        if ($DesktopPreview.Height -gt ($shift + 120)) { $DesktopPreview.Height = $DesktopPreview.Height - $shift }
    }

    $btnSlice = New-Object Windows.Forms.Button
    $btnSlice.Name = 'FfDesktopSliceBtn'
    $btnSlice.Text = 'Wyślij zaznaczenie'
    $btnSlice.SetBounds(248,475,146,34)
    $btnSlice.Anchor = 'Bottom, Right'
    $btnSlice.Visible = $isDesktop
    $btnSlice.Enabled = $false
    $btnSlice.FlatStyle = 'Flat'
    $btnSlice.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnSlice.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnSlice.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)

    $btnRestoreSlice = New-Object Windows.Forms.Button
    $btnRestoreSlice.Name = 'FfDesktopRestoreSliceBtn'
    $btnRestoreSlice.Text = 'Całość'
    $btnRestoreSlice.SetBounds(400,475,82,34)
    $btnRestoreSlice.Anchor = 'Bottom, Right'
    $btnRestoreSlice.Visible = $isDesktop
    $btnRestoreSlice.Enabled = $false
    $btnRestoreSlice.FlatStyle = 'Flat'
    $btnRestoreSlice.BackColor = [Drawing.Color]::FromArgb(42,38,58)
    $btnRestoreSlice.ForeColor = [Drawing.Color]::FromArgb(228,220,248)
    $btnRestoreSlice.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)

    $approve = New-Object Windows.Forms.Button
    $approve.Name = 'FfDesktopApprove'
    $approve.Text = if ($DesktopMode -eq 'Live') {'Wyślij do OpenAI'} else {'Zatwierdź test'}
    $approve.SetBounds(490,475,174,34)
    $approve.Anchor = 'Bottom, Right'
    $approve.Visible = $isDesktop
    $approve.Enabled = $false
    if ($isDesktop) {
        $btnStart.Text = 'Uruchom Desktop'
        $Form.Controls.AddRange(@($btnSlice,$btnRestoreSlice,$approve))
    }

    # One in-process notification; opening its full view never requests another API call.
    . (Join-Path $PSScriptRoot 'PremiumWidget.ps1')
    $popup = New-Object FfLiveHintPopup
    $popup.Text = 'Ff Assistant - podpowiedź'
    $popup.ClientSize = New-Object Drawing.Size(400,158)
    $popup.BackColor = [Drawing.Color]::FromArgb(20,21,39)
    $popup.ForeColor = [Drawing.Color]::White
    $popup.Font = New-Object Drawing.Font('Segoe UI',10)
    $popup.FormBorderStyle = 'None'
    $popup.StartPosition = 'Manual'
    $popup.ShowInTaskbar = $false
    $popup.TopMost = $true
    $popup.Location = Get-FfWidgetLocation $popup -Desktop:$isDesktop
    $popup.KeyPreview = $true
    $header=New-Object Windows.Forms.Label
    $header.Name='FfWidgetCommand';$header.Text='PODPOWIEDŹ';$header.SetBounds(16,10,310,20)
    $header.ForeColor=[Drawing.Color]::FromArgb(180,161,255);$header.Font=New-Object Drawing.Font('Segoe UI',9,[Drawing.FontStyle]::Bold)
    $resultPanel = New-Object Windows.Forms.Panel
    $resultPanel.SetBounds(16,34,368,62);$resultPanel.AutoScroll=$true;$resultPanel.BackColor=$popup.BackColor
    $resultLabel = New-Object Windows.Forms.Label
    $resultLabel.Name = 'FfLiveHintText'
    $resultLabel.Location=New-Object Drawing.Point(0,0);$resultLabel.MaximumSize=New-Object Drawing.Size(345,0);$resultLabel.AutoSize=$true;$resultLabel.UseMnemonic=$false
    $resultLabel.BackColor=$popup.BackColor;$resultLabel.Font=New-Object Drawing.Font('Segoe UI',11)
    $resultLabel.ForeColor=[Drawing.Color]::White;$resultLabel.Text=''
    $resultPanel.Controls.Add($resultLabel)
    $sourceLabel = New-Object Windows.Forms.Label
    $sourceLabel.Name = 'FfLiveHintSource';$sourceLabel.SetBounds(16,98,368,18)
    $sourceLabel.Font=New-Object Drawing.Font('Segoe UI',8);$sourceLabel.ForeColor=[Drawing.Color]::FromArgb(175,171,196);$sourceLabel.Text=''
    $copy = New-Object Windows.Forms.Button
    $copy.Name='FfLiveCopyButton';$copy.Text='Kopiuj';$copy.SetBounds(16,120,72,28)
    $full = New-Object Windows.Forms.Button
    $full.Name='FfFullResultButton';$full.Text='Pełny wynik';$full.SetBounds(94,120,104,28)
    $pin = New-Object Windows.Forms.Button
    $pin.Name='FfPinButton';$pin.Text='Odepnij';$pin.SetBounds(204,120,76,28)
    $close = New-Object Windows.Forms.Button
    $close.Name='FfCloseButton';$close.Text='Zamknij';$close.SetBounds(286,120,98,28)
    $copy.Enabled=$false;$full.Enabled=$false
    foreach ($button in @($copy,$full,$pin,$close)) {
        $button.FlatStyle='Flat';$button.ForeColor=[Drawing.Color]::White;$button.BackColor=[Drawing.Color]::FromArgb(55,44,94)
        $button.FlatAppearance.BorderColor=[Drawing.Color]::FromArgb(105,84,165);$button.Font=New-Object Drawing.Font('Segoe UI',8)
    }
    $popup.Controls.AddRange(@($header,$resultPanel,$sourceLabel,$copy,$full,$pin,$close))

    $openSafeNotionUrl = {
        param([string]$url)
        if (-not (Import-FfNotionKnowledgeModule)) { return }
        if (Test-FfSafeNotionUrl -Url $url) {
            try { Start-Process -FilePath $url } catch {}
        }
    }.GetNewClosure()

    $openExternalCalendar = {
        if ($technical) { $Status.Text = 'Opcja niedostępna w izolowanym profilu odbioru P0.'; return }
        $file = Join-Path $Root 'scripts\Start-MeetingCalendar.ps1'
        $argsText = '-NoProfile -STA -ExecutionPolicy Bypass -File "' + $file + '"'
        if ($DesktopMode -ne 'Live') { $argsText += ' -Offline' }
        Start-Process -FilePath 'powershell.exe' -ArgumentList $argsText -WindowStyle Hidden
    }.GetNewClosure()

    $openExternalCoach = {
        param([string]$HandoffB64 = '')
        $file = Join-Path $Root 'scripts\Start-MeetingCalendar.ps1'
        $argsText = '-NoProfile -STA -ExecutionPolicy Bypass -File "' + $file + '" -Coach'
        if ($DesktopMode -ne 'Live') { $argsText += ' -Offline' }
        if ($HandoffB64 -and (Test-Path 'Function:\Protect-FfCoachPendingHandoff')) {
            try { [void](Protect-FfCoachPendingHandoff -HandoffBase64 $HandoffB64) } catch {}
            Start-Process -FilePath 'powershell.exe' -ArgumentList $argsText -WindowStyle Hidden
            return
        }
        $prevHandoff = $env:FF_COACH_HANDOFF_B64
        try {
            if ($HandoffB64) { $env:FF_COACH_HANDOFF_B64 = $HandoffB64 }
            Start-Process -FilePath 'powershell.exe' -ArgumentList $argsText -WindowStyle Hidden
        } finally {
            $env:FF_COACH_HANDOFF_B64 = $prevHandoff
        }
    }.GetNewClosure()

    $openCoach = {
        param([string]$HandoffB64 = '')
        if ($state.UnifiedEditor -and $state.UnifiedEditor.ShowCoach) {
            if (-not $Form.Visible -or $state.MinimizedToTray -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) {
                $Form.Show()
                $state.MinimizedToTray = $false
                if ($Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) { $Form.WindowState = [Windows.Forms.FormWindowState]::Normal }
                $Form.Activate()
            }
            [void](& $state.UnifiedEditor.ShowCoach $HandoffB64)
            return
        }
        & $openExternalCoach $HandoffB64
    }.GetNewClosure()

    $openCalendar = {
        if ($technical) { $Status.Text = 'Opcja niedostępna w izolowanym profilu odbioru P0.'; return }
        if ($state.UnifiedEditor) {
            if (-not $Form.Visible -or $state.MinimizedToTray -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) {
                $Form.Show()
                $state.MinimizedToTray = $false
                if ($Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) { $Form.WindowState = [Windows.Forms.FormWindowState]::Normal }
                $Form.Activate()
            }
            [void](& $state.UnifiedEditor.ShowCalendar)
            return
        }
        & $openExternalCalendar
    }.GetNewClosure()
    $wpfNotice = New-FfWpfNotification -Deferred:($DesktopMode -eq 'Live' -and !$Form.Visible) -OnCalendar $openCalendar -OnCoach $openCoach -Desktop:$isDesktop -AutoHideSeconds 14 -OnCopy ({
        if ($state.OnCopyBridge) { & $state.OnCopyBridge }
    }.GetNewClosure()) -OnFullResult ({
        if ($state.OnFullBridge) { & $state.OnFullBridge }
    }.GetNewClosure()) -OnAutoAction ({
        param([string]$action)
        if ($state.OnAutoControl) { & $state.OnAutoControl $action }
    }.GetNewClosure()) -OnFreshCapture ({
        param([bool]$preview = $false)
        if ($state.OnRefreshBridge) { & $state.OnRefreshBridge $preview }
    }.GetNewClosure()) -OnSwitchCommand ({
        param([string]$cid)
        if ($state.OnSwitchBridge) { & $state.OnSwitchBridge $cid }
    }.GetNewClosure()) -OnOpenNotionUrl ({
        param([string]$u)
        & $openSafeNotionUrl $u
    }.GetNewClosure()) -OnErrorAction ({
        param([string]$aid)
        if ($null -ne $state.InvokeFixFn -and $aid) { & $state.InvokeFixFn $aid }
    }.GetNewClosure()) -OnSubmitAdHoc ({
        param([string]$promptText, [bool]$useNotion = $false, [bool]$followUp = $false, [bool]$notionOnly = $false)
        if ($null -ne $state.SubmitCardAdHocFn) { & $state.SubmitCardAdHocFn $promptText $useNotion $followUp $notionOnly }
    }.GetNewClosure()) -OnQuickSaveNotion ({
        param([string]$cardTitle = '', [string]$cardBody = '')
        $saveTitle = if ($state.LastCommandTitle) { [string]$state.LastCommandTitle } elseif ($cardTitle) { $cardTitle } else { 'Ustalenie ze spotkania' }
        $saveMd = if ($state.LastMarkdown) { [string]$state.LastMarkdown } elseif ($state.LastAnswer) { [string]$state.LastAnswer } else { [string]$cardBody }
        if ($saveMd -and $null -ne $state.OpenNotionWritePreviewFn) { & $state.OpenNotionWritePreviewFn $saveTitle $saveMd ([string]$state.NotionClient) }
    }.GetNewClosure()) -OnRequestTitles ({
        param([string]$prefix = '')
        if (-not $state.Connected -or $state.Stopping -or $null -eq $state.SendCommandFn) { return }
        $opId = [Guid]::NewGuid().ToString('N')
        $state.LastTitlesOpId = $opId
        $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$prefix))
        [void](& $state.SendCommandFn ('notion-titles ' + $opId + ' ' + $b64))
    }.GetNewClosure()) -OnInstantLookup ({
        param([string]$qText = '')
        if (-not $state.Connected -or $state.Stopping -or $null -eq $state.SendCommandFn -or [string]::IsNullOrWhiteSpace($qText)) { return }
        $opId = [Guid]::NewGuid().ToString('N')
        $state.LastInstantOpId = $opId
        $state.LastInstantQuery = $qText
        $payload = ConvertTo-Json -Compress -InputObject @{ query = $qText; client = [string]$state.NotionClient }
        $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))
        [void](& $state.SendCommandFn ('notion-instant ' + $opId + ' ' + $b64))
    }.GetNewClosure()) -OnOpenNotionOutline ({
        param([string]$pageId = '', [string]$docTitle = '', [string]$fallbackUrl = '')
        if ($state.Connected -and -not $state.Stopping -and $null -ne $state.SendCommandFn -and ($pageId -or $docTitle)) {
            $opId = [Guid]::NewGuid().ToString('N')
            $state.LastOutlineOpId = $opId
            $payload = ConvertTo-Json -Compress -InputObject @{ pageId = $pageId; title = $docTitle }
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))
            [void](& $state.SendCommandFn ('notion-outline ' + $opId + ' ' + $b64))
        } elseif ($fallbackUrl) {
            & $openSafeNotionUrl $fallbackUrl
        }
    }.GetNewClosure()) -OnHistoryStep ({
        param([int]$delta)
        if ($null -ne $state.OnHistoryBridge) { & $state.OnHistoryBridge $delta }
    }.GetNewClosure()) -OnSelectAmbiguousClient ({
        param([string]$cand)
        if ($null -ne $state.SelectAmbiguousClientFn) { & $state.SelectAmbiguousClientFn $cand }
    }.GetNewClosure()) -OnBoundaryDecision ({
        param([string]$bid, [string]$answer)
        if ($null -ne $state.DecideBoundaryFn) { & $state.DecideBoundaryFn $bid $answer }
    }.GetNewClosure()) -OnClose ({
        if ($state.Closing -or $Form.IsDisposed) { return }
        if ($state.PendingBoundaryId -and $null -ne $state.DecideBoundaryFn) {
            & $state.DecideBoundaryFn ([string]$state.PendingBoundaryId) 'cancel'
            return
        }
        $hasInFlight = (($isDesktop -and $state.DesktopRequest) -or ($state.Connected -and $state.ActiveHint -and -not $state.CancelRequested))
        if ($hasInFlight -and $btnCancel.Enabled) {
            $btnCancel.PerformClick()
        }
    }.GetNewClosure())
    & $wpfNotice.SetCommands $state.CommandDefs ([string]$state.CommandDefs[0].Id) $false
    & $wpfNotice.SetActionShortcuts $state.ActionShortcuts
    $state.PrepareNoticeFn = $wpfNotice.Prepare
    $state.SetWidgetOrder = $wpfNotice.SetOrder
    $Form.Tag = @{ WpfNotification = $wpfNotice; ConfigPath = $commandsConfigPath }

    $resetStream = {
        $state.StreamText = ''
        $state.StreamSeq = 0
        $state.StreamTitle = ''
        $state.StreamSource = ''
        $state.StreamTruncated = $false
    }.GetNewClosure()

    # Record successful visible widget updates separately from token arrival.
    $recordStreamUpdate = {
        param([string]$id)
        if (!$id -or !$traces.ContainsKey($id) -or !$traceMeta.ContainsKey($id) -or !(& $wpfNotice.IsShown)) { return }
        $entry=$traceMeta[$id]
        $at=$traces[$id].Elapsed.TotalMilliseconds
        if ($null -eq $entry.first_visible_ms) { $entry.first_visible_ms=$at }
        if ($null -ne $entry.previous_update_ms) {
            $entry.max_update_gap_ms=[Math]::Max([double]$entry.max_update_gap_ms,($at-$entry.previous_update_ms))
        }
        $entry.previous_update_ms=$at
    }.GetNewClosure()
    $presentStreamNotice = {
        param(
            [string]$Title = 'FF Assistant',
            [string]$Body = '',
            [string]$Source = '',
            [string]$ActiveCommandId = ''
        )
        $header.Text = $Title
        $resultLabel.Text = $Body
        $sourceLabel.Text = $Source
        $copy.Enabled = $false
        $full.Enabled = $false
        & $wpfNotice.SetStream $Title $Body $Source $ActiveCommandId
        if (-not (& $wpfNotice.IsShown)) { & $wpfNotice.Present }
    }.GetNewClosure()

    $presentNotice = {
        param(
            [string]$Title = 'FF Assistant',
            [string]$Body = '',
            [string]$Source = '',
            [bool]$CanCopy = $false,
            [bool]$Copied = $false,
            [bool]$Busy = $false,
            [string]$ActiveCommandId = '',
            [bool]$AllowSwitch = $false,
            [bool]$CanFull = $false,
            [object[]]$NotionSources = @(),
            [object[]]$NotionConflicts = @(),
            [string]$ErrorActionId = '',
            [string]$ErrorActionLabel = ''
        )
        $header.Text = $Title
        $resultLabel.Text = $Body
        $sourceLabel.Text = $Source
        $copy.Enabled = $CanCopy
        $full.Enabled = ($CanCopy -or $CanFull)
        & $wpfNotice.SetState $Title $Body $Source $CanCopy $Copied $Busy $ActiveCommandId $AllowSwitch $CanFull $NotionSources $NotionConflicts $ErrorActionId $ErrorActionLabel
        & $wpfNotice.Present
    }.GetNewClosure()

    $dismissNotice = {
        & $wpfNotice.Dismiss
        $popup.Dismiss()
    }.GetNewClosure()

    $applyResponsiveLayout = {
        if ($state.LayoutApplied) { return }
        if ($Form.ClientSize.Width -lt 680) { return }
        $state.LayoutApplied = $true
        $dpiScale = 1.0
        try {
            $g = $Form.CreateGraphics()
            try { $dpiScale = [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() }
        } catch {}
        $wa = [Windows.Forms.Screen]::FromControl($Form).WorkingArea
        $Form.SuspendLayout()
        $Form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
        $Form.MinimumSize = [Drawing.Size]::Empty
        $Form.ClientSize = New-Object Drawing.Size(840, 560)

        $badgeCtrl = $null
        $instrCtrl = $null
        $exportCtrl = $null
        foreach ($ctrl in @($Form.Controls)) {
            if ($ctrl -is [Windows.Forms.Label] -and $ctrl.Text -eq 'TRYB TESTOWY') { $badgeCtrl = $ctrl }
            elseif ($ctrl -is [Windows.Forms.Label] -and $ctrl -ne $Status -and $ctrl -ne $lblHotkeys -and $ctrl.Top -ge 110 -and $ctrl.Top -le 150) { $instrCtrl = $ctrl }
            elseif ($ctrl -is [Windows.Forms.Button] -and $ctrl.Text -eq 'Eksportuj pomiary') { $exportCtrl = $ctrl }
        }

        $anchors = @{}
        foreach ($c in @($btnStart,$btnHint,$btnStop,$btnCancel,$selector,$btnCommands,$btnApiKey,$btnEmotion,$btnKnowledge,$lblHotkeys,$Status,$chkFastMode,$btnSlice,$btnRestoreSlice,$approve,$DesktopPreview,$badgeCtrl,$instrCtrl,$exportCtrl)) {
            if ($null -ne $c) { $anchors[$c] = $c.Anchor; $c.Anchor = 'Top, Left' }
        }

        $btnStart.SetBounds(24, 66, 148, 34)
        $btnHint.SetBounds(180, 66, 122, 34)
        $btnStop.SetBounds(310, 66, 102, 34)
        $btnCancel.SetBounds(420, 66, 90, 34)
        $selector.SetBounds(518, 66, 298, 34)
        $btnCommands.SetBounds(24, 108, 92, 28)
        $btnApiKey.SetBounds(122, 108, 82, 28)
        $btnEmotion.SetBounds(210, 108, 88, 28)
        $btnKnowledge.SetBounds(304, 108, 72, 28)
        if ($isDesktop) { $chkFastMode.SetBounds(384, 110, 198, 24) }
        $lblHotkeys.SetBounds(588, 111, 228, 22)
        if ($null -ne $badgeCtrl) { $badgeCtrl.SetBounds(668, 22, 148, 24) }
        if ($null -ne $instrCtrl) { $instrCtrl.SetBounds(24, 142, 792, 22) }
        if ($null -ne $DesktopPreview) { $DesktopPreview.SetBounds(24, 170, 792, 232) }
        $Status.SetBounds(24, 414, 792, 48)
        if ($isDesktop) {
            $btnSlice.SetBounds(288, 480, 174, 38)
            $btnRestoreSlice.SetBounds(470, 480, 126, 38)
            $approve.SetBounds(612, 480, 204, 38)
        }
        if ($null -ne $exportCtrl) { $exportCtrl.SetBounds(24, 480, 236, 38) }

        if ($dpiScale -gt 1.01) {
            $Form.ClientSize = New-Object Drawing.Size([int][Math]::Round(840 * $dpiScale), [int][Math]::Round(560 * $dpiScale))
            foreach ($ctrl in @($Form.Controls)) {
                $ctrl.SetBounds(
                    [int][Math]::Round($ctrl.Left * $dpiScale),
                    [int][Math]::Round($ctrl.Top * $dpiScale),
                    [int][Math]::Round($ctrl.Width * $dpiScale),
                    [int][Math]::Round($ctrl.Height * $dpiScale)
                )
            }
        }

        $btnStart.Anchor = 'Top, Left'
        $btnHint.Anchor = 'Top, Left'
        $btnStop.Anchor = 'Top, Left'
        $btnCancel.Anchor = 'Top, Left'
        $selector.Anchor = 'Top, Left, Right'
        $btnCommands.Anchor = 'Top, Left'
        $btnApiKey.Anchor = 'Top, Left'
        $btnEmotion.Anchor = 'Top, Left'
        $btnKnowledge.Anchor = 'Top, Left'
        if ($isDesktop) {
            $chkFastMode.Anchor = 'Top, Left'
            $btnSlice.Anchor = 'Bottom, Right'
            $btnRestoreSlice.Anchor = 'Bottom, Right'
            $approve.Anchor = 'Bottom, Right'
        }
        $lblHotkeys.Anchor = 'Top, Left, Right'
        if ($null -ne $badgeCtrl) { $badgeCtrl.Anchor = 'Top, Right' }
        if ($null -ne $instrCtrl) { $instrCtrl.Anchor = 'Top, Left, Right' }
        if ($null -ne $DesktopPreview) { $DesktopPreview.Anchor = 'Top, Bottom, Left, Right' }
        $Status.Anchor = 'Bottom, Left, Right'
        if ($null -ne $exportCtrl) { $exportCtrl.Anchor = 'Bottom, Left' }

        $targetW = [int][Math]::Min(($wa.Width - 40), $Form.ClientSize.Width)
        $targetH = [int][Math]::Min(($wa.Height - 48), $Form.ClientSize.Height)
        $minW = [int][Math]::Min($targetW, [Math]::Round(760 * $dpiScale))
        $minH = [int][Math]::Min($targetH, [Math]::Round(520 * $dpiScale))
        $Form.MinimumSize = New-Object Drawing.Size($minW, $minH)
        if ($Form.ClientSize.Width -ne $targetW -or $Form.ClientSize.Height -ne $targetH) {
            $Form.ClientSize = New-Object Drawing.Size($targetW, $targetH)
        }
        $Form.ResumeLayout($true)
        if ($isDesktop -and $wa.Width -gt ($Form.Width + 100)) {
            $Form.Location = New-Object Drawing.Point(($wa.Left + 36), [Math]::Max($wa.Top + 48, [int]($wa.Top + ($wa.Height - $Form.Height) / 2)))
        }
    }.GetNewClosure()

    if ($Form.Visible) {
        & $applyResponsiveLayout
        & $wpfNotice.Prepare
    } else {
        $Form.Add_Shown({
            if ($null -eq $state.UiShownMs) {
                $state.UiShownMs = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.StartupT0Ms)
            }
            & $applyResponsiveLayout
            $prepTimer = New-Object Windows.Forms.Timer
            $prepTimer.Interval = if ($DesktopMode -eq 'Live') { 1800 } else { 40 }
            $prepTimer.Tag = @{ Form = $Form; State = $state }
            $prepTimer.Add_Tick({
                param($s, $e)
                $null = $e
                $ctx = $s.Tag
                try { $s.Stop(); $s.Dispose() } catch {}
                if ($null -ne $ctx -and -not $ctx.Form.IsDisposed -and -not $ctx.State.Closing -and $null -ne $ctx.State.PrepareNoticeFn) {
                    & $ctx.State.PrepareNoticeFn
                }
            })
            $prepTimer.Start()
        }.GetNewClosure())
    }

    # Friendly, non-sensitive Polish labels; raw internal error codes stay in logs only.
    $errorMessages = @{
        busy = 'Podpowiedź jest już przygotowywana.'
        cooldown = 'Odczekaj chwilę przed następną podpowiedzią.'
        quota_exceeded = 'Wykorzystano limit podpowiedzi w tej sesji.'
        empty_context = 'Brak tekstu spotkania do analizy.'
        not_ready = 'Połączenie nie jest jeszcze gotowe.'
        stale_context = 'Nie można już potwierdzić poprzedniego fragmentu. Wybierz „Podgląd”, aby sprawdzić aktualną treść.'
        cancelled = 'Podpowiedź została anulowana.'
        ai_unavailable = 'Usługa AI nie odpowiada. Spróbuj ponownie.'
        ai_unauthorized = 'OpenAI odrzuciło dostęp. Sprawdź klucz i uprawnienia projektu.'
        ai_rate_limited = 'Przekroczono limit zapytań OpenAI (429). Odczekaj chwilę i spróbuj ponownie.'
        ai_timeout = 'OpenAI nie odpowiedziało w limicie czasu. Spróbuj ponownie.'
        ai_quota_exhausted = 'Na koncie OpenAI skończyły się środki. Uzupełnij płatności w OpenAI albo korzystaj z sugestii lokalnych (bez AI).'
        ai_disabled = 'Analiza AI jest wyłączona w tej sesji.'
        live_paused = 'Live jest wstrzymany: nic nie zostało wysłane. Wznów Live, aby poprosić o podpowiedź.'
        openai_key_required = 'Brak klucza API OpenAI. Dodaj klucz w ustawieniach FF Assistant.'
        budget_unavailable = 'Lokalny licznik kosztów jest niedostępny. Żądanie wstrzymane.'
        budget_rate_limit = 'Osiągnięto limit zapytań. Spróbuj później.'
        budget_cost_limit = 'Osiągnięto limit kosztów spotkania lub dnia.'
        budget_input_too_large = 'Fragment jest za długi dla bezpiecznej rezerwacji kosztu.'
        pricing_unavailable = 'Brak aktualnego cennika modelu. Analiza wstrzymana.'
        emotion_opt_in_required = 'Analiza tonu wymaga jawnej zgody opt-in.'
        emotion_invalid_input = 'Fragment jest pusty lub zbyt długi do analizy tonu.'
        emotion_invalid_response = 'Nie udało się zweryfikować odpowiedzi analizy tonu.'
        emotion_diagnostic_rejected = 'Odrzucono wynik naruszający regułę braku diagnoz psychologicznych.'
        emotion_prompt_leak_rejected = 'Odrzucono odpowiedź naruszającą izolację promptu lub sekretów.'
        emotion_action_rejected = 'Odrzucono niedozwoloną próbę wywołania akcji lub kodu z transkrypcji.'
        notion_unauthorized = 'Notion odrzuciło dostęp (401/403). Wykluczono nieaktualne dane; sprawdź token i uprawnienia strony.'
        notion_unavailable = 'Nie udało się połączyć z Notion.'
        notion_token_required = 'Brak tokena Notion. Otwórz Wiedza (Notion) i zapisz token integracji w DPAPI.'
        notion_no_sources = 'Brak dozwolonych źródeł na allowliście Notion. Dodaj stronę lub bazę w Wiedza (Notion).'
        notion_ambiguous_client = 'Niejednoznaczny klient w Notion — wybierz właściwego klienta w oknie Wiedza (Notion).'
        stale_notion_index = 'Indeks Notion zmienił się lub utracił ważność podczas zapytania. Spróbuj ponownie.'
        configuration_changed = 'Konfiguracja Notion uległa zmianie — zsynchronizuj źródła lub sprawdź wybór.'
        notion_timeout = 'Notion nie odpowiedział w limicie czasu. Spróbuj ponownie.'
        notion_not_found = 'Nie znaleziono wskazanego zasobu Notion (sprawdź udostępnienie przez Connections).'
        notion_sync_incomplete = 'Synchronizacja Notion została przerwana lub była niepełna (zachowano bezpieczny stan).'
        notion_oversized_response = 'Odpowiedź Notion przekroczyła bezpieczny limit rozmiaru.'
        notion_request_failed = 'Błąd zapytania do Notion API. Spróbuj ponownie.'
        notion_invalid_pagination = 'Notion zwróciło nieprawidłową paginację — przerwano bezpiecznie.'
        notion_write_permission_denied = 'Integracja Notion nie ma uprawnień zapisu (Insert/Update content). Włącz je w ustawieniach integracji Notion.'
        notion_target_not_found = 'Nie znaleziono wskazanej strony lub bazy docelowej w Notion (sprawdź udostępnienie przez Connections).'
        notion_write_validation_error = 'Notion odrzuciło format zapisu docelowej bazy/strony.'
        notion_write_failed = 'Nie udało się zapisać notatki w Notion.'
        notion_target_required = 'Wybierz lub wklej poprawny cel zapisu (ID/URL strony lub bazy Notion).'
        notion_empty_write_content = 'Treść do zapisu w Notion jest pusta.'
        notion_rate_limited = 'Notion ograniczyło liczbę żądań (429). Odczekaj chwilę i spróbuj ponownie.'
        command_failed = 'Nie udało się wykonać polecenia.'
        unknown_command = 'Nieznane polecenie.'
        invalid_command = 'Niepoprawne polecenie.'
        oversized_command = 'Polecenie jest zbyt długie.'
        unknown_error = 'Nie udało się przygotować podpowiedzi.'
    }
    $statusMessages = @{
        connecting = 'Nawiązuję połączenie…'
        reconnecting = 'Ponawiam połączenie…'
        degraded = 'Możliwa luka w transkrypcji. Zatrzymaj i uruchom ponownie sesję.'
        error = 'Wystąpił błąd połączenia.'
        stopped = 'Sesja zakończona.'
    }

    $hotkey = New-Object -TypeName FfLiveHotkeyFilter -ArgumentList @($Form.Handle)
    [Windows.Forms.Application]::AddMessageFilter($hotkey)
    $setCalendarShortcut = {
        $spec = & $parseShortcut ([string]$state.ActionShortcuts.openCalendar)
        if ($spec -and @($state.CommandDefs | Where-Object { $_.Shortcut -ieq $state.ActionShortcuts.openCalendar }).Count -gt 0) {
            [void]$hotkey.SetCalendar(0,0)
            $Status.Text = 'Skrót kalendarza jest przypisany do polecenia. Zmień go w edytorze.'
        } elseif ($spec) {
            if (-not $hotkey.SetCalendar([uint32]$spec.mods, [uint32]$spec.vk)) { $Status.Text = 'Skrot kalendarza jest zajety.' }
        } else { [void]$hotkey.SetCalendar(0,0) }
    }.GetNewClosure()
    & $setCalendarShortcut
    $mouseHook = New-Object -TypeName FfMouseButtonHook -ArgumentList @($Form)
    $state.MouseHook = $mouseHook
    $poll = New-Object Windows.Forms.Timer
    $poll.Interval = 100
    # Prune on startup and periodically while the assistant is running. Nothing
    # is scheduled while it is closed; the next start catches up.
    $historyRetentionTimer = New-Object Windows.Forms.Timer
    $historyRetentionTimer.Interval = 5000
    $historyRetentionTimer.Add_Tick({
        $historyRetentionTimer.Interval = 3600000
        try {
            if (Get-Command Get-FfLocalHistoryEntries -CommandType Function -ErrorAction SilentlyContinue) {
                $historyPaths = Get-FfLocalHistoryPaths -BaseDir $state.LocalHistoryDir
                [void](Get-FfLocalHistoryEntries -DataPath $historyPaths.DataPath -SettingsPath $historyPaths.SettingsPath)
            }
        } catch { }
    }.GetNewClosure())
    $historyRetentionTimer.Start()

    $finishTrace = {
        param([string]$id, [string]$outcome, $timing, $atArrival, $atPresent)
        if (-not $measure -or -not $id -or -not $traces.ContainsKey($id)) {
            if ($id -and $traceMeta.ContainsKey($id)) { $traceMeta.Remove($id) }
            return
        }
        $watch = $traces[$id]
        $traces.Remove($id)
        $meta = $null
        if ($traceMeta.ContainsKey($id)) { $meta = $traceMeta[$id]; $traceMeta.Remove($id) }
        try {
            $row = [ordered]@{
                operation_id = $id; mode = $latencyMode; outcome = $outcome
                recorded_at_utc = [DateTime]::UtcNow.ToString('o')
                click_to_busy_card_ms = $null
                shortcut_ready_ms = $null; focus_check_ms = $null
                click_to_capture_ms = $null; capture_ms = $null; restore_ms = $null
                worker_spawn_ms = $null; observe_ms = $null; expand_ms = $null
                tab_switch_ms = $null; read_ms = $null; settle_ms = $null
                obs_count = $null; reader = $null
                worker_to_snapshot_ms = $null; snapshot_ms = $null; retrieval_ms = $null
                budget_reserve_ms = $null; headers_ms = $null; generation_ms = $null; ttft_ms = $null; budget_settle_ms = $null
                socket_reused = $null
                worker_ms = $null; bridge_ms = $null
                clipboard_ms = $null; present_ms = $null; card_paint_ms = $null; full_paint_ms = $null
                capture_age_ms = $null; transcript_age_ms = $null
                click_to_first_token_ms = $null; click_to_widget_ms = $null
                click_to_first_visible_ms = $null; max_widget_gap_ms = $null
                click_to_terminal_ms = [Math]::Round($watch.Elapsed.TotalMilliseconds, 3)
                app_cpu_ms = $null; app_working_set_mb = $null; worker_working_set_mb = $null
                max_chunk_gap_ms = $null; max_text_gap_ms = $null; max_loop_lag_ms = $null
                max_ui_delay_ms = if ($null -ne $meta -and $null -ne $meta.first_token_ms) { $state.MaxUiDelayMs } else { $null }
                capture_diag = $null
                ai_diag = $null
            }
            foreach ($key in @('capture_ms','restore_ms','worker_spawn_ms','observe_ms','expand_ms','tab_switch_ms','read_ms','settle_ms','obs_count','context_ms','retrieval_ms','worker_to_snapshot_ms','snapshot_ms','budget_reserve_ms','headers_ms','generation_ms','ttft_ms','max_chunk_gap_ms','max_text_gap_ms','max_loop_lag_ms','budget_settle_ms','worker_ms','api_attempts','input_tokens','output_tokens','reasoning_tokens','worker_working_set_mb')) {
                if ($null -eq $timing) { break }
                $value = $timing.$key
                if (($value -is [double] -or $value -is [decimal] -or $value -is [int] -or $value -is [long]) -and
                    $value -ge 0 -and $value -le 120000) { $row[$key] = [Math]::Round([double]$value, 3) }
            }
            # Leave transcript_age_ms unknown unless the source explicitly confirms a reliable utterance end timestamp.
            if ($null -ne $timing -and $timing.PSObject.Properties['transcript_age_known'] -and $timing.transcript_age_known -eq $true -and
                $timing.PSObject.Properties['transcript_age_ms'] -and
                ($timing.transcript_age_ms -is [double] -or $timing.transcript_age_ms -is [decimal] -or $timing.transcript_age_ms -is [int] -or $timing.transcript_age_ms -is [long]) -and
                [double]$timing.transcript_age_ms -ge 0 -and [double]$timing.transcript_age_ms -le 3600000) {
                $row['transcript_age_ms'] = [Math]::Round([double]$timing.transcript_age_ms, 3)
            }
            if ($null -ne $timing -and $timing.PSObject.Properties['socket_reused'] -and $timing.socket_reused -is [bool]) {
                $row['socket_reused'] = [bool]$timing.socket_reused
            }
            if ($null -ne $timing -and $timing.PSObject.Properties['reader'] -and $timing.reader -is [string] -and $timing.reader) {
                $row['reader'] = [string]$timing.reader
            }
            if ($null -ne $timing -and $timing.PSObject.Properties['diag'] -and $timing.diag -is [string] -and $timing.diag -match '^[A-Za-z0-9_:=;,.-]{1,300}$') {
                $row['capture_diag'] = [string]$timing.diag
            }
            if ($null -ne $timing -and $timing.PSObject.Properties['ai_diag'] -and
                [string]$timing.ai_diag -cin @('empty_answer','invalid_answer','short_answer_too_long','full_answer_too_long',
                  'incomplete_response','oversized_response','openai_request_failed','ECONNRESET','ECONNREFUSED',
                  'ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE','other_error')) {
                $row['ai_diag'] = [string]$timing.ai_diag
            }
            if ($null -ne $row.capture_ms) {
                $spawnPart = if ($null -ne $row.worker_spawn_ms) { [double]$row.worker_spawn_ms } else { 0.0 }
                $row.click_to_capture_ms = [Math]::Round(($spawnPart + [double]$row.capture_ms), 3)
            }
            if ($null -ne $meta) {
                if ($null -ne $meta.busy_ms) { $row.click_to_busy_card_ms = [Math]::Round([double]$meta.busy_ms, 3) }
                if ($null -ne $meta.shortcut_ready_ms) { $row.shortcut_ready_ms = [Math]::Round([double]$meta.shortcut_ready_ms, 3) }
                if ($null -ne $meta.focus_check_ms) { $row.focus_check_ms = [Math]::Round([double]$meta.focus_check_ms, 3) }
                if ($null -ne $meta.clipboard_ms) { $row.clipboard_ms = [Math]::Round([double]$meta.clipboard_ms, 3) }
                if ($null -ne $meta.card_paint_ms) { $row.card_paint_ms = [Math]::Round([double]$meta.card_paint_ms, 3) }
                if ($null -ne $meta.full_paint_ms) { $row.full_paint_ms = [Math]::Round([double]$meta.full_paint_ms, 3) }
                if ($null -ne $meta.capture_age_ms) { $row.capture_age_ms = [Math]::Round([double]$meta.capture_age_ms, 3) }
                if ($null -ne $meta.first_visible_ms) { $row.click_to_first_visible_ms = [Math]::Round($meta.first_visible_ms,3) }
                if ($null -ne $meta.max_update_gap_ms) { $row.max_widget_gap_ms = [Math]::Round($meta.max_update_gap_ms,3) }
                if ($null -ne $meta.first_token_ms) { $row.click_to_first_token_ms = [Math]::Round([double]$meta.first_token_ms, 3) }
            }
            try {
                $procNow = [System.Diagnostics.Process]::GetCurrentProcess()
                $row.app_working_set_mb = [Math]::Round(($procNow.WorkingSet64 / 1MB), 3)
                if ($null -ne $meta -and $null -ne $meta.start_cpu_ms) {
                    $row.app_cpu_ms = [Math]::Round([Math]::Max(0.0, ($procNow.TotalProcessorTime.TotalMilliseconds - [double]$meta.start_cpu_ms)), 3)
                }
            } catch {}
            if ($null -ne $atArrival -and $null -ne $row.worker_ms -and $atArrival -ge $row.worker_ms) {
                $row.bridge_ms = [Math]::Round($atArrival - $row.worker_ms, 3)
            }
            if ($outcome -eq 'shown' -and $null -ne $atArrival -and $null -ne $atPresent) {
                $row.present_ms = [Math]::Round($atPresent - $atArrival, 3)
                $row.click_to_widget_ms = [Math]::Round($atPresent, 3)
            }
            if ($LatencySamples.Count -ge 500) { $LatencySamples.RemoveAt(0) }
            $LatencySamples.Add([pscustomobject]$row)
        } catch {
            # A failed diagnostic sample must never interfere with hints.
        }
    }.GetNewClosure()

    if ($measure -and $env:FF_LATENCY -eq '1') {
        $export = New-Object Windows.Forms.Button
        $export.Text = 'Eksportuj pomiary'
        $export.SetBounds(20,475,235,40)
        $export.Anchor = 'Bottom, Left'
        $export.ForeColor = [Drawing.Color]::Black
        $Form.Controls.Add($export)
        $export.Add_Click({
            if ($LatencySamples.Count -eq 0) { $Status.Text = 'Brak zakończonych pomiarów.'; return }
            if ($null -ne $state.ExportTask) { return }
            $dialog = New-Object Windows.Forms.SaveFileDialog
            try {
                $dialog.Filter = 'Pomiary JSON (*.json)|*.json'
                $dialog.FileName = 'ff-assistant-pomiary.json'
                if ($dialog.ShowDialog($Form) -ne 'OK') { return }
                $json = ConvertTo-Json -InputObject ($LatencySamples.ToArray()) -Depth 3
                $state.ExportTask = [FfLatencyExport]::Save($dialog.FileName, $json)
            } catch { $Status.Text = 'Nie udało się zapisać pomiarów.' }
            finally { $dialog.Dispose() }
        }.GetNewClosure())
    }

    $showLiveConfirm = {
        param(
            [string]$Title,
            [string]$Message,
            [string]$Tone = 'Question',
            [string]$YesLabel = 'Tak',
            [string]$NoLabel = 'Anuluj'
        )
        if (Get-Command Show-FfWpfConfirmDialog -CommandType Function -ErrorAction SilentlyContinue) {
            return ((Show-FfWpfConfirmDialog -OwnerForm $Form -Title $Title -Message $Message -Buttons 'YesNo' -Tone $Tone -YesLabel $YesLabel -NoLabel $NoLabel) -ceq 'Yes')
        }
        $wfIcon = switch ($Tone) { 'Warning' { [Windows.Forms.MessageBoxIcon]::Warning } 'Danger' { [Windows.Forms.MessageBoxIcon]::Warning } default { [Windows.Forms.MessageBoxIcon]::Information } }
        return ([Windows.Forms.MessageBox]::Show($Form, $Message, $Title, [Windows.Forms.MessageBoxButtons]::YesNo, $wfIcon) -eq [Windows.Forms.DialogResult]::Yes)
    }.GetNewClosure()
    $state.ShowLiveConfirmFn = $showLiveConfirm

    $syncCardHistoryControls = {
        if ($state.AnswerHistory.Count -le 0 -or $state.HistoryIndex -lt 0) {
            & $wpfNotice.SetHistory 0 0
        } else {
            & $wpfNotice.SetHistory ($state.HistoryIndex + 1) $state.AnswerHistory.Count @($state.AnswerHistory)
        }
    }.GetNewClosure()

    $clearAnswerHistory = {
        $state.AnswerHistory.Clear()
        $state.HistoryIndex = -1
        & $syncCardHistoryControls
    }.GetNewClosure()

    $recordAnswerHistory = {
        param(
            [string]$Title,
            [string]$Answer,
            [string]$Markdown,
            [string]$Source,
            [string]$CommandId,
            [bool]$AllowSwitch,
            [bool]$CanCopy,
            [bool]$CanFull,
            [object[]]$NotionSources = @(),
            [object[]]$NotionConflicts = @(),
            [string]$NotionClient = ''
        )
        if (-not $CanCopy -and -not $CanFull) { return }
        if ([string]::IsNullOrWhiteSpace($Answer) -and [string]::IsNullOrWhiteSpace($Markdown)) { return }
        $entry = [pscustomobject]@{
            Title = $Title
            Answer = $Answer
            Markdown = $Markdown
            Source = $Source
            CommandId = $CommandId
            Time = (Get-Date -Format 'HH:mm')
            Incremental = $state.IncrementalCard
            Fireflies = $state.CapturedFromFireflies
            Instruction = $(if ($CommandId -eq 'adhoc') { $state.LastAdHocInstruction })
            Role = $state.LastAdHocRole
            UseNotion = $state.LastAdHocUseNotion
            AllowSwitch = $AllowSwitch
            CanCopy = $CanCopy
            CanFull = $CanFull
            NotionSources = @($NotionSources)
            NotionConflicts = @($NotionConflicts)
            NotionClient = $NotionClient
        }
        if ($state.AnswerHistory.Count -ge 20) {
            $state.AnswerHistory.RemoveAt(0)
        }
        [void]$state.AnswerHistory.Add($entry)
        $state.HistoryIndex = $state.AnswerHistory.Count - 1
        if (Get-Command Add-FfLocalHistoryEntry -CommandType Function -ErrorAction SilentlyContinue) {
            try {
                $histPaths = Get-FfLocalHistoryPaths -BaseDir $state.LocalHistoryDir
                [void](Add-FfLocalHistoryEntry -CommandId $CommandId -Title $Title -AnswerText $Answer -MarkdownText $Markdown -SourceLabel $Source -DataPath $histPaths.DataPath -SettingsPath $histPaths.SettingsPath)
            } catch {}
        }
    }.GetNewClosure()

    $navigateHistory = {
        param([int]$delta)
        if ($state.ActiveHint -or $state.DesktopRequest -or $state.AnswerHistory.Count -le 1) { return }
        $nextIdx = [Math]::Max(0, [Math]::Min(($state.AnswerHistory.Count - 1), ($state.HistoryIndex + $delta)))
        if ($nextIdx -eq $state.HistoryIndex -or $nextIdx -lt 0 -or $nextIdx -ge $state.AnswerHistory.Count) { return }
        $state.HistoryIndex = $nextIdx
        $item = $state.AnswerHistory[$nextIdx]
        $state.LastCommandId = [string]$item.CommandId
        $state.IncrementalCard = $item.Incremental
        $state.CapturedFromFireflies = $item.Fireflies
        $state.LastAdHocInstruction = [string]$item.Instruction
        $state.LastAdHocRole = $item.Role
        $state.LastAdHocUseNotion = $item.UseNotion
        $state.LastCommandTitle = [string]$item.Title
        $state.LastAnswer = [string]$item.Answer
        $state.LastMarkdown = [string]$item.Markdown
        $state.LastSourceLabel = [string]$item.Source
        $state.NotionSources = @($item.NotionSources)
        $state.NotionConflicts = @($item.NotionConflicts)
        $state.NotionClient = [string]$item.NotionClient
        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
        & $presentNotice $item.Title $item.Markdown ($item.Time + "  " + $item.Source) $item.CanCopy $false $false $item.CommandId $item.AllowSwitch $item.CanFull $item.NotionSources $item.NotionConflicts
        & $syncCardHistoryControls
    }.GetNewClosure()
    $state.OnHistoryBridge = $navigateHistory

    $canRestartIdleWorker = {
        return ($isDesktop -and $DesktopMode -eq 'Live' -and !$state.Closing -and !$state.Stopping -and
          !$state.SessionLocked -and !$state.PowerSuspended -and $state.Connected -and !$state.InModalDialog -and
          !$state.DesktopRequest -and !$state.ActiveHint -and !$state.AutoToken -and !$state.AutoQuestionsEnabled -and
          !$state.AwaitingExplicitResume -and ([DateTime]::UtcNow - $state.WorkerRestartAt).TotalSeconds -ge 120)
    }.GetNewClosure()
    $terminate = {
        param([string]$why = 'stopped')
        $state.ResourceSamples.Clear()
        $state.InputSignature = $null
        $state.ResourceCheckUtc = [DateTime]::MinValue
        if (-not $defaultFastMode) {
            $state.FastModeConsented = $false
            if ($DesktopMode -eq 'Live') { $chkFastMode.Checked = $false }
        } else {
            $state.FastModeConsented = [bool]$chkFastMode.Checked
        }
        & $clearAnswerHistory
        $state.AutoQuestionsEnabled = $false
        $state.AutoQuestionsOperation = ''
        if ($state.AutoQuestionsTimer) { $state.AutoQuestionsTimer.Stop() }
        if ($state.ClipboardAssistTimer) {
            try { $state.ClipboardAssistTimer.Stop(); $state.ClipboardAssistTimer.Dispose() } catch {}
            $state.ClipboardAssistTimer = $null
        }
        if ($state.AutoScheduleUpdate) { & $state.AutoScheduleUpdate }
        if ($state.WpfMainSurface) { $state.WpfMainSurface.Controls.BtnAutoQuestions.Content = 'Auto pytania: wyl.' }
        if ($isDesktop) {
            $state.DesktopRequest = ''
            $state.ApprovalId = ''
            $state.HasCapturedContext = $false
            $state.FullCapturedPreview = ''
            $state.PreviewSlice = $null
            $DesktopPreview.Clear()
            $btnSlice.Enabled = $false
            $btnRestoreSlice.Enabled = $false
            $approve.Enabled = $false
        }
        $hotkey.Unregister()
        if ($null -ne $state.MouseHook) { $state.MouseHook.Uninstall() }
        if ($null -ne $state.Process) {
            $p = $state.Process
            $state.Process = $null
            try { if (-not $p.HasExited) { $p.Kill() } } catch {}
            try { $p.Dispose() } catch {}
        }
        $state.AutoToken = ''
        $state.AutoPaused = $false
        $state.PendingLine = $null
        $poll.Interval = 100
        $state.FastPollUntil = [DateTime]::MinValue
        foreach ($id in @($traces.Keys)) {
            $outcome = if ($state.CancelRequested) {'cancelled'} else {'no_result'}
            & $finishTrace $id $outcome $null $null $null
        }
        $traceMeta.Clear()
        & $resetStream
        $state.LastBusyNoticeKey = ''
        & $clearAnswerHistory
        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) { & $state.WrapUpForm.Close; $state.WrapUpForm = $null }
        if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.Close; $state.ProductivityForm = $null }
        if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) { & $state.MemoryTimelineForm.Close; $state.MemoryTimelineForm = $null }
        $state.LastWrapUpData = $null
        $state.LastMemoryStats = $null
        $state.LastMemoryLines = @()
        & $closeDeltaReview
        $state.LastCommittedDeltaState = $null
        $state.PendingApprovedDelta = $null
        $state.AutoMemoryEnabled = $false
        $state.LastExternalWindowTitle = ''
        $state.ActiveMeetingWindowTitle = ''
        $state.ActiveMeetingWindowUtc = [DateTime]::MinValue
        $state.PendingWriteSchemaOpId = ''
        $state.PendingWriteSchema = $null
        if ($state.AutoMemoryTimer) { $state.AutoMemoryTimer.Stop() }
        if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) { & $state.WpfMainSurface.SetMemoryStats $null }
        $state.LastHintJobId = ''
        $state.LastAdHocInstruction = ''
        $state.LastAdHocRole = 'auto'
        $state.LastAdHocUseNotion = $false
        $state.LastNotionCandidates = @()
        $state.LastPromptSpec = $null
        $state.PendingAmbiguousRetry = $null
        $state.NotionSyncDue = $null
        $state.NotionPreSyncSent = $false
        $state.AutoFirefliesFixAttempted = $false
        $state.LastErrorCode = ''
        $state.ActiveFixActionId = ''
        $state.ActiveFixActionLabel = ''
        $sourceLabel.Text = ''
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        $state.LastHeartbeatCount = 0
        $btnCancel.Enabled = $false
        $resultLabel.Text = ''
        & $dismissNotice
        $state.Connected = $false
        $state.AwaitingConnection = $false
        if ($state.Closing -or $state.Stopping -or (-not $state.SessionLocked -and -not $state.PowerSuspended)) {
            $state.ResumeOnUnlock = $false
        }
        $state.Stopping = $false
        $btnStart.Enabled = $true
        $btnHint.Enabled = $false
        $btnStop.Enabled = $false
        if (-not $state.Closing) { $Status.Text = 'LIVE: ' + $why }
    }.GetNewClosure()

    $sendCommand = {
        param([string]$command)
        if ($technical -and $command -notmatch '^(?:stop|cancel|decide|boundary|memory-reset|memory-status|reload-commands)(?: |$)|^hint [^ ]+ [a-f0-9]{32}$|^adhoc [a-f0-9]{32} preview (?!\+notion)') {
            $Status.Text = 'Odbiór P0 dopuszcza tylko ręczną podpowiedź z podglądem.'
            return $false
        }
        if ($state.Stopping -or -not $state.Connected -or $null -eq $state.Process) { return $false }
        $maxCmdLen = if ($command.StartsWith('external ', [StringComparison]::Ordinal)) {
            36800
        } elseif ($command.StartsWith('notion-write ', [StringComparison]::Ordinal)) {
            49200
        } elseif ($command.StartsWith('notion-write-inspect ', [StringComparison]::Ordinal)) {
            16000
        } elseif ($command.StartsWith('adhoc ', [StringComparison]::Ordinal)) {
            11520
        } elseif ($command.StartsWith('wrapup ', [StringComparison]::Ordinal)) {
            4200
        } elseif ($command.StartsWith('productivity-', [StringComparison]::Ordinal) -or $command.StartsWith('commitments-', [StringComparison]::Ordinal) -or $command.StartsWith('followup-', [StringComparison]::Ordinal)) {
            32768
        } elseif ($command.StartsWith('notion-', [StringComparison]::Ordinal)) {
            2048
        } elseif ($command.StartsWith('openai-set-key ', [StringComparison]::Ordinal)) {
            1024
        } elseif ($command.StartsWith('window-context ', [StringComparison]::Ordinal)) {
            500
        } elseif ($command.StartsWith('hint ', [StringComparison]::Ordinal)) {
            500
        } elseif ($command.StartsWith('auto-start ', [StringComparison]::Ordinal)) {
            4300  # FF-119: carries the per-category profile (base64 JSON, at most 4096 chars)
        } else {
            140
        }
        if (-not $command -or $command.Length -gt $maxCmdLen) { return $false }
        try {
            if ($state.Process.HasExited) { return $false }
            $state.Process.StandardInput.WriteLine($command)
            $state.Process.StandardInput.Flush()
            return $true
        } catch { return $false }
    }.GetNewClosure()
    $state.SendCommandFn = $sendCommand

    # FF-116: discreet offer. Nothing is sent to OpenAI until the user clicks "Przygotuj".
    $acceptOffer = {
        param([string]$offerId)
        if (-not $state.AutoToken -or $state.AutoPaused) { return }
        if (& $sendCommand ('auto-accept ' + $offerId)) { $Status.Text = 'Sugestie: przygotowuję podpowiedź…' }
    }.GetNewClosure()
    $dismissOffer = {
        param([string]$offerId)
        [void](& $sendCommand ('auto-dismiss ' + $offerId))
    }.GetNewClosure()
    $state.CreateOffer = { New-FfWpfOfferPill -OnAccept $acceptOffer -OnDismiss $dismissOffer }.GetNewClosure()
    $state.ClearAutoResult = {
        param([bool]$ShowPaused)
        if ($state.OfferPill) { & $state.OfferPill.Hide }
        if ($state.LastSourceLabel -ceq 'Automatyczna sugestia') {
            $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.LastSourceLabel = ''; $state.LastCommandTitle = ''
            $state.NotionSources = @(); $state.NotionConflicts = @()
            if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
        }
        $srcEl = $null
        try { $srcEl = $wpfNotice.Context.Window.FindName('SourceText') } catch {}
        if ($null -ne $srcEl -and $srcEl.Text -ceq 'Automatyczna sugestia') {
            & $wpfNotice.SetAutoPaused $ShowPaused
            if ($ShowPaused) {
                & $wpfNotice.SetState 'Sugestie' 'Obserwacja wstrzymana.' 'Automatyczna sugestia'
            } else {
                & $wpfNotice.SetState
                & $wpfNotice.Dismiss
            }
        }
    }.GetNewClosure()
    $state.OnAutoControl = {
        param([string]$action)
        if (-not $state.AutoToken -or $action -notin @('pause','resume','mute','stop')) { return }
        if (-not (& $sendCommand "auto-$action")) { return }
        if ($action -in @('pause','stop')) {
            $state.AutoPaused = $true
            & $state.ClearAutoResult ($action -eq 'pause')
        }
        if ($action -eq 'stop') {
            $state.AutoToken = ''
            $Status.Text = 'Sugestie zatrzymane.'
        }
    }.GetNewClosure()

    $findCommandDef = {
        param([string]$CmdId)
        foreach ($d in $state.CommandDefs) {
            if ([string]$d.Id -ceq $CmdId) { return $d }
        }
        return $null
    }.GetNewClosure()

    $resolveEffectiveKey = {
        if (Get-Command Read-FfOpenAiApiKey -CommandType Function -ErrorAction SilentlyContinue) {
            return [string](Read-FfOpenAiApiKey)
        }
        $procKey = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'Process')
        if ([string]::IsNullOrWhiteSpace($procKey)) { $procKey = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User') }
        return ([string]$procKey).Trim()
    }.GetNewClosure()

    $getKeyStatus = {
        param([switch]$Force)
        if (-not $Force -and $null -ne $state.CachedKeyStatus) {
            return $state.CachedKeyStatus
        }
        $res = if (Get-Command Get-FfOpenAiApiKeyStatus -CommandType Function -ErrorAction SilentlyContinue) {
            Get-FfOpenAiApiKeyStatus
        } else {
            $has = -not [string]::IsNullOrWhiteSpace((& $resolveEffectiveKey))
            [pscustomobject]@{ HasKey = $has; Source = $(if($has){'env'}else{'none'}); Masked = $(if($has){'***'}else{''}); Path = '' }
        }
        $state.CachedKeyStatus = $res
        return $res
    }.GetNewClosure()

    $openApiKeyDialog = {
        $lblStatus = $Status
        $fnStatus = $getKeyStatus
        $fnSendKey = $sendCommand
        $stKeyRef = $state
        $isDeskKey = $isDesktop
        if (Get-Command Show-FfWpfApiKeyDialog -CommandType Function -ErrorAction SilentlyContinue) {
            Show-FfWpfApiKeyDialog -OwnerForm $Form -OnGetStatus ({
                & $fnStatus -Force
            }.GetNewClosure()) -OnSaveKey ({
                param([string]$rawKey)
                if (-not (Get-Command Save-FfOpenAiApiKey -CommandType Function -ErrorAction SilentlyContinue)) {
                    throw 'Moduł ApiSecretStore.ps1 nie został załadowany.'
                }
                $saved = Save-FfOpenAiApiKey -ApiKey $rawKey
                $null = & $fnStatus -Force
                $pushed = $false
                if ($isDeskKey -and $stKeyRef.Connected -and -not $stKeyRef.Stopping) {
                    $b64Key = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($rawKey.Trim()))
                    $pushed = & $fnSendKey ('openai-set-key ' + $b64Key)
                }
                $lblStatus.Text = if ($pushed) {
                    'Klucz API zapisany i zastosowany w aktywnej sesji (' + [string]$saved.Masked + ').'
                } else {
                    'Klucz API zapisany bezpiecznie w magazynie DPAPI (' + [string]$saved.Masked + ').'
                }
                return $saved
            }.GetNewClosure()) -OnClearKey ({
                $removed = if (Get-Command Remove-FfOpenAiApiKey -CommandType Function -ErrorAction SilentlyContinue) { Remove-FfOpenAiApiKey } else { $false }
                $null = & $fnStatus -Force
                $lblStatus.Text = if ($removed) { 'Usunięto zapisany klucz API z DPAPI.' } else { 'Brak pliku klucza API do usunięcia.' }
                return $removed
            }.GetNewClosure())
            return
        }
        $Status.Text = 'Moduł dialogu WPF dla klucza API nie został załadowany.'
    }.GetNewClosure()

    $openFirefliesKeyDialog = {
        $lblFfStatus = $Status
        if (Get-Command Show-FfWpfApiKeyDialog -CommandType Function -ErrorAction SilentlyContinue) {
            Show-FfWpfApiKeyDialog -OwnerForm $Form -OnGetStatus ({
                if (Get-Command Get-FfFirefliesApiKeyStatus -CommandType Function -ErrorAction SilentlyContinue) {
                    return (Get-FfFirefliesApiKeyStatus)
                }
                return [pscustomobject]@{ HasKey = $false; Source = 'none'; Masked = '' }
            }.GetNewClosure()) -OnSaveKey ({
                param([string]$rawKey)
                if (-not (Get-Command Save-FfFirefliesApiKey -CommandType Function -ErrorAction SilentlyContinue)) {
                    throw 'Moduł ApiSecretStore.ps1 nie obsługuje zapisu klucza Fireflies.'
                }
                $saved = Save-FfFirefliesApiKey -ApiKey $rawKey
                $lblFfStatus.Text = 'Klucz API Fireflies zapisany bezpiecznie w magazynie DPAPI (' + [string]$saved.Masked + ').'
                return $saved
            }.GetNewClosure()) -OnClearKey ({
                $removed = if (Get-Command Remove-FfFirefliesApiKey -CommandType Function -ErrorAction SilentlyContinue) { Remove-FfFirefliesApiKey } else { $false }
                $lblFfStatus.Text = if ($removed) { 'Usunięto zapisany klucz API Fireflies z DPAPI.' } else { 'Brak klucza API Fireflies do usunięcia.' }
                return $removed
            }.GetNewClosure())
            return
        }
        $Status.Text = 'Moduł dialogu WPF dla klucza API nie został załadowany.'
    }.GetNewClosure()

    $normalizeAdHocInstruction = {
        param([string]$RawText)
        $cleaned = [regex]::Replace([string]$RawText, '[\x00-\x1F\x7F\s]+', ' ').Trim()
        if ($cleaned.Length -gt 2000) {
            $cleaned = $cleaned.Substring(0, 2000).Trim()
        }
        return $cleaned
    }

    $syncActiveWindowContextToWorker = {
        if (-not $isDesktop -or -not $state.Connected -or $state.Stopping) { return '' }
        $rawTitle = ''
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestForegroundTitleOverride') -and -not [string]::IsNullOrWhiteSpace([string]$Form.Tag['TestForegroundTitleOverride'])) {
            $rawTitle = [string]$Form.Tag['TestForegroundTitleOverride']
        } else {
            try { $rawTitle = [FfLiveHintPopup]::GetForegroundWindowTitle() } catch { $rawTitle = '' }
        }
        $cleanWin = ([regex]::Replace([string]$rawTitle, '[\x00-\x1F\x7F\s]+', ' ')).Trim()
        if ($cleanWin.Length -gt 120) { $cleanWin = $cleanWin.Substring(0, 120).Trim() }
        if ($cleanWin -and $cleanWin -notmatch '^(?:FF Assistant|FirefliesGPT)\b') {
            $state.ActiveMeetingWindowTitle = $cleanWin
            $state.ActiveMeetingWindowUtc = [DateTime]::UtcNow
        } elseif ($state.ActiveMeetingWindowTitle -and ([DateTime]::UtcNow - $state.ActiveMeetingWindowUtc).TotalSeconds -le 120) {
            $cleanWin = [string]$state.ActiveMeetingWindowTitle
        } else {
            $cleanWin = ''
        }
        if ($cleanWin) {
            $b64Win = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($cleanWin))
            [void](& $sendCommand ('window-context ' + $b64Win))
        } else {
            [void](& $sendCommand 'window-context clear')
        }
        return $cleanWin
    }.GetNewClosure()

    $ask = {
        param([string]$ExplicitCommandId = '', [switch]$Rerun, [switch]$RefreshFragment, [switch]$PreviewOnly, [string]$AdHocInstruction = '', [string]$AdHocRole = '', [switch]$AutomaticQuestions, [switch]$UseNotion, [switch]$NotionOnly, [switch]$FollowUp)
        if (-not $state.Connected -or $state.Stopping) { return }
        if ($technical -and ($AutomaticQuestions -or $UseNotion -or $NotionOnly -or $FollowUp)) {
            $Status.Text = 'Profil P0 obsługuje podgląd bieżącej rozmowy bez Notion i automatyki.'
            return
        }
        # Cached UIA handles may expire while the main form is hidden.
        if ($isDesktop -and $Rerun -and $state.CapturedFromFireflies -and
            ($state.MinimizedToTray -or $state.TrayRefreshDue) -and !$FollowUp -and !$NotionOnly -and !$AutomaticQuestions) {
            $Rerun = $false
            $RefreshFragment = $true
        }
        if ($technical -and $Rerun) { $Rerun = $false }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: polecenie już w trakcie realizacji (zajęty) — pominięto zduplikowane żądanie.'
            if (-not $AutomaticQuestions -and ($state.MinimizedToTray -or -not $Form.Visible -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) -and -not (& $wpfNotice.IsShown)) {
                & $presentNotice ($state.LastCommandTitle) 'Trwa realizacja poprzedniego polecenia… (użyj Anuluj, aby przerwać).' 'FF Assistant' $false $false $true ($state.LastCommandId) $false
            }
            return
        }
        $nowUtc = [DateTime]::UtcNow
        if (-not $Rerun -and ($nowUtc - $state.LastAskUtc).TotalMilliseconds -lt $state.DebounceMs) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: zignorowano podwójne wyzwolenie skrótu (debounce).'
            return
        }
        $hadExplicitAdHoc = -not [string]::IsNullOrEmpty($AdHocInstruction)
        $AdHocInstruction = if ($hadExplicitAdHoc) { & $normalizeAdHocInstruction $AdHocInstruction } else { '' }
        if ($hadExplicitAdHoc -and -not $AdHocInstruction) {
            $Status.Text = 'Wpisz niepustą treść własnego polecenia.'
            return
        }
        if (-not $AdHocInstruction -and -not $AutomaticQuestions -and $ExplicitCommandId -ceq 'adhoc') {
            if ($state.LastAdHocInstruction) {
                $AdHocInstruction = [string]$state.LastAdHocInstruction
                if (-not $AdHocRole -and $state.LastAdHocRole) {
                    $AdHocRole = [string]$state.LastAdHocRole
                }
            } else {
                $Status.Text = 'Brak zapisanego własnego polecenia — użyj przycisku „Własne polecenie”.'
                return
            }
        }
        $normAdHocRole = 'auto'
        $chosenDef = $null
        if ($AdHocInstruction) {
            $shortPrompt = if ($AdHocInstruction.Length -gt 32) { $AdHocInstruction.Substring(0, 31) + [char]0x2026 } else { $AdHocInstruction }
            $chosenDef = [pscustomobject]@{ Id = 'adhoc'; Name = ('Własne: ' + $shortPrompt) }
        }
        if ($AutomaticQuestions) { $chosenDef = [pscustomobject]@{ Id = 'suggest-questions'; Name = 'Pytania do spotkania' } }
        if ($ExplicitCommandId -and -not $AdHocInstruction) {
            $chosenDef = & $findCommandDef $ExplicitCommandId
            if ($null -eq $chosenDef) {
                $Status.Text = 'Polecenie nie jest dostępne. Wybierz inne polecenie.'
                return
            }
            for ($k = 0; $k -lt $state.CommandDefs.Count; $k++) {
                if ([string]$state.CommandDefs[$k].Id -ceq $ExplicitCommandId) { $selector.SelectedIndex = $k; break }
            }
        }
        if ($null -eq $chosenDef) {
            $idx = $selector.SelectedIndex
            if ($idx -lt 0 -or $idx -ge $state.CommandDefs.Count) { return }
            $chosenDef = $state.CommandDefs[$idx]
        }
        $cmdId = [string]$chosenDef.Id
        $cmdTitle = [string]$chosenDef.Name
        if (-not $AutomaticQuestions) {
            $state.LastCommandId = $cmdId
            $state.LastCommandTitle = $cmdTitle
        }
        if (!$PreviewOnly -and $DesktopMode -eq 'Live' -and $chkFastMode.Checked -and -not $state.FastModeConsented -and -not $technical) {
            $state.FastModeConsented = & $showLiveConfirm 'Tryb szybki' 'Po wywołaniu wysyłaj fragment do OpenAI bez podglądu do końca tej sesji?' 'Question' 'Włącz' 'Anuluj'
            if (-not $state.FastModeConsented) { $chkFastMode.Checked = $false; return }
            if (Get-Command Save-FfUiPreferences -CommandType Function -ErrorAction SilentlyContinue) {
                try { Save-FfUiPreferences -FastModeConsented $true } catch {}
            }
        }
        $useFast = !$PreviewOnly -and -not $technical -and $isDesktop -and ($chkFastMode.Checked -or $AutomaticQuestions) -and (-not $Rerun)
        $verb = if ($isDesktop -and $Rerun) { 'rerun' } else { 'hint' }
        $command = $verb + ' ' + $cmdId
        $id = ''
        if ($isDesktop -or ($measure -and $traces.Count -lt 32)) {
            $id = [Guid]::NewGuid().ToString('N')
            if ($measure) { $traces[$id] = [Diagnostics.Stopwatch]::StartNew() }
            $command += ' ' + $id
            if ($RefreshFragment -and $isDesktop) {
                if ($useFast) { $command += ' refresh-fast' } else { $command += ' refresh' }
            } elseif ($useFast) { $command += ' fast' }
        }
        if ($AdHocInstruction) {
            $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($AdHocInstruction))
            $normAdHocRole = if (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue) {
                ConvertTo-NormalizedFirefliesRole $AdHocRole
            } else { 'auto' }
            $rolePart = if ($normAdHocRole -and $normAdHocRole -cne 'auto') {
                if ($normAdHocRole -match '^[a-zA-Z0-9_-]{2,32}$') { ' ' + $normAdHocRole }
                else { ' b64:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($normAdHocRole)) }
            } else { '' }
            $adhocMode = if ($NotionOnly) { 'notion' } elseif ($FollowUp) { 'followup' } elseif ($isDesktop -and $Rerun) { 'rerun' } elseif ($useFast) { 'fast' } else { 'preview' }
            if ($RefreshFragment -and $isDesktop) { $adhocMode = if ($useFast) { 'refresh-fast' } else { 'refresh' } }
            $notionTok = if (-not $NotionOnly -and $UseNotion) { ' +notion' } else { '' }
            $command = 'adhoc ' + $id + ' ' + $adhocMode + $notionTok + $rolePart + ' ' + $encoded
        }
        if ($AutomaticQuestions) {
            $autoRole = if (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue) {
                ConvertTo-NormalizedFirefliesRole ([string]$state.AutoQuestionsRole)
            } else { 'pm-sm' }
            $autoRolePart = if ($autoRole -match '^[a-zA-Z0-9_-]{2,32}$') { ' ' + $autoRole } else { '' }
            $command = 'hint suggest-questions ' + $id + ' auto' + $autoRolePart
        }
        if ($isDesktop -and !$AutomaticQuestions -and !$AdHocInstruction -and $cmdId -in @('summarize','translate-fr','assess-risk') -and $wpfNotice.Context.Controls.FullRange.IsChecked) {
            $command += ' full-range'
        }
        $focusCheckMs = $null
        if ($isDesktop -and -not $AutomaticQuestions) {
            $fcSw = [Diagnostics.Stopwatch]::StartNew()
            $null = & $syncActiveWindowContextToWorker
            $fcSw.Stop()
            $focusCheckMs = [Math]::Round($fcSw.Elapsed.TotalMilliseconds, 3)
        }
        if (& $sendCommand $command) {
            & $resetStream
            $state.LastErrorCode = ''
            $state.ActiveFixActionId = ''
            $state.ActiveFixActionLabel = ''
            $state.LastNotionCandidates = @()
            if ($AdHocInstruction) {
                $state.LastAdHocInstruction = $AdHocInstruction
                $state.LastAdHocRole = $normAdHocRole
                $state.LastAdHocUseNotion = [bool]($UseNotion -or $NotionOnly)
            }
            if (-not $AutomaticQuestions) {
                $state.LastPromptSpec = @{
                    CommandId = $cmdId
                    Rerun = [bool]$Rerun
                    AdHocInstruction = $AdHocInstruction
                    AdHocRole = $normAdHocRole
                    UseNotion = [bool]$UseNotion
                    NotionOnly = [bool]$NotionOnly
                    FollowUp = [bool]$FollowUp
                }
            }
            if ($isDesktop -and -not $Rerun -and -not $NotionOnly -and -not $FollowUp) {
                $state.HasCapturedContext = $false
                $state.LastCapturedUtc = [DateTime]::MinValue
            }
            $state.LastRequestWasRerun = [bool]($Rerun -and -not $NotionOnly -and -not $FollowUp)
            if (-not $Rerun) { $state.StaleRerunRetried = $false }
            $state.LastAskUtc = $nowUtc
            $state.AcceptedTriggers++
            if (-not $AutomaticQuestions) {
                $state.LastAnswer = ''
                $state.LastMarkdown = ''
                $state.LastHintJobId = ''
                if ($state.FullForm -and !$state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
            }
            if ($ActivePollMs -lt 100) {
                $poll.Interval = $ActivePollMs
                $state.FastPollUntil = [DateTime]::UtcNow.AddSeconds(30)
            }
            $busySource = if ($FollowUp) { 'Kontynuacja na karcie' } elseif ($NotionOnly) { 'Notion' } elseif ($isDesktop) { 'Fireflies Desktop' } else { 'OpenAI' }
            $busyMsg = if ($FollowUp) { 'Dopytuję o poprzednią odpowiedź…' } elseif ($NotionOnly) { 'Przeszukuję notatki Notion…' } elseif ($isDesktop -and -not $Rerun) { 'Pobieranie transkrypcji…' } elseif ($isDesktop) { 'Przeliczam na pobranym fragmencie…' } else { 'Przygotowuję odpowiedź…' }
            $state.LastBusyNoticeKey = ($cmdId + '|' + $busyMsg + '|' + $busySource)
            if (-not $AutomaticQuestions -or -not $state.LastAnswer) {
                & $presentNotice $cmdTitle $busyMsg $busySource $false $false $true $cmdId $false
            }
            if ($measure -and $id -and $traces.ContainsKey($id)) {
                $startCpuMs = $null
                try { $startCpuMs = ([System.Diagnostics.Process]::GetCurrentProcess()).TotalProcessorTime.TotalMilliseconds } catch {}
                $traceMeta[$id] = @{
                    busy_ms = $traces[$id].Elapsed.TotalMilliseconds
                    shortcut_ready_ms = $state.ShortcutReadyMs
                    focus_check_ms = $focusCheckMs
                    clipboard_ms = $null
                    first_token_ms = $null
                    first_visible_ms = $null; previous_update_ms = $null; max_update_gap_ms = $null
                    card_paint_ms = $null
                    full_paint_ms = $null
                    capture_age_ms = $null
                    start_cpu_ms = $startCpuMs
                }
            }
            if ($isDesktop) {
                $state.DesktopRequest = $id
                if ($AutomaticQuestions) { $state.AutoQuestionsOperation = $id }
                $btnHint.Enabled = $false
            }
            $btnCancel.Enabled = $true
            $Status.Text = 'LIVE: przygotowuję odpowiedź (' + $cmdTitle + ')…'
        } else {
            & $finishTrace $id 'no_result' $null $null $null
            $Status.Text = 'LIVE: nie udało się wysłać polecenia.'
        }
    }.GetNewClosure()

    # Demo-only hook exercises the actual automatic request path without waiting two minutes.
    if ($isDesktop -and $DesktopMode -eq 'Demo') { $Form.Tag.TestAutoQuestions = { & $ask -AutomaticQuestions }.GetNewClosure() }

    $autoQuestionsTimer = New-Object Windows.Forms.Timer
    $state.AutoQuestionsTimer = $autoQuestionsTimer
    $autoQuestionsTimer.Interval = 1000
    $updateAutoSchedule = {
        if (-not $state.WpfMainSurface) { return }
        $display = $state.WpfMainSurface.Controls.AutoSchedule
        if (-not $state.AutoQuestionsEnabled) {
            $display.Text = 'Automatyczne pytania wyłączone'
            $display.Visibility = [Windows.Visibility]::Collapsed
            return
        }
        $notice = if ($DesktopMode -eq 'Demo') {
            'Pytania automatyczne: symulacja bez wysyłki do OpenAI.'
        } else {
            'Pytania automatyczne: wysyłka fragmentów transkrypcji do OpenAI bez podglądu.'
        }
        $seconds = [int][Math]::Ceiling(($state.AutoQuestionsDueUtc - [DateTime]::UtcNow).TotalSeconds)
        $timing = if ($state.Stopping) {
            'Zatrzymywanie sesji.'
        } elseif (-not $state.Connected) {
            'Oczekiwanie na aktywną sesję.'
        } elseif ($seconds -le 0 -and ($state.DesktopRequest -or $state.ActiveHint)) {
            'Następna próba: oczekuje na zakończenie zadania.'
        } elseif ($seconds -le 0) {
            'Następna próba: oczekuje na gotowość.'
        } else {
            'Następna próba za: ' + ('{0:00}:{1:00}' -f [int][Math]::Floor($seconds / 60), ($seconds % 60))
        }
        $text = $notice + ' ' + $timing
        if ($display.Text -cne $text) { $display.Text = $text }
        $display.Visibility = [Windows.Visibility]::Visible
    }.GetNewClosure()
    $state.AutoScheduleUpdate = $updateAutoSchedule
    $autoQuestionsTick = {
        if (-not $state.AutoQuestionsEnabled -or -not $state.Connected -or $state.LivePaused) { & $updateAutoSchedule; return }
        if ([DateTime]::UtcNow -ge $state.AutoQuestionsDueUtc -and -not $state.DesktopRequest -and -not $state.ActiveHint -and
            ([DateTime]::UtcNow - $state.LastAskUtc).TotalMilliseconds -ge $state.DebounceMs) {
            $state.AutoQuestionsDueUtc = [DateTime]::UtcNow.AddMinutes($state.AutoQuestionsMinutes)
            & $ask -AutomaticQuestions
        }
        & $updateAutoSchedule
    }.GetNewClosure()
    $autoQuestionsTimer.Add_Tick($autoQuestionsTick)
    if ($isDesktop -and $DesktopMode -eq 'Demo') {
        $Form.Tag.TestAutoScheduleState = $state
        $Form.Tag.TestAutoScheduleTick = $autoQuestionsTick
    }

    $autoMemoryTimer = New-Object Windows.Forms.Timer
    $state.AutoMemoryTimer = $autoMemoryTimer
    $autoMemoryTimer.Interval = 120000
    $autoMemoryTick = {
        if (-not $isDesktop -or -not $state.AutoMemoryEnabled -or -not $state.Connected -or $state.Stopping) { return }
        if ($state.DesktopRequest -or $state.ActiveHint) { return }
        [void](& $sendCommand 'memory-refresh')
    }.GetNewClosure()
    $autoMemoryTimer.Add_Tick($autoMemoryTick)
    if ($isDesktop) {
        $Form.Tag.TestAutoMemoryTick = $autoMemoryTick
    }

    $stdoutWakeupHandler = [EventHandler]{
        param($sender, $args)
        $null = $sender; $null = $args
        if (-not $state.Closing -and -not $Form.IsDisposed -and $null -ne $state.DrainStdoutFn) {
            & $state.DrainStdoutFn
        }
    }.GetNewClosure()
    $state.StdoutWakeupHandler = $stdoutWakeupHandler
    $armStdoutRead = {
        if ($null -eq $state.Process) { $state.PendingLine = $null; return }
        $task = $state.Process.StandardOutput.ReadLineAsync()
        $state.PendingLine = $task
        if ($null -ne $task -and $null -ne $state.StdoutWakeupHandler) {
            [FfStdoutWakeup]::Notify($task, $Form, $state.StdoutWakeupHandler)
        }
    }.GetNewClosure()

    $start = {
        if ($null -ne $state.Process) { return }
        $state.AwaitingExplicitResume = $false
        $state.ResumeOnUnlock = $false
        $resolvedOpenAiKey = if ($isLive -or $isOpenAITest -or $DesktopMode -eq 'Live') { & $resolveEffectiveKey } else { '' }
        if ($DesktopMode -eq 'Live' -and [string]::IsNullOrWhiteSpace($resolvedOpenAiKey)) {
            $Status.Text = 'Brak klucza OpenAI. Kliknij „Klucz API”, aby go bezpiecznie zapisać (DPAPI).'
            return
        }
        if (-not (Test-Path -LiteralPath $worker -PathType Leaf)) {
            $Status.Text = 'LIVE: brakuje modułu Node.js. Niczego nie wysłano.'
            return
        }
        if ($DesktopMode -eq 'Live' -and $chkFastMode.Checked -and -not $state.FastModeConsented) {
            $fastConsentText = 'Tryb szybki: po użyciu skrótu (np. Ctrl+Alt+1/2/3/7) lub Podpowiedź aplikacja pobierze transkrypcję z Fireflies, wyśle ją bezpośrednio do OpenAI bez podglądu. Kopiowanie wyniku wymaga osobnego kliknięcia.' + [Environment]::NewLine + [Environment]::NewLine + 'W każdej chwili możesz odznaczyć Tryb szybki, aby włączyć ręczny podgląd przed wysyłką. Uruchomić sesję Desktop?'
            if (-not (& $showLiveConfirm 'FF Assistant — zgoda sesyjna' $fastConsentText 'Info' 'Uruchom sesję' 'Anuluj')) {
                $Status.Text = 'Anulowano uruchomienie sesji Desktop.'
                return
            }
            $state.FastModeConsented = $true
            if (Get-Command Save-FfUiPreferences -CommandType Function -ErrorAction SilentlyContinue) {
                try { Save-FfUiPreferences -FastModeConsented $true } catch {}
            }
        }
        if ($isOpenAITest) {
            if ([string]::IsNullOrWhiteSpace($resolvedOpenAiKey)) {
                $Status.Text = 'TEST OpenAI: brak klucza w magazynie DPAPI ani w środowisku.'
                return
            }
            if (-not (& $showLiveConfirm 'FF Assistant — test OpenAI' 'Tryb wyśle przykładowy tekst do OpenAI po kliknięciu Podpowiedz. Zapytanie może być płatne. Uruchomić test?' 'Question' 'Uruchom test' 'Anuluj')) { $Status.Text = 'TEST OpenAI: anulowano.'; return }
        }
        if ($isLive) {
            foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID')) {
                if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
                    $Status.Text = 'LIVE: brak wymaganych kluczy/ID spotkania w środowisku procesu.'
                    return
                }
            }
            if ([string]::IsNullOrWhiteSpace($resolvedOpenAiKey)) {
                $Status.Text = 'LIVE: brak klucza OPENAI_API_KEY w środowisku ani w magazynie DPAPI.'
                return
            }
            $text = 'LIVE może odbierać transkrypcję wybranego spotkania i wysyłać jej fragmenty do OpenAI WYŁĄCZNIE po naciśnięciu Podpowiedz lub skrótu klawiszowego. Potwierdź uprawnienia i zgody na analizę spotkania. Rozpocząć sesję?'
            if (-not (& $showLiveConfirm 'FF Assistant — zgoda Live' $text 'Warning' 'Rozpocznij sesję' 'Anuluj')) {
                $Status.Text = 'LIVE: anulowano, brak połączenia.'
                return
            }
        }
        try {
            $node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = [string]$node.Source
            $psi.Arguments = '"' + $worker + '" ' + $(if ($isLive) {'--live --consent --send-to-openai'} elseif ($isOpenAITest) {'--demo-openai --consent --send-to-openai'} else {'--demo'})
            if ($isDesktop) {
                $psi.Arguments = '"' + $worker + '" ' + $(if ($DesktopMode -eq 'Live') {'--desktop --consent --send-to-openai'} else {'--desktop-demo'})
            }
            $psi.WorkingDirectory = $Root
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardInput = $true
            $psi.RedirectStandardOutput = $true
            # Node.js JSONL uses UTF-8. Windows PowerShell 5.1 otherwise decodes
            # redirected stdout using the local OEM code page (mojibake in Polish).
            $psi.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
            # No stderr pipe to fill up; worker sanitizes provider errors.
            $psi.RedirectStandardError = $false
            if ($measure) {
                $psi.EnvironmentVariables['FF_LATENCY'] = '1'
            }
            $hasCustomCommands = $false
            try { $hasCustomCommands = [IO.File]::Exists($commandsConfigPath) } catch { $hasCustomCommands = $false }
            if ($isDesktop -or $hasCustomCommands) {
                $psi.EnvironmentVariables['FF_COMMANDS_FILE'] = $commandsConfigPath
            } elseif ($psi.EnvironmentVariables.ContainsKey('FF_COMMANDS_FILE')) {
                $psi.EnvironmentVariables.Remove('FF_COMMANDS_FILE')
            }
            if ($DesktopMode -eq 'Live' -and -not $technical) {
                $psi.EnvironmentVariables['FF_NOTION_CONFIG_FILE'] = $notionConfigPath
                $resolvedNotionTok = if (Get-Command Read-FfNotionApiToken -CommandType Function -ErrorAction SilentlyContinue) {
                    [string](Read-FfNotionApiToken)
                } else {
                    [string][Environment]::GetEnvironmentVariable('NOTION_API_KEY', 'Process')
                }
                if (-not [string]::IsNullOrWhiteSpace($resolvedNotionTok)) {
                    $psi.EnvironmentVariables['NOTION_API_KEY'] = $resolvedNotionTok.Trim()
                } elseif ($psi.EnvironmentVariables.ContainsKey('NOTION_API_KEY')) {
                    $psi.EnvironmentVariables.Remove('NOTION_API_KEY')
                }
            } else {
                foreach ($nVar in @('NOTION_API_KEY','FF_NOTION_CONFIG_FILE')) {
                    if ($psi.EnvironmentVariables.ContainsKey($nVar)) { $psi.EnvironmentVariables.Remove($nVar) }
                }
            }
            if (-not $isLive -and -not $isOpenAITest -and $DesktopMode -ne 'Live') {
                # Demo child cannot inherit production Fireflies/OpenAI secrets.
                foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY','NOTION_API_KEY')) {
                    if ($psi.EnvironmentVariables.ContainsKey($name)) { $psi.EnvironmentVariables.Remove($name) }
                }
            } else {
                $psi.EnvironmentVariables['OPENAI_API_KEY'] = $resolvedOpenAiKey
            }
            if ($isOpenAITest -or $isDesktop) {
                foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID')) {
                    if ($psi.EnvironmentVariables.ContainsKey($name)) { $psi.EnvironmentVariables.Remove($name) }
                }
            }
            $p = [Diagnostics.Process]::Start($psi)
            if (-not $p) { throw 'Unable to start worker' }
            if (Test-Path 'Function:\Register-FfChildProcessInJob') {
                [void](Register-FfChildProcessInJob -Process $p)
            }
            $state.Process = $p
            if ($null -eq $state.WorkerSpawnMs) {
                $state.WorkerSpawnMs = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.StartupT0Ms)
            }
            & $armStdoutRead
            $state.StartDeadlineUtc = [DateTime]::UtcNow.AddSeconds(15)
            $state.LastHeartbeatUtc = [DateTime]::UtcNow
            $state.LastHeartbeatCount = 0
            $state.Connected = $false
            $state.AwaitingConnection = $true
            $btnStart.Enabled = $false
            $btnStop.Enabled = $true
            $Status.Text = 'LIVE: nawiązuję sesję ' + $(if($isLive){'Fireflies…'}elseif($isOpenAITest){'testową OpenAI…'}else{'demonstracyjną…'})
        } catch {
            & $terminate 'nie uruchomiono workera; brak połączenia.'
        }
    }.GetNewClosure()
    $state.StartSessionFn = $start

    $stop = {
        if ($null -eq $state.Process) { return }
        $state.ResumeOnUnlock = $false
        $state.PowerSuspended = $false
        if ($isDesktop) {
            $state.ApprovalId = ''
            $state.HasCapturedContext = $false
            $state.FullCapturedPreview = ''
            $state.PreviewSlice = $null
            $DesktopPreview.Clear()
            $btnSlice.Enabled = $false
            $btnRestoreSlice.Enabled = $false
            $approve.Enabled = $false
        }
        $hotkey.Unregister()
        if ($null -ne $state.MouseHook) { $state.MouseHook.Uninstall() }
        $state.Connected = $false
        $state.Stopping = $true
        $btnHint.Enabled = $false
        $btnCancel.Enabled = $false
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        & $resetStream
        & $clearAnswerHistory
        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) { & $state.WrapUpForm.Close; $state.WrapUpForm = $null }
        if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.Close; $state.ProductivityForm = $null }
        if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) { & $state.MemoryTimelineForm.Close; $state.MemoryTimelineForm = $null }
        $state.LastWrapUpData = $null
        $state.LastMemoryStats = $null
        $state.LastMemoryLines = @()
        & $closeDeltaReview
        $state.LastCommittedDeltaState = $null
        $state.PendingApprovedDelta = $null
        $state.AutoMemoryEnabled = $false
        $state.LastExternalWindowTitle = ''
        $state.ActiveMeetingWindowTitle = ''
        $state.ActiveMeetingWindowUtc = [DateTime]::MinValue
        $state.PendingWriteSchemaOpId = ''
        $state.PendingWriteSchema = $null
        if ($state.AutoMemoryTimer) { $state.AutoMemoryTimer.Stop() }
        if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) { & $state.WpfMainSurface.SetMemoryStats $null }
        $state.LastHintJobId = ''
        $state.LastAdHocInstruction = ''
        $state.LastAdHocRole = 'auto'
        $state.LastAdHocUseNotion = $false
        $state.LastNotionCandidates = @()
        $state.LastPromptSpec = $null
        $state.PendingAmbiguousRetry = $null
        $state.NotionSyncDue = $null
        $state.NotionPreSyncSent = $false
        $state.AutoFirefliesFixAttempted = $false
        $state.LastErrorCode = ''
        $state.ActiveFixActionId = ''
        $state.ActiveFixActionLabel = ''
        $sourceLabel.Text = ''
        & $dismissNotice
        $btnStop.Enabled = $false
        $Status.Text = 'LIVE: zatrzymuję…'
        $state.StopDeadlineUtc = [DateTime]::UtcNow.AddSeconds(2)
        try {
            $state.Process.StandardInput.WriteLine('stop')
            $state.Process.StandardInput.Flush()
        } catch { & $terminate 'zatrzymano' }
    }.GetNewClosure()

    $syncMouseHookState = {
        if ($null -eq $state.MouseHook) { return @{ active = $false; failed = $false } }
        $sc = $state.ActionShortcuts
        if (-not $state.Connected -or $state.Stopping -or $null -eq $sc -or -not [bool]$sc.mouseHookEnabled) {
            $state.MouseHook.InterceptXButton1 = $false
            $state.MouseHook.InterceptXButton2 = $false
            $state.MouseHook.Uninstall()
            return @{ active = $false; failed = $false }
        }
        $x1 = ([string]$sc.mouseXButton1 -ne 'none')
        $x2 = ([string]$sc.mouseXButton2 -ne 'none')
        $state.MouseHook.InterceptXButton1 = $x1
        $state.MouseHook.InterceptXButton2 = $x2
        if (-not ($x1 -or $x2)) {
            $state.MouseHook.Uninstall()
            return @{ active = $false; failed = $false }
        }
        $installed = $state.MouseHook.Install()
        return @{ active = [bool]$installed; failed = (-not [bool]$installed) }
    }.GetNewClosure()

    $registerConfiguredHotkeys = {
        $hkSw = [Diagnostics.Stopwatch]::StartNew()
        $hotkey.Unregister()
        if ($null -ne $state.MouseHook) { $state.MouseHook.Uninstall() }
        $okLabels = New-Object 'System.Collections.Generic.List[string]'
        $busyLabels = New-Object 'System.Collections.Generic.List[string]'
        $actionOk = New-Object 'System.Collections.Generic.List[string]'
        $actionBusy = New-Object 'System.Collections.Generic.List[string]'
        $usedHotkeys = @{}
        $claimedDefault = $false
        foreach ($cmdDef in $state.CommandDefs) {
            $spec = & $parseShortcut ([string]$cmdDef.Shortcut)
            if ($null -eq $spec) { continue }
            $hkKey = ([string][int]$spec.mods + ':' + [string][int]$spec.vk)
            $usedHotkeys[$hkKey] = $true
            if ($spec.mods -eq 3 -and $spec.vk -eq 0x37) { $claimedDefault = $true }
            if ($hotkey.RegisterCommand([string]$cmdDef.Id, [uint32]$spec.mods, [uint32]$spec.vk)) {
                [void]$okLabels.Add($spec.label)
            } else {
                [void]$busyLabels.Add($spec.label)
            }
        }
        if (-not $claimedDefault) {
            $usedHotkeys['3:55'] = $true
            if ($hotkey.Register()) { [void]$okLabels.Add('Ctrl+Alt+7') }
            else { [void]$busyLabels.Add('Ctrl+Alt+7') }
        }
        $actCfg = if ($null -ne $state.ActionShortcuts) { $state.ActionShortcuts } else { Get-DefaultFirefliesActionShortcuts }
        foreach ($actItem in @(
            @{ id = '__ff_action:adhoc_focus';      prop = 'adhocFocus' }
            @{ id = '__ff_action:notion_only_focus'; prop = 'notionOnlyFocus' }
            @{ id = '__ff_action:copy_answer';      prop = 'copyAnswer' }
            @{ id = '__ff_action:refresh_capture';  prop = 'refreshCapture' }
            @{ id = '__ff_action:toggle_pin';       prop = 'togglePin' }
            @{ id = '__ff_action:open_full';        prop = 'openFull' }
            @{ id = '__ff_action:clipboard_assist'; prop = 'clipboardAssist' }
            @{ id = '__ff_action:stop_audio';       prop = 'stopAudio' }
            @{ id = '__ff_action:pause_live';       prop = 'pauseLive' }
            @{ id = '__ff_action:mute_audio';       prop = 'muteAudio' }
        )) {
            $rawSc = [string]$actCfg.($actItem.prop)
            if ([string]::IsNullOrWhiteSpace($rawSc)) { continue }
            $spec = & $parseShortcut $rawSc
            if ($null -eq $spec) {
                [void]$actionBusy.Add($rawSc)
                continue
            }
            $hkKey = ([string][int]$spec.mods + ':' + [string][int]$spec.vk)
            if ($usedHotkeys.ContainsKey($hkKey)) {
                [void]$actionBusy.Add($spec.label)
                continue
            }
            $usedHotkeys[$hkKey] = $true
            if ($hotkey.RegisterCommand($actItem.id, [uint32]$spec.mods, [uint32]$spec.vk)) {
                [void]$actionOk.Add($spec.label)
            } else {
                [void]$actionBusy.Add($spec.label)
            }
        }
        $mouseSt = & $syncMouseHookState
        $hkSw.Stop()
        $state.ShortcutReadyMs = [Math]::Round($hkSw.Elapsed.TotalMilliseconds, 3)
        return @{ ok = $okLabels.ToArray(); busy = $busyLabels.ToArray(); actionOk = $actionOk.ToArray(); actionBusy = $actionBusy.ToArray(); mouseActive = [bool]$mouseSt.active; mouseFailed = [bool]$mouseSt.failed; shortcutReadyMs = $state.ShortcutReadyMs }
    }.GetNewClosure()

    $copyAnswerToClipboard = {
        param([bool]$Auto = $false, [string]$OverrideText = '')
        $payload = if ($OverrideText) {
            $OverrideText
        } elseif ($state.LastMarkdown -and (Get-Command ConvertTo-FfPlainText -CommandType Function -ErrorAction SilentlyContinue)) {
            ConvertTo-FfPlainText -Markdown $state.LastMarkdown
        } else {
            $state.LastAnswer
        }
        if ($payload) {
            $copiedOk = $false
            for ($ci = 0; $ci -lt 5; $ci++) {
                try {
                    [Windows.Forms.Clipboard]::SetText($payload)
                    $copiedOk = $true
                    break
                } catch {
                    if ($ci -lt 4) { Start-Sleep -Milliseconds 20 }
                }
            }
            if ($copiedOk) {
                try { $state.LastClipboardSeq = [FfLiveHintPopup]::GetClipboardSequenceNumber() } catch {}
                if (-not $Auto) { $Status.Text = 'LIVE: skopiowano podpowiedź.' }
                return $true
            } else {
                if (-not $Auto) { $Status.Text = 'LIVE: kopiowanie nie powiodło się.' }
                return $false
            }
        }
        return $false
    }.GetNewClosure()

    $openNotionWritePreview = {
        param(
            [string]$Title = 'Podsumowanie spotkania',
            [string]$ContentMarkdown = '',
            [string]$ClientName = ''
        )
        if (-not (Get-Command Show-FfWpfNotionWritePreviewDialog -CommandType Function -ErrorAction SilentlyContinue)) {
            $Status.Text = 'Moduł podglądu zapisu do Notion nie został załadowany.'
            return
        }
        $nCfgObj = $null
        if (Import-FfNotionKnowledgeModule) {
            try { $nCfgObj = Read-FfNotionSourcesFile -Path $notionConfigPath } catch {}
        }
        $effTitle = if ($state.LastCommandId -cne 'wrapup' -and $state.LastExternalWindowTitle) {
            [string]$state.LastExternalWindowTitle
        } else {
            $Title
        }
        $effClient = if ($ClientName) { $ClientName } elseif ($state.NotionClient) { [string]$state.NotionClient } else { '' }
        $nCfgPath = $notionConfigPath
        $onSaveTarget = {
            param($targetObj)
            if (Get-Command Save-FfNotionWriteTarget -CommandType Function -ErrorAction SilentlyContinue) {
                Save-FfNotionWriteTarget -Path $nCfgPath -WriteTarget $targetObj
            }
        }.GetNewClosure()
        $stRef = $state
        $fnSend = $sendCommand
        $frmRef = $Form
        $isDesk = $isDesktop
        $onInspect = {
            param($targetObj)
            if (-not $stRef.Connected -or $stRef.Stopping -or -not $isDesk) {
                return [pscustomobject]@{ ok = $false; code = 'not_connected' }
            }
            $insOp = [Guid]::NewGuid().ToString('N')
            $stRef.PendingWriteSchemaOpId = $insOp
            $stRef.PendingWriteSchema = $null
            $insPayload = @{
                target = @{
                    id = [string]$targetObj.id
                    kind = [string]$targetObj.kind
                    label = [string]$targetObj.label
                }
            }
            $insJson = ConvertTo-Json -InputObject $insPayload -Depth 4 -Compress
            $insB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($insJson))
            if (-not (& $fnSend ('notion-write-inspect ' + $insOp + ' ' + $insB64))) {
                return [pscustomobject]@{ ok = $false; code = 'command_failed' }
            }
            $deadline = [DateTime]::UtcNow.AddMilliseconds(4000)
            while ($null -eq $stRef.PendingWriteSchema -and [DateTime]::UtcNow -lt $deadline -and -not $frmRef.IsDisposed -and $stRef.Connected) {
                [Windows.Forms.Application]::DoEvents()
                if ($null -ne $stRef.DrainStdoutFn) { & $stRef.DrainStdoutFn }
                if ($null -ne $stRef.PendingWriteSchema) { break }
                Start-Sleep -Milliseconds 20
            }
            if ($null -ne $stRef.PendingWriteSchema) { return $stRef.PendingWriteSchema }
            return [pscustomobject]@{ ok = $false; code = 'ai_timeout' }
        }.GetNewClosure()
        $dlg = Show-FfWpfNotionWritePreviewDialog -OwnerForm $Form -InitialTitle $effTitle -InitialContent $ContentMarkdown -InitialClient $effClient -SourcesConfig $nCfgObj -OnSaveWriteTarget $onSaveTarget -OnInspectTarget $onInspect
        if ($null -eq $dlg -or -not [bool]$dlg.Accepted) { return }
        if (-not $state.Connected -or $state.Stopping) {
            $Status.Text = 'Najpierw uruchom sesję Desktop, aby zapisać notatkę w Notion.'
            return
        }
        $wOpId = [Guid]::NewGuid().ToString('N')
        $wPayload = @{
            target = @{
                id = [string]$dlg.Target.id
                kind = [string]$dlg.Target.kind
                label = [string]$dlg.Target.label
            }
            title = [string]$dlg.Title
            contentMarkdown = [string]$dlg.ContentMarkdown
            clientName = [string]$dlg.ClientName
            projectName = $(if ($dlg.PSObject.Properties['ProjectName']) { [string]$dlg.ProjectName } else { '' })
            statusName = $(if ($dlg.PSObject.Properties['StatusName']) { [string]$dlg.StatusName } else { '' })
            tags = $(if ($dlg.PSObject.Properties['Tags'] -and $null -ne $dlg.Tags) { @($dlg.Tags) } else { @() })
            dateIso = [string]$dlg.DateIso
        }
        $wJson = ConvertTo-Json -InputObject $wPayload -Depth 5 -Compress
        $wB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($wJson))
        if (& $sendCommand ('notion-write ' + $wOpId + ' ' + $wB64)) {
            $Status.Text = 'Notion: zapisuję stronę po Twoim zatwierdzeniu…'
        } else {
            $Status.Text = 'Notion: nie udało się wysłać żądania zapisu do workera.'
        }
    }.GetNewClosure()
    $state.OpenNotionWritePreviewFn = $openNotionWritePreview

    $presentWrapUpView = {
        param($payload)
        if ($null -eq $payload) { return }
        if (-not (Get-Command New-FfWpfWrapUpWindow -CommandType Function -ErrorAction SilentlyContinue)) {
            $Status.Text = 'Moduł okna podsumowania spotkania nie został załadowany.'
            return
        }
        $state.LastWrapUpData = $payload
        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) {
            if ($null -ne $state.WrapUpForm.PSObject.Properties['SetWrapUpData'] -and $null -ne $state.WrapUpForm.SetWrapUpData) {
                & $state.WrapUpForm.SetWrapUpData $payload
                & $state.WrapUpForm.Activate
                return $state.WrapUpForm
            }
            & $state.WrapUpForm.Close
            $state.WrapUpForm = $null
        }
        $wuTitle = if ($payload.PSObject.Properties['title'] -and $payload.title) { [string]$payload.title } else { 'Podsumowanie spotkania' }
        $wuSum = if ($payload.PSObject.Properties['summaryMarkdown']) { [string]$payload.summaryMarkdown } else { '' }
        $wuAct = if ($payload.PSObject.Properties['actionItemsMarkdown']) { [string]$payload.actionItemsMarkdown } else { '' }
        $wuMail = if ($payload.PSObject.Properties['emailDraftMarkdown']) { [string]$payload.emailDraftMarkdown } else { '' }
        $wuNotionBody = if ($payload.PSObject.Properties['notionBodyMarkdown']) { [string]$payload.notionBodyMarkdown } else { $wuSum }
        $wuClient = if ($payload.PSObject.Properties['notionClient'] -and $payload.notionClient) { [string]$payload.notionClient } else { '' }
        $wuSources = if ($payload.PSObject.Properties['notionSources'] -and $null -ne $payload.notionSources) { @($payload.notionSources) } else { @() }
        $wuStats = if ($payload.PSObject.Properties['stats']) { $payload.stats } else { $state.LastMemoryStats }
        $wuModel = if ($payload.PSObject.Properties['modelId'] -and $payload.modelId) { [string]$payload.modelId } else { '' }
        $wuUseNot = ($wuSources.Count -gt 0 -or -not [string]::IsNullOrWhiteSpace($wuClient))
        $fnCopy = $copyAnswerToClipboard
        $fnWritePreview = $openNotionWritePreview
        $fnSafeUrl = $openSafeNotionUrl
        $fnOpenCoachWu = $openCoach
        $stWuRef = $state
        $statusWuRef = $Status
        $frmRef = $Form
        $state.WrapUpForm = New-FfWpfWrapUpWindow -Title $wuTitle -SummaryMarkdown $wuSum -ActionItemsMarkdown $wuAct -EmailDraftMarkdown $wuMail -NotionBodyMarkdown $wuNotionBody -NotionClient $wuClient -NotionSources $wuSources -MemoryStats $wuStats -InitialUseNotion $wuUseNot -InitialModel $wuModel -OnCopyText ({
            param([string]$txt)
            [void](& $fnCopy $false $txt)
        }.GetNewClosure()) -OnSaveToNotion ({
            param([string]$nTitle, [string]$nDoc, [string]$nClient)
            & $fnWritePreview $nTitle $nDoc $nClient
        }.GetNewClosure()) -OnOpenNotionUrl ({
            param([string]$u)
            & $fnSafeUrl $u
        }.GetNewClosure()) -OnRegenerate ({
            param([string]$refineText, [bool]$useNotionFlag, [string]$modelIdStr)
            if ($frmRef.Tag -and $frmRef.Tag.ContainsKey('RequestWrapUp')) {
                & $frmRef.Tag.RequestWrapUp -UseNotion:([bool]$useNotionFlag) -ModelOverride ([string]$modelIdStr) -RefineInstruction ([string]$refineText)
            }
        }.GetNewClosure()) -OnOpenProductivity ({
            if ($frmRef.Tag -is [hashtable] -and $frmRef.Tag.ContainsKey('OpenProductivityWindow')) {
                & $frmRef.Tag.OpenProductivityWindow
            }
        }.GetNewClosure()) -OnSendToCoach ({
            param([string]$cTitle, [string]$cClient)
            $linesText = (@($stWuRef.LastMemoryLines | ForEach-Object { if ($null -ne $_ -and $_.PSObject.Properties['text']) { [string]$_.text } }) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join "`n"
            if ([string]::IsNullOrWhiteSpace($linesText) -and $stWuRef.LastReviewedText) {
                $linesText = [string]$stWuRef.LastReviewedText
            }
            if ([string]::IsNullOrWhiteSpace($linesText)) {
                $linesText = $wuSum
            }
            $selfSpeaker = if (-not [string]::IsNullOrWhiteSpace($env:FF_SELF_NAMES)) {
                ([string]($env:FF_SELF_NAMES -split ',')[0]).Trim()
            } else { '' }
            if (-not $selfSpeaker -and (Test-Path 'Function:\Read-FfUiPreferences')) {
                try {
                    $uiPrefSp = Read-FfUiPreferences
                    if ($uiPrefSp -and -not [string]::IsNullOrWhiteSpace($uiPrefSp.SelfSpeaker)) {
                        $selfSpeaker = ([string]$uiPrefSp.SelfSpeaker).Trim()
                    }
                } catch {}
            }
            if (-not $selfSpeaker) { $selfSpeaker = 'Speaker 1' }
            $handoffObj = [ordered]@{
                createdAtUtc = [DateTime]::UtcNow.ToString('o')
                title = $cTitle
                client = $cClient
                speaker = $selfSpeaker
                transcriptText = $linesText
            }
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($handoffObj | ConvertTo-Json -Compress)))
            $statusWuRef.Text = 'Przekazano transkrypcję do Executive Coach — otwieram okno Coacha...'
            & $fnOpenCoachWu $b64
        }.GetNewClosure())
        & $state.WrapUpForm.Show
        return $state.WrapUpForm
    }.GetNewClosure()

    $openProductivityWindow = {
        $stRefP = $state
        $fnSendP = $sendCommand
        $fnCopyP = $copyAnswerToClipboard
        $fnWritePreviewP = $openNotionWritePreview
        $fnSafeUrlP = $openSafeNotionUrl
        if ($stRefP.ProductivityForm -and -not $stRefP.ProductivityForm.IsDisposed) {
            if ($stRefP.UnifiedEditor) { [void](& $stRefP.UnifiedEditor.ShowProductivity $stRefP.ProductivityForm) } else { & $stRefP.ProductivityForm.Activate }
            return
        }
        [void](Import-FfWpfDialogsModule)
        $prClient = if ($stRefP.NotionClient) { [string]$stRefP.NotionClient } else { '' }
        $prTitle = if ($stRefP.ActiveMeetingWindowTitle) { [string]$stRefP.ActiveMeetingWindowTitle } else { 'Spotkanie' }
        $stRefP.ProductivityForm = New-FfWpfProductivityWindow -Client $prClient -MeetingTitle $prTitle -OnAnalyze ({
            param([string]$speaker, [string]$lang, [string]$project)
            if (-not $stRefP.Connected) { return }
            $opId = [Guid]::NewGuid().ToString('N')
            $stRefP.LastProductivityOpId = $opId
            $pay = (@{ userSpeaker = $speaker; language = $lang; project = $project; client = $(if ($stRefP.LastNotionStatus -and $stRefP.LastNotionStatus.PSObject.Properties['pinnedClient']) { $stRefP.LastNotionStatus.pinnedClient } else { $prClient }); meetingTitle = $prTitle } | ConvertTo-Json -Compress)
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pay))
            [void](& $fnSendP ('productivity-analyze ' + $opId + ' ' + $b64))
        }.GetNewClosure()) -OnWeekly ({
            param([string]$cl)
            if (-not $stRefP.Connected) { return }
            $opId = [Guid]::NewGuid().ToString('N')
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@{ client = $cl } | ConvertTo-Json -Compress)))
            $stRefP.LastWeeklyOpId = $opId
            [void](& $fnSendP ('productivity-weekly ' + $opId + ' ' + $b64))
        }.GetNewClosure()) -OnConfirmDeadline ({
            param([string]$cId, [bool]$accept)
            if (-not $stRefP.Connected) { return }
            $opId = [Guid]::NewGuid().ToString('N')
            $actWord = if ($accept) { 'accept' } else { 'reject' }
            [void](& $fnSendP ('commitments-confirm ' + $opId + ' ' + $cId + ' ' + $actWord))
        }.GetNewClosure()) -OnConfigureClosing ({
            param([int]$mins)
            if ($stRefP.Connected -and -not $stRefP.Stopping) { [void](& $fnSendP ('closing-config ' + $mins)) }
        }.GetNewClosure()) -OnCheckClosing ({
            if ($stRefP.Connected) { [void](& $fnSendP 'closing-check post') }
        }.GetNewClosure()) -OnCopyText ({
            param([string]$txt)
            [void](& $fnCopyP $false $txt)
        }.GetNewClosure()) -OnSaveToNotion ({
            param([string]$nTitle, [string]$nDoc, [string]$nClient)
            & $fnWritePreviewP $nTitle $nDoc $nClient
        }.GetNewClosure()) -OnOpenUrl ({
            param([string]$u)
            & $fnSafeUrlP $u
        }.GetNewClosure()) -OnCloseEmbedded ({
            if ($stRefP.UnifiedEditor) { [void](& $stRefP.UnifiedEditor.Leave) } else { & $stRefP.ProductivityForm.Close }
        }.GetNewClosure())
        if ($null -ne $stRefP.LastProductivityData) { & $stRefP.ProductivityForm.UpdateAnalysis $stRefP.LastProductivityData }
        if ($null -ne $stRefP.LastProductivityWeekly) { & $stRefP.ProductivityForm.UpdateWeekly $stRefP.LastProductivityWeekly }
        if ($stRefP.UnifiedEditor) { [void](& $stRefP.UnifiedEditor.ShowProductivity $stRefP.ProductivityForm) } else { & $stRefP.ProductivityForm.Show }
        if ($stRefP.Connected -and $null -eq $stRefP.LastProductivityData) {
            $initOp = [Guid]::NewGuid().ToString('N')
            $stRefP.LastProductivityOpId = $initOp
            $initPay = (@{ userSpeaker = ''; language = 'pl'; client = $prClient; meetingTitle = $prTitle } | ConvertTo-Json -Compress)
            $initB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($initPay))
            [void](& $fnSendP ('productivity-analyze ' + $initOp + ' ' + $initB64))
        }
    }.GetNewClosure()
    if ($Form.Tag -is [hashtable]) { $Form.Tag['OpenProductivityWindow'] = $openProductivityWindow }

    $readExternalSelectionOrClipboard = {
        param([bool]$FromHotkey = $false, [switch]$DeferHotkeyCopy)
        $overrideWinTitle = if ($Form.Tag -and $Form.Tag.ContainsKey('TestWindowTitleOverride')) { [string]$Form.Tag['TestWindowTitleOverride'] } else { '' }
        $myPid = [Diagnostics.Process]::GetCurrentProcess().Id
        $fgWinTitle = ''
        if ($overrideWinTitle) {
            $fgWinTitle = $overrideWinTitle.Trim()
        } else {
            try {
                $rawFgTitle = ([FfLiveHintPopup]::GetForegroundWindowTitle()).Trim()
                if ($rawFgTitle -and $rawFgTitle -notmatch '^FF Assistant\b') {
                    if ($rawFgTitle.Length -gt 80) { $rawFgTitle = $rawFgTitle.Substring(0, 80).Trim() }
                    $fgWinTitle = $rawFgTitle
                }
            } catch {}
        }
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestClipboardOverride') -and -not [string]::IsNullOrWhiteSpace([string]$Form.Tag['TestClipboardOverride'])) {
            return [pscustomobject]@{
                text = [string]$Form.Tag['TestClipboardOverride']
                sourceKind = 'clipboard'
                windowTitle = $fgWinTitle
                capturedSelection = $false
            }
        }
        $fgPid = 0
        try {
            $null = Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
            $null = Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
            $focusedEl = [System.Windows.Automation.AutomationElement]::FocusedElement
            if ($null -ne $focusedEl) {
                $fgPid = [int]$focusedEl.Current.ProcessId
                if ($fgPid -ne $myPid) {
                    $tp = $null
                    if ($focusedEl.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp) -and $null -ne $tp) {
                        $ranges = $tp.GetSelection()
                        if ($null -ne $ranges -and $ranges.Length -gt 0) {
                            $selParts = New-Object System.Collections.Generic.List[string]
                            foreach ($rng in $ranges) {
                                try {
                                    $t = [string]$rng.GetText(16000)
                                    if (-not [string]::IsNullOrWhiteSpace($t)) { [void]$selParts.Add($t.Trim()) }
                                } catch {}
                            }
                            $joinedSel = ($selParts -join "`n").Trim()
                            if ($joinedSel) {
                                return [pscustomobject]@{
                                    text = $joinedSel
                                    sourceKind = 'selection'
                                    windowTitle = $fgWinTitle
                                    capturedSelection = $true
                                }
                            }
                        }
                    }
                }
            }
        } catch {}

        $hasRichClip = $false
        try {
            $hasRichClip = ([Windows.Forms.Clipboard]::ContainsImage() -or [Windows.Forms.Clipboard]::ContainsFileDropList() -or [Windows.Forms.Clipboard]::ContainsAudio())
        } catch {}

        if ($FromHotkey -and (-not $hasRichClip) -and ($fgPid -ne $myPid)) {
            if ($DeferHotkeyCopy) {
                return [pscustomobject]@{
                    pendingCopy = $true
                    windowTitle = $fgWinTitle
                }
            }
            try {
                [void][FfLiveHintPopup]::WaitModifierKeysReleased(150)
                $seqBefore = [FfLiveHintPopup]::GetClipboardSequenceNumber()
                [FfLiveHintPopup]::SendCtrlC()
                for ($wi = 0; $wi -lt 10; $wi++) {
                    Start-Sleep -Milliseconds 15
                    if ([FfLiveHintPopup]::GetClipboardSequenceNumber() -ne $seqBefore) { break }
                }
                if ([FfLiveHintPopup]::GetClipboardSequenceNumber() -ne $seqBefore -and [Windows.Forms.Clipboard]::ContainsText()) {
                    $copiedSel = ([string][Windows.Forms.Clipboard]::GetText()).Trim()
                    if ($copiedSel) {
                        return [pscustomobject]@{
                            text = $copiedSel
                            sourceKind = 'selection'
                            windowTitle = $fgWinTitle
                            capturedSelection = $true
                        }
                    }
                }
            } catch {}
        }

        try {
            if ([Windows.Forms.Clipboard]::ContainsText()) {
                $clipText = ([string][Windows.Forms.Clipboard]::GetText()).Trim()
                if ($clipText) {
                    return [pscustomobject]@{
                        text = $clipText
                        sourceKind = 'clipboard'
                        windowTitle = $fgWinTitle
                        capturedSelection = $false
                    }
                }
            }
        } catch {}
        return $null
    }.GetNewClosure()

    $sendExternalTextRequest = {
        param(
            [string]$Text,
            [string]$CommandId = '',
            [string]$AdHocInstruction = '',
            [string]$AdHocRole = 'auto',
            [switch]$UseNotion,
            [string]$SourceKind = 'clipboard',
            [string]$WindowTitle = ''
        )
        if (-not $state.Connected -or $state.Stopping -or -not $isDesktop) { return }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: polecenie już w trakcie realizacji (zajęty) — pominięto.'
            return
        }
        $cleanText = ([string]$Text).Trim()
        if (-not $cleanText) {
            $Status.Text = 'Schowek nie zawiera tekstu do analizy.'
            return
        }
        if ($cleanText.Length -gt 24000) { $cleanText = $cleanText.Substring(0, 24000) }
        $chosenDef = $null
        if ($AdHocInstruction) {
            $shortPrompt = if ($AdHocInstruction.Length -gt 32) { $AdHocInstruction.Substring(0, 31) + [char]0x2026 } else { $AdHocInstruction }
            $chosenDef = [pscustomobject]@{ Id = 'adhoc'; Name = ('Ze schowka: ' + $shortPrompt) }
        } elseif ($CommandId) {
            $chosenDef = & $findCommandDef $CommandId
        }
        if ($null -eq $chosenDef) {
            $idx = $selector.SelectedIndex
            if ($idx -ge 0 -and $idx -lt $state.CommandDefs.Count) { $chosenDef = $state.CommandDefs[$idx] }
            elseif ($state.CommandDefs.Count -gt 0) { $chosenDef = $state.CommandDefs[0] }
        }
        if ($null -eq $chosenDef) { return }
        $cmdId = [string]$chosenDef.Id
        $cmdTitle = [string]$chosenDef.Name
        $state.LastCommandId = $cmdId
        $state.LastCommandTitle = $cmdTitle
        $state.LastExternalSource = if ($SourceKind) { $SourceKind } else { 'clipboard' }
        $cleanWinTitle = ([regex]::Replace([string]$WindowTitle, '[\x00-\x1F\x7F\s]+', ' ')).Trim()
        if ($cleanWinTitle.Length -gt 80) { $cleanWinTitle = $cleanWinTitle.Substring(0, 80).Trim() }
        $state.LastExternalWindowTitle = $cleanWinTitle
        $useFast = -not $technical -and $chkFastMode.Checked -and ($DesktopMode -ne 'Live' -or $state.FastModeConsented)
        $id = [Guid]::NewGuid().ToString('N')
        if ($measure -and $traces.Count -lt 32) { $traces[$id] = [Diagnostics.Stopwatch]::StartNew() }
        $modeStr = if ($useFast) { 'fast' } else { 'preview' }
        $notionTok = if ($UseNotion) { ' +notion' } else { '' }
        $normRole = if (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue) {
            ConvertTo-NormalizedFirefliesRole $AdHocRole
        } else { 'auto' }
        $rolePart = if ($normRole -and $normRole -cne 'auto') {
            if ($normRole -match '^[a-zA-Z0-9_-]{2,32}$') { ' ' + $normRole }
            else { ' b64:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($normRole)) }
        } else { '' }
        $payloadObj = @{ text = $cleanText; sourceKind = $state.LastExternalSource }
        if ($cleanWinTitle) { $payloadObj.windowTitle = $cleanWinTitle }
        if ($AdHocInstruction) { $payloadObj.adHocInstruction = $AdHocInstruction }
        $jsonPayload = ConvertTo-Json -InputObject $payloadObj -Compress
        $b64Payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($jsonPayload))
        $command = 'external ' + $id + ' ' + $cmdId + ' ' + $modeStr + $notionTok + $rolePart + ' ' + $b64Payload
        if (& $sendCommand $command) {
            & $resetStream
            $state.LastErrorCode = ''
            $state.ActiveFixActionId = ''
            $state.ActiveFixActionLabel = ''
            $state.LastNotionCandidates = @()
            $state.LastPromptSpec = @{
                CommandId = $cmdId
                External = $true
                Text = $cleanText
                AdHocInstruction = $AdHocInstruction
                AdHocRole = $normRole
                UseNotion = [bool]$UseNotion
                SourceKind = $state.LastExternalSource
                WindowTitle = $cleanWinTitle
            }
            $state.HasCapturedContext = $false
            $state.LastAskUtc = [DateTime]::UtcNow
            $state.AcceptedTriggers++
            $state.LastAnswer = ''
            $state.LastMarkdown = ''
            $state.LastHintJobId = ''
            if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
            if ($ActivePollMs -lt 100) {
                $poll.Interval = $ActivePollMs
                $state.FastPollUntil = [DateTime]::UtcNow.AddSeconds(30)
            }
            $srcLbl = if ($state.LastExternalSource -ceq 'selection') { 'Zaznaczenie ekranu' } else { 'Schowek systemowy' }
            if ($cleanWinTitle) { $srcLbl += ' (' + $cleanWinTitle + ')' }
            $busyMsg = if ($useFast) { 'Przetwarzam tekst ze schowka…' } else { 'Pobrano tekst do zatwierdzenia…' }
            $state.LastBusyNoticeKey = ($cmdId + '|' + $busyMsg + '|' + $srcLbl)
            & $presentNotice $cmdTitle $busyMsg $srcLbl $false $false $true $cmdId $false
            $state.DesktopRequest = $id
            $btnHint.Enabled = $false
            $btnCancel.Enabled = $true
            $Status.Text = 'LIVE: przetwarzam tekst ze schowka (' + $cmdTitle + ')…'
        } else {
            & $finishTrace $id 'no_result' $null $null $null
            $Status.Text = 'LIVE: nie udało się wysłać tekstu ze schowka.'
        }
    }.GetNewClosure()

    $finishClipboardAssist = {
        param(
            $ext,
            [bool]$FromHotkeyFlag,
            [string]$ExplicitCommandId,
            [string]$AdHocInstruction,
            [string]$AdHocRole,
            [bool]$UseNotionFlag
        )
        if ($null -eq $ext -or [string]::IsNullOrWhiteSpace([string]$ext.text)) {
            $Status.Text = 'Schowek jest pusty. Skopiuj lub zaznacz tekst przed użyciem „Ze schowka”.'
            if ($FromHotkeyFlag) {
                & $presentNotice 'FF Assistant — Schowek' 'Schowek i zaznaczenie są puste. Skopiuj fragment tekstu (Ctrl+C) i naciśnij Ctrl+Alt+V lub kliknij „Ze schowka”.' 'Schowek systemowy' $false $false $false '' $false
            }
            return
        }
        $winT = if ($ext.PSObject.Properties['windowTitle']) { [string]$ext.windowTitle } else { '' }
        & $sendExternalTextRequest -Text ([string]$ext.text) -CommandId $ExplicitCommandId -AdHocInstruction $AdHocInstruction -AdHocRole $AdHocRole -UseNotion:$UseNotionFlag -SourceKind ([string]$ext.sourceKind) -WindowTitle $winT
    }.GetNewClosure()

    $askClipboardAssist = {
        param(
            [switch]$FromHotkey,
            [string]$ExplicitCommandId = '',
            [string]$AdHocInstruction = '',
            [string]$AdHocRole = 'auto',
            [switch]$UseNotion
        )
        if ($technical) { $Status.Text = 'Opcja niedostępna w izolowanym profilu odbioru P0.'; return }
        if (-not $state.Connected -or $state.Stopping) {
            $Status.Text = 'Najpierw uruchom sesję FF Assistant, aby analizować schowek lub zaznaczenie.'
            return
        }
        if (-not $isDesktop) {
            $Status.Text = 'Analiza schowka / zaznaczenia wymaga trybu Desktop.'
            return
        }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: polecenie już w trakcie realizacji (zajęty) — pominięto.'
            return
        }
        if (([DateTime]::UtcNow - $state.LastAskUtc).TotalMilliseconds -lt $state.DebounceMs) {
            $state.SuppressedTriggers++
            return
        }
        if ($null -ne $state.ClipboardAssistTimer) {
            try { $state.ClipboardAssistTimer.Stop(); $state.ClipboardAssistTimer.Dispose() } catch {}
            $state.ClipboardAssistTimer = $null
        }
        $ext = & $readExternalSelectionOrClipboard ([bool]$FromHotkey) -DeferHotkeyCopy
        if ($null -ne $ext -and $ext.PSObject.Properties['pendingCopy'] -and [bool]$ext.pendingCopy) {
            $state.LastAskUtc = [DateTime]::UtcNow
            $ctxObj = [pscustomobject]@{
                Phase = 'waitMods'
                ModTicks = 0
                CopyTicks = 0
                SeqBefore = [uint32]0
                WinTitle = [string]$ext.windowTitle
                ExplicitCommandId = $ExplicitCommandId
                AdHocInstruction = $AdHocInstruction
                AdHocRole = $AdHocRole
                UseNotion = [bool]$UseNotion
            }
            $cbTimer = New-Object Windows.Forms.Timer
            $cbTimer.Interval = 15
            $stRef = $state
            $frmRef = $Form
            $fnFinish = $finishClipboardAssist
            $cbTimer.Add_Tick({
                if ($frmRef.IsDisposed -or $stRef.Closing -or -not $stRef.Connected -or $stRef.Stopping -or $stRef.SessionLocked -or $stRef.DesktopRequest -or $stRef.ActiveHint) {
                    try { $cbTimer.Stop(); $cbTimer.Dispose() } catch {}
                    if ($stRef.ClipboardAssistTimer -eq $cbTimer) { $stRef.ClipboardAssistTimer = $null }
                    return
                }
                if ($ctxObj.Phase -eq 'waitMods') {
                    $ctxObj.ModTicks++
                    if (-not [FfLiveHintPopup]::AreModifiersDown() -or $ctxObj.ModTicks -ge 10) {
                        $ctxObj.SeqBefore = [FfLiveHintPopup]::GetClipboardSequenceNumber()
                        try { [FfLiveHintPopup]::SendCtrlC() } catch {}
                        $ctxObj.Phase = 'waitCopy'
                    }
                    return
                }
                $ctxObj.CopyTicks++
                $changed = ([FfLiveHintPopup]::GetClipboardSequenceNumber() -ne $ctxObj.SeqBefore)
                if (-not $changed -and $ctxObj.CopyTicks -lt 8) { return }
                try { $cbTimer.Stop(); $cbTimer.Dispose() } catch {}
                if ($stRef.ClipboardAssistTimer -eq $cbTimer) { $stRef.ClipboardAssistTimer = $null }
                $resolved = $null
                try {
                    if ([Windows.Forms.Clipboard]::ContainsText()) {
                        $txt = ([string][Windows.Forms.Clipboard]::GetText()).Trim()
                        if ($txt) {
                            $resolved = [pscustomobject]@{
                                text = $txt
                                sourceKind = $(if ($changed) { 'selection' } else { 'clipboard' })
                                windowTitle = $ctxObj.WinTitle
                                capturedSelection = [bool]$changed
                            }
                        }
                    }
                } catch {}
                & $fnFinish $resolved $true $ctxObj.ExplicitCommandId $ctxObj.AdHocInstruction $ctxObj.AdHocRole $ctxObj.UseNotion
            }.GetNewClosure())
            $state.ClipboardAssistTimer = $cbTimer
            $cbTimer.Start()
            return
        }
        & $finishClipboardAssist $ext ([bool]$FromHotkey) $ExplicitCommandId $AdHocInstruction $AdHocRole ([bool]$UseNotion)
    }.GetNewClosure()

    $openClipboardChooser = {
        if ($technical) { $Status.Text = 'Opcja niedostępna w izolowanym profilu odbioru P0.'; return }
        if (-not $state.Connected -or $state.Stopping -or -not $isDesktop) {
            $Status.Text = 'Najpierw uruchom sesję Desktop, aby wybrać akcję dla tekstu ze schowka.'
            return
        }
        if (-not (Get-Command Show-FfWpfClipboardActionDialog -CommandType Function -ErrorAction SilentlyContinue)) {
            $Status.Text = 'Moduł wyboru akcji dla schowka nie został załadowany.'
            return
        }
        $ext = & $readExternalSelectionOrClipboard $false
        if ($null -eq $ext -or [string]::IsNullOrWhiteSpace([string]$ext.text)) {
            $Status.Text = 'Schowek jest pusty. Skopiuj tekst przed otwarciem wyboru akcji.'
            return
        }
        $winT = if ($ext.PSObject.Properties['windowTitle']) { [string]$ext.windowTitle } else { '' }
        $dlg = Show-FfWpfClipboardActionDialog -OwnerForm $Form -InitialText ([string]$ext.text) -SourceKind ([string]$ext.sourceKind) -WindowTitle $winT -Commands $state.CommandDefs
        if ($null -eq $dlg -or -not [bool]$dlg.Accepted) { return }
        & $sendExternalTextRequest -Text ([string]$dlg.Text) -CommandId ([string]$dlg.CommandId) -AdHocInstruction ([string]$dlg.AdHocInstruction) -UseNotion:([bool]$dlg.UseNotion) -SourceKind ([string]$ext.sourceKind) -WindowTitle $winT
    }.GetNewClosure()

    $requestWrapUp = {
        param(
            [switch]$UseNotion,
            [string]$RoleOverride = '',
            [string]$ModelOverride = '',
            [string]$RefineInstruction = ''
        )
        if (-not $state.Connected -or $state.Stopping -or -not $isDesktop) {
            $Status.Text = 'Najpierw uruchom sesję Desktop, aby wygenerować podsumowanie spotkania.'
            return
        }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: poczekaj na zakończenie bieżącego zadania przed wygenerowaniem podsumowania.'
            return
        }
        $nowUtc = [DateTime]::UtcNow
        if (($nowUtc - $state.LastAskUtc).TotalMilliseconds -lt $state.DebounceMs) {
            $state.SuppressedTriggers++
            return
        }
        $id = [Guid]::NewGuid().ToString('N')
        if ($measure -and $traces.Count -lt 32) { $traces[$id] = [Diagnostics.Stopwatch]::StartNew() }
        $roleVal = if ($RoleOverride) { $RoleOverride } else { [string]$state.AutoQuestionsRole }
        $normRole = if (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue) {
            ConvertTo-NormalizedFirefliesRole $roleVal
        } else { 'auto' }
        $rolePart = if ($normRole -and $normRole -cne 'auto') {
            if ($normRole -match '^[a-zA-Z0-9_-]{2,32}$') { ' ' + $normRole }
            else { ' b64:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($normRole)) }
        } else { '' }
        $notionTok = if ($UseNotion) { ' +notion' } else { '' }
        $modelTok = if ($ModelOverride -and $ModelOverride -match '^[a-zA-Z0-9._-]{3,60}$') { ' model:' + $ModelOverride } else { '' }
        $cleanRef = (& $normalizeAdHocInstruction $RefineInstruction)
        if ($cleanRef.Length -gt 1400) { $cleanRef = $cleanRef.Substring(0, 1400).Trim() }
        $refineTok = if ($cleanRef) { ' b64prompt:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($cleanRef)) } else { '' }
        $cmdLine = 'wrapup ' + $id + $notionTok + $modelTok + $rolePart + $refineTok
        $null = & $syncActiveWindowContextToWorker
        if (& $sendCommand $cmdLine) {
            & $resetStream
            $state.LastErrorCode = ''
            $state.ActiveFixActionId = ''
            $state.ActiveFixActionLabel = ''
            $state.LastNotionCandidates = @()
            $state.LastPromptSpec = @{
                CommandId = 'wrapup'
                WrapUp = $true
                UseNotion = [bool]$UseNotion
                AdHocRole = $roleVal
                WrapUpModel = $ModelOverride
                WrapUpRefine = $RefineInstruction
            }
            $state.LastAskUtc = $nowUtc
            $state.DesktopRequest = $id
            $btnHint.Enabled = $false
            $btnCancel.Enabled = $true
            $state.LastBusyNoticeKey = 'wrapup|Przygotowuję podsumowanie (MoM, Action Items, mail)…|Pamięć spotkania'
            & $presentNotice 'Podsumowanie spotkania' 'Przygotowuję podsumowanie (MoM, Action Items, szkic maila)…' 'Pamięć spotkania' $false $false $true 'wrapup' $false
            $Status.Text = if ($cleanRef) { 'LIVE: przeliczam podsumowanie według wskazówki…' } else { 'LIVE: generuję podsumowanie końca spotkania…' }
            if ($ActivePollMs -lt 100) {
                $poll.Interval = $ActivePollMs
                $state.FastPollUntil = [DateTime]::UtcNow.AddSeconds(45)
            }
        } else {
            & $finishTrace $id 'no_result' $null $null $null
            if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed -and $null -ne $state.WrapUpForm.PSObject.Properties['UnlockRegenerate'] -and $null -ne $state.WrapUpForm.UnlockRegenerate) {
                & $state.WrapUpForm.UnlockRegenerate
            }
            $Status.Text = 'LIVE: nie udało się wysłać żądania podsumowania.'
        }
    }.GetNewClosure()

    $openMemoryTimelineWindow = {
        if (-not $state.Connected -or $state.Stopping -or -not $isDesktop) {
            $Status.Text = 'Najpierw uruchom sesję Desktop, aby otworzyć pamięć spotkania.'
            return
        }
        if (-not (Get-Command New-FfWpfMemoryTimelineWindow -CommandType Function -ErrorAction SilentlyContinue)) {
            $Status.Text = 'Moduł okna osi czasu pamięci nie został załadowany.'
            return
        }
        $prevLineCount = $state.LastMemoryLines.Count
        [void](& $sendCommand 'memory-dump')
        $waitUntil = [DateTime]::UtcNow.AddMilliseconds(800)
        while ([DateTime]::UtcNow -lt $waitUntil -and -not $Form.IsDisposed -and $state.Connected) {
            [Windows.Forms.Application]::DoEvents()
            if ($null -ne $state.DrainStdoutFn) { & $state.DrainStdoutFn }
            if ($state.LastMemoryLines.Count -ne $prevLineCount -or $null -ne $state.LastMemoryStats) { break }
            Start-Sleep -Milliseconds 15
        }
        if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) {
            & $state.MemoryTimelineForm.UpdateLines $state.LastMemoryLines $state.LastMemoryStats
            & $state.MemoryTimelineForm.Activate
            return $state.MemoryTimelineForm
        }
        $stRef = $state
        $fnSend = $sendCommand
        $frmRef = $Form
        $lblSt = $Status
        $state.MemoryTimelineForm = New-FfWpfMemoryTimelineWindow -Lines $state.LastMemoryLines -Stats $state.LastMemoryStats -OnRefreshNow ({
            if ($stRef.Connected -and -not $stRef.Stopping) {
                [void](& $fnSend 'memory-refresh')
                [void](& $fnSend 'memory-dump')
                $lblSt.Text = 'Odświeżono pamięć spotkania lokalnie (0 API).'
            }
        }.GetNewClosure()) -OnDeleteLine ({
            param([int]$idx)
            [void](& $fnSend ('memory-delete-line ' + $idx))
        }.GetNewClosure()) -OnResetMemory ({
            [void](& $fnSend 'memory-reset')
            [void](& $fnSend 'memory-dump')
            $lblSt.Text = 'Wyczyszczono pamięć bieżącego spotkania (RAM).'
        }.GetNewClosure()) -OnRunWrapUp ({
            if ($frmRef.Tag -and $frmRef.Tag.ContainsKey('RequestWrapUp')) {
                & $frmRef.Tag.RequestWrapUp
            }
        }.GetNewClosure())
        & $state.MemoryTimelineForm.Show
        return $state.MemoryTimelineForm
    }.GetNewClosure()

    $openFullView = {
        $docMarkdown = if ($state.LastMarkdown) { $state.LastMarkdown } else { $state.LastAnswer }
        if (-not $docMarkdown) { return }
        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Activate; return }
        $viewTitle = if ($state.LastCommandTitle) { $state.LastCommandTitle } elseif ($header.Text) { $header.Text } else { 'FF Assistant' }
        $viewSource = if ($state.LastSourceLabel) { $state.LastSourceLabel } else { $sourceLabel.Text }
        $fnCopy = $copyAnswerToClipboard
        $fnWritePreview = $openNotionWritePreview
        $st = $state
        $lblStatus = $Status
        $wpfNoticeRef = $wpfNotice
        $state.FullForm = New-FfWpfFullResultWindow -Title $viewTitle -Source $viewSource -Markdown $docMarkdown -NotionSources $state.NotionSources -NotionConflicts $state.NotionConflicts -NotionClient $state.NotionClient -OnOpenNotionUrl $openSafeNotionUrl -OnCopyText ({
            param([string]$plain)
            if (& $fnCopy $false $plain) { & $wpfNoticeRef.MarkCopied }
        }.GetNewClosure()) -OnCopyMarkdown ({
            param([string]$md)
            if (& $fnCopy $false $md) { & $wpfNoticeRef.MarkCopied }
        }.GetNewClosure()) -OnEdited ({
            param([string]$updatedMd)
            $st.LastMarkdown = $updatedMd
            if ($st.HistoryIndex -ge 0 -and $st.HistoryIndex -lt $st.AnswerHistory.Count) {
                $st.AnswerHistory[$st.HistoryIndex].Markdown = $updatedMd
            }
            $lblStatus.Text = 'Zaktualizowano odpowiedź lokalnie (bez zmian w Fireflies).'
        }.GetNewClosure()) -OnSaveNotion ({
            param([string]$docMd, [string]$nTitle, [string]$nClient)
            $fnTitle = if ($nTitle) { $nTitle } else { $viewTitle }
            & $fnWritePreview $fnTitle $docMd $nClient
        }.GetNewClosure())
        & $state.FullForm.Show
        if ($state.LastClipboardSeq -ne 0) {
            try {
                if ([FfLiveHintPopup]::GetClipboardSequenceNumber() -ne $state.LastClipboardSeq) {
                    $Status.Text = 'Schowek zmienił się od ostatniego kopiowania — użyj Kopiuj w oknie wyniku, aby wstawić ponownie.'
                }
            } catch {}
        }
    }.GetNewClosure()

    $presentEmotionView = {
        param($payload, [string]$disclaimerText = '')
        if ($null -eq $payload) { return }
        if ($state.EmotionForm -and -not $state.EmotionForm.IsDisposed) {
            & $state.EmotionForm.Close
            $state.EmotionForm = $null
        }
        $toneArr = @()
        if ($payload.PSObject.Properties['tone'] -and $null -ne $payload.tone) { $toneArr = @($payload.tone | ForEach-Object { [string]$_ }) }
        $evArr = @()
        if ($payload.PSObject.Properties['evidence'] -and $null -ne $payload.evidence) { $evArr = @($payload.evidence) }
        $riskArr = @()
        if ($payload.PSObject.Properties['communicationRisks'] -and $null -ne $payload.communicationRisks) { $riskArr = @($payload.communicationRisks | ForEach-Object { [string]$_ }) }
        $coachArr = @()
        if ($payload.PSObject.Properties['coaching'] -and $null -ne $payload.coaching) { $coachArr = @($payload.coaching | ForEach-Object { [string]$_ }) }
        $valStr = if ($payload.PSObject.Properties['valence']) { [string]$payload.valence } else { 'neutralny' }
        $intStr = if ($payload.PSObject.Properties['intensity']) { [string]$payload.intensity } else { 'niska' }
        $uncStr = if ($payload.PSObject.Properties['uncertainty']) { [string]$payload.uncertainty } else { 'wysoka' }
        $insufBool = if ($payload.PSObject.Properties['insufficientEvidence']) { [bool]$payload.insufficientEvidence } else { $false }
        $rewStr = if ($payload.PSObject.Properties['rewrite']) { [string]$payload.rewrite } else { '' }
        $fnCopy = $copyAnswerToClipboard

        $state.EmotionForm = New-FfWpfEmotionWindow -Title 'Analiza tonu i wydźwięku (Emotion — opt-in)' -Source $(if($isDesktop){'Fireflies Desktop (tylko bieżąca sesja)'}else{'Sesja Live (tymczasowa)'}) -Tone $toneArr -Valence $valStr -Intensity $intStr -Uncertainty $uncStr -InsufficientEvidence $insufBool -Evidence $evArr -CommunicationRisks $riskArr -Rewrite $rewStr -Coaching $coachArr -Disclaimer $disclaimerText -OnCopyRewrite ({
            param([string]$rewText)
            [void](& $fnCopy $false $rewText)
        }.GetNewClosure())
        & $state.EmotionForm.Show
        return $state.EmotionForm
    }.GetNewClosure()

    $state.OnCopyBridge = { return (& $copyAnswerToClipboard $false) }.GetNewClosure()
    $state.OnFullBridge = { & $openFullView }.GetNewClosure()
    $state.OnRefreshBridge = {
        param([bool]$preview = $false)
        if ($state.LastCommandId -ceq 'adhoc' -and $state.LastAdHocInstruction) {
            & $ask -RefreshFragment -PreviewOnly:$preview -AdHocInstruction $state.LastAdHocInstruction -AdHocRole $state.LastAdHocRole -UseNotion:([bool]$state.LastAdHocUseNotion)
        } else {
            & $ask -RefreshFragment -PreviewOnly:$preview -ExplicitCommandId $state.LastCommandId
        }
    }.GetNewClosure()
    $state.OnSwitchBridge = {
        param([string]$cid)
        # A live card may outlast its passive reader snapshot, even in the foreground.
        # Refresh before switching commands. Never retry a rejected AI request.
        if ($isDesktop -and $state.CapturedFromFireflies) {
            & $ask -RefreshFragment -ExplicitCommandId $cid
        } elseif ($isDesktop -and $state.HasCapturedContext) {
            & $ask -ExplicitCommandId $cid -Rerun
        } elseif (-not $isDesktop) {
            & $ask -ExplicitCommandId $cid
        }
    }.GetNewClosure()
    $state.SubmitCardAdHocFn = {
        param([string]$RawPrompt, [bool]$UseNotion = $false, [bool]$FollowUp = $false, [bool]$NotionOnly = $false)
        $cleanPrompt = & $normalizeAdHocInstruction $RawPrompt
        if (-not $cleanPrompt) {
            $Status.Text = 'Wpisz niepustą treść własnego pytania.'
            return
        }
        if ($NotionOnly) {
            & $ask -ExplicitCommandId 'adhoc' -AdHocInstruction $cleanPrompt -NotionOnly
        } elseif ($FollowUp) {
            & $ask -AdHocInstruction $cleanPrompt -FollowUp -UseNotion:([bool]$UseNotion)
        } elseif ($isDesktop -and $state.HasCapturedContext -and ($state.LastCapturedUtc -eq [DateTime]::MinValue -or ([DateTime]::UtcNow - $state.LastCapturedUtc).TotalSeconds -le 140)) {
            & $ask -AdHocInstruction $cleanPrompt -Rerun -UseNotion:([bool]$UseNotion)
        } else {
            & $ask -AdHocInstruction $cleanPrompt -UseNotion:([bool]$UseNotion)
        }
    }.GetNewClosure()
    $state.SelectAmbiguousClientFn = {
        param([string]$ClientName)
        $clean = ([string]$ClientName).Trim()
        if (-not $clean -or -not $state.Connected -or $state.Stopping) { return }
        $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($clean))
        [void](& $sendCommand ('notion-client ' + $b64))
        $state.LastNotionCandidates = @()
        $state.LastErrorCode = ''
        $state.ActiveFixActionId = ''
        $state.ActiveFixActionLabel = ''
        $spec = $state.PendingAmbiguousRetry
        $state.PendingAmbiguousRetry = $null
        if ($null -ne $spec) {
            $state.LastAskUtc = [DateTime]::MinValue
            if ($spec.WrapUp) {
                & $requestWrapUp -UseNotion:([bool]$spec.UseNotion) -RoleOverride ([string]$spec.AdHocRole) -ModelOverride ([string]$spec.WrapUpModel) -RefineInstruction ([string]$spec.WrapUpRefine)
            } elseif ($spec.External) {
                & $sendExternalTextRequest -Text ([string]$spec.Text) -CommandId ([string]$spec.CommandId) -AdHocInstruction ([string]$spec.AdHocInstruction) -AdHocRole ([string]$spec.AdHocRole) -UseNotion:([bool]$spec.UseNotion) -SourceKind ([string]$spec.SourceKind) -WindowTitle ([string]$spec.WindowTitle)
            } elseif ($spec.AdHocInstruction) {
                & $ask -ExplicitCommandId 'adhoc' -AdHocInstruction ([string]$spec.AdHocInstruction) -AdHocRole ([string]$spec.AdHocRole) -Rerun:([bool]$spec.Rerun) -UseNotion:([bool]$spec.UseNotion) -NotionOnly:([bool]$spec.NotionOnly) -FollowUp:([bool]$spec.FollowUp)
            } elseif ($spec.CommandId) {
                & $ask -ExplicitCommandId ([string]$spec.CommandId) -Rerun:([bool]$spec.Rerun)
            }
        }
    }.GetNewClosure()
    $state.DecideBoundaryFn = {
        param([string]$BoundaryId, [string]$Answer)
        $cleanId = ([string]$BoundaryId).Trim()
        $cleanAns = if ($Answer -ceq 'continue' -or $Answer -ceq 'new') { $Answer } else { 'cancel' }
        if (-not $cleanId -or $cleanId -cne [string]$state.PendingBoundaryId) { return }
        $pendingOp = [string]$state.PendingBoundaryOp
        $state.PendingBoundaryId = ''
        $state.PendingBoundaryOp = ''
        & $wpfNotice.SetBoundaryPrompt ''
        if ($cleanAns -ne 'cancel') {
            $contMsg = if ($cleanAns -eq 'new') { 'Rozpoczynam nową rozmowę i pobieram podpowiedź…' } else { 'Kontynuuję rozmowę i pobieram podpowiedź…' }
            $Status.Text = $contMsg
            if (-not $state.AutoQuestionsOperation -or $state.AutoQuestionsOperation -cne $pendingOp) {
                & $presentNotice ($state.LastCommandTitle) $contMsg 'Fireflies Desktop' $false $false $true ($state.LastCommandId) $false
            }
        } else {
            $Status.Text = 'Anulowano próbę na granicy spotkania.'
        }
        [void](& $sendCommand ('boundary ' + $cleanId + ' ' + $cleanAns))
    }.GetNewClosure()
    $focusCardAdHoc = {
        if (-not $state.Connected -or $state.Stopping) { return }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $Status.Text = 'LIVE: poczekaj na zakończenie bieżącej podpowiedzi przed wpisaniem własnego pytania.'
            return
        }
        if ($wpfNotice.Context.Controls.AdHocPanel.Visibility -eq [System.Windows.Visibility]::Visible) {
            & $wpfNotice.FocusAdHoc
            $Status.Text = 'Wpisz własne pytanie na karcie i zatwierdź Enterem (Esc anuluje).'
        }
    }.GetNewClosure()
    $focusCardNotionOnly = {
        if (-not $state.Connected -or $state.Stopping) { return }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $Status.Text = 'LIVE: poczekaj na zakończenie bieżącej odpowiedzi przed wpisaniem pytania do Notion.'
            return
        }
        if (-not (& $wpfNotice.IsShown)) {
            & $presentNotice 'Tylko Notion' 'Wpisz pytanie lub użyj @dokument (Shift+Enter = szybki podgląd bez AI).' 'Notion' $false $false $false 'adhoc' $false $false @() @() '' ''
        }
        & $wpfNotice.SetAdHocNotionOnly $true
        & $wpfNotice.FocusAdHoc
        $Status.Text = 'Tryb Tylko Notion: wpisz pytanie lub @dokument (Enter = AI, Shift+Enter = szybki podgląd $0).'
    }.GetNewClosure()
    $triggerCopyShortcut = {
        if (-not $wpfNotice.Context.Controls.CopyBtn.IsEnabled) {
            $Status.Text = 'Brak gotowej podpowiedzi do skopiowania.'
            return
        }
        $ok = & $copyAnswerToClipboard $false
        & $wpfNotice.MarkCopied ([bool]$ok)
    }.GetNewClosure()
    $triggerRefreshShortcut = {
        if (-not $state.Connected -or $state.Stopping) { return }
        if ($state.OnRefreshBridge) { & $state.OnRefreshBridge }
    }.GetNewClosure()
    $triggerPinShortcut = {
        if (-not $state.Connected -or $state.Stopping) { return }
        if (-not (& $wpfNotice.IsShown) -and ($state.AnswerHistory.Count -gt 0 -or $state.LastAnswer -or $state.LastMarkdown)) {
            & $wpfNotice.Present
        }
        & $wpfNotice.TogglePin
        $Status.Text = if ($wpfNotice.Context.Pinned) { 'Karta przypięta nad innymi oknami.' } else { 'Karta odpięta.' }
    }.GetNewClosure()
    $triggerFullShortcut = {
        if (-not $wpfNotice.Context.Controls.FullBtn.IsEnabled) {
            $Status.Text = 'Brak wyniku do otwarcia w pełnym widoku.'
            return
        }
        & $openFullView
    }.GetNewClosure()

    # FF-125: three separate controls. Each sends one worker command; the worker answers with live.controls.
    $liveControl = {
        param([string]$Which)
        if (-not $state.Connected -or $state.Stopping) { return $false }
        $cmd = switch ($Which) {
            'stop'  { 'audio-stop' }
            'pause' { if ($state.LivePaused) { 'live-resume' } else { 'live-pause' } }
            'mute'  { if ($state.AudioMuted) { 'audio-unmute' } else { 'audio-mute' } }
            default { '' }
        }
        if (-not $cmd) { return $false }
        $state.LastHeartbeatUtc = [DateTime]::UtcNow
        if ($Which -eq 'pause' -and $state.LivePaused) {
            $state.AwaitingExplicitResume = $false
            $state.ResumeOnUnlock = $false
        }
        return [bool](& $sendCommand $cmd)
    }.GetNewClosure()
    $state.OnLiveControlsMessage = {
        param($msg)
        if ($msg.type -eq 'live.audio') {
            $Status.Text = if ($msg.stopped -eq $true) { 'Zatrzymano odczyt.' } else { 'Nic nie jest teraz odczytywane.' }
            return
        }
        if ($msg.action -eq 'blocked') { $Status.Text = $errorMessages['live_paused']; return }
        $state.LivePaused = [bool]$msg.paused
        $state.AudioMuted = [bool]$msg.muted
        if (-not $state.LivePaused) {
            $state.AwaitingExplicitResume = $false
            $state.ResumeOnUnlock = $false
        }
        $mainHost = $Form.Tag.WpfMainHost
        if ($null -ne $mainHost -and $null -ne $mainHost.SetLiveFlags) { & $mainHost.SetLiveFlags $state.LivePaused $state.AudioMuted }
        $confirmation = switch ([string]$msg.action) {
            'pause'  { 'Live wstrzymany: nowe żądania nie są wysyłane. Wznów tym samym skrótem.' }
            'resume' { 'Live wznowiony.' }
            'mute'   { 'Dźwięk wyciszony. Odpowiedzi tekstowe działają dalej.' }
            'unmute' { 'Dźwięk włączony.' }
            default  { $null }
        }
        if ($null -eq $confirmation) { return }
        $Status.Text = $confirmation
        # Pause stays in the footer while it lasts; the other confirmations fade back to the session
        # state after a few seconds (the status pill keeps showing pause and mute).
        if ([string]$msg.action -ne 'pause') {
            $fadeTimer = New-Object System.Windows.Forms.Timer
            $fadeTimer.Interval = 6000
            $fadeTimer.Add_Tick({
                $fadeTimer.Stop(); $fadeTimer.Dispose()
                if ($Status.Text -ceq $confirmation) {
                    $Status.Text = if ($state.LivePaused) { 'Live wstrzymany: nowe żądania nie są wysyłane. Wznów tym samym skrótem.' } else { 'Sesja trwa.' }
                }
            }.GetNewClosure())
            $fadeTimer.Start()
        }
    }.GetNewClosure()
    $dispatchCardAction = {
        param([string]$ActionId)
        $cleanId = ([string]$ActionId).Trim()
        if ($cleanId.StartsWith('__ff_action:', [StringComparison]::Ordinal)) {
            $cleanId = $cleanId.Substring(12)
        }
        switch ($cleanId) {
            'open_calendar'    { & $openCalendar; return $true }
            'default_hint'     { & $ask; return $true }
            'adhoc_focus'      { & $focusCardAdHoc; return $true }
            'notion_only_focus'{ & $focusCardNotionOnly; return $true }
            'copy_answer'      { & $triggerCopyShortcut; return $true }
            'refresh_capture'  { & $triggerRefreshShortcut; return $true }
            'toggle_pin'       { & $triggerPinShortcut; return $true }
            'open_full'        { & $triggerFullShortcut; return $true }
            'clipboard_assist' { & $askClipboardAssist -FromHotkey; return $true }
            'stop_audio'       { return (& $liveControl 'stop') }
            'pause_live'       { return (& $liveControl 'pause') }
            'mute_audio'       { return (& $liveControl 'mute') }
            default            { return $false }
        }
    }.GetNewClosure()

    $dispatchMouseButton = {
        param([int]$XButton)
        if (-not $state.Connected -or $state.Stopping -or $Form.IsDisposed -or $state.Closing) { return $false }
        $sc = $state.ActionShortcuts
        if ($null -eq $sc -or -not [bool]$sc.mouseHookEnabled) { return $false }
        $mappedAction = if ($XButton -eq 1) { [string]$sc.mouseXButton1 } elseif ($XButton -eq 2) { [string]$sc.mouseXButton2 } else { 'none' }
        if (-not $mappedAction -or $mappedAction -ceq 'none') { return $false }
        return (& $dispatchCardAction $mappedAction)
    }.GetNewClosure()

    $applyUpdatedCommands = {
        try {
            $wasConnected = $state.Connected
            & $loadCommandDefs
            & $setCalendarShortcut
            & $refreshCommandSelector
            & $updateHotkeyHint
            $activeSelId = if ($selector.SelectedIndex -ge 0 -and $selector.SelectedIndex -lt $state.CommandDefs.Count) { [string]$state.CommandDefs[$selector.SelectedIndex].Id } else { [string]$state.CommandDefs[0].Id }
            & $wpfNotice.SetCommands $state.CommandDefs $activeSelId ($state.Connected -and (-not $state.Stopping))
            & $wpfNotice.SetActionShortcuts $state.ActionShortcuts
            if ($null -ne $state.SyncWpfCommandsFn) { & $state.SyncWpfCommandsFn }
            if ($wasConnected) {
                $hk = & $registerConfiguredHotkeys
                $reloadedLive = $false
                if ($isDesktop) { $reloadedLive = & $sendCommand 'reload-commands' }
                $allBusy = @($hk.busy) + @($hk.actionBusy)
                $busyNote = if ($allBusy.Count -gt 0) { ' Zajęte skróty: ' + ($allBusy -join ', ') + '.' } else { '' }
                if ($reloadedLive) {
                    $Status.Text = 'Zastosowano nowe polecenia i skróty w aktywnej sesji.' + $busyNote
                } else {
                    $Status.Text = 'Zaktualizowano skróty. Zatrzymaj i uruchom sesję ponownie dla nowych promptów.' + $busyNote
                }
            } else {
                $Status.Text = 'Zaktualizowano polecenia i skróty.'
            }
            if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
        } catch {
            $Status.Text = 'Nie udało się zastosować zmian z edytora poleceń.'
        }
    }.GetNewClosure()

    $btnCommands.Add_Click({
        $editorScript = Join-Path $PSScriptRoot 'Edytor-polecen.ps1'
        if (-not (Test-Path -LiteralPath $editorScript -PathType Leaf)) { return }
        if ($null -ne $state.CommandsEditorProcess) {
            try {
                if (-not $state.CommandsEditorProcess.HasExited) {
                    $Status.Text = 'Edytor poleceń jest już otwarty.'
                    return
                }
            } catch {}
        }
        try {
            $epArgs = @('-NoLogo','-NoProfile','-STA','-File',('"' + $editorScript + '"'),'-ConfigPath',('"' + $commandsConfigPath + '"'))
            if ([string]$env:FF_HIDDEN_HOST -eq '1') { $epArgs = @('-WindowStyle','Hidden') + $epArgs }
            $ep = Start-Process -FilePath 'powershell.exe' -ArgumentList $epArgs -PassThru
            $state.CommandsEditorProcess = $ep
            $Status.Text = 'Otwarto edytor poleceń…'
            if ($null -ne $state.CommandsEditorTimer) {
                try { $state.CommandsEditorTimer.Stop(); $state.CommandsEditorTimer.Dispose() } catch {}
                $state.CommandsEditorTimer = $null
            }
            $edTimer = New-Object Windows.Forms.Timer
            $edTimer.Interval = 250
            $edStRef = $state
            $edFrmRef = $Form
            $edApplyFn = $applyUpdatedCommands
            $edTimer.Add_Tick({
                $epCur = $edStRef.CommandsEditorProcess
                if ($null -eq $epCur) {
                    $edTimer.Stop()
                    return
                }
                if (-not $epCur.HasExited) { return }
                $edTimer.Stop()
                try { $epCur.Dispose() } catch {}
                $edStRef.CommandsEditorProcess = $null
                try { $edTimer.Dispose() } catch {}
                if ($edStRef.CommandsEditorTimer -eq $edTimer) { $edStRef.CommandsEditorTimer = $null }
                if ($edFrmRef.IsDisposed -or $edStRef.Closing) { return }
                & $edApplyFn
            }.GetNewClosure())
            $state.CommandsEditorTimer = $edTimer
            $edTimer.Start()
        } catch {
            $Status.Text = 'Nie udało się otworzyć edytora poleceń.'
        }
    }.GetNewClosure())

    $btnApiKey.Add_Click({
        & $openApiKeyDialog
        $null = & $getKeyStatus -Force
        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
    }.GetNewClosure())
    $openKnowledgeWindow = {
        if ($technical) { $Status.Text = 'Opcja niedostępna w izolowanym profilu odbioru P0.'; return }
        if (-not (Import-FfNotionKnowledgeModule)) {
            $Status.Text = 'Moduł Wiedza (NotionKnowledgeWindow.ps1) nie został załadowany.'
            return
        }
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) {
            if ($state.UnifiedEditor) { [void](& $state.UnifiedEditor.ShowKnowledge $state.KnowledgeForm) } else { & $state.KnowledgeForm.Activate }
            if ($state.Connected -and $isDesktop) { [void](& $sendCommand 'notion-status') }
            return
        }
        $knIsDemo = ($DesktopMode -ne 'Live')
        $fnSend = $sendCommand
        $fnLoadCmds = $loadCommandDefs
        $fnRefSel = $refreshCommandSelector
        $fnUpdHk = $updateHotkeyHint
        $stRef = $state
        $wpfNoticeRef = $wpfNotice
        $fnSyncCmds = { if ($null -ne $stRef.SyncWpfCommandsFn) { & $stRef.SyncWpfCommandsFn }; & $wpfNoticeRef.SetCommands $stRef.CommandDefs ([string]$stRef.CommandDefs[0].Id) ($stRef.Connected -and (-not $stRef.Stopping)) }.GetNewClosure()
        $fnOpenUrl = $openSafeNotionUrl
        $lblSt = $Status
        $cmdCfg = $commandsConfigPath
        $nCfg = $notionConfigPath
        $fnAsk = $ask
        $fnNormAdHoc = $normalizeAdHocInstruction
        $dModeKn = $DesktopMode

        $state.KnowledgeForm = New-FfWpfKnowledgeWindow -SourcesConfigPath $nCfg -IsDemo $knIsDemo -OnSync ({
            param($force)
            if (-not $stRef.Connected) { $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby zsynchronizować Notion.'; return }
            $c = if ($force) { 'notion-sync force' } else { 'notion-sync' }
            [void](& $fnSend $c)
        }.GetNewClosure()) -OnTestConnection ({
            if (-not $stRef.Connected) { $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby przetestować Notion.'; return }
            [void](& $fnSend 'notion-test')
        }.GetNewClosure()) -OnDiscoverSources ({
            if (-not $stRef.Connected) { $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby wykryć źródła Notion.'; return }
            [void](& $fnSend 'notion-discover')
        }.GetNewClosure()) -OnAskAiNotion ({
            param([string]$qText)
            if (-not $stRef.Connected -or $stRef.Stopping) {
                $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby zapytać AI o bazę Notion.'
                return
            }
            $cleanQ = & $fnNormAdHoc $qText
            if (-not $cleanQ) { return }
            $stRef.LastAskUtc = [DateTime]::MinValue
            & $fnAsk -ExplicitCommandId 'adhoc' -AdHocInstruction $cleanQ -NotionOnly
        }.GetNewClosure()) -OnSearch ({
            param([string]$q, [string]$cl, [string]$dFrom)
            if (-not $stRef.Connected) { $lblSt.Text = 'Uruchom sesję Desktop, aby przeszukiwać indeks Notion.'; return }
            $opId = [Guid]::NewGuid().ToString('N')
            $stRef.LastSearchOpId = $opId
            $payload = (@{ query = $q; client = $cl; dateFrom = $dFrom; limit = 15 } | ConvertTo-Json -Compress)
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))
            [void](& $fnSend ('notion-search ' + $opId + ' ' + $b64))
        }.GetNewClosure()) -OnPinClient ({
            param([string]$clVal)
            if (-not $stRef.Connected) { return }
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($clVal))
            [void](& $fnSend ('notion-client ' + $b64))
        }.GetNewClosure()) -OnReloadConfig ({
            if ($stRef.Connected) { [void](& $fnSend 'notion-reload') }
        }.GetNewClosure()) -OnSaveToken ({
            param([string]$tok)
            $res = Save-FfNotionApiToken -Token $tok
            $trimmed = if ($null -eq $tok) { '' } else { $tok.Trim() }
            if ($stRef.Connected -and $dModeKn -eq 'Live' -and $trimmed) {
                $b64Tok = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($trimmed))
                [void](& $fnSend ('notion-set-token ' + $b64Tok))
                [void](& $fnSend 'notion-test')
                [void](& $fnSend 'notion-sync')
                $lblSt.Text = 'Zapisano token Notion w DPAPI (' + [string]$res.Masked + ') i uruchomiono synchronizację w aktywnej sesji.'
            } else {
                $lblSt.Text = 'Zapisano token Notion w DPAPI (' + [string]$res.Masked + ').'
            }
        }.GetNewClosure()) -OnClearToken ({
            [void](Remove-FfNotionApiToken)
            if ($stRef.Connected -and $dModeKn -eq 'Live') {
                [void](& $fnSend 'notion-set-token clear')
            }
            $lblSt.Text = 'Usunięto token Notion z DPAPI.'
        }.GetNewClosure()) -OnGetTokenStatus ({
            if (Get-Command Get-FfNotionApiTokenStatus -CommandType Function -ErrorAction SilentlyContinue) { return (Get-FfNotionApiTokenStatus) }
            return [pscustomobject]@{ HasKey = $false; Source = 'none'; Masked = '' }
        }.GetNewClosure()) -OnGetCtrlAlt7Notion ({
            $list = @(Read-FirefliesCommands $cmdCfg)
            $hit = @($list | Where-Object { $_.Id -ceq 'answer-short' -or [string]$_.Shortcut -ieq 'Ctrl+Alt+7' }) | Select-Object -First 1
            if ($null -ne $hit -and $null -ne $hit.PSObject.Properties['UseNotion']) { return [bool]$hit.UseNotion }
            return $false
        }.GetNewClosure()) -OnToggleCtrlAlt7Notion ({
            $list = @(Read-FirefliesCommands $cmdCfg)
            $changed = $false
            $nextState = $false
            for ($k = 0; $k -lt $list.Count; $k++) {
                if ($list[$k].Id -ceq 'answer-short' -or [string]$list[$k].Shortcut -ieq 'Ctrl+Alt+7') {
                    $curU = if ($null -ne $list[$k].PSObject.Properties['UseNotion']) { [bool]$list[$k].UseNotion } else { $false }
                    $nextState = -not $curU
                    # Older/default command entries may lack UseNotion; plain assignment would throw.
                    $list[$k] | Add-Member -NotePropertyName UseNotion -NotePropertyValue $nextState -Force
                    $changed = $true
                }
            }
            if ($changed) {
                Save-FirefliesCommands -Path $cmdCfg -Commands $list
                & $fnLoadCmds; & $fnRefSel; & $fnUpdHk; & $fnSyncCmds
                if ($stRef.Connected) { [void](& $fnSend 'reload-commands') }
                $lblSt.Text = if ($nextState) { 'Włączono kontekst Notion dla Ctrl+Alt+7 (zapisano z kopią .bak).' } else { 'Wyłączono kontekst Notion dla Ctrl+Alt+7.' }
            }
        }.GetNewClosure()) -OnOpenUrl $fnOpenUrl -OnCloseEmbedded ({ if ($stRef.UnifiedEditor) { [void](& $stRef.UnifiedEditor.Leave) } else { & $stRef.KnowledgeForm.Close } }.GetNewClosure()) -OnBuildBrief ({
            param([string]$cl, [string]$qTxt)
            if (-not $stRef.Connected) { $lblSt.Text = 'Uruchom sesję, aby przygotować brief.'; return }
            $opId = [Guid]::NewGuid().ToString('N')
            $stRef.LastBriefOpId = $opId
            $bPay = (@{ client = $cl; query = $qTxt; meetingTitle = $stRef.ActiveMeetingWindowTitle } | ConvertTo-Json -Compress)
            $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($bPay))
            [void](& $fnSend ('notion-brief ' + $opId + ' ' + $b64))
            $lblSt.Text = 'Przygotowywanie Briefu przed spotkaniem...'
        }.GetNewClosure())

        if ($state.UnifiedEditor) { [void](& $state.UnifiedEditor.ShowKnowledge $state.KnowledgeForm) } else { & $state.KnowledgeForm.Show }
        if ($null -ne $state.LastNotionStatus) { & $state.KnowledgeForm.UpdateStatus $state.LastNotionStatus }
        if ($state.Connected -and $isDesktop) {
            [void](& $sendCommand 'notion-status')
            $opInit = [Guid]::NewGuid().ToString('N')
            $state.LastSearchOpId = $opInit
            $initB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"query":"","limit":15}'))
            [void](& $sendCommand ('notion-search ' + $opInit + ' ' + $initB64))
        }
    }.GetNewClosure()

    $btnKnowledge.Add_Click({ & $openKnowledgeWindow }.GetNewClosure())

    $btnEmotion.Add_Click({
        if (-not $state.Connected -or $state.Stopping) {
            $Status.Text = 'Najpierw uruchom sesję (Demo lub Live), aby wykonać analizę tonu.'
            return
        }
        if (-not $state.EmotionOptInConsented) {
            $consentBody = 'Analiza tonu (Emotion V1.1) wymaga jawnej zgody (opt-in).' + [Environment]::NewLine + [Environment]::NewLine + 'Ocenia wyłącznie obserwowalne cechy języka bez diagnoz psychologicznych i bez zapisu na dysku. Uruchomić analizę w tej sesji?'
            if (-not (& $showLiveConfirm 'FF Assistant — zgoda Emotion (opt-in)' $consentBody 'Info' 'Włącz analizę' 'Anuluj')) {
                $Status.Text = 'Anulowano analizę tonu (wymagany opt-in).'
                return
            }
            $state.EmotionOptInConsented = $true
        }
        $emoId = [Guid]::NewGuid().ToString('N')
        if ($measure -and $traces.Count -lt 32) { $traces[$emoId] = [Diagnostics.Stopwatch]::StartNew() }
        if (& $sendCommand ('emotion optin ' + $emoId)) {
            $Status.Text = 'Emotion: analizuję obserwowalny ton wypowiedzi (opt-in)…'
        } else {
            & $finishTrace $emoId 'no_result' $null $null $null
            $Status.Text = 'Emotion: nie udało się wysłać żądania analizy.'
        }
    }.GetNewClosure())

    $btnStart.Add_Click({ & $start }.GetNewClosure())
    $btnHint.Add_Click({ & $ask }.GetNewClosure())
    $btnStop.Add_Click({ & $stop }.GetNewClosure())
    $btnSlice.Add_Click({
        if (-not $state.ApprovalId -or -not $state.FullCapturedPreview) { return }
        if ($DesktopPreview.SelectionLength -le 0) {
            $Status.Text = 'Zaznacz fragment transkrypcji myszą lub klawiaturą w podglądzie powyżej, a potem kliknij Wyślij zaznaczenie.'
            return
        }
        $baseText = if ($null -ne $state.PreviewSlice) { $DesktopPreview.Text } else { $DesktopPreview.Text }
        $rawSelStart = [Math]::Max(0, [int]$DesktopPreview.SelectionStart)
        $rawSelLen = [Math]::Max(0, [int]$DesktopPreview.SelectionLength)
        $prefixLf = ($baseText.Substring(0, [Math]::Min($rawSelStart, $baseText.Length))).Replace("`r`n", "`n").Length
        $selLf = ($baseText.Substring([Math]::Min($rawSelStart, $baseText.Length), [Math]::Min($rawSelLen, [Math]::Max(0, $baseText.Length - $rawSelStart)))).Replace("`r`n", "`n")
        if ([string]::IsNullOrWhiteSpace($selLf)) {
            $Status.Text = 'Zaznaczony fragment jest pusty.'
            return
        }
        $offsetBase = if ($null -ne $state.PreviewSlice) { [int]$state.PreviewSlice.start } else { 0 }
        $newStart = $offsetBase + $prefixLf
        $newEnd = [Math]::Min($state.FullCapturedPreview.Length, $newStart + $selLf.Length)
        $sliceText = $state.FullCapturedPreview.Substring($newStart, $newEnd - $newStart)
        if ([string]::IsNullOrWhiteSpace($sliceText)) { return }
        $state.PreviewSlice = @{ start = $newStart; end = $newEnd }
        $DesktopPreview.Text = $sliceText.Replace("`r`n", "`n").Replace("`n", "`r`n")
        $btnRestoreSlice.Enabled = $true
        $Status.Text = 'Wybrano fragment (' + $sliceText.Length + ' zn.) — Wyślij przekaże tylko ten wycinek.'
    }.GetNewClosure())

    $btnRestoreSlice.Add_Click({
        if (-not $state.FullCapturedPreview) { return }
        $state.PreviewSlice = $null
        $DesktopPreview.Text = $state.FullCapturedPreview.Replace("`r`n", "`n").Replace("`n", "`r`n")
        $btnRestoreSlice.Enabled = $false
        $Status.Text = 'Przywrócono cały pobrany fragment do podglądu.'
    }.GetNewClosure())

    $approve.Add_Click({
        $id = $state.ApprovalId
        $approvedText = if ($null -ne $state.PreviewSlice) {
            $start = [int]$state.PreviewSlice.start
            $end = [int]$state.PreviewSlice.end
            $state.FullCapturedPreview.Substring($start, $end - $start)
        } else { [string]$state.FullCapturedPreview }
        $approveCmd = if ($null -ne $state.PreviewSlice) {
            'decide ' + $id + ' approve ' + [string]$state.PreviewSlice.start + ':' + [string]$state.PreviewSlice.end
        } else {
            'decide ' + $id + ' approve'
        }
        if ($id -and (& $sendCommand $approveCmd)) {
            & $closeDeltaReview
            $state.PendingApprovedDelta = [pscustomobject]@{ OperationId = [string]$state.DesktopRequest; Text = $approvedText }
            $state.ComparePreviewPending = $false
            $state.ApprovalId = ''
            $state.FullCapturedPreview = ''
            $state.PreviewSlice = $null
            $btnSlice.Enabled = $false
            $btnRestoreSlice.Enabled = $false
            $approve.Enabled = $false
            $DesktopPreview.Clear()
            $Status.Text = 'Analiza…'
            & $presentNotice ($state.LastCommandTitle) 'Analiza w OpenAI…' 'Fireflies Desktop' $false $false $true ($state.LastCommandId) $false
        }
    }.GetNewClosure())
    $btnCancel.Add_Click({
        $state.LastAskUtc = [DateTime]::MinValue
        & $closeDeltaReview
        $state.PendingApprovedDelta = $null
        $state.ComparePreviewPending = $false
        if ($isDesktop -and $state.DesktopRequest -and (& $sendCommand 'cancel')) {
            $state.CancelRequested = $true
            $state.PendingBoundaryId = ''
            $state.PendingBoundaryOp = ''
            & $wpfNotice.SetBoundaryPrompt ''
            $state.ApprovalId = ''
            $state.FullCapturedPreview = ''
            $state.PreviewSlice = $null
            $DesktopPreview.Clear()
            $btnSlice.Enabled = $false
            $btnRestoreSlice.Enabled = $false
            $approve.Enabled = $false
            $btnCancel.Enabled = $false
            & $resetStream
            $resultLabel.Text = ''
            & $dismissNotice
            $Status.Text = 'Anulowanie…'
            return
        }
        if ($state.Connected -and $state.ActiveHint -and -not $state.CancelRequested -and (& $sendCommand 'cancel')) {
            # Once the user cancels, do not show a concurrently arriving hint.ready.
            $state.CancelRequested = $true
            & $resetStream
            $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
            $state.LastHintJobId = ''
            $sourceLabel.Text = ''
            $resultLabel.Text = ''
            & $dismissNotice
            $btnCancel.Enabled = $false
            $Status.Text = 'LIVE: anuluję bieżącą podpowiedź…'
        }
    }.GetNewClosure())
    $hotkey.add_Pressed(({
        $targetCmd = [string]$hotkey.LastCommandId
        if (-not (& $dispatchCardAction $targetCmd)) {
            & $ask -ExplicitCommandId $targetCmd
        }
    }.GetNewClosure()))
    if ($null -ne $mouseHook) {
        $mouseHook.add_XButtonPressed(({
            param($sender, $btnNum)
            $null = $sender
            [void](& $dispatchMouseButton ([int]$btnNum))
        }.GetNewClosure()))
    }
    $copy.Add_Click({ [void](& $copyAnswerToClipboard $false) }.GetNewClosure())
    $pin.Add_Click({ & $wpfNotice.TogglePin }.GetNewClosure())
    $full.Add_Click({ & $openFullView }.GetNewClosure())
    $close.Add_Click({ & $dismissNotice }.GetNewClosure())
    $popup.Add_FormClosing({
        if (-not $state.Closing) { $_.Cancel = $true; $popup.Dismiss() }
    }.GetNewClosure())

    $drainStdout = {
        if ($state.DrainingStdout -or $null -eq $state.Process) { return }
        $state.DrainingStdout = $true
        try {
            $p = $state.Process
            $pendingStreamPaint = $null
            for ($i = 0; $i -lt 8 -and $null -ne $state.Process -and $null -ne $state.PendingLine -and $state.PendingLine.IsCompleted; $i++) {
            try {
                $line = $state.PendingLine.GetAwaiter().GetResult()
                if ($null -eq $line) {
                    $restartIdle = & $canRestartIdleWorker
                    & $terminate 'proces zakończył działanie'
                    if ($restartIdle) { & $Form.Tag.RestartIdleWorker }
                    return
                }
                if ($line.Length -lt 2 -or $line.Length -gt 2097152 -or (!$isDesktop -and $line.Length -gt 8192)) { throw 'Invalid JSON line length' }
                $msg = ConvertFrom-Json -InputObject $line -ErrorAction Stop
                $traceId = ''
                $arrived = $null
                if ($measure -and $null -ne $msg.latency) {
                    $traceId = [string]$msg.latency.operationId
                    if ($traceId -and $traces.ContainsKey($traceId)) { $arrived = $traces[$traceId].Elapsed.TotalMilliseconds }
                }
                if ([string]::IsNullOrWhiteSpace([string]$msg.type)) { throw 'Missing type' }
                if ($msg.type -eq 'auto.status') {
                    if ($state.AutoToken -and $msg.token -ceq $state.AutoToken) {
                        if ($msg.state -eq 'active' -and $msg.reason -eq 'baseline') { $state.AutoBaselineToken = $msg.token }
                        if ($msg.state -eq 'off') { $state.AutoBaselineToken = ''; $state.AutoToken = ''; & $state.ClearAutoResult $false }
                        if ($msg.state -eq 'paused') { & $state.ClearAutoResult $true }
                        if ($msg.state -ne 'active' -or $msg.reason -eq 'resumed') { $state.AutoPaused = ($msg.state -ne 'active') }
                        & $wpfNotice.SetAutoPaused $state.AutoPaused
                        $srcElS = $null
                        try { $srcElS = $wpfNotice.Context.Window.FindName('SourceText') } catch {}
                        if ($msg.reason -eq 'resumed' -and $null -ne $srcElS -and $srcElS.Text -ceq 'Automatyczna sugestia') {
                            & $wpfNotice.SetState 'Sugestie' 'Obserwacja wznowiona.' 'Automatyczna sugestia'
                        }
                        # FF-134: plain-language reasons; a key or account that cannot work offers the local mode.
                        $reason = [string]$msg.reason
                        $aiDown = $msg.state -eq 'off' -and [string]$msg.fallback -ceq 'local'
                        if ($aiDown) {
                            $why = if ($errorMessages.ContainsKey($reason)) { $errorMessages[$reason] } else { $errorMessages['ai_unavailable'] }
                            $Status.Text = 'Sugestie z AI wyłączone, nic więcej nie jest wysyłane. ' + $why + ' Możesz uruchomić sugestie lokalne (bez AI) z menu Sugestie.'
                            & $wpfNotice.SetState 'Sugestie z AI wyłączone' ($why + "`nMożesz uruchomić sugestie lokalne (bez AI) z menu Sugestie albo poprosić o podpowiedź ręcznie po naprawie.") 'Automatyczna sugestia'
                        } elseif ($msg.state -eq 'paused' -and $reason -in @('ai_rate_limited','ai_timeout','ai_unavailable','budget_rate_limit','budget_cost_limit','budget_unavailable','pricing_unavailable')) {
                            $Status.Text = 'Sugestie wstrzymane: ' + $errorMessages[$reason] + ' Wznów je, gdy usługa wróci.'
                        } else {
                            $Status.Text = 'Sugestie: ' + $msg.state + ' (' + $reason + ')'
                        }
                    }
                } elseif ($msg.type -eq 'live.controls' -or $msg.type -eq 'live.audio') {
                    & $state.OnLiveControlsMessage $msg
                } elseif ($msg.type -eq 'auto.offer') {
                    # FF-116: only ids and a category arrive; the utterance stays in the worker.
                    if ($state.Connected -and -not $state.Stopping -and -not $state.AutoPaused -and $state.AutoToken -and $msg.token -ceq $state.AutoToken -and [string]$msg.offerId -match '^o\d{1,6}$') {
                        if (!$state.OfferPill) { $state.OfferPill = & $state.CreateOffer }
                        $ttl = 30
                        if ($null -ne $msg.expiresAtMs) {
                            $left = ([double]$msg.expiresAtMs - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) / 1000
                            if ($left -ge 1 -and $left -le 120) { $ttl = [int][Math]::Floor($left) }
                        }
                        & $state.OfferPill.Show ([string]$msg.offerId) ([string]$msg.category) $ttl
                    }
                } elseif ($msg.type -eq 'auto.offer.withdraw') {
                    if ($state.OfferPill -and $state.AutoToken -and $msg.token -ceq $state.AutoToken) { & $state.OfferPill.Withdraw ([string]$msg.offerId) }
                } elseif ($msg.type -eq 'auto.offer.rejected') {
                    if ($state.OfferPill) { & $state.OfferPill.Withdraw ([string]$msg.offerId) }
                    if ($state.AutoToken -and $msg.token -ceq $state.AutoToken) {
                        $why = switch ([string]$msg.reason) {
                            'expired' { 'propozycja wygasła' }
                            'withdrawn' { 'propozycja nieaktualna' }
                            'paused' { 'sugestie wstrzymane' }
                            'nothing_to_suggest' { 'brak przydatnej podpowiedzi' }
                            default { 'nie udało się przygotować podpowiedzi' }
                        }
                        $nothingSent = [string]$msg.reason -in @('expired','withdrawn','paused','stopped')
                        $Status.Text = 'Sugestie: ' + $why + $(if ($nothingSent) { ' — nic nie wysłano.' } else { '.' })
                    }
                } elseif ($msg.type -eq 'auto.usage') {
                    if ($state.AutoToken -and $msg.token -ceq $state.AutoToken -and -not $state.AutoPaused -and $null -ne $msg.estimate) {
                        $Status.Text = ('Sugestie: {0} analiz. Szacunkowe zużycie wspólnego budżetu w miesiącu: {1:N4} USD.' -f $msg.requests, $msg.estimate.usd)
                    }
                } elseif ($msg.type -eq 'auto.suggestion.withdrawn') {
                    if ($msg.reason -eq 'superseded' -and $state.AutoToken -and $msg.token -ceq $state.AutoToken -and
                        $state.LastSourceLabel -eq 'Automatyczna sugestia' -and !$state.DesktopRequest -and !$state.ActiveHint) {
                        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @()
                        $state.LastSourceLabel = ''; $state.LastCommandTitle = ''
                        & $presentNotice 'Sugestie' 'Poprzednia sugestia jest już nieaktualna.' '' $false $false $false '' $false $true @() @()
                    }
                } elseif ($msg.type -eq 'auto.suggestion') {
                    if ($state.Connected -and -not $state.Stopping -and -not $state.AutoPaused -and $state.AutoToken -and $msg.token -ceq $state.AutoToken -and -not $state.DesktopRequest -and -not $state.ActiveHint) {
                        $state.LastAnswer = [string]$msg.text
                        $state.LastMarkdown = $state.LastAnswer
                        $state.NotionSources = @($msg.sources)
                        $state.NotionConflicts = @(); $state.NotionClient = ''
                        $state.LastSourceLabel = 'Automatyczna sugestia'; $state.LastCommandTitle = 'Sugestia podczas spotkania'
                        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
                        & $presentNotice ('Sugestia · ' + $msg.category) $state.LastAnswer $state.LastSourceLabel $true $false $false '' $false $true $state.NotionSources @()
                    }
                } elseif ($msg.type -eq 'session.status') {
                    $value = [string]$msg.status
                    if ($value -notin @('connected','connecting','reconnecting','degraded','error','stopped')) { throw 'Unexpected status' }
                    if ($value -eq 'connected') {
                        if ($null -eq $state.WorkerReadyMs -and $null -ne $state.BootStages) {
                            $state.BootStages.received_ms = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.StartupT0Ms)
                            if ($msg.PSObject.Properties['nodeStartupMs'] -and [string]$msg.nodeStartupMs -match '^\d{1,8}$') {
                                $state.BootStages.node_duration_ms = [long]$msg.nodeStartupMs
                            }
                        }
                        $state.AutoToken = ''; $state.AutoPaused = $false
                        $state.Connected = $true
                        $state.AwaitingConnection = $false
                        $state.LastHeartbeatUtc = [DateTime]::UtcNow
                        $btnHint.Enabled = $true
                        $hkRes = & $registerConfiguredHotkeys
                        $mouseNote = if ($hkRes.mouseActive) { ' | Mysz: XBtn' } elseif ($hkRes.mouseFailed) { ' | Mysz: blokada haka' } else { '' }
                        $actSuffix = if ($hkRes.actionOk.Count -gt 0) { ' | Karta: ' + ($hkRes.actionOk -join ', ') + $mouseNote } else { $mouseNote }
                        if ($hkRes.ok.Count -eq 0) {
                            $Status.Text = 'Sesja gotowa. Skróty są zajęte — kliknij Podpowiedź.'
                        } elseif ($hkRes.busy.Count -gt 0) {
                            $Status.Text = 'Sesja gotowa. Skróty poleceń: ' + ($hkRes.ok -join ', ') + ' (zajęte: ' + ($hkRes.busy -join ', ') + ').'
                        } else {
                            $Status.Text = 'Sesja gotowa. Skróty poleceń: ' + ($hkRes.ok -join ', ') + '.'
                        }
                        if ($isLive -or $isOpenAITest -or ($isDesktop -and $DesktopMode -eq 'Live')) {
                            try {
                                $bStartup = & $readBudgetSummary -Force
                                if (-not $bStartup.Exists -or -not $bStartup.ValidJson -or $bStartup.Expired) {
                                    $Status.Text += ' | UWAGA: Budżet/cennik OpenAI wygasł lub brak pliku — sprawdź kafelek Budżet.'
                                } elseif ($bStartup.DaysLeft -le 7) {
                                    $Status.Text += (' | Cennik wygasa za ' + $bStartup.DaysLeft + ' dni (' + $bStartup.ValidUntil + ').')
                                }
                            } catch {}
                        }
                        $state.Connected = $true
                        $state.ReaderWarning = $null
                        $state.ResourceCheckUtc = [DateTime]::MinValue
                        if ($null -eq $state.WorkerReadyMs) {
                            $state.WorkerReadyMs = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.StartupT0Ms)
                            & $state.SaveBootTimes
                            if ([string]$env:FF_STARTUP_BENCH_EXIT -eq '1' -and -not $Form.IsDisposed) {
                                $benchExitTimer = New-Object Windows.Forms.Timer
                                $benchExitTimer.Interval = 40
                                $benchExitTimer.Tag = @{ Form = $Form; State = $state }
                                $benchExitTimer.Add_Tick({
                                    param($s, $e)
                                    $null = $e
                                    $ctx = $s.Tag
                                    try { $s.Stop(); $s.Dispose() } catch {}
                                    if ($null -eq $ctx) { return }
                                    $ctx.State.ShutdownRequested = $true
                                    $ctx.State.Closing = $true
                                    try { if ($null -ne $ctx.State.Process -and -not $ctx.State.Process.HasExited) { $ctx.State.Process.Kill() } } catch {}
                                    if (-not $ctx.Form.IsDisposed) { $ctx.Form.Close() }
                                    try { [Windows.Forms.Application]::ExitThread() } catch {}
                                })
                                $benchExitTimer.Start()
                            }
                        }
                        if ($isDesktop -and -not $technical -and -not $state.NotionPreSyncSent) {
                            $state.NotionPreSyncSent = $true
                            if ($DesktopMode -eq 'Live' -and [IO.File]::Exists($notionConfigPath)) {
                                $state.NotionSyncDue = [DateTime]::UtcNow.AddSeconds(2)
                            }
                        }
                        if ($isDesktop -and $DesktopMode -eq 'Live') {
                            try { [void](& $maybeAutoEnsureFireflies) } catch {}
                        }
                    } else {
                        if ($state.AutoToken) { [void](& $sendCommand 'auto-stop'); $state.AutoToken = ''; $state.AutoPaused = $true }
                        $state.Connected = $false
                        foreach ($id in @($traces.Keys)) { & $finishTrace $id 'no_result' $null $null $null }
                        $poll.Interval = 100
                        # A disconnected session must never leave an old hint visible/copyable.
                        & $resetStream
                        & $clearAnswerHistory
                        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
                        $state.LastHintJobId = ''
                        $sourceLabel.Text = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        & $wpfNotice.Dismiss
                        $resultLabel.Text = ''
                        $popup.Dismiss()
                        $state.AwaitingConnection = $value -in @('connecting','reconnecting')
                        if ($state.AwaitingConnection) { $state.StartDeadlineUtc = [DateTime]::UtcNow.AddSeconds(45) }
                        $btnHint.Enabled = $false
                        $hotkey.Unregister()
        if ($null -ne $state.MouseHook) { $state.MouseHook.Uninstall() }
                        $friendlyStatus = if ($statusMessages.ContainsKey($value)) { $statusMessages[$value] } else { 'Połączenie niedostępne.' }
                        if ($value -eq 'degraded') {
                            # Never auto-acknowledge a gap: user must restart/accept explicitly.
                            $Status.Text = 'LIVE: ' + $statusMessages['degraded']
                        } else {
                            $Status.Text = 'LIVE: ' + $friendlyStatus
                        }
                        if ($value -eq 'stopped' -or $value -eq 'error') { & $terminate $value; return }
                    }
                } elseif ($msg.type -eq 'session.heartbeat') {
                    # The heartbeat never changes Connected; it is not a Fireflies auth signal.
                    if (($msg.count -isnot [int] -and $msg.count -isnot [long]) -or
                        $msg.count -lt 1 -or $msg.count -gt 100000000 -or
                        $msg.sessionStatus -notin @('idle','connected','connecting','reconnecting','degraded','error','stopped')) {
                        throw 'Invalid heartbeat metadata'
                    }
                    if ($msg.count -gt $state.LastHeartbeatCount) {
                        $state.LastHeartbeatCount = $msg.count
                        $state.LastHeartbeatUtc = [DateTime]::UtcNow
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.localFragment') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        !$state.CancelRequested -and !$state.Stopping -and $state.Connected -and
                        $msg.context -is [string] -and $msg.context.Length -gt 0 -and $msg.context.Length -le 12000) {
                        if ($measure -and $traces.ContainsKey([string]$msg.operationId)) { & $finishTrace ([string]$msg.operationId) 'no_result' $null $null $null }
                        $state.DesktopRequest = ''
                        $state.ActiveHint = $false
                        $state.HasCapturedContext = $false
                        $state.LastAnswer = ''; $state.LastMarkdown = ''
                        $btnHint.Enabled = $true
                        $btnCancel.Enabled = $false
                        $Status.Text = 'Fragment lokalny. Nie potwierdzono ciągłości spotkania.'
                        & $presentNotice 'Aktualny fragment' ([string]$msg.context) 'Tylko podgląd • Bez wysyłki do AI' $false $false $false
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.skipped') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and $msg.code -eq 'no_new_context') {
                        if ($measure -and $traces.ContainsKey([string]$msg.operationId)) { & $finishTrace ([string]$msg.operationId) 'no_new_context' $null $null $null }
                        $state.DesktopRequest = ''
                        $state.AutoQuestionsOperation = ''
                        $state.HasCapturedContext = ($msg.reusableContext -eq $true)
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        $btnCancel.Enabled = $false
                        $Status.Text = 'Brak nowego fragmentu do sugestii pytań.'
                        if ($msg.PSObject.Properties['manual'] -and $msg.manual -and !$state.CancelRequested -and !$state.Stopping) {
                            $state.ActiveHint = $false
                            $Status.Text = 'Bez zmian · Bez ponownej wysyłki do AI'
                            if ($state.Connected -and !$state.SessionLocked -and !$state.PowerSuspended -and
                                $msg.commandId -ceq $state.LastCommandId -and $msg.previousAnswer -is [string] -and
                                $msg.previousAnswer.Length -gt 0 -and $msg.previousAnswer.Length -le 12000) {
                                $state.HistoryIndex = -1
                                for ($iHistory = $state.AnswerHistory.Count - 1; $iHistory -ge 0; $iHistory--) {
                                    $oldEntry = $state.AnswerHistory[$iHistory]
                                    if ($oldEntry.CommandId -ceq $msg.commandId -and $oldEntry.Fireflies -and
                                        ($oldEntry.Markdown -ceq $msg.previousAnswer -or $oldEntry.Answer -ceq $msg.previousAnswer)) {
                                        $state.HistoryIndex = $iHistory
                                        break
                                    }
                                }
                                $state.LastAnswer = [string]$msg.previousAnswer
                                $state.LastMarkdown = if ($state.HistoryIndex -ge 0) { $state.AnswerHistory[$state.HistoryIndex].Markdown } else { $state.LastAnswer }
                                $state.LastSourceLabel = $Status.Text
                                $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''
                                $state.IncrementalCard = $true
                                $state.CapturedFromFireflies = $true
                                $state.TrayRefreshDue = $false
                                $state.LastErrorCode = ''
                                & $presentNotice $state.LastCommandTitle $state.LastMarkdown $Status.Text $true $false $false $state.LastCommandId $state.HasCapturedContext $true
                                & $syncCardHistoryControls
                            }
                        } elseif (-not $state.LastAnswer) { & $wpfNotice.Dismiss }
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.rating') {
                    $Status.Text = if ($msg.ok) { 'Zapisano ocenę w tej sesji.' } else { 'Brak nowej sugestii do oceny.' }
                } elseif ($isDesktop -and $msg.type -eq 'health.sample') {
                    if ($msg.PSObject.Properties['readerWarning']) {
                        $state.ReaderWarning = [string]$msg.readerWarning
                        if ($state.ReaderWarning -eq 'cooldown') { $state.ResourceCheckUtc = [DateTime]::UtcNow.AddSeconds(5) }
                    }
                    $sumMB = 0; $handles = 0
                    foreach ($procId in @($PID) + @($msg.children)) {
                        if (!$procId) { continue }
                        $proc = $null
                        try {
                            $proc = [Diagnostics.Process]::GetProcessById([int]$procId)
                            $sumMB += [int]($proc.WorkingSet64 / 1MB)
                            $handles += $proc.HandleCount
                        } catch {} finally { if ($proc) { $proc.Dispose() } }
                    }
                    $state.ResourceSamples.Enqueue(@{ MB = $sumMB; Handles = $handles })
                    while ($state.ResourceSamples.Count -gt 1440) { [void]$state.ResourceSamples.Dequeue() }
                } elseif ($isDesktop -and $msg.type -eq 'health.repair') {
                    $Status.Text = if ($msg.ok) { 'Zresetowano czytnik pasywny. Pobierz aktualny fragment.' } else { 'Zatrzymaj sugestie i poczekaj na zakończenie operacji.' }
                } elseif ($isDesktop -and $msg.type -eq 'health.export') {
                    $Status.Text = if ($msg.ok) { 'Raporty JSON i HTML zapisano w %LOCALAPPDATA%\FfAssistant-P0\Reliability' } else { 'Raport niedostępny w tej sesji.' }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.stats') {
                    $info = "Odczyty ręczne Fireflies (do 100 prób): $($msg.success)/$($msg.attempts) udanych, pasywnych: $($msg.passive)"
                    if ($msg.success) { $info += " · mediana $($msg.p50) ms, P95 $($msg.p95) ms" }
                    if ($msg.PSObject.Properties['captureTrend'] -and $msg.captureTrend) {
                        $method = switch ($msg.captureTrend.method) { 'panel' {'panel'} 'dock' {'pastylka'} default {'odczyt standardowy'} }
                        if ($msg.captureTrend.reason -eq 'slower') {
                            $info += " | $method - mediana wzrosła z $($msg.captureTrend.old) do $($msg.captureTrend.recent) ms."
                        } else { $info += " | $method - więcej błędów w ostatnich 10 próbach." }
                    }
                    $Status.Text = "$info · Sugestie pomocne: $($msg.helpful), nieprzydatne: $($msg.unhelpful)"
                    $detail = "Przerwa między porcjami tekstu: $($msg.gapMs) ms. Opóźnienie obsługi UI: $($state.MaxUiDelayMs) ms."
                    if ($msg.advice) { $detail += " $($msg.advice)" }
                    $detail += Get-FfUiDelayAdvice $state.MaxUiDelayMs
                    $Status.Text += " $detail"
                    $uiResLine = ''
                    if ($msg.PSObject.Properties['reliability']) {
                        $health = $msg.reliability
                        $Status.Text += [Environment]::NewLine + "Stan: $($health.state) · Ukończone: $($health.session.completed) · Błędy: $($health.session.failed) · Anulowane: $($health.session.cancelled)"
                        $Status.Text += [Environment]::NewLine + "Ponowienia odczytu: $($health.session.retried) · Odzyskane: $($health.session.recovered) · Node: $($health.ramMB) MB"
                        if ($health.PSObject.Properties['components']) {
                            $c = $health.components
                            $Status.Text += [Environment]::NewLine + "Proces: $($c.process) | Odczyt: $($c.reader) | UI: $($c.ui) | API: $($c.api) | Notion: $($c.notion)"
                        }
                        if ($state.ResourceSamples.Count) {
                            $samples = $state.ResourceSamples.ToArray()
                            $uiResLine = "UI i czytniki: $($samples[-1].MB) MB · Uchwyty: $($samples[-1].Handles)"
                            if ($samples.Count -ge 20 -and $samples[10].Handles -gt 0 -and $samples[-1].Handles -gt ($samples[10].Handles * 1.5)) {
                                $uiResLine += ' · Sprawdź wzrost liczby uchwytów.'
                            }
                            $Status.Text += [Environment]::NewLine + $uiResLine
                        }
                        if ($health.firstTextP95) { $Status.Text += [Environment]::NewLine + "Od startu generowania do tekstu P95: $($health.firstTextP95) ms" }
                        if ($health.growthPct -ge 15) { $Status.Text += [Environment]::NewLine + "Sprawdź wzrost pamięci Node o $($health.growthPct)%." }
                        foreach ($incident in @($health.incidents | Select-Object -Last 5)) {
                            if ($incident) { $Status.Text += [Environment]::NewLine + [DateTimeOffset]::FromUnixTimeMilliseconds($incident.at).LocalDateTime.ToString('HH:mm:ss') + ' ' + $incident.code }
                        }
                    }
                    $state.LastDiagnosticsStats = $msg
                    $state.LastDiagnosticsSummary = $Status.Text
                    $state.LastDiagnosticsResourceLine = $uiResLine
                    $openedWpfDiag = $false
                    if ($Form.Tag -is [hashtable] -and $Form.Tag.ContainsKey('OpenDiagnosticsDialog')) {
                        $state.LastHeartbeatUtc = [DateTime]::UtcNow
                        $state.InModalDialog = $true
                        try {
                            [void](& $Form.Tag.OpenDiagnosticsDialog -StatsMessage $msg -LegacySummaryText $Status.Text -UiResourceLine $uiResLine)
                            $openedWpfDiag = $true
                        } catch {
                            $openedWpfDiag = $false
                        } finally {
                            $state.InModalDialog = $false
                            $state.LastHeartbeatUtc = [DateTime]::UtcNow
                        }
                    }
                    if (-not $openedWpfDiag) {
                        [void][System.Windows.Forms.MessageBox]::Show($Status.Text, 'Diagnostyka FF Assistant')
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.passive') {
                    $passiveWarning = 'Od minuty nie ma zmian w transkrypcji. Sesja nadal trwa.'
                    $passiveRetry = 'Odczyt Fireflies chwilowo niedostępny. Ponawiam w tle.'
                    if ($state.Connected -and !$state.DesktopRequest -and !$state.ActiveHint -and !$state.Stopping -and !$state.SessionLocked -and !$state.PowerSuspended) {
                        if ($msg.state -eq 'unchanged') {
                            $Status.Text = $passiveWarning
                        } elseif ($msg.state -in @('hung','recovering','unavailable')) {
                            $Status.Text = $passiveRetry
                        } elseif ($Status.Text -in @($passiveWarning,$passiveRetry)) {
                            $Status.Text = if ($msg.state -eq 'ready') { 'Odczyt Fireflies aktywny.' } else { 'Brak potwierdzenia aktualności transkrypcji.' }
                        }
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.stage') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        -not $state.CancelRequested -and -not $state.Stopping -and
                        [string]$msg.stage -eq 'opening_live_panel') {
                        $stageMsg = 'Wykryto nagranie w Fireflies — otwieram pastylkę Live i pobieram transkrypcję…'
                        $Status.Text = $stageMsg
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.boundary') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        -not $state.CancelRequested -and -not $state.SessionLocked -and
                        [string]$msg.boundaryId -match '^[0-9a-f-]{36}$') {
                        $state.LastHeartbeatUtc = [DateTime]::UtcNow
                        $state.PendingBoundaryId = [string]$msg.boundaryId
                        $state.PendingBoundaryOp = [string]$msg.operationId
                        $boundBody = 'Nie potwierdzono ciągłości spotkania. Czy to ta sama rozmowa z tym samym klientem? „Ta sama rozmowa” zachowa pamięć, „Nowa rozmowa” wyczyści kontekst, a „Anuluj” wycofa próbę.'
                        $Status.Text = 'Potwierdź ciągłość spotkania na karcie podpowiedzi…'
                        & $presentNotice 'FF Assistant — granica spotkania' $boundBody 'Fireflies Desktop' $false $false $true ($state.LastCommandId) $false
                        & $wpfNotice.SetBoundaryPrompt ([string]$msg.boundaryId)
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.newMeeting') {
                    $state.PendingBoundaryId = ''
                    $state.PendingBoundaryOp = ''
                    & $wpfNotice.SetBoundaryPrompt ''
                    & $closeDeltaReview
                    $state.LastCommittedDeltaState = $null
                    $state.PendingApprovedDelta = $null
                    $state.ComparePreviewPending = $false
                    if ($state.AutoToken) { $state.AutoToken = ''; $state.AutoPaused = $true; [void](& $sendCommand 'auto-stop') }
                    if ($state.ClearAutoResult) { & $state.ClearAutoResult $false }
                    & $clearAnswerHistory
                    $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.LastWrapUpData = $null
                    $state.HasCapturedContext = $false
                    $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''
                    $state.LastMemoryStats = $null
                    $state.LastMemoryLines = @()
                    $state.PendingPreviewNotion = $null
                    $state.PendingAmbiguousRetry = $null
                    $state.LastNotionCandidates = @()
                    $state.LastPromptSpec = $null
                    $state.ActiveMeetingWindowTitle = ''
                    $state.LastExternalWindowTitle = ''
                    $state.AutoMemoryEnabled = $false
                    if ($state.AutoMemoryTimer) { $state.AutoMemoryTimer.Stop() }
                    if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) { & $state.WrapUpForm.Close; $state.WrapUpForm = $null }
                    if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) { & $state.MemoryTimelineForm.Close; $state.MemoryTimelineForm = $null }
                    if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) { & $state.WpfMainSurface.SetMemoryStats $null }
                    & $wpfNotice.SetAdHocNotion $false
                    & $wpfNotice.SetNotionCandidates @()
                    $state.IncrementalCard = $false
                    $state.CapturedFromFireflies = $false
                    $state.LastAdHocInstruction = ''; $state.LastAdHocUseNotion = $false
                    if (-not $defaultFastMode) {
                        $state.FastModeConsented = $false; $chkFastMode.Checked = $false
                    } else {
                        $state.FastModeConsented = [bool]$chkFastMode.Checked
                    }
                    $state.AutoQuestionsEnabled = $false
                    if ($state.AutoQuestionsTimer) { $state.AutoQuestionsTimer.Stop() }
                    if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
                    & $dismissNotice
                } elseif ($isDesktop -and $msg.type -eq 'desktop.preview') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        !$state.CancelRequested -and !$state.Stopping -and
                        [string]$msg.approvalId -match '^[0-9a-f-]{36}$' -and
                        $msg.context -is [string] -and $msg.context.Length -gt 0 -and $msg.context.Length -le 12000) {
                        $state.ApprovalId = [string]$msg.approvalId
                        $state.ComparePreviewPending = $false
                        $state.FullCapturedPreview = ([string]$msg.context).Replace("`r`n", "`n")
                        $state.PreviewSlice = $null
                        $state.PendingPreviewNotion = if ($null -ne $msg.PSObject.Properties['notion']) { $msg.notion } else { $null }
                        $DesktopPreview.Text = $state.FullCapturedPreview.Replace("`n", "`r`n")
                        $btnSlice.Enabled = $true
                        $btnRestoreSlice.Enabled = $false
                        $approve.Enabled = $true
                        $previewNote = 'Sprawdź fragment (możesz zaznaczyć wycinek) i kliknij „' + [string]$approve.Text + '”.'
                        if ($null -ne $state.PendingPreviewNotion) {
                            $pnSrcCount = @($state.PendingPreviewNotion.sources).Count
                            $pnCl = [string]$state.PendingPreviewNotion.client
                            $previewNote += (' + Notion: ' + $pnSrcCount + ' źródeł' + $(if($pnCl){' [' + $pnCl + ']'}else{''}) + '.')
                            if ([int]$state.PendingPreviewNotion.conflictsCount -gt 0) { $previewNote += ' Uwaga: wykryto sprzeczność!' }
                        }
                        $notices = @{ clipboard_not_restored='Uwaga: nie przywrócono poprzedniej zawartości schowka.'; focus_not_restored='Uwaga: nie przywrócono poprzednio aktywnego okna.'; previous_state_recovered='Przywrócono stan Fireflies po przerwanej operacji.' }
                        if ($msg.notice -is [string] -and $notices.ContainsKey([string]$msg.notice)) { $previewNote = $previewNote + ' ' + $notices[[string]$msg.notice] }
                        $Status.Text = $previewNote
                        $state.LastBusyNoticeKey = ''
                        $state.LastErrorCode = ''
                        $state.ActiveFixActionId = ''
                        $state.ActiveFixActionLabel = ''
                        & $presentNotice ($state.LastCommandTitle) $previewNote 'Podgląd przed wysyłką' $false $false $true ($state.LastCommandId) $false
                        if ($null -ne $state.RestoreFromTrayFn -and ($state.MinimizedToTray -or -not $Form.Visible -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized)) {
                            & $state.RestoreFromTrayFn
                        }
                    }
                } elseif ($isDesktop -and $msg.type -in @('desktop.compareVerified','desktop.compareUnavailable')) {
                    if ($state.ComparePreviewPending -and $state.DesktopRequest -and
                        [string]$msg.operationId -ceq $state.DesktopRequest -and $state.ApprovalId -and
                        [string]$msg.approvalId -ceq $state.ApprovalId -and -not $state.CancelRequested -and -not $state.Stopping -and -not $state.SessionLocked) {
                        $state.ComparePreviewPending = $false
                        $fresh = $false
                        if ($msg.type -ceq 'desktop.compareVerified' -and ($msg.verifiedAt -is [long] -or $msg.verifiedAt -is [int]) -and
                            [string]$msg.meetingId -cmatch '^ff-[A-Za-z0-9_-]{8,64}$') {
                            $ageMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$msg.verifiedAt
                            # Node and Windows PowerShell wall clocks can differ by one timer tick.
                            $fresh = ($null -ne $state.CompareWatch -and $state.CompareWatch.ElapsedMilliseconds -le 5000 -and
                                $ageMs -ge -16 -and $ageMs -le 5000)
                            $state.CompareWatch = $null
                        }
                        if ($fresh) {
                            $compareText = if ($null -ne $state.PreviewSlice) {
                                $start = [int]$state.PreviewSlice.start
                                $end = [int]$state.PreviewSlice.end
                                $state.FullCapturedPreview.Substring($start, $end - $start)
                            } else { [string]$state.FullCapturedPreview }
                            $delta = & $Form.Tag.OpenDeltaReview -CurrentText $compareText -MeetingId ([string]$msg.meetingId) -SourceVerified $true
                            if ($null -ne $delta -and $null -ne $delta.Window) {
                                & $closeDeltaReview
                                $openedDeltaWindow = $delta.Window
                                $state.DeltaReviewWindow = $openedDeltaWindow
                                $openedDeltaWindow.Add_Closed({
                                    try { $openedDeltaWindow.Tag.Processed.Clear(); $openedDeltaWindow.Tag.Candidate.Clear() } catch {}
                                    if ($state.DeltaReviewWindow -eq $openedDeltaWindow) { $state.DeltaReviewWindow = $null }
                                }.GetNewClosure())
                                $openedDeltaWindow.Show()
                            }
                        } else { $Status.Text = 'Nie potwierdzono aktualnego źródła. Spróbuj ponownie.' }
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.error') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest) {
                        $state.PendingApprovedDelta = $null
                        $state.ComparePreviewPending = $false
                        $partialText = ''
                        if (!$state.CancelRequested -and !$state.SessionLocked -and !$state.Stopping -and $state.PendingJobId -and
                            $msg.PSObject.Properties['jobId'] -and $msg.jobId -ceq $state.PendingJobId -and
                            $msg.code -in @('ai_timeout','ai_unavailable') -and $state.StreamText) {
                            $partialText = $state.StreamText
                        }
                        $autoError = $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId
                        if ($autoError) {
                            $state.AutoQuestionsEnabled = $false
                            $state.AutoQuestionsOperation = ''
                            $autoQuestionsTimer.Stop()
                            if ($state.AutoScheduleUpdate) { & $state.AutoScheduleUpdate }
                            if ($state.WpfMainSurface) { $state.WpfMainSurface.Controls.BtnAutoQuestions.Content = 'Auto pytania: wyl.' }
                        }
                        $state.DesktopRequest = ''
                        $state.PendingBoundaryId = ''
                        $state.PendingBoundaryOp = ''
                        & $wpfNotice.SetBoundaryPrompt ''
                        $state.ApprovalId = ''
                        $state.FullCapturedPreview = ''
                        $state.PreviewSlice = $null
                        $state.PendingJobId = ''
                        $state.ActiveHint = $false
                        $state.CancelRequested = $false
                        & $resetStream
                        $DesktopPreview.Clear()
                        $btnSlice.Enabled = $false
                        $btnRestoreSlice.Enabled = $false
                        $approve.Enabled = $false
                        $btnCancel.Enabled = $false
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        $friendly = @{
                            fireflies_not_running='Uruchom Fireflies Desktop.'
                            no_active_recording='Nie udało się potwierdzić aktywnego nagrania w Fireflies.'
                            transcript_closed='Otwórz Transcript w rozwiniętej pastylce lub aktywnym oknie Fireflies.'
                            transcript_tab_required='Otwórz zakładkę Transcript i zamknij wyszukiwanie.'
                            multiple_windows='Wykryto kilka okien Live Assist.'
                            multiple_controls='Wykryto niejednoznaczne kontrolki Fireflies.'
                            copy_unavailable='Przycisk kopiowania Fireflies jest niedostępny.'
                            clipboard_unchanged='Fireflies nie zmienił schowka w wymaganym czasie.'
                            clipboard_changed='Schowek zmienił się w trakcie odczytu.'
                            clipboard_owner_missing='Nie można ustalić właściciela schowka.'
                            clipboard_owner_mismatch='Właścicielem schowka nie jest Fireflies.'
                            clipboard_empty='Fireflies nie udostępnił tekstu w schowku.'
                            source_changed='Źródło zmieniło się w trakcie odczytu.'
                            fireflies_layout_changed='Trzy razy nie udało się rozpoznać panelu Fireflies. Sprawdź, czy nagrywanie trwa i czy widać kartę Transcript. Układ mógł się zmienić po aktualizacji.'
                            clipboard_busy='Schowek Windows jest zajęty. Zamknij podgląd schowka i ponów próbę.'
                            restore_unconfirmed='Nie potwierdzono przywrócenia pastylki Fireflies. Sprawdź Fireflies i w razie potrzeby zwiń panel przyciskiem Notes.'
                            user_changed='W trakcie odczytu zmienił się stan Fireflies. Sprawdź pastylkę i ponów odczyt.'
                            panel_state_unknown='Nie rozpoznano stanu pastylki Fireflies. Niczego nie zmieniono.'
                            expand_failed='Nie udało się otworzyć panelu Fireflies.'
                            tab_switch_failed='Nie udało się przełączyć Fireflies na Transcript.'
                            clipboard_rich_content='Schowek zawiera obraz lub pliki. Pominięto kopiowanie przez schowek, aby ich nie nadpisać.'
                            journal_unavailable='Nie można zapisać danych odzyskiwania. Niczego w Fireflies nie zmieniono.'
                            technical_profile='Profil odbioru P0 wymaga ręcznego podglądu bez Notion.'
                            source_unconfirmed='Nie udało się potwierdzić obszaru transkrypcji.'
                            capture_timeout='Fireflies nie odpowiedział w limicie czasu.'
                            fireflies_hung='Fireflies nie odpowiada. Poczekaj chwilę i ponów odczyt.'
                            capture_unavailable='Nie udało się odczytać transkrypcji.'
                            privacy_denied='Fragment nie został zatwierdzony do wysłania.'
                        }
                        $code = [string]$msg.code
                        $state.HasCapturedContext = ($msg.reusableContext -eq $true)
                        $message = if ($friendly.ContainsKey($code)) {$friendly[$code]} elseif ($errorMessages.ContainsKey($code)) {$errorMessages[$code]} else {$errorMessages.unknown_error}
                        if ($code -in @('panel_state_unknown','source_unconfirmed','expand_failed','tab_switch_failed','capture_unavailable','multiple_controls')) {
                            $message += ' Możesz tymczasowo użyć przycisku Copy bezpośrednio w Fireflies.'
                        }
                        $diagTag = ''
                        if ($null -ne $msg.PSObject.Properties['diag'] -and [string]$msg.diag -match '^[A-Za-z0-9_:=;,.-]{1,120}$') {
                            $diagTag = [string]$msg.diag
                        }
                        if ($code -in @('user_changed','tab_switch_failed') -and $diagTag -match '^tab:unconfirmed(?:[,;]|$)') {
                            $message = 'Nie udało się potwierdzić zakładki Transcript. Otwórz ją w Fireflies i ponów odczyt.'
                        }
                        if ($code -eq 'cancelled' -or $code -eq 'busy') {
                            $state.LastErrorCode = ''
                            $state.ActiveFixActionId = ''
                            $state.ActiveFixActionLabel = ''
                            if ($code -eq 'cancelled') {
                                $state.LastNotionCandidates = @()
                            } else {
                                $message = 'Poprzednie żądanie wciąż kończy przywracanie — spróbuj ponownie za chwilę.'
                            }
                        } else {
                            $state.LastErrorCode = $code
                            $state.CachedFirefliesDiagUtc = [DateTime]::MinValue
                            $state.CachedBudgetDiagUtc = [DateTime]::MinValue
                            $fix = if ($null -ne $state.ResolveErrorActionFn) { & $state.ResolveErrorActionFn $code $diagTag } else { $null }
                            $state.ActiveFixActionId = if ($fix) { [string]$fix.Id } else { '' }
                            $state.ActiveFixActionLabel = if ($fix) { [string]$fix.Label } else { '' }
                            if ($code -eq 'no_active_recording') {
                                if ($diagTag -match '^obs:live_panel_closed(?:[,;]|$)') {
                                    $message = 'Fireflies nagrywa aktywne spotkanie, ale panel podglądu (Live Assist / View Notes) jest zamknięty. Kliknij „Otwórz panel Live w Fireflies” lub przycisk „Open Fireflies” / „View Notes” w Fireflies i ponów odczyt.'
                                } elseif ($diagTag -match '^obs:recording_paused(?:[,;]|$)') {
                                    $message = 'Nagranie w Fireflies jest wstrzymane. Wznów nagrywanie przyciskiem „Resume” w Fireflies i ponów odczyt.'
                                } elseif ([string]::IsNullOrWhiteSpace($state.ActiveFixActionId)) {
                                    $message = if ($diagTag -match '^obs:no_stop_button(?:[,;]|$)') {
                                        'Okno Fireflies nie pokazuje aktywnego przycisku nagrywania („Recording” / „Stop recording”). Rozpocznij nagranie lub rozwiń panel Transcript.'
                                    } else {
                                        'Fireflies działa z obsługą odczytu, ale nie wykryto aktywnego nagrania. Rozpocznij nagranie i spróbuj ponownie.'
                                    }
                                }
                            } elseif ($code -eq 'source_unconfirmed' -and $diagTag -match 'empty_copy_disabled') {
                                $message = 'Transkrypcja w Fireflies jest jeszcze pusta — poczekaj na pierwsze zdania rozmowy i ponów odczyt.'
                            }
                            if ($code -in @('stale_context','empty_context','source_unconfirmed','no_active_recording','fireflies_not_running')) {
                                $state.HasCapturedContext = $false
                                $state.LastCapturedUtc = [DateTime]::MinValue
                            }
                            if ($code -in @('stale_context','empty_context') -and $state.LastRequestWasRerun -and (-not $state.StaleRerunRetried) -and (-not $autoError) -and (-not $state.Stopping) -and $state.Connected -and $null -ne $state.LastPromptSpec) {
                                $retrySpec = $state.LastPromptSpec
                                $state.StaleRerunRetried = $true
                                $state.LastRequestWasRerun = $false
                                $state.LastAskUtc = [DateTime]::MinValue
                                $state.LastBusyNoticeKey = ''
                                $Status.Text = 'Poprzedni fragment wygasł — pobieram aktualną treść…'
                                & $finishTrace $traceId 'error' $msg.latency $arrived $null
                                if ($retrySpec.AdHocInstruction) {
                                    & $ask -AdHocInstruction ([string]$retrySpec.AdHocInstruction) -AdHocRole ([string]$retrySpec.AdHocRole) -UseNotion:([bool]$retrySpec.UseNotion)
                                } elseif ($retrySpec.CommandId) {
                                    & $ask -ExplicitCommandId ([string]$retrySpec.CommandId)
                                }
                                continue
                            }
                            if ($state.LastAdHocUseNotion -and $state.LastAdHocInstruction -and $code -in @('stale_context','empty_context','fireflies_not_running','no_active_recording','transcript_closed','transcript_tab_required','capture_unavailable','capture_timeout','source_unconfirmed','panel_state_unknown','expand_failed','tab_switch_failed')) {
                                $state.ActiveFixActionId = 'retry_adhoc_notion_only'
                                $state.ActiveFixActionLabel = 'Zapytaj samo Notion'
                            }
                        }
                        $Status.Text = if ($diagTag -and [string]$env:FF_SHOW_RAW_DIAG -eq '1') { $message + ' [' + $diagTag + ']' } else { $message }
                        $state.LastBusyNoticeKey = ''
                        if ($partialText -and !$autoError) {
                            & $presentNotice 'Odpowiedź niepełna' $partialText 'Przerwano połączenie. Sprawdź treść przed użyciem.' $false $false $false '' $false $false @() @()
                            $partialText = ''
                        } elseif ($autoError -and $state.LastAnswer) {
                            # Keep the last complete answer visible; report the error in status.
                        } elseif ($code -eq 'cancelled') { & $dismissNotice } elseif ($code -eq 'busy') {
                            if (-not $state.LastAnswer) { & $dismissNotice }
                        } else {
                            $state | Add-Member -NotePropertyName LastRawDiagTag -NotePropertyValue ([string]$diagTag) -Force
                            $noticeSource = if ($diagTag -and [string]$env:FF_SHOW_RAW_DIAG -eq '1') { 'Fireflies Desktop [' + $diagTag + ']' } else { 'Fireflies Desktop' }
                            & $presentNotice 'FF Assistant' $message $noticeSource $false $false $false ($state.LastCommandId) $state.HasCapturedContext $false @() @() ($state.ActiveFixActionId) ($state.ActiveFixActionLabel)
                            if ($code -ceq 'notion_ambiguous_client' -and $state.LastNotionCandidates.Count -gt 0) {
                                & $wpfNotice.SetNotionCandidates $state.LastNotionCandidates
                            }
                        }
                        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed -and $null -ne $state.WrapUpForm.PSObject.Properties['UnlockRegenerate'] -and $null -ne $state.WrapUpForm.UnlockRegenerate) {
                            & $state.WrapUpForm.UnlockRegenerate
                        }
                        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                        $deOutcome = if ($code -eq 'cancelled') {'cancelled'} elseif ($code -eq 'capture_timeout') {'timeout'} else {'error'}
                        & $finishTrace $traceId $deOutcome $msg.latency $arrived $null
                    }
                } elseif ($msg.type -eq 'hint.started') {
                    $validStartedId = ([string]$msg.commandId -match '^[a-zA-Z0-9_-]{1,40}$')
                    if ((-not $validStartedId) -or
                        ($msg.requestNumber -isnot [int] -and $msg.requestNumber -isnot [long]) -or
                        ($msg.requestNumber -lt 1) -or ($msg.requestNumber -gt 1000) -or
                        ([string]$msg.jobId -notmatch '^manual-[1-9][0-9]{0,4}$')) {
                        throw 'Invalid hint.started'
                    }
                    if (-not $state.Stopping -and $state.Connected -and
                        (!$isDesktop -or ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and !$state.CancelRequested))) {
                        if ($state.ActiveHint) { throw 'Unexpected overlapping accepted job' }
                        $state.ActiveHint = $true
                        $state.PendingJobId = [string]$msg.jobId
                        $state.CancelRequested = $false
                        & $resetStream
                        $preserveAutoAnswer = $isDesktop -and $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId -and $state.LastAnswer
                        if (-not $preserveAutoAnswer) {
                            $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
                            $state.LastHintJobId = ''
                        }
                        $cmdObj = & $findCommandDef ([string]$msg.commandId)
                        $startedTitle = if ($null -ne $cmdObj) { [string]$cmdObj.Name } elseif ($state.LastCommandTitle) { $state.LastCommandTitle } else { 'FF Assistant' }
                        $startedSource = if ($state.LastExternalSource) {
                            if ($state.LastExternalSource -ceq 'selection') { 'Zaznaczenie ekranu' } else { 'Schowek systemowy' }
                        } elseif ($isDesktop) { 'Fireflies Desktop' } else { 'OpenAI' }
                        $startedBusyKey = ([string]$msg.commandId + '|Przygotowuję odpowiedź…|' + $startedSource)
                        if (-not $preserveAutoAnswer -and ($state.LastBusyNoticeKey -cne $startedBusyKey -or -not (& $wpfNotice.IsShown))) {
                            $state.LastBusyNoticeKey = $startedBusyKey
                            & $presentNotice $startedTitle 'Przygotowuję odpowiedź…' $startedSource $false $false $true ([string]$msg.commandId) $false
                        }
                        $btnCancel.Enabled = $true
                        $Status.Text = 'LIVE: przygotowuję odpowiedź. Anuluj przerwie tylko to żądanie.'
                    }
                } elseif ($msg.type -eq 'hint.delta') {
                    if ($msg.schemaVersion -ne 1 -or
                        [string]::IsNullOrWhiteSpace([string]$msg.jobId) -or
                        ($msg.seq -isnot [int] -and $msg.seq -isnot [long]) -or
                        $null -eq $msg.delta -or $msg.delta -isnot [string] -or
                        ([string]$msg.delta).Length -gt 2000) {
                        throw 'Invalid hint.delta'
                    }
                    $deltaMatch = $state.ActiveHint -and -not $state.CancelRequested -and -not $state.Stopping -and $state.Connected -and
                        ([string]$msg.jobId -ceq $state.PendingJobId) -and
                        (!$isDesktop -or ($state.DesktopRequest -and [string]$msg.operationId -ceq $state.DesktopRequest))
                    if ($deltaMatch -and [int]$msg.seq -gt $state.StreamSeq) {
                        $deltaTraceId = if ($traceId) { $traceId }
                            elseif ($measure -and $null -ne $msg.PSObject.Properties['operationId'] -and [string]$msg.operationId) { [string]$msg.operationId }
                            else { '' }
                        if ($state.StreamSeq -eq 0 -and $measure -and $deltaTraceId -and $traces.ContainsKey($deltaTraceId) -and
                            $traceMeta.ContainsKey($deltaTraceId) -and $null -eq $traceMeta[$deltaTraceId].first_token_ms) {
                            $traceMeta[$deltaTraceId].first_token_ms = $traces[$deltaTraceId].Elapsed.TotalMilliseconds
                        }
                        if ($msg.seq -eq 1) { $state.MaxUiDelayMs = 0 }
                        $state.StreamSeq = [int]$msg.seq
                        $piece = [string]$msg.delta
                        if ($piece.Length -gt 0 -and $state.StreamText.Length -lt 12000) {
                            $state.StreamText += $piece
                            if ($state.StreamText.Length -gt 12000) {
                                $limit = if ([char]::IsHighSurrogate($state.StreamText[11999])) { 11999 } else { 12000 }
                                $state.StreamText = $state.StreamText.Substring(0, $limit)
                            }
                            if ($null -ne $poll -and $ActivePollMs -gt 0 -and $ActivePollMs -lt 100) {
                                if ($poll.Interval -ne $ActivePollMs) { $poll.Interval = $ActivePollMs }
                                $state.FastPollUntil = [DateTime]::UtcNow.AddSeconds(5)
                            }
                        }
                        if ($null -ne $msg.PSObject.Properties['truncated'] -and $msg.truncated -eq $true) {
                            $state.StreamTruncated = $true
                        }
                        $shownBody = if ($state.StreamTruncated -and $state.StreamText -and -not $state.StreamText.EndsWith([string][char]0x2026)) {
                            $state.StreamText + [string][char]0x2026
                        } elseif ($state.StreamText) {
                            $state.StreamText
                        } else {
                            'Przygotowuję odpowiedź…'
                        }
                        if (-not $state.StreamTitle) {
                            $deltaCmd = & $findCommandDef ([string]$msg.commandId)
                            $state.StreamTitle = if ($null -ne $deltaCmd) { [string]$deltaCmd.Name } elseif ($state.LastCommandTitle) { $state.LastCommandTitle } else { 'Podpowiedź' }
                            $state.StreamSource = if ($state.LastExternalSource) { 'Analiza schowka' } elseif ($isDesktop) { 'Generowanie odpowiedzi' } else { 'OpenAI • na żywo' }
                        }
                        $state.LastBusyNoticeKey = ''
                        $preserveAutoAnswer = $isDesktop -and $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId -and $state.LastAnswer
                        # First text is immediate. Merge later paints within this single UI tick.
                        if (-not $preserveAutoAnswer) {
                            if ($msg.seq -eq 1) {
                                & $presentStreamNotice $state.StreamTitle $shownBody $state.StreamSource ([string]$msg.commandId)
                                if ($measure -and $state.StreamText.Trim()) { & $recordStreamUpdate $deltaTraceId }
                            } else {
                                $pendingStreamPaint = $msg
                                $pendingPaintTraceId = $deltaTraceId
                            }
                        }
                        if ($msg.PSObject.Properties['sentMs'] -and !$preserveAutoAnswer) {
                            $lag = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$msg.sentMs
                            if ($lag -ge 0 -and $lag -lt 600000) { $state.MaxUiDelayMs = [Math]::Max([long]$state.MaxUiDelayMs,[long]$lag) }
                        }
                    }
                } elseif ($msg.type -eq 'hint.ready') {
                    $isAutoQuestionsResult = $isDesktop -and $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId
                    if ($isAutoQuestionsResult) { $state.AutoQuestionsOperation = '' }
                    $readyCmd = & $findCommandDef ([string]$msg.commandId)
                    $readyProf = if ($null -ne $readyCmd -and $null -ne $readyCmd.PSObject.Properties['Profile']) { ([string]$readyCmd.Profile).ToLowerInvariant() } elseif ([string]$msg.commandId -in @('answer-short','ask-risk','next-step')) { 'short' } else { 'extended' }
                    $maxAllowedChars = if ($readyProf -eq 'extended') { 4000 } else { 500 }
                    if (($msg.schemaVersion -ne 1) -or ($msg.stale -ne $false) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.shortAnswer) -or
                        ([string]$msg.shortAnswer).Length -gt $maxAllowedChars -or
                        ($null -ne $msg.PSObject.Properties['fullResultMarkdown'] -and $msg.fullResultMarkdown -is [string] -and ([string]$msg.fullResultMarkdown).Length -gt 8000) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.jobId) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.sessionId) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.sourceContextId) -or
                        ($msg.sourceRevision -isnot [int] -and $msg.sourceRevision -isnot [long]) -or
                        ($msg.sourceRevision -lt 0) -or
                        ([string]$msg.receivedAt -notmatch '^\d{4}-\d{2}-\d{2}T') -or
                        ((-not ($null -ne $msg.PSObject.Properties['notionOnly'] -and $msg.notionOnly -eq $true)) -and (-not ($null -ne $msg.PSObject.Properties['followUp'] -and $msg.followUp -eq $true)) -and @($msg.sourceChunkIds).Count -lt 1) -or
                        ([string]$msg.origin -ne $(if($isLive -or $isOpenAITest -or $DesktopMode -eq 'Live'){'openai-manual'}else{'synthetic-fixture-only'}))) {
                        throw 'Invalid hint response'
                    }
                    # Reject even correctly formatted output unless its request is still
                    # active and not cancelled by the user. A late result is not UI state.
                    $desktopMatch = !$isDesktop -or ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest)
                    if (-not $state.ActiveHint -or [string]$msg.jobId -ne $state.PendingJobId -or !$desktopMatch) {
                        if ($isDesktop -and $desktopMatch) {
                            $state.DesktopRequest = ''
                            $state.HasCapturedContext = $false
                            $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        }
                        $state.LastBusyNoticeKey = ''
                        & $finishTrace $traceId 'no_result' $msg.latency $arrived $null
                        $Status.Text = 'LIVE: odrzucono spóźnioną odpowiedź.'
                    } elseif ($state.CancelRequested) {
                        if ($isDesktop -and $desktopMatch) {
                            $state.DesktopRequest = ''
                            $state.HasCapturedContext = $false
                            $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        }
                        $state.LastBusyNoticeKey = ''
                        & $finishTrace $traceId 'cancelled' $msg.latency $arrived $null
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: anulowana odpowiedź została odrzucona.'
                    } elseif (-not $state.Stopping -and $state.Connected) {
                        if ($isDesktop -and $state.PendingApprovedDelta) {
                            $committedDelta = Resolve-FfApprovedDeltaState -Pending $state.PendingApprovedDelta -Hint $msg
                            if ($null -ne $committedDelta) { $state.LastCommittedDeltaState = $committedDelta }
                            $state.PendingApprovedDelta = $null
                        }
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        if ($isAutoQuestionsResult) {
                            $state.LastCommandId = 'suggest-questions'
                            $state.LastCommandTitle = 'Pytania do spotkania'
                            if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
                        }
                        $state.LastAnswer = [string]$msg.shortAnswer
                        $hasFullMd = ($null -ne $msg.PSObject.Properties['fullResultMarkdown'] -and -not [string]::IsNullOrWhiteSpace([string]$msg.fullResultMarkdown))
                        $state.LastMarkdown = if ($hasFullMd) { [string]$msg.fullResultMarkdown } else { [string]$msg.shortAnswer }
                        $state.LastHintJobId = [string]$msg.jobId
                        $notionMeta = if ($null -ne $msg.PSObject.Properties['notionMeta'] -and $null -ne $msg.notionMeta) { $msg.notionMeta } else { $null }
                        if ($null -ne $notionMeta) {
                            $state.NotionSources = if ($notionMeta.status -ceq 'ready' -and $null -ne $notionMeta.sources) { @($notionMeta.sources) } else { @() }
                            $state.NotionConflicts = if ($notionMeta.status -ceq 'ready' -and $null -ne $notionMeta.conflicts) { @($notionMeta.conflicts) } else { @() }
                            $state.NotionClient = if ($notionMeta.resolvedClient) { [string]$notionMeta.resolvedClient } else { '' }
                        } else {
                            $rawNS = if ($null -ne $msg.PSObject.Properties['notionSources'] -and $null -ne $msg.notionSources) { @($msg.notionSources) } else { @() }
                            $rawSt = if ($null -ne $msg.PSObject.Properties['notionStatus']) { [string]$msg.notionStatus } else { '' }
                            $state.NotionSources = if ($rawSt -ceq 'no_matches') { @() } else { $rawNS }
                            $state.NotionConflicts = if ($rawSt -ceq 'no_matches') { @() } elseif ($null -ne $msg.PSObject.Properties['notionConflicts'] -and $null -ne $msg.notionConflicts) { @($msg.notionConflicts) } else { @() }
                            $state.NotionClient = if ($null -ne $msg.PSObject.Properties['notionClient'] -and $msg.notionClient) { [string]$msg.notionClient } else { '' }
                        }
                        $state.PendingPreviewNotion = $null
                        $readyTitle = if ($null -ne $readyCmd) { [string]$readyCmd.Name } elseif ($state.LastCommandTitle) { $state.LastCommandTitle } else { 'Podpowiedź' }
                        $srcText = 'Fragment: +' + ([int][Math]::Round([double]$msg.sourceEndSeconds)).ToString() + ' s  |  rewizja ' + [string]$msg.sourceRevision
                        $isNotionOnlyMsg = ($null -ne $msg.PSObject.Properties['notionOnly'] -and $msg.notionOnly -eq $true)
                        if ($isDesktop) {
                            if ($isNotionOnlyMsg) {
                                $srcText = 'Tylko Notion'
                                $state.LastExternalWindowTitle = ''
                            } elseif ($null -ne $msg.PSObject.Properties['externalSource'] -and $msg.externalSource -eq $true) {
                                $srcText = if ($null -ne $msg.PSObject.Properties['sourceKind'] -and [string]$msg.sourceKind -ceq 'selection') { 'Zaznaczenie ekranu' } else { 'Schowek systemowy' }
                                if ($null -ne $msg.PSObject.Properties['windowTitle'] -and $msg.windowTitle) {
                                    $state.LastExternalWindowTitle = [string]$msg.windowTitle
                                    $wtShort = if (([string]$msg.windowTitle).Length -gt 32) { ([string]$msg.windowTitle).Substring(0, 31) + [char]0x2026 } else { [string]$msg.windowTitle }
                                    $srcText += ' (' + $wtShort + ')'
                                }
                            } elseif ($null -ne $msg.PSObject.Properties['followUp'] -and $msg.followUp -eq $true -and $null -eq $msg.PSObject.Properties['capturedAt']) {
                                $srcText = 'Poprzednia odpowiedź'
                            } else {
                                $srcText = if ($msg.reusedContext -eq $true) { 'Poprzedni odczyt' } else { 'Nowy odczyt' }
                                $state.LastExternalWindowTitle = ''
                            }
                            if (-not $isNotionOnlyMsg -and $null -ne $msg.PSObject.Properties['capturedAt'] -and ($msg.capturedAt -is [long] -or $msg.capturedAt -is [int])) {
                                $srcText += ' ' + [DateTimeOffset]::FromUnixTimeMilliseconds($msg.capturedAt).ToLocalTime().ToString('HH:mm:ss')
                            }
                            if ($null -ne $msg.PSObject.Properties['followUp'] -and $msg.followUp -eq $true) {
                                $srcText += ' • Follow-up'
                            }
                            if (-not $isNotionOnlyMsg -and $null -ne $msg.PSObject.Properties['usedMeetingMemory'] -and $msg.usedMeetingMemory -eq $true) {
                                $srcText += ' + Pamięć spotkania'
                            }
                        }
                        if ($isNotionOnlyMsg) {
                            if ($null -ne $notionMeta -and $notionMeta.label) {
                                $lbl = [string]$notionMeta.label
                                $srcText = if ($lbl -match '^Notion\b') { $lbl -replace '^Notion\b', 'Tylko Notion' } else { 'Tylko Notion · ' + $lbl }
                            } elseif ($state.NotionSources.Count -gt 0) {
                                $srcText = 'Tylko Notion (' + $state.NotionSources.Count + $(if($state.NotionClient){', ' + $state.NotionClient}else{''}) + ')'
                            } elseif ($null -ne $msg.PSObject.Properties['notionUsed'] -and $msg.notionUsed -eq $true) {
                                $srcText = 'Tylko Notion (brak trafień)'
                            }
                        } elseif ($null -ne $notionMeta -and $notionMeta.label) {
                            $srcText += ' + ' + [string]$notionMeta.label
                        } elseif ($state.NotionSources.Count -gt 0) {
                            $srcText += ' + Notion (' + $state.NotionSources.Count + $(if($state.NotionClient){', ' + $state.NotionClient}else{''}) + ')'
                        } elseif ($null -ne $msg.PSObject.Properties['notionUsed'] -and $msg.notionUsed -eq $true) {
                            $srcText += ' + Notion (brak trafień)'
                        }
                        if ($null -ne $msg.PSObject.Properties['memoryStats'] -and $null -ne $msg.memoryStats) {
                            $state.LastMemoryStats = $msg.memoryStats
                            if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) {
                                & $state.WpfMainSurface.SetMemoryStats $state.LastMemoryStats
                            }
                            if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                        }
                        $state.LastExternalSource = ''
                        $state.LastSourceLabel = $srcText
                        # Copy is only performed by the explicit Copy action.
                        $isShortComplete = if ($null -ne $msg.PSObject.Properties['shortAnswerIsComplete']) { [bool]$msg.shortAnswerIsComplete } else { $true }
                        if ($isDesktop) {
                            $isNotionOnlyReady = ($null -ne $msg.PSObject.Properties['notionOnly'] -and $msg.notionOnly -eq $true)
                            if ($isNotionOnlyReady) {
                                $state.HasCapturedContext = ($null -ne $msg.PSObject.Properties['reusableContext'] -and $msg.reusableContext -eq $true)
                            } else {
                                $state.HasCapturedContext = $true
                                $state.LastCapturedUtc = [DateTime]::UtcNow
                                $state.StaleRerunRetried = $false
                            }
                        }
                        $state.LastNotionCandidates = @()
                        $state.PendingAmbiguousRetry = $null
                        $state.LastErrorCode = ''
                        $state.ActiveFixActionId = ''
                        $state.ActiveFixActionLabel = ''
                        $state.CachedBudgetDiagUtc = [DateTime]::MinValue
                        if ($isDesktop -and $msg.PSObject.Properties['externalSource'] -and $msg.externalSource) {
                            $state.CapturedFromFireflies = $false
                        } elseif ($isDesktop -and $msg.PSObject.Properties['capturedAt']) {
                            $state.CapturedFromFireflies = $true
                            if (!$msg.reusedContext) { $state.TrayRefreshDue = $false }
                        }
                        $state.IncrementalCard = [bool]$msg.PSObject.Properties['range']
                        if ($msg.PSObject.Properties['range'] -and $msg.range) {
                            $kind = if ($msg.range.delta) { 'Aktualizacja' } else { 'Pełny fragment' }
                            $srcText += " · $kind · $($msg.range.chars) zn."
                            if ($msg.range.estimatedTokensSaved -gt 0) { $srcText += " · oszcz. ok. $($msg.range.estimatedTokensSaved) tok." }
                        }
                        $state.LastSourceLabel = $srcText
                        $cardDisplayBody = if ($hasFullMd) { $state.LastMarkdown } else { $state.LastAnswer }
                        $cardCanCopy = ($isShortComplete -or $hasFullMd)
                        & $recordAnswerHistory $readyTitle $state.LastAnswer $cardDisplayBody $srcText ([string]$msg.commandId) ($isDesktop -and $state.HasCapturedContext) $cardCanCopy $true $state.NotionSources $state.NotionConflicts ([string]$state.NotionClient)
                        $paintSw = [Diagnostics.Stopwatch]::StartNew()
                        & $presentNotice $readyTitle $cardDisplayBody $srcText $cardCanCopy $false $false ([string]$msg.commandId) ($isDesktop -and $state.HasCapturedContext) $true $state.NotionSources $state.NotionConflicts
                        $paintSw.Stop()
                        & $syncCardHistoryControls
                        if ($msg.PSObject.Properties['range'] -and $msg.range -and $msg.range.delta -and $wpfNotice.HighlightChanges) {
                            for ($prevIdx = $state.HistoryIndex - 1; $prevIdx -ge 0; $prevIdx--) {
                                $prior = $state.AnswerHistory[$prevIdx]
                                if ($prior.Fireflies -and $prior.CommandId -ceq $msg.commandId) {
                                    & $wpfNotice.HighlightChanges $prior.Markdown
                                    break
                                }
                            }
                        }
                        $outMode = if ($null -ne $msg.PSObject.Properties['outputMode'] -and $msg.outputMode) { [string]$msg.outputMode } elseif ($null -ne $readyCmd -and $null -ne $readyCmd.PSObject.Properties['OutputMode']) { [string]$readyCmd.OutputMode } else { 'both' }
                        $fullPaintMs = $null
                        if ($outMode -eq 'full') {
                            $fullSw = [Diagnostics.Stopwatch]::StartNew()
                            & $openFullView
                            $fullSw.Stop()
                            $fullPaintMs = [Math]::Round($fullSw.Elapsed.TotalMilliseconds, 3)
                        }
                        if ($null -ne $arrived -and $traceId -and $traces.ContainsKey($traceId)) {
                            $presented = $traces[$traceId].Elapsed.TotalMilliseconds
                            if ($traceMeta.ContainsKey($traceId)) {
                                & $recordStreamUpdate $traceId
                                if ($null -eq $traceMeta[$traceId].first_token_ms) {
                                    $traceMeta[$traceId].first_token_ms = $presented
                                }
                                $traceMeta[$traceId].card_paint_ms = [Math]::Round($paintSw.Elapsed.TotalMilliseconds, 3)
                                if ($null -ne $fullPaintMs) { $traceMeta[$traceId].full_paint_ms = $fullPaintMs }
                                $reusedCtx = ($null -ne $msg.PSObject.Properties['reusedContext'] -and $msg.reusedContext -eq $true)
                                $capMsVal = if ($null -ne $msg.PSObject.Properties['latency'] -and $null -ne $msg.latency -and $null -ne $msg.latency.PSObject.Properties['capture_ms']) { $msg.latency.capture_ms } else { $null }
                                if (-not $reusedCtx -and $null -ne $capMsVal -and [double]$capMsVal -gt 0) {
                                    $spawnVal = if ($null -ne $msg.latency.PSObject.Properties['worker_spawn_ms'] -and $null -ne $msg.latency.worker_spawn_ms) { [double]$msg.latency.worker_spawn_ms } else { 0.0 }
                                    $traceMeta[$traceId].capture_age_ms = [Math]::Round([Math]::Max(0.0, ($presented - ($spawnVal + [double]$capMsVal))), 3)
                                } elseif ($null -ne $msg.PSObject.Properties['capturedAt'] -and ($msg.capturedAt -is [long] -or $msg.capturedAt -is [int] -or $msg.capturedAt -is [double]) -and [double]$msg.capturedAt -gt 0) {
                                    $traceMeta[$traceId].capture_age_ms = [Math]::Round([Math]::Max(0.0, ([double][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [double]$msg.capturedAt)), 3)
                                }
                            }
                            $outcome = if (& $wpfNotice.IsShown) {'shown'} else {'no_result'}
                            & $finishTrace $traceId $outcome $msg.latency $arrived $presented
                        }
                        if ($isDesktop -and $desktopMatch) {
                            $state.DesktopRequest = ''
                            $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        }
                        $btnCancel.Enabled = $false
                        $Status.Text = if (-not $isShortComplete) { 'LIVE: długi wynik — otwórz Pełny wynik, aby skopiować całość.' } else { 'LIVE: odpowiedź gotowa. Kliknij Kopiuj, aby skopiować tekst.' }
                    }
                } elseif ($msg.type -eq 'hint.error' -or $msg.type -eq 'command.error') {
                    # A second hotkey press can yield 'busy' while the first job is
                    # still running. Keep Cancel enabled for that original job.
                    $allowed = @('live_paused','ai_disabled','busy','cooldown','quota_exceeded','empty_context','not_ready','stale_context','cancelled','ai_unavailable','ai_unauthorized','ai_quota_exhausted','ai_rate_limited','ai_timeout','openai_key_required','command_failed','unknown_command','invalid_command','oversized_command','budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable','emotion_opt_in_required','emotion_invalid_input','emotion_invalid_response','emotion_diagnostic_rejected','emotion_prompt_leak_rejected','emotion_action_rejected','notion_unauthorized','notion_unavailable','notion_token_required','notion_no_sources','notion_ambiguous_client','stale_notion_index','configuration_changed','notion_rate_limited','notion_timeout','notion_not_found','notion_sync_incomplete','notion_oversized_response','notion_request_failed','notion_invalid_pagination','notion_write_permission_denied','notion_target_not_found','notion_write_validation_error','notion_write_failed','notion_target_required','notion_empty_write_content')
                    $code = [string]$msg.code
                    if ($code -notin $allowed) { $code = 'unknown_error' }
                    $outcome = if ($code -eq 'cancelled') {'cancelled'} elseif ($code -eq 'ai_timeout') {'timeout'} else {'error'}
                    & $finishTrace $traceId $outcome $msg.latency $arrived $null
                    $errorText = if ($errorMessages.ContainsKey($code)) { $errorMessages[$code] } else { $errorMessages['unknown_error'] }
                    $errorJobId = [string]$msg.jobId
                    $appliesToActive = $errorJobId -and $state.ActiveHint -and $errorJobId -eq $state.PendingJobId
                    if ($code -notin @('cancelled','busy')) {
                        $state.LastErrorCode = $code
                        $fix = if ($null -ne $state.ResolveErrorActionFn) { & $state.ResolveErrorActionFn $code } else { $null }
                        $state.ActiveFixActionId = if ($fix) { [string]$fix.Id } else { '' }
                        $state.ActiveFixActionLabel = if ($fix) { [string]$fix.Label } else { '' }
                        $state.CachedBudgetDiagUtc = [DateTime]::MinValue
                    } elseif ($code -eq 'cancelled') {
                        $state.LastErrorCode = ''
                        $state.ActiveFixActionId = ''
                        $state.ActiveFixActionLabel = ''
                    }
                    if ($appliesToActive) {
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: ' + $errorText
                        & $presentNotice 'FF Assistant' $errorText '' $false $false $false ($state.LastCommandId) $false $false @() @() ($state.ActiveFixActionId) ($state.ActiveFixActionLabel)
                        if ($code -ceq 'notion_ambiguous_client' -and $state.LastNotionCandidates.Count -gt 0) {
                            & $wpfNotice.SetNotionCandidates $state.LastNotionCandidates
                        }
                    } elseif ($code -eq 'busy' -and $state.ActiveHint) {
                        $Status.Text = 'LIVE: poprzednia podpowiedź jest nadal przygotowywana. Możesz ją anulować.'
                    } elseif (-not $errorJobId -and -not $state.ActiveHint) {
                        $Status.Text = 'LIVE: ' + $errorText
                        if ($code -notin @('cancelled','busy','cooldown')) {
                            & $presentNotice 'FF Assistant' $errorText '' $false $false $false ($state.LastCommandId) $false $false @() @() ($state.ActiveFixActionId) ($state.ActiveFixActionLabel)
                            if ($code -ceq 'notion_ambiguous_client' -and $state.LastNotionCandidates.Count -gt 0) {
                                & $wpfNotice.SetNotionCandidates $state.LastNotionCandidates
                            }
                        }
                    }
                    if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed -and $null -ne $state.WrapUpForm.PSObject.Properties['UnlockRegenerate'] -and $null -ne $state.WrapUpForm.UnlockRegenerate) {
                        & $state.WrapUpForm.UnlockRegenerate
                    }
                    if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                } elseif ($msg.type -eq 'notion.status') {
                    if ($state.LastNotionStatus -and $state.LastNotionStatus.PSObject.Properties['pinnedClient'] -and $msg.PSObject.Properties['pinnedClient'] -and [string]$state.LastNotionStatus.pinnedClient -cne [string]$msg.pinnedClient) {
                        $state.LastProductivityData = $null
                        $state.LastProductivityWeekly = $null
                        $state.LastBriefOpId = ''
                        $state.LastProductivityOpId = ''
                        $state.LastWeeklyOpId = ''
                        if ($sourceLabel.Text -ceq 'Notion' -and $header.Text -like 'Brief *') {
                            & $dismissNotice
                            $header.Text = $resultLabel.Text = $sourceLabel.Text = ''
                            $full.Enabled = $false
                        }
                        if ($state.KnowledgeForm -and !$state.KnowledgeForm.IsDisposed) {
                            & $state.KnowledgeForm.UpdateResults $null
                        }
                        if ($state.ProductivityForm -and !$state.ProductivityForm.IsDisposed) {
                            & $state.ProductivityForm.Close
                            $state.ProductivityForm = $null
                        }
                    }
                    $state.LastNotionStatus = $msg
                    if ($null -ne $msg.PSObject.Properties['pinnedDocs'] -and $null -ne $msg.pinnedDocs) {
                        & $wpfNotice.SetNotionPinnedDocs @($msg.pinnedDocs)
                    }
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateStatus $msg }
                    $nErr = if ($null -ne $msg.PSObject.Properties['errorCode']) { [string]$msg.errorCode } else { '' }
                    $nInc = ($null -ne $msg.PSObject.Properties['lastSyncIncomplete'] -and $msg.lastSyncIncomplete -eq $true)
                    $nTp = if ($null -ne $msg.PSObject.Properties['truncatedPages']) { [int]$msg.truncatedPages } else { 0 }
                    $nTb = if ($null -ne $msg.PSObject.Properties['truncatedBlocks']) { [int]$msg.truncatedBlocks } else { 0 }
                    $nBgPending = ($null -ne $msg.PSObject.Properties['backgroundSyncPending'] -and $msg.backgroundSyncPending -eq $true)
                    $nCount = if ($null -ne $msg.PSObject.Properties['noteCount']) { [int]$msg.noteCount } else { 0 }
                    if ($nErr -eq 'notion_unauthorized') {
                        $state.LastErrorCode = 'notion_unauthorized'
                        $fixN = if ($null -ne $state.ResolveErrorActionFn) { & $state.ResolveErrorActionFn 'notion_unauthorized' } else { $null }
                        $state.ActiveFixActionId = if ($fixN) { [string]$fixN.Id } else { '' }
                        $state.ActiveFixActionLabel = if ($fixN) { [string]$fixN.Label } else { '' }
                        $Status.Text = 'Notion: odmowa dostępu (401/403) — zablokowano indeks.'
                    } elseif ($nErr -eq 'notion_rate_limited') {
                        $Status.Text = 'Notion: limit zapytań API (429) — synchronizacja częściowa/wstrzymana.'
                    } elseif ($nBgPending -and -not $nErr) {
                        $Status.Text = ('Notion: gotowe ' + $nCount + ' najnowszych notatek — reszta doczytuje się w tle…')
                    } elseif ($nErr -eq 'notion_sync_incomplete' -or $nInc -or $nTp -gt 0 -or $nTb -gt 0) {
                        $Status.Text = ('Notion: synchronizacja niepełna (ucięcia: ' + $nTp + ' źr. / ' + $nTb + ' str.). Sprawdź okno Wiedza.')
                    } elseif ($nErr -and $nErr -cne 'configuration_changed') {
                        $Status.Text = ('Notion: błąd synchronizacji (' + $nErr + ').')
                    }
                    if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                } elseif ($msg.type -eq 'notion.connection') {
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateConnectionTest $msg }
                } elseif ($msg.type -eq 'notion.discovered') {
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed -and ($null -ne $state.KnowledgeForm.PSObject.Properties['UpdateDiscoveredSources'])) {
                        & $state.KnowledgeForm.UpdateDiscoveredSources $msg
                    }
                } elseif ($msg.type -eq 'notion.results') {
                    if (-not $state.LastSearchOpId -or [string]$msg.operationId -ceq $state.LastSearchOpId) {
                        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateResults $msg }
                    }
                } elseif ($msg.type -eq 'notion.titles') {
                    if (-not $state.LastTitlesOpId -or [string]$msg.operationId -ceq $state.LastTitlesOpId) {
                        $tItems = if ($null -ne $msg.PSObject.Properties['items']) { @($msg.items) } else { @() }
                        & $wpfNotice.SetNotionTitleSuggestions $tItems
                    }
                } elseif ($msg.type -eq 'notion.instant') {
                    if (-not $state.LastInstantOpId -or [string]$msg.operationId -ceq $state.LastInstantOpId) {
                        $iStatus = if ($null -ne $msg.PSObject.Properties['status']) { [string]$msg.status } else { '' }
                        $iMs = if ($null -ne $msg.PSObject.Properties['retrievalMs']) { [Math]::Round([double]$msg.retrievalMs, 1) } else { 0 }
                        if ($iStatus -eq 'ready' -and $msg.PSObject.Properties['content']) {
                            $iTitle = if ($msg.PSObject.Properties['title'] -and $msg.title) { [string]$msg.title } else { 'Podgląd Notion' }
                            $iHeading = if ($msg.PSObject.Properties['heading'] -and $msg.heading) { [string]$msg.heading } else { '' }
                            $iBody = if ($iHeading) { "## $iHeading`n`n" + [string]$msg.content } else { [string]$msg.content }
                            $iSources = if ($null -ne $msg.PSObject.Properties['sources']) { @($msg.sources) } else { @() }
                            $state.LastCommandTitle = $iTitle
                            $state.LastAnswer = $iBody
                            $state.LastMarkdown = $iBody
                            $state.NotionSources = $iSources
                            $state.NotionConflicts = @()
                            $state.LastSourceLabel = ('Notion · Szybki podgląd (' + $iMs + ' ms, $0)')
                            & $presentNotice $iTitle $iBody $state.LastSourceLabel $true $false $false 'adhoc' $state.HasCapturedContext $true $iSources @() 'instant_escalate_ai' 'Streść przez AI'
                        } elseif ($iStatus -eq 'ambiguous' -and $null -ne $msg.PSObject.Properties['candidates']) {
                            $cands = @($msg.candidates)
                            & $presentNotice 'Wybierz dokument' 'Kilka dokumentów pasuje do zapytania — doprecyzuj nazwę lub wybierz z @dokument.' 'Notion · Szybki podgląd' $false $false $false 'adhoc' $state.HasCapturedContext $false @() @() 'instant_escalate_ai' 'Zapytaj przez AI'
                            if ($cands.Count -gt 0) { & $wpfNotice.SetNotionTitleSuggestions (@($cands | ForEach-Object { [pscustomobject]@{ title = [string]$_ } })) }
                        } else {
                            & $presentNotice 'Brak sekcji w indeksie' 'Nie znaleziono pasującego fragmentu w lokalnym indeksie Notion.' 'Notion · Szybki podgląd' $false $false $false 'adhoc' $state.HasCapturedContext $false @() @() 'instant_escalate_ai' 'Zapytaj przez AI'
                        }
                    }
                } elseif ($msg.type -eq 'notion.outline') {
                    if (-not $state.LastOutlineOpId -or [string]$msg.operationId -ceq $state.LastOutlineOpId) {
                        if ($msg.ok -eq $true -and (Get-Command Show-FfWpfNotionOutlineDialog -CommandType Function -ErrorAction SilentlyContinue)) {
                            $oTitle = [string]$msg.title
                            $oUrl = [string]$msg.url
                            $oDate = [string]$msg.meetingDate
                            $oClient = [string]$msg.client
                            $oSecs = if ($null -ne $msg.PSObject.Properties['sections']) { @($msg.sections) } else { @() }
                            $curPinned = @()
                            if ($null -ne $state.LastNotionStatus -and $null -ne $state.LastNotionStatus.PSObject.Properties['pinnedDocs']) { $curPinned = @($state.LastNotionStatus.pinnedDocs) }
                            $isPin = ($curPinned -contains $oTitle)
                            Show-FfWpfNotionOutlineDialog -Title $oTitle -Url $oUrl -MeetingDate $oDate -Client $oClient -Sections $oSecs -IsPinned $isPin -OnOpenUrl $openSafeNotionUrl -OnTogglePin ({
                                param([string]$docT, [bool]$wantPin)
                                $nextP = @($curPinned | Where-Object { $_ -cne $docT })
                                if ($wantPin) { $nextP = @($docT) + $nextP }
                                $nextP = @($nextP | Select-Object -First 10)
                                if ($notionConfigPath -and (Import-FfNotionKnowledgeModule)) {
                                    try {
                                        $cfgNow = Read-FfNotionSourcesFile -Path $notionConfigPath
                                        Save-FfNotionSourcesFile -Path $notionConfigPath -Sources $cfgNow.sources -AccessScope $cfgNow.accessScope -Mapping $cfgNow.mapping -WriteTarget $cfgNow.writeTarget -PinnedDocs $nextP
                                    } catch {}
                                }
                                $pJson = ConvertTo-Json -Compress -InputObject @{ pinnedDocs = @($nextP) }
                                [void](& $sendCommand ('notion-pin-doc ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pJson))))
                            }.GetNewClosure())
                        }
                    }
                } elseif ($msg.type -eq 'notion.brief') {
                    if ($state.LastBriefOpId -and [string]$msg.operationId -ceq $state.LastBriefOpId) {
                        $state.LastBriefOpId = ''
                        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed -and $null -ne $state.KnowledgeForm.PSObject.Properties['UpdateBrief']) {
                            & $state.KnowledgeForm.UpdateBrief $msg
                        }
                        if ($msg.PSObject.Properties['needsClientPick'] -and $msg.needsClientPick -eq $true) {
                            $Status.Text = 'Brief: wybierz klienta w oknie Wiedza (ochrona przed mieszaniem projektów).'
                        } elseif ($msg.PSObject.Properties['markdown'] -and $msg.markdown) {
                            $Status.Text = 'Brief przed spotkaniem gotowy.'
                        }
                    }
                } elseif ($msg.type -eq 'closing.alert') {
                    if (-not $state.Stopping) {
                        $clTitle = if ($msg.PSObject.Properties['minutesRemaining'] -and $null -ne $msg.minutesRemaining) { 'Domykanie spotkania (T-' + [string]$msg.minutesRemaining + ' min)' } else { 'Domykanie spotkania' }
                        $clBody = if ($msg.PSObject.Properties['markdown'] -and $msg.markdown) { [string]$msg.markdown } else { [string]$msg.spokenRecap }
                        $state.LastAnswer = $clBody; $state.LastMarkdown = $clBody; $state.LastCommandId = 'closing'; $state.LastCommandTitle = $clTitle; $state.LastSourceLabel = 'Asystent domykania spotkania'
                        & $presentNotice $clTitle $clBody $state.LastSourceLabel $false $false $false 'closing' $false $false @() @()
                        $Status.Text = $clTitle + ' — zaktualizowano pojedynczą kartę (bez przejmowania fokusu).'
                    }
                } elseif ($msg.type -eq 'project.brief') {
                    if ($state.Connected -and $state.LastNotionStatus -and $state.LastNotionStatus.PSObject.Properties['pinnedClient'] -and $msg.client -ceq $state.LastNotionStatus.pinnedClient -and !$state.Stopping -and !$state.ActiveHint -and !$state.DesktopRequest -and $env:FF_PRIVATE_DISPLAY -ne '1') {
                        & $presentNotice ('Brief · ' + $msg.project) $msg.text 'Notion' $false $false $false '' $false $true @() @()
                    }
                } elseif ($msg.type -eq 'productivity.ready' -and $state.LastProductivityOpId -and [string]$msg.operationId -ceq $state.LastProductivityOpId) {
                    $state.LastProductivityOpId = ''
                    $state.LastProductivityData = $msg
                    if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.UpdateAnalysis $msg }
                    $Status.Text = 'Produktywność spotkania: analiza offline gotowa.'
                } elseif ($msg.type -eq 'productivity.weekly' -and $state.LastWeeklyOpId -and [string]$msg.operationId -ceq $state.LastWeeklyOpId) {
                    $state.LastWeeklyOpId = ''
                    $state.LastProductivityWeekly = $msg
                    if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.UpdateWeekly $msg }
                    $Status.Text = 'Raport tygodniowy produktywności gotowy.'
                } elseif ($msg.type -in @('commitments.list', 'commitments.confirmed', 'followup.updated')) {
                    if ($msg.type -eq 'commitments.confirmed') { $Status.Text = 'Zaktualizowano status zmiany terminu zobowiązania.' }
                } elseif ($msg.type -eq 'notion.ambiguous') {
                    $cands = @($msg.candidates) -join ', '
                    $state.LastNotionCandidates = @($msg.candidates)
                    $state.PendingAmbiguousRetry = $state.LastPromptSpec
                    $state.LastErrorCode = 'notion_ambiguous_client'
                    $fixA = if ($null -ne $state.ResolveErrorActionFn) { & $state.ResolveErrorActionFn 'notion_ambiguous_client' } else { $null }
                    $state.ActiveFixActionId = if ($fixA) { [string]$fixA.Id } else { '' }
                    $state.ActiveFixActionLabel = if ($fixA) { [string]$fixA.Label } else { '' }
                    $Status.Text = 'Notion: niejednoznaczny klient (' + $cands + '). Wybierz klienta na karcie lub w oknie Wiedza.'
                    if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                    & $wpfNotice.SetNotionCandidates $state.LastNotionCandidates
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) {
                        & $state.KnowledgeForm.ShowAmbiguousPrompt $msg.candidates
                    }
                } elseif ($msg.type -eq 'emotion.ready') {
                    if (($msg.schemaVersion -ne 1) -or ($msg.ephemeralOnly -ne $true) -or
                        ($null -eq $msg.result) -or
                        ([string]$msg.origin -ne $(if($isLive -or $isOpenAITest -or $DesktopMode -eq 'Live'){'openai-manual'}else{'synthetic-fixture-only'}))) {
                        throw 'Invalid emotion response'
                    }
                    $disc = if ($msg.PSObject.Properties['disclaimer']) { [string]$msg.disclaimer } else { '' }
                    $paintSw = [Diagnostics.Stopwatch]::StartNew()
                    [void](& $presentEmotionView $msg.result $disc)
                    $paintSw.Stop()
                    if ($traceId -and $traceMeta.ContainsKey($traceId)) {
                        $traceMeta[$traceId].card_paint_ms = [Math]::Round($paintSw.Elapsed.TotalMilliseconds, 3)
                    }
                    if ($null -ne $arrived -and $traceId -and $traces.ContainsKey($traceId)) {
                        & $finishTrace $traceId 'shown' $msg.latency $arrived ($traces[$traceId].Elapsed.TotalMilliseconds)
                    }
                    $Status.Text = 'Emotion: zakończono analizę tonu (dane efemeryczne, bez zapisu).'
                } elseif ($msg.type -eq 'wrapup.ready') {
                    if (($msg.schemaVersion -ne 1) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.summaryMarkdown) -or
                        ([string]$msg.origin -ne $(if($isLive -or $isOpenAITest -or $DesktopMode -eq 'Live'){'openai-manual'}else{'synthetic-fixture-only'}))) {
                        throw 'Invalid wrapup response'
                    }
                    $wuOpMatch = !$isDesktop -or ($state.DesktopRequest -and [string]$msg.operationId -ceq $state.DesktopRequest)
                    if (-not $state.CancelRequested -and -not $state.Stopping -and $state.Connected -and $wuOpMatch) {
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.LastExternalSource = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.DesktopRequest = ''
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        $btnCancel.Enabled = $false
                        $wuTitleVal = if ($msg.PSObject.Properties['title'] -and $msg.title) { [string]$msg.title } else { 'Podsumowanie spotkania' }
                        $state.LastAnswer = [string]$msg.summaryMarkdown
                        $state.LastMarkdown = @(
                            ('# ' + $wuTitleVal)
                            ''
                            [string]$msg.summaryMarkdown
                            ''
                            '## Action Items'
                            [string]$msg.actionItemsMarkdown
                            ''
                            '## Szkic maila follow-up'
                            [string]$msg.emailDraftMarkdown
                        ) -join "`n"
                        $state.LastCommandId = 'wrapup'
                        $state.LastCommandTitle = $wuTitleVal
                        $state.LastSourceLabel = 'Podsumowanie spotkania (MoM + Action Items + Mail)'
                        $state.HasCapturedContext = $true
                        if ($null -ne $msg.PSObject.Properties['stats'] -and $null -ne $msg.stats) {
                            $state.LastMemoryStats = $msg.stats
                            if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) {
                                & $state.WpfMainSurface.SetMemoryStats $state.LastMemoryStats
                            }
                            if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                        }
                        $wuNotionSrc = if ($null -ne $msg.PSObject.Properties['notionSources'] -and $null -ne $msg.notionSources) { @($msg.notionSources) } else { @() }
                        $state.NotionSources = $wuNotionSrc
                        $state.NotionClient = if ($null -ne $msg.PSObject.Properties['notionClient'] -and $msg.notionClient) { [string]$msg.notionClient } else { '' }
                        & $recordAnswerHistory ($state.LastCommandTitle) $state.LastAnswer $state.LastMarkdown ($state.LastSourceLabel) 'wrapup' $true $true $true $wuNotionSrc @() ($state.NotionClient)
                        $paintSw = [Diagnostics.Stopwatch]::StartNew()
                        & $presentNotice ($state.LastCommandTitle) ([string]$msg.summaryMarkdown) ($state.LastSourceLabel) $true $false $false 'wrapup' $false $true $wuNotionSrc @()
                        $paintSw.Stop()
                        & $syncCardHistoryControls
                        $fullSw = [Diagnostics.Stopwatch]::StartNew()
                        [void](& $presentWrapUpView $msg)
                        $fullSw.Stop()
                        if ($traceId -and $traceMeta.ContainsKey($traceId)) {
                            $traceMeta[$traceId].card_paint_ms = [Math]::Round($paintSw.Elapsed.TotalMilliseconds, 3)
                            $traceMeta[$traceId].full_paint_ms = [Math]::Round($fullSw.Elapsed.TotalMilliseconds, 3)
                        }
                        if ($null -ne $arrived -and $traceId -and $traces.ContainsKey($traceId)) {
                            & $finishTrace $traceId 'shown' $msg.latency $arrived ($traces[$traceId].Elapsed.TotalMilliseconds)
                        }
                        $Status.Text = 'LIVE: wygenerowano podsumowanie końca spotkania (otwarto 3 zakładki + opcję zapisu do Notion).'
                    } elseif ($isDesktop -and $wuOpMatch) {
                        $state.DesktopRequest = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                    }
                } elseif ($msg.type -eq 'memory.status') {
                    $state.LastMemoryStats = $msg
                    if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) {
                        & $state.WpfMainSurface.SetMemoryStats $state.LastMemoryStats
                    }
                    if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed -and $null -ne $state.MemoryTimelineForm.UpdateLines) {
                        & $state.MemoryTimelineForm.UpdateLines $state.LastMemoryLines $state.LastMemoryStats
                    }
                    if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                } elseif ($msg.type -eq 'memory.lines') {
                    $state.LastMemoryLines = if ($null -ne $msg.PSObject.Properties['lines'] -and $null -ne $msg.lines) { @($msg.lines) } else { @() }
                    if ($null -ne $msg.PSObject.Properties['stats'] -and $null -ne $msg.stats) {
                        $state.LastMemoryStats = $msg.stats
                        if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) {
                            & $state.WpfMainSurface.SetMemoryStats $state.LastMemoryStats
                        }
                    }
                    if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed -and $null -ne $state.MemoryTimelineForm.UpdateLines) {
                        & $state.MemoryTimelineForm.UpdateLines $state.LastMemoryLines $state.LastMemoryStats
                    }
                } elseif ($msg.type -eq 'notion.write_schema') {
                    if (-not $state.PendingWriteSchemaOpId -or [string]$msg.operationId -ceq $state.PendingWriteSchemaOpId) {
                        $state.PendingWriteSchema = $msg
                    }
                } elseif ($msg.type -eq 'notion.written') {
                    $nwOk = ($null -ne $msg.PSObject.Properties['ok'] -and $msg.ok -eq $true)
                    if ($nwOk) {
                        $nwTitle = if ($msg.PSObject.Properties['title'] -and $msg.title) { [string]$msg.title } else { 'Notatka' }
                        $nwRawUrl = if ($msg.PSObject.Properties['url'] -and $msg.url) { [string]$msg.url } else { '' }
                        $nwSafeUrl = if ($nwRawUrl -and (Import-FfNotionKnowledgeModule) -and (Test-FfSafeNotionUrl -Url $nwRawUrl)) { $nwRawUrl } else { '' }
                        $nwSuffix = if ($msg.PSObject.Properties['demo'] -and $msg.demo -eq $true) { ' (symulacja Desktop Demo)' } elseif ($nwSafeUrl) { ' (' + $nwSafeUrl + ')' } else { '' }
                        $nwDoneMsg = 'Notion: zapisano "' + $nwTitle + '"' + $nwSuffix
                        $Status.Text = $nwDoneMsg
                        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) {
                            if ($null -ne $state.WrapUpForm.PSObject.Properties['SetNotionSavedStatus'] -and $null -ne $state.WrapUpForm.SetNotionSavedStatus) {
                                & $state.WrapUpForm.SetNotionSavedStatus ('Zapisano w Notion ' + [char]0x2713) $nwSafeUrl
                            } else {
                                try {
                                    $ct = $state.WrapUpForm.Window.FindName('WuCopiedText')
                                    if ($null -ne $ct) { $ct.Text = 'Zapisano w Notion ' + [char]0x2713 }
                                    if ($null -ne $state.WrapUpForm.Controls.CopiedBadge) {
                                        $state.WrapUpForm.Controls.CopiedBadge.Visibility = [System.Windows.Visibility]::Visible
                                    }
                                } catch {}
                            }
                        }
                    } else {
                        $nwCode = if ($msg.PSObject.Properties['code']) { [string]$msg.code } else { 'notion_write_failed' }
                        $nwErr = if ($errorMessages.ContainsKey($nwCode)) { $errorMessages[$nwCode] } else { 'Notion: nie udało się zapisać strony (' + $nwCode + ').' }
                        $Status.Text = $nwErr
                    }
                } elseif ($msg.type -eq 'hint.invalidate') {
                    if ($state.LastHintJobId -and [string]$msg.jobId -eq $state.LastHintJobId) {
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
                        $state.LastHintJobId = ''
                        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        $copy.Enabled = $false
                        $full.Enabled = $false
                        $Status.Text = 'LIVE: podpowiedź wycofana po zmianie transkrypcji. Kopiowanie zablokowane.'
                        if ($wpfNotice.Invalidate) {
                            & $wpfNotice.Invalidate 'Transkrypcja zmieniła się — podpowiedź wycofana.' $true
                        } else {
                            & $dismissNotice
                        }
                    }
                } elseif ($msg.type -eq 'session.action' -or $msg.type -eq 'transcript.meta') {
                    # Only operational metadata. Never show raw transcript text.
                    if ($msg.type -eq 'session.action' -and $msg.action -eq 'cancel' -and $msg.accepted -eq $true) {
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
                        $state.LastHintJobId = ''
                        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        & $dismissNotice
                        $Status.Text = 'LIVE: anulowanie przyjęte; sesja nadal aktywna.'
                    } elseif ($msg.type -eq 'session.action' -and $msg.action -eq 'reload-commands' -and $msg.accepted -eq $true) {
                        $Status.Text = 'Przeładowano konfigurację poleceń w aktywnej sesji.'
                    } elseif ($msg.type -eq 'session.action' -and $msg.action -eq 'closing-config' -and $msg.accepted -eq $true) {
                        $Status.Text = if ($msg.minutes -gt 0) { 'Domykanie spotkania (T-5/2 min) ustawione na +' + [string]$msg.minutes + ' min.' } else { 'Wyłączono alarm domykania spotkania.' }
                    } elseif ($msg.type -eq 'session.action' -and $msg.action -eq 'openai-set-key') {
                        if ($msg.accepted -eq $true) {
                            if ($state.LastErrorCode -in @('ai_unauthorized','openai_key_required')) {
                                $state.LastErrorCode = ''
                                $state.ActiveFixActionId = ''
                                $state.ActiveFixActionLabel = ''
                                if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                            }
                            $Status.Text = 'OpenAI: zastosowano nowy klucz API w aktywnej sesji.'
                        } else {
                            $Status.Text = 'OpenAI: nie udało się zaktualizować klucza API w aktywnej sesji.'
                        }
                    } elseif ($msg.type -eq 'session.action' -and $msg.action -eq 'budget-reload') {
                        if ($msg.accepted -eq $true) {
                            $state.CachedBudgetDiagUtc = [DateTime]::MinValue
                            if ($state.LastErrorCode -in @('pricing_unavailable','budget_unavailable','budget_cost_limit','budget_rate_limit')) {
                                $state.LastErrorCode = ''
                                $state.ActiveFixActionId = ''
                                $state.ActiveFixActionLabel = ''
                            }
                            if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                            $Status.Text = 'Budżet: przeładowano cennik/limity w aktywnej sesji.'
                        } else {
                            $Status.Text = 'Budżet: odnowiono plik, uruchom sesję ponownie aby zastosować.'
                        }
                    } elseif ($msg.type -eq 'session.action' -and $msg.action -eq 'audio-optin') {
                        $Status.Text = if ($msg.accepted -eq $true -and $msg.automatic -eq $true) {
                            'Audio L3: włączono automatyczny odsłuch na słuchawkach dla bieżącej sesji.'
                        } else {
                            'Audio L3: automatyczny odsłuch wyłączony.'
                        }
                    }
                } elseif ($msg.type -eq 'budget.status') {
                    if ($msg.ok -eq $false -and [string]$msg.code) {
                        $bCode = [string]$msg.code
                        $state.LastErrorCode = $bCode
                        $fixB = & $resolveErrorAction $bCode ''
                        $state.ActiveFixActionId = [string]$fixB.Id
                        $state.ActiveFixActionLabel = [string]$fixB.Label
                        $bMsg = if ($errorMessages.ContainsKey($bCode)) { $errorMessages[$bCode] } else { 'Cennik budżetu wymaga odnowienia przed wysłaniem zapytania do OpenAI.' }
                        $Status.Text = $bMsg
                        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                    }
                } elseif ($msg.type -eq 'audio.blocked') {
                    $aCode = [string]$msg.code
                    $Status.Text = 'Audio L3 zablokowane (' + $(if ($aCode) { $aCode } else { 'trasa niebezpieczna' }) + ') — sprawdź słuchawki w Ustawieniach.'
                } elseif ($msg.type -eq 'audio.telemetry') {
                    if ($null -ne $msg.latency -and $null -ne $msg.latency.first_audible_ms) {
                        $state | Add-Member -NotePropertyName LastAudioFirstAudibleMs -NotePropertyValue ([double]$msg.latency.first_audible_ms) -Force
                    }
                } else {
                    # Forward-compatible IPC: ignore unrecognized future worker event types instead of killing the active session.
                }
                if ($poll.Interval -ne 100 -and -not $state.ActiveHint -and
                    $msg.type -in @('hint.ready','hint.error','command.error','emotion.ready','wrapup.ready')) { $poll.Interval = 100 }
                if ($null -ne $state.Process) {
                    & $armStdoutRead
                }
            } catch {
                & $terminate 'niepoprawny komunikat workera'
                return
            }
        }
        if ($null -ne $pendingStreamPaint -and $state.ActiveHint -and $state.Connected -and
            -not $state.Stopping -and -not $state.SessionLocked -and -not $state.CancelRequested -and
            $state.StreamSeq -eq $pendingStreamPaint.seq -and $state.PendingJobId -ceq [string]$pendingStreamPaint.jobId -and
            (!$isDesktop -or ($state.DesktopRequest -and $state.DesktopRequest -ceq [string]$pendingStreamPaint.operationId))) {
            & $presentStreamNotice $state.StreamTitle $shownBody $state.StreamSource ([string]$pendingStreamPaint.commandId)
            if ($measure -and $state.StreamText.Trim()) { & $recordStreamUpdate $pendingPaintTraceId }
        }
        if ($i -ge 8 -and $null -ne $state.Process -and $null -ne $state.PendingLine -and $state.PendingLine.IsCompleted -and
            $Form.IsHandleCreated -and -not $Form.IsDisposed -and $null -ne $state.StdoutWakeupHandler) {
            try { [void]$Form.BeginInvoke($state.StdoutWakeupHandler, $Form, [EventArgs]::Empty) } catch {}
        }
        if ($null -ne $state.Process -and $p.HasExited -and
            ($null -eq $state.PendingLine -or $state.PendingLine.IsCompleted)) {
            $wasAwaitingPreConn = ($state.AwaitingConnection -and -not $state.Connected -and ($isLive -or $isOpenAITest -or ($isDesktop -and $DesktopMode -eq 'Live')))
            $restartIdle = & $canRestartIdleWorker
            & $terminate 'sesja zakończona'
            if ($restartIdle) { & $Form.Tag.RestartIdleWorker }
            if ($wasAwaitingPreConn) {
                try {
                    $bPre = & $readBudgetSummary -Force
                    if (-not $bPre.Exists -or -not $bPre.ValidJson -or $bPre.Expired) {
                        $state.LastErrorCode = 'pricing_unavailable'
                        $state.ActiveFixActionId = 'open_budget_config'
                        $state.ActiveFixActionLabel = 'Sprawdź budżet i cennik'
                        $Status.Text = 'Błąd startu: cennik lub plik budżetu OpenAI wygasł — odśwież w kafelku Budżet.'
                        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
                    }
                } catch {}
            }
        }
        } finally {
            $state.DrainingStdout = $false
        }
    }.GetNewClosure()
    $state.DrainStdoutFn = $drainStdout

    # Watchdog & backup timer. Primary wakeup arrives immediately via FfStdoutWakeup -> BeginInvoke.
    $poll.Add_Tick({
        if ($state.ActivateEvent -and $state.ActivateEvent.WaitOne(0) -and !$state.SessionLocked -and !$state.Closing -and !$state.InModalDialog) {
            & $state.RestoreFromTrayFn
        }
        if ($state.Connected -and !$state.Closing -and !$state.Stopping -and !$state.PowerSuspended -and !$state.SessionLocked) {
            # Keep Notion setup off the first paint and never queue a sync across lock/stop.
            if ($null -ne $state.NotionSyncDue -and !$state.AwaitingExplicitResume -and !$state.LivePaused -and
                !$state.ActiveHint -and !$state.DesktopRequest -and !$state.InModalDialog -and
                [DateTime]::UtcNow -ge $state.NotionSyncDue -and ($Form.Visible -or $state.MinimizedToTray)) {
                $state.NotionSyncDue = $null
                try {
                    if (!$technical -and (Test-Path 'Function:\Get-FfNotionApiTokenStatus') -and
                        (Get-FfNotionApiTokenStatus).HasKey -and [IO.File]::Exists($notionConfigPath) -and (Import-FfNotionKnowledgeModule)) {
                        $cfgObj = Read-FfNotionSourcesFile -Path $notionConfigPath
                        if ($cfgObj.accessScope -ceq 'workspace' -or @($cfgObj.sources | Where-Object { $_.enabled }).Count -gt 0) {
                            [void](& $sendCommand 'notion-sync')
                        }
                    }
                } catch {}
            }
            if ([DateTime]::UtcNow -ge $state.CheckInputUtc) {
                $state.CheckInputUtc = [DateTime]::UtcNow.AddSeconds(3)
                try {
                    $sig = [FfLiveHotkeyFilter]::InputSignature()
                    if ($null -ne $sig) {
                        if ($null -ne $state.InputSignature -and $state.InputSignature -cne $sig -and $Form.Tag.ReloadActionShortcuts) {
                            [void](& $Form.Tag.ReloadActionShortcuts)
                            if ($isDesktop -and -not $technical -and $state.Connected -and -not $state.Stopping) {
                                [void](& $sendCommand 'hotkeys-status reregistered')
                                [void](& $sendCommand 'streamdeck-reconnect')
                            }
                        }
                        $state.InputSignature = $sig
                    }
                } catch {}
            }
            if ($isDesktop -and [DateTime]::UtcNow -ge $state.ResourceCheckUtc) {
                $state.ResourceCheckUtc = [DateTime]::UtcNow.AddSeconds(30)
                [void](& $sendCommand 'health-sample')
                if (-not $technical -and $state.Connected -and -not $state.Stopping) {
                    [void](& $sendCommand 'hotkeys-status ok')
                }
            }
        }
        if (-not $state.Closing -and -not $state.ShutdownRequested -and $null -ne $state.ShutdownEvent) {
            try {
                if ($state.ShutdownEvent.WaitOne(0)) {
                    $state.ShutdownRequested = $true
                    if (-not $Form.IsDisposed) { $Form.Close() }
                    return
                }
            } catch {}
        }
        if ($null -ne $state.ExportTask -and $state.ExportTask.IsCompleted) {
            $Status.Text = if ($state.ExportTask.IsFaulted) {
                $null = $state.ExportTask.Exception
                'Nie udało się zapisać pomiarów.'
            } else { 'Zapisano pomiary.' }
            $state.ExportTask = $null
        }
        foreach ($id in @($traces.Keys)) {
            if ($traces[$id].Elapsed.TotalSeconds -ge 30) {
                & $finishTrace $id 'no_result' $null $null $null
            }
        }
        if ($poll.Interval -ne 100 -and [DateTime]::UtcNow -ge $state.FastPollUntil) { $poll.Interval = 100 }
        if ($null -eq $state.Process) { return }
        if ($state.Stopping -and [DateTime]::UtcNow -ge $state.StopDeadlineUtc) {
            & $terminate 'zatrzymano (limit czasu)'
            return
        }
        if ($state.AwaitingConnection -and -not $state.Stopping -and [DateTime]::UtcNow -ge $state.StartDeadlineUtc) {
            & $terminate 'brak odpowiedzi workera w limicie czasu'
            return
        }
        # A live worker can be running but hung: do not accept stale actions.
        # Transport heartbeat is process liveness only, NOT Fireflies readiness.
        # Never fire the watchdog while a modal dialog blocks the UI pump.
        if ($state.InModalDialog) { return }
        if ($state.Connected -and !$state.Stopping -and !$state.SessionLocked) {
            $lagSec = ([DateTime]::UtcNow - $state.LastHeartbeatUtc).TotalSeconds
            if ($lagSec -gt 4 -and !$state.HeartbeatWarning) {
                $state.HeartbeatWarning = $true
                $Status.Text = 'Oczekiwanie na odpowiedź procesu FF Assistant…'
            } elseif ($lagSec -lt 3 -and $state.HeartbeatWarning) {
                $state.HeartbeatWarning = $false
                if ($Status.Text -eq 'Oczekiwanie na odpowiedź procesu FF Assistant…') { $Status.Text = 'Połączenie przywrócone.' }
            }
        }
        if ($state.Connected -and -not $state.Stopping -and
            ([DateTime]::UtcNow - $state.LastHeartbeatUtc).TotalSeconds -gt 16) {
            if ($state.SessionLocked) { $state.ResumeOnUnlock = $true }
            $restartIdle = & $canRestartIdleWorker
            & $terminate 'worker nie odpowiada — zatrzymano sesję'
            if ($restartIdle) { & $Form.Tag.RestartIdleWorker }
            return
        }
        & $drainStdout
    }.GetNewClosure())
    $handleSessionLock = {
        if (Get-Command Clear-FfCoachPendingHandoff -CommandType Function -ErrorAction SilentlyContinue) {
            try { [void](Clear-FfCoachPendingHandoff) } catch {}
        }
        if (Get-Command Invoke-FfPendingAudioDuckCleanup -CommandType Function -ErrorAction SilentlyContinue) {
            try { [void](Invoke-FfPendingAudioDuckCleanup -Root $Root) } catch {}
        }
        if ($state.AutoToken) { $state.AutoToken = ''; $state.AutoPaused = $true; [void](& $sendCommand 'auto-stop') }
        if (-not $defaultFastMode) {
            $state.FastModeConsented = $false
            if ($DesktopMode -eq 'Live') { $chkFastMode.Checked = $false }
        } else {
            $state.FastModeConsented = [bool]$chkFastMode.Checked
        }
        if ($state.Connected -or $state.AwaitingConnection -or $null -ne $state.Process) {
            $state.ResumeOnUnlock = $true
        }
        $state.SessionLocked = $true
        $state.AwaitingExplicitResume = $true
        if ($state.Connected -and -not $state.LivePaused) {
            $state.LivePaused = $true
            [void](& $sendCommand 'live-pause')
            $mainHostLock = $Form.Tag.WpfMainHost
            if ($null -ne $mainHostLock -and $null -ne $mainHostLock.SetLiveFlags) { & $mainHostLock.SetLiveFlags $state.LivePaused $state.AudioMuted }
        }
        $state.AutoQuestionsEnabled = $false
        $state.AutoQuestionsOperation = ''
        if ($state.AutoQuestionsTimer) { $state.AutoQuestionsTimer.Stop() }
        if ($state.ClipboardAssistTimer) {
            try { $state.ClipboardAssistTimer.Stop(); $state.ClipboardAssistTimer.Dispose() } catch {}
            $state.ClipboardAssistTimer = $null
        }
        if ($state.AutoScheduleUpdate) { & $state.AutoScheduleUpdate }
        if ($state.WpfMainSurface) { $state.WpfMainSurface.Controls.BtnAutoQuestions.Content = 'Auto pytania: wyl.' }
        & $resetStream
        & $clearAnswerHistory
        $state.PendingBoundaryId = ''
        $state.PendingBoundaryOp = ''
        & $wpfNotice.SetBoundaryPrompt ''
        $state.ApprovalId = ''
        $state.FullCapturedPreview = ''
        $state.PreviewSlice = $null
        $state.LastAnswer = ''
        $state.LastMarkdown = ''
        $state.LastSourceLabel = ''
        $state.LastHintJobId = ''
        $state.LastAdHocInstruction = ''
        $state.LastAdHocRole = 'auto'
        $state.LastAdHocUseNotion = $false
        $state.LastNotionCandidates = @()
        $state.LastPromptSpec = $null
        $state.PendingAmbiguousRetry = $null
        $state.NotionSyncDue = $null
        $state.NotionPreSyncSent = $false
        $state.AutoFirefliesFixAttempted = $false
        $state.LastErrorCode = ''
        $state.ActiveFixActionId = ''
        $state.ActiveFixActionLabel = ''
        $state.EmotionOptInConsented = $false
        $state.NotionSources = @()
        $state.NotionConflicts = @()
        $state.NotionClient = ''
        $state.PendingPreviewNotion = $null
        $state.LastNotionStatus = $null
        if ($isDesktop -and $null -ne $DesktopPreview) {
            $DesktopPreview.Clear()
            $btnSlice.Enabled = $false
            $btnRestoreSlice.Enabled = $false
            $approve.Enabled = $false
        }
        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Close; $state.FullForm = $null }
        if ($state.EmotionForm -and -not $state.EmotionForm.IsDisposed) { & $state.EmotionForm.Close; $state.EmotionForm = $null }
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) { & $state.WrapUpForm.Close; $state.WrapUpForm = $null }
        if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.Close; $state.ProductivityForm = $null }
        if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) { & $state.MemoryTimelineForm.Close; $state.MemoryTimelineForm = $null }
        $state.LastWrapUpData = $null
        $state.LastMemoryStats = $null
        $state.LastMemoryLines = @()
        & $closeDeltaReview
        $state.LastCommittedDeltaState = $null
        $state.PendingApprovedDelta = $null
        $state.AutoMemoryEnabled = $false
        $state.LastExternalWindowTitle = ''
        $state.ActiveMeetingWindowTitle = ''
        $state.ActiveMeetingWindowUtc = [DateTime]::MinValue
        $state.PendingWriteSchemaOpId = ''
        $state.PendingWriteSchema = $null
        if ($state.AutoMemoryTimer) { $state.AutoMemoryTimer.Stop() }
        if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) { & $state.WpfMainSurface.SetMemoryStats $null }
        $sourceLabel.Text = ''
        $resultLabel.Text = ''
        & $wpfNotice.SetAdHocNotion $false
        & $wpfNotice.SetNotionCandidates @()
        & $wpfNotice.SetState 'FF Assistant' '' '' $false $false $false '' $false $false
        & $dismissNotice
        $copy.Enabled = $false
        $full.Enabled = $false
        if ($state.Connected -and $isDesktop) {
            [void](& $sendCommand 'memory-reset')
        }
        if ($state.Connected -and ($state.DesktopRequest -or $state.ActiveHint)) {
            [void](& $sendCommand 'cancel')
        }
        $Status.Text = 'Blokada ekranu Windows — wyczyszczono tymczasowe dane.'
        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
    }.GetNewClosure()
    $handleSessionUnlock = {
        $state.SessionLocked = $false
        $state.PowerSuspended = $false
        if ($Form.IsDisposed -or $state.Closing -or $state.Stopping) { return }
        $state.LastHeartbeatUtc = [DateTime]::UtcNow
        # FF-132 (LC-Q31/Q33): unlock/wake never sends prewarm/notion-sync or restarts capture silently.
        # Keep Live paused with real status and require explicit user resume.
        if ($state.Connected -and -not $state.Stopping) {
            if (-not $state.LivePaused) {
                $state.LivePaused = $true
                [void](& $sendCommand 'live-pause')
            }
            $state.AwaitingExplicitResume = $true
            $mainHostUnl = $Form.Tag.WpfMainHost
            if ($null -ne $mainHostUnl -and $null -ne $mainHostUnl.SetLiveFlags) { & $mainHostUnl.SetLiveFlags $state.LivePaused $state.AudioMuted }
            $Status.Text = 'Odblokowano Windows — tryb Live wstrzymany. Kliknij „Wznów sesję”, aby świadomie kontynuować.'
            if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
            return
        }
        if ($state.ResumeOnUnlock) {
            $state.AwaitingExplicitResume = $true
            $Status.Text = 'Odblokowano Windows — kliknij „Uruchom Desktop”, aby świadomie wznowić sesję.'
        } else {
            $Status.Text = 'Gotowe do pracy.'
        }
        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
    }.GetNewClosure()
    $Form.Tag.SimulateSessionLock = $handleSessionLock
    $Form.Tag.SimulateSessionUnlock = $handleSessionUnlock
    $Form.Tag.TriggerAsk = { param([string]$cmdId = '', [string]$adHocInstruction = '', [string]$adHocRole = '') & $ask -ExplicitCommandId $cmdId -AdHocInstruction $adHocInstruction -AdHocRole $adHocRole }.GetNewClosure()
    $Form.Tag.TriggerActionHotkey = {
        param([string]$actionId)
        [void](& $dispatchCardAction $actionId)
    }.GetNewClosure()
    $Form.Tag.TriggerMouseAction = $dispatchMouseButton
    $Form.Tag.RestartIdleWorker = {
        if ($state.Process -or $state.Closing -or $state.Stopping -or $state.PowerSuspended -or $state.SessionLocked -or $state.AwaitingExplicitResume) { return }
        $state.WorkerRestartAt = [DateTime]::UtcNow
        $state.LastHeartbeatUtc = [DateTime]::UtcNow
        $Status.Text = 'Ponowne uruchamianie procesu. Poprzednie polecenia nie będą powtarzane.'
        & $start
    }.GetNewClosure()
    $Form.Tag.TriggerLiveControl = { param([string]$which) & $liveControl $which }.GetNewClosure()
    $Form.Tag.ReloadActionShortcuts = {
        & $loadCommandDefs
        & $setCalendarShortcut
        & $wpfNotice.SetActionShortcuts $state.ActionShortcuts
        if ($state.Connected -and -not $state.Stopping) {
            return (& $registerConfiguredHotkeys)
        }
        $null = & $syncMouseHookState
        return $null
    }.GetNewClosure()
    $Form.Tag.GetSessionState = { $state }.GetNewClosure()
    $Form.Tag.NormalizeAdHocInstruction = $normalizeAdHocInstruction
    $Form.Tag.GetTriggerStats = {
        [pscustomobject]@{ Accepted = $state.AcceptedTriggers; Suppressed = $state.SuppressedTriggers; DebounceMs = $state.DebounceMs }
    }.GetNewClosure()
    $Form.Tag.GetApiKeyStatus = { & $getKeyStatus -Force }.GetNewClosure()
    $Form.Tag.OpenEmotionSample = $presentEmotionView
    $Form.Tag.TriggerClipboardAssist = {
        param([string]$cmdId = '', [string]$adHocInstruction = '', [switch]$UseNotion)
        & $askClipboardAssist -ExplicitCommandId $cmdId -AdHocInstruction $adHocInstruction -UseNotion:([bool]$UseNotion)
    }.GetNewClosure()
    $Form.Tag.OpenClipboardChooser = $openClipboardChooser
    $Form.Tag.OpenMemoryTimeline = $openMemoryTimelineWindow
    $Form.Tag.RequestWrapUp = {
        param([switch]$UseNotion, [string]$RoleOverride = '', [string]$ModelOverride = '', [string]$RefineInstruction = '')
        & $requestWrapUp -UseNotion:([bool]$UseNotion) -RoleOverride $RoleOverride -ModelOverride $ModelOverride -RefineInstruction $RefineInstruction
    }.GetNewClosure()
    $Form.Tag.OpenWrapUpSample = $presentWrapUpView
    $Form.Tag.OpenNotionWritePreview = {
        param([string]$title = 'Podsumowanie spotkania', [string]$markdown = '', [string]$clientName = '')
        & $openNotionWritePreview $title $markdown $clientName
    }.GetNewClosure()
    $Form.Tag.ClearLocalHistory = {
        if (Get-Command Clear-FfLocalHistory -CommandType Function -ErrorAction SilentlyContinue) {
            $hp = Get-FfLocalHistoryPaths -BaseDir $state.LocalHistoryDir
            return [bool](Clear-FfLocalHistory -DataPath $hp.DataPath)
        }
        return $false
    }.GetNewClosure()
    $Form.Tag.SetLocalHistorySettings = {
        param([bool]$Enabled = $false, [int]$RetentionDays = 7)
        if (Get-Command Save-FfLocalHistorySettings -CommandType Function -ErrorAction SilentlyContinue) {
            $hp = Get-FfLocalHistoryPaths -BaseDir $state.LocalHistoryDir
            return (Save-FfLocalHistorySettings -SettingsPath $hp.SettingsPath -DataPath $hp.DataPath -Enabled $Enabled -RetentionDays $RetentionDays)
        }
        return $null
    }.GetNewClosure()
    $Form.Tag.OpenDeltaReview = {
        param([string]$CurrentText = '', [string]$MeetingId = 'desktop', [bool]$SourceVerified = $false)
        if (-not (Get-Command Get-FirefliesDeltaReview -CommandType Function -ErrorAction SilentlyContinue)) { return $null }
        $txt = if (-not [string]::IsNullOrEmpty($CurrentText)) { $CurrentText } else { [string]$state.FullCapturedPreview }
        $rev = Get-FirefliesDeltaReview -CurrentText $txt -MeetingId $MeetingId -PreviousState $state.LastCommittedDeltaState -SourceVerified $SourceVerified
        # A read-only comparison is not approval or successful processing.
        return [pscustomobject]@{ Review = $rev; Window = (New-FirefliesDeltaReviewWindow -Review $rev) }
    }.GetNewClosure()
    $Form.Tag.OpenQualityDashboard = {
        param([switch]$PassThru)
        if (-not (Get-Command Import-FfWpfDialogsModule -CommandType Function -ErrorAction SilentlyContinue) -or -not (Import-FfWpfDialogsModule)) { return $null }
        $histSet = if (Get-Command Get-FfLocalHistorySettings -CommandType Function -ErrorAction SilentlyContinue) {
            $hp = Get-FfLocalHistoryPaths -BaseDir $state.LocalHistoryDir
            Get-FfLocalHistorySettings -SettingsPath $hp.SettingsPath
        } else { [pscustomobject]@{ Enabled = $false; RetentionDays = 7 } }
        $spentVal = $null; $limVal = $null
        if ($null -ne $state.LastBudgetDiag -and $null -ne $state.LastBudgetDiag.PSObject.Properties['SpentUsd']) { $spentVal = $state.LastBudgetDiag.SpentUsd }
        if ($null -ne $state.LastBudgetDiag -and $null -ne $state.LastBudgetDiag.PSObject.Properties['LimitUsd']) { $limVal = $state.LastBudgetDiag.LimitUsd }
        return (Show-FfWpfQualityDashboardDialog -OwnerForm $Form -Samples $LatencySamples -AcceptedTriggers $state.AcceptedTriggers -SuppressedTriggers $state.SuppressedTriggers -SpentUsd $spentVal -BudgetLimitUsd $limVal -LocalHistoryEnabled ([bool]$histSet.Enabled) -LocalHistoryRetentionDays ([int]$histSet.RetentionDays) -OnClearHistory $Form.Tag.ClearLocalHistory -PassThru:([bool]$PassThru))
    }.GetNewClosure()
    $Form.Tag.OpenDiagnosticsDialog = {
        param(
            $StatsMessage = $null,
            [string]$LegacySummaryText = '',
            [string]$UiResourceLine = '',
            [switch]$PassThru
        )
        if (-not (Get-Command Import-FfWpfDialogsModule -CommandType Function -ErrorAction SilentlyContinue) -or -not (Import-FfWpfDialogsModule)) { return $null }
        $msgToShow = if ($null -ne $StatsMessage) { $StatsMessage } else { $state.LastDiagnosticsStats }
        $legacyTxt = if (-not [string]::IsNullOrWhiteSpace($LegacySummaryText)) { $LegacySummaryText } else { [string]$state.LastDiagnosticsSummary }
        $resLine = if (-not [string]::IsNullOrWhiteSpace($UiResourceLine)) { $UiResourceLine } else { [string]$state.LastDiagnosticsResourceLine }
        $exportCb = {
            if ($state.Connected -and -not $state.Stopping) { [void](& $sendCommand 'health-export') }
        }.GetNewClosure()
        if ($null -ne $LatencySamples -and $LatencySamples.Count -gt 0) {
            $recent = $LatencySamples[$LatencySamples.Count-1]
            $parts = @()
            foreach ($pair in @('max_chunk_gap_ms|odbiór danych','max_text_gap_ms|fragmenty tekstu','max_loop_lag_ms|proces Node','max_ui_delay_ms|kolejka okna')) {
                $name,$label = $pair.Split('|')
                if ($recent.PSObject.Properties[$name] -and $null -ne $recent.$name) {
                    $parts += "$label $([Math]::Round([double]$recent.$name)) ms"
                }
            }
            if ($parts.Count) { $legacyTxt += [Environment]::NewLine + 'Ostatnia odpowiedź - maksymalne opóźnienia: ' + ($parts -join ', ') }
        }
        return (Show-FfWpfDiagnosticsDialog -OwnerForm $Form -StatsMessage $msgToShow -LegacySummaryText $legacyTxt -UiResourceLine $resLine -MaxUiDelayMs ([long]$state.MaxUiDelayMs) -OnExportReport $exportCb -PassThru:([bool]$PassThru))
    }.GetNewClosure()

    $syncTrayState = {
        if ($null -eq $state.TrayIcon -or $Form.IsDisposed -or $state.Closing) { return }
        try {
            if (-not $state.TrayUsesBrandIcon -and $null -ne $Form.Icon -and $Form.Icon.Handle -ne $state.TrayLastFormIconHandle) {
                $nextIcon = $Form.Icon.Clone()
                $prevOwned = $state.TrayOwnedIcon
                $state.TrayIcon.Icon = $nextIcon
                $state.TrayOwnedIcon = $nextIcon
                $state.TrayLastFormIconHandle = $Form.Icon.Handle
                if ($null -ne $prevOwned) { try { $prevOwned.Dispose() } catch {} }
            }
            $tipState = if ($state.Stopping) {
                'zatrzymywanie…'
            } elseif ($state.Connected) {
                if ($state.MinimizedToTray) { 'połączony (w tle)' } else { 'połączony' }
            } elseif ($state.AwaitingConnection) {
                'łączenie…'
            } else {
                'gotowy'
            }
            $tip = 'FF Assistant — ' + $tipState
            if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
            $state.TrayIcon.Text = $tip
        } catch {}
    }.GetNewClosure()

    $hideToTray = {
        if ($Form.IsDisposed -or $state.Closing -or $null -eq $state.TrayIcon) { return }
        $state.MinimizedToTray = $true
        $state.TrayRefreshDue = $true
        $state.TrayIcon.Visible = $true
        $Form.Hide()
        & $syncTrayState
        if (-not $state.TrayBalloonShown -and [Environment]::UserInteractive -and $DesktopMode -eq 'Live') {
            $state.TrayBalloonShown = $true
            try { $state.TrayIcon.ShowBalloonTip(2200, 'FF Assistant', 'Działa w tle w zasobniku. Kliknij ikonę, aby przywrócić okno.', [Windows.Forms.ToolTipIcon]::Info) } catch {}
        }
    }.GetNewClosure()

    $restoreFromTray = {
        if ($Form.IsDisposed -or $state.Closing) { return }
        $state.MinimizedToTray = $false
        if (-not $Form.Visible) { $Form.Show() }
        if ($Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) {
            $Form.WindowState = [Windows.Forms.FormWindowState]::Normal
        }
        [void]$Form.Activate()
        & $syncTrayState
    }.GetNewClosure()

    $state.SyncTrayFn = $syncTrayState
    $state.HideToTrayFn = $hideToTray
    $state.RestoreFromTrayFn = $restoreFromTray

    try {
        $trayMenu = New-Object Windows.Forms.ContextMenuStrip
        $trayMenu.Renderer = New-Object FfDarkTrayRenderer
        $trayMenu.ShowImageMargin = $false
        $trayMenu.BackColor = [Drawing.Color]::FromArgb(20, 21, 40)
        $trayMenu.ForeColor = [Drawing.Color]::FromArgb(244, 245, 250)
        $miToggle = New-Object Windows.Forms.ToolStripMenuItem 'Schowaj do zasobnika'
        $miHint = New-Object Windows.Forms.ToolStripMenuItem 'Podpowiedź'
        $miAdHoc = New-Object Windows.Forms.ToolStripMenuItem 'Własne pytanie na karcie (Ctrl+Alt+Q)'
        $miClipboard = New-Object Windows.Forms.ToolStripMenuItem 'Ze schowka / zaznaczenia (Ctrl+Alt+V)'
        $miRefresh = New-Object Windows.Forms.ToolStripMenuItem 'Pobierz aktualny fragment (Ctrl+Alt+R)'
        $miCopy = New-Object Windows.Forms.ToolStripMenuItem 'Kopiuj odpowiedź (Ctrl+Alt+K)'
        $miFull = New-Object Windows.Forms.ToolStripMenuItem 'Pełny wynik (Ctrl+Alt+F)'
        $miPin = New-Object Windows.Forms.ToolStripMenuItem 'Przypnij / odepnij kartę (Ctrl+Alt+P)'
        $miAuto = New-Object Windows.Forms.ToolStripMenuItem 'Auto pytania'
        $miStopAudio = New-Object Windows.Forms.ToolStripMenuItem 'Zatrzymaj odczyt'
        $miPauseLive = New-Object Windows.Forms.ToolStripMenuItem 'Pauza Live'
        $miMuteAudio = New-Object Windows.Forms.ToolStripMenuItem 'Wycisz dźwięk'
        $miWrapUp = New-Object Windows.Forms.ToolStripMenuItem 'Podsumuj spotkanie (MoM + Mail)'
        $miCalendar = New-Object Windows.Forms.ToolStripMenuItem 'Kalendarz spotkań'
        $miCalendar.Add_Click({ & $openCalendar }.GetNewClosure())
        $miCoach = New-Object Windows.Forms.ToolStripMenuItem 'Coach'
        $miCoach.Add_Click({ & $openCoach }.GetNewClosure())
        $miFirefliesKey = New-Object Windows.Forms.ToolStripMenuItem 'Klucz API Fireflies...'
        $miFirefliesKey.Add_Click({ & $openFirefliesKeyDialog }.GetNewClosure())
        $miSep = New-Object Windows.Forms.ToolStripSeparator
        $miExit = New-Object Windows.Forms.ToolStripMenuItem 'Zakończ FF Assistant'

        $miToggle.Add_Click({
            if (-not $Form.Visible -or $state.MinimizedToTray -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) {
                & $restoreFromTray
            } else {
                & $hideToTray
            }
        }.GetNewClosure())
        $miHint.Add_Click({ & $ask }.GetNewClosure())
        $miAdHoc.Add_Click({ & $focusCardAdHoc }.GetNewClosure())
        $miClipboard.Add_Click({ & $askClipboardAssist }.GetNewClosure())
        $miRefresh.Add_Click({ & $triggerRefreshShortcut }.GetNewClosure())
        $miCopy.Add_Click({ & $triggerCopyShortcut }.GetNewClosure())
        $miFull.Add_Click({ & $triggerFullShortcut }.GetNewClosure())
        $miPin.Add_Click({ & $triggerPinShortcut }.GetNewClosure())
        $miStopAudio.Add_Click({ [void](& $liveControl 'stop') }.GetNewClosure())
        $miPauseLive.Add_Click({ [void](& $liveControl 'pause') }.GetNewClosure())
        $miMuteAudio.Add_Click({ [void](& $liveControl 'mute') }.GetNewClosure())
        $miAuto.Add_Click({
            if ($isDesktop -and $state.Connected -and $null -ne $state.WpfMainSurface) {
                if (-not $state.AutoQuestionsEnabled -and (-not $Form.Visible -or $state.MinimizedToTray)) { & $restoreFromTray }
                $state.WpfMainSurface.Controls.BtnAutoQuestions.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            }
        }.GetNewClosure())
        $miWrapUp.Add_Click({ & $requestWrapUp }.GetNewClosure())
        $miExit.Add_Click({ if (-not $Form.IsDisposed) { $Form.Close() } }.GetNewClosure())
        # Top level keeps what is used during a meeting; card actions and the rest go under "Więcej".
        $miMore = New-Object Windows.Forms.ToolStripMenuItem 'Więcej'
        $miMoreSep = New-Object Windows.Forms.ToolStripSeparator
        [void]$miMore.DropDownItems.AddRange(@($miAdHoc, $miClipboard, $miRefresh, $miCopy, $miFull, $miPin, $miStopAudio, $miMoreSep, $miAuto, $miWrapUp, $miFirefliesKey))
        $miMore.DropDown.BackColor = $trayMenu.BackColor
        $miMore.DropDown.ForeColor = $trayMenu.ForeColor
        $miMore.DropDown.Renderer = $trayMenu.Renderer
        [void]$trayMenu.Items.AddRange(@($miToggle, $miHint, $miPauseLive, $miMuteAudio, $miCalendar, $miCoach, $miMore, $miSep, $miExit))

        $trayMenu.Add_Opening({
            $isHiddenOrMin = (-not $Form.Visible) -or $state.MinimizedToTray -or ($Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized)
            $miToggle.Text = if ($isHiddenOrMin) { 'Pokaż okno FF Assistant' } else { 'Schowaj do zasobnika' }
            $canCmd = $state.Connected -and (-not $state.Stopping)
            $sc = if ($null -ne $state.ActionShortcuts) { $state.ActionShortcuts } else { Get-DefaultFirefliesActionShortcuts }
            $fmtSc = { param([string]$lbl, [string]$scVal) if ($scVal) { "$lbl ($scVal)" } else { $lbl } }
            $miAdHoc.Text = & $fmtSc 'Własne pytanie na karcie' ([string]$sc.adhocFocus)
            $miClipboard.Text = & $fmtSc 'Ze schowka / zaznaczenia' ([string]$sc.clipboardAssist)
            $miRefresh.Text = & $fmtSc 'Pobierz aktualny fragment' ([string]$sc.refreshCapture)
            $miCopy.Text = & $fmtSc 'Kopiuj odpowiedź' ([string]$sc.copyAnswer)
            $miFull.Text = & $fmtSc 'Pełny wynik' ([string]$sc.openFull)
            $miHint.Enabled = $canCmd
            $miAdHoc.Enabled = $canCmd -and (-not $state.ActiveHint) -and (-not $state.DesktopRequest)
            $miClipboard.Enabled = $isDesktop -and $canCmd -and (-not $state.ActiveHint) -and (-not $state.DesktopRequest)
            $miRefresh.Enabled = $canCmd -and (-not $state.ActiveHint) -and (-not $state.DesktopRequest)
            $miCopy.Enabled = [bool]$wpfNotice.Context.Controls.CopyBtn.IsEnabled
            $miFull.Enabled = [bool]$wpfNotice.Context.Controls.FullBtn.IsEnabled
            $miPin.Enabled = $canCmd
            $pinBase = if ($wpfNotice.Context.Pinned) { 'Odepnij kartę' } else { 'Przypnij kartę' }
            $miPin.Text = & $fmtSc $pinBase ([string]$sc.togglePin)
            $miStopAudio.Text = & $fmtSc 'Zatrzymaj odczyt' ([string]$sc.stopAudio)
            $miPauseLive.Text = & $fmtSc ($(if ($state.LivePaused) { 'Wznów Live' } else { 'Pauza Live' })) ([string]$sc.pauseLive)
            $miMuteAudio.Text = & $fmtSc ($(if ($state.AudioMuted) { 'Włącz dźwięk' } else { 'Wycisz dźwięk' })) ([string]$sc.muteAudio)
            foreach ($liveMi in @($miStopAudio, $miPauseLive, $miMuteAudio)) { $liveMi.Enabled = $canCmd }
            $miAuto.Enabled = $isDesktop -and $canCmd -and ($null -ne $state.WpfMainSurface)
            $miAuto.Text = if ($state.AutoQuestionsEnabled) { 'Wyłącz auto pytania' } else { 'Włącz auto pytania…' }
            $miWrapUp.Enabled = $isDesktop -and $canCmd -and (-not $state.ActiveHint) -and (-not $state.DesktopRequest)
        }.GetNewClosure())

        $trayIcon = New-Object Windows.Forms.NotifyIcon
        $trayIcon.ContextMenuStrip = $trayMenu
        $trayIcon.Text = 'FF Assistant — gotowy'
        $owned = New-FfBrandDrawingIcon -Kind tray
        $state.TrayUsesBrandIcon = $null -ne $owned
        if ($state.TrayUsesBrandIcon) {
            $state.TrayOwnedIcon = $owned
            $trayIcon.Icon = $owned
        } elseif ($null -ne $Form.Icon) {
            $owned = $Form.Icon.Clone()
            $state.TrayOwnedIcon = $owned
            $state.TrayLastFormIconHandle = $Form.Icon.Handle
            $trayIcon.Icon = $owned
        } else {
            $trayIcon.Icon = [Drawing.SystemIcons]::Application
        }
        $trayIcon.Add_MouseClick({
            param($s, $e)
            $null = $s
            if ($null -ne $e -and $e.Button -eq [Windows.Forms.MouseButtons]::Left) {
                if (-not $Form.Visible -or $state.MinimizedToTray -or $Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) {
                    & $restoreFromTray
                } else {
                    & $hideToTray
                }
            }
        }.GetNewClosure())
        $trayIcon.Add_DoubleClick({ & $restoreFromTray }.GetNewClosure())
        $trayIcon.Visible = $true

        $state.TrayIcon = $trayIcon
        $state.TrayMenu = $trayMenu
    } catch {
        $state.TrayIcon = $null
        $state.TrayMenu = $null
    }

    $Form.Add_Resize({
        if ($Form.IsDisposed -or $state.Closing) { return }
        if ($Form.WindowState -eq [Windows.Forms.FormWindowState]::Minimized -and $null -ne $state.TrayIcon) {
            & $hideToTray
        }
    }.GetNewClosure())

    $Form.Tag.HideToTray = $hideToTray
    $Form.Tag.RestoreFromTray = $restoreFromTray
    $Form.Tag.GetTrayState = {
        [pscustomobject]@{
            HasTrayIcon = ($null -ne $state.TrayIcon)
            TrayVisible = ($null -ne $state.TrayIcon -and [bool]$state.TrayIcon.Visible)
            MinimizedToTray = [bool]$state.MinimizedToTray
            FormVisible = (-not $Form.IsDisposed -and [bool]$Form.Visible)
            WindowState = if (-not $Form.IsDisposed) { [string]$Form.WindowState } else { 'Disposed' }
            TrayText = if ($null -ne $state.TrayIcon) { [string]$state.TrayIcon.Text } else { '' }
        }
    }.GetNewClosure()

    $resolveErrorAction = {
        param([string]$Code, [string]$DiagTag = '')
        switch ($Code) {
            { $_ -in @('fireflies_not_running','panel_state_unknown','expand_failed','tab_switch_failed','capture_unavailable','capture_timeout','restore_unconfirmed','source_unconfirmed','no_active_recording','transcript_closed','transcript_tab_required','multiple_controls') } {
                if ($_ -eq 'no_active_recording' -and $DiagTag -match '^obs:live_panel_closed(?:[,;]|$)') {
                    return [pscustomobject]@{ Id = 'open_fireflies_live'; Label = 'Otwórz panel Live w Fireflies' }
                }
                if ($_ -eq 'no_active_recording' -and $DiagTag -match '^obs:recording_paused(?:[,;]|$)') {
                    return [pscustomobject]@{ Id = ''; Label = '' }
                }
                if ($_ -eq 'no_active_recording' -and $null -ne $state.GetFirefliesDiagFn) {
                    $ffDiag = & $state.GetFirefliesDiagFn -Force:$false
                    if ($null -ne $ffDiag -and [string]$ffDiag.Level -eq 'ok') {
                        return [pscustomobject]@{ Id = ''; Label = '' }
                    }
                }
                return [pscustomobject]@{ Id = 'fireflies_launch'; Label = 'Uruchom Fireflies z obsługą odczytu' }
            }
            { $_ -in @('ai_unauthorized','openai_key_required') } {
                return [pscustomobject]@{ Id = 'open_api_key'; Label = 'Zmień klucz API' }
            }
            { $_ -in @('pricing_unavailable','budget_unavailable','budget_cost_limit','budget_rate_limit') } {
                return [pscustomobject]@{ Id = 'open_budget_config'; Label = 'Sprawdź budżet i cennik' }
            }
            { $_ -in @('notion_token_required','notion_unauthorized','notion_no_sources','notion_ambiguous_client','notion_unavailable','stale_notion_index','configuration_changed','notion_rate_limited','notion_timeout','notion_not_found','notion_sync_incomplete') } {
                return [pscustomobject]@{ Id = 'open_knowledge'; Label = 'Otwórz Wiedza (Notion)' }
            }
            default {
                return [pscustomobject]@{ Id = ''; Label = '' }
            }
        }
    }.GetNewClosure()

    $getBudgetPaths = {
        if ($isDesktop -and $DesktopMode -eq 'Live' -and (Get-Command Initialize-FfUserBudgetConfig -CommandType Function -ErrorAction SilentlyContinue)) {
            try { [void](Initialize-FfUserBudgetConfig -Root $Root) } catch {}
        }
        $defaultCfg = Join-Path $Root 'config\live-budget-default.json'
        $fallbackCfg = if ([IO.File]::Exists($defaultCfg)) { $defaultCfg } else { Join-Path $Root 'config\acceptance-budget-2026-12-23.json' }
        $bPath = if (-not [string]::IsNullOrWhiteSpace($env:FF_LIVE_BUDGET_FILE)) { [string]$env:FF_LIVE_BUDGET_FILE } else { $fallbackCfg }
        $lPath = if (-not [string]::IsNullOrWhiteSpace($env:FF_LIVE_LEDGER_PATH)) {
            [string]$env:FF_LIVE_LEDGER_PATH
        } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            $p0Dir = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
            $accLed = Join-Path $p0Dir 'acceptance-ledger.json'
            $stdLed = Join-Path $p0Dir 'ledger.json'
            if ([IO.File]::Exists($accLed) -or -not [IO.File]::Exists($stdLed)) { $accLed } else { $stdLed }
        } else { '' }
        return [pscustomobject]@{ BudgetPath = $bPath; LedgerPath = $lPath }
    }.GetNewClosure()

    $readBudgetSummary = {
        param([switch]$Force)
        $nowUtc = [DateTime]::UtcNow
        if (-not $Force -and $null -ne $state.CachedBudgetDiag -and $nowUtc -lt $state.CachedBudgetDiagUtc.AddSeconds(10)) {
            return $state.CachedBudgetDiag
        }
        $paths = & $getBudgetPaths
        $bPath = $paths.BudgetPath
        $lPath = $paths.LedgerPath
        $summary = [pscustomobject]@{
            Exists = $false
            BudgetPath = $bPath
            LedgerPath = $lPath
            ModelId = ''
            ValidUntil = ''
            DaysLeft = -1
            Expired = $false
            MaxDayUsd = 0.0
            SpentDayUsd = 0.0
            DayRequests = 0
            ValidJson = $false
        }
        if ($bPath -and [IO.File]::Exists($bPath)) {
            $summary.Exists = $true
            try {
                $cfg = [IO.File]::ReadAllText($bPath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
                if ($null -ne $cfg -and $null -ne $cfg.pricing -and $null -ne $cfg.limits) {
                    $summary.ValidJson = $true
                    $summary.ModelId = [string]$cfg.pricing.modelId
                    $summary.ValidUntil = [string]$cfg.pricing.validUntil
                    if ($null -ne $cfg.limits.maxEstimatedCostPerDayUsd) {
                        $summary.MaxDayUsd = [double]$cfg.limits.maxEstimatedCostPerDayUsd
                    }
                    if ($summary.ValidUntil -match '^\d{4}-\d{2}-\d{2}$') {
                        $vuDate = [DateTime]::ParseExact($summary.ValidUntil, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                        $summary.DaysLeft = [int][Math]::Floor(($vuDate - [DateTime]::UtcNow.Date).TotalDays)
                        $summary.Expired = ($summary.DaysLeft -lt 0)
                    } else {
                        $summary.Expired = $true
                    }
                }
            } catch {
                $summary.ValidJson = $false
            }
        }
        if ($lPath -and [IO.File]::Exists($lPath)) {
            try {
                $led = [IO.File]::ReadAllText($lPath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
                $today = [DateTime]::UtcNow.ToString('yyyy-MM-dd')
                if ($null -ne $led -and [string]$led.day -ceq $today -and $null -ne $led.daily) {
                    $summary.SpentDayUsd = [Math]::Round(([double]$led.daily.micros) / 1000000.0, 4)
                    $summary.DayRequests = [int]$led.daily.requests
                }
            } catch {}
        }
        $state.CachedBudgetDiag = $summary
        $state.CachedBudgetDiagUtc = $nowUtc
        return $summary
    }.GetNewClosure()

    $getFirefliesDiag = {
        param([switch]$Force)
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestComponentHealthOverride') -and $null -ne $Form.Tag.TestComponentHealthOverride -and $Form.Tag.TestComponentHealthOverride.ContainsKey('Fireflies')) {
            return $Form.Tag.TestComponentHealthOverride['Fireflies']
        }
        if (-not $isDesktop -or $DesktopMode -eq 'Demo') {
            if ($state.LastErrorCode -in @('fireflies_not_running','panel_state_unknown','expand_failed','tab_switch_failed','capture_unavailable','capture_timeout')) {
                return [pscustomobject]@{ Level = 'err'; Label = 'Fireflies UIA: błąd'; Detail = ('Ostatni odczyt Fireflies nie powiódł się (' + $state.LastErrorCode + ').'); ActionId = 'fireflies_launch' }
            }
            return [pscustomobject]@{ Level = 'idle'; Label = 'Fireflies UIA: Demo'; Detail = 'Tryb testowy Demo — bez odczytu okna Fireflies Desktop.'; ActionId = '' }
        }
        if ($state.Connected -and !$Force -and $state.ReaderWarning) {
            $reason = switch ($state.ReaderWarning) {
                'hung' { 'Czytnik Fireflies nie odpowiada.' }
                'cooldown' { 'Po serii błędów czytnik czeka na ponowienie.' }
                'slower' { 'Ostatnie odczyty trwają dłużej. Sprawdź statystyki odczytu.' }
                'errors' { 'W ostatnich próbach przybyło błędów odczytu.' }
            }
            if ($reason) { return [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies: sprawdź odczyt'; Detail = $reason; ActionId = '' } }
        }
        $nowUtc = [DateTime]::UtcNow
        if (-not $Force -and $null -ne $state.CachedFirefliesDiag -and $nowUtc -lt $state.CachedFirefliesDiagUtc.AddSeconds(5)) {
            $cachedFf = $state.CachedFirefliesDiag
            if ($cachedFf.Level -eq 'ok' -and $state.LastErrorCode -in @('panel_state_unknown','expand_failed','tab_switch_failed','capture_unavailable','capture_timeout','restore_unconfirmed','source_unconfirmed')) {
                return [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: błąd odczytu'; Detail = ('Flaga aktywna, ale ostatni odczyt nie powiódł się (' + $state.LastErrorCode + '). Kliknij, aby zrestartować Fireflies.'); ActionId = 'fireflies_launch' }
            }
            return $cachedFf
        }
        $res = $null
        $procs = @()
        try {
            $sid = [Diagnostics.Process]::GetCurrentProcess().SessionId
            $procs = @([Diagnostics.Process]::GetProcessesByName('Fireflies') | Where-Object { $_.SessionId -eq $sid })
            if ($procs.Count -eq 0) {
                $res = [pscustomobject]@{ Level = 'err'; Label = 'Fireflies UIA: wył.'; Detail = 'Fireflies Desktop nie działa. Kliknij, aby uruchomić Fireflies z obsługą odczytu.'; ActionId = 'fireflies_launch' }
            } else {
                if (-not ($state.PSObject.Properties['CachedFfCmdByPid']) -or $null -eq $state.CachedFfCmdByPid) {
                    $state | Add-Member -NotePropertyName CachedFfCmdByPid -NotePropertyValue @{} -Force
                }
                $cmdCache = $state.CachedFfCmdByPid
                if ($cmdCache.Count -gt 64) { $cmdCache.Clear() }
                $rows = New-Object 'System.Collections.Generic.List[object]'
                foreach ($p in $procs) {
                    $pidKey = [string]$p.Id
                    $ticks = 0L
                    try { $ticks = $p.StartTime.ToUniversalTime().Ticks } catch {}
                    $fullKey = $pidKey + '|' + [string]$ticks
                    $cLine = $null
                    if ($cmdCache.ContainsKey($fullKey)) {
                        $cLine = $cmdCache[$fullKey]
                    } else {
                        $cLine = [FfLiveHintPopup]::GetProcessCommandLine([int]$p.Id)
                        if ($null -ne $cLine) { $cmdCache[$fullKey] = $cLine }
                    }
                    if ($null -ne $cLine) {
                        [void]$rows.Add([pscustomobject]@{ ProcessId = [int]$p.Id; CommandLine = $cLine })
                    }
                }
                if ($rows.Count -eq 0) {
                    $rows = @(Get-CimInstance -ClassName Win32_Process -Filter ("Name = 'Fireflies.exe' AND SessionId = " + $sid) -Property @('ProcessId','CommandLine') -OperationTimeoutSec 2 -ErrorAction Stop)
                }
                $rootRow = $rows | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
                if ($null -eq $rootRow) { $rootRow = $rows | Select-Object -First 1 }
                $cmdLine = if ($null -ne $rootRow) { [string]$rootRow.CommandLine } else { '' }
                $hasOcclusion = $cmdLine -match '--disable-features=CalculateNativeWinOcclusion'
                $needAx = ([string]$env:FF_DESKTOP_AX_TRIAL -eq '1')
                $hasAx = $cmdLine -match '--force-renderer-accessibility=complete'
                if (-not $hasOcclusion -or ($needAx -and -not $hasAx)) {
                    $res = [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: brak flagi'; Detail = 'Fireflies działa bez wymaganej flagi odczytu/dostępności. Kliknij, aby bezpiecznie uruchomić ponownie (poza nagraniem).'; ActionId = 'fireflies_launch' }
                } else {
                    $res = [pscustomobject]@{ Level = 'ok'; Label = 'Fireflies UIA: OK'; Detail = 'Fireflies Desktop działa z włączoną obsługą odczytu UIA.'; ActionId = 'fireflies_launch' }
                }
            }
        } catch {
            $res = [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: nieznany'; Detail = 'Nie udało się odczytać argumentów procesu Fireflies. Kliknij, aby uruchomić z obsługą odczytu.'; ActionId = 'fireflies_launch' }
        } finally {
            foreach ($p in $procs) { try { $p.Dispose() } catch {} }
        }
        $state.CachedFirefliesDiag = $res
        $state.CachedFirefliesDiagUtc = $nowUtc
        if ($res.Level -eq 'ok' -and $state.LastErrorCode -in @('panel_state_unknown','expand_failed','tab_switch_failed','capture_unavailable','capture_timeout','restore_unconfirmed','source_unconfirmed')) {
            return [pscustomobject]@{ Level = 'warn'; Label = 'Fireflies UIA: błąd odczytu'; Detail = ('Flaga aktywna, ale ostatni odczyt nie powiódł się (' + $state.LastErrorCode + ').'); ActionId = 'fireflies_launch' }
        }
        return $res
    }.GetNewClosure()

    $getOpenAiDiag = {
        param($KeyStatus)
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestComponentHealthOverride') -and $null -ne $Form.Tag.TestComponentHealthOverride -and $Form.Tag.TestComponentHealthOverride.ContainsKey('OpenAi')) {
            return $Form.Tag.TestComponentHealthOverride['OpenAi']
        }
        if ($null -eq $KeyStatus) { $KeyStatus = & $getKeyStatus }
        if (-not [bool]$KeyStatus.HasKey) {
            return [pscustomobject]@{ Level = 'err'; Label = 'OpenAI: brak klucza'; Detail = 'Brak klucza API OpenAI (DPAPI / zmienna środowiskowa). Kliknij, aby dodać klucz.'; ActionId = 'open_api_key' }
        }
        if ($state.LastErrorCode -in @('ai_unauthorized','openai_key_required')) {
            return [pscustomobject]@{ Level = 'err'; Label = 'OpenAI: błąd klucza'; Detail = 'OpenAI odrzuciło klucz API (401/403). Kliknij, aby zmienić klucz.'; ActionId = 'open_api_key' }
        }
        if ($state.LastErrorCode -in @('ai_rate_limited','ai_timeout','ai_unavailable')) {
            return [pscustomobject]@{ Level = 'warn'; Label = 'OpenAI: limit/błąd'; Detail = ('Ostatnie wywołanie OpenAI zgłosiło błąd: ' + $state.LastErrorCode + '.'); ActionId = 'open_api_key' }
        }
        return [pscustomobject]@{ Level = 'ok'; Label = 'OpenAI: OK'; Detail = ('Aktywny klucz (' + [string]$KeyStatus.Source + '): ' + [string]$KeyStatus.Masked); ActionId = 'open_api_key' }
    }.GetNewClosure()

    $getBudgetNotionDiag = {
        param([switch]$Force)
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestComponentHealthOverride') -and $null -ne $Form.Tag.TestComponentHealthOverride -and $Form.Tag.TestComponentHealthOverride.ContainsKey('BudgetNotion')) {
            return $Form.Tag.TestComponentHealthOverride['BudgetNotion']
        }
        $b = & $readBudgetSummary -Force:$Force
        $bLevel = 'ok'
        $bShort = 'Budżet: OK'
        $bAction = 'open_budget_config'
        if (-not $b.Exists -or -not $b.ValidJson -or $b.Expired -or $state.LastErrorCode -in @('pricing_unavailable','budget_unavailable')) {
            $bLevel = 'err'
            $bShort = if (-not $b.Exists -or -not $b.ValidJson) { 'Budżet: brak' } elseif ($b.Expired -or $state.LastErrorCode -ceq 'pricing_unavailable') { 'Budżet: wygasł' } else { 'Licznik: błąd' }
        } elseif ($state.LastErrorCode -in @('budget_cost_limit','budget_rate_limit')) {
            $bLevel = 'err'
            $bShort = 'Budżet: limit'
        } elseif ($b.DaysLeft -le 7) {
            $bLevel = 'warn'
            $bShort = ('Budżet: ' + $b.DaysLeft + ' d')
        }

        $ns = $state.LastNotionStatus
        $nErr = if ($null -ne $ns -and $ns.PSObject.Properties['errorCode']) { [string]$ns.errorCode } else { '' }
        $nLevel = 'ok'
        $nShort = 'Notion: opcj.'
        if ($state.LastErrorCode -ceq 'notion_token_required') {
            $nLevel = 'err'; $nShort = 'Notion: brak tokena'
        } elseif ($state.LastErrorCode -ceq 'notion_unauthorized' -or $nErr -ceq 'notion_unauthorized') {
            $nLevel = 'err'; $nShort = 'Notion: 401'
        } elseif ($state.LastErrorCode -in @('notion_ambiguous_client','notion_no_sources','notion_unavailable','stale_notion_index')) {
            $nLevel = 'warn'; $nShort = 'Notion: uwaga'
        } elseif ($null -ne $ns -and $ns.PSObject.Properties['tokenConfigured'] -and [bool]$ns.tokenConfigured) {
            $nShort = 'Notion: OK'
        }

        $budgetDetail = if ($b.ValidJson) {
            ('Budżet (' + $b.ModelId + ', ważny do ' + $b.ValidUntil + ', dziś $' + $b.SpentDayUsd + ' / $' + $b.MaxDayUsd + ')')
        } else {
            ('Budżet: brak lub niepoprawny plik (' + $b.BudgetPath + ')')
        }
        $detail = $budgetDetail + ' | ' + $nShort

        if ($bLevel -eq 'err') {
            return [pscustomobject]@{ Level = 'err'; Label = $bShort; Detail = $detail; ActionId = $bAction }
        }
        if ($nLevel -eq 'err') {
            return [pscustomobject]@{ Level = 'err'; Label = $nShort; Detail = $detail; ActionId = 'open_knowledge' }
        }
        if ($bLevel -eq 'warn') {
            return [pscustomobject]@{ Level = 'warn'; Label = $bShort; Detail = $detail; ActionId = $bAction }
        }
        if ($nLevel -eq 'warn') {
            return [pscustomobject]@{ Level = 'warn'; Label = $nShort; Detail = $detail; ActionId = 'open_knowledge' }
        }
        return [pscustomobject]@{ Level = 'ok'; Label = 'Budżet/Notion: OK'; Detail = $detail; ActionId = $bAction }
    }.GetNewClosure()

    $getComponentDiagnostics = {
        param($KeyStatus, [switch]$Force)
        return [pscustomobject]@{
            Fireflies = (& $getFirefliesDiag -Force:$Force)
            OpenAi = (& $getOpenAiDiag $KeyStatus)
            BudgetNotion = (& $getBudgetNotionDiag -Force:$Force)
        }
    }.GetNewClosure()

    $openBudgetDialog = {
        if ($null -ne $state.RestoreFromTrayFn) { & $state.RestoreFromTrayFn }
        $b = & $readBudgetSummary -Force
        if (Get-Command Show-FfWpfBudgetDialog -CommandType Function -ErrorAction SilentlyContinue) {
            $openKnCb = $openKnowledgeWindow
            $readSumFn = $readBudgetSummary
            $stRef = $state
            $lblSt = $Status
            $fnSendBud = $sendCommand
            $isDeskBud = $isDesktop
            $rootDirBud = $Root
            Show-FfWpfBudgetDialog -OwnerForm $Form -Summary $b -OnOpenConfigDir ({
                try {
                    $dir = if ($b.BudgetPath) { Split-Path -Parent $b.BudgetPath } else { Join-Path $rootDirBud 'config' }
                    if ($dir -and [IO.Directory]::Exists($dir)) {
                        Start-Process -FilePath 'explorer.exe' -ArgumentList @($dir)
                    }
                } catch {}
            }.GetNewClosure()) -OnOpenKnowledge ({
                & $openKnCb
            }.GetNewClosure()) -OnOpenPricingUrl ({
                param([string]$url)
                if ($url -match '^https://(?:developers\.|platform\.)?openai\.com/[A-Za-z0-9._~:/?#\[\]@!\$&''\(\)\*\+,;=%-]*$') {
                    try { Start-Process -FilePath $url } catch {}
                }
            }.GetNewClosure()) -OnRenewBudget ({
                if (-not (Get-Command Update-FfBudgetPricingValidity -CommandType Function -ErrorAction SilentlyContinue)) {
                    throw 'Funkcja odświeżania budżetu w Commands.ps1 nie została załadowana.'
                }
                $curSum = & $readSumFn -Force
                $upd = Update-FfBudgetPricingValidity -Path $curSum.BudgetPath -ValidDays 29
                $stRef.CachedBudgetDiagUtc = [DateTime]::MinValue
                $nextSum = & $readSumFn -Force
                if ($isDeskBud -and $stRef.Connected -and -not $stRef.Stopping) {
                    [void](& $fnSendBud 'budget-reload')
                }
                $lblSt.Text = 'Budżet: odświeżono ważność cennika do ' + $upd.ValidUntil + ' (kopia .bak zapisana).'
                if ($null -ne $stRef.SyncWpfMainFn) { & $stRef.SyncWpfMainFn }
                return $nextSum
            }.GetNewClosure())
            return
        }
        $Status.Text = 'Moduł dialogu WPF dla budżetu nie został załadowany.'
    }.GetNewClosure()

    $invokeFixAction = {
        param([string]$ActionId)
        if ($Form.IsDisposed -or $state.Closing -or [string]::IsNullOrWhiteSpace($ActionId)) { return }
        if ($Form.Tag -and $Form.Tag.ContainsKey('TestFixHandler') -and $null -ne $Form.Tag.TestFixHandler) {
            & $Form.Tag.TestFixHandler $ActionId
            return
        }
        switch ($ActionId) {
            'open_api_key' {
                if ($null -ne $state.RestoreFromTrayFn) { & $state.RestoreFromTrayFn }
                & $openApiKeyDialog
                $ksNew = & $getKeyStatus -Force
                if ($ksNew.HasKey -and $state.LastErrorCode -in @('ai_unauthorized','openai_key_required')) {
                    $state.LastErrorCode = ''
                    $state.ActiveFixActionId = ''
                    $state.ActiveFixActionLabel = ''
                }
                if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
            }
            'open_knowledge' {
                if ($null -ne $state.RestoreFromTrayFn) { & $state.RestoreFromTrayFn }
                & $openKnowledgeWindow
                if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
            }
            'retry_adhoc_notion_only' {
                if ($state.Connected -and -not $state.Stopping -and $state.LastAdHocInstruction) {
                    $state.LastAskUtc = [DateTime]::MinValue
                    & $ask -ExplicitCommandId 'adhoc' -AdHocInstruction $state.LastAdHocInstruction -AdHocRole $state.LastAdHocRole -NotionOnly
                }
            }
            'instant_escalate_ai' {
                if ($state.Connected -and -not $state.Stopping -and $state.LastInstantQuery) {
                    $state.LastAskUtc = [DateTime]::MinValue
                    & $ask -ExplicitCommandId 'adhoc' -AdHocInstruction $state.LastInstantQuery -NotionOnly
                }
            }
            'open_budget_config' {
                & $openBudgetDialog
                $state.CachedBudgetDiagUtc = [DateTime]::MinValue
                if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
            }
            'open_fireflies_live' {
                if (-not $isDesktop) {
                    $Status.Text = 'Tryb nie-Desktop: otwieranie panelu Fireflies nie jest potrzebne.'
                    return
                }
                if ($null -ne $state.FirefliesFixProcess) {
                    try {
                        if (-not $state.FirefliesFixProcess.HasExited) {
                            $Status.Text = 'Trwa otwieranie panelu Live w Fireflies…'
                            return
                        }
                    } catch {}
                }
                $uiaCommon = Join-Path $Root 'scripts\FirefliesUiaCommon.ps1'
                if (-not [IO.File]::Exists($uiaCommon)) {
                    $Status.Text = 'Brak skryptu FirefliesUiaCommon.ps1.'
                    return
                }
                $escapedUia = $uiaCommon.Replace("'", "''")
                $openScript = "`$ErrorActionPreference='Stop'; . '$escapedUia'; `$r = Invoke-FfOpenLiveSurface -ProcessIds @(Get-FfProcessIds) -TimeoutMs 4500; if (-not `$r.ok) { if (`$r.code -eq 'recording_paused') { exit 3 }; exit 2 }"
                $b64Open = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($openScript))
                try {
                    $psiOpen = New-Object Diagnostics.ProcessStartInfo
                    $psiOpen.FileName = 'powershell.exe'
                    $psiOpen.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -STA -ExecutionPolicy Bypass -EncodedCommand ' + $b64Open
                    $psiOpen.UseShellExecute = $false
                    $psiOpen.CreateNoWindow = $true
                    $procOpen = [Diagnostics.Process]::Start($psiOpen)
                    $state.FirefliesFixProcess = $procOpen
                    $Status.Text = 'Otwieram panel Live w Fireflies…'
                    if ($null -ne $state.FirefliesFixTimer) {
                        try { $state.FirefliesFixTimer.Stop(); $state.FirefliesFixTimer.Dispose() } catch {}
                    }
                    $openTimer = New-Object Windows.Forms.Timer
                    $openTimer.Interval = 200
                    $fxStRef = $state
                    $fxLblSt = $Status
                    $fxNoticeRef = $wpfNotice
                    $fxPresentRef = $presentNotice
                    $openTimer.Add_Tick({
                        $procCur = $fxStRef.FirefliesFixProcess
                        if ($null -eq $procCur) { $openTimer.Stop(); return }
                        if (-not $procCur.HasExited) { return }
                        $openTimer.Stop()
                        $ec = 1
                        try { $ec = $procCur.ExitCode } catch {}
                        try { $procCur.Dispose() } catch {}
                        $fxStRef.FirefliesFixProcess = $null
                        $fxStRef.CachedFirefliesDiagUtc = [DateTime]::MinValue
                        $hadOpenCard = ($fxStRef.ActiveFixActionId -ceq 'open_fireflies_live')
                        if ($ec -eq 0) {
                            $fxStRef.LastErrorCode = ''
                            $fxStRef.ActiveFixActionId = ''
                            $fxStRef.ActiveFixActionLabel = ''
                            $fxLblSt.Text = 'Otwarto panel Live w Fireflies. Kliknij „Pobierz aktualny fragment” lub wyślij polecenie.'
                            if ($hadOpenCard -and $null -ne $fxNoticeRef -and (& $fxNoticeRef.IsShown)) {
                                & $fxPresentRef 'FF Assistant' 'Otwarto panel Live w Fireflies. Kliknij ponownie „Pobierz aktualny fragment” lub wyślij polecenie.' 'Fireflies Desktop' $false $false $false ($fxStRef.LastCommandId) $fxStRef.HasCapturedContext $false @() @() '' ''
                            }
                        } elseif ($ec -eq 3) {
                            $fxLblSt.Text = 'Nagranie w Fireflies jest wstrzymane — kliknij „Resume” w Fireflies.'
                        } else {
                            $fxLblSt.Text = 'Nie udało się automatycznie otworzyć panelu Live — kliknij „Open Fireflies” / „View Notes” w Fireflies.'
                        }
                        if ($null -ne $fxStRef.SyncWpfMainFn) { & $fxStRef.SyncWpfMainFn }
                    }.GetNewClosure())
                    $state.FirefliesFixTimer = $openTimer
                    $openTimer.Start()
                } catch {
                    $Status.Text = 'Nie udało się uruchomić akcji otwarcia panelu Fireflies.'
                }
            }
            'fireflies_launch' {
                if (-not $isDesktop) {
                    $Status.Text = 'Tryb nie-Desktop: uruchamianie Fireflies nie jest potrzebne.'
                    return
                }
                if ($null -ne $state.FirefliesFixProcess) {
                    try {
                        if (-not $state.FirefliesFixProcess.HasExited) {
                            $Status.Text = 'Trwa uruchamianie Fireflies z obsługą odczytu…'
                            return
                        }
                    } catch {}
                }
                $ffScript = Join-Path $Root 'scripts\Start-FirefliesWithFlag.ps1'
                if (-not [IO.File]::Exists($ffScript)) {
                    $Status.Text = 'Brak skryptu Start-FirefliesWithFlag.ps1.'
                    return
                }
                $argMode = '-EnsureOnly'
                try {
                    $psiFf = New-Object Diagnostics.ProcessStartInfo
                    $psiFf.FileName = 'powershell.exe'
                    $psiFf.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $ffScript + '" ' + $argMode
                    $psiFf.UseShellExecute = $false
                    $psiFf.CreateNoWindow = $true
                    $procFf = [Diagnostics.Process]::Start($psiFf)
                    $state.FirefliesFixProcess = $procFf
                    $Status.Text = 'Uruchamiam Fireflies z obsługą odczytu…'

                    if ($null -ne $state.FirefliesFixTimer) {
                        try { $state.FirefliesFixTimer.Stop(); $state.FirefliesFixTimer.Dispose() } catch {}
                    }
                    $fixTimer = New-Object Windows.Forms.Timer
                    $fixTimer.Interval = 250
                    $fxStRef2 = $state
                    $fxLblSt2 = $Status
                    $fxNoticeRef2 = $wpfNotice
                    $fxPresentRef2 = $presentNotice
                    $fixTimer.Add_Tick({
                        $procCur = $fxStRef2.FirefliesFixProcess
                        if ($null -eq $procCur) {
                            $fixTimer.Stop()
                            return
                        }
                        if (-not $procCur.HasExited) { return }
                        $fixTimer.Stop()
                        $ec = 1
                        try { $ec = $procCur.ExitCode } catch {}
                        try { $procCur.Dispose() } catch {}
                        $fxStRef2.FirefliesFixProcess = $null
                        $fxStRef2.CachedFirefliesDiagUtc = [DateTime]::MinValue
                        if ($ec -eq 0) {
                            $hadFfFixCard = ($fxStRef2.ActiveFixActionId -ceq 'fireflies_launch')
                            if ($fxStRef2.LastErrorCode -in @('fireflies_not_running','panel_state_unknown','expand_failed','tab_switch_failed','capture_unavailable','capture_timeout','restore_unconfirmed','source_unconfirmed','no_active_recording','transcript_closed','transcript_tab_required','multiple_controls')) {
                                $fxStRef2.LastErrorCode = ''
                                $fxStRef2.ActiveFixActionId = ''
                                $fxStRef2.ActiveFixActionLabel = ''
                            } elseif ($hadFfFixCard) {
                                $fxStRef2.ActiveFixActionId = ''
                                $fxStRef2.ActiveFixActionLabel = ''
                            }
                            $fxLblSt2.Text = 'Fireflies gotowy z obsługą odczytu UIA.'
                            if ($hadFfFixCard -and $null -ne $fxNoticeRef2 -and (& $fxNoticeRef2.IsShown)) {
                                & $fxPresentRef2 'FF Assistant' 'Fireflies działa już z obsługą odczytu UIA. Spróbuj ponownie pobrać podpowiedź.' 'Fireflies Desktop' $false $false $false ($fxStRef2.LastCommandId) $fxStRef2.HasCapturedContext $false @() @() '' ''
                            }
                        } elseif ($ec -eq 2) {
                            $fxLblSt2.Text = 'Wykryto aktywne nagranie Fireflies — dokończ spotkanie przed restartem.'
                        } else {
                            $fxLblSt2.Text = ('Nie udało się uruchomić Fireflies z obsługą odczytu (kod ' + $ec + ').')
                        }
                        if ($null -ne $fxStRef2.SyncWpfMainFn) { & $fxStRef2.SyncWpfMainFn }
                    }.GetNewClosure())
                    $state.FirefliesFixTimer = $fixTimer
                    $fixTimer.Start()
                } catch {
                    $Status.Text = 'Nie udało się uruchomić Fireflies z obsługą odczytu.'
                }
            }
        }
    }.GetNewClosure()

    $maybeAutoEnsureFireflies = {
        param([switch]$AllowTestOverride)
        if (-not $isDesktop -or $DesktopMode -ne 'Live') { return $false }
        if ($technical) { return $false }
        if ([string]$env:FF_SKIP_FIREFLIES_FLAG_LAUNCH -eq '1') { return $false }
        $ensure = $ExecutionContext.SessionState.PSVariable.GetValue('global:FfAfterPaintEnsure')
        if (!$AllowTestOverride -and $ensure -and !$state.AutoFirefliesFixAttempted -and $Form.IsHandleCreated) {
            $global:FfAfterPaintEnsure = $null
            [void]$Form.BeginInvoke([Action]$ensure)
            $state.AutoFirefliesFixAttempted = $true
            return $true
        }
        if (-not $AllowTestOverride -and [string]$env:FF_ENSURE_FIREFLIES_DONE -eq '1') {
            $state.AutoFirefliesFixAttempted = $true
            return $false
        }
        if (-not $AllowTestOverride -and $Form.Tag -and $Form.Tag.ContainsKey('TestComponentHealthOverride')) { return $false }
        if ($state.AutoFirefliesFixAttempted) { return $false }
        if ($null -ne $state.FirefliesFixProcess) {
            try { if (-not $state.FirefliesFixProcess.HasExited) { return $false } } catch {}
        }
        $ffDiag = if ($null -ne $state.GetFirefliesDiagFn) { & $state.GetFirefliesDiagFn -Force } else { $null }
        if ($null -eq $ffDiag) { return $false }
        if ([string]$ffDiag.ActionId -cne 'fireflies_launch') { return $false }
        if ([string]$ffDiag.Level -notin @('err','warn')) { return $false }
        $state.AutoFirefliesFixAttempted = $true
        if ($null -ne $state.InvokeFixFn) {
            & $state.InvokeFixFn 'fireflies_launch'
            return $true
        }
        return $false
    }.GetNewClosure()

    $state.ResolveErrorActionFn = $resolveErrorAction
    $state.GetFirefliesDiagFn = $getFirefliesDiag
    $state.GetDiagnosticsFn = $getComponentDiagnostics
    $state.InvokeFixFn = $invokeFixAction
    $state.MaybeAutoEnsureFirefliesFn = $maybeAutoEnsureFireflies
    $Form.Tag.GetDiagnostics = $getComponentDiagnostics
    $Form.Tag.InvokeFixAction = $invokeFixAction
    $Form.Tag.MaybeAutoEnsureFireflies = $maybeAutoEnsureFireflies
    if (-not $Form.Visible) {
        $Form.Add_Shown({
            if ($isDesktop -and $DesktopMode -eq 'Live') {
                try { [void](& $maybeAutoEnsureFireflies) } catch {}
                & $start
            } elseif ([string]$env:FF_STARTUP_BENCH_EXIT -eq '1') {
                & $start
            }
        }.GetNewClosure())
    }

    $mountWpfMainHost = {
        $fForm = $Form
        $fState = $state
        if ($null -ne $fState.WpfMainSurface) { return }
        if ($fForm.ClientSize.Width -lt 680) { return }
        if ($fForm.Controls.Find('SyntheticTypingTarget', $true).Count -gt 0) { return }

        $fStatus = $Status
        $fStart = $btnStart
        $fStop = $btnStop
        $fHint = $btnHint
        $fCancel = $btnCancel
        $fSel = $selector
        $fCmds = $btnCommands
        $fApi = $btnApiKey
        $fEmo = $btnEmotion
        $fKnowledge = $btnKnowledge
        $fFast = $chkFastMode
        $fPrev = $DesktopPreview
        $fSlice = $btnSlice
        $fRestore = $btnRestoreSlice
        $fApprove = $approve
        $fGetKey = $getKeyStatus
        $fIsDesktop = $isDesktop
        $fDesktopMode = $DesktopMode
        $fAsk = $ask
        $fNormalizeAdHoc = $normalizeAdHocInstruction
        $fSendCommand = $sendCommand
        $fIsLive = $isLive
        $fIsOpenAI = $isOpenAITest
        $fTechnical = $technical
        $fRoot = $Root
        $fOpenCalendar = $openCalendar
        $fOpenCoach = $openCoach
        $fOpenExternalCalendar = $openExternalCalendar
        $fOpenExternalCoach = $openExternalCoach
        $fOpenFirefliesKey = $openFirefliesKeyDialog
        $fOpenBudget = $openBudgetDialog
        $fOpenSafeNotionUrl = $openSafeNotionUrl
        $fApplyUpdatedCommands = $applyUpdatedCommands

        $fExport = $null
        foreach ($ctrl in @($fForm.Controls)) {
            if ($ctrl -is [Windows.Forms.Button] -and $ctrl.Text -eq 'Eksportuj pomiary') { $fExport = $ctrl; break }
        }

        try {
            Set-FfWindowDarkChrome -Form $fForm -Light
            $fForm.Text = 'FF Assistant'
            if ($fDesktopMode -eq 'Live') {
                $buildId = 'SHA nieustalone'
                try {
                    $buildJsonFile = Join-Path $Root 'BUILD.json'
                    $stamp = Join-Path $Root 'BUILD-SHA.txt'
                    if ([IO.File]::Exists($buildJsonFile)) {
                        $bMeta = [IO.File]::ReadAllText($buildJsonFile, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
                        if ($bMeta -and $bMeta.commit -and [string]$bMeta.commit -match '^[a-f0-9]{7,40}$') {
                            $buildId = [string]$bMeta.commit
                        } elseif ($bMeta -and $bMeta.version) {
                            $buildId = 'v' + [string]$bMeta.version
                            $leaf = [IO.Path]::GetFileName($Root.TrimEnd('\', '/'))
                            if ($leaf -match '-([a-f0-9]{7,12})$') { $buildId += ' (' + $Matches[1] + ')' }
                        }
                    } elseif ([IO.File]::Exists($stamp)) {
                        $sha = [IO.File]::ReadAllText($stamp).Trim()
                        if ($sha -match '^[a-f0-9]{40}$') { $buildId = $sha }
                    }
                } catch { $buildId = 'SHA nieustalone' }
                if ($technical) { $fForm.Text += ' | P0 · podgląd · bez Notion · nie udostępniaj ekranu' }
                if ($buildId -match '^[a-f0-9]{40}$') { $buildId = $buildId.Substring(0,8) }
                $fForm.Text += ' | ' + $buildId
            }
            $dpiScale = 1.0
            try {
                $g = $fForm.CreateGraphics()
                try { $dpiScale = [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() }
            } catch {}
            $wa = [Windows.Forms.Screen]::FromControl($fForm).WorkingArea
            $preferredW = if ($fIsDesktop) { 1060 } else { 920 }
            $preferredH = if ($fIsDesktop) { 690 } else { 620 }
            $targetW = [int][Math]::Min(($wa.Width - 40), [Math]::Round($preferredW * $dpiScale))
            $targetH = [int][Math]::Min(($wa.Height - 48), [Math]::Round($preferredH * $dpiScale))
            $minW = [int][Math]::Min($targetW, [Math]::Round(780 * $dpiScale))
            $minH = [int][Math]::Min($targetH, [Math]::Round(520 * $dpiScale))
            $fForm.MinimumSize = New-Object Drawing.Size($minW, $minH)
            if ($fForm.ClientSize.Width -lt $targetW -or $fForm.ClientSize.Height -lt $targetH) {
                $fForm.ClientSize = New-Object Drawing.Size($targetW, $targetH)
            }
            $left = [Math]::Max($wa.Left, [Math]::Min($fForm.Left, $wa.Right - $fForm.Width))
            $top = [Math]::Max($wa.Top, [Math]::Min($fForm.Top, $wa.Bottom - $fForm.Height))
            $fForm.Location = New-Object Drawing.Point($left, $top)
            $clampFormToMonitor = {
                try {
                    if ($fForm.IsDisposed -or $fForm.WindowState -eq [Windows.Forms.FormWindowState]::Minimized) { return }
                    $mWa = [Windows.Forms.Screen]::FromControl($fForm).WorkingArea
                    $curDpi = $dpiScale
                    try {
                        $gg = $fForm.CreateGraphics()
                        try { $curDpi = [Math]::Max(1.0, [double]$gg.DpiX / 96.0) } finally { $gg.Dispose() }
                    } catch {}
                    $mMinW = [int][Math]::Min(($mWa.Width - 24), [Math]::Round(780 * $curDpi))
                    $mMinH = [int][Math]::Min(($mWa.Height - 24), [Math]::Round(520 * $curDpi))
                    if ($fForm.MinimumSize.Width -gt $mMinW -or $fForm.MinimumSize.Height -gt $mMinH) {
                        $fForm.MinimumSize = New-Object Drawing.Size([Math]::Max(320, $mMinW), [Math]::Max(240, $mMinH))
                    }
                    if ($fForm.Width -gt $mWa.Width -or $fForm.Height -gt $mWa.Height) {
                        $fForm.Size = New-Object Drawing.Size([Math]::Min($fForm.Width, $mWa.Width), [Math]::Min($fForm.Height, $mWa.Height))
                    }
                    $newLeft = [Math]::Max($mWa.Left, [Math]::Min($fForm.Left, $mWa.Right - $fForm.Width))
                    $newTop = [Math]::Max($mWa.Top, [Math]::Min($fForm.Top, $mWa.Bottom - $fForm.Height))
                    if ($newLeft -ne $fForm.Left -or $newTop -ne $fForm.Top) {
                        $fForm.Location = New-Object Drawing.Point($newLeft, $newTop)
                    }
                } catch {}
            }.GetNewClosure()
            $fForm.Add_ResizeEnd($clampFormToMonitor)
            if ($fForm.Tag -is [hashtable]) { $fForm.Tag['ClampMainFormFn'] = $clampFormToMonitor }
            $displayRecovery = {
                & $clampFormToMonitor
                if (!$fState.Connected -or $fState.Stopping -or $fState.SessionLocked -or $fState.PowerSuspended -or
                    ([DateTime]::UtcNow - $fState.LastDisplayRecovery).TotalSeconds -lt 3) { return }
                $fState.LastDisplayRecovery = [DateTime]::UtcNow
                if ($fForm.Tag.ReloadActionShortcuts) { [void](& $fForm.Tag.ReloadActionShortcuts) }
            }.GetNewClosure()
            $fDisplayHandler = [System.EventHandler]{
                param($sender, $e)
                $null = $sender; $null = $e
                try {
                    if ($fForm.IsDisposed -or $fState.Closing) { return }
                    if ($fForm.InvokeRequired) { [void]$fForm.BeginInvoke($displayRecovery) }
                    else { & $displayRecovery }
                } catch {}
            }.GetNewClosure()
            try { [Microsoft.Win32.SystemEvents]::add_DisplaySettingsChanged($fDisplayHandler) } catch {}
            $fForm.Add_FormClosed({
                try { [Microsoft.Win32.SystemEvents]::remove_DisplaySettingsChanged($fDisplayHandler) } catch {}
            }.GetNewClosure())

            $badgeLbl = if ($fDesktopMode -eq 'Live') { 'Desktop Live' } elseif ($fDesktopMode -eq 'Demo') { 'Desktop Demo' } elseif ($fIsLive) { 'Live API' } elseif ($fIsOpenAI) { 'Test OpenAI' } else { 'Tryb Demo' }
            $guardedCalendar = { if ($fState.UnifiedEditor -and -not (& $fState.UnifiedEditor.Leave)) { return }; & $fOpenCalendar }.GetNewClosure()
            $guardedCoach = { if ($fState.UnifiedEditor -and -not (& $fState.UnifiedEditor.Leave)) { return }; & $fOpenCoach }.GetNewClosure()
            $surface = New-FfWpfMainSurface -OnOrderChanged $fState.SetWidgetOrder -OnCalendar $guardedCalendar -OnCoach $guardedCoach -ModeBadgeText $badgeLbl -IsDesktop $fIsDesktop -HasExport ($null -ne $fExport) -StartLabel ([string]$fStart.Text) -ApproveLabel ([string]$fApprove.Text) -OnStart ({
                $fStart.PerformClick()
            }.GetNewClosure()) -OnStop ({
                $fStop.PerformClick()
            }.GetNewClosure()) -OnHint ({
                $fHint.PerformClick()
            }.GetNewClosure()) -OnAdHoc ({
                $hasRoleHelper = $null -ne (Get-Command ConvertTo-NormalizedFirefliesRole -CommandType Function -ErrorAction SilentlyContinue)
                if (Get-Command Show-FfWpfAdHocDialog -CommandType Function -ErrorAction SilentlyContinue) {
                    $dlgRes = Show-FfWpfAdHocDialog -OwnerForm $fForm -InitialInstruction ([string]$fState.LastAdHocInstruction) -InitialRole ([string]$fState.LastAdHocRole)
                    if ($null -ne $dlgRes -and $dlgRes.Accepted) {
                        $instruction = & $fNormalizeAdHoc ([string]$dlgRes.Instruction)
                        $chosenRole = if ($hasRoleHelper) { ConvertTo-NormalizedFirefliesRole ([string]$dlgRes.Role) } else { 'auto' }
                        if ($instruction) {
                            & $fAsk -AdHocInstruction $instruction -AdHocRole $chosenRole
                        } else {
                            $fStatus.Text = 'Wpisz niepustą treść własnego polecenia.'
                        }
                    }
                    return
                }
                $fStatus.Text = 'Moduł dialogu WPF dla własnego polecenia nie został załadowany.'
            }.GetNewClosure()) -OnAutoQuestions ({
                if ($fTechnical) { $fStatus.Text = 'Automaty wyłączone w profilu odbioru P0.'; return $false }
                if ($fState.AutoQuestionsEnabled) {
                    $fState.AutoQuestionsEnabled = $false
                    $fState.AutoQuestionsTimer.Stop()
                    & $fState.AutoScheduleUpdate
                    if ($fState.AutoQuestionsOperation -and $fState.DesktopRequest -ceq $fState.AutoQuestionsOperation) {
                        $fState.CancelRequested = $true
                        [void](& $fSendCommand 'cancel')
                    } else { $fState.AutoQuestionsOperation = '' }
                    $fStatus.Text = 'Automatyczne pytania wyłączone.'
                    return $false
                }
                $message = 'Co ' + $fState.AutoQuestionsMinutes + ' min asystent pobierze fragment Fireflies i wyśle nową treść do OpenAI, aby zaproponować pytania. Mogą zostać naliczone koszty. Włączyć?'
                $confirmedAuto = if ($null -ne $fState.ShowLiveConfirmFn) {
                    & $fState.ShowLiveConfirmFn 'Automatyczne pytania' $message 'Question' 'Włącz' 'Anuluj'
                } else {
                    $false
                }
                if (-not $confirmedAuto) { return $false }
                $fState.AutoQuestionsEnabled = $true
                $fState.AutoQuestionsDueUtc = [DateTime]::UtcNow.AddMinutes($fState.AutoQuestionsMinutes)
                $fState.AutoQuestionsTimer.Start()
                & $fState.AutoScheduleUpdate
                $fStatus.Text = 'Automatyczne pytania włączone.'
                return $true
            }.GetNewClosure()) -OnAutoIntervalChanged ({
                param([int]$minutes)
                if ($minutes -notin @(1,2,5)) { return }
                $fState.AutoQuestionsMinutes = $minutes
                if ($fState.AutoQuestionsEnabled) { $fState.AutoQuestionsDueUtc = [DateTime]::UtcNow.AddMinutes($minutes) }
                & $fState.AutoScheduleUpdate
            }.GetNewClosure()) -OnAutoRoleChanged ({
                param([string]$role)
                $norm = ConvertTo-NormalizedFirefliesRole $role
                $fState.AutoQuestionsRole = $norm
            }.GetNewClosure()) -OnCancel ({
                $fCancel.PerformClick()
            }.GetNewClosure()) -OnSelectCommand ({
                param([int]$idx, [string]$cid)
                $null = $cid
                if ($idx -ge 0 -and $idx -lt $fSel.Items.Count) { $fSel.SelectedIndex = $idx }
            }.GetNewClosure()) -OnCommands ({
                if ($fState.UnifiedEditor) { [void](& $fState.UnifiedEditor.Open) } else { $fCmds.PerformClick() }
            }.GetNewClosure()) -OnApiKey ({
                $fApi.PerformClick()
            }.GetNewClosure()) -OnEmotion ({
                if ($fState.UnifiedEditor) { [void](& $fState.UnifiedEditor.ShowTone) } else { $fEmo.PerformClick() }
            }.GetNewClosure()) -OnKnowledge ({
                if ($fState.UnifiedEditor -and -not (& $fState.UnifiedEditor.Leave)) { return }
                $fKnowledge.PerformClick()
            }.GetNewClosure()) -OnSuggestions ({
                param($action, $seconds, $enabled, $profileArg, $autoCount)
                if ($action -in @('stats','helpful','unhelpful','health-repair','health-export')) {
                    if ($fState.Connected) { [void](& $fSendCommand $action) } else { $fStatus.Text = 'Uruchom sesję Desktop.' }
                    return
                }
                if ($fTechnical) { $fStatus.Text = 'Sugestie są wyłączone w profilu odbioru P0.'; return }
                if ($action -eq 'closing_30') {
                    if (-not $fState.Connected -or $fState.Stopping) { $fStatus.Text = 'Uruchom sesję Desktop, aby ustawić alarm domykania.'; return }
                    [void](& $fSendCommand 'closing-config 30')
                    return
                }
                if ($action -eq 'closing_check') {
                    if (-not $fState.Connected) { $fStatus.Text = 'Uruchom sesję Desktop, aby sprawdzić luki domykania.'; return }
                    [void](& $fSendCommand 'closing-check post')
                    return
                }
                if ($action -eq 'productivity_open') {
                    if (-not $fState.Connected) { $fStatus.Text = 'Uruchom sesję Desktop, aby otworzyć panel produktywności.'; return }
                    if ($fForm.Tag -is [hashtable] -and $fForm.Tag.ContainsKey('OpenProductivityWindow')) {
                        & $fForm.Tag.OpenProductivityWindow
                    } else {
                        $opP = [guid]::NewGuid().ToString('N')
                        $b64P = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{}'))
                        $fState.LastProductivityOpId = $opP
                        [void](& $fSendCommand ('productivity-analyze ' + $opP + ' ' + $b64P))
                    }
                    return
                }
                if (-not $fState.Connected -or $fState.Stopping) { $fStatus.Text = 'Uruchom sesję Desktop, aby włączyć sugestie.'; return }
                if ($action -in @('local','paid','notion')) {
                    if ($fState.AutoToken) { $fStatus.Text = 'Zatrzymaj bieżące sugestie przed zmianą trybu.'; return }
                    if (-not $enabled) { $fStatus.Text = 'Wybierz przynajmniej jedną kategorię.'; return }
                    if ($action -ne 'local') {
                        $info = if ($action -eq 'notion') { ' i fragmenty notatek przypiętego klienta z indeksu Notion' } else { '' }
                        # FF-119: categories set to 'Automatycznie' send without a click; the dialog says so.
                        $consentText = if ([int]$autoCount -gt 0) {
                            "Włączyć sugestie z AI? Kategorie ustawione na 'Automatycznie' ($([int]$autoCount)) wyślą fragment transkrypcji$info do OpenAI od razu, bez kliknięcia, i zużyją budżet API - ale tylko gdy znana osoba wyraźnie zwraca się do Ciebie, nie częściej niż co 90 s i najwyżej 20 razy w sesji; w innych przypadkach pokażą propozycję. Pauza Live (Ctrl+Alt+Shift+P) zatrzymuje wszystko od razu. Pozostałe pokażą małą propozycję 'Przygotować podpowiedź?' i wyślą fragment dopiero po jej kliknięciu."
                        } else {
                            "Włączyć sugestie z AI? Gdy padnie pytanie, w rogu ekranu pojawi się mała propozycja 'Przygotować podpowiedź?'. Dopiero jej kliknięcie wyśle ten fragment transkrypcji$info do OpenAI i zużyje budżet API. Bez kliknięcia nic nie jest wysyłane."
                        }
                        $fState.LastHeartbeatUtc = [DateTime]::UtcNow
                        $fState.InModalDialog = $true
                        try {
                            $choice = [System.Windows.MessageBox]::Show($consentText, 'Sugestie z AI', 'YesNo', 'Question', 'No')
                        } finally {
                            $fState.InModalDialog = $false
                            $fState.LastHeartbeatUtc = [DateTime]::UtcNow
                        }
                        if ($choice -ne 'Yes') { return }
                    }
                    $token = [guid]::NewGuid().ToString('N')
                    $startLine = "auto-start $token $seconds $action $enabled"
                    if ($profileArg -match '^[A-Za-z0-9+/]{4,4094}={0,2}$') { $startLine += ' ' + $profileArg }
                    if (& $fSendCommand $startLine) {
                        $fState.AutoToken = $token
                        $fState.AutoPaused = $false
                    }
                } elseif ($fState.AutoToken) {
                    & $fState.OnAutoControl $action
                }
            }.GetNewClosure()) -OnToggleFast ({
                param([bool]$checked)
                if ($fTechnical) { $fFast.Checked = $false; $fStatus.Text = 'Odbiór P0 wymaga podglądu.'; return }
                if (-not $checked) { $fState.FastModeConsented = $false }
                elseif ($fDesktopMode -eq 'Live') { $fState.FastModeConsented = $true }
                if ($fIsDesktop -and $fFast.Checked -ne $checked) { $fFast.Checked = $checked }
            }.GetNewClosure()) -OnSlice ({
                param([int]$selStart, [int]$selLen)
                if ($null -ne $fPrev) {
                    if ($selLen -gt 0) { $fPrev.Select($selStart, $selLen) }
                    $fSlice.PerformClick()
                }
            }.GetNewClosure()) -OnComparePreview ({
                if (-not $fState.ApprovalId -or -not $fState.DesktopRequest -or $fState.ComparePreviewPending) { return }
                $fState.CompareWatch = [Diagnostics.Stopwatch]::StartNew()
                $fState.ComparePreviewPending = $true
                if (& $fSendCommand ('compare-preview ' + $fState.DesktopRequest + ' ' + $fState.ApprovalId)) {
                    $fStatus.Text = 'Sprawdzam aktualne źródło fragmentu...'
                } else {
                    $fState.ComparePreviewPending = $false
                    $fStatus.Text = 'Nie udało się sprawdzić źródła fragmentu.'
                }
            }.GetNewClosure()) -OnRestoreSlice ({
                $fRestore.PerformClick()
            }.GetNewClosure()) -OnApprove ({
                $fApprove.PerformClick()
            }.GetNewClosure()) -OnExport ({
                if ($null -ne $fExport) { $fExport.PerformClick() }
            }.GetNewClosure()) -OnMinimizeToTray ({
                if ($null -ne $fState.HideToTrayFn) { & $fState.HideToTrayFn }
            }.GetNewClosure()) -OnDiagAction ({
                param([string]$aid)
                if ($null -ne $fState.InvokeFixFn -and $aid) { & $fState.InvokeFixFn $aid }
            }.GetNewClosure()) -OnClipboardAssist ({
                if ($fForm.Tag -and $fForm.Tag.ContainsKey('TriggerClipboardAssist')) { & $fForm.Tag.TriggerClipboardAssist }
            }.GetNewClosure()) -OnClipboardChooser ({
                if ($fForm.Tag -and $fForm.Tag.ContainsKey('OpenClipboardChooser')) { & $fForm.Tag.OpenClipboardChooser }
            }.GetNewClosure()) -OnWrapUp ({
                if ($fForm.Tag -and $fForm.Tag.ContainsKey('RequestWrapUp')) { & $fForm.Tag.RequestWrapUp }
            }.GetNewClosure()) -OnToggleMemory ({
                param([bool]$enabled)
                if ($fState.Connected -and -not $fState.Stopping -and $fIsDesktop) {
                    if (-not $enabled) {
                        $fState.AutoMemoryEnabled = $false
                        if ($fState.AutoMemoryTimer) { $fState.AutoMemoryTimer.Stop() }
                    }
                    [void](& $fSendCommand ('memory-toggle ' + $(if ($enabled) { 'on' } else { 'off' })))
                    $fStatus.Text = if ($enabled) { 'Pamięć bieżącego spotkania (RAM) włączona.' } else { 'Pamięć bieżącego spotkania wstrzymana.' }
                }
            }.GetNewClosure()) -OnToggleAutoMemory ({
                param([bool]$enabled)
                if (-not $fIsDesktop -or -not $fState.Connected -or $fState.Stopping) { return }
                $fState.AutoMemoryEnabled = [bool]$enabled
                if ($enabled) {
                    if ($fState.AutoMemoryTimer) { $fState.AutoMemoryTimer.Start() }
                    $fStatus.Text = 'Auto bufor (0 API) włączony — co 2 min lokalny odczyt wyłącznie do pamięci RAM.'
                } else {
                    if ($fState.AutoMemoryTimer) { $fState.AutoMemoryTimer.Stop() }
                    $fStatus.Text = 'Auto bufor pamięci spotkania wyłączony.'
                }
            }.GetNewClosure()) -OnViewMemory ({
                if ($fForm.Tag -and $fForm.Tag.ContainsKey('OpenMemoryTimeline')) { [void](& $fForm.Tag.OpenMemoryTimeline) }
            }.GetNewClosure()) -OnProductivity ({
                if (-not $fState.Connected) {
                    if ($fState.UnifiedEditor -and -not (& $fState.UnifiedEditor.Leave)) { return }
                    $fStatus.Text = 'Najpierw uruchom sesję, aby otworzyć panel produktywności.'
                    return
                }
                if ($fForm.Tag -is [hashtable] -and $fForm.Tag.ContainsKey('OpenProductivityWindow')) {
                    & $fForm.Tag.OpenProductivityWindow
                }
            }.GetNewClosure()) -OnSettings ({
                if ($fState.UnifiedEditor) { [void](& $fState.UnifiedEditor.ShowSettings) }
            }.GetNewClosure()) -OnResetMemory ({
                if ($fState.Connected -and -not $fState.Stopping -and $fIsDesktop) {
                    [void](& $fSendCommand 'memory-reset')
                    $fStatus.Text = 'Wyczyszczono pamięć bieżącego spotkania (RAM).'
                }
            }.GetNewClosure())

            $eh = New-Object System.Windows.Forms.Integration.ElementHost
            $eh.Name = 'FfWpfMainElementHost'
            $eh.Dock = [Windows.Forms.DockStyle]::Fill
            $eh.BackColor = [Drawing.Color]::FromArgb(247, 247, 250)
            $eh.Child = $surface.Root
            # The legacy form is dark; while controls move below, the bare form would flash dark.
            $fForm.BackColor = [Drawing.Color]::FromArgb(247, 247, 250)
            $legacyHost = New-Object Windows.Forms.Panel
            $legacyHost.Name = 'FfLegacyControlHost'
            $legacyHost.Location = New-Object Drawing.Point(0, 0)
            $legacyHost.Size = New-Object Drawing.Size(0, 0)
            $legacyHost.TabStop = $false
            # Avoid repeated layout of the visible form as each legacy control moves.
            $fForm.SuspendLayout()
            try {
                $legacyHost.SuspendLayout()
                try {
                    foreach ($legacyCtrl in @($fForm.Controls | Where-Object { $_ -ne $eh -and $_.Name -cne 'SyntheticTypingTarget' })) {
                        $fForm.Controls.Remove($legacyCtrl)
                        $legacyCtrl.TabStop = $false
                        $legacyHost.Controls.Add($legacyCtrl)
                    }
                    $fForm.Controls.Add($legacyHost)
                    $legacyHost.SendToBack()
                    $fForm.Controls.Add($eh)
                    $eh.BringToFront()
                } finally {
                    $legacyHost.ResumeLayout($true)
                }
            } finally {
                $fForm.ResumeLayout($true)
            }

            . (Join-Path $Root 'scripts\UnifiedEditorView.ps1')
            $askEditorLeave = {
                $fState.LastHeartbeatUtc = [DateTime]::UtcNow
                $fState.InModalDialog = $true
                try {
                    $answer = [Windows.Forms.MessageBox]::Show($fForm, 'Masz niezapisane zmiany. Zapisac przed opuszczeniem widoku?', 'FF Assistant', [Windows.Forms.MessageBoxButtons]::YesNoCancel, [Windows.Forms.MessageBoxIcon]::Question)
                } finally {
                    $fState.InModalDialog = $false
                    $fState.LastHeartbeatUtc = [DateTime]::UtcNow
                }
                if ($answer -eq [Windows.Forms.DialogResult]::Yes) { return 'Save' }
                if ($answer -eq [Windows.Forms.DialogResult]::No) { return 'Discard' }
                return 'Cancel'
            }.GetNewClosure()
            $editorError = { param($message) $fStatus.Text = 'Edytor: ' + $message }.GetNewClosure()
            $calendarFactory = { if (!(Test-Path 'Function:\New-FfEmbeddedCalendar')) { . (Join-Path $fRoot 'scripts\EmbeddedCalendar.ps1') }; [void](Import-FfNotionKnowledgeModule); New-FfEmbeddedCalendar -Root $fRoot -Offline ($fDesktopMode -ne 'Live') -OnOpenUrl $fOpenSafeNotionUrl -OnError $editorError }.GetNewClosure()
            $fState.UnifiedEditor = New-FfUnifiedEditorView -CalendarFactory $calendarFactory -CalendarFallback $fOpenExternalCalendar -CoachFallback $fOpenExternalCoach -OnSettingsOpenAiKey ({ $fApi.PerformClick() }.GetNewClosure()) -OnSettingsFirefliesKey $fOpenFirefliesKey -OnSettingsBudget $fOpenBudget -Surface $surface -Root $fRoot -ConfigPath $commandsConfigPath -AskOnLeave $askEditorLeave -OwnerForm $fForm -OnError $editorError -OnApply $fApplyUpdatedCommands -OnTone ({ $fEmo.PerformClick() }.GetNewClosure())
            $fForm.Tag.UnifiedEditor = $fState.UnifiedEditor
            $fForm.Add_FormClosing({ if (-not $fState.ShutdownRequested -and $fState.UnifiedEditor -and -not (& $fState.UnifiedEditor.Leave)) { $_.Cancel = $true } }.GetNewClosure())
            $fState.WpfMainSurface = $surface
            $fState.WpfElementHost = $eh
            $fForm.Tag.WpfMainHost = $surface

            $syncWpfCommands = {
                if ($fForm.IsDisposed -or $fState.Closing) { return }
                $actId = if ($fSel.SelectedIndex -ge 0 -and $fSel.SelectedIndex -lt $fState.CommandDefs.Count) { [string]$fState.CommandDefs[$fSel.SelectedIndex].Id } elseif ($fState.CommandDefs.Count -gt 0) { [string]$fState.CommandDefs[0].Id } else { '' }
                & $surface.SetCommands $fState.CommandDefs $actId
            }.GetNewClosure()

            $syncWpfMain = {
                $fState.WpfSyncQueued = $false
                if ($fForm.IsDisposed -or $fState.Closing) { return }
                $ks = $null
                try { $ks = & $fGetKey } catch {}
                $hasKey = ($null -ne $ks -and [bool]$ks.HasKey)
                $maskedKey = if ($null -ne $ks -and $ks.PSObject.Properties['Masked']) { [string]$ks.Masked } else { '' }
                $prevTxt = if ($null -ne $fPrev) { [string]$fPrev.Text } else { '' }
                $diagState = if ($null -ne $fState.GetDiagnosticsFn) { & $fState.GetDiagnosticsFn $ks } else { $null }
                & $surface.SyncState ([bool]$fState.Connected) ([bool]$fStart.Enabled) ([bool]$fStop.Enabled) ([bool]$fHint.Enabled) ([bool]$fCancel.Enabled) ([bool]$fFast.Checked) ([bool]$fApprove.Enabled) ([bool]$fSlice.Enabled) ([bool]$fRestore.Enabled) ([string]$fStatus.Text) $prevTxt $hasKey $maskedKey $diagState ([string]$fState.ActiveFixActionId) ([string]$fState.ActiveFixActionLabel)
                if ($null -ne $surface.SetMemoryStats) {
                    if (-not $fState.Connected) {
                        & $surface.SetMemoryStats $null
                    } elseif ($null -ne $fState.LastMemoryStats) {
                        & $surface.SetMemoryStats $fState.LastMemoryStats
                    }
                }
                if ($null -ne $fState.SyncTrayFn) { & $fState.SyncTrayFn }
            }.GetNewClosure()

            $wpfSyncAction = [Action]{
                if (-not $fState.WpfSyncQueued) { return }
                $fState.WpfSyncQueued = $false
                & $syncWpfMain
            }.GetNewClosure()
            $scheduleWpfMain = {
                if ($fState.WpfSyncQueued -or $fForm.IsDisposed -or $fState.Closing) { return }
                $fState.WpfSyncQueued = $true
                try {
                    if ($fForm.IsHandleCreated) {
                        [void]$fForm.BeginInvoke($wpfSyncAction)
                    } else {
                        $fState.WpfSyncQueued = $false
                        & $syncWpfMain
                    }
                } catch {
                    $fState.WpfSyncQueued = $false
                }
            }.GetNewClosure()

            $fState.SyncWpfCommandsFn = $syncWpfCommands
            $fState.SyncWpfMainFn = $syncWpfMain

            $fStatus.Add_TextChanged($scheduleWpfMain)
            $fStart.Add_EnabledChanged($scheduleWpfMain)
            $fStop.Add_EnabledChanged($scheduleWpfMain)
            $fHint.Add_EnabledChanged($scheduleWpfMain)
            $fCancel.Add_EnabledChanged($scheduleWpfMain)
            $fApprove.Add_EnabledChanged($scheduleWpfMain)
            $fSlice.Add_EnabledChanged($scheduleWpfMain)
            $fRestore.Add_EnabledChanged($scheduleWpfMain)
            $fFast.Add_CheckedChanged($scheduleWpfMain)
            $fSel.Add_SelectedIndexChanged($syncWpfCommands)
            if ($null -ne $fPrev) { $fPrev.Add_TextChanged($scheduleWpfMain) }

            & $syncWpfCommands
            & $syncWpfMain
            & $fState.AutoScheduleUpdate
        } catch {
            $fForm.Tag.WpfMountError = [string]$_.Exception.Message
        }
    }.GetNewClosure()

    if ($Form.Visible) { & $mountWpfMainHost }
    else {
        $state | Add-Member -NotePropertyName MountWpfMainFn -NotePropertyValue $mountWpfMainHost -Force
        # The window is shown before the WPF surface mounts (first UI tick plus XAML load), so the
        # legacy WinForms controls used to flash first. A plain panel in the surface background colour
        # covers them until then: the mount moves it into the hidden legacy host with the other controls.
        # If nothing mounts (compact width, synthetic typing target, error) it is removed after the attempt.
        $startupCover = New-Object Windows.Forms.Panel
        $startupCover.Name = 'FfStartupCover'
        # Absolute bounds, not Dock = Fill: a Fill panel would leave room for the legacy Top/Bottom bars.
        $startupCover.Location = New-Object Drawing.Point(0, 0)
        $startupCover.Size = $Form.ClientSize
        $Form.Add_ClientSizeChanged({
            if (-not $startupCover.IsDisposed -and $startupCover.Parent -eq $Form) { $startupCover.Size = $Form.ClientSize }
        }.GetNewClosure())
        $startupCover.BackColor = [Drawing.Color]::FromArgb(247, 247, 250)
        $startupCover.TabStop = $false
        $opening = New-Object Windows.Forms.Label
        $opening.Dock = 'Fill'
        $opening.TextAlign = 'MiddleCenter'
        $opening.ForeColor = [Drawing.Color]::FromArgb(86,55,171)
        $opening.Text = 'FF Assistant   ·   Przygotowuję widok spotkania…'
        $startupCover.Controls.Add($opening)
        $Form.Controls.Add($startupCover)
        $startupCover.BringToFront()
        $removeCover = {
            if ($startupCover.IsDisposed) { return }
            if ($null -ne $startupCover.Parent -and $startupCover.Parent -eq $Form) { $Form.Controls.Remove($startupCover) }
            $startupCover.Dispose()
            if ($null -eq $state.UiRevealedMs) {
                $state.UiRevealedMs = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.StartupT0Ms)
                & $state.SaveBootTimes
            }
        }.GetNewClosure()
        $state | Add-Member -NotePropertyName RemoveStartupCoverFn -NotePropertyValue $removeCover -Force
        $Form.Add_Shown({
            $rt = New-Object Windows.Forms.Timer
            $rt.Interval = 3000
            $rt.Tag = $state
            $rt.Add_Tick({ param($s, $e) $null = $e; try { $s.Stop(); $s.Dispose() } catch {}; if ($s.Tag.RemoveStartupCoverFn) { & $s.Tag.RemoveStartupCoverFn } })
            $rt.Start()
        }.GetNewClosure())
        $Form.Add_Shown({
            $mt = New-Object Windows.Forms.Timer
            $mt.Interval = 16
            $mt.Tag = @{ Form = $Form; State = $state }
            $mt.Add_Tick({
                param($s, $e)
                $null = $e
                $ctx = $s.Tag
                try { $s.Stop(); $s.Dispose() } catch {}
                try {
                    if ($null -ne $ctx -and -not $ctx.Form.IsDisposed -and -not $ctx.State.Closing -and -not $ctx.State.ShutdownRequested -and $null -ne $ctx.State.MountWpfMainFn) {
                        if ($null -ne $ctx.State.BootStages) {
                            $ctx.State.BootStages.mount_ms = [Math]::Max(0, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $ctx.State.StartupT0Ms)
                        }
                        & $ctx.State.MountWpfMainFn
                    }
                } finally {
                    # The mount moved the cover into the hidden legacy host; drop it in every case.
                    if ($null -ne $ctx -and $null -ne $ctx.State.RemoveStartupCoverFn) { & $ctx.State.RemoveStartupCoverFn }
                }
            })
            $mt.Start()
        }.GetNewClosure())
    }

    $sessionSwitchHandler = [Microsoft.Win32.SessionSwitchEventHandler]{
        param($sender, $e)
        $null = $sender
        if ($null -eq $e -or $Form.IsDisposed -or $state.Closing) { return }
        if ($e.Reason -eq [Microsoft.Win32.SessionSwitchReason]::SessionLock) {
            try {
                if ($Form.InvokeRequired) { [void]$Form.BeginInvoke($handleSessionLock) }
                else { & $handleSessionLock }
            } catch {}
        } elseif ($e.Reason -eq [Microsoft.Win32.SessionSwitchReason]::SessionUnlock) {
            try {
                if ($Form.InvokeRequired) { [void]$Form.BeginInvoke($handleSessionUnlock) }
                else { & $handleSessionUnlock }
            } catch {}
        }
    }.GetNewClosure()
    try { [Microsoft.Win32.SystemEvents]::add_SessionSwitch($sessionSwitchHandler) } catch {}

    $handlePowerSuspend = {
        $state.PowerSuspended = $true
        & $handleSessionLock
        $Status.Text = 'Uspienie Windows — wyczyszczono tymczasowe dane i wstrzymano Live.'
    }.GetNewClosure()
    $handlePowerResume = {
        $state.LastHeartbeatUtc = [DateTime]::UtcNow
        if (-not $state.SessionLocked) {
            & $handleSessionUnlock
        } else {
            $state.PowerSuspended = $false
        }
    }.GetNewClosure()
    $powerModeHandler = [Microsoft.Win32.PowerModeChangedEventHandler]{
        param($sender, $e)
        $null = $sender
        if ($null -eq $e -or $Form.IsDisposed -or $state.Closing) { return }
        if ($e.Mode -eq [Microsoft.Win32.PowerModes]::Suspend) {
            try {
                if ($Form.InvokeRequired) { [void]$Form.BeginInvoke($handlePowerSuspend) }
                else { & $handlePowerSuspend }
            } catch {}
        } elseif ($e.Mode -eq [Microsoft.Win32.PowerModes]::Resume) {
            try {
                if ($Form.InvokeRequired) { [void]$Form.BeginInvoke($handlePowerResume) }
                else { & $handlePowerResume }
            } catch {}
        }
    }.GetNewClosure()
    try { [Microsoft.Win32.SystemEvents]::add_PowerModeChanged($powerModeHandler) } catch {}

    $Form.Add_FormClosed({
        if (Get-Command Clear-FfCoachPendingHandoff -CommandType Function -ErrorAction SilentlyContinue) {
            try { [void](Clear-FfCoachPendingHandoff) } catch {}
        }
        if (Get-Command Invoke-FfPendingAudioDuckCleanup -CommandType Function -ErrorAction SilentlyContinue) {
            try { [void](Invoke-FfPendingAudioDuckCleanup -Root $Root) } catch {}
        }
        if ($state.UnifiedEditor) { & $state.UnifiedEditor.Dispose }
        $state.Closing = $true
        $historyRetentionTimer.Stop()
        $historyRetentionTimer.Dispose()
        $autoQuestionsTimer.Stop()
        $autoQuestionsTimer.Dispose()
        $state.AutoQuestionsTimer = $null
        $autoMemoryTimer.Stop()
        $autoMemoryTimer.Dispose()
        $state.AutoMemoryTimer = $null
        try { [Microsoft.Win32.SystemEvents]::remove_SessionSwitch($sessionSwitchHandler) } catch {}
        try { [Microsoft.Win32.SystemEvents]::remove_PowerModeChanged($powerModeHandler) } catch {}
        $poll.Stop()
        $hotkey.Unregister()
        if ($null -ne $state.MouseHook) { $state.MouseHook.Uninstall() }
        [Windows.Forms.Application]::RemoveMessageFilter($hotkey)
        $hotkey.Dispose()
        if ($null -ne $state.MouseHook) {
            try { $state.MouseHook.Dispose() } catch {}
            $state.MouseHook = $null
        }
        if ($state.EmotionForm -and -not $state.EmotionForm.IsDisposed) { & $state.EmotionForm.Close; $state.EmotionForm = $null }
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        if ($state.WrapUpForm -and -not $state.WrapUpForm.IsDisposed) { & $state.WrapUpForm.Close; $state.WrapUpForm = $null }
        if ($state.ProductivityForm -and -not $state.ProductivityForm.IsDisposed) { & $state.ProductivityForm.Close; $state.ProductivityForm = $null }
        if ($state.MemoryTimelineForm -and -not $state.MemoryTimelineForm.IsDisposed) { & $state.MemoryTimelineForm.Close; $state.MemoryTimelineForm = $null }
        $state.LastWrapUpData = $null
        $state.LastMemoryStats = $null
        $state.LastMemoryLines = @()
        & $closeDeltaReview
        $state.LastCommittedDeltaState = $null
        $state.PendingApprovedDelta = $null
        $state.AutoMemoryEnabled = $false
        $state.LastExternalWindowTitle = ''
        $state.ActiveMeetingWindowTitle = ''
        $state.ActiveMeetingWindowUtc = [DateTime]::MinValue
        $state.PendingWriteSchemaOpId = ''
        $state.PendingWriteSchema = $null
        if ($state.AutoMemoryTimer) { $state.AutoMemoryTimer.Stop() }
        if ($state.WpfMainSurface -and $null -ne $state.WpfMainSurface.SetMemoryStats) { & $state.WpfMainSurface.SetMemoryStats $null }
        & $terminate 'okno zamknięte'
        if ($state.WpfElementHost -and -not $state.WpfElementHost.IsDisposed) { try { $state.WpfElementHost.Dispose() } catch {}; $state.WpfElementHost = $null }
        $poll.Dispose()
        & $wpfNotice.Close
        if ($state.OfferPill) { & $state.OfferPill.Close; $state.OfferPill = $null }
        $popup.Close()
        $popup.Dispose()
        if ($state.TrayIcon) {
            try { $state.TrayIcon.Visible = $false; $state.TrayIcon.Dispose() } catch {}
            $state.TrayIcon = $null
        }
        if ($state.TrayMenu) {
            try { $state.TrayMenu.Dispose() } catch {}
            $state.TrayMenu = $null
        }
        if ($state.TrayOwnedIcon) {
            try { $state.TrayOwnedIcon.Dispose() } catch {}
            $state.TrayOwnedIcon = $null
        }
        if ($state.FirefliesFixTimer) {
            try { $state.FirefliesFixTimer.Stop(); $state.FirefliesFixTimer.Dispose() } catch {}
            $state.FirefliesFixTimer = $null
        }
        if ($state.CommandsEditorTimer) {
            try { $state.CommandsEditorTimer.Stop(); $state.CommandsEditorTimer.Dispose() } catch {}
            $state.CommandsEditorTimer = $null
        }
        if ($state.CommandsEditorProcess) {
            try { $state.CommandsEditorProcess.Dispose() } catch {}
            $state.CommandsEditorProcess = $null
        }
        if ($state.ClipboardAssistTimer) {
            try { $state.ClipboardAssistTimer.Stop(); $state.ClipboardAssistTimer.Dispose() } catch {}
            $state.ClipboardAssistTimer = $null
        }
        if ($state.FirefliesFixProcess) {
            try { if (-not $state.FirefliesFixProcess.HasExited) { $state.FirefliesFixProcess.Kill() } } catch {}
            try { $state.FirefliesFixProcess.Dispose() } catch {}
            $state.FirefliesFixProcess = $null
        }
        if ($state.ActivateEvent) { $state.ActivateEvent.Dispose(); $state.ActivateEvent = $null }
        if ($state.ShutdownEvent) {
            try { $state.ShutdownEvent.Dispose() } catch {}
            $state.ShutdownEvent = $null
        }
    }.GetNewClosure())
    if ($isDesktop -and $DesktopMode -eq 'Live') {
        try {
            if (($ExecutionContext.SessionState.PSVariable.GetValue('global:FfActivateName'))) {
                try { $state.ActivateEvent = [Threading.EventWaitHandle]::new($false,[Threading.EventResetMode]::AutoReset,($ExecutionContext.SessionState.PSVariable.GetValue('global:FfActivateName'))) } catch {}
            }
            $state.ShutdownEvent = [System.Threading.EventWaitHandle]::new($false, [System.Threading.EventResetMode]::ManualReset, 'Local\FfAssistant-P0-Shutdown')
            [void]$state.ShutdownEvent.Reset()
        } catch {
            $state.ShutdownEvent = $null
        }
    }
    # Worker start is triggered inside the first Shown handler above to run concurrently with WPF mount.
    $poll.Start()
}
