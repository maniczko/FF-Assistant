#requires -Version 5.1
# FF-123 / FF-124 / FF-126 / FF-127 / FF-129 Windows CoreAudio WASAPI streaming render player.
# Strictly render-only (never activates any microphone/capture endpoint).
[CmdletBinding()]
param(
    [switch]$Daemon,
    [switch]$TestTone,
    [switch]$SmokeSelfTest,
    [switch]$RestoreDuckOnly,
    [string]$DeviceId = '',
    [double]$Volume = 0.8,
    [switch]$DuckOther,
    [double]$DuckFactor = 0.55,
    [int]$ToneDurationMs = 240,
    [string]$DuckRestorePath = (Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'audio-duck-restore.json')
)
$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace FfWasapiRender {
    public enum AudioDataFlow { Render = 0 }
    public enum ShareMode { Shared = 0 }

    [StructLayout(LayoutKind.Sequential)]
    public struct WaveFormatEx {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint mask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, uint clsCtx, IntPtr activation, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        [PreserveSig] int OpenPropertyStore(uint access, out IntPtr properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient {
        [PreserveSig] int Initialize(ShareMode shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, ref WaveFormatEx pFormat, IntPtr audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint numBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint numPaddingFrames);
        [PreserveSig] int IsFormatSupported(ShareMode shareMode, ref WaveFormatEx pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioRenderClient {
        [PreserveSig] int GetBuffer(uint numFramesRequested, out IntPtr ppData);
        [PreserveSig] int ReleaseBuffer(uint numFramesWritten, uint dwFlags);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISimpleAudioVolume {
        [PreserveSig] int SetMasterVolume(float fLevel, ref Guid eventContext);
        [PreserveSig] int GetMasterVolume(out float pfLevel);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid eventContext);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2 {
        [PreserveSig] int GetAudioSessionControl(IntPtr audioSessionGuid, uint streamFlags, out IntPtr sessionControl);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr audioSessionGuid, uint streamFlags, out ISimpleAudioVolume audioVolume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator {
        [PreserveSig] int GetCount(out int sessionCount);
        [PreserveSig] int GetSession(int sessionIndex, out IAudioSessionControl2 session);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2 {
        [PreserveSig] int GetState(out int pRetVal);
        [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetGroupingParam(out Guid pRetVal);
        [PreserveSig] int SetGroupingParam(ref Guid @override, ref Guid eventContext);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr clientNotifications);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr clientNotifications);
        [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int GetProcessId(out uint pRetVal);
        [PreserveSig] int IsSystemSoundsSession();
        [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorCom { }

    public sealed class DuckSnapshotItem {
        public string InstanceId { get; set; }
        public float OriginalVolume { get; set; }
        public uint ProcessId { get; set; }
    }

    public sealed class DuckRestoreGuard {
        readonly string _deviceId;
        readonly DuckSnapshotItem[] _items;
        readonly string _ledgerPath;
        readonly Func<string, DuckSnapshotItem[], int> _restoreFn;
        int _restored;

        public DuckRestoreGuard(string deviceId, DuckSnapshotItem[] items, string ledgerPath)
            : this(deviceId, items, ledgerPath, WasapiStreamPlayer.RestoreDuckedSessions) { }

        public DuckRestoreGuard(string deviceId, DuckSnapshotItem[] items, string ledgerPath, Func<string, DuckSnapshotItem[], int> restoreFn) {
            _deviceId = deviceId;
            _items = items;
            _ledgerPath = ledgerPath;
            _restoreFn = restoreFn ?? WasapiStreamPlayer.RestoreDuckedSessions;
        }

        public bool IsRestored { get { return Interlocked.CompareExchange(ref _restored, 0, 0) != 0; } }

        public bool TryRestoreOnce() {
            if (Interlocked.Exchange(ref _restored, 1) != 0) return false;
            bool hadItems = _items != null && _items.Length > 0 && !string.IsNullOrEmpty(_deviceId);
            if (hadItems) {
                try { _restoreFn(_deviceId, _items); } catch { }
            }
            try {
                if (!string.IsNullOrEmpty(_ledgerPath) && System.IO.File.Exists(_ledgerPath)) {
                    System.IO.File.Delete(_ledgerPath);
                }
            } catch { }
            return hadItems;
        }

        public static void VerifySingleRestoreConcurrency(string ledgerPath, int threadCount) {
            int calls = 0;
            int trueReturns = 0;
            var item = new DuckSnapshotItem { InstanceId = "mock-teams-session", OriginalVolume = 0.75f, ProcessId = 4242 };
            var guard = new DuckRestoreGuard("mock-device", new[] { item }, ledgerPath, (dev, its) => {
                Interlocked.Increment(ref calls);
                return its != null ? its.Length : 0;
            });
            int n = Math.Max(2, Math.Min(16, threadCount));
            var gate = new ManualResetEventSlim(false);
            var threads = new Thread[n];
            for (int i = 0; i < n; i++) {
                threads[i] = new Thread(() => {
                    gate.Wait();
                    if (guard.TryRestoreOnce()) Interlocked.Increment(ref trueReturns);
                });
                threads[i].IsBackground = true;
                threads[i].Start();
            }
            gate.Set();
            for (int i = 0; i < n; i++) {
                threads[i].Join(2000);
            }
            if (guard.TryRestoreOnce()) Interlocked.Increment(ref trueReturns);
            if (calls != 1 || trueReturns != 1 || !guard.IsRestored) {
                throw new InvalidOperationException("DUCK_GUARD_RACE_FAILED: calls=" + calls + ", trueReturns=" + trueReturns + ", restored=" + guard.IsRestored);
            }
            if (!string.IsNullOrEmpty(ledgerPath) && System.IO.File.Exists(ledgerPath)) {
                throw new InvalidOperationException("DUCK_GUARD_LEDGER_NOT_DELETED");
            }
        }
    }

    public sealed class WasapiStreamPlayer : IDisposable {
        static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
        static readonly Guid IID_IAudioRenderClient = new Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2");
        static readonly Guid IID_ISimpleAudioVolume = new Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8");
        static readonly Guid IID_IAudioSessionManager2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
        const uint DEVICE_STATE_ACTIVE = 1;
        const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
        // AUTOCONVERTPCM | SRC_DEFAULT_QUALITY -> render native 24 kHz 16-bit mono PCM cleanly on any headphone rate
        const uint STREAM_FLAGS = 0x80000000u | 0x08000000u;

        IMMDevice _device;
        IAudioClient _client;
        IAudioRenderClient _render;
        ISimpleAudioVolume _sessionVolume;
        uint _bufferFrames;
        volatile bool _stopRequested;
        bool _started;
        volatile bool _disposed;
        int _disposeOnce;
        readonly object _comLock = new object();
        readonly object _asyncLock = new object();
        readonly Queue<byte[]> _asyncChunks = new Queue<byte[]>();
        bool _asyncEnded;
        bool _asyncRunning;
        Thread _asyncThread;
        DuckRestoreGuard _duckGuard;
        public static readonly object StdoutSync = new object();

        public static void WriteSyncLine(string jsonLine) {
            if (string.IsNullOrEmpty(jsonLine)) return;
            lock (StdoutSync) {
                Console.Out.WriteLine(jsonLine);
                Console.Out.Flush();
            }
        }

        public string DeviceId { get; private set; }
        public bool DeviceInvalidated { get; private set; }
        public bool StartedPlayback { get { return _started; } }

        public WasapiStreamPlayer(string deviceId, float volume) {
            if (string.IsNullOrWhiteSpace(deviceId)) throw new ArgumentException("output_not_selected");
            DeviceId = deviceId;
            IMMDeviceEnumerator en = null;
            try {
                en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                int hr = en.GetDevice(deviceId, out _device);
                if (hr < 0 || _device == null) throw new InvalidOperationException("output_disconnected");
                uint state;
                if (_device.GetState(out state) < 0 || state != DEVICE_STATE_ACTIVE) {
                    throw new InvalidOperationException("output_disconnected");
                }
                object clientObj;
                Guid iid = IID_IAudioClient;
                hr = _device.Activate(ref iid, 23, IntPtr.Zero, out clientObj);
                if (hr == AUDCLNT_E_DEVICE_INVALIDATED) throw new InvalidOperationException("output_disconnected");
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                _client = (IAudioClient)clientObj;

                var fmt = new WaveFormatEx {
                    wFormatTag = 1,
                    nChannels = 1,
                    nSamplesPerSec = 24000,
                    wBitsPerSample = 16,
                    nBlockAlign = 2,
                    nAvgBytesPerSec = 48000,
                    cbSize = 0
                };
                // 250 ms buffer in 100-ns units
                long hnsBuf = 2500000;
                hr = _client.Initialize(ShareMode.Shared, STREAM_FLAGS, hnsBuf, 0, ref fmt, IntPtr.Zero);
                if (hr == AUDCLNT_E_DEVICE_INVALIDATED) throw new InvalidOperationException("output_disconnected");
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);

                CheckHr(_client.GetBufferSize(out _bufferFrames));

                object renderObj;
                Guid riid = IID_IAudioRenderClient;
                CheckHr(_client.GetService(ref riid, out renderObj));
                _render = (IAudioRenderClient)renderObj;

                object volObj;
                Guid viid = IID_ISimpleAudioVolume;
                if (_client.GetService(ref viid, out volObj) >= 0 && volObj != null) {
                    _sessionVolume = (ISimpleAudioVolume)volObj;
                    SetVolume(volume);
                }
            } finally {
                if (en != null) Marshal.ReleaseComObject(en);
            }
        }

        void CheckHr(int hr) {
            if (hr == AUDCLNT_E_DEVICE_INVALIDATED) {
                DeviceInvalidated = true;
                throw new InvalidOperationException("output_disconnected");
            }
            if (hr < 0) Marshal.ThrowExceptionForHR(hr);
        }

        public void SetVolume(float volume) {
            float clamped = Math.Max(0.0f, Math.Min(1.0f, volume));
            lock (_comLock) {
                if (_disposed || _sessionVolume == null) return;
                Guid ctx = Guid.Empty;
                _sessionVolume.SetMasterVolume(clamped, ref ctx);
            }
        }

        public void RequestStop() {
            _stopRequested = true;
            lock (_asyncLock) {
                _asyncChunks.Clear();
                _asyncEnded = true;
                Monitor.PulseAll(_asyncLock);
            }
            lock (_comLock) {
                if (!_disposed && _client != null) {
                    try { _client.Stop(); } catch { }
                    try { _client.Reset(); } catch { }
                }
            }
        }

        public void AttachDuckGuard(DuckRestoreGuard guard) {
            _duckGuard = guard;
        }

        public bool TryRestoreDuckedSessionsOnce() {
            var guard = _duckGuard;
            return guard != null && guard.TryRestoreOnce();
        }

        public void StartAsyncWriter(string requestId, DuckSnapshotItem[] duckedItems, string duckLedgerPath) {
            DuckRestoreGuard guard = (duckedItems != null && duckedItems.Length > 0)
                ? new DuckRestoreGuard(DeviceId, duckedItems, duckLedgerPath)
                : null;
            StartAsyncWriter(requestId, guard);
        }

        public void StartAsyncWriter(string requestId, DuckRestoreGuard duckGuard) {
            lock (_asyncLock) {
                if (_asyncRunning || _disposed) return;
                _asyncRunning = true;
                _asyncEnded = false;
                if (duckGuard != null) _duckGuard = duckGuard;
            }
            var sw = System.Diagnostics.Stopwatch.StartNew();
            bool sentFirstAudible = false;
            _asyncThread = new Thread(() => {
                try {
                    while (!_stopRequested && !_disposed) {
                        byte[] nextChunk = null;
                        bool shouldDrain = false;
                        lock (_asyncLock) {
                            while (!_stopRequested && !_disposed && _asyncChunks.Count == 0 && !_asyncEnded) {
                                Monitor.Wait(_asyncLock, 50);
                            }
                            if (_stopRequested || _disposed) break;
                            if (_asyncChunks.Count > 0) {
                                nextChunk = _asyncChunks.Dequeue();
                            } else if (_asyncEnded) {
                                shouldDrain = true;
                            }
                        }
                        if (nextChunk != null) {
                            WritePcmBytes(nextChunk);
                            if (!sentFirstAudible && _started && !_stopRequested && !_disposed) {
                                sentFirstAudible = true;
                                double fa = Math.Round(sw.Elapsed.TotalMilliseconds, 2);
                                WriteSyncLine("{\"type\":\"first_audible\",\"requestId\":\"" + requestId + "\",\"first_audible_ms\":" + fa.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}");
                            }
                        } else if (shouldDrain) {
                            Drain();
                            if (!_stopRequested && !_disposed) {
                                double tot = Math.Round(sw.Elapsed.TotalMilliseconds, 2);
                                TryRestoreDuckedSessionsOnce();
                                WriteSyncLine("{\"type\":\"completed\",\"requestId\":\"" + requestId + "\",\"total_ms\":" + tot.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}");
                            }
                            break;
                        }
                    }
                } catch (Exception ex) {
                    if (!_stopRequested && !_disposed) {
                        string code = (DeviceInvalidated || ex.Message == "output_disconnected") ? "output_disconnected" : "audio_unavailable";
                        TryRestoreDuckedSessionsOnce();
                        WriteSyncLine("{\"type\":\"error\",\"requestId\":\"" + requestId + "\",\"code\":\"" + code + "\"}");
                    }
                } finally {
                    lock (_asyncLock) { _asyncRunning = false; }
                }
            });
            _asyncThread.IsBackground = true;
            _asyncThread.Start();
        }

        public void EnqueuePcmBytes(byte[] pcmBytes) {
            if (_disposed || _stopRequested || pcmBytes == null || pcmBytes.Length < 2) return;
            lock (_asyncLock) {
                if (_stopRequested || _disposed) return;
                _asyncChunks.Enqueue(pcmBytes);
                Monitor.PulseAll(_asyncLock);
            }
        }

        public void MarkAsyncEnd() {
            lock (_asyncLock) {
                _asyncEnded = true;
                Monitor.PulseAll(_asyncLock);
            }
        }

        public void WritePcmBytes(byte[] pcmBytes) {
            if (_disposed || _stopRequested || pcmBytes == null || pcmBytes.Length < 2) return;
            int totalFrames = pcmBytes.Length / 2;
            int offsetFrames = 0;
            while (offsetFrames < totalFrames && !_stopRequested && !_disposed) {
                bool needSleep = false;
                lock (_comLock) {
                    if (_disposed || _stopRequested || _client == null || _render == null) return;
                    uint padding;
                    CheckHr(_client.GetCurrentPadding(out padding));
                    uint avail = _bufferFrames > padding ? _bufferFrames - padding : 0;
                    if (avail == 0) {
                        if (!_started) {
                            CheckHr(_client.Start());
                            _started = true;
                        }
                        needSleep = true;
                    } else {
                        uint toWrite = (uint)Math.Min((int)avail, totalFrames - offsetFrames);
                        IntPtr ptr;
                        CheckHr(_render.GetBuffer(toWrite, out ptr));
                        Marshal.Copy(pcmBytes, offsetFrames * 2, ptr, (int)(toWrite * 2));
                        CheckHr(_render.ReleaseBuffer(toWrite, 0));
                        offsetFrames += (int)toWrite;
                        if (!_started) {
                            CheckHr(_client.Start());
                            _started = true;
                        }
                    }
                }
                if (needSleep) {
                    Thread.Sleep(5);
                }
            }
        }

        public void Drain() {
            if (_disposed || _stopRequested || !_started) return;
            int maxWaitLoops = 120; // <= 600 ms safety bound
            for (int i = 0; i < maxWaitLoops && !_stopRequested && !_disposed; i++) {
                uint padding;
                lock (_comLock) {
                    if (_disposed || _stopRequested || _client == null) return;
                    CheckHr(_client.GetCurrentPadding(out padding));
                }
                if (padding == 0) break;
                Thread.Sleep(5);
            }
            lock (_comLock) {
                if (!_disposed && !_stopRequested && _client != null) {
                    try { _client.Stop(); } catch { }
                }
            }
        }

        public void Dispose() {
            if (Interlocked.Exchange(ref _disposeOnce, 1) != 0) return;
            RequestStop();
            Thread worker = _asyncThread;
            if (worker != null && worker != Thread.CurrentThread && worker.IsAlive) {
                try { worker.Join(500); } catch { }
            }
            lock (_comLock) {
                _disposed = true;
                if (_sessionVolume != null) { try { Marshal.ReleaseComObject(_sessionVolume); } catch { } _sessionVolume = null; }
                if (_render != null) { try { Marshal.ReleaseComObject(_render); } catch { } _render = null; }
                if (_client != null) { try { Marshal.ReleaseComObject(_client); } catch { } _client = null; }
                if (_device != null) { try { Marshal.ReleaseComObject(_device); } catch { } _device = null; }
            }
            TryRestoreDuckedSessionsOnce();
        }

        public static DuckSnapshotItem[] DuckOtherSessions(string deviceId, uint selfPid, float factor) {
            var restored = new List<DuckSnapshotItem>();
            if (string.IsNullOrWhiteSpace(deviceId)) return restored.ToArray();
            float clamped = Math.Max(0.25f, Math.Min(0.9f, factor));
            IMMDeviceEnumerator en = null;
            IMMDevice dev = null;
            IAudioSessionManager2 mgr = null;
            IAudioSessionEnumerator sen = null;
            try {
                en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                if (en.GetDevice(deviceId, out dev) < 0 || dev == null) return restored.ToArray();
                object mgrObj;
                Guid iid = IID_IAudioSessionManager2;
                if (dev.Activate(ref iid, 23, IntPtr.Zero, out mgrObj) < 0 || mgrObj == null) return restored.ToArray();
                mgr = (IAudioSessionManager2)mgrObj;
                if (mgr.GetSessionEnumerator(out sen) < 0 || sen == null) return restored.ToArray();
                int count = 0;
                sen.GetCount(out count);
                for (int i = 0; i < count; i++) {
                    IAudioSessionControl2 s2 = null;
                    try {
                        if (sen.GetSession(i, out s2) < 0 || s2 == null) continue;
                        if (s2.IsSystemSoundsSession() == 0) continue;
                        uint pid = 0;
                        s2.GetProcessId(out pid);
                        if (pid == 0 || pid == selfPid) continue;
                        int state = 0;
                        if (s2.GetState(out state) < 0 || state != 1) continue; // Active only
                        var sav = s2 as ISimpleAudioVolume;
                        if (sav == null) continue;
                        string instId = "";
                        s2.GetSessionInstanceIdentifier(out instId);
                        if (string.IsNullOrEmpty(instId)) continue;
                        float curVol = 1.0f;
                        if (sav.GetMasterVolume(out curVol) < 0) continue;
                        float targetVol = Math.Max(0.05f, curVol * clamped);
                        if (targetVol < curVol) {
                            Guid ctx = Guid.Empty;
                            if (sav.SetMasterVolume(targetVol, ref ctx) >= 0) {
                                restored.Add(new DuckSnapshotItem { InstanceId = instId, OriginalVolume = curVol, ProcessId = pid });
                            }
                        }
                    } finally {
                        if (s2 != null) Marshal.ReleaseComObject(s2);
                    }
                }
            } catch {
            } finally {
                if (sen != null) Marshal.ReleaseComObject(sen);
                if (mgr != null) Marshal.ReleaseComObject(mgr);
                if (dev != null) Marshal.ReleaseComObject(dev);
                if (en != null) Marshal.ReleaseComObject(en);
            }
            return restored.ToArray();
        }

        public static int RestoreDuckedSessions(string deviceId, DuckSnapshotItem[] items) {
            if (string.IsNullOrWhiteSpace(deviceId) || items == null || items.Length == 0) return 0;
            int countRestored = 0;
            var map = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            foreach (var it in items) {
                if (it != null && !string.IsNullOrEmpty(it.InstanceId)) map[it.InstanceId] = it.OriginalVolume;
            }
            if (map.Count == 0) return 0;
            IMMDeviceEnumerator en = null;
            IMMDevice dev = null;
            IAudioSessionManager2 mgr = null;
            IAudioSessionEnumerator sen = null;
            try {
                en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                if (en.GetDevice(deviceId, out dev) < 0 || dev == null) return 0;
                object mgrObj;
                Guid iid = IID_IAudioSessionManager2;
                if (dev.Activate(ref iid, 23, IntPtr.Zero, out mgrObj) < 0 || mgrObj == null) return 0;
                mgr = (IAudioSessionManager2)mgrObj;
                if (mgr.GetSessionEnumerator(out sen) < 0 || sen == null) return 0;
                int count = 0;
                sen.GetCount(out count);
                for (int i = 0; i < count; i++) {
                    IAudioSessionControl2 s2 = null;
                    try {
                        if (sen.GetSession(i, out s2) < 0 || s2 == null) continue;
                        string instId = "";
                        s2.GetSessionInstanceIdentifier(out instId);
                        float orig;
                        if (!string.IsNullOrEmpty(instId) && map.TryGetValue(instId, out orig)) {
                            var sav = s2 as ISimpleAudioVolume;
                            if (sav != null) {
                                Guid ctx = Guid.Empty;
                                if (sav.SetMasterVolume(Math.Max(0.0f, Math.Min(1.0f, orig)), ref ctx) >= 0) countRestored++;
                            }
                        }
                    } finally {
                        if (s2 != null) Marshal.ReleaseComObject(s2);
                    }
                }
            } catch {
            } finally {
                if (sen != null) Marshal.ReleaseComObject(sen);
                if (mgr != null) Marshal.ReleaseComObject(mgr);
                if (dev != null) Marshal.ReleaseComObject(dev);
                if (en != null) Marshal.ReleaseComObject(en);
            }
            return countRestored;
        }
    }
}
'@
if (-not ('FfWasapiRender.WasapiStreamPlayer' -as [type])) { Add-Type -TypeDefinition $source -Language CSharp }

function Write-FfNdjson {
    param([hashtable]$Payload)
    $json = ConvertTo-Json -InputObject $Payload -Depth 6 -Compress
    [FfWasapiRender.WasapiStreamPlayer]::WriteSyncLine($json)
}

function Restore-FfPendingDuckLedger {
    param([string]$LedgerPath)
    if ([string]::IsNullOrWhiteSpace($LedgerPath) -or -not [IO.File]::Exists($LedgerPath)) { return }
    try {
        $raw = [IO.File]::ReadAllText($LedgerPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($raw -and $raw.deviceId -and $raw.items) {
            $arr = @($raw.items | ForEach-Object {
                $it = New-Object FfWasapiRender.DuckSnapshotItem
                $it.InstanceId = [string]$_.InstanceId
                $it.OriginalVolume = [float]$_.OriginalVolume
                $it.ProcessId = [uint32]$_.ProcessId
                $it
            })
            [void][FfWasapiRender.WasapiStreamPlayer]::RestoreDuckedSessions([string]$raw.deviceId, $arr)
        }
        [IO.File]::Delete($LedgerPath)
    } catch {}
}

function Save-FfDuckLedger {
    param([string]$LedgerPath, [string]$TargetDeviceId, [FfWasapiRender.DuckSnapshotItem[]]$Items)
    if ([string]::IsNullOrWhiteSpace($LedgerPath) -or $null -eq $Items -or $Items.Length -eq 0) { return }
    try {
        $dir = Split-Path -Parent $LedgerPath
        if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        $obj = [ordered]@{
            deviceId = $TargetDeviceId
            items = @($Items | ForEach-Object { [ordered]@{ InstanceId = $_.InstanceId; OriginalVolume = $_.OriginalVolume; ProcessId = $_.ProcessId } })
        }
        [IO.File]::WriteAllText($LedgerPath, (ConvertTo-Json -InputObject $obj -Depth 4 -Compress), [Text.UTF8Encoding]::new($false))
    } catch {}
}

function New-FfSoftChimePcm24k {
    param([int]$DurationMs = 240)
    $rate = 24000
    $samples = [Math]::Max(240, [int]($rate * ([Math]::Min(1000, [Math]::Max(60, $DurationMs))) / 1000.0))
    $bytes = New-Object byte[] ($samples * 2)
    $amp = 3200.0
    for ($i = 0; $i -lt $samples; $i++) {
        $t = $i / [double]$rate
        $env = [Math]::Sin([Math]::PI * ($i / [double]$samples))
        $freq = if ($i -lt ($samples / 2)) { 587.33 } else { 880.0 }
        $v = [int16]([Math]::Round($amp * $env * [Math]::Sin(2.0 * [Math]::PI * $freq * $t)))
        $bytes[$i * 2] = [byte]($v -band 0xFF)
        $bytes[$i * 2 + 1] = [byte](($v -shr 8) -band 0xFF)
    }
    return ,$bytes
}

Restore-FfPendingDuckLedger -LedgerPath $DuckRestorePath
if ($RestoreDuckOnly) { return }

if ($SmokeSelfTest) {
    $chime = New-FfSoftChimePcm24k -DurationMs 80
    if ($chime.Length -lt 1000) { throw 'SILENT_CHIME_TOO_SHORT' }
    # Verify atomic single-restore ducking guard across concurrent threads (FF-RA-02)
    $tmpLedger = Join-Path ([IO.Path]::GetTempPath()) ('ff-duck-guard-' + [Guid]::NewGuid().ToString('N') + '.json')
    [IO.File]::WriteAllText($tmpLedger, '{"deviceId":"mock","items":[]}', [Text.UTF8Encoding]::new($false))
    [FfWasapiRender.DuckRestoreGuard]::VerifySingleRestoreConcurrency($tmpLedger, 8)
    if (-not [string]::IsNullOrWhiteSpace($DeviceId)) {
        $player = New-Object FfWasapiRender.WasapiStreamPlayer($DeviceId, ([float]0.0))
        try {
            $zeros = New-Object byte[] 960
            $sw = [Diagnostics.Stopwatch]::StartNew()
            $player.WritePcmBytes($zeros)
            $sw.Stop()
            $stopSw = [Diagnostics.Stopwatch]::StartNew()
            $player.RequestStop()
            $stopSw.Stop()
        } finally {
            $player.Dispose()
            $player.Dispose()
        }
        # FF-RA-02: rapid async writer start/enqueue/stop/dispose race stress check
        $asyncZeros = New-Object byte[] 4800
        for ($i = 0; $i -lt 5; $i++) {
            $ap = New-Object FfWasapiRender.WasapiStreamPlayer($DeviceId, ([float]0.0))
            try {
                $ap.StartAsyncWriter(('smoke-' + $i), $null)
                $ap.EnqueuePcmBytes($asyncZeros)
                $ap.EnqueuePcmBytes($asyncZeros)
                Start-Sleep -Milliseconds 10
                $ap.RequestStop()
            } finally {
                $ap.Dispose()
            }
        }
        Write-Output ("PASS: WASAPI render self-test on deviceId (firstFrameMs=" + [int]$sw.ElapsedMilliseconds + ", stopMs=" + [int]$stopSw.ElapsedMilliseconds + ", asyncDisposeCycles=5, duckGuard=1x)")
    } else {
        Write-Output 'PASS: WASAPI render C# compile, atomic duck guard, and PCM buffer checks passed (no hardware device played).'
    }
    return
}

if ($TestTone) {
    if ([string]::IsNullOrWhiteSpace($DeviceId)) { throw 'output_not_selected' }
    $ducked = @()
    $duckGuard = $null
    $player = New-Object FfWasapiRender.WasapiStreamPlayer($DeviceId, ([float][Math]::Max(0.0, [Math]::Min(1.0, $Volume))))
    try {
        if ($DuckOther) {
            $ducked = [FfWasapiRender.WasapiStreamPlayer]::DuckOtherSessions($DeviceId, [uint32]$PID, ([float]$DuckFactor))
            Save-FfDuckLedger -LedgerPath $DuckRestorePath -TargetDeviceId $DeviceId -Items $ducked
            if ($ducked.Length -gt 0) {
                $duckGuard = New-Object FfWasapiRender.DuckRestoreGuard($DeviceId, $ducked, $DuckRestorePath)
                $player.AttachDuckGuard($duckGuard)
            }
        }
        $pcm = New-FfSoftChimePcm24k -DurationMs $ToneDurationMs
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $player.WritePcmBytes($pcm)
        $firstMs = [math]::Round($sw.Elapsed.TotalMilliseconds, 2)
        $player.Drain()
        Write-FfNdjson @{ type = 'test_tone'; ok = $true; deviceId = $DeviceId; first_audible_ms = $firstMs }
    } finally {
        $player.Dispose()
        if ($null -ne $duckGuard) {
            try { [void]$duckGuard.TryRestoreOnce() } catch {}
        }
    }
    return
}

if ($Daemon) {
    [Console]::InputEncoding = [Text.Encoding]::UTF8
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    Write-FfNdjson @{ type = 'ready' }
    $player = $null
    $activeDeviceId = ''
    $activeReqId = ''
    $activeDucked = @()
    $activeDuckGuard = $null
    $firstFrameSent = $false
    $startSw = $null

    $cleanupActive = {
        param([bool]$EmitStopped = $false)
        if ($null -ne $player) {
            try { $player.RequestStop() } catch {}
            try { $player.Dispose() } catch {}
            $player = $null
        }
        if ($null -ne $activeDuckGuard) {
            try { [void]$activeDuckGuard.TryRestoreOnce() } catch {}
            $activeDuckGuard = $null
        }
        $activeDucked = @()
        if ($EmitStopped -and $activeReqId) {
            Write-FfNdjson @{ type = 'stopped'; requestId = $activeReqId }
        }
        $activeDeviceId = ''
        $activeReqId = ''
        $firstFrameSent = $false
        $startSw = $null
    }

    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $msg = $null
        try { $msg = $line | ConvertFrom-Json } catch { continue }
        $cmd = [string]$msg.cmd
        if ($cmd -eq 'ping') {
            Write-FfNdjson @{ type = 'pong' }
        } elseif ($cmd -eq 'probe') {
            $reqId = [string]$msg.requestId
            try {
                $probePath = Join-Path $PSScriptRoot 'Get-FfAudioOutputs.ps1'
                $probeData = if ([IO.File]::Exists($probePath)) { & $probePath -Detailed -IncludeLoopbackEndpoints } else { @{ Outputs = @(); CaptureDevices = @() } }
                Write-FfNdjson @{
                    type = 'probe_result'
                    requestId = $reqId
                    ok = $true
                    outputs = @($probeData.Outputs)
                    captureDevices = @($probeData.CaptureDevices)
                }
            } catch {
                Write-FfNdjson @{ type = 'probe_result'; requestId = $reqId; ok = $false; outputs = @(); captureDevices = @() }
            }
        } elseif ($cmd -eq 'quit') {
            & $cleanupActive $false
            break
        } elseif ($cmd -eq 'stop') {
            $reqId = if ($msg.requestId) { [string]$msg.requestId } else { $activeReqId }
            $stopSw = [Diagnostics.Stopwatch]::StartNew()
            & $cleanupActive $false
            $stopSw.Stop()
            Write-FfNdjson @{ type = 'stopped'; requestId = $reqId; stop_ms = [math]::Round($stopSw.Elapsed.TotalMilliseconds, 2) }
        } elseif ($cmd -eq 'start') {
            & $cleanupActive $false
            $reqId = [string]$msg.requestId
            $devId = [string]$msg.deviceId
            $vol = if ($null -ne $msg.volume) { [float]$msg.volume } else { [float]0.8 }
            $duck = [bool]$msg.duckOther
            $dFactor = if ($null -ne $msg.duckFactor) { [float]$msg.duckFactor } else { [float]0.55 }
            try {
                $player = New-Object FfWasapiRender.WasapiStreamPlayer($devId, $vol)
                $activeDeviceId = $devId
                $activeReqId = $reqId
                $firstFrameSent = $false
                $startSw = [Diagnostics.Stopwatch]::StartNew()
                if ($duck) {
                    $activeDucked = [FfWasapiRender.WasapiStreamPlayer]::DuckOtherSessions($devId, [uint32]$PID, $dFactor)
                    Save-FfDuckLedger -LedgerPath $DuckRestorePath -TargetDeviceId $devId -Items $activeDucked
                    if ($activeDucked.Length -gt 0) {
                        $activeDuckGuard = New-Object FfWasapiRender.DuckRestoreGuard($devId, $activeDucked, $DuckRestorePath)
                    } else {
                        $activeDuckGuard = $null
                    }
                } else {
                    $activeDucked = @()
                    $activeDuckGuard = $null
                }
                $player.StartAsyncWriter($reqId, $activeDuckGuard)
                Write-FfNdjson @{ type = 'started'; requestId = $reqId; deviceId = $devId }
            } catch {
                $errCode = if ($_.Exception.Message -eq 'output_disconnected' -or ($_.Exception.InnerException -and $_.Exception.InnerException.Message -eq 'output_disconnected')) {
                    'output_disconnected'
                } else {
                    'audio_unavailable'
                }
                & $cleanupActive $false
                Write-FfNdjson @{ type = 'error'; requestId = $reqId; code = $errCode }
            }
        } elseif ($cmd -eq 'chunk') {
            if ($null -eq $player) { continue }
            $reqId = [string]$msg.requestId
            if ($reqId -and $activeReqId -and $reqId -cne $activeReqId) { continue }
            try {
                $pcm = [Convert]::FromBase64String([string]$msg.pcmBase64)
                $player.EnqueuePcmBytes($pcm)
            } catch {
                $curReq = $activeReqId
                & $cleanupActive $false
                Write-FfNdjson @{ type = 'error'; requestId = $curReq; code = 'audio_unavailable' }
            }
        } elseif ($cmd -eq 'end') {
            if ($null -eq $player) { continue }
            $reqId = [string]$msg.requestId
            if ($reqId -and $activeReqId -and $reqId -cne $activeReqId) { continue }
            $player.MarkAsyncEnd()
        }
    }
    & $cleanupActive $false
}
