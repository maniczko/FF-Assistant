#requires -Version 5.1
<#
FF-102/108 Windows TEST integration: one explicit, bounded manual Live session.
Default = synthetic demo; real Fireflies/OpenAI requires -AllowLive on the launcher,
three environment secrets, and a fresh YES confirmation before each session.
No automatic capture on startup, no clipboard reads, no microphone, no audio.
The legacy/v4-recovered-candidate source tree is never changed by this module.
#>

function Register-FfLiveManualUi {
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
        LastHintJobId = ''
        ActiveHint = $false
        PendingJobId = ''
        CancelRequested = $false
        LastHeartbeatUtc = [DateTime]::UtcNow
        LastHeartbeatCount = 0
        FastPollUntil = [DateTime]::MinValue
        ExportTask = $null
        DesktopRequest = ''
        ApprovalId = ''
    }

    # Native WM_HOTKEY (Ctrl+Alt+7). Hotkey registration is explicit and scoped to
    # a running connected session; it is unregistered on Stop/exit. Logitech
    # Options+ may send this key combination, but Options+ isn't modified here.
    if (-not ('FfLiveHotkeyFilter' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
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
    public event EventHandler Pressed;
    public FfLiveHotkeyFilter(IntPtr h) { hwnd = h; }
    public bool Register() {
        if (registered) return true;
        registered = RegisterHotKey(hwnd, HOTKEY_ID, MOD_ALT | MOD_CONTROL | MOD_NOREPEAT, 0x37);
        return registered;
    }
    public void Unregister() {
        if (registered) { UnregisterHotKey(hwnd, HOTKEY_ID); registered = false; }
    }
    public bool PreFilterMessage(ref Message m) {
        if (registered && m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID) {
            EventHandler h = Pressed;
            if (h != null) h(this, EventArgs.Empty);
            return true;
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
    public bool IsShown { get { return IsHandleCreated && IsWindowVisible(Handle); } }
    // Prepare once at application startup; later visibility changes use native no-activate.
    // Use IsShown for native visibility: Control.Visible is not the source of truth here.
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
'@ -ReferencedAssemblies @('System.Windows.Forms','System.Drawing') -ErrorAction Stop
    }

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
    $commands = @('answer-short','ask-risk','next-step')
    $commandNames = @('Odpowiedz krótko','Dopytaj o ryzyko','Ustal konkret')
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
    foreach ($label in $commandNames) { [void]$selector.Items.Add($label) }
    $selector.SelectedIndex = 0
    $Form.Controls.Add($selector)
    $approve = New-Object Windows.Forms.Button
    $approve.Name = 'FfDesktopApprove'
    $approve.Text = if ($DesktopMode -eq 'Live') {'Wyślij do OpenAI'} else {'Zatwierdź test'}
    $approve.SetBounds(490,475,174,34)
    $approve.Anchor = 'Bottom, Right'
    $approve.Visible = $isDesktop
    $approve.Enabled = $false
    if ($isDesktop) {
        $btnStart.Text = 'Uruchom Desktop'
        $Form.Controls.Add($approve)
    }

    # One in-process window; opening its full view never requests another API call.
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
    $header.Add_MouseDown({if($_.Button -eq [Windows.Forms.MouseButtons]::Left){$popup.BeginDrag()}}.GetNewClosure())
    $popup.Add_MouseUp({Save-FfWidgetLocation $popup -Desktop:$isDesktop}.GetNewClosure())
    $popup.Add_LocationChanged({if($popup.IsShown){Save-FfWidgetLocation $popup -Desktop:$isDesktop}}.GetNewClosure())
    $popup.Add_KeyDown({if($_.KeyCode -eq [Windows.Forms.Keys]::Escape){$popup.Dismiss()}}.GetNewClosure())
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
    # The main window uses ShowDialog(). Preparing the popup before that call
    # makes WinForms disable it as another top-level window for the entire modal
    # session. Create/show its handle only after the main dialog has opened.
    if ($Form.Visible) { $popup.Prepare() }
    else { $Form.Add_Shown({ $popup.Prepare() }.GetNewClosure()) }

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
        ai_timeout = 'OpenAI nie odpowiedziało w limicie czasu. Spróbuj ponownie.'
        ai_disabled = 'Analiza AI jest wyłączona w tej sesji.'
        budget_unavailable = 'Lokalny licznik kosztów jest niedostępny. Żądanie wstrzymane.'
        budget_rate_limit = 'Osiągnięto limit zapytań. Spróbuj później.'
        budget_cost_limit = 'Osiągnięto limit kosztów spotkania lub dnia.'
        budget_input_too_large = 'Fragment jest za długi dla bezpiecznej rezerwacji kosztu.'
        pricing_unavailable = 'Brak aktualnego cennika modelu. Analiza wstrzymana.'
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
        if (-not $measure -or -not $id -or -not $traces.ContainsKey($id)) { return }
        $watch = $traces[$id]
        $traces.Remove($id)
        try {
            $row = [ordered]@{
                operation_id = $id; mode = $latencyMode; outcome = $outcome
                click_to_capture_ms = $null; capture_ms = $null; restore_ms = $null
                worker_to_snapshot_ms = $null; snapshot_ms = $null
                generation_ms = $null; worker_ms = $null; bridge_ms = $null
                present_ms = $null; click_to_widget_ms = $null
                click_to_terminal_ms = [Math]::Round($watch.Elapsed.TotalMilliseconds, 3)
            }
            foreach ($key in @('capture_ms','context_ms','worker_to_snapshot_ms','snapshot_ms','generation_ms','worker_ms','api_attempts','input_tokens','output_tokens')) {
                if ($null -eq $timing) { break }
                $value = $timing.$key
                if (($value -is [double] -or $value -is [decimal] -or $value -is [int] -or $value -is [long]) -and
                    $value -ge 0 -and $value -le 120000) { $row[$key] = [Math]::Round([double]$value, 3) }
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
        if ($isDesktop) {
            $state.DesktopRequest = ''
            $state.ApprovalId = ''
            $DesktopPreview.Clear()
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
        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        $state.LastHeartbeatCount = 0
        $btnCancel.Enabled = $false
        $resultLabel.Text = ''
        $popup.Dismiss()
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
        if (-not $command -or $command.Length -gt 100) { return $false }
        try {
            if ($state.Process.HasExited) { return $false }
            $state.Process.StandardInput.WriteLine($command)
            $state.Process.StandardInput.Flush()
            return $true
        } catch { return $false }
    }.GetNewClosure()

    $ask = {
        if (-not $state.Connected -or $state.Stopping -or $state.DesktopRequest) { return }
        $idx = $selector.SelectedIndex
        if ($idx -lt 0 -or $idx -ge $commands.Count) { return }
        $command = 'hint ' + $commands[$idx]
        $id = ''
        if ($isDesktop -or ($measure -and $traces.Count -lt 32)) {
            $id = [Guid]::NewGuid().ToString('N')
            if ($measure) { $traces[$id] = [Diagnostics.Stopwatch]::StartNew() }
            $command += ' ' + $id
        }
        if (& $sendCommand $command) {
            if ($isDesktop) {
                $state.DesktopRequest = $id
                $state.LastAnswer = ''
                $state.LastHintJobId = ''
                if ($state.FullForm -and !$state.FullForm.IsDisposed) { $state.FullForm.Close(); $state.FullForm = $null }
                $sourceLabel.Text = ''
                $resultLabel.Text = 'Pobieranie transkrypcji…'
                $Status.Text = $resultLabel.Text
                $copy.Enabled = $false
                $full.Enabled = $false
                $btnCancel.Enabled = $true
                $btnHint.Enabled = $false
                $popup.Present()
            }
            if ($ActivePollMs -lt 100) {
                $poll.Interval = $ActivePollMs
                $state.FastPollUntil = [DateTime]::UtcNow.AddSeconds(30)
            }
            $Status.Text = 'LIVE: przygotowuję podpowiedź…'
        } else {
            & $finishTrace $id 'no_result' $null $null $null
            $Status.Text = 'LIVE: nie udało się wysłać polecenia.'
        }
    }.GetNewClosure()

    $start = {
        if ($null -ne $state.Process) { return }
        if ($DesktopMode -eq 'Live' -and [string]::IsNullOrWhiteSpace($env:OPENAI_API_KEY)) {
            $Status.Text = 'Brak klucza OpenAI w środowisku użytkownika.'
            return
        }
        if (-not (Test-Path -LiteralPath $worker -PathType Leaf)) {
            $Status.Text = 'LIVE: brakuje modułu Node.js. Niczego nie wysłano.'
            return
        }
        if ($isOpenAITest) {
            if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('OPENAI_API_KEY','Process'))) {
                $Status.Text = 'TEST OpenAI: brak klucza w środowisku procesu.'
                return
            }
            $answer = [Windows.Forms.MessageBox]::Show('Tryb wyśle przykładowy tekst do OpenAI po kliknięciu Podpowiedz. Zapytanie może być płatne. Uruchomić test?', 'Ff Assistant - test OpenAI', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Information)
            if ($answer -ne [Windows.Forms.DialogResult]::Yes) { $Status.Text = 'TEST OpenAI: anulowano.'; return }
        }
        if ($isLive) {
            foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY')) {
                if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name,'Process'))) {
                    $Status.Text = 'LIVE: brak wymaganych kluczy/ID spotkania w środowisku procesu.'
                    return
                }
            }
            $text = 'LIVE może odbierać transkrypcję wybranego spotkania i wysyłać jej fragmenty do OpenAI WYŁĄCZNIE po naciśnięciu Podpowiedz lub Ctrl+Alt+7. Potwierdź uprawnienia i zgody na analizę spotkania. Rozpocząć sesję?'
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
            if (-not $isLive -and -not $isOpenAITest -and $DesktopMode -ne 'Live') {
                # Demo child cannot inherit production Fireflies/OpenAI secrets.
                foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY')) {
                    if ($psi.EnvironmentVariables.ContainsKey($name)) { $psi.EnvironmentVariables.Remove($name) }
                }
            }
            if ($isOpenAITest -or $isDesktop) {
                foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID')) {
                    if ($psi.EnvironmentVariables.ContainsKey($name)) { $psi.EnvironmentVariables.Remove($name) }
                }
            }
            $p = [Diagnostics.Process]::Start($psi)
            if (-not $p) { throw 'Unable to start worker' }
            $state.Process = $p
            $state.PendingLine = $p.StandardOutput.ReadLineAsync()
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
            $DesktopPreview.Clear()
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
        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
        $popup.Dismiss()
        $btnStop.Enabled = $false
        $Status.Text = 'LIVE: zatrzymuję…'
        $state.StopDeadlineUtc = [DateTime]::UtcNow.AddSeconds(2)
        try {
            $state.Process.StandardInput.WriteLine('stop')
            $state.Process.StandardInput.Flush()
        } catch { & $terminate 'zatrzymano' }
    }.GetNewClosure()

    $btnStart.Add_Click({ & $start }.GetNewClosure())
    $btnHint.Add_Click({ & $ask }.GetNewClosure())
    $btnStop.Add_Click({ & $stop }.GetNewClosure())
    $approve.Add_Click({
        $id = $state.ApprovalId
        if ($id -and (& $sendCommand ('decide ' + $id + ' approve'))) {
            $state.ApprovalId = ''
            $approve.Enabled = $false
            $DesktopPreview.Clear()
            $resultLabel.Text = 'Analiza…'
            $Status.Text = $resultLabel.Text
        }
    }.GetNewClosure())
    $btnCancel.Add_Click({
        if ($isDesktop -and $state.DesktopRequest -and (& $sendCommand 'cancel')) {
            $state.CancelRequested = $true
            $state.ApprovalId = ''
            $DesktopPreview.Clear()
            $approve.Enabled = $false
            $btnCancel.Enabled = $false
            $resultLabel.Text = ''
            $popup.Dismiss()
            $Status.Text = 'Anulowanie…'
            return
        }
        if ($state.Connected -and $state.ActiveHint -and -not $state.CancelRequested -and (& $sendCommand 'cancel')) {
            # Once the user cancels, do not show a concurrently arriving hint.ready.
            $state.CancelRequested = $true
            $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
            $resultLabel.Text = ''
            $popup.Dismiss()
            $btnCancel.Enabled = $false
            $Status.Text = 'LIVE: anuluję bieżącą podpowiedź…'
        }
    }.GetNewClosure())
    $hotkey.add_Pressed(({ & $ask }.GetNewClosure()))
    $copy.Add_Click({
        if ($state.LastAnswer) {
            try { [Windows.Forms.Clipboard]::SetText($state.LastAnswer); $Status.Text = 'LIVE: skopiowano podpowiedź.' } catch {
                $Status.Text = 'LIVE: kopiowanie nie powiodło się.'
            }
        }
    }.GetNewClosure())
    $pin.Add_Click({$popup.TopMost = -not $popup.TopMost;$pin.Text=if($popup.TopMost){'Odepnij'}else{'Przypnij'}}.GetNewClosure())
    $full.Add_Click({
        if (-not $state.LastAnswer) { return }
        if ($state.FullForm -and -not $state.FullForm.IsDisposed) { $state.FullForm.Activate();return }
        $window=New-Object Windows.Forms.Form;$state.FullForm=$window
        $window.Text='Ff Assistant - wynik';$window.Size=New-Object Drawing.Size(660,480);$window.StartPosition='CenterScreen'
        $window.BackColor=[Drawing.Color]::FromArgb(20,21,39);$window.ForeColor=[Drawing.Color]::White
        $caption=New-Object Windows.Forms.Label;$caption.Text=$header.Text + '  |  ' + $sourceLabel.Text;$caption.SetBounds(20,18,600,30)
        $details=New-Object Windows.Forms.TextBox;$details.Multiline=$true;$details.ReadOnly=$true;$details.ScrollBars='Vertical';$details.SetBounds(20,55,600,320)
        $details.Anchor='Top,Bottom,Left,Right';$details.BackColor=[Drawing.Color]::FromArgb(29,30,54);$details.ForeColor=[Drawing.Color]::White;$details.Font=New-Object Drawing.Font('Segoe UI',11)
        $details.Text=$state.LastAnswer
        $note=New-Object Windows.Forms.Label;$note.Text='Dostępny jest wyłącznie wynik otrzymany z bieżącego przetwarzania.';$note.SetBounds(20,385,600,25);$note.Anchor='Bottom,Left'
        $copyFull=New-Object Windows.Forms.Button;$copyFull.Text='Kopiuj tekst';$copyFull.SetBounds(20,415,120,30);$copyFull.Anchor='Bottom,Left'
        $copyFull.Add_Click({if($state.LastAnswer){$copy.PerformClick()}}.GetNewClosure())
        $window.Controls.AddRange(@($caption,$details,$note,$copyFull));$window.Show()
    }.GetNewClosure())
    $close.Add_Click({ $popup.Dismiss() }.GetNewClosure())
    $popup.Add_FormClosing({
        if (-not $state.Closing) { $_.Cancel = $true; $popup.Dismiss() }
    }.GetNewClosure())

    # Poll completed async line reads only. No blocking ReadLine/WaitForExit in the
    # WinForms UI thread. At most eight messages per tick to avoid UI starvation.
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
        $p = $state.Process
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
        for ($i = 0; $i -lt 8 -and $null -ne $state.PendingLine -and $state.PendingLine.IsCompleted; $i++) {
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
                        if (-not $hotkey.Register()) {
                            $Status.Text = 'LIVE: sesja gotowa. Skrót Ctrl+Alt+7 jest zajęty — kliknij Podpowiedź.'
                        } else {
                            $Status.Text = 'LIVE: sesja gotowa. Kliknij Podpowiedź lub Ctrl+Alt+7.'
                        }
                    } else {
                        $state.Connected = $false
                        foreach ($id in @($traces.Keys)) { & $finishTrace $id 'no_result' $null $null $null }
                        $poll.Interval = 100
                        # A disconnected session must never leave an old hint visible/copyable.
                        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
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
                } elseif ($isDesktop -and $msg.type -eq 'desktop.preview') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and
                        !$state.CancelRequested -and !$state.Stopping -and
                        [string]$msg.approvalId -match '^[0-9a-f-]{36}$' -and
                        $msg.context -is [string] -and $msg.context.Length -gt 0 -and $msg.context.Length -le 3000) {
                        $state.ApprovalId = [string]$msg.approvalId
                        $DesktopPreview.Text = $msg.context.Replace("`n", "`r`n")
                        $approve.Enabled = $true
                        $resultLabel.Text = 'Sprawdź fragment w oknie FF Assistant.'
                        $notices = @{ clipboard_not_restored='Uwaga: nie przywrócono poprzedniej zawartości schowka.'; focus_not_restored='Uwaga: nie przywrócono poprzednio aktywnego okna.'; previous_state_recovered='Przywrócono stan Fireflies po przerwanej operacji.' }
                        if ($msg.notice -is [string] -and $notices.ContainsKey([string]$msg.notice)) { $resultLabel.Text = $resultLabel.Text + ' ' + $notices[[string]$msg.notice] }
                        $Status.Text = $resultLabel.Text
                        $popup.Present()
                    }
                } elseif ($isDesktop -and $msg.type -eq 'desktop.error') {
                    if ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest) {
                        $state.DesktopRequest = ''
                        $state.ApprovalId = ''
                        $state.PendingJobId = ''
                        $state.ActiveHint = $false
                        $state.CancelRequested = $false
                        $DesktopPreview.Clear()
                        $approve.Enabled = $false
                        $btnCancel.Enabled = $false
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                        $friendly = @{
                            fireflies_not_running='Uruchom Fireflies Desktop.'
                            no_active_recording='Rozpocznij nagrywanie w Fireflies.'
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
                            restore_unconfirmed='Nie potwierdzono przywrócenia pastylki Fireflies. Nic nie wysłano. Sprawdź Fireflies i w razie potrzeby zwiń panel przyciskiem Notes.'
                            user_changed='Stan Fireflies zmienił się w trakcie odczytu. Zmiana została zachowana, nic nie wysłano. Spróbuj ponownie.'
                            panel_state_unknown='Nie rozpoznano stanu pastylki Fireflies. Niczego nie zmieniono.'
                            expand_failed='Nie udało się otworzyć panelu Fireflies.'
                            tab_switch_failed='Nie udało się przełączyć Fireflies na Transcript.'
                            clipboard_rich_content='Schowek zawiera obraz lub pliki. Pominięto kopiowanie przez schowek, aby ich nie nadpisać.'
                            journal_unavailable='Nie można zapisać danych odzyskiwania. Niczego w Fireflies nie zmieniono.'
                            source_unconfirmed='Nie udało się potwierdzić obszaru transkrypcji.'
                            capture_timeout='Fireflies nie odpowiedział w limicie czasu.'
                            capture_unavailable='Nie udało się odczytać transkrypcji.'
                            privacy_denied='Zatwierdzenie wygasło.'
                        }
                        $code = [string]$msg.code
                        $message = if ($friendly.ContainsKey($code)) {$friendly[$code]} elseif ($errorMessages.ContainsKey($code)) {$errorMessages[$code]} else {$errorMessages.unknown_error}
                        $Status.Text = $message
                        $resultLabel.Text = $message
                        if ($code -eq 'cancelled') { $popup.Dismiss() } else { $popup.Present() }
                        & $finishTrace $traceId $code $msg.latency $arrived $null
                    }
                } elseif ($msg.type -eq 'hint.started') {
                    if (($msg.commandId -notin $commands) -or
                        ($msg.requestNumber -isnot [int] -and $msg.requestNumber -isnot [long]) -or
                        ($msg.requestNumber -lt 1) -or ($msg.requestNumber -gt 20) -or
                        ([string]$msg.jobId -notmatch '^manual-[1-9][0-9]{0,4}$')) {
                        throw 'Invalid hint.started'
                    }
                    if (-not $state.Stopping -and $state.Connected -and
                        (!$isDesktop -or ($state.DesktopRequest -and $msg.operationId -ceq $state.DesktopRequest -and !$state.CancelRequested))) {
                        if ($state.ActiveHint) { throw 'Unexpected overlapping accepted job' }
                        $state.ActiveHint = $true
                        $state.PendingJobId = [string]$msg.jobId
                        $state.CancelRequested = $false
                        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        $popup.Dismiss()
                        $copy.Enabled=$false;$full.Enabled=$false
                        $resultLabel.Text='Przygotowuję odpowiedź…';$popup.Present()
                        $btnCancel.Enabled = $true
                        $Status.Text = 'LIVE: przygotowuję odpowiedź. Anuluj przerwie tylko to żądanie.'
                    }
                } elseif ($msg.type -eq 'hint.ready') {
                    if (($msg.schemaVersion -ne 1) -or ($msg.stale -ne $false) -or
                        [string]::IsNullOrWhiteSpace([string]$msg.shortAnswer) -or
                        ([string]$msg.shortAnswer).Length -gt 500 -or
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
                    if ($isDesktop -and $desktopMatch) {
                        $state.DesktopRequest = ''
                        $btnHint.Enabled = $state.Connected -and !$state.Stopping
                    }
                    if (-not $state.ActiveHint -or [string]$msg.jobId -ne $state.PendingJobId -or !$desktopMatch) {
                        & $finishTrace $traceId 'no_result' $msg.latency $arrived $null
                        $Status.Text = 'LIVE: odrzucono spóźnioną odpowiedź.'
                    } elseif ($state.CancelRequested) {
                        & $finishTrace $traceId 'cancelled' $msg.latency $arrived $null
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: anulowana odpowiedź została odrzucona.'
                    } elseif (-not $state.Stopping -and $state.Connected) {
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $btnCancel.Enabled = $false
                        $state.LastAnswer = [string]$msg.shortAnswer
                        $copy.Enabled=$true;$full.Enabled=$true
                        $state.LastHintJobId = [string]$msg.jobId
                        $commandIndex = [Array]::IndexOf($commands,[string]$msg.commandId)
                        if ($commandIndex -ge 0) { $header.Text = $commandNames[$commandIndex] }
                        $resultLabel.Text = $state.LastAnswer
                        if ($isDesktop -and $state.LastAnswer.Length -gt 230) {
                            $lastSpace = $state.LastAnswer.LastIndexOf(' ',229)
                            if ($lastSpace -lt 150) { $lastSpace = 229 }
                            if ([char]::IsHighSurrogate($state.LastAnswer[$lastSpace-1])) { $lastSpace-- }
                            $resultLabel.Text = $state.LastAnswer.Substring(0,$lastSpace) + '…'
                        }
                        $sourceLabel.Text = 'Fragment: +' + ([int][Math]::Round([double]$msg.sourceEndSeconds)).ToString() + ' s  |  rewizja ' + [string]$msg.sourceRevision
                        if ($isDesktop) { $sourceLabel.Text = 'Fireflies Desktop' }
                        $popup.Present()
                        if ($null -ne $arrived) {
                            $presented = $traces[$traceId].Elapsed.TotalMilliseconds
                            $outcome = if ($popup.IsShown) {'shown'} else {'no_result'}
                            & $finishTrace $traceId $outcome $msg.latency $arrived $presented
                        }
                        $Status.Text = 'LIVE: odpowiedź gotowa. Kliknij Kopiuj, aby skopiować tekst.'
                    }
                } elseif ($msg.type -eq 'hint.error' -or $msg.type -eq 'command.error') {
                    # A second hotkey press can yield 'busy' while the first job is
                    # still running. Keep Cancel enabled for that original job.
                    $allowed = @('ai_disabled','busy','cooldown','quota_exceeded','empty_context','not_ready','stale_context','cancelled','ai_unavailable','ai_unauthorized','ai_timeout','command_failed','unknown_command','invalid_command','oversized_command','budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable')
                    $code = [string]$msg.code
                    if ($code -notin $allowed) { $code = 'unknown_error' }
                    $outcome = if ($code -eq 'cancelled') {'cancelled'} elseif ($code -eq 'ai_timeout') {'timeout'} else {'error'}
                    & $finishTrace $traceId $outcome $msg.latency $arrived $null
                    $errorText = if ($errorMessages.ContainsKey($code)) { $errorMessages[$code] } else { $errorMessages['unknown_error'] }
                    $errorJobId = [string]$msg.jobId
                    $appliesToActive = $errorJobId -and $state.ActiveHint -and $errorJobId -eq $state.PendingJobId
                    if ($appliesToActive) {
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: ' + $errorText
                        $copy.Enabled=$false;$full.Enabled=$false;$resultLabel.Text=$errorText;$popup.Present()
                    } elseif ($code -eq 'busy' -and $state.ActiveHint) {
                        $Status.Text = 'LIVE: poprzednia podpowiedź jest nadal przygotowywana. Możesz ją anulować.'
                    } elseif (-not $errorJobId -and -not $state.ActiveHint) {
                        $Status.Text = 'LIVE: ' + $errorText
                    }
                } elseif ($msg.type -eq 'hint.invalidate') {
                    if ($state.LastHintJobId -and [string]$msg.jobId -eq $state.LastHintJobId) {
                        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
                        $state.LastHintJobId = ''
                        $resultLabel.Text = ''
                        $sourceLabel.Text = ''
                        $popup.Dismiss()
                        $Status.Text = 'LIVE: podpowiedź nieaktualna po zmianie transkrypcji. Kopiowanie zablokowane.'
                        $copy.Enabled=$false;$full.Enabled=$false;$resultLabel.Text='Transkrypcja zmieniła się. Podpowiedź jest nieaktualna.';$popup.Present()
                    }
                } elseif ($msg.type -eq 'session.action' -or $msg.type -eq 'transcript.meta') {
                    # Only operational metadata. Never show raw transcript text.
                    if ($msg.type -eq 'session.action' -and $msg.action -eq 'cancel' -and $msg.accepted -eq $true) {
                        $state.LastAnswer = ''; if($state.FullForm -and -not $state.FullForm.IsDisposed){$state.FullForm.Close();$state.FullForm=$null}
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        $popup.Dismiss()
                        $Status.Text = 'LIVE: anulowanie przyjęte; sesja nadal aktywna.'
                    }
                } else {
                    throw 'Unknown event'
                }
                if ($poll.Interval -ne 100 -and -not $state.ActiveHint -and
                    $msg.type -in @('hint.ready','hint.error','command.error')) { $poll.Interval = 100 }
                if ($null -ne $state.Process) {
                    $state.PendingLine = $state.Process.StandardOutput.ReadLineAsync()
                }
            } catch {
                & $terminate 'niepoprawny komunikat workera'
                return
            }
        }
        if ($null -ne $state.Process -and $p.HasExited -and
            ($null -eq $state.PendingLine -or $state.PendingLine.IsCompleted)) {
            & $terminate 'worker zakończył pracę'
        }
    }.GetNewClosure())
    $Form.Add_FormClosed({
        $state.Closing = $true
        $poll.Stop()
        $hotkey.Unregister()
        [Windows.Forms.Application]::RemoveMessageFilter($hotkey)
        $hotkey.Dispose()
        & $terminate 'okno zamknięte'
        $poll.Dispose()
        $popup.Close()
        $popup.Dispose()
    }.GetNewClosure())
    $poll.Start()
}
