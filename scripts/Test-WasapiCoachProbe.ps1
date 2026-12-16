#requires -Version 5.1
# FF-232: Non-destructive Windows 11 WASAPI audio endpoint probe.
# Inspects default Capture (mic) and Render (output) devices without recording any audio.

[CmdletBinding()]
param(
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

$csharp = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace FfCoachAudio {
    public class DeviceProbeResult {
        public int CaptureDeviceCount { get; set; }
        public int RenderDeviceCount { get; set; }
        public string DefaultCaptureName { get; set; }
        public string DefaultRenderName { get; set; }
        public bool IsHeadsetOrHeadphones { get; set; }
        public bool EchoRiskWarning { get; set; }
        public bool CaptureReady { get; set; }
        public string ErrorMessage { get; set; }
    }

    internal enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
    internal enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    // [PreserveSig]: the methods return HRESULTs that the code checks (== 0). Without it the CLR throws
    // instead, e.g. E_NOTFOUND (0x80070490) from GetDefaultAudioEndpoint on a machine with no audio device.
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
        [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, out IntPtr ppInterface);
        [PreserveSig] int OpenPropertyStore(uint stgmAccess, out IPropertyStore ppProperties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        [PreserveSig] int GetState(out uint pdwState);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pointerValue;
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IPropertyStore {
        [PreserveSig] int GetCount(out uint cProps);
        [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorCom { }

    public static class WasapiProbe {
        private static readonly PROPERTYKEY PKEY_Device_FriendlyName = new PROPERTYKEY {
            fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),
            pid = 14
        };

        private static string ReadFriendlyName(IMMDevice dev) {
            if (dev == null) return "";
            IPropertyStore store;
            int hr = dev.OpenPropertyStore(0, out store);
            if (hr != 0 || store == null) return "";
            PROPERTYKEY key = PKEY_Device_FriendlyName;
            PROPVARIANT pv;
            hr = store.GetValue(ref key, out pv);
            if (hr != 0 || pv.vt != 31 || pv.pointerValue == IntPtr.Zero) return "";
            string name = Marshal.PtrToStringUni(pv.pointerValue);
            Marshal.FreeCoTaskMem(pv.pointerValue);
            return name ?? "";
        }

        public static DeviceProbeResult Probe() {
            var res = new DeviceProbeResult();
            try {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                IMMDeviceCollection capCol;
                IMMDeviceCollection renCol;
                uint capCount = 0;
                uint renCount = 0;
                if (enumerator.EnumAudioEndpoints(EDataFlow.eCapture, 1, out capCol) == 0 && capCol != null) {
                    capCol.GetCount(out capCount);
                }
                if (enumerator.EnumAudioEndpoints(EDataFlow.eRender, 1, out renCol) == 0 && renCol != null) {
                    renCol.GetCount(out renCount);
                }
                res.CaptureDeviceCount = (int)capCount;
                res.RenderDeviceCount = (int)renCount;

                IMMDevice defCap = null;
                if (enumerator.GetDefaultAudioEndpoint(EDataFlow.eCapture, ERole.eCommunications, out defCap) == 0 && defCap != null) {
                    res.DefaultCaptureName = ReadFriendlyName(defCap);
                }
                IMMDevice defRen = null;
                if (enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eCommunications, out defRen) == 0 && defRen != null) {
                    res.DefaultRenderName = ReadFriendlyName(defRen);
                }

                string renLower = (res.DefaultRenderName ?? "").ToLowerInvariant();
                bool isHeadset = renLower.Contains("head") || renLower.Contains("sluchaw") || renLower.Contains("earphone") || renLower.Contains("airpods") || renLower.Contains("jabra") || renLower.Contains("poly") || renLower.Contains("plantronics");
                res.IsHeadsetOrHeadphones = isHeadset;
                res.EchoRiskWarning = !string.IsNullOrEmpty(res.DefaultRenderName) && !isHeadset;
                res.CaptureReady = res.CaptureDeviceCount > 0 && !string.IsNullOrEmpty(res.DefaultCaptureName);
            } catch (Exception ex) {
                res.ErrorMessage = ex.Message;
            }
            return res;
        }
    }
}
'@

if (-not ('FfCoachAudio.WasapiProbe' -as [type])) {
    Add-Type -TypeDefinition $csharp -Language CSharp
}

$probe = [FfCoachAudio.WasapiProbe]::Probe()
$result = [pscustomobject]@{
    probedAtUtc = [DateTime]::UtcNow.ToString('o')
    captureReady = [bool]$probe.CaptureReady
    captureDeviceCount = [int]$probe.CaptureDeviceCount
    renderDeviceCount = [int]$probe.RenderDeviceCount
    defaultCaptureName = [string]$probe.DefaultCaptureName
    defaultRenderName = [string]$probe.DefaultRenderName
    isHeadsetOrHeadphones = [bool]$probe.IsHeadsetOrHeadphones
    echoRiskWarning = [bool]$probe.EchoRiskWarning
    errorMessage = [string]$probe.ErrorMessage
}

if ($Json) {
    $result | ConvertTo-Json -Depth 3 -Compress
} else {
    $result | Format-List
}
