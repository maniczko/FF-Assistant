#requires -Version 5.1
# Read-only active Windows audio output discovery. No audio is played.
[CmdletBinding()]
param([switch]$Json)
$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace FfAudioOutputDiscovery {
    enum Flow { Render = 0 }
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
    [StructLayout(LayoutKind.Explicit)] struct PropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr pointer; }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
    public sealed class OutputDevice { public string Id { get; set; } public string Name { get; set; } public bool IsDefault { get; set; } }
    public static class Discovery {
        [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
        static readonly PropertyKey FriendlyName = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
        static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
        static string DeviceId(IMMDevice device) { string id; Check(device.GetId(out id)); return id; }
        static string Name(IMMDevice device) {
            IPropertyStore store = null; PropVariant value = new PropVariant();
            try {
                Check(device.OpenPropertyStore(0, out store)); var key = FriendlyName;
                Check(store.GetValue(ref key, out value));
                return value.vt == 31 && value.pointer != IntPtr.Zero ? Marshal.PtrToStringUni(value.pointer) : "";
            } finally { PropVariantClear(ref value); if (store != null) Marshal.ReleaseComObject(store); }
        }
        public static OutputDevice[] List() {
            IMMDeviceEnumerator e = null; IMMDeviceCollection devices = null; IMMDevice defaultDevice = null;
            try {
                e = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                int hr = e.GetDefaultAudioEndpoint(Flow.Render, Role.Multimedia, out defaultDevice);
                string defaultId = null;
                if (hr == 0 && defaultDevice != null) defaultId = DeviceId(defaultDevice);
                else if (hr != unchecked((int)0x80070490)) Check(hr);
                Check(e.EnumAudioEndpoints(Flow.Render, 1, out devices)); uint count; Check(devices.GetCount(out count));
                var result = new List<OutputDevice>();
                for (uint i = 0; i < count; i++) {
                    IMMDevice device = null;
                    try {
                        Check(devices.Item(i, out device)); string id = DeviceId(device);
                        result.Add(new OutputDevice { Id = id, Name = Name(device), IsDefault = id == defaultId });
                    } finally { if (device != null) Marshal.ReleaseComObject(device); }
                }
                return result.ToArray();
            } finally {
                if (defaultDevice != null) Marshal.ReleaseComObject(defaultDevice);
                if (devices != null) Marshal.ReleaseComObject(devices);
                if (e != null) Marshal.ReleaseComObject(e);
            }
        }
    }
}
'@
if (-not ('FfAudioOutputDiscovery.Discovery' -as [type])) { Add-Type -TypeDefinition $source -Language CSharp }
$outputs = @([FfAudioOutputDiscovery.Discovery]::List())
if ($Json) {
    ConvertTo-Json -InputObject $outputs -Depth 3 -Compress
} else {
    $outputs
}
