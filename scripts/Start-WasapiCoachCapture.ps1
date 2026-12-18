#requires -Version 5.1
# FF-212: Opt-in local WinMM microphone capture helper with consent & max-duration safety cap.
# Records in short segments into a spool directory. Each segment is DPAPI-encrypted (CurrentUser)
# right after it is written, so an unexpected exit (crash, reboot, killed process) loses at most
# one segment and never leaves raw audio in the spool. -RecoverSpoolDir assembles an interrupted
# spool into a WAV. Silence (e.g. muted Teams/mic) and capture-device loss/change are detected,
# logged as events in spool.json and, for device changes, recording resumes on the new default device.

[CmdletBinding()]
param(
    [switch]$SelfTest,
    [switch]$SelfTestSpool,
    [switch]$Json,
    [switch]$ConsentConfirmed,
    [ValidateRange(5, 3600)][int]$MaxSeconds = 300,
    [string]$OutputWavPath = '',
    [string]$StopFlagPath = '',
    [string]$SpoolDir = '',
    [ValidateRange(5, 600)][int]$SegmentSeconds = 30,
    [ValidateRange(3, 600)][int]$SilenceSeconds = 20,
    [ValidateRange(0, 32767)][int]$SilenceLevel = 300,
    [string]$RecoverSpoolDir = '',
    [switch]$Force,
    [switch]$KeepSpool
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$script:SpoolEntropy = [Text.Encoding]::UTF8.GetBytes('FfCoachSpool.v1')

function Write-FfOutput {
    param($Object)
    if ($Json) { $Object | ConvertTo-Json -Compress -Depth 6 } else { $Object | Format-List }
}

function Protect-FfSpoolFile {
    # Encrypts a plaintext segment in place (seg-0001.wav -> seg-0001.bin) and removes the plaintext.
    param([Parameter(Mandatory = $true)][string]$PlainPath)
    $bytes = [IO.File]::ReadAllBytes($PlainPath)
    $enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $script:SpoolEntropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $binPath = [IO.Path]::ChangeExtension($PlainPath, '.bin')
    $tmp = $binPath + '.tmp'
    [IO.File]::WriteAllBytes($tmp, $enc)
    if ([IO.File]::Exists($binPath)) { [IO.File]::Delete($binPath) }
    [IO.File]::Move($tmp, $binPath)
    [IO.File]::Delete($PlainPath)
    return [IO.Path]::GetFileName($binPath)
}

function Unprotect-FfSpoolFile {
    param([Parameter(Mandatory = $true)][string]$BinPath)
    $enc = [IO.File]::ReadAllBytes($BinPath)
    return ,[Security.Cryptography.ProtectedData]::Unprotect($enc, $script:SpoolEntropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
}

function Get-FfWavChunks {
    # Returns @{ Fmt = byte[]; DataOffset = int; DataLength = int } for a RIFF/WAVE byte array.
    param([byte[]]$Bytes)
    if ($Bytes.Length -lt 12 -or [Text.Encoding]::ASCII.GetString($Bytes, 0, 4) -ne 'RIFF' -or [Text.Encoding]::ASCII.GetString($Bytes, 8, 4) -ne 'WAVE') {
        throw 'SPOOL_SEGMENT_NOT_WAV'
    }
    $pos = 12; $fmt = $null; $dataOffset = -1; $dataLength = 0
    while ($pos + 8 -le $Bytes.Length) {
        $id = [Text.Encoding]::ASCII.GetString($Bytes, $pos, 4)
        $size = [BitConverter]::ToInt32($Bytes, $pos + 4)
        if ($size -lt 0) { break }
        $body = $pos + 8
        if ($id -eq 'fmt ') {
            $fmt = New-Object byte[] $size
            [Array]::Copy($Bytes, $body, $fmt, 0, [Math]::Min($size, $Bytes.Length - $body))
        } elseif ($id -eq 'data') {
            $dataOffset = $body
            $dataLength = [Math]::Min($size, $Bytes.Length - $body)
            break
        }
        $pos = $body + $size + ($size % 2)
    }
    if ($null -eq $fmt -or $dataOffset -lt 0) { throw 'SPOOL_SEGMENT_MISSING_CHUNKS' }
    return @{ Fmt = $fmt; DataOffset = $dataOffset; DataLength = $dataLength }
}

function Merge-FfSpoolSegments {
    # Streams decrypted segment PCM into one WAV (header patched at the end). Unreadable segments are skipped.
    param([string]$Dir, [string[]]$Segments, [string]$OutPath)
    $absOut = [IO.Path]::GetFullPath($OutPath)
    $outDir = [IO.Path]::GetDirectoryName($absOut)
    if (-not [IO.Directory]::Exists($outDir)) { [void][IO.Directory]::CreateDirectory($outDir) }
    $tmp = $absOut + '.partial'
    $fs = [IO.File]::Open($tmp, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
    $fmt = $null; $total = [long]0; $used = 0; $skipped = @()
    try {
        foreach ($seg in $Segments) {
            $p = Join-Path $Dir $seg
            try {
                [byte[]]$bytes = if ($seg -like '*.bin') { Unprotect-FfSpoolFile -BinPath $p } else { [IO.File]::ReadAllBytes($p) }
                $chunks = Get-FfWavChunks -Bytes $bytes
            } catch { $skipped += $seg; continue }
            if ($null -eq $fmt) {
                $fmt = $chunks.Fmt
                $header = New-Object byte[] (20 + $fmt.Length + 8)
                $fs.Write($header, 0, $header.Length)
            } elseif ([Convert]::ToBase64String($fmt) -ne [Convert]::ToBase64String($chunks.Fmt)) {
                $skipped += $seg; continue
            }
            $fs.Write($bytes, $chunks.DataOffset, $chunks.DataLength)
            $total += $chunks.DataLength
            $used++
        }
        if ($null -eq $fmt) { throw 'SPOOL_EMPTY' }
        if ($total % 2) { $fs.WriteByte(0) }
        $ascii = [Text.Encoding]::ASCII
        $hdr = New-Object IO.MemoryStream
        $w = New-Object IO.BinaryWriter($hdr)
        $w.Write($ascii.GetBytes('RIFF')); $w.Write([int](4 + 8 + $fmt.Length + 8 + $total + ($total % 2)))
        $w.Write($ascii.GetBytes('WAVE')); $w.Write($ascii.GetBytes('fmt ')); $w.Write([int]$fmt.Length); $w.Write($fmt)
        $w.Write($ascii.GetBytes('data')); $w.Write([int]$total); $w.Flush()
        $fs.Position = 0
        $fs.Write($hdr.ToArray(), 0, [int]$hdr.Length)
    } finally { $fs.Dispose() }
    if ([IO.File]::Exists($absOut)) { [IO.File]::Delete($absOut) }
    [IO.File]::Move($tmp, $absOut)
    return [pscustomobject]@{ outputPath = $absOut; segmentsUsed = $used; segmentsSkipped = $skipped; dataBytes = $total }
}

function Read-FfSpoolManifest {
    param([string]$Dir)
    $p = Join-Path $Dir 'spool.json'
    if (-not [IO.File]::Exists($p)) { return $null }
    return ([IO.File]::ReadAllText($p) | ConvertFrom-Json)
}

function Save-FfSpoolManifest {
    param([string]$Dir, $Manifest)
    $Manifest.updatedAtUtc = [DateTime]::UtcNow.ToString('o')
    $p = Join-Path $Dir 'spool.json'
    $tmp = $p + '.tmp'
    [IO.File]::WriteAllText($tmp, ($Manifest | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($p)) { [IO.File]::Replace($tmp, $p, [NullString]::Value) } else { [IO.File]::Move($tmp, $p) }
}

function Test-FfSpoolOwnerAlive {
    param($Manifest)
    if (-not $Manifest.pid) { return $false }
    $proc = Get-Process -Id ([int]$Manifest.pid) -ErrorAction SilentlyContinue
    if (-not $proc) { return $false }
    try {
        return ([Math]::Abs(($proc.StartTime.ToUniversalTime() - [DateTime]::Parse($Manifest.pidStartUtc).ToUniversalTime()).TotalSeconds) -lt 2)
    } catch { return $true }
}

function Invoke-FfSpoolRecovery {
    param([string]$Dir, [string]$OutPath = '', [switch]$Force, [switch]$KeepSpool)
    $m = Read-FfSpoolManifest -Dir $Dir
    if ($null -eq $m) { return [pscustomobject]@{ ok = $false; reason = 'spool_manifest_missing'; spoolDir = $Dir } }
    if ($m.status -ne 'recording') { return [pscustomobject]@{ ok = $false; reason = ('spool_not_interrupted:' + $m.status); spoolDir = $Dir } }
    if (-not $Force -and (Test-FfSpoolOwnerAlive -Manifest $m)) { return [pscustomobject]@{ ok = $false; reason = 'spool_owner_alive'; spoolDir = $Dir } }
    $segs = @($m.segments | Where-Object { $_ })
    # A crash between DPAPI write and manifest update can leave an encrypted segment not yet listed.
    foreach ($f in [IO.Directory]::GetFiles($Dir, 'seg-*.bin') | Sort-Object) {
        $n = [IO.Path]::GetFileName($f)
        if ($segs -notcontains $n) { $segs += $n }
    }
    if ($segs.Count -eq 0) {
        $m.status = 'empty'; Save-FfSpoolManifest -Dir $Dir -Manifest $m
        if (-not $KeepSpool) { try { [IO.Directory]::Delete($Dir, $true) } catch {} }
        return [pscustomobject]@{ ok = $false; reason = 'spool_empty'; spoolDir = $Dir }
    }
    $target = if ($OutPath) { $OutPath } elseif ($m.outputWavPath) { [string]$m.outputWavPath } else { Join-Path $Dir 'recovered.wav' }
    $merged = Merge-FfSpoolSegments -Dir $Dir -Segments $segs -OutPath $target
    $m.status = 'recovered'
    Save-FfSpoolManifest -Dir $Dir -Manifest $m
    if (-not $KeepSpool) { try { [IO.Directory]::Delete($Dir, $true) } catch {} }
    return [pscustomobject]@{
        ok = $true; recovered = $true; outputPath = $merged.outputPath; spoolDir = $Dir
        segmentsUsed = $merged.segmentsUsed; segmentsSkipped = @($merged.segmentsSkipped)
        profileId = $m.profileId; startedAtUtc = $m.startedAtUtc
    }
}

function New-FfTestWavBytes {
    param([int]$Samples, [double]$Freq)
    $ms = New-Object IO.MemoryStream
    $w = New-Object IO.BinaryWriter($ms)
    $a = [Text.Encoding]::ASCII
    $w.Write($a.GetBytes('RIFF')); $w.Write([int](36 + $Samples * 2)); $w.Write($a.GetBytes('WAVE'))
    $w.Write($a.GetBytes('fmt ')); $w.Write([int]16); $w.Write([int16]1); $w.Write([int16]1); $w.Write([int]16000); $w.Write([int]32000); $w.Write([int16]2); $w.Write([int16]16)
    $w.Write($a.GetBytes('LIST')); $w.Write([int]4); $w.Write($a.GetBytes('INFO'))
    $w.Write($a.GetBytes('data')); $w.Write([int]($Samples * 2))
    for ($i = 0; $i -lt $Samples; $i++) { $w.Write([int16]([Math]::Sin(2 * [Math]::PI * $Freq * $i / 16000) * 8000)) }
    $w.Flush()
    return ,$ms.ToArray()
}

if ($SelfTest) {
    $probePath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'Test-WasapiCoachProbe.ps1'
    $probeJson = & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $probePath -Json | Out-String
    $probe = $probeJson.Trim() | ConvertFrom-Json
    Write-FfOutput ([pscustomobject]@{
        mode = 'self_test'
        consentRequired = $true
        maxSecondsSupported = 3600
        wasapiReady = [bool]$probe.captureReady
        echoRiskWarning = [bool]$probe.echoRiskWarning
        spoolEncryption = 'dpapi_current_user'
    })
    exit 0
}

if ($SelfTestSpool) {
    # Offline contract: encrypted segments + crash recovery, no microphone required.
    $dir = Join-Path ([IO.Path]::GetTempPath()) ('ff-coach-spool-test-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $segs = @()
        foreach ($i in 1..3) {
            $plain = Join-Path $dir ('seg-{0:D4}.wav' -f $i)
            [IO.File]::WriteAllBytes($plain, (New-FfTestWavBytes -Samples (1600 * $i) -Freq (220 * $i)))
            $segs += Protect-FfSpoolFile -PlainPath $plain
        }
        foreach ($s in $segs) {
            [byte[]]$head = [IO.File]::ReadAllBytes((Join-Path $dir $s))[0..3]
            if ([Text.Encoding]::ASCII.GetString($head) -eq 'RIFF') { throw 'SPOOL_SEGMENT_NOT_ENCRYPTED' }
        }
        if (@([IO.Directory]::GetFiles($dir, '*.wav')).Count -ne 0) { throw 'SPOOL_PLAINTEXT_LEFT' }
        # seg-0003 was written but the process "died" before listing it in the manifest.
        $out = Join-Path $dir 'out\recovered.wav'
        $m = [pscustomobject]@{ version = 1; status = 'recording'; pid = 2147483000; pidStartUtc = [DateTime]::UtcNow.ToString('o'); profileId = 'prywatne'; outputWavPath = $out; startedAtUtc = [DateTime]::UtcNow.ToString('o'); updatedAtUtc = ''; segments = @($segs[0], $segs[1]); events = @() }
        Save-FfSpoolManifest -Dir $dir -Manifest $m
        $r = Invoke-FfSpoolRecovery -Dir $dir -KeepSpool
        if (-not $r.ok -or $r.segmentsUsed -ne 3) { throw ('SPOOL_RECOVERY_FAILED:' + ($r | ConvertTo-Json -Compress)) }
        [byte[]]$wav = [IO.File]::ReadAllBytes($out)
        $c = Get-FfWavChunks -Bytes $wav
        if ($c.DataLength -ne (1600 + 3200 + 4800) * 2) { throw ('SPOOL_RECOVERY_LENGTH:' + $c.DataLength) }
        if ([BitConverter]::ToInt32($wav, 4) -ne $wav.Length - 8) { throw 'SPOOL_RIFF_SIZE' }
        if ((Read-FfSpoolManifest -Dir $dir).status -ne 'recovered') { throw 'SPOOL_STATUS_NOT_UPDATED' }
        $again = Invoke-FfSpoolRecovery -Dir $dir
        if ($again.ok) { throw 'SPOOL_RECOVERED_TWICE' }
        $live = [pscustomobject]@{ version = 1; status = 'recording'; pid = $PID; pidStartUtc = (Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o'); segments = @(); events = @(); updatedAtUtc = '' }
        $liveDir = Join-Path $dir 'live'; [void][IO.Directory]::CreateDirectory($liveDir)
        Save-FfSpoolManifest -Dir $liveDir -Manifest $live
        if ((Invoke-FfSpoolRecovery -Dir $liveDir).reason -ne 'spool_owner_alive') { throw 'SPOOL_LIVE_OWNER_NOT_PROTECTED' }
        Write-FfOutput ([pscustomobject]@{ mode = 'self_test_spool'; ok = $true; segments = 3; dataBytes = $c.DataLength })
    } finally {
        try { [IO.Directory]::Delete($dir, $true) } catch {}
    }
    exit 0
}

if ($RecoverSpoolDir) {
    Write-FfOutput (Invoke-FfSpoolRecovery -Dir ([IO.Path]::GetFullPath($RecoverSpoolDir)) -OutPath $OutputWavPath -Force:$Force -KeepSpool:$KeepSpool)
    exit 0
}

if (-not $ConsentConfirmed) {
    throw 'CONSENT_REQUIRED: Pass -ConsentConfirmed after user recording consent is verified.'
}

if ([string]::IsNullOrWhiteSpace($OutputWavPath)) {
    $OutputWavPath = Join-Path $env:TEMP ("ff-coach-mic-" + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '.wav')
}
$OutputWavPath = [IO.Path]::GetFullPath($OutputWavPath)
if ([string]::IsNullOrWhiteSpace($SpoolDir)) { $SpoolDir = $OutputWavPath + '.spool' }
$SpoolDir = [IO.Path]::GetFullPath($SpoolDir)
if (-not [IO.Directory]::Exists($SpoolDir)) { [void][IO.Directory]::CreateDirectory($SpoolDir) }

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace FfCoachMci {
    public static class WinMmRecorder {
        [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
        public static extern uint mciSendString(string command, StringBuilder returnValue, int returnLength, IntPtr winHandle);
        [DllImport("winmm.dll")]
        public static extern uint waveInGetNumDevs();
        public static string Query(string command, out uint rc) {
            var sb = new StringBuilder(128);
            rc = mciSendString(command, sb, sb.Capacity, IntPtr.Zero);
            return sb.ToString();
        }
    }
}
'@

$alias = 'ffcoachrec'
$self = Get-Process -Id $PID
$manifest = [pscustomobject]@{
    version = 1
    status = 'recording'
    pid = $PID
    pidStartUtc = $self.StartTime.ToUniversalTime().ToString('o')
    profileId = [string]$env:FF_COACH_PROFILE_ID
    outputWavPath = $OutputWavPath
    startedAtUtc = [DateTime]::UtcNow.ToString('o')
    updatedAtUtc = ''
    segmentSeconds = $SegmentSeconds
    segments = @()
    events = @()
    silent = $false
    deviceLost = $false
    levelSupported = $true
    lastLevel = $null
    encryption = 'dpapi_current_user'
}
$script:segIndex = 0
$script:isOpen = $false

function Add-FfSpoolEvent {
    param([string]$Type, [string]$Detail = '')
    $manifest.events = @(@($manifest.events) + @([pscustomobject]@{ t = [DateTime]::UtcNow.ToString('o'); type = $Type; detail = $Detail }) | Select-Object -Last 50)
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
}

function Send-FfMci { param([string]$Cmd) return [FfCoachMci.WinMmRecorder]::mciSendString($Cmd, $null, 0, [IntPtr]::Zero) }

function Open-FfRecorder {
    [void](Send-FfMci "close $alias")
    $script:isOpen = $false
    $rc = Send-FfMci "open new Type waveaudio Alias $alias"
    if ($rc -ne 0) { return $rc }
    [void](Send-FfMci "set $alias time format ms bitspersample 16 channels 1 samplespersec 16000")
    $rc = Send-FfMci "record $alias"
    if ($rc -ne 0) { [void](Send-FfMci "close $alias"); return $rc }
    $script:isOpen = $true
    return 0
}

function Save-FfSegment {
    if (-not $script:isOpen) { return }
    [void](Send-FfMci "stop $alias")
    $script:segIndex++
    $plain = Join-Path $SpoolDir ('seg-{0:D4}.wav' -f $script:segIndex)
    $rc = Send-FfMci "save $alias `"$plain`""
    [void](Send-FfMci "close $alias")
    $script:isOpen = $false
    if ($rc -ne 0 -or -not [IO.File]::Exists($plain)) {
        Add-FfSpoolEvent -Type 'segment_lost' -Detail ('mci_save:' + $rc)
        return
    }
    $bin = Protect-FfSpoolFile -PlainPath $plain
    $manifest.segments = @($manifest.segments) + @($bin)
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
}

function Wait-FfDevice {
    # Blocks until a capture device is present again, the stop flag appears or the time cap is hit.
    param($TotalWatch)
    while ($TotalWatch.Elapsed.TotalSeconds -lt $MaxSeconds) {
        if ($StopFlagPath -and [IO.File]::Exists($StopFlagPath)) { return $false }
        if ([FfCoachMci.WinMmRecorder]::waveInGetNumDevs() -gt 0 -and (Open-FfRecorder) -eq 0) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$stoppedEarly = $false
try {
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
    $rc = Open-FfRecorder
    if ($rc -ne 0) { throw "WINMM_RECORD_FAILED:$rc" }

    $total = [Diagnostics.Stopwatch]::StartNew()
    $segWatch = [Diagnostics.Stopwatch]::StartNew()
    $silentSince = $null
    $levelFailures = 0
    $lastBeat = 0
    $devCount = [FfCoachMci.WinMmRecorder]::waveInGetNumDevs()

    while ($total.Elapsed.TotalSeconds -lt $MaxSeconds) {
        if ($StopFlagPath -and [IO.File]::Exists($StopFlagPath)) { $stoppedEarly = $true; break }

        if ($segWatch.Elapsed.TotalSeconds -ge $SegmentSeconds) {
            Save-FfSegment
            if ((Open-FfRecorder) -ne 0) {
                $manifest.deviceLost = $true; Add-FfSpoolEvent -Type 'device_lost' -Detail 'reopen_failed'
                if (-not (Wait-FfDevice -TotalWatch $total)) { break }
                $manifest.deviceLost = $false; Add-FfSpoolEvent -Type 'device_recovered'
            }
            $segWatch.Restart()
        }

        $nowCount = [FfCoachMci.WinMmRecorder]::waveInGetNumDevs()
        [uint32]$mciRc = 0
        $mode = [FfCoachMci.WinMmRecorder]::Query("status $alias mode", [ref]$mciRc)
        if ($nowCount -ne $devCount -or $mciRc -ne 0 -or $mode -ne 'recording') {
            # Headset unplugged / BT dropped / default device switched: keep what we have, resume on the new default.
            $detail = 'devices:' + $devCount + '->' + $nowCount + ';mode:' + $mode + ';rc:' + $mciRc
            $devCount = $nowCount
            Save-FfSegment
            if ($nowCount -eq 0 -or (Open-FfRecorder) -ne 0) {
                $manifest.deviceLost = $true; Add-FfSpoolEvent -Type 'device_lost' -Detail $detail
                if (-not (Wait-FfDevice -TotalWatch $total)) { break }
                $devCount = [FfCoachMci.WinMmRecorder]::waveInGetNumDevs()
                $manifest.deviceLost = $false; Add-FfSpoolEvent -Type 'device_recovered'
            } else {
                Add-FfSpoolEvent -Type 'device_changed' -Detail $detail
            }
            $segWatch.Restart()
            $silentSince = $null
        }

        if ($manifest.levelSupported) {
            [uint32]$lvlRc = 0
            $lvlText = [FfCoachMci.WinMmRecorder]::Query("status $alias level", [ref]$lvlRc)
            $lvl = 0
            if ($lvlRc -eq 0 -and [int]::TryParse($lvlText, [ref]$lvl)) {
                $levelFailures = 0
                $manifest.lastLevel = $lvl
                if ($lvl -le $SilenceLevel) {
                    if ($null -eq $silentSince) { $silentSince = $total.Elapsed.TotalSeconds }
                    if (-not $manifest.silent -and ($total.Elapsed.TotalSeconds - $silentSince) -ge $SilenceSeconds) {
                        $manifest.silent = $true; Add-FfSpoolEvent -Type 'silence_started' -Detail 'possible_mute'
                    }
                } else {
                    $silentSince = $null
                    if ($manifest.silent) { $manifest.silent = $false; Add-FfSpoolEvent -Type 'silence_ended' }
                }
            } elseif (++$levelFailures -ge 10) {
                $manifest.levelSupported = $false; Add-FfSpoolEvent -Type 'level_unsupported' -Detail ('rc:' + $lvlRc)
            }
        }

        if ($total.Elapsed.TotalSeconds - $lastBeat -ge 2) {
            $lastBeat = $total.Elapsed.TotalSeconds
            Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
        }
        Start-Sleep -Milliseconds 200
    }
    $total.Stop()
    Save-FfSegment

    $merged = Merge-FfSpoolSegments -Dir $SpoolDir -Segments @($manifest.segments) -OutPath $OutputWavPath
    $manifest.status = 'completed'
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
    $events = @($manifest.events)
    if (-not $KeepSpool) { try { [IO.Directory]::Delete($SpoolDir, $true) } catch {} }

    Write-FfOutput ([pscustomobject]@{
        ok = $true
        outputPath = $merged.outputPath
        durationSec = [Math]::Round($total.Elapsed.TotalSeconds, 2)
        stoppedBySignal = $stoppedEarly
        segments = $merged.segmentsUsed
        segmentsSkipped = @($merged.segmentsSkipped)
        events = $events
    })
} finally {
    [void](Send-FfMci "close $alias")
    if (-not [string]::IsNullOrWhiteSpace($StopFlagPath) -and [IO.File]::Exists($StopFlagPath)) {
        try { [IO.File]::Delete($StopFlagPath) } catch {}
    }
}
