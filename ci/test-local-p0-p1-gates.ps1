#requires -Version 5.1
# Real Windows STA verification for FF-248 (ShutdownEvent), A-02 (Heartbeat <= 5 s),
# A-12 (Idle Node worker auto-restart with zero resend), and A-19 (Win32 clipboard sequence protection).
# Pure 7-bit ASCII source; zero network calls; zero paid API calls; isolated temp profile.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework

if (-not ('FfTestNtProcessControl' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class FfTestNtProcessControl {
    [DllImport("ntdll.dll", SetLastError = false)]
    public static extern int NtSuspendProcess(IntPtr processHandle);
    [DllImport("ntdll.dll", SetLastError = false)]
    public static extern int NtResumeProcess(IntPtr processHandle);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseClipboard();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr hMem);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalUnlock(IntPtr hMem);

    public static Thread ScheduleClipboardMutation(string text, int delayMs) {
        Thread t = new Thread(delegate() {
            Thread.Sleep(delayMs);
            for (int attempt = 0; attempt < 20; attempt++) {
                if (OpenClipboard(IntPtr.Zero)) {
                    try {
                        EmptyClipboard();
                        int bytes = (text.Length + 1) * 2;
                        IntPtr hGlobal = GlobalAlloc(0x0002u, (UIntPtr)bytes);
                        if (hGlobal != IntPtr.Zero) {
                            IntPtr ptr = GlobalLock(hGlobal);
                            if (ptr != IntPtr.Zero) {
                                try {
                                    Marshal.Copy(text.ToCharArray(), 0, ptr, text.Length);
                                    Marshal.WriteInt16(ptr, text.Length * 2, 0);
                                } finally {
                                    GlobalUnlock(hGlobal);
                                }
                                SetClipboardData(13u, hGlobal);
                            }
                        }
                    } finally {
                        CloseClipboard();
                    }
                    return;
                }
                Thread.Sleep(10);
            }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
        return t;
    }
}
"@
}

$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')

function Wait-UiCondition {
    param(
        [scriptblock]$Condition,
        [string]$Label,
        [double]$TimeoutSeconds = 12.0,
        [ref]$MaxPumpMs = ([ref]0.0)
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        $pSw = [System.Diagnostics.Stopwatch]::StartNew()
        [System.Windows.Forms.Application]::DoEvents()
        $pSw.Stop()
        if ($pSw.Elapsed.TotalMilliseconds -gt $MaxPumpMs.Value) {
            $MaxPumpMs.Value = $pSw.Elapsed.TotalMilliseconds
        }
        if (& $Condition) { return $sw.Elapsed.TotalSeconds }
        Start-Sleep -Milliseconds 35
    }
    throw ('Timeout waiting for: ' + $Label + ' (' + [math]::Round($sw.Elapsed.TotalSeconds, 2) + 's)')
}

function New-TestHostForm {
    $f = New-Object Windows.Forms.Form
    $f.ClientSize = New-Object Drawing.Size(820, 560)
    $f.ShowInTaskbar = $false
    $f.Opacity = 0
    $st = New-Object Windows.Forms.Label
    $pv = New-Object Windows.Forms.TextBox
    $pv.Multiline = $true
    $f.Controls.AddRange(@($st, $pv))
    return @{ Form = $f; Status = $st; Preview = $pv }
}

function Stop-TestHostForm {
    param($HostObj)
    if ($null -eq $HostObj) { return }
    try {
        if ($null -ne $HostObj.Form -and -not $HostObj.Form.IsDisposed) {
            $HostObj.Form.Close()
            [System.Windows.Forms.Application]::DoEvents()
            $HostObj.Form.Dispose()
        }
    } catch {}
}

$tmpBase = Join-Path ([IO.Path]::GetTempPath()) ('ff-p0-p1-gates-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpBase)
$savedEnv = @{}
foreach ($k in @('LOCALAPPDATA', 'OPENAI_API_KEY', 'FIREFLIES_API_KEY', 'NOTION_API_KEY', 'FF_P0_TECHNICAL', 'FF_CAPTURE_PASSIVE', 'FF_STREAM_DECK_SUGGESTIONS', 'FF_SUGGESTION_PROFILE_FILE', 'FF_LIVE_BUDGET_FILE', 'FF_LIVE_LEDGER_FILE')) {
    $savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
}

try {
    $env:LOCALAPPDATA = $tmpBase
    $env:FF_CAPTURE_PASSIVE = '0'
    $env:FF_STREAM_DECK_SUGGESTIONS = '0'
    $env:FF_SUGGESTION_PROFILE_FILE = Join-Path $tmpBase 'suggestion-profile.json'
    $env:FIREFLIES_API_KEY = ''
    $env:NOTION_API_KEY = ''
    $budgetObj = Get-Content -LiteralPath (Join-Path $root 'config\live-budget-default.json') -Raw | ConvertFrom-Json
    $futureUntil = [DateTime]::UtcNow.AddDays(14).ToString('yyyy-MM-dd')
    if ($budgetObj.pricing) { $budgetObj.pricing.validUntil = $futureUntil }
    if ($budgetObj.additionalPricing) {
        foreach ($ap in $budgetObj.additionalPricing) { $ap.validUntil = $futureUntil }
    }
    $tmpBudgetPath = Join-Path $tmpBase 'live-budget-test.json'
    [IO.File]::WriteAllText($tmpBudgetPath, ($budgetObj | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    $env:FF_LIVE_BUDGET_FILE = $tmpBudgetPath
    $env:FF_LIVE_LEDGER_FILE = Join-Path $tmpBase 'live-ledger-test.json'

    # -------------------------------------------------------------------------
    # 1. A-02: Real wall-clock heartbeat hang detection (<= 5 s) & recovery
    # -------------------------------------------------------------------------
    $env:FF_P0_TECHNICAL = '0'
    $env:OPENAI_API_KEY = ''
    $hA02 = New-TestHostForm
    $suspendedProc = $null
    try {
        $hA02.Form.Show()
        Register-FfLiveManualUi -Form $hA02.Form -Status $hA02.Status -Root $root -DesktopMode Demo -DesktopPreview $hA02.Preview
        $stA02 = & $hA02.Form.Tag.GetSessionState
        $startBtn = $hA02.Form.Controls.Find('FfLiveStartButton', $true)[0]
        if ($null -eq $stA02.Process) { $startBtn.PerformClick() }
        [void](Wait-UiCondition { $stA02.Connected -and $stA02.LastHeartbeatCount -ge 1 } 'A-02 initial heartbeat' 15.0)

        $procA02 = $stA02.Process
        if ($null -eq $procA02 -or $procA02.HasExited) { throw 'A-02 worker process missing' }
        $rcSusp = [FfTestNtProcessControl]::NtSuspendProcess($procA02.Handle)
        if ($rcSusp -ne 0) { throw ('A-02 NtSuspendProcess failed: ' + $rcSusp) }
        $suspendedProc = $procA02

        $maxPump = 0.0
        $detectSec = Wait-UiCondition { $stA02.HeartbeatWarning -eq $true } 'A-02 heartbeat warning on frozen worker' 7.0 ([ref]$maxPump)
        if ($detectSec -gt 5.0) {
            throw ('A-02 hang detection exceeded 5.0 s SLA: ' + [math]::Round($detectSec, 3) + ' s')
        }
        if ($stA02.Closing -or $hA02.Form.IsDisposed) { throw 'A-02 UI must stay alive during 4 s heartbeat warning' }
        if ($maxPump -gt 500.0) { throw ('A-02 UI pump froze while worker hung: maxPumpMs=' + [math]::Round($maxPump, 1)) }

        $hbCountBeforeResume = $stA02.LastHeartbeatCount
        $rcRes = [FfTestNtProcessControl]::NtResumeProcess($procA02.Handle)
        if ($rcRes -ne 0) { throw ('A-02 NtResumeProcess failed: ' + $rcRes) }
        $suspendedProc = $null

        $recoverSec = Wait-UiCondition { ($stA02.HeartbeatWarning -eq $false) -and ($stA02.LastHeartbeatCount -gt $hbCountBeforeResume) } 'A-02 heartbeat recovery after resume' 8.0
        Write-Output ('PASS A-02: real frozen Node worker detected in ' + [math]::Round($detectSec, 2) + 's (<=5s, UI maxPump=' + [math]::Round($maxPump, 1) + 'ms) and recovered in ' + [math]::Round($recoverSec, 2) + 's')
    } finally {
        if ($null -ne $suspendedProc) {
            try { [void][FfTestNtProcessControl]::NtResumeProcess($suspendedProc.Handle) } catch {}
        }
        Stop-TestHostForm $hA02
    }

    # -------------------------------------------------------------------------
    # 2. FF-248: Clean shutdown via named Win32 event Local\FfAssistant-P0-Shutdown
    # -------------------------------------------------------------------------
    $env:FF_P0_TECHNICAL = '1'
    $env:OPENAI_API_KEY = 'offline-placeholder-no-network-call'
    $h248 = New-TestHostForm
    try {
        $h248.Form.Show()
        Register-FfLiveManualUi -Form $h248.Form -Status $h248.Status -Root $root -DesktopMode Live -DesktopPreview $h248.Preview
        $st248 = & $h248.Form.Tag.GetSessionState
        $startBtn248 = $h248.Form.Controls.Find('FfLiveStartButton', $true)[0]
        if ($null -eq $st248.Process) { $startBtn248.PerformClick() }
        [void](Wait-UiCondition { $st248.Connected -and $null -ne $st248.Process -and -not $st248.Process.HasExited } 'FF-248 Live worker connected' 15.0)
        $workerPid248 = $st248.Process.Id

        $ev = $null
        $opened = [System.Threading.EventWaitHandle]::TryOpenExisting('Local\FfAssistant-P0-Shutdown', [ref]$ev)
        if (-not $opened -or $null -eq $ev) {
            throw 'FF-248 Local\FfAssistant-P0-Shutdown event was not created by Live host'
        }
        try {
            [void]$ev.Set()
            $shutdownSec = Wait-UiCondition { $st248.ShutdownRequested -and $h248.Form.IsDisposed } 'FF-248 form close on ShutdownEvent' 5.0
            [void]$ev.Reset()
        } finally {
            $ev.Dispose()
        }
        # Confirm child Node worker exited with 0 orphans
        [void](Wait-UiCondition {
            $pChk = Get-Process -Id $workerPid248 -ErrorAction SilentlyContinue
            return ($null -eq $pChk)
        } 'FF-248 worker process cleanup after ShutdownEvent' 6.0)
        Write-Output ('PASS FF-248: Local\FfAssistant-P0-Shutdown closed Live host in ' + [math]::Round($shutdownSec, 2) + 's with 0 orphan workers')
    } finally {
        Stop-TestHostForm $h248
    }

    # -------------------------------------------------------------------------
    # 3. A-12: Idle Node worker auto-restart with zero resent commands + busy guard
    # -------------------------------------------------------------------------
    $hA12 = New-TestHostForm
    try {
        $hA12.Form.Show()
        Register-FfLiveManualUi -Form $hA12.Form -Status $hA12.Status -Root $root -DesktopMode Live -DesktopPreview $hA12.Preview
        $stA12 = & $hA12.Form.Tag.GetSessionState
        $startBtnA12 = $hA12.Form.Controls.Find('FfLiveStartButton', $true)[0]
        if ($null -eq $stA12.Process) { $startBtnA12.PerformClick() }
        [void](Wait-UiCondition { $stA12.Connected -and $null -ne $stA12.Process -and -not $stA12.Process.HasExited } 'A-12 initial Live worker connected' 15.0)
        $pid1 = $stA12.Process.Id
        $stA12.WorkerRestartAt = [DateTime]::MinValue
        $triggersBefore = (& $hA12.Form.Tag.GetTriggerStats).Accepted

        # Kill idle Node worker -> must auto-restart with new PID and 0 resent commands
        $stA12.Process.Kill()
        $restartSec = Wait-UiCondition {
            $stA12.Connected -and $null -ne $stA12.Process -and -not $stA12.Process.HasExited -and $stA12.Process.Id -ne $pid1
        } 'A-12 idle Node worker auto-restart' 15.0
        $pid2 = $stA12.Process.Id
        $triggersAfter = (& $hA12.Form.Tag.GetTriggerStats).Accepted
        if ($triggersAfter -ne $triggersBefore) {
            throw ('A-12 unexpected resent triggers after restart: ' + $triggersBefore + ' -> ' + $triggersAfter)
        }
        if ($stA12.WorkerRestartAt -eq [DateTime]::MinValue) {
            throw 'A-12 WorkerRestartAt timestamp was not recorded'
        }

        # Busy guard: if a hint is active, killing the worker MUST NOT auto-restart or resend
        $stA12.WorkerRestartAt = [DateTime]::MinValue
        $stA12.ActiveHint = $true
        $stA12.Process.Kill()
        [void](Wait-UiCondition { $null -eq $stA12.Process -and -not $stA12.Connected } 'A-12 busy worker termination' 6.0)
        $waitSw = [System.Diagnostics.Stopwatch]::StartNew()
        while ($waitSw.Elapsed.TotalMilliseconds -lt 700) {
            [System.Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 35
        }
        if ($null -ne $stA12.Process) {
            throw 'A-12 busy worker must NOT auto-restart while ActiveHint is true'
        }
        Write-Output ('PASS A-12: idle Node worker restarted PID ' + $pid1 + ' -> ' + $pid2 + ' in ' + [math]::Round($restartSec, 2) + 's (0 resent triggers); busy guard blocked auto-restart')
    } finally {
        Stop-TestHostForm $hA12
    }

    # -------------------------------------------------------------------------
    # 4. A-19: Real Win32 clipboard sequence protection during Windows capture
    # -------------------------------------------------------------------------
    $origClipHadText = $false
    $origClipText = ''
    try {
        if ([Windows.Forms.Clipboard]::ContainsText()) {
            $origClipHadText = $true
            $origClipText = [Windows.Forms.Clipboard]::GetText()
        }
    } catch {}

    try {
        . (Join-Path $root 'scripts\FirefliesUiaCommon.ps1')
        Initialize-FfCollapseWin32
        $workerSrc = [IO.File]::ReadAllText((Join-Path $root 'scripts\FirefliesCaptureWorker.ps1'))
        $parseErr = $null
        $workerAst = [System.Management.Automation.Language.Parser]::ParseInput($workerSrc, [ref]$null, [ref]$parseErr)
        if ($parseErr.Count -gt 0) { throw $parseErr[0] }
        foreach ($fnName in @('Test-FfExpired', 'Stop-FfStep', 'Get-FfFocusPid', 'Read-FfStableClipboard', 'Read-FfClipboardTranscript')) {
            $fnAst = $workerAst.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fnName }, $true)
            if ($null -eq $fnAst) { throw ('A-19 missing function in FirefliesCaptureWorker.ps1: ' + $fnName) }
            . ([scriptblock]::Create($fnAst.Extent.Text))
        }

        function Test-FfVisible { param($El) return $true }

        # Scenario A: User updates Windows clipboard during read -> must abort with clipboard_changed AND preserve newer user text!
        $script:a19Mode = 'mutate'
        $script:a19MutThread = $null
        function Invoke-FfElement {
            param($El)
            [Windows.Forms.Clipboard]::SetText('SYNTHETIC_FIREFLIES_COPY')
            if ($script:a19Mode -eq 'mutate') {
                # Real Win32 STA thread mutates clipboard during the 200 ms capture stability window
                $script:a19MutThread = [FfTestNtProcessControl]::ScheduleClipboardMutation('NEW_USER_CLIP_MUST_SURVIVE_A19', 140)
            }
            return $true
        }

        [Windows.Forms.Clipboard]::SetText('OLD_USER_CLIP_A19')
        Start-Sleep -Milliseconds 60
        $resMut = Read-FfClipboardTranscript -Copy 'dummy' -ProcessIds @($PID) -Deadline ([DateTime]::UtcNow.AddSeconds(10))
        if ($null -ne $script:a19MutThread) { [void]$script:a19MutThread.Join(1500); $script:a19MutThread = $null }
        if ($resMut.ok -ne $false -or $resMut.code -ne 'clipboard_changed') {
            throw ('A-19 expected fail-closed clipboard_changed when user mutates clipboard, got: ' + ($resMut | ConvertTo-Json -Compress))
        }
        $afterMutClip = [Windows.Forms.Clipboard]::GetText()
        if ($afterMutClip -cne 'NEW_USER_CLIP_MUST_SURVIVE_A19') {
            throw ('A-19 newer user clipboard value did NOT survive! Got: ' + $afterMutClip)
        }

        # Scenario B: User does NOT touch clipboard during read -> original user text is cleanly restored!
        $script:a19Mode = 'clean'
        [Windows.Forms.Clipboard]::SetText('OLD_USER_CLIP_RESTORE_A19')
        Start-Sleep -Milliseconds 60
        $resClean = Read-FfClipboardTranscript -Copy 'dummy' -ProcessIds @($PID) -Deadline ([DateTime]::UtcNow.AddSeconds(10))
        if ($resClean.ok -ne $true -or $resClean.clipboard -ne 'restored' -or $resClean.clipboardText -cne 'SYNTHETIC_FIREFLIES_COPY') {
            throw ('A-19 expected clean capture + restored clipboard, got: ' + ($resClean | ConvertTo-Json -Compress))
        }
        $afterCleanClip = [Windows.Forms.Clipboard]::GetText()
        if ($afterCleanClip -cne 'OLD_USER_CLIP_RESTORE_A19') {
            throw ('A-19 original user clipboard was not restored! Got: ' + $afterCleanClip)
        }
        Write-Output 'PASS A-19: Win32 GetClipboardSequenceNumber preserved newer user clipboard during read and restored untouched clipboard cleanly'
    } finally {
        try {
            if ($origClipHadText -and $origClipText.Length -gt 0) { [Windows.Forms.Clipboard]::SetText($origClipText) }
        } catch {}
    }

    Write-Output 'PASS: All local Windows P0/P1 gates (A-02, FF-248, A-12, A-19) verified.'
} finally {
    foreach ($k in $savedEnv.Keys) {
        [Environment]::SetEnvironmentVariable($k, $savedEnv[$k], 'Process')
    }
    try { if (Test-Path -LiteralPath $tmpBase) { Remove-Item -LiteralPath $tmpBase -Recurse -Force -ErrorAction SilentlyContinue } } catch {}
}
