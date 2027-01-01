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
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace FfCoachWasapi {
    internal enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
    internal enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(EDataFlow dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
        [PreserveSig] int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppEndpoint);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceCollection {
        [PreserveSig] int GetCount(out uint pcDevices);
        [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        [PreserveSig] int OpenPropertyStore(uint stgmAccess, out IntPtr ppProperties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        [PreserveSig] int GetState(out uint pdwState);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioClient {
        [PreserveSig] int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, ref Guid AudioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorCom { }

    public sealed class WasapiRecorder : IDisposable {
        private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
        private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");
        private const int AUDCLNT_SHAREMODE_SHARED = 0;
        private const uint CLSCTX_ALL = 23;
        private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        private const int TargetSampleRate = 16000;

        private readonly object _gate = new object();
        private MemoryStream _pcm = new MemoryStream();
        private Thread _thread;
        private volatile bool _stopRequested;
        private volatile bool _isRecording;
        private volatile bool _deviceLost;
        private volatile int _lastError;
        private volatile int _lastLevel;
        private string _activeDeviceId = "";
        private int _srcRate = 48000;
        private int _srcChannels = 1;
        private int _srcBits = 32;
        private bool _srcFloat = true;
        private double _phase = 0.0;
        private float _prevSample = 0f;
        private bool _hasPrev = false;

        public bool IsRecording { get { return _isRecording; } }
        public bool DeviceLost { get { return _deviceLost; } }
        public int LastError { get { return _lastError; } }
        public int LastLevel { get { return _lastLevel; } }
        public string ActiveDeviceId { get { return _activeDeviceId; } }

        public static int GetCaptureDeviceCount() {
            try {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                IMMDeviceCollection col;
                uint count = 0;
                if (enumerator.EnumAudioEndpoints(EDataFlow.eCapture, 1, out col) == 0 && col != null) {
                    col.GetCount(out count);
                    Marshal.ReleaseComObject(col);
                }
                Marshal.ReleaseComObject(enumerator);
                return (int)count;
            } catch { return 0; }
        }

        public static string GetDefaultCaptureDeviceId() {
            try {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                IMMDevice dev = null;
                int hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eCapture, ERole.eCommunications, out dev);
                if (hr != 0 || dev == null) hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eCapture, ERole.eConsole, out dev);
                string id = "";
                if (hr == 0 && dev != null) {
                    dev.GetId(out id);
                    Marshal.ReleaseComObject(dev);
                }
                Marshal.ReleaseComObject(enumerator);
                return id ?? "";
            } catch { return ""; }
        }

        public int Start() {
            StopInternal();
            _stopRequested = false;
            _deviceLost = false;
            _lastError = 0;
            _lastLevel = 0;
            _phase = 0.0;
            _prevSample = 0f;
            _hasPrev = false;
            lock (_gate) {
                if (_pcm != null) _pcm.Dispose();
                _pcm = new MemoryStream(65536);
            }

            var ready = new ManualResetEventSlim(false);
            int initHr = -1;
            _thread = new Thread(() => {
                IMMDeviceEnumerator enumerator = null;
                IMMDevice dev = null;
                IAudioClient client = null;
                IAudioCaptureClient cap = null;
                IntPtr fmtPtr = IntPtr.Zero;
                try {
                    enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                    int hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eCapture, ERole.eCommunications, out dev);
                    if (hr != 0 || dev == null) hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eCapture, ERole.eConsole, out dev);
                    if (hr != 0 || dev == null) { initHr = hr != 0 ? hr : -2; ready.Set(); return; }

                    string devId = "";
                    dev.GetId(out devId);
                    _activeDeviceId = devId ?? "";

                    object clientObj;
                    Guid iidClient = IID_IAudioClient;
                    hr = dev.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out clientObj);
                    if (hr != 0 || clientObj == null) { initHr = hr != 0 ? hr : -3; ready.Set(); return; }
                    client = (IAudioClient)clientObj;

                    hr = client.GetMixFormat(out fmtPtr);
                    if (hr != 0 || fmtPtr == IntPtr.Zero) { initHr = hr != 0 ? hr : -4; ready.Set(); return; }

                    ushort tag = (ushort)Marshal.ReadInt16(fmtPtr, 0);
                    _srcChannels = Math.Max(1, (int)(ushort)Marshal.ReadInt16(fmtPtr, 2));
                    _srcRate = Math.Max(8000, Marshal.ReadInt32(fmtPtr, 4));
                    _srcBits = Math.Max(8, (int)(ushort)Marshal.ReadInt16(fmtPtr, 14));
                    if (tag == 3) {
                        _srcFloat = true;
                    } else if (tag == 0xFFFE) {
                        byte[] gBytes = new byte[16];
                        Marshal.Copy(IntPtr.Add(fmtPtr, 24), gBytes, 0, 16);
                        _srcFloat = new Guid(gBytes) == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
                    } else {
                        _srcFloat = false;
                    }

                    Guid sessionGuid = Guid.Empty;
                    hr = client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 10000000, 0, fmtPtr, ref sessionGuid);
                    if (hr != 0) { initHr = hr; ready.Set(); return; }

                    object capObj;
                    Guid iidCap = IID_IAudioCaptureClient;
                    hr = client.GetService(ref iidCap, out capObj);
                    if (hr != 0 || capObj == null) { initHr = hr != 0 ? hr : -5; ready.Set(); return; }
                    cap = (IAudioCaptureClient)capObj;

                    hr = client.Start();
                    if (hr != 0) { initHr = hr; ready.Set(); return; }

                    initHr = 0;
                    _isRecording = true;
                    ready.Set();

                    double step = (double)_srcRate / (double)TargetSampleRate;
                    while (!_stopRequested) {
                        uint pktFrames = 0;
                        hr = cap.GetNextPacketSize(out pktFrames);
                        if (hr != 0) {
                            _lastError = hr;
                            _deviceLost = true;
                            break;
                        }
                        if (pktFrames == 0) {
                            Thread.Sleep(15);
                            continue;
                        }
                        while (pktFrames > 0 && !_stopRequested) {
                            IntPtr dataPtr;
                            uint framesRead, flags;
                            ulong devPos, qpcPos;
                            hr = cap.GetBuffer(out dataPtr, out framesRead, out flags, out devPos, out qpcPos);
                            if (hr != 0) {
                                _lastError = hr;
                                _deviceLost = true;
                                break;
                            }
                            try {
                                if (framesRead > 0) {
                                    bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero;
                                    ProcessPacket(dataPtr, (int)framesRead, silent, step);
                                }
                            } finally {
                                cap.ReleaseBuffer(framesRead);
                            }
                            hr = cap.GetNextPacketSize(out pktFrames);
                            if (hr != 0) {
                                _lastError = hr;
                                _deviceLost = true;
                                break;
                            }
                        }
                        if (_deviceLost) break;
                    }
                } catch {
                    if (initHr != 0) { initHr = -99; ready.Set(); }
                    else { _deviceLost = true; }
                } finally {
                    _isRecording = false;
                    try { if (client != null) client.Stop(); } catch { }
                    if (fmtPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(fmtPtr);
                    if (cap != null) Marshal.ReleaseComObject(cap);
                    if (client != null) Marshal.ReleaseComObject(client);
                    if (dev != null) Marshal.ReleaseComObject(dev);
                    if (enumerator != null) Marshal.ReleaseComObject(enumerator);
                }
            });
            _thread.IsBackground = true;
            _thread.SetApartmentState(ApartmentState.MTA);
            _thread.Start();
            if (!ready.Wait(4000)) {
                _stopRequested = true;
                return -10;
            }
            return initHr;
        }

        private void ProcessPacket(IntPtr dataPtr, int frames, bool silent, double step) {
            float[] mono = new float[frames];
            int peak = 0;
            if (!silent) {
                int ch = _srcChannels;
                int bytesPerSample = Math.Max(1, _srcBits / 8);
                int totalBytes = frames * ch * bytesPerSample;
                byte[] raw = new byte[totalBytes];
                Marshal.Copy(dataPtr, raw, 0, totalBytes);
                for (int i = 0; i < frames; i++) {
                    float sum = 0f;
                    int frameOff = i * ch * bytesPerSample;
                    for (int c = 0; c < ch; c++) {
                        int off = frameOff + c * bytesPerSample;
                        float s = 0f;
                        if (_srcFloat && bytesPerSample == 4) {
                            s = BitConverter.ToSingle(raw, off);
                        } else if (bytesPerSample == 2) {
                            s = BitConverter.ToInt16(raw, off) / 32768f;
                        } else if (bytesPerSample == 4) {
                            s = BitConverter.ToInt32(raw, off) / 2147483648f;
                        } else if (bytesPerSample == 3) {
                            int v = raw[off] | (raw[off + 1] << 8) | ((sbyte)raw[off + 2] << 16);
                            s = v / 8388608f;
                        }
                        sum += s;
                    }
                    float m = sum / ch;
                    if (m > 1f) m = 1f;
                    else if (m < -1f) m = -1f;
                    mono[i] = m;
                    int lvl = (int)(Math.Abs(m) * 32767f);
                    if (lvl > peak) peak = lvl;
                }
            }
            _lastLevel = peak;

            int estOut = (int)(frames / step) + 4;
            byte[] outBuf = new byte[estOut * 2];
            int outBytes = 0;
            double pos = _phase;
            while (pos < frames) {
                int idx = (int)Math.Floor(pos);
                double frac = pos - idx;
                float s0 = idx < 0 ? (_hasPrev ? _prevSample : mono[0]) : mono[idx];
                float s1 = (idx + 1) < frames ? mono[idx + 1] : mono[frames - 1];
                float val = (float)(s0 + (s1 - s0) * frac);
                short pcm16 = (short)Math.Max(-32768, Math.Min(32767, (int)Math.Round(val * 32767f)));
                if (outBytes + 2 > outBuf.Length) Array.Resize(ref outBuf, outBuf.Length * 2);
                outBuf[outBytes++] = (byte)(pcm16 & 0xFF);
                outBuf[outBytes++] = (byte)((pcm16 >> 8) & 0xFF);
                pos += step;
            }
            _phase = pos - frames;
            _prevSample = mono[frames - 1];
            _hasPrev = true;

            if (outBytes > 0) {
                lock (_gate) {
                    _pcm.Write(outBuf, 0, outBytes);
                }
            }
        }

        private void StopInternal() {
            _stopRequested = true;
            if (_thread != null && _thread.IsAlive) {
                _thread.Join(2000);
            }
            _thread = null;
            _isRecording = false;
        }

        public bool StopAndWriteWav(string plainPath) {
            StopInternal();
            byte[] data;
            lock (_gate) {
                data = _pcm != null ? _pcm.ToArray() : new byte[0];
            }
            if (data.Length == 0) return false;
            using (var fs = File.Open(plainPath, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs)) {
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(36 + data.Length);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16);
                bw.Write((short)1);
                bw.Write((short)1);
                bw.Write(TargetSampleRate);
                bw.Write(TargetSampleRate * 2);
                bw.Write((short)2);
                bw.Write((short)16);
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(data.Length);
                bw.Write(data);
            }
            return true;
        }

        public void Dispose() {
            StopInternal();
            lock (_gate) {
                if (_pcm != null) { _pcm.Dispose(); _pcm = null; }
            }
        }
    }
}
'@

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
    captureBackend = 'wasapi_shared'
}
$script:segIndex = 0
$script:isOpen = $false
$script:recorder = New-Object FfCoachWasapi.WasapiRecorder

function Add-FfSpoolEvent {
    param([string]$Type, [string]$Detail = '')
    $manifest.events = @(@($manifest.events) + @([pscustomobject]@{ t = [DateTime]::UtcNow.ToString('o'); type = $Type; detail = $Detail }) | Select-Object -Last 50)
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
}

function Open-FfRecorder {
    $script:isOpen = $false
    $rc = $script:recorder.Start()
    if ($rc -ne 0) { return $rc }
    $script:isOpen = $true
    return 0
}

function Save-FfSegment {
    if (-not $script:isOpen) { return }
    $script:segIndex++
    $plain = Join-Path $SpoolDir ('seg-{0:D4}.wav' -f $script:segIndex)
    $wrote = $script:recorder.StopAndWriteWav($plain)
    $script:isOpen = $false
    if (-not $wrote -or -not [IO.File]::Exists($plain)) {
        Add-FfSpoolEvent -Type 'segment_lost' -Detail 'wasapi_empty_segment'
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
        if ([FfCoachWasapi.WasapiRecorder]::GetCaptureDeviceCount() -gt 0 -and (Open-FfRecorder) -eq 0) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$stoppedEarly = $false
try {
    Save-FfSpoolManifest -Dir $SpoolDir -Manifest $manifest
    $rc = Open-FfRecorder
    if ($rc -ne 0) { throw "WASAPI_RECORD_FAILED:$rc" }

    $total = [Diagnostics.Stopwatch]::StartNew()
    $segWatch = [Diagnostics.Stopwatch]::StartNew()
    $silentSince = $null
    $lastBeat = 0
    $devCount = [FfCoachWasapi.WasapiRecorder]::GetCaptureDeviceCount()
    $activeDevId = $script:recorder.ActiveDeviceId

    while ($total.Elapsed.TotalSeconds -lt $MaxSeconds) {
        if ($StopFlagPath -and [IO.File]::Exists($StopFlagPath)) { $stoppedEarly = $true; break }

        if ($segWatch.Elapsed.TotalSeconds -ge $SegmentSeconds) {
            Save-FfSegment
            if ((Open-FfRecorder) -ne 0) {
                $manifest.deviceLost = $true; Add-FfSpoolEvent -Type 'device_lost' -Detail 'reopen_failed'
                if (-not (Wait-FfDevice -TotalWatch $total)) { break }
                $manifest.deviceLost = $false; Add-FfSpoolEvent -Type 'device_recovered'
            }
            $activeDevId = $script:recorder.ActiveDeviceId
            $segWatch.Restart()
        }

        $nowCount = [FfCoachWasapi.WasapiRecorder]::GetCaptureDeviceCount()
        $nowDefId = [FfCoachWasapi.WasapiRecorder]::GetDefaultCaptureDeviceId()
        $devChanged = ($nowDefId -and $activeDevId -and $nowDefId -ne $activeDevId)
        if ($nowCount -ne $devCount -or $devChanged -or $script:recorder.DeviceLost -or -not $script:recorder.IsRecording) {
            # Headset unplugged / BT dropped / default device switched: keep what we have, resume on the new default.
            $detail = 'devices:' + $devCount + '->' + $nowCount + ';lost:' + $script:recorder.DeviceLost + ';hr:' + $script:recorder.LastError
            $devCount = $nowCount
            Save-FfSegment
            if ($nowCount -eq 0 -or (Open-FfRecorder) -ne 0) {
                $manifest.deviceLost = $true; Add-FfSpoolEvent -Type 'device_lost' -Detail $detail
                if (-not (Wait-FfDevice -TotalWatch $total)) { break }
                $devCount = [FfCoachWasapi.WasapiRecorder]::GetCaptureDeviceCount()
                $manifest.deviceLost = $false; Add-FfSpoolEvent -Type 'device_recovered'
            } else {
                Add-FfSpoolEvent -Type 'device_changed' -Detail $detail
            }
            $activeDevId = $script:recorder.ActiveDeviceId
            $segWatch.Restart()
            $silentSince = $null
        }

        if ($manifest.levelSupported) {
            $lvl = [int]$script:recorder.LastLevel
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
        captureBackend = 'wasapi_shared'
    })
} finally {
    if ($null -ne $script:recorder) { try { $script:recorder.Dispose() } catch {} }
    if (-not [string]::IsNullOrWhiteSpace($StopFlagPath) -and [IO.File]::Exists($StopFlagPath)) {
        try { [IO.File]::Delete($StopFlagPath) } catch {}
    }
}
