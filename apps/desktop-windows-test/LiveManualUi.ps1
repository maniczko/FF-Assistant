#requires -Version 5.1
<#
FF-102/108 Windows TEST integration: one explicit, bounded manual Live session.
Default = synthetic demo; real Fireflies/OpenAI requires -AllowLive on the launcher,
three environment secrets, and a fresh YES confirmation before each session.
No automatic capture on startup, no clipboard reads, no microphone, no audio.
The legacy/v4-recovered-candidate source tree is never changed by this module.
#>

. (Join-Path $PSScriptRoot 'Commands.ps1')
. (Join-Path $PSScriptRoot 'WpfNotification.ps1')
$apiSecretStoreScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\ApiSecretStore.ps1'
if (Test-Path -LiteralPath $apiSecretStoreScript -PathType Leaf) { . $apiSecretStoreScript }
$notionWindowScript = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\NotionKnowledgeWindow.ps1'
if (Test-Path -LiteralPath $notionWindowScript -PathType Leaf) { . $notionWindowScript }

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
        [System.Collections.Generic.List[object]]$LatencySamples
    )
    $worker = Join-Path $Root 'integration\live-manual.mjs'
    $isLive = [bool]$AllowLive
    $isOpenAITest = [bool]$OpenAITest
    $isDesktop = [bool]$DesktopMode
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
        FullForm = $null
        LastAnswer = ''
        LastMarkdown = ''
        LastSourceLabel = ''
        LastClipboardSeq = [uint32]0
        FullCapturedPreview = ''
        PreviewSlice = $null
        LastHintJobId = ''
        LastCommandId = ''
        LastCommandTitle = ''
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
        FastModeConsented = ($DesktopMode -eq 'Live' -and $env:FF_FAST_MODE_CONSENT -eq '1')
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
        LastSearchOpId = ''
        PendingPreviewNotion = $null
        WpfMainSurface = $null
        WpfElementHost = $null
        SyncWpfMainFn = $null
        SyncWpfCommandsFn = $null
        CommandDefs = @()
        OnCopyBridge = $null
        OnFullBridge = $null
        OnRefreshBridge = $null
        AutoQuestionsEnabled = $false
        AutoQuestionsOperation = ''
        AutoQuestionsTimer = $null
        AutoQuestionsMinutes = 2
        AutoQuestionsDueUtc = [DateTime]::MinValue
        AutoScheduleUpdate = $null
        OnSwitchBridge = $null
        CachedKeyStatus = $null
        WpfSyncQueued = $false
        LastBusyNoticeKey = ''
        DrainingStdout = $false
        StdoutWakeupHandler = $null
        DrainStdoutFn = $null
        StreamText = ''
        StreamSeq = 0
        StreamTitle = ''
        StreamSource = ''
        StreamTruncated = $false
    }

    $commandsConfigPath = if ($isDesktop) {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'commands.json'
    } else {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-Preview') 'commands.json'
    }
    $notionConfigPath = if ($env:FF_NOTION_CONFIG_FILE) {
        [string]$env:FF_NOTION_CONFIG_FILE
    } else {
        Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'notion-sources.json'
    }
    $loadCommandDefs = {
        try {
            $loaded = @(Read-FirefliesCommands $commandsConfigPath | Where-Object { $_.Enabled })
            if ($loaded.Count -gt 0) { $state.CommandDefs = $loaded; return }
        } catch {}
        $state.CommandDefs = @(Get-DefaultFirefliesCommands)
    }.GetNewClosure()
    & $loadCommandDefs

    # Native WM_HOTKEY (Ctrl+Alt+7 default + per-command hotkeys from commands.json).
    # Hotkey registration is explicit and scoped to a running connected session;
    # unregistered on Stop/exit. Logitech Options+ may send these combinations.
    if (-not ('FfLiveHotkeyFilter' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public static class FfLatencyExport {
    public static System.Threading.Tasks.Task Save(string path, string json) {
        return System.Threading.Tasks.Task.Run(() =>
            System.IO.File.WriteAllText(path, json, new System.Text.UTF8Encoding(false)));
    }
}
public sealed class FfLiveHotkeyFilter : IMessageFilter, IDisposable {
    const int WM_HOTKEY = 0x0312;
    const uint MOD_ALT = 0x0001, MOD_CONTROL = 0x0002, MOD_NOREPEAT = 0x4000;
    const int HOTKEY_ID = 0x4ff7;
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    private readonly IntPtr hwnd;
    private bool registered;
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
    public void Dispose() { Unregister(); }
}
public sealed class FfLiveHintPopup : Form {
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l,int t,int r,int b,int w,int h);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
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
    $chkFastMode.Checked = ($DesktopMode -eq 'Live')
    $chkFastMode.Visible = $isDesktop
    if ($isDesktop) { $Form.Controls.Add($chkFastMode) }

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
        if (-not (Get-Command Test-FfSafeNotionUrl -CommandType Function -ErrorAction SilentlyContinue)) { return }
        if (Test-FfSafeNotionUrl -Url $url) {
            try { Start-Process -FilePath $url } catch {}
        }
    }.GetNewClosure()

    $wpfNotice = New-FfWpfNotification -Desktop:$isDesktop -AutoHideSeconds 14 -OnCopy ({
        if ($state.OnCopyBridge) { & $state.OnCopyBridge }
    }.GetNewClosure()) -OnFullResult ({
        if ($state.OnFullBridge) { & $state.OnFullBridge }
    }.GetNewClosure()) -OnFreshCapture ({
        if ($state.OnRefreshBridge) { & $state.OnRefreshBridge }
    }.GetNewClosure()) -OnSwitchCommand ({
        param([string]$cid)
        if ($state.OnSwitchBridge) { & $state.OnSwitchBridge $cid }
    }.GetNewClosure()) -OnOpenNotionUrl ({
        param([string]$u)
        & $openSafeNotionUrl $u
    }.GetNewClosure())
    & $wpfNotice.SetCommands $state.CommandDefs ([string]$state.CommandDefs[0].Id) $false
    $Form.Tag = @{ WpfNotification = $wpfNotice; ConfigPath = $commandsConfigPath }

    $resetStream = {
        $state.StreamText = ''
        $state.StreamSeq = 0
        $state.StreamTitle = ''
        $state.StreamSource = ''
        $state.StreamTruncated = $false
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
            [object[]]$NotionConflicts = @()
        )
        $header.Text = $Title
        $resultLabel.Text = $Body
        $sourceLabel.Text = $Source
        $copy.Enabled = $CanCopy
        $full.Enabled = ($CanCopy -or $CanFull)
        & $wpfNotice.SetState $Title $Body $Source $CanCopy $Copied $Busy $ActiveCommandId $AllowSwitch $CanFull $NotionSources $NotionConflicts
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

    if ($Form.Visible) { & $applyResponsiveLayout; & $wpfNotice.Prepare }
    else { $Form.Add_Shown({ & $applyResponsiveLayout; & $wpfNotice.Prepare }.GetNewClosure()) }

    # Friendly, non-sensitive Polish labels; raw internal error codes stay in logs only.
    $errorMessages = @{
        busy = 'Podpowiedź jest już przygotowywana.'
        cooldown = 'Odczekaj chwilę przed następną podpowiedzią.'
        quota_exceeded = 'Wykorzystano limit podpowiedzi w tej sesji.'
        empty_context = 'Brak tekstu spotkania do analizy.'
        not_ready = 'Połączenie nie jest jeszcze gotowe.'
        stale_context = 'Transkrypcja się zmieniła. Spróbuj ponownie.'
        cancelled = 'Podpowiedź została anulowana.'
        ai_unavailable = 'Usługa AI nie odpowiada. Spróbuj ponownie.'
        ai_unauthorized = 'OpenAI odrzuciło dostęp. Sprawdź klucz i uprawnienia projektu.'
        ai_rate_limited = 'Przekroczono limit zapytań OpenAI (429). Odczekaj chwilę i spróbuj ponownie.'
        ai_timeout = 'OpenAI nie odpowiedziało w limicie czasu. Spróbuj ponownie.'
        ai_disabled = 'Analiza AI jest wyłączona w tej sesji.'
        budget_unavailable = 'Lokalny licznik kosztów jest niedostępny. Żądanie wstrzymane.'
        budget_rate_limit = 'Osiągnięto limit zapytań. Spróbuj później.'
        budget_cost_limit = 'Osiągnięto limit kosztów spotkania lub dnia.'
        budget_input_too_large = 'Fragment jest za długi dla bezpiecznej rezerwacji kosztu.'
        pricing_unavailable = 'Brak aktualnego cennika modelu. Analiza wstrzymana.'
        emotion_opt_in_required = 'Analiza tonu wymaga jawnej zgody opt-in.'
        emotion_invalid_input = 'Fragment jest pusty lub zbyt długi do analizy tonu.'
        emotion_invalid_response = 'Nie udało się zweryfikować odpowiedzi analizy tonu.'
        emotion_diagnostic_rejected = 'Odrzucono wynik naruszający regułę braku diagnoz psychologicznych.'
        notion_unauthorized = 'Notion odrzuciło dostęp (401/403). Wykluczono nieaktualne dane; sprawdź token i uprawnienia strony.'
        notion_unavailable = 'Nie udało się połączyć z Notion.'
        notion_token_required = 'Brak tokena Notion. Otwórz Wiedza (Notion) i zapisz token integracji w DPAPI.'
        notion_no_sources = 'Brak dozwolonych źródeł na allowliście Notion. Dodaj stronę lub bazę w Wiedza (Notion).'
        notion_ambiguous_client = 'Niejednoznaczny klient w Notion — wybierz właściwego klienta w oknie Wiedza (Notion).'
        stale_notion_index = 'Indeks Notion zmienił się lub utracił ważność podczas zapytania. Spróbuj ponownie.'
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
    $poll = New-Object Windows.Forms.Timer
    $poll.Interval = 100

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
                click_to_busy_card_ms = $null
                click_to_capture_ms = $null; capture_ms = $null; restore_ms = $null
                worker_spawn_ms = $null; observe_ms = $null; expand_ms = $null
                tab_switch_ms = $null; read_ms = $null; settle_ms = $null
                obs_count = $null; reader = $null
                worker_to_snapshot_ms = $null; snapshot_ms = $null
                budget_reserve_ms = $null; generation_ms = $null; ttft_ms = $null; budget_settle_ms = $null
                worker_ms = $null; bridge_ms = $null
                clipboard_ms = $null; present_ms = $null
                click_to_first_token_ms = $null; click_to_widget_ms = $null
                click_to_terminal_ms = [Math]::Round($watch.Elapsed.TotalMilliseconds, 3)
                capture_diag = $null
                ai_diag = $null
            }
            foreach ($key in @('capture_ms','restore_ms','worker_spawn_ms','observe_ms','expand_ms','tab_switch_ms','read_ms','settle_ms','obs_count','context_ms','worker_to_snapshot_ms','snapshot_ms','budget_reserve_ms','generation_ms','ttft_ms','budget_settle_ms','worker_ms','api_attempts','input_tokens','output_tokens','reasoning_tokens')) {
                if ($null -eq $timing) { break }
                $value = $timing.$key
                if (($value -is [double] -or $value -is [decimal] -or $value -is [int] -or $value -is [long]) -and
                    $value -ge 0 -and $value -le 120000) { $row[$key] = [Math]::Round([double]$value, 3) }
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
            if ($null -ne $row.capture_ms) { $row.click_to_capture_ms = 0 }
            if ($null -ne $meta) {
                if ($null -ne $meta.busy_ms) { $row.click_to_busy_card_ms = [Math]::Round([double]$meta.busy_ms, 3) }
                if ($null -ne $meta.clipboard_ms) { $row.clipboard_ms = [Math]::Round([double]$meta.clipboard_ms, 3) }
                if ($null -ne $meta.first_token_ms) { $row.click_to_first_token_ms = [Math]::Round([double]$meta.first_token_ms, 3) }
            }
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
                $dialog.FileName = 'FF-041-pomiary.json'
                if ($dialog.ShowDialog($Form) -ne 'OK') { return }
                $json = ConvertTo-Json -InputObject ($LatencySamples.ToArray()) -Depth 3
                $state.ExportTask = [FfLatencyExport]::Save($dialog.FileName, $json)
            } catch { $Status.Text = 'Nie udało się zapisać pomiarów.' }
            finally { $dialog.Dispose() }
        }.GetNewClosure())
    }

    $terminate = {
        param([string]$why = 'stopped')
        $state.AutoQuestionsEnabled = $false
        $state.AutoQuestionsOperation = ''
        if ($state.AutoQuestionsTimer) { $state.AutoQuestionsTimer.Stop() }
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
        if ($null -ne $state.Process) {
            $p = $state.Process
            $state.Process = $null
            try { if (-not $p.HasExited) { $p.Kill() } } catch {}
            try { $p.Dispose() } catch {}
        }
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
        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        $state.LastHintJobId = ''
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
        $state.Stopping = $false
        $btnStart.Enabled = $true
        $btnHint.Enabled = $false
        $btnStop.Enabled = $false
        if (-not $state.Closing) { $Status.Text = 'LIVE: ' + $why }
    }.GetNewClosure()

    $sendCommand = {
        param([string]$command)
        if ($state.Stopping -or -not $state.Connected -or $null -eq $state.Process) { return $false }
        $maxCmdLen = if ($command.StartsWith('adhoc ', [StringComparison]::Ordinal)) { 11080 } elseif ($command.StartsWith('notion-', [StringComparison]::Ordinal)) { 1024 } else { 140 }
        if (-not $command -or $command.Length -gt $maxCmdLen) { return $false }
        try {
            if ($state.Process.HasExited) { return $false }
            $state.Process.StandardInput.WriteLine($command)
            $state.Process.StandardInput.Flush()
            return $true
        } catch { return $false }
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
            return [string](Read-FfOpenAiApiKey -PreferEnv)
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
        $dlg = New-Object Windows.Forms.Form
        $dlg.Text = 'FF Assistant — Klucz API OpenAI (DPAPI)'
        $dlg.ClientSize = New-Object Drawing.Size(460, 220)
        $dlg.StartPosition = 'CenterParent'
        $dlg.FormBorderStyle = 'FixedDialog'
        $dlg.MaximizeBox = $false
        $dlg.MinimizeBox = $false
        $dlg.BackColor = [Drawing.Color]::FromArgb(24, 24, 38)
        $dlg.ForeColor = [Drawing.Color]::White

        $cur = & $fnStatus -Force
        $lblCur = New-Object Windows.Forms.Label
        $lblCur.SetBounds(18, 16, 424, 38)
        $lblCur.ForeColor = [Drawing.Color]::FromArgb(200, 194, 230)
        $lblCur.Text = if ($cur.HasKey) {
            'Aktywny klucz (' + [string]$cur.Source + '): ' + [string]$cur.Masked
        } else {
            'Brak skonfigurowanego klucza API OpenAI.'
        }

        $lblNew = New-Object Windows.Forms.Label
        $lblNew.SetBounds(18, 62, 424, 20)
        $lblNew.Text = 'Nowy klucz API (zapis szyfrowany DPAPI CurrentUser):'

        $txtKey = New-Object Windows.Forms.TextBox
        $txtKey.SetBounds(18, 86, 424, 26)
        $txtKey.UseSystemPasswordChar = $true
        $txtKey.BackColor = [Drawing.Color]::FromArgb(36, 34, 52)
        $txtKey.ForeColor = [Drawing.Color]::White

        $lblErr = New-Object Windows.Forms.Label
        $lblErr.SetBounds(18, 120, 424, 34)
        $lblErr.ForeColor = [Drawing.Color]::FromArgb(252, 165, 165)

        $btnSaveKey = New-Object Windows.Forms.Button
        $btnSaveKey.Text = 'Zapisz (DPAPI)'
        $btnSaveKey.SetBounds(18, 168, 130, 32)
        $btnSaveKey.FlatStyle = 'Flat'
        $btnSaveKey.BackColor = [Drawing.Color]::FromArgb(109, 74, 216)

        $btnClearKey = New-Object Windows.Forms.Button
        $btnClearKey.Text = 'Usuń z DPAPI'
        $btnClearKey.SetBounds(156, 168, 130, 32)
        $btnClearKey.FlatStyle = 'Flat'
        $btnClearKey.BackColor = [Drawing.Color]::FromArgb(54, 44, 74)

        $btnCloseKey = New-Object Windows.Forms.Button
        $btnCloseKey.Text = 'Zamknij'
        $btnCloseKey.SetBounds(342, 168, 100, 32)
        $btnCloseKey.FlatStyle = 'Flat'
        $btnCloseKey.BackColor = [Drawing.Color]::FromArgb(42, 38, 58)

        $btnSaveKey.Add_Click({
            try {
                if (-not (Get-Command Save-FfOpenAiApiKey -CommandType Function -ErrorAction SilentlyContinue)) {
                    throw 'Moduł ApiSecretStore.ps1 nie został załadowany.'
                }
                $saved = Save-FfOpenAiApiKey -ApiKey $txtKey.Text
                $null = & $fnStatus -Force
                $txtKey.Text = ''
                $lblCur.Text = 'Aktywny klucz (' + [string]$saved.Source + '): ' + [string]$saved.Masked
                $lblErr.ForeColor = [Drawing.Color]::FromArgb(134, 239, 172)
                $lblErr.Text = 'Zapisano klucz w bezpiecznym magazynie Windows (DPAPI).'
                $lblStatus.Text = 'Klucz API zapisany bezpiecznie w magazynie DPAPI (' + [string]$saved.Masked + ').'
            } catch {
                $lblErr.ForeColor = [Drawing.Color]::FromArgb(252, 165, 165)
                $lblErr.Text = [string]$_.Exception.Message
            }
        }.GetNewClosure())

        $btnClearKey.Add_Click({
            try {
                $removed = if (Get-Command Remove-FfOpenAiApiKey -CommandType Function -ErrorAction SilentlyContinue) { Remove-FfOpenAiApiKey } else { $false }
                $after = & $fnStatus -Force
                $lblCur.Text = if ($after.HasKey) { 'Aktywny klucz (' + [string]$after.Source + '): ' + [string]$after.Masked } else { 'Brak skonfigurowanego klucza API OpenAI.' }
                $lblErr.ForeColor = [Drawing.Color]::FromArgb(200, 194, 230)
                $lblErr.Text = if ($removed) { 'Usunięto klucz z magazynu DPAPI.' } else { 'Brak zapisanego pliku DPAPI do usunięcia.' }
            } catch {
                $lblErr.ForeColor = [Drawing.Color]::FromArgb(252, 165, 165)
                $lblErr.Text = 'Nie udało się usunąć klucza DPAPI.'
            }
        }.GetNewClosure())

        $btnCloseKey.Add_Click({ $dlg.Close() }.GetNewClosure())
        $dlg.Controls.AddRange(@($lblCur, $lblNew, $txtKey, $lblErr, $btnSaveKey, $btnClearKey, $btnCloseKey))
        try { [void]$dlg.ShowDialog($Form) } finally { $dlg.Dispose() }
    }.GetNewClosure()

    $ask = {
        param([string]$ExplicitCommandId = '', [switch]$Rerun, [string]$AdHocInstruction = '', [switch]$AutomaticQuestions)
        if (-not $state.Connected -or $state.Stopping) { return }
        if ($state.DesktopRequest -or $state.ActiveHint) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: polecenie już w trakcie realizacji (zajęty) — pominięto zduplikowane żądanie.'
            return
        }
        $nowUtc = [DateTime]::UtcNow
        if (-not $Rerun -and ($nowUtc - $state.LastAskUtc).TotalMilliseconds -lt $state.DebounceMs) {
            $state.SuppressedTriggers++
            $Status.Text = 'LIVE: zignorowano podwójne wyzwolenie skrótu (debounce).'
            return
        }
        $chosenDef = $null
        if ($AdHocInstruction) { $chosenDef = [pscustomobject]@{ Id = 'adhoc'; Name = 'Własne polecenie' } }
        if ($AutomaticQuestions) { $chosenDef = [pscustomobject]@{ Id = 'suggest-questions'; Name = 'Pytania do spotkania' } }
        if ($ExplicitCommandId -and -not $AdHocInstruction) {
            $chosenDef = & $findCommandDef $ExplicitCommandId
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
        $useFast = $isDesktop -and ($chkFastMode.Checked -or $AutomaticQuestions) -and (-not $Rerun)
        $verb = if ($isDesktop -and $Rerun) { 'rerun' } else { 'hint' }
        $command = $verb + ' ' + $cmdId
        $id = ''
        if ($isDesktop -or ($measure -and $traces.Count -lt 32)) {
            $id = [Guid]::NewGuid().ToString('N')
            if ($measure) { $traces[$id] = [Diagnostics.Stopwatch]::StartNew() }
            $command += ' ' + $id
            if ($useFast) { $command += ' fast' }
        }
        if ($AdHocInstruction) {
            $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($AdHocInstruction))
            $command = 'adhoc ' + $id + $(if ($useFast) { ' fast ' } else { ' preview ' }) + $encoded
        }
        if ($AutomaticQuestions) { $command = 'hint suggest-questions ' + $id + ' auto' }
        if (& $sendCommand $command) {
            & $resetStream
            if ($isDesktop -and -not $Rerun) { $state.HasCapturedContext = $false }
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
            $busySource = if ($isDesktop) { 'Fireflies Desktop' } else { 'OpenAI' }
            $busyMsg = if ($isDesktop -and -not $Rerun) { 'Pobieranie transkrypcji…' } elseif ($isDesktop) { 'Przeliczam na pobranym fragmencie…' } else { 'Przygotowuję odpowiedź…' }
            $state.LastBusyNoticeKey = ($cmdId + '|' + $busyMsg + '|' + $busySource)
            if (-not $AutomaticQuestions -or -not $state.LastAnswer) {
                & $presentNotice $cmdTitle $busyMsg $busySource $false $false $true $cmdId $false
            }
            if ($measure -and $id -and $traces.ContainsKey($id)) {
                $traceMeta[$id] = @{ busy_ms = $traces[$id].Elapsed.TotalMilliseconds; clipboard_ms = $null; first_token_ms = $null }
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
        if (-not $state.AutoQuestionsEnabled) { $display.Text = 'Automatyczne pytania wyłączone'; return }
        $seconds = [int][Math]::Ceiling(($state.AutoQuestionsDueUtc - [DateTime]::UtcNow).TotalSeconds)
        if ($seconds -le 0 -and ($state.DesktopRequest -or $state.ActiveHint)) {
            $display.Text = 'Następna próba: oczekuje na zakończenie zadania'
        } else {
            $seconds = [Math]::Max(0, $seconds)
            $display.Text = 'Następna próba za: ' + ('{0:00}:{1:00}' -f [int][Math]::Floor($seconds / 60), ($seconds % 60))
        }
    }.GetNewClosure()
    $state.AutoScheduleUpdate = $updateAutoSchedule
    $autoQuestionsTick = {
        if (-not $state.AutoQuestionsEnabled -or -not $state.Connected) { & $updateAutoSchedule; return }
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
            $fastConsentText = 'Tryb szybki: po użyciu skrótu (np. Ctrl+Alt+1/2/3/7) lub Podpowiedź aplikacja pobierze transkrypcję z Fireflies, wyśle ją bezpośrednio do OpenAI i automatycznie skopiuje wynik do schowka.' + [Environment]::NewLine + [Environment]::NewLine + 'W każdej chwili możesz odznaczyć Tryb szybki, aby włączyć ręczny podgląd przed wysyłką. Uruchomić sesję Desktop?'
            $fastAns = [Windows.Forms.MessageBox]::Show($fastConsentText, 'FF Assistant — zgoda sesyjna', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Information)
            if ($fastAns -ne [Windows.Forms.DialogResult]::Yes) {
                $Status.Text = 'Anulowano uruchomienie sesji Desktop.'
                return
            }
            $state.FastModeConsented = $true
        }
        if ($isOpenAITest) {
            if ([string]::IsNullOrWhiteSpace($resolvedOpenAiKey)) {
                $Status.Text = 'TEST OpenAI: brak klucza w magazynie DPAPI ani w środowisku.'
                return
            }
            $answer = [Windows.Forms.MessageBox]::Show('Tryb wyśle przykładowy tekst do OpenAI po kliknięciu Podpowiedz. Zapytanie może być płatne. Uruchomić test?', 'Ff Assistant - test OpenAI', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Information)
            if ($answer -ne [Windows.Forms.DialogResult]::Yes) { $Status.Text = 'TEST OpenAI: anulowano.'; return }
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
            $answer = [Windows.Forms.MessageBox]::Show($text,'Ff Assistant — zgoda Live',
                [Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Warning)
            if ($answer -ne [Windows.Forms.DialogResult]::Yes) {
                $Status.Text = 'LIVE: anulowano, brak połączenia.'
                return
            }
        }
        try {
            $node = Get-Command node.exe -ErrorAction Stop
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = $node.Source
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
            if ($DesktopMode -eq 'Live') {
                $psi.EnvironmentVariables['FF_NOTION_CONFIG_FILE'] = $notionConfigPath
                $resolvedNotionTok = if (Get-Command Read-FfNotionApiToken -CommandType Function -ErrorAction SilentlyContinue) {
                    [string](Read-FfNotionApiToken -PreferEnv)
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
            $state.Process = $p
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

    $stop = {
        if ($null -eq $state.Process) { return }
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
        $state.Connected = $false
        $state.Stopping = $true
        $btnHint.Enabled = $false
        $btnCancel.Enabled = $false
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        & $resetStream
        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        $state.LastHintJobId = ''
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

    $registerConfiguredHotkeys = {
        $hotkey.Unregister()
        $okLabels = New-Object 'System.Collections.Generic.List[string]'
        $busyLabels = New-Object 'System.Collections.Generic.List[string]'
        $claimedDefault = $false
        foreach ($cmdDef in $state.CommandDefs) {
            $spec = & $parseShortcut ([string]$cmdDef.Shortcut)
            if ($null -eq $spec) { continue }
            if ($spec.mods -eq 3 -and $spec.vk -eq 0x37) { $claimedDefault = $true }
            if ($hotkey.RegisterCommand([string]$cmdDef.Id, [uint32]$spec.mods, [uint32]$spec.vk)) {
                [void]$okLabels.Add($spec.label)
            } else {
                [void]$busyLabels.Add($spec.label)
            }
        }
        if (-not $claimedDefault) {
            if ($hotkey.Register()) { [void]$okLabels.Add('Ctrl+Alt+7') }
            else { [void]$busyLabels.Add('Ctrl+Alt+7') }
        }
        return @{ ok = $okLabels.ToArray(); busy = $busyLabels.ToArray() }
    }.GetNewClosure()

    $copyAnswerToClipboard = {
        param([bool]$Auto = $false, [string]$OverrideText = '')
        $payload = if ($OverrideText) { $OverrideText } else { $state.LastAnswer }
        if ($payload) {
            try {
                [Windows.Forms.Clipboard]::SetText($payload)
                try { $state.LastClipboardSeq = [FfLiveHintPopup]::GetClipboardSequenceNumber() } catch {}
                if (-not $Auto) { $Status.Text = 'LIVE: skopiowano podpowiedź.' }
                return $true
            } catch {
                if (-not $Auto) { $Status.Text = 'LIVE: kopiowanie nie powiodło się.' }
                return $false
            }
        }
        return $false
    }.GetNewClosure()

    $openFullView = {
        $docMarkdown = if ($state.LastMarkdown) { $state.LastMarkdown } else { $state.LastAnswer }
        if (-not $docMarkdown) { return }
        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { & $state.FullForm.Activate; return }
        $viewTitle = if ($state.LastCommandTitle) { $state.LastCommandTitle } elseif ($header.Text) { $header.Text } else { 'FF Assistant' }
        $viewSource = if ($state.LastSourceLabel) { $state.LastSourceLabel } else { $sourceLabel.Text }
        $fnCopy = $copyAnswerToClipboard
        $st = $state
        $lblStatus = $Status
        $state.FullForm = New-FfWpfFullResultWindow -Title $viewTitle -Source $viewSource -Markdown $docMarkdown -NotionSources $state.NotionSources -NotionConflicts $state.NotionConflicts -NotionClient $state.NotionClient -OnOpenNotionUrl $openSafeNotionUrl -OnCopyText ({
            param([string]$plain)
            [void](& $fnCopy $false $plain)
        }.GetNewClosure()) -OnCopyMarkdown ({
            param([string]$md)
            [void](& $fnCopy $false $md)
        }.GetNewClosure()) -OnEdited ({
            param([string]$updatedMd)
            $st.LastMarkdown = $updatedMd
            $lblStatus.Text = 'Zaktualizowano odpowiedź lokalnie (bez zmian w Fireflies).'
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

    $state.OnCopyBridge = { [void](& $copyAnswerToClipboard $false) }.GetNewClosure()
    $state.OnFullBridge = { & $openFullView }.GetNewClosure()
    $state.OnRefreshBridge = { & $ask -ExplicitCommandId $state.LastCommandId }.GetNewClosure()
    $state.OnSwitchBridge = {
        param([string]$cid)
        if ($isDesktop -and $state.HasCapturedContext) {
            & $ask -ExplicitCommandId $cid -Rerun
        } elseif (-not $isDesktop) {
            & $ask -ExplicitCommandId $cid
        }
    }.GetNewClosure()

    $btnCommands.Add_Click({
        $editorScript = Join-Path $PSScriptRoot 'Edytor-polecen.ps1'
        if (-not (Test-Path -LiteralPath $editorScript -PathType Leaf)) { return }
        try {
            $wasConnected = $state.Connected
            $ep = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-STA','-File',('"' + $editorScript + '"'),'-ConfigPath',('"' + $commandsConfigPath + '"')) -PassThru -Wait
            $null = $ep
            & $loadCommandDefs
            & $refreshCommandSelector
            & $updateHotkeyHint
            $activeSelId = if ($selector.SelectedIndex -ge 0 -and $selector.SelectedIndex -lt $state.CommandDefs.Count) { [string]$state.CommandDefs[$selector.SelectedIndex].Id } else { [string]$state.CommandDefs[0].Id }
            & $wpfNotice.SetCommands $state.CommandDefs $activeSelId ($state.Connected -and (-not $state.Stopping))
            if ($null -ne $state.SyncWpfCommandsFn) { & $state.SyncWpfCommandsFn }
            if ($wasConnected) {
                $hk = & $registerConfiguredHotkeys
                $reloadedLive = $false
                if ($isDesktop) { $reloadedLive = & $sendCommand 'reload-commands' }
                $busyNote = if ($hk.busy.Count -gt 0) { ' Zajęte skróty: ' + ($hk.busy -join ', ') + '.' } else { '' }
                if ($reloadedLive) {
                    $Status.Text = 'Zastosowano nowe polecenia i skróty w aktywnej sesji.' + $busyNote
                } else {
                    $Status.Text = 'Zaktualizowano skróty. Zatrzymaj i uruchom sesję ponownie dla nowych promptów.' + $busyNote
                }
            } else {
                $Status.Text = 'Zaktualizowano polecenia i skróty.'
            }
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
        if (-not (Get-Command New-FfWpfKnowledgeWindow -CommandType Function -ErrorAction SilentlyContinue)) {
            $Status.Text = 'Moduł Wiedza (NotionKnowledgeWindow.ps1) nie został załadowany.'
            return
        }
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) {
            & $state.KnowledgeForm.Activate
            if ($state.Connected -and $isDesktop) { [void](& $sendCommand 'notion-status') }
            return
        }
        $knIsDemo = ($DesktopMode -ne 'Live')
        $fnSend = $sendCommand
        $fnLoadCmds = $loadCommandDefs
        $fnRefSel = $refreshCommandSelector
        $fnUpdHk = $updateHotkeyHint
        $fnSyncCmds = { if ($null -ne $state.SyncWpfCommandsFn) { & $state.SyncWpfCommandsFn }; & $wpfNotice.SetCommands $state.CommandDefs ([string]$state.CommandDefs[0].Id) ($state.Connected -and (-not $state.Stopping)) }.GetNewClosure()
        $fnOpenUrl = $openSafeNotionUrl
        $stRef = $state
        $lblSt = $Status
        $cmdCfg = $commandsConfigPath
        $nCfg = $notionConfigPath

        $state.KnowledgeForm = New-FfWpfKnowledgeWindow -SourcesConfigPath $nCfg -IsDemo $knIsDemo -OnSync ({
            param($force)
            if (-not $stRef.Connected) { $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby zsynchronizować Notion.'; return }
            $c = if ($force) { 'notion-sync force' } else { 'notion-sync' }
            [void](& $fnSend $c)
        }.GetNewClosure()) -OnTestConnection ({
            if (-not $stRef.Connected) { $lblSt.Text = 'Najpierw uruchom sesję Desktop, aby przetestować Notion.'; return }
            [void](& $fnSend 'notion-test')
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
            if ($stRef.Connected -and $DesktopMode -eq 'Live' -and $trimmed) {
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
            if ($stRef.Connected -and $DesktopMode -eq 'Live') {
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
                    $list[$k].UseNotion = $nextState
                    $changed = $true
                }
            }
            if ($changed) {
                Save-FirefliesCommands -Path $cmdCfg -Commands $list
                & $fnLoadCmds; & $fnRefSel; & $fnUpdHk; & $fnSyncCmds
                if ($stRef.Connected) { [void](& $fnSend 'reload-commands') }
                $lblSt.Text = if ($nextState) { 'Włączono kontekst Notion dla Ctrl+Alt+7 (zapisano z kopią .bak).' } else { 'Wyłączono kontekst Notion dla Ctrl+Alt+7.' }
            }
        }.GetNewClosure()) -OnOpenUrl $fnOpenUrl

        & $state.KnowledgeForm.Show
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
            $ans = [Windows.Forms.MessageBox]::Show($consentBody, 'FF Assistant — zgoda Emotion (opt-in)', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Information)
            if ($ans -ne [Windows.Forms.DialogResult]::Yes) {
                $Status.Text = 'Anulowano analizę tonu (wymagany opt-in).'
                return
            }
            $state.EmotionOptInConsented = $true
        }
        $emoId = [Guid]::NewGuid().ToString('N')
        if (& $sendCommand ('emotion optin ' + $emoId)) {
            $Status.Text = 'Emotion: analizuję obserwowalny ton wypowiedzi (opt-in)…'
        } else {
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
        $approveCmd = if ($null -ne $state.PreviewSlice) {
            'decide ' + $id + ' approve ' + [string]$state.PreviewSlice.start + ':' + [string]$state.PreviewSlice.end
        } else {
            'decide ' + $id + ' approve'
        }
        if ($id -and (& $sendCommand $approveCmd)) {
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
        if ($isDesktop -and $state.DesktopRequest -and (& $sendCommand 'cancel')) {
            $state.CancelRequested = $true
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
        & $ask -ExplicitCommandId $targetCmd
    }.GetNewClosure()))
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
            for ($i = 0; $i -lt 8 -and $null -ne $state.Process -and $null -ne $state.PendingLine -and $state.PendingLine.IsCompleted; $i++) {
            try {
                $line = $state.PendingLine.GetAwaiter().GetResult()
                if ($null -eq $line) { & $terminate 'proces zakończył działanie'; return }
                if ($line.Length -lt 2 -or $line.Length -gt 20000 -or (!$isDesktop -and $line.Length -gt 8192)) { throw 'Invalid JSON line length' }
                $msg = ConvertFrom-Json -InputObject $line -ErrorAction Stop
                $traceId = ''
                $arrived = $null
                if ($measure -and $null -ne $msg.latency) {
                    $traceId = [string]$msg.latency.operationId
                    if ($traceId -and $traces.ContainsKey($traceId)) { $arrived = $traces[$traceId].Elapsed.TotalMilliseconds }
                }
                if ([string]::IsNullOrWhiteSpace([string]$msg.type)) { throw 'Missing type' }
                if ($msg.type -eq 'session.status') {
                    $value = [string]$msg.status
                    if ($value -notin @('connected','connecting','reconnecting','degraded','error','stopped')) { throw 'Unexpected status' }
                    if ($value -eq 'connected') {
                        $state.Connected = $true
                        $state.AwaitingConnection = $false
                        $state.LastHeartbeatUtc = [DateTime]::UtcNow
                        $btnHint.Enabled = $true
                        $hkRes = & $registerConfiguredHotkeys
                        if ($hkRes.ok.Count -eq 0) {
                            $Status.Text = 'LIVE: sesja gotowa. Skróty są zajęte — kliknij Podpowiedź.'
                        } elseif ($hkRes.busy.Count -gt 0) {
                            $Status.Text = 'LIVE: gotowe. Aktywne: ' + ($hkRes.ok -join ', ') + ' (zajęte: ' + ($hkRes.busy -join ', ') + ').'
                        } else {
                            $Status.Text = 'LIVE: sesja gotowa. Skróty: ' + ($hkRes.ok -join ', ') + '.'
                        }
                    } else {
                        $state.Connected = $false
                        foreach ($id in @($traces.Keys)) { & $finishTrace $id 'no_result' $null $null $null }
                        $poll.Interval = 100
                        # A disconnected session must never leave an old hint visible/copyable.
                        & $resetStream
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
                } elseif ($isDesktop -and $msg.type -eq 'desktop.skipped') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and $msg.code -eq 'no_new_context') {
                        if ($measure -and $traces.ContainsKey([string]$msg.operationId)) { & $finishTrace ([string]$msg.operationId) 'no_new_context' $null $null $null }
                        $state.DesktopRequest = ''
                        $state.AutoQuestionsOperation = ''
                        $state.HasCapturedContext = ($msg.reusableContext -eq $true)
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        $btnCancel.Enabled = $false
                        $Status.Text = 'Brak nowego fragmentu do sugestii pytań.'
                        if (-not $state.LastAnswer) { & $wpfNotice.Dismiss }
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.preview') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        !$state.CancelRequested -and !$state.Stopping -and
                        [string]$msg.approvalId -match '^[0-9a-f-]{36}$' -and
                        $msg.context -is [string] -and $msg.context.Length -gt 0 -and $msg.context.Length -le 12000) {
                        $state.ApprovalId = [string]$msg.approvalId
                        $state.FullCapturedPreview = ([string]$msg.context).Replace("`r`n", "`n")
                        $state.PreviewSlice = $null
                        $state.PendingPreviewNotion = if ($null -ne $msg.PSObject.Properties['notion']) { $msg.notion } else { $null }
                        $DesktopPreview.Text = $state.FullCapturedPreview.Replace("`n", "`r`n")
                        $btnSlice.Enabled = $true
                        $btnRestoreSlice.Enabled = $false
                        $approve.Enabled = $true
                        $previewNote = 'Sprawdź fragment w oknie FF Assistant (możesz zaznaczyć wycinek) i kliknij Wyślij.'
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
                        & $presentNotice ($state.LastCommandTitle) $previewNote 'Podgląd przed wysyłką' $false $false $true ($state.LastCommandId) $false
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.error') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest) {
                        $autoError = $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId
                        if ($autoError) {
                            $state.AutoQuestionsEnabled = $false
                            $state.AutoQuestionsOperation = ''
                            $autoQuestionsTimer.Stop()
                            if ($state.AutoScheduleUpdate) { & $state.AutoScheduleUpdate }
                            if ($state.WpfMainSurface) { $state.WpfMainSurface.Controls.BtnAutoQuestions.Content = 'Auto pytania: wyl.' }
                        }
                        $state.DesktopRequest = ''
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
                            restore_unconfirmed='Nie potwierdzono przywrócenia pastylki Fireflies. Sprawdź Fireflies i w razie potrzeby zwiń panel przyciskiem Notes.'
                            user_changed='W trakcie odczytu zmienił się stan Fireflies. Sprawdź pastylkę i ponów odczyt.'
                            panel_state_unknown='Nie rozpoznano stanu pastylki Fireflies. Niczego nie zmieniono.'
                            expand_failed='Nie udało się otworzyć panelu Fireflies.'
                            tab_switch_failed='Nie udało się przełączyć Fireflies na Transcript.'
                            clipboard_rich_content='Schowek zawiera obraz lub pliki. Pominięto kopiowanie przez schowek, aby ich nie nadpisać.'
                            journal_unavailable='Nie można zapisać danych odzyskiwania. Niczego w Fireflies nie zmieniono.'
                            source_unconfirmed='Nie udało się potwierdzić obszaru transkrypcji.'
                            capture_timeout='Fireflies nie odpowiedział w limicie czasu.'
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
                        $Status.Text = if ($diagTag) { $message + ' [' + $diagTag + ']' } else { $message }
                        $state.LastBusyNoticeKey = ''
                        if ($autoError -and $state.LastAnswer) {
                            # Keep the last complete answer visible; report the error in status.
                        } elseif ($code -eq 'cancelled') { & $dismissNotice } else {
                            $noticeSource = if ($diagTag) { 'Fireflies Desktop [' + $diagTag + ']' } else { 'Fireflies Desktop' }
                            & $presentNotice 'FF Assistant' $message $noticeSource $false $false $false ($state.LastCommandId) $state.HasCapturedContext
                        }
                        & $finishTrace $traceId $code $msg.latency $arrived $null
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
                        $startedSource = if ($isDesktop) { 'Fireflies Desktop' } else { 'OpenAI' }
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
                        $state.StreamSeq = [int]$msg.seq
                        $piece = [string]$msg.delta
                        if ($piece.Length -gt 0 -and $state.StreamText.Length -lt 600) {
                            $state.StreamText += $piece
                            if ($state.StreamText.Length -gt 600) { $state.StreamText = $state.StreamText.Substring(0, 600) }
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
                            $state.StreamSource = if ($isDesktop) { 'Generowanie odpowiedzi' } else { 'OpenAI • na żywo' }
                        }
                        $state.LastBusyNoticeKey = ''
                        $preserveAutoAnswer = $isDesktop -and $state.AutoQuestionsOperation -and $state.AutoQuestionsOperation -ceq [string]$msg.operationId -and $state.LastAnswer
                        if (-not $preserveAutoAnswer) { & $presentStreamNotice $state.StreamTitle $shownBody $state.StreamSource ([string]$msg.commandId) }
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
                        (@($msg.sourceChunkIds).Count -lt 1) -or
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
                        $state.NotionSources = if ($null -ne $msg.PSObject.Properties['notionSources'] -and $null -ne $msg.notionSources) { @($msg.notionSources) } else { @() }
                        $state.NotionConflicts = if ($null -ne $msg.PSObject.Properties['notionConflicts'] -and $null -ne $msg.notionConflicts) { @($msg.notionConflicts) } else { @() }
                        $state.NotionClient = if ($null -ne $msg.PSObject.Properties['notionClient'] -and $null -ne $msg.notionClient) { [string]$msg.notionClient } else { '' }
                        $state.PendingPreviewNotion = $null
                        $readyTitle = if ($null -ne $readyCmd) { [string]$readyCmd.Name } elseif ($state.LastCommandTitle) { $state.LastCommandTitle } else { 'Podpowiedź' }
                        $srcText = 'Fragment: +' + ([int][Math]::Round([double]$msg.sourceEndSeconds)).ToString() + ' s  |  rewizja ' + [string]$msg.sourceRevision
                        if ($isDesktop) {
                            $srcText = if ($msg.reusedContext -eq $true) { 'Poprzedni odczyt' } else { 'Nowy odczyt' }
                            if ($msg.capturedAt -is [long] -or $msg.capturedAt -is [int]) {
                                $srcText += ' ' + [DateTimeOffset]::FromUnixTimeMilliseconds($msg.capturedAt).ToLocalTime().ToString('HH:mm:ss')
                            }
                        }
                        if ($state.NotionSources.Count -gt 0) {
                            $srcText += ' + Notion (' + $state.NotionSources.Count + $(if($state.NotionClient){', ' + $state.NotionClient}else{''}) + ')'
                        } elseif ($null -ne $msg.PSObject.Properties['notionUsed'] -and $msg.notionUsed -eq $true) {
                            $srcText += ' + Notion (brak trafień)'
                        }
                        $state.LastSourceLabel = $srcText
                        $autoCopyProp = if ($null -ne $readyCmd) { $readyCmd.PSObject.Properties['AutoCopy'] } else { $null }
                        $cmdAutoCopy = ($null -ne $autoCopyProp -and $autoCopyProp.Value -eq $true)
                        $isShortComplete = if ($null -ne $msg.PSObject.Properties['shortAnswerIsComplete']) { [bool]$msg.shortAnswerIsComplete } else { $true }
                        $autoCopied = $false
                        if (-not $isAutoQuestionsResult -and $isShortComplete -and ($isLive -or $isOpenAITest -or $DesktopMode -eq 'Live' -or $cmdAutoCopy)) {
                            $clipWatch = if ($measure -and $traceId) { [Diagnostics.Stopwatch]::StartNew() } else { $null }
                            $autoCopied = & $copyAnswerToClipboard $true
                            if ($null -ne $clipWatch) {
                                $clipWatch.Stop()
                                if ($traceMeta.ContainsKey($traceId)) { $traceMeta[$traceId].clipboard_ms = $clipWatch.Elapsed.TotalMilliseconds }
                            }
                        }
                        if ($isDesktop) { $state.HasCapturedContext = $true }
                        & $presentNotice $readyTitle $state.LastAnswer $srcText $isShortComplete $autoCopied $false ([string]$msg.commandId) ($isDesktop -and $state.HasCapturedContext) $true $state.NotionSources $state.NotionConflicts
                        $outMode = if ($null -ne $msg.PSObject.Properties['outputMode'] -and $msg.outputMode) { [string]$msg.outputMode } elseif ($null -ne $readyCmd -and $null -ne $readyCmd.PSObject.Properties['OutputMode']) { [string]$readyCmd.OutputMode } else { 'both' }
                        if ($outMode -eq 'full') { & $openFullView }
                        if ($null -ne $arrived -and $traceId -and $traces.ContainsKey($traceId)) {
                            $presented = $traces[$traceId].Elapsed.TotalMilliseconds
                            if ($traceMeta.ContainsKey($traceId) -and $null -eq $traceMeta[$traceId].first_token_ms) {
                                $traceMeta[$traceId].first_token_ms = $presented
                            }
                            $outcome = if (& $wpfNotice.IsShown) {'shown'} else {'no_result'}
                            & $finishTrace $traceId $outcome $msg.latency $arrived $presented
                        }
                        if ($isDesktop -and $desktopMatch) {
                            $state.DesktopRequest = ''
                            $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        }
                        $btnCancel.Enabled = $false
                        $Status.Text = if (-not $isShortComplete) { 'LIVE: długi wynik — otwórz Pełny wynik, aby skopiować całość.' } elseif ($autoCopied) { 'LIVE: odpowiedź gotowa i automatycznie skopiowana do schowka.' } else { 'LIVE: odpowiedź gotowa. Kliknij Kopiuj, aby skopiować tekst.' }
                    }
                } elseif ($msg.type -eq 'hint.error' -or $msg.type -eq 'command.error') {
                    # A second hotkey press can yield 'busy' while the first job is
                    # still running. Keep Cancel enabled for that original job.
                    $allowed = @('ai_disabled','busy','cooldown','quota_exceeded','empty_context','not_ready','stale_context','cancelled','ai_unavailable','ai_unauthorized','ai_rate_limited','ai_timeout','command_failed','unknown_command','invalid_command','oversized_command','budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable','emotion_opt_in_required','emotion_invalid_input','emotion_invalid_response','emotion_diagnostic_rejected','notion_unauthorized','notion_unavailable','notion_token_required','notion_no_sources','notion_ambiguous_client','stale_notion_index')
                    $code = [string]$msg.code
                    if ($code -notin $allowed) { $code = 'unknown_error' }
                    $outcome = if ($code -eq 'cancelled') {'cancelled'} elseif ($code -eq 'ai_timeout') {'timeout'} else {'error'}
                    & $finishTrace $traceId $outcome $msg.latency $arrived $null
                    $errorText = if ($errorMessages.ContainsKey($code)) { $errorMessages[$code] } else { $errorMessages['unknown_error'] }
                    $errorJobId = [string]$msg.jobId
                    $appliesToActive = $errorJobId -and $state.ActiveHint -and $errorJobId -eq $state.PendingJobId
                    if ($appliesToActive) {
                        & $resetStream
                        $state.LastBusyNoticeKey = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: ' + $errorText
                        & $presentNotice 'FF Assistant' $errorText '' $false $false $false ($state.LastCommandId) $false
                    } elseif ($code -eq 'busy' -and $state.ActiveHint) {
                        $Status.Text = 'LIVE: poprzednia podpowiedź jest nadal przygotowywana. Możesz ją anulować.'
                    } elseif (-not $errorJobId -and -not $state.ActiveHint) {
                        $Status.Text = 'LIVE: ' + $errorText
                    }
                } elseif ($msg.type -eq 'notion.status') {
                    $state.LastNotionStatus = $msg
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateStatus $msg }
                    if ($null -ne $msg.PSObject.Properties['errorCode'] -and [string]$msg.errorCode -eq 'notion_unauthorized') {
                        $Status.Text = 'Notion: odmowa dostępu (401/403) — zablokowano indeks.'
                    }
                } elseif ($msg.type -eq 'notion.connection') {
                    if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateConnectionTest $msg }
                } elseif ($msg.type -eq 'notion.results') {
                    if (-not $state.LastSearchOpId -or [string]$msg.operationId -ceq $state.LastSearchOpId) {
                        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.UpdateResults $msg }
                    }
                } elseif ($msg.type -eq 'notion.ambiguous') {
                    $cands = @($msg.candidates) -join ', '
                    $Status.Text = 'Notion: niejednoznaczny klient (' + $cands + '). Wybierz klienta w oknie Wiedza.'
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
                    [void](& $presentEmotionView $msg.result $disc)
                    $Status.Text = 'Emotion: zakończono analizę tonu (dane efemeryczne, bez zapisu).'
                } elseif ($msg.type -eq 'hint.invalidate') {
                    if ($state.LastHintJobId -and [string]$msg.jobId -eq $state.LastHintJobId) {
                        $state.LastAnswer = ''; $state.LastMarkdown = ''; $state.NotionSources = @(); $state.NotionConflicts = @(); $state.NotionClient = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){& $state.FullForm.Close;$state.FullForm=$null}
                        $state.LastHintJobId = ''
                        $sourceLabel.Text = ''
                        $Status.Text = 'LIVE: podpowiedź nieaktualna po zmianie transkrypcji. Kopiowanie zablokowane.'
                        & $presentNotice 'FF Assistant' 'Transkrypcja zmieniła się. Podpowiedź jest nieaktualna.' '' $false $false $false ($state.LastCommandId) $false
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
                    }
                } else {
                    throw 'Unknown event'
                }
                if ($poll.Interval -ne 100 -and -not $state.ActiveHint -and
                    $msg.type -in @('hint.ready','hint.error','command.error','emotion.ready')) { $poll.Interval = 100 }
                if ($null -ne $state.Process) {
                    & $armStdoutRead
                }
            } catch {
                & $terminate 'niepoprawny komunikat workera'
                return
            }
        }
        if ($i -ge 8 -and $null -ne $state.Process -and $null -ne $state.PendingLine -and $state.PendingLine.IsCompleted -and
            $Form.IsHandleCreated -and -not $Form.IsDisposed -and $null -ne $state.StdoutWakeupHandler) {
            try { [void]$Form.BeginInvoke($state.StdoutWakeupHandler, $Form, [EventArgs]::Empty) } catch {}
        }
        if ($null -ne $state.Process -and $p.HasExited -and
            ($null -eq $state.PendingLine -or $state.PendingLine.IsCompleted)) {
            & $terminate 'worker zakończył pracę'
        }
        } finally {
            $state.DrainingStdout = $false
        }
    }.GetNewClosure()
    $state.DrainStdoutFn = $drainStdout

    # Watchdog & backup timer. Primary wakeup arrives immediately via FfStdoutWakeup -> BeginInvoke.
    $poll.Add_Tick({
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
        if ($state.Connected -and -not $state.Stopping -and
            ([DateTime]::UtcNow - $state.LastHeartbeatUtc).TotalSeconds -gt 16) {
            & $terminate 'worker nie odpowiada — zatrzymano sesję'
            return
        }
        & $drainStdout
    }.GetNewClosure())
    $handleSessionLock = {
        $state.AutoQuestionsEnabled = $false
        $state.AutoQuestionsOperation = ''
        if ($state.AutoQuestionsTimer) { $state.AutoQuestionsTimer.Stop() }
        if ($state.AutoScheduleUpdate) { & $state.AutoScheduleUpdate }
        if ($state.WpfMainSurface) { $state.WpfMainSurface.Controls.BtnAutoQuestions.Content = 'Auto pytania: wyl.' }
        & $resetStream
        $state.ApprovalId = ''
        $state.FullCapturedPreview = ''
        $state.PreviewSlice = $null
        $state.LastAnswer = ''
        $state.LastMarkdown = ''
        $state.LastSourceLabel = ''
        $state.LastHintJobId = ''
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
        $sourceLabel.Text = ''
        $resultLabel.Text = ''
        & $wpfNotice.SetState 'FF Assistant' '' '' $false $false $false '' $false $false
        & $dismissNotice
        $copy.Enabled = $false
        $full.Enabled = $false
        if ($state.Connected -and ($state.DesktopRequest -or $state.ActiveHint)) {
            [void](& $sendCommand 'cancel')
        }
        $Status.Text = 'Blokada ekranu Windows — wyczyszczono tymczasowe dane.'
        if ($null -ne $state.SyncWpfMainFn) { & $state.SyncWpfMainFn }
    }.GetNewClosure()
    $Form.Tag.SimulateSessionLock = $handleSessionLock
    $Form.Tag.TriggerAsk = { param([string]$cmdId = '') & $ask -ExplicitCommandId $cmdId }.GetNewClosure()
    $Form.Tag.GetTriggerStats = {
        [pscustomobject]@{ Accepted = $state.AcceptedTriggers; Suppressed = $state.SuppressedTriggers; DebounceMs = $state.DebounceMs }
    }.GetNewClosure()
    $Form.Tag.GetApiKeyStatus = { & $getKeyStatus -Force }.GetNewClosure()
    $Form.Tag.OpenEmotionSample = $presentEmotionView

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
        $fSendCommand = $sendCommand
        $fIsLive = $isLive
        $fIsOpenAI = $isOpenAITest

        $fExport = $null
        foreach ($ctrl in @($fForm.Controls)) {
            if ($ctrl -is [Windows.Forms.Button] -and $ctrl.Text -eq 'Eksportuj pomiary') { $fExport = $ctrl; break }
        }

        try {
            Set-FfWindowDarkChrome -Form $fForm
            $fForm.Text = 'FF Assistant'
            $dpiScale = 1.0
            try {
                $g = $fForm.CreateGraphics()
                try { $dpiScale = [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() }
            } catch {}
            $wa = [Windows.Forms.Screen]::FromControl($fForm).WorkingArea
            $targetW = [int][Math]::Min(($wa.Width - 40), [Math]::Round(920 * $dpiScale))
            $targetH = [int][Math]::Min(($wa.Height - 48), [Math]::Round(620 * $dpiScale))
            $minW = [int][Math]::Min($targetW, [Math]::Round(780 * $dpiScale))
            $minH = [int][Math]::Min($targetH, [Math]::Round(520 * $dpiScale))
            $fForm.MinimumSize = New-Object Drawing.Size($minW, $minH)
            if ($fForm.ClientSize.Width -lt $targetW -or $fForm.ClientSize.Height -lt $targetH) {
                $fForm.ClientSize = New-Object Drawing.Size($targetW, $targetH)
            }

            $badgeLbl = if ($fDesktopMode -eq 'Live') { 'Desktop Live' } elseif ($fDesktopMode -eq 'Demo') { 'Desktop Demo' } elseif ($fIsLive) { 'Live API' } elseif ($fIsOpenAI) { 'Test OpenAI' } else { 'Tryb Demo' }
            $surface = New-FfWpfMainSurface -ModeBadgeText $badgeLbl -IsDesktop $fIsDesktop -HasExport ($null -ne $fExport) -StartLabel ([string]$fStart.Text) -ApproveLabel ([string]$fApprove.Text) -OnStart ({
                $fStart.PerformClick()
            }.GetNewClosure()) -OnStop ({
                $fStop.PerformClick()
            }.GetNewClosure()) -OnHint ({
                $fHint.PerformClick()
            }.GetNewClosure()) -OnAdHoc ({
                $dialog = New-Object Windows.Forms.Form
                $dialog.Text = 'Własne polecenie'
                $dialog.StartPosition = 'CenterParent'
                $dialog.ClientSize = New-Object Drawing.Size(540,125)
                $label = New-Object Windows.Forms.Label
                $label.Text = 'Co zrobić z aktualnym fragmentem rozmowy?'
                $label.SetBounds(14,12,510,24)
                $inputBox = New-Object Windows.Forms.TextBox
                $inputBox.SetBounds(14,40,510,26)
                $inputBox.MaxLength = 2000
                $submit = New-Object Windows.Forms.Button
                $submit.Text = 'Użyj polecenia'
                $submit.SetBounds(370,78,154,32)
                $submit.DialogResult = [Windows.Forms.DialogResult]::OK
                $dialog.AcceptButton = $submit
                $dialog.Controls.AddRange(@($label,$inputBox,$submit))
                try {
                    if ($dialog.ShowDialog($fForm) -eq [Windows.Forms.DialogResult]::OK) {
                        $instruction = $inputBox.Text.Trim()
                        if ($instruction -and $instruction -notmatch '[\x00-\x1F\x7F]') { & $fAsk -AdHocInstruction $instruction }
                    }
                } finally { $inputBox.Clear(); $dialog.Dispose() }
            }.GetNewClosure()) -OnAutoQuestions ({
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
                if ([Windows.Forms.MessageBox]::Show($fForm, $message, 'Automatyczne pytania', 'YesNo', 'Information') -ne [Windows.Forms.DialogResult]::Yes) { return $false }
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
            }.GetNewClosure()) -OnCancel ({
                $fCancel.PerformClick()
            }.GetNewClosure()) -OnSelectCommand ({
                param([int]$idx, [string]$cid)
                $null = $cid
                if ($idx -ge 0 -and $idx -lt $fSel.Items.Count) { $fSel.SelectedIndex = $idx }
            }.GetNewClosure()) -OnCommands ({
                $fCmds.PerformClick()
            }.GetNewClosure()) -OnApiKey ({
                $fApi.PerformClick()
            }.GetNewClosure()) -OnEmotion ({
                $fEmo.PerformClick()
            }.GetNewClosure()) -OnKnowledge ({
                $fKnowledge.PerformClick()
            }.GetNewClosure()) -OnToggleFast ({
                param([bool]$checked)
                if ($fIsDesktop -and $fFast.Checked -ne $checked) { $fFast.Checked = $checked }
            }.GetNewClosure()) -OnSlice ({
                param([int]$selStart, [int]$selLen)
                if ($null -ne $fPrev) {
                    if ($selLen -gt 0) { $fPrev.Select($selStart, $selLen) }
                    $fSlice.PerformClick()
                }
            }.GetNewClosure()) -OnRestoreSlice ({
                $fRestore.PerformClick()
            }.GetNewClosure()) -OnApprove ({
                $fApprove.PerformClick()
            }.GetNewClosure()) -OnExport ({
                if ($null -ne $fExport) { $fExport.PerformClick() }
            }.GetNewClosure())

            $eh = New-Object System.Windows.Forms.Integration.ElementHost
            $eh.Name = 'FfWpfMainElementHost'
            $eh.Dock = [Windows.Forms.DockStyle]::Fill
            $eh.BackColor = [Drawing.Color]::FromArgb(15, 16, 30)
            $eh.Child = $surface.Root
            $fForm.Controls.Add($eh)
            $eh.BringToFront()

            $fState.WpfMainSurface = $surface
            $fState.WpfElementHost = $eh
            $fForm.Tag.WpfMainHost = $surface

            $syncWpfCommands = {
                if ($fForm.IsDisposed -or $fState.Closing) { return }
                $actId = if ($fSel.SelectedIndex -ge 0 -and $fSel.SelectedIndex -lt $fState.CommandDefs.Count) { [string]$fState.CommandDefs[$fSel.SelectedIndex].Id } elseif ($fState.CommandDefs.Count -gt 0) { [string]$fState.CommandDefs[0].Id } else { '' }
                & $surface.SetCommands $fState.CommandDefs $actId
            }.GetNewClosure()

            $syncWpfMain = {
                if ($fForm.IsDisposed -or $fState.Closing) { return }
                $ks = $null
                try { $ks = & $fGetKey } catch {}
                $hasKey = ($null -ne $ks -and [bool]$ks.HasKey)
                $maskedKey = if ($null -ne $ks -and $ks.PSObject.Properties['Masked']) { [string]$ks.Masked } else { '' }
                $prevTxt = if ($null -ne $fPrev) { [string]$fPrev.Text } else { '' }
                & $surface.SyncState ([bool]$fState.Connected) ([bool]$fStart.Enabled) ([bool]$fStop.Enabled) ([bool]$fHint.Enabled) ([bool]$fCancel.Enabled) ([bool]$fFast.Checked) ([bool]$fApprove.Enabled) ([bool]$fSlice.Enabled) ([bool]$fRestore.Enabled) ([string]$fStatus.Text) $prevTxt $hasKey $maskedKey
            }.GetNewClosure()

            $wpfSyncAction = [Action]{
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
    else { $Form.Add_Shown({ & $mountWpfMainHost }.GetNewClosure()) }

    $sessionSwitchHandler = [Microsoft.Win32.SessionSwitchEventHandler]{
        param($sender, $e)
        $null = $sender
        if ($null -ne $e -and $e.Reason -eq [Microsoft.Win32.SessionSwitchReason]::SessionLock) {
            if ($Form.IsDisposed -or $state.Closing) { return }
            try {
                if ($Form.InvokeRequired) { [void]$Form.BeginInvoke($handleSessionLock) }
                else { & $handleSessionLock }
            } catch {}
        }
    }.GetNewClosure()
    try { [Microsoft.Win32.SystemEvents]::add_SessionSwitch($sessionSwitchHandler) } catch {}

    $Form.Add_FormClosed({
        $state.Closing = $true
        $autoQuestionsTimer.Stop()
        $autoQuestionsTimer.Dispose()
        $state.AutoQuestionsTimer = $null
        try { [Microsoft.Win32.SystemEvents]::remove_SessionSwitch($sessionSwitchHandler) } catch {}
        $poll.Stop()
        $hotkey.Unregister()
        [Windows.Forms.Application]::RemoveMessageFilter($hotkey)
        $hotkey.Dispose()
        if ($state.EmotionForm -and -not $state.EmotionForm.IsDisposed) { & $state.EmotionForm.Close; $state.EmotionForm = $null }
        if ($state.KnowledgeForm -and -not $state.KnowledgeForm.IsDisposed) { & $state.KnowledgeForm.Close; $state.KnowledgeForm = $null }
        if ($state.WpfElementHost -and -not $state.WpfElementHost.IsDisposed) { try { $state.WpfElementHost.Dispose() } catch {}; $state.WpfElementHost = $null }
        & $terminate 'okno zamknięte'
        $poll.Dispose()
        & $wpfNotice.Close
        $popup.Close()
        $popup.Dispose()
    }.GetNewClosure())
    # Start the desktop session after the window is visible. Reuse the normal
    # start handler so key checks and fast-mode consent remain in force.
    if ($isDesktop -and $DesktopMode -eq 'Live') {
        $Form.Add_Shown({ & $start }.GetNewClosure())
    }
    $poll.Start()
}
