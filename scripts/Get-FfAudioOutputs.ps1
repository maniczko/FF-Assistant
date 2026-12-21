#requires -Version 5.1
# Read-only active Windows audio endpoint discovery (FF-123 / FF-126).
# Never plays audio and never activates any capture/microphone stream.
[CmdletBinding()]
param(
    [switch]$Json,
    [switch]$Detailed,
    [Alias('IncludeLoopbackEndpoints')]
    [switch]$IncludeCapture
)
$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace FfAudioOutputDiscovery {
    enum Flow { Render = 0, Capture = 1 }
    enum Role { Multimedia = 1 }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(Flow flow, uint mask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(Flow flow, Role role, out IMMDevice device);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, uint clsCtx, IntPtr activation, out IntPtr instance);
        [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }
    [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Explicit)] struct PropVariant {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pointer;
    }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
    public sealed class OutputDevice {
        public string Id { get; set; }
        public string Name { get; set; }
        public bool IsDefault { get; set; }
        public int FormFactor { get; set; }
        public string FormFactorName { get; set; }
    }
    public static class Discovery {
        [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
        static readonly PropertyKey FriendlyName = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
        static readonly PropertyKey FormFactorKey = new PropertyKey { fmtid = new Guid("1da5d803-d492-4edd-8c23-e0c0ffee7f0e"), pid = 0 };
        static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
        static string DeviceId(IMMDevice device) { string id; Check(device.GetId(out id)); return id; }
        static string MapFormFactor(int ff) {
            switch (ff) {
                case 0: return "RemoteNetworkDevice";
                case 1: return "Speakers";
                case 2: return "LineLevel";
                case 3: return "Headphones";
                case 4: return "Microphone";
                case 5: return "Headset";
                case 6: return "Handset";
                case 7: return "UnknownDigitalPassthrough";
                case 8: return "SPDIF";
                case 9: return "DigitalAudioDisplayDevice";
                default: return "Unknown";
            }
        }
        static void ReadProps(IMMDevice device, out string name, out int formFactor) {
            IPropertyStore store = null;
            PropVariant nameVal = new PropVariant();
            PropVariant ffVal = new PropVariant();
            name = "";
            formFactor = -1;
            try {
                Check(device.OpenPropertyStore(0, out store));
                var nk = FriendlyName;
                if (store.GetValue(ref nk, out nameVal) >= 0 && nameVal.vt == 31 && nameVal.pointer != IntPtr.Zero) {
                    name = Marshal.PtrToStringUni(nameVal.pointer) ?? "";
                }
                var fk = FormFactorKey;
                if (store != null && store.GetValue(ref fk, out ffVal) >= 0 && (ffVal.vt == 19 || ffVal.vt == 3 || ffVal.vt == 23)) {
                    formFactor = unchecked((int)(ffVal.pointer.ToInt64() & 0xFFFFFFFFL));
                }
            } finally {
                PropVariantClear(ref nameVal);
                PropVariantClear(ref ffVal);
                if (store != null) Marshal.ReleaseComObject(store);
            }
        }
        public static OutputDevice[] ListByFlow(int flowInt) {
            Flow flow = flowInt == 1 ? Flow.Capture : Flow.Render;
            IMMDeviceEnumerator e = null; IMMDeviceCollection devices = null; IMMDevice defaultDevice = null;
            try {
                e = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                int hr = e.GetDefaultAudioEndpoint(flow, Role.Multimedia, out defaultDevice);
                string defaultId = null;
                if (hr == 0 && defaultDevice != null) defaultId = DeviceId(defaultDevice);
                else if (hr != unchecked((int)0x80070490)) Check(hr);
                Check(e.EnumAudioEndpoints(flow, 1, out devices)); uint count; Check(devices.GetCount(out count));
                var result = new List<OutputDevice>();
                for (uint i = 0; i < count; i++) {
                    IMMDevice device = null;
                    try {
                        Check(devices.Item(i, out device)); string id = DeviceId(device);
                        string name; int ff;
                        ReadProps(device, out name, out ff);
                        result.Add(new OutputDevice {
                            Id = id,
                            Name = name,
                            IsDefault = id == defaultId,
                            FormFactor = ff,
                            FormFactorName = MapFormFactor(ff)
                        });
                    } finally { if (device != null) Marshal.ReleaseComObject(device); }
                }
                return result.ToArray();
            } finally {
                if (defaultDevice != null) Marshal.ReleaseComObject(defaultDevice);
                if (devices != null) Marshal.ReleaseComObject(devices);
                if (e != null) Marshal.ReleaseComObject(e);
            }
        }
        public static OutputDevice[] List() { return ListByFlow(0); }
    }
}
'@
if (-not ('FfAudioOutputDiscovery.Discovery' -as [type])) { Add-Type -TypeDefinition $source -Language CSharp }

function ConvertTo-FfAudioRouteClass {
    param($Device, [switch]$IsCapture)
    $name = [string]$Device.Name
    $ff = [int]$Device.FormFactor
    $isVirtual = ($name -match '(?i)(?:vb-audio|\bcable\b|voicemeeter|blackhole|stereo\s*mix|what\s*u\s*hear|loopback|virtual\s*audio|steam\s*streaming|\bndi\b|virtual\s*desktop|cable\s*input|cable\s*output|miks\s*stereo)')
    $isHeadphones = (-not $IsCapture) -and (-not $isVirtual) -and (
        ($ff -eq 3 -or $ff -eq 5 -or $ff -eq 6) -or
        ($name -match '(?i)(?:headphone|headset|earbud|airpods|s[l\u0142]uchawk|jabra|plantronics|poly\b|bose\b|wh-\d|wf-\d|beats|buds)')
    )
    $riskClass = if ($IsCapture) {
        if ($isVirtual) { 'capture_virtual_loopback' } else { 'capture_microphone' }
    } elseif ($isVirtual) {
        'blocked_virtual_loopback'
    } elseif ($isHeadphones) {
        'safe_headphones'
    } else {
        'caution_speakers'
    }
    return [ordered]@{
        Id = [string]$Device.Id
        Name = $name
        IsDefault = [bool]$Device.IsDefault
        FormFactor = $ff
        FormFactorName = [string]$Device.FormFactorName
        IsHeadphones = [bool]$isHeadphones
        IsVirtual = [bool]$isVirtual
        RiskClass = $riskClass
    }
}

$rawOutputs = @([FfAudioOutputDiscovery.Discovery]::ListByFlow(0))
if (-not $Detailed -and -not $IncludeCapture) {
    $simple = @($rawOutputs | ForEach-Object {
        [ordered]@{ Id = [string]$_.Id; Name = [string]$_.Name; IsDefault = [bool]$_.IsDefault }
    })
    if ($Json) {
        ConvertTo-Json -InputObject $simple -Depth 3 -Compress
    } else {
        $simple
    }
    return
}

$detailedOutputs = @($rawOutputs | ForEach-Object { ConvertTo-FfAudioRouteClass -Device $_ })
if ($IncludeCapture) {
    $rawCapture = @([FfAudioOutputDiscovery.Discovery]::ListByFlow(1))
    $detailedCapture = @($rawCapture | ForEach-Object { ConvertTo-FfAudioRouteClass -Device $_ -IsCapture })
    $payload = [ordered]@{
        Outputs = $detailedOutputs
        CaptureDevices = $detailedCapture
    }
    if ($Json) {
        ConvertTo-Json -InputObject $payload -Depth 4 -Compress
    } else {
        $payload
    }
} else {
    if ($Json) {
        ConvertTo-Json -InputObject $detailedOutputs -Depth 3 -Compress
    } else {
        $detailedOutputs
    }
}
