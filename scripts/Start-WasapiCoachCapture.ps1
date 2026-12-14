#requires -Version 5.1
# FF-212: Opt-in local WASAPI / WinMM microphone capture helper with consent & max-duration safety cap.

[CmdletBinding()]
param(
    [switch]$SelfTest,
    [switch]$Json,
    [switch]$ConsentConfirmed,
    [ValidateRange(5, 3600)][int]$MaxSeconds = 300,
    [string]$OutputWavPath = '',
    [string]$StopFlagPath = ''
)

$ErrorActionPreference = 'Stop'

if ($SelfTest) {
    $probePath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'Test-WasapiCoachProbe.ps1'
    $probeJson = & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $probePath -Json | Out-String
    $probe = $probeJson.Trim() | ConvertFrom-Json
    $res = [pscustomobject]@{
        mode = 'self_test'
        consentRequired = $true
        maxSecondsSupported = 3600
        wasapiReady = [bool]$probe.captureReady
        echoRiskWarning = [bool]$probe.echoRiskWarning
    }
    if ($Json) { $res | ConvertTo-Json -Compress } else { $res | Format-List }
    exit 0
}

if (-not $ConsentConfirmed) {
    throw 'CONSENT_REQUIRED: Pass -ConsentConfirmed after user recording consent is verified.'
}

if ([string]::IsNullOrWhiteSpace($OutputWavPath)) {
    $OutputWavPath = Join-Path $env:TEMP ("ff-coach-mic-" + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '.wav')
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace FfCoachMci {
    public static class WinMmRecorder {
        [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
        public static extern uint mciSendString(string command, StringBuilder returnValue, int returnLength, IntPtr winHandle);
    }
}
'@

$alias = 'ffcoachrec'
try {
    [void][FfCoachMci.WinMmRecorder]::mciSendString("close $alias", $null, 0, [IntPtr]::Zero)
    $rc = [FfCoachMci.WinMmRecorder]::mciSendString("open new Type waveaudio Alias $alias", $null, 0, [IntPtr]::Zero)
    if ($rc -ne 0) { throw "WINMM_OPEN_FAILED:$rc" }
    [void][FfCoachMci.WinMmRecorder]::mciSendString("set $alias time format ms bitspersample 16 channels 1 samplespersec 16000", $null, 0, [IntPtr]::Zero)
    $rcRec = [FfCoachMci.WinMmRecorder]::mciSendString("record $alias", $null, 0, [IntPtr]::Zero)
    if ($rcRec -ne 0) { throw "WINMM_RECORD_FAILED:$rcRec" }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $stoppedEarly = $false
    while ($sw.Elapsed.TotalSeconds -lt $MaxSeconds) {
        if (-not [string]::IsNullOrWhiteSpace($StopFlagPath) -and [System.IO.File]::Exists($StopFlagPath)) {
            $stoppedEarly = $true
            break
        }
        Start-Sleep -Milliseconds 200
    }
    $sw.Stop()
    [void][FfCoachMci.WinMmRecorder]::mciSendString("stop $alias", $null, 0, [IntPtr]::Zero)
    $absOut = [System.IO.Path]::GetFullPath($OutputWavPath)
    $dir = [System.IO.Path]::GetDirectoryName($absOut)
    if (-not [System.IO.Directory]::Exists($dir)) { [void][System.IO.Directory]::CreateDirectory($dir) }
    $rcSave = [FfCoachMci.WinMmRecorder]::mciSendString("save $alias `"$absOut`"", $null, 0, [IntPtr]::Zero)
    if ($rcSave -ne 0) { throw "WINMM_SAVE_FAILED:$rcSave" }

    $out = [pscustomobject]@{
        ok = $true
        outputPath = $absOut
        durationSec = [Math]::Round($sw.Elapsed.TotalSeconds, 2)
        stoppedBySignal = $stoppedEarly
    }
    if ($Json) { $out | ConvertTo-Json -Compress } else { $out | Format-List }
} finally {
    [void][FfCoachMci.WinMmRecorder]::mciSendString("close $alias", $null, 0, [IntPtr]::Zero)
    if (-not [string]::IsNullOrWhiteSpace($StopFlagPath) -and [System.IO.File]::Exists($StopFlagPath)) {
        try { [System.IO.File]::Delete($StopFlagPath) } catch {}
    }
}
