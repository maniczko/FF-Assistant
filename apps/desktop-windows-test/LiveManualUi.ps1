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
        [switch]$AllowLive
    )
    $worker = Join-Path $Root 'integration\live-manual.mjs'
    $isLive = [bool]$AllowLive
    $state = [pscustomobject]@{
        Process = $null
        PendingLine = $null
        Connected = $false
        AwaitingConnection = $false
        Stopping = $false
        StopDeadlineUtc = [DateTime]::MinValue
        StartDeadlineUtc = [DateTime]::MinValue
        Closing = $false
        LastAnswer = ''
        LastHintJobId = ''
        ActiveHint = $false
        PendingJobId = ''
        CancelRequested = $false
        LastHeartbeatUtc = [DateTime]::UtcNow
        LastHeartbeatCount = 0
    }

    # Native WM_HOTKEY (Ctrl+Alt+7). Hotkey registration is explicit and scoped to
    # a running connected session; it is unregistered on Stop/exit. Logitech
    # Options+ may send this key combination, but Options+ isn't modified here.
    if (-not ('FfLiveHotkeyFilter' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public sealed class FfLiveHotkeyFilter : IMessageFilter, IDisposable {
    const int WM_HOTKEY = 0x0312;
    const uint MOD_ALT = 0x0001, MOD_CONTROL = 0x0002;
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
        registered = RegisterHotKey(hwnd, HOTKEY_ID, MOD_ALT | MOD_CONTROL, 0x37);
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
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000000; return p; }
    }
}
'@ -ReferencedAssemblies @('System.Windows.Forms','System.Drawing') -ErrorAction Stop
    }

    $btnStart = New-Object Windows.Forms.Button
    $btnStart.Name = 'FfLiveStartButton'
    $btnStart.Text = if ($isLive) {'Uruchom Live'} else {'Uruchom demo'}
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

    # The popup is a child of the SAME application, not a separate tray program.
    $popup = New-Object FfLiveHintPopup
    $popup.Text = if ($isLive) {'Ff Assistant — podpowiedź Live'} else {'Ff Assistant — podpowiedź demo'}
    $popup.ClientSize = New-Object Drawing.Size(460,180)
    $popup.BackColor = [Drawing.Color]::FromArgb(28,27,37)
    $popup.ForeColor = [Drawing.Color]::White
    $popup.Font = New-Object Drawing.Font('Segoe UI',10)
    $popup.FormBorderStyle = 'FixedToolWindow'
    $popup.StartPosition = 'Manual'
    $popup.ShowInTaskbar = $false
    $popup.TopMost = $true
    $working = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $popup.Location = New-Object Drawing.Point(($working.Right - 475), ($working.Bottom - 240))
    $resultLabel = New-Object Windows.Forms.Label
    $resultLabel.Name = 'FfLiveHintText'
    $resultLabel.SetBounds(18,19,424,92)
    $resultLabel.Font = New-Object Drawing.Font('Segoe UI',11)
    $resultLabel.AutoEllipsis = $false
    $resultLabel.UseMnemonic = $false
    $resultLabel.ForeColor = [Drawing.Color]::White
    $resultLabel.Text = ''
    $sourceLabel = New-Object Windows.Forms.Label
    $sourceLabel.Name = 'FfLiveHintSource'
    $sourceLabel.SetBounds(18,112,424,16)
    $sourceLabel.Font = New-Object Drawing.Font('Segoe UI',8)
    $sourceLabel.ForeColor = [Drawing.Color]::FromArgb(175,171,187)
    $sourceLabel.Text = ''
    $copy = New-Object Windows.Forms.Button
    $copy.Name = 'FfLiveCopyButton'
    $copy.Text = 'Kopiuj'
    $copy.SetBounds(18,134,104,32)
    $close = New-Object Windows.Forms.Button
    $close.Text = 'Zamknij'
    $close.SetBounds(338,134,104,32)
    foreach ($button in @($copy,$close)) {
        $button.FlatStyle = 'Flat'
        $button.ForeColor = [Drawing.Color]::White
        $button.BackColor = [Drawing.Color]::FromArgb(54,44,74)
        $button.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(102,87,132)
    }
    $popup.Controls.AddRange(@($resultLabel,$sourceLabel,$copy,$close))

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

    $terminate = {
        param([string]$why = 'stopped')
        $hotkey.Unregister()
        if ($null -ne $state.Process) {
            $p = $state.Process
            $state.Process = $null
            try { if (-not $p.HasExited) { $p.Kill() } } catch {}
            try { $p.Dispose() } catch {}
        }
        $state.PendingLine = $null
        $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        $state.LastHeartbeatCount = 0
        $btnCancel.Enabled = $false
        $resultLabel.Text = ''
        $popup.Hide()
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
        if (-not $state.Connected -or $state.Stopping) { return }
        $idx = $selector.SelectedIndex
        if ($idx -lt 0 -or $idx -ge $commands.Count) { return }
        if (& $sendCommand ('hint ' + $commands[$idx])) {
            $Status.Text = 'LIVE: przygotowuję podpowiedź…'
        } else {
            $Status.Text = 'LIVE: nie udało się wysłać polecenia.'
        }
    }.GetNewClosure()

    $start = {
        if ($null -ne $state.Process) { return }
        if (-not (Test-Path -LiteralPath $worker -PathType Leaf)) {
            $Status.Text = 'LIVE: brakuje modułu Node.js. Niczego nie wysłano.'
            return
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
            $psi.Arguments = '"' + $worker + '" ' + $(if ($isLive) {'--live --consent --send-to-openai'} else {'--demo'})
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
            if (-not $isLive) {
                # Demo child cannot inherit production Fireflies/OpenAI secrets.
                foreach ($name in @('FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY')) {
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
            $Status.Text = 'LIVE: nawiązuję sesję ' + $(if($isLive){'Fireflies…'}else{'demonstracyjną…'})
        } catch {
            & $terminate 'nie uruchomiono workera; brak połączenia.'
        }
    }.GetNewClosure()

    $stop = {
        if ($null -eq $state.Process) { return }
        $hotkey.Unregister()
        $state.Connected = $false
        $state.Stopping = $true
        $btnHint.Enabled = $false
        $btnCancel.Enabled = $false
        $state.ActiveHint = $false
        $state.PendingJobId = ''
        $state.CancelRequested = $false
        $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
        $popup.Hide()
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
    $btnCancel.Add_Click({
        if ($state.Connected -and $state.ActiveHint -and -not $state.CancelRequested -and (& $sendCommand 'cancel')) {
            # Once the user cancels, do not show a concurrently arriving hint.ready.
            $state.CancelRequested = $true
            $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
            $resultLabel.Text = ''
            $popup.Hide()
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
    $close.Add_Click({ $popup.Hide() }.GetNewClosure())
    $popup.Add_FormClosing({
        if (-not $state.Closing) { $_.Cancel = $true; $popup.Hide() }
    }.GetNewClosure())

    # Poll completed async line reads only. No blocking ReadLine/WaitForExit in the
    # WinForms UI thread. At most eight messages per tick to avoid UI starvation.
    $poll = New-Object Windows.Forms.Timer
    $poll.Interval = 100
    $poll.Add_Tick({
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
                if ($line.Length -lt 2 -or $line.Length -gt 8192) { throw 'Invalid JSON line length' }
                $msg = ConvertFrom-Json -InputObject $line -ErrorAction Stop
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
                        # A disconnected session must never leave an old hint visible/copyable.
                        $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $resultLabel.Text = ''
                        $popup.Hide()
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
                } elseif ($msg.type -eq 'hint.started') {
                    if (($msg.commandId -notin $commands) -or
                        ($msg.requestNumber -isnot [int] -and $msg.requestNumber -isnot [long]) -or
                        ($msg.requestNumber -lt 1) -or ($msg.requestNumber -gt 20) -or
                        ([string]$msg.jobId -notmatch '^manual-[1-9][0-9]{0,4}$')) {
                        throw 'Invalid hint.started'
                    }
                    if (-not $state.Stopping -and $state.Connected) {
                        if ($state.ActiveHint) { throw 'Unexpected overlapping accepted job' }
                        $state.ActiveHint = $true
                        $state.PendingJobId = [string]$msg.jobId
                        $state.CancelRequested = $false
                        $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        $popup.Hide()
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
                        ([string]$msg.origin -ne $(if($isLive){'openai-manual'}else{'synthetic-fixture-only'}))) {
                        throw 'Invalid hint response'
                    }
                    # Reject even correctly formatted output unless its request is still
                    # active and not cancelled by the user. A late result is not UI state.
                    if (-not $state.ActiveHint -or [string]$msg.jobId -ne $state.PendingJobId) {
                        $Status.Text = 'LIVE: odrzucono spóźnioną odpowiedź.'
                    } elseif ($state.CancelRequested) {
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
                        $state.LastHintJobId = [string]$msg.jobId
                        $resultLabel.Text = $state.LastAnswer
                        $sourceLabel.Text = 'Fragment: +' + ([int][Math]::Round([double]$msg.sourceEndSeconds)).ToString() + ' s  |  rewizja ' + [string]$msg.sourceRevision
                        $popup.Show()
                        $Status.Text = 'LIVE: odpowiedź gotowa. Kliknij Kopiuj, aby skopiować tekst.'
                    }
                } elseif ($msg.type -eq 'hint.error' -or $msg.type -eq 'command.error') {
                    # A second hotkey press can yield 'busy' while the first job is
                    # still running. Keep Cancel enabled for that original job.
                    $allowed = @('ai_disabled','busy','cooldown','quota_exceeded','empty_context','not_ready','stale_context','cancelled','ai_unavailable','command_failed','unknown_command','invalid_command','oversized_command','budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable')
                    $code = [string]$msg.code
                    if ($code -notin $allowed) { $code = 'unknown_error' }
                    $errorText = if ($errorMessages.ContainsKey($code)) { $errorMessages[$code] } else { $errorMessages['unknown_error'] }
                    $errorJobId = [string]$msg.jobId
                    $appliesToActive = $errorJobId -and $state.ActiveHint -and $errorJobId -eq $state.PendingJobId
                    if ($appliesToActive) {
                        $state.ActiveHint = $false
                        $state.PendingJobId = ''
                        $state.CancelRequested = $false
                        $btnCancel.Enabled = $false
                        $Status.Text = 'LIVE: ' + $errorText
                    } elseif ($code -eq 'busy' -and $state.ActiveHint) {
                        $Status.Text = 'LIVE: poprzednia podpowiedź jest nadal przygotowywana. Możesz ją anulować.'
                    } elseif (-not $errorJobId -and -not $state.ActiveHint) {
                        $Status.Text = 'LIVE: ' + $errorText
                    }
                } elseif ($msg.type -eq 'hint.invalidate') {
                    if ($state.LastHintJobId -and [string]$msg.jobId -eq $state.LastHintJobId) {
                        $state.LastAnswer = ''
                        $state.LastHintJobId = ''
                        $resultLabel.Text = ''
                        $sourceLabel.Text = ''
                        $popup.Hide()
                        $Status.Text = 'LIVE: podpowiedź nieaktualna po zmianie transkrypcji. Kopiowanie zablokowane.'
                    }
                } elseif ($msg.type -eq 'session.action' -or $msg.type -eq 'transcript.meta') {
                    # Only operational metadata. Never show raw transcript text.
                    if ($msg.type -eq 'session.action' -and $msg.action -eq 'cancel' -and $msg.accepted -eq $true) {
                        $state.LastAnswer = ''
        $state.LastHintJobId = ''
        $sourceLabel.Text = ''
                        $resultLabel.Text = ''
                        $popup.Hide()
                        $Status.Text = 'LIVE: anulowanie przyjęte; sesja nadal aktywna.'
                    }
                } else {
                    throw 'Unknown event'
                }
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
        $poll.Stop(); $poll.Dispose()
        $hotkey.Unregister()
        [Windows.Forms.Application]::RemoveMessageFilter($hotkey)
        $hotkey.Dispose()
        & $terminate 'okno zamknięte'
        $popup.Close()
        $popup.Dispose()
    }.GetNewClosure())
    $poll.Start()
}
