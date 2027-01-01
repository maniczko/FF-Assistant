#requires -Version 5.1
# Fireflies-inspired modern WPF notification overlay (PowerShell 5.1 STA, ASCII-only source).
# Visual design: dark frosted card, subtle purple accent, formatted bullet/bold text,
# quick-command switch pills, auto-hide paused on hover, zero focus stealing (WS_EX_NOACTIVATE).

# All native types of the shell are compiled by one C# compiler run and cached as a
# content-addressed .dll in %LOCALAPPDATA%\FfAssistant-P0\cache so subsequent startups skip csc.exe.
function global:Initialize-FfNativeInterop {
    $sources = [ordered]@{
        FfWpfPopupWin32 = @'
public static class FfWpfPopupWin32 {
    public const int GWL_EXSTYLE = -20;
    public const long WS_EX_NOACTIVATE = 0x08000000L;
    public const long WS_EX_TOOLWINDOW = 0x00000080L;
    public const int SW_HIDE = 0;
    public const int SW_SHOWNA = 8;
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    public static void SetNoActivate(IntPtr hWnd, bool noActivate) {
        if (hWnd == IntPtr.Zero) return;
        if (IntPtr.Size == 8) {
            long ex = GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64();
            long next = noActivate ? (ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) : ((ex & ~WS_EX_NOACTIVATE) | WS_EX_TOOLWINDOW);
            SetWindowLongPtr64(hWnd, GWL_EXSTYLE, new IntPtr(next));
        } else {
            int ex = GetWindowLong32(hWnd, GWL_EXSTYLE);
            int next = noActivate ? (ex | (int)WS_EX_NOACTIVATE | (int)WS_EX_TOOLWINDOW) : ((ex & ~(int)WS_EX_NOACTIVATE) | (int)WS_EX_TOOLWINDOW);
            SetWindowLong32(hWnd, GWL_EXSTYLE, next);
        }
    }
    public static void ApplyNoActivateStyle(IntPtr hWnd) {
        SetNoActivate(hWnd, true);
    }
}
'@
        FfAppIdentityWin32 = @'
public static class FfAppIdentityWin32 {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct PROPVARIANT {
        public ushort vt;
        public ushort r1;
        public ushort r2;
        public ushort r3;
        public IntPtr ptr;
        public IntPtr ptr2;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PROPERTYKEY pkey);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        int Commit();
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll")] public static extern int GetCurrentProcessExplicitAppUserModelID(out IntPtr appId);
    [DllImport("shell32.dll")] public static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, out IPropertyStore propertyStore);
    [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", EntryPoint="SetClassLongPtr", SetLastError=true)] private static extern IntPtr SetClassLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    [DllImport("user32.dll", EntryPoint="SetClassLong", SetLastError=true)] private static extern uint SetClassLong32(IntPtr hWnd, int nIndex, uint dwNewLong);
    public static void SetClassIcon(IntPtr hwnd, IntPtr bigIcon, IntPtr smallIcon) {
        if (hwnd == IntPtr.Zero) return;
        if (bigIcon != IntPtr.Zero) {
            SendMessage(hwnd, 0x0080, new IntPtr(1), bigIcon);
            if (IntPtr.Size == 8) SetClassLongPtr64(hwnd, -14, bigIcon);
            else SetClassLong32(hwnd, -14, unchecked((uint)bigIcon.ToInt32()));
        }
        if (smallIcon != IntPtr.Zero) {
            SendMessage(hwnd, 0x0080, IntPtr.Zero, smallIcon);
            if (IntPtr.Size == 8) SetClassLongPtr64(hwnd, -34, smallIcon);
            else SetClassLong32(hwnd, -34, unchecked((uint)smallIcon.ToInt32()));
        }
    }
    private static void SetProp(IPropertyStore ps, Guid fmtid, uint pid, string val) {
        if (string.IsNullOrEmpty(val)) return;
        PROPERTYKEY k = new PROPERTYKEY { fmtid = fmtid, pid = pid };
        PROPVARIANT pv = new PROPVARIANT { vt = 31, ptr = Marshal.StringToCoTaskMemUni(val) };
        try { ps.SetValue(ref k, ref pv); } finally { if (pv.ptr != IntPtr.Zero) Marshal.FreeCoTaskMem(pv.ptr); }
    }
    public static bool SetWindowIdentity(IntPtr hwnd, string appId, string iconResource, string displayName) {
        if (hwnd == IntPtr.Zero) return false;
        try {
            Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
            IPropertyStore ps;
            if (SHGetPropertyStoreForWindow(hwnd, ref iid, out ps) != 0 || ps == null) return false;
            try {
                Guid g = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
                SetProp(ps, g, 5, appId);
                SetProp(ps, g, 3, iconResource);
                SetProp(ps, g, 4, displayName);
                ps.Commit();
                return true;
            } finally { Marshal.ReleaseComObject(ps); }
        } catch { return false; }
    }
    public static string Get() {
        IntPtr p;
        if (GetCurrentProcessExplicitAppUserModelID(out p) != 0 || p == IntPtr.Zero) { return null; }
        try { return Marshal.PtrToStringUni(p); } finally { Marshal.FreeCoTaskMem(p); }
    }
}
'@
        FfDwmChromeWin32 = @'
public static class FfDwmChromeWin32 {
    [DllImport("user32.dll", SetLastError=true)] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    public static bool TryExclude(IntPtr hwnd) {
        uint actual;
        return SetWindowDisplayAffinity(hwnd, 0x11) && GetWindowDisplayAffinity(hwnd, out actual) && actual == 0x11;
    }
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool DestroyIcon(IntPtr hIcon);
}
'@
        FfWpfMotionXml = @'
public static class FfWpfMotionXml {
    private const string WpfNs = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
    private const string XamlNs = "http://schemas.microsoft.com/winfx/2006/xaml";
    private static readonly string[] LayoutAttrs = new[] {
        "Margin", "Width", "Height", "MinWidth", "MinHeight", "MaxWidth", "MaxHeight",
        "HorizontalAlignment", "VerticalAlignment", "Grid.Row", "Grid.Column",
        "Grid.RowSpan", "Grid.ColumnSpan", "DockPanel.Dock", "Cursor", "ToolTip",
        "Visibility", "Opacity"
    };
    private static readonly HashSet<string> BgProps = new HashSet<string>(StringComparer.Ordinal) {
        "Background", "BorderBrush", "BorderThickness", "CornerRadius", "Effect"
    };
    private static readonly string[] HoverCopyAttrs = new[] {
        "CornerRadius", "BorderThickness", "SnapsToDevicePixels"
    };

    private static XmlElement FindFirstNamedBorder(XmlNode parent, string targetName) {
        for (XmlNode n = parent.FirstChild; n != null; n = n.NextSibling) {
            var el = n as XmlElement;
            if (el == null) continue;
            if (el.LocalName == "Border" && el.GetAttribute("Name", XamlNs) == targetName) return el;
            var hit = FindFirstNamedBorder(el, targetName);
            if (hit != null) return hit;
        }
        return null;
    }

    private static void RetargetSetters(XmlNode node, string targetName, bool hasContent) {
        for (XmlNode n = node.FirstChild; n != null; n = n.NextSibling) {
            var el = n as XmlElement;
            if (el == null) continue;
            if (el.LocalName == "Setter" && el.GetAttribute("TargetName") == targetName) {
                string prop = el.GetAttribute("Property");
                if (BgProps.Contains(prop)) {
                    el.SetAttribute("TargetName", targetName + "__bg");
                } else if (prop == "Padding" && hasContent) {
                    el.SetAttribute("TargetName", targetName + "__ct");
                }
            }
            if (el.HasChildNodes) RetargetSetters(el, targetName, hasContent);
        }
    }

    public static XmlDocument Transform(string xaml, int hoverMs) {
        var doc = new XmlDocument();
        doc.LoadXml(xaml);
        string duration = string.Format(System.Globalization.CultureInfo.InvariantCulture, "0:0:{0:0.000}", hoverMs / 1000.0);
        XmlNodeList rawTemplates = doc.GetElementsByTagName("ControlTemplate", WpfNs);
        var templates = new List<XmlElement>(rawTemplates.Count);
        for (int i = 0; i < rawTemplates.Count; i++) {
            var el = rawTemplates[i] as XmlElement;
            if (el != null) templates.Add(el);
        }
        foreach (var tpl in templates) {
            XmlElement triggerBlock = null;
            for (XmlNode c = tpl.FirstChild; c != null; c = c.NextSibling) {
                var ce = c as XmlElement;
                if (ce != null && ce.LocalName == "ControlTemplate.Triggers") { triggerBlock = ce; break; }
            }
            if (triggerBlock == null) continue;
            XmlElement hover = null;
            int hoverCount = 0;
            for (XmlNode c = triggerBlock.FirstChild; c != null; c = c.NextSibling) {
                var ce = c as XmlElement;
                if (ce != null && ce.LocalName == "Trigger" && ce.GetAttribute("Property") == "IsMouseOver" && ce.GetAttribute("Value") == "True") {
                    hover = ce;
                    hoverCount++;
                }
            }
            if (hoverCount != 1 || hover == null) continue;
            var setters = new List<XmlElement>();
            var uniqueNames = new List<string>();
            var seenNames = new HashSet<string>(StringComparer.Ordinal);
            for (XmlNode c = hover.FirstChild; c != null; c = c.NextSibling) {
                var se = c as XmlElement;
                if (se == null || se.LocalName != "Setter") continue;
                string tn = se.GetAttribute("TargetName");
                string prop = se.GetAttribute("Property");
                if (!string.IsNullOrEmpty(tn) && (prop == "Background" || prop == "BorderBrush") && se.HasAttribute("Value")) {
                    setters.Add(se);
                    if (seenNames.Add(tn)) uniqueNames.Add(tn);
                }
            }
            if (setters.Count == 0) continue;
            var animations = new List<string>();
            foreach (var name in uniqueNames) {
                if (xaml.Contains("ElementName=" + name)) continue;
                XmlElement border = FindFirstNamedBorder(tpl, name);
                if (border == null || border.ParentNode == null || border.ParentNode.NodeType != XmlNodeType.Element) continue;
                if (border.ParentNode.LocalName.EndsWith(".Triggers", StringComparison.Ordinal)) continue;
                XmlElement grid = doc.CreateElement("Grid", WpfNs);
                grid.SetAttribute("Name", XamlNs, name);
                foreach (var attr in LayoutAttrs) {
                    if (border.HasAttribute(attr)) {
                        grid.SetAttribute(attr, border.GetAttribute(attr));
                        border.RemoveAttribute(attr);
                    }
                }
                var textAttrs = new List<string>();
                foreach (XmlAttribute xa in border.Attributes) {
                    if (xa.Name.StartsWith("TextElement.", StringComparison.Ordinal) || xa.Name.StartsWith("TextBlock.", StringComparison.Ordinal)) {
                        textAttrs.Add(xa.Name);
                    }
                }
                foreach (var ta in textAttrs) {
                    grid.SetAttribute(ta, border.GetAttribute(ta));
                    border.RemoveAttribute(ta);
                }
                if (border.HasAttribute("SnapsToDevicePixels")) {
                    grid.SetAttribute("SnapsToDevicePixels", border.GetAttribute("SnapsToDevicePixels"));
                }
                border.ParentNode.ReplaceChild(grid, border);
                border.SetAttribute("Name", XamlNs, name + "__bg");
                XmlElement hoverLayer = doc.CreateElement("Border", WpfNs);
                hoverLayer.SetAttribute("Name", XamlNs, name + "__hv");
                foreach (var attr in HoverCopyAttrs) {
                    if (border.HasAttribute(attr)) hoverLayer.SetAttribute(attr, border.GetAttribute(attr));
                }
                XmlElement hoverBg = null;
                XmlElement hoverBd = null;
                foreach (var se in setters) {
                    if (se.GetAttribute("TargetName") != name) continue;
                    string p = se.GetAttribute("Property");
                    if (hoverBg == null && p == "Background") hoverBg = se;
                    if (hoverBd == null && p == "BorderBrush") hoverBd = se;
                }
                hoverLayer.SetAttribute("Background", hoverBg != null ? hoverBg.GetAttribute("Value") : "{x:Null}");
                hoverLayer.SetAttribute("BorderBrush", hoverBd != null ? hoverBd.GetAttribute("Value") : "Transparent");
                hoverLayer.SetAttribute("Opacity", "0");
                hoverLayer.SetAttribute("IsHitTestVisible", "False");
                var children = new List<XmlElement>();
                for (XmlNode ch = border.FirstChild; ch != null; ch = ch.NextSibling) {
                    var che = ch as XmlElement;
                    if (che != null && !che.LocalName.StartsWith("Border.", StringComparison.Ordinal)) children.Add(che);
                }
                XmlElement content = null;
                if (children.Count > 0 || border.HasAttribute("Padding")) {
                    content = doc.CreateElement("Border", WpfNs);
                    content.SetAttribute("Name", XamlNs, name + "__ct");
                    if (border.HasAttribute("Padding")) {
                        content.SetAttribute("Padding", border.GetAttribute("Padding"));
                        border.RemoveAttribute("Padding");
                    }
                    if (border.HasAttribute("BorderThickness")) {
                        content.SetAttribute("BorderThickness", border.GetAttribute("BorderThickness"));
                        content.SetAttribute("BorderBrush", "Transparent");
                    }
                    foreach (var ch in children) {
                        border.RemoveChild(ch);
                        content.AppendChild(ch);
                    }
                }
                grid.AppendChild(border);
                grid.AppendChild(hoverLayer);
                if (content != null) grid.AppendChild(content);
                foreach (var se in setters) {
                    if (se.GetAttribute("TargetName") == name && se.ParentNode == hover) hover.RemoveChild(se);
                }
                RetargetSetters(triggerBlock, name, content != null);
                animations.Add(name + "__hv");
            }
            if (animations.Count == 0) continue;
            string[,] phases = new string[,] { { "Trigger.EnterActions", "1" }, { "Trigger.ExitActions", "0" } };
            for (int pi = 0; pi < 2; pi++) {
                XmlElement actions = doc.CreateElement(phases[pi, 0], WpfNs);
                XmlElement begin = doc.CreateElement("BeginStoryboard", WpfNs);
                XmlElement board = doc.CreateElement("Storyboard", WpfNs);
                foreach (var target in animations) {
                    XmlElement anim = doc.CreateElement("DoubleAnimation", WpfNs);
                    anim.SetAttribute("Storyboard.TargetName", target);
                    anim.SetAttribute("Storyboard.TargetProperty", "Opacity");
                    anim.SetAttribute("To", phases[pi, 1]);
                    anim.SetAttribute("Duration", duration);
                    board.AppendChild(anim);
                }
                begin.AppendChild(board);
                actions.AppendChild(begin);
                hover.AppendChild(actions);
            }
        }
        return doc;
    }
}
'@
    }
    $missing = @($sources.Keys | Where-Object { -not ($_ -as [type]) })
    if ($missing.Count -eq 0) { return }
    $usings = "using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Xml;`n"
    $missingBundle = $usings + (@($missing | ForEach-Object { $sources[$_] }) -join "`n")
    $verifyType = $missing[$missing.Count - 1]
    $loadedFromCache = $false
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        try {
            $cacheDir = Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'cache'
            $sha = [System.Security.Cryptography.SHA256]::Create()
            try {
                $hashBytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($missingBundle))
            } finally { $sha.Dispose() }
            $hashHex = ([BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant().Substring(0, 16)
            $dllPath = Join-Path $cacheDir ('ff-wpf-interop-' + $hashHex + '.dll')
            if ([IO.File]::Exists($dllPath)) {
                $fi = New-Object IO.FileInfo($dllPath)
                if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                    [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                    $loadedFromCache = ($null -ne ($verifyType -as [type]))
                }
            } else {
                if (-not [IO.Directory]::Exists($cacheDir)) { [void][IO.Directory]::CreateDirectory($cacheDir) }
                $tmpDll = $dllPath + '.' + $PID + '.tmp.dll'
                try {
                    Add-Type -TypeDefinition $missingBundle -ReferencedAssemblies @('System.Xml') -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
                    if (-not [IO.File]::Exists($dllPath)) {
                        try { [IO.File]::Move($tmpDll, $dllPath) } catch {}
                    }
                    if ([IO.File]::Exists($dllPath)) {
                        $fi2 = New-Object IO.FileInfo($dllPath)
                        if (($fi2.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                            [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                            $loadedFromCache = ($null -ne ($verifyType -as [type]))
                        }
                    }
                } finally {
                    if ([IO.File]::Exists($tmpDll)) { try { [IO.File]::Delete($tmpDll) } catch {} }
                }
            }
        } catch {
            $loadedFromCache = $false
        }
    }
    if ($loadedFromCache) { return }
    $missing = @($sources.Keys | Where-Object { -not ($_ -as [type]) })
    if ($missing.Count -eq 0) { return }
    try {
        Add-Type -TypeDefinition ($usings + (@($missing | ForEach-Object { $sources[$_] }) -join "`n")) -ReferencedAssemblies @('System.Xml') -ErrorAction Stop
    } catch {
        # One broken definition must not take the others down.
        foreach ($name in $missing) { try { Add-Type -TypeDefinition ($usings + $sources[$name]) -ReferencedAssemblies @('System.Xml') -ErrorAction Stop } catch {} }
    }
}

function global:Initialize-FfWpfRuntime {
    if ($ExecutionContext.SessionState.PSVariable.GetValue('global:FfWpfRuntimeReady')) { return }
    Add-Type -AssemblyName PresentationFramework
    Add-Type -AssemblyName PresentationCore
    Add-Type -AssemblyName WindowsBase
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    try { Add-Type -AssemblyName WindowsFormsIntegration } catch {}
    Register-FfBrandWindowIcon

    if (-not ('FfWpfPopupWin32' -as [type])) {
        Initialize-FfNativeInterop
    }
    $global:FfWpfRuntimeReady = $true
}

if ($null -eq $global:FfBrushCache) { $global:FfBrushCache = @{} }
if ($null -eq $global:FfGeometryCache) { $global:FfGeometryCache = @{} }
if ($null -eq $global:FfBrushConverter) { $global:FfBrushConverter = $null }
if ($null -eq $global:FfConsolasFont) { $global:FfConsolasFont = $null }
$global:FfWpfDialogsPath = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\WpfDialogs.ps1'
$global:FfWpfDialogsLoaded = $false

function global:Import-FfWpfDialogsModule {
    if ($global:FfWpfDialogsLoaded -eq $true) { return $true }
    if ($global:FfWpfDialogsPath -and [IO.File]::Exists($global:FfWpfDialogsPath)) {
        . $global:FfWpfDialogsPath
        $global:FfWpfDialogsLoaded = $true
        return $true
    }
    return $false
}

function global:Get-FfWpfConsolasFont {
    if ($null -eq $global:FfConsolasFont) {
        $global:FfConsolasFont = New-Object System.Windows.Media.FontFamily('Consolas')
    }
    return $global:FfConsolasFont
}

function global:New-FfWpfBrush {
    param([Parameter(Mandatory=$true)][string]$Hex)
    $key = $Hex.ToUpperInvariant()
    if ($null -eq $global:FfBrushCache) { $global:FfBrushCache = @{} }
    if ($global:FfBrushCache.ContainsKey($key)) { return $global:FfBrushCache[$key] }
    if ($null -eq $global:FfBrushConverter) {
        $global:FfBrushConverter = [System.Windows.Media.BrushConverter]::new()
    }
    $brush = $global:FfBrushConverter.ConvertFromString($Hex)
    if ($null -ne $brush -and $brush.CanFreeze -and -not $brush.IsFrozen) { $brush.Freeze() }
    $global:FfBrushCache[$key] = $brush
    return $brush
}

function global:Get-FfWpfIconSpec {
    param([string]$Name)
    switch ($Name) {
        'sparkles' { return @{ data = 'M7.5 1L9 5L13 6.5L9 8L7.5 12L6 8L2 6.5L6 5Z M12.5 9.5L13.1 11.1L14.7 11.7L13.1 12.3L12.5 13.9L11.9 12.3L10.3 11.7L11.9 11.1Z'; fill = $true } }
        'play'     { return @{ data = 'M4 2.5L12.5 7.5L4 12.5Z'; fill = $true } }
        'stop'     { return @{ data = 'M3.5 3.5H11.5V11.5H3.5Z'; fill = $true } }
        'calendar' { return @{ data = 'M2.5 4.5H12.5V13H2.5Z M2.5 7H12.5 M5 2.5V5.5 M10 2.5V5.5'; fill = $false } }
        'sliders'  { return @{ data = 'M2 4H6 M9 4H13 M7.5 2.5V5.5 M2 8H8 M11 8H13 M9.5 6.5V9.5 M2 12H4 M7 12H13 M5.5 10.5V13.5'; fill = $false } }
        'gear'     { return @{ data = 'M7.5 5.6A1.9 1.9 0 1 1 7.5 9.4A1.9 1.9 0 1 1 7.5 5.6Z M7.5 3.4A4.1 4.1 0 1 1 7.5 11.6A4.1 4.1 0 1 1 7.5 3.4Z M7.5 1.4V3.4 M7.5 11.6V13.6 M1.4 7.5H3.4 M11.6 7.5H13.6 M3.2 3.2L4.6 4.6 M10.4 10.4L11.8 11.8 M3.2 11.8L4.6 10.4 M10.4 4.6L11.8 3.2'; fill = $false } }
        'key'      { return @{ data = 'M5 10.5A3 3 0 1 1 5 4.5A3 3 0 0 1 7.8 6.5H13.5V9H11.5V7.5H9.5V9H7.8A3 3 0 0 1 5 10.5Z'; fill = $false } }
        'wave'     { return @{ data = 'M2 8V6 M5 11.5V2.5 M8 9.5V4.5 M11 12.5V1.5 M13.5 8.5V5.5'; fill = $false } }
        'book'     { return @{ data = 'M7.5 4.2C6.1 3.2 4.1 2.8 2 3.2V12C4.1 11.6 6.1 12 7.5 13C8.9 12 10.9 11.6 13 12V3.2C10.9 2.8 8.9 3.2 7.5 4.2Z M7.5 4.2V13'; fill = $false } }
        'tray'     { return @{ data = 'M2.5 9.5V12C2.5 12.6 3 13 3.5 13H11.5C12 13 12.5 12.6 12.5 12V9.5 M7.5 2V9.5 M4.8 6.8L7.5 9.6L10.2 6.8'; fill = $false } }
        'chat'     { return @{ data = 'M2.5 3.5H12.5C13.1 3.5 13.5 3.9 13.5 4.5V10C13.5 10.6 13.1 11 12.5 11H6L3 13.5V11H2.5C1.9 11 1.5 10.6 1.5 10V4.5C1.5 3.9 1.9 3.5 2.5 3.5Z M5 7.2H10'; fill = $false } }
        'send'     { return @{ data = 'M13.5 2L6.8 8.7 M13.5 2L9.2 13.5L6.8 8.7L2 6.3Z'; fill = $false } }
        'refresh'  { return @{ data = 'M12.5 6.5A5 5 0 1 0 11.4 10.8 M12.8 2.8V6.6H9'; fill = $false } }
        'copy'     { return @{ data = 'M5 5H11.5C12.1 5 12.5 5.4 12.5 6V12.5C12.5 13.1 12.1 13.5 11.5 13.5H5C4.4 13.5 4 13.1 4 12.5V6C4 5.4 4.4 5 5 5Z M2.5 9.5H2C1.4 9.5 1 9.1 1 8.5V2.5C1 1.9 1.4 1.5 2 1.5H8.5C9.1 1.5 9.5 1.9 9.5 2.5V3'; fill = $false } }
        'expand'   { return @{ data = 'M9 2.5H12.5V6 M6 12.5H2.5V9 M12.5 2.5L8.2 6.8 M2.5 12.5L6.8 8.2'; fill = $false } }
        'pin'      { return @{ data = 'M9.5 2L13 5.5L11.5 7L11 9.5L8.5 12L6.5 10L3 13.5 M6 7.5L8.5 5L8 2.8L9.5 2 M5.5 7L3 9.5L6 10'; fill = $false } }
        'close'    { return @{ data = 'M3.5 3.5L11.5 11.5 M11.5 3.5L3.5 11.5'; fill = $false } }
        'search'   { return @{ data = 'M6.8 11.5A4.7 4.7 0 1 1 6.8 2.1A4.7 4.7 0 1 1 6.8 11.5Z M10.3 10.3L13.5 13.5'; fill = $false } }
        'check'    { return @{ data = 'M2.5 8L6 11.5L12.8 4'; fill = $false } }
        'plus'     { return @{ data = 'M7.5 2.5V12.5 M2.5 7.5H12.5'; fill = $false } }
        'trash'    { return @{ data = 'M3 4H12 M5.5 4V2.5H9.5V4 M4.2 4L4.8 12.5H10.2L10.8 4'; fill = $false } }
        'undo'     { return @{ data = 'M4.5 5.5H9.5A3.2 3.2 0 1 1 9.5 12H5 M4.5 5.5L7 3 M4.5 5.5L7 8'; fill = $false } }
        'folder'   { return @{ data = 'M2 4C2 3.4 2.4 3 3 3H6.2L7.6 4.5H12.5C13.1 4.5 13.5 4.9 13.5 5.5V11.5C13.5 12.1 13.1 12.5 12.5 12.5H3C2.4 12.5 2 12.1 2 11.5Z'; fill = $false } }
        'shield'   { return @{ data = 'M7.5 1.8L12.5 3.8V7.6C12.5 10.6 10.3 12.5 7.5 13.5C4.7 12.5 2.5 10.6 2.5 7.6V3.8Z'; fill = $false } }
        'link'     { return @{ data = 'M6 9L9 6 M4.5 7.5L3.3 8.7A2.1 2.1 0 1 0 6.3 11.7L7.5 10.5 M7.5 4.5L8.7 3.3A2.1 2.1 0 1 1 11.7 6.3L10.5 7.5'; fill = $false } }
        'external' { return @{ data = 'M8.5 2.5H12.5V6.5 M12.5 2.5L6.5 8.5 M10.5 8.8V11.5C10.5 12.1 10.1 12.5 9.5 12.5H3.5C2.9 12.5 2.5 12.1 2.5 11.5V5.5C2.5 4.9 2.9 4.5 3.5 4.5H6.2'; fill = $false } }
        'prev'     { return @{ data = 'M9.5 3L4.5 7.5L9.5 12'; fill = $false } }
        'next'     { return @{ data = 'M5.5 3L10.5 7.5L5.5 12'; fill = $false } }
        'grid'     { return @{ data = 'M2.5 2.5H6.5V6.5H2.5Z M8.5 2.5H12.5V6.5H8.5Z M2.5 8.5H6.5V12.5H2.5Z M8.5 8.5H12.5V12.5H8.5Z'; fill = $false } }
        'target'   { return @{ data = 'M7.5 2A5.5 5.5 0 1 1 7.5 13A5.5 5.5 0 1 1 7.5 2Z M7.5 5.3A2.2 2.2 0 1 1 7.5 9.7A2.2 2.2 0 1 1 7.5 5.3Z'; fill = $false } }
        'mic'      { return @{ data = 'M7.5 1.8C8.6 1.8 9.3 2.6 9.3 3.6V7.4C9.3 8.4 8.6 9.2 7.5 9.2C6.4 9.2 5.7 8.4 5.7 7.4V3.6C5.7 2.6 6.4 1.8 7.5 1.8Z M3.5 7A4 4 0 0 0 11.5 7 M7.5 11V13.3'; fill = $false } }
        'bolt'     { return @{ data = 'M8.5 1.5L3.5 8.5H7.5L6.5 13.5L11.5 6.5H7.5Z'; fill = $false } }
        'trend'    { return @{ data = 'M2 11L6 7L8.5 9.5L13 5 M9.8 5H13V8.2'; fill = $false } }
        'headphones' { return @{ data = 'M2.5 10V8A5 5 0 0 1 12.5 8V10 M2.5 10H4.5V13H3.5C2.9 13 2.5 12.6 2.5 12Z M12.5 10H10.5V13H11.5C12.1 13 12.5 12.6 12.5 12Z'; fill = $false } }
        'clock'    { return @{ data = 'M7.5 2A5.5 5.5 0 1 1 7.5 13A5.5 5.5 0 1 1 7.5 2Z M7.5 4.5V7.5L9.5 9'; fill = $false } }
        'sun'      { return @{ data = 'M7.5 5.2A2.3 2.3 0 1 1 7.5 9.8A2.3 2.3 0 1 1 7.5 5.2Z M7.5 1.5V3 M7.5 12V13.5 M1.5 7.5H3 M12 7.5H13.5 M3.3 3.3L4.3 4.3 M10.7 10.7L11.7 11.7 M3.3 11.7L4.3 10.7 M10.7 4.3L11.7 3.3'; fill = $false } }
        'moon'     { return @{ data = 'M12.5 9.2A5.3 5.3 0 1 1 5.8 2.5A4.2 4.2 0 0 0 12.5 9.2Z'; fill = $false } }
        'pause'    { return @{ data = 'M4 3H6.5V12H4Z M8.5 3H11V12H8.5Z'; fill = $true } }
        'record'   { return @{ data = 'M7.5 3.5A4 4 0 1 1 7.5 11.5A4 4 0 1 1 7.5 3.5Z'; fill = $true } }
        'warning'  { return @{ data = 'M7.5 2L13.5 12.5H1.5Z M7.5 6V9 M7.5 10.8V11'; fill = $false } }
        'globe'    { return @{ data = 'M7.5 1.8A5.7 5.7 0 1 1 7.5 13.2A5.7 5.7 0 1 1 7.5 1.8Z M1.8 7.5H13.2 M7.5 1.8C9.3 3.4 9.3 11.6 7.5 13.2 M7.5 1.8C5.7 3.4 5.7 11.6 7.5 13.2'; fill = $false } }
        default    { return $null }
    }
}

function global:Get-FfBrandIconBytes {
    param([ValidateSet('window','tray')][string]$Kind = 'window')
    $name = if ($Kind -eq 'tray') { 'tray.ico.b64' } else { 'ff-assistant.ico.b64' }
    $expected = if ($Kind -eq 'tray') { '8a1ae75ea50b8d1b5cb94f34c05855a37991c56da6034cadd0e106ac163d3081' } else { 'b8a4d852bc4491248023418f459be7c3a5534cafe7992c92e63af3b035065523' }
    try {
        $path = Join-Path $PSScriptRoot ('brand\' + $name)
        if (-not [IO.File]::Exists($path) -or (Get-Item -LiteralPath $path).Length -gt 150000) { return }
        $bytes = [Convert]::FromBase64String([IO.File]::ReadAllText($path))
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') } finally { $sha.Dispose() }
        if ($digest -ieq $expected) { return ,$bytes }
    } catch {}
}

function global:New-FfBrandDrawingIcon {
    param([ValidateSet('window','tray')][string]$Kind = 'window')
    $bytes = Get-FfBrandIconBytes -Kind $Kind
    if ($null -eq $bytes) { return }
    try {
        $stream = [IO.MemoryStream]::new($bytes, $false)
        try {
            $icon = [Drawing.Icon]::new($stream)
            try { return $icon.Clone() } finally { $icon.Dispose() }
        } finally { $stream.Dispose() }
    } catch {}
}

# Windows groups taskbar buttons by AppUserModelID. Without an explicit ID every
# FF window inherits powershell.exe's identity, so the taskbar shows the
# PowerShell icon even though the window itself carries the brand icon. Call this
# before the first window is shown; the taskbar then uses the window's own icon.
function global:Get-FfBrandIconFilePath {
    param([string]$ProfileRoot = '')
    $bytes = Get-FfBrandIconBytes -Kind 'window'
    if ($null -eq $bytes) { return $null }
    try {
        $dir = if (-not [string]::IsNullOrWhiteSpace($ProfileRoot)) {
            $ProfileRoot
        } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
        } else {
            Join-Path ([IO.Path]::GetTempPath()) 'FfAssistant-P0'
        }
        if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        $icoPath = Join-Path $dir 'ff-assistant.ico'
        $write = $true
        if ([IO.File]::Exists($icoPath)) {
            $existing = [IO.File]::ReadAllBytes($icoPath)
            if ($existing.Length -eq $bytes.Length) {
                $same = $true
                for ($i = 0; $i -lt $bytes.Length; $i++) {
                    if ($existing[$i] -ne $bytes[$i]) { $same = $false; break }
                }
                if ($same) { $write = $false }
            }
        }
        if ($write) { [IO.File]::WriteAllBytes($icoPath, $bytes) }
        return $icoPath
    } catch { return $null }
}

$global:FfTaskbarAppId = 'FfAssistant.Desktop.P0'

function global:Initialize-FfAppIdentityInterop {
    if ('FfAppIdentityWin32' -as [type]) { return $true }
    Initialize-FfNativeInterop
    return [bool]('FfAppIdentityWin32' -as [type])
}

function global:Set-FfProcessAppIdentity {
    param([string]$AppId = $global:FfTaskbarAppId)
    if (-not (Initialize-FfAppIdentityInterop)) { return $false }
    try { return ([FfAppIdentityWin32]::SetCurrentProcessExplicitAppUserModelID($AppId) -eq 0) } catch { return $false }
}

function global:Get-FfProcessAppIdentity {
    if (-not (Initialize-FfAppIdentityInterop)) { return }
    try { return [FfAppIdentityWin32]::Get() } catch {}
}

function global:Set-FfWindowTaskbarIdentity {
    param(
        [Parameter(Mandatory=$true)][IntPtr]$Handle,
        [IntPtr]$IconHandle = [IntPtr]::Zero,
        [string]$AppId = $global:FfTaskbarAppId,
        [string]$DisplayName = 'FF Assistant'
    )
    if ($Handle -eq [IntPtr]::Zero) { return $false }
    if (-not (Initialize-FfAppIdentityInterop)) { return $false }
    $icoPath = Get-FfBrandIconFilePath
    $icoRes = if ($icoPath) { $icoPath + ',0' } else { '' }
    if ($IconHandle -ne [IntPtr]::Zero) {
        try { [FfAppIdentityWin32]::SetClassIcon($Handle, $IconHandle, $IconHandle) } catch {}
    }
    return [FfAppIdentityWin32]::SetWindowIdentity($Handle, $AppId, $icoRes, $DisplayName)
}

function global:Set-FfFormBrandIcon {
    param([Parameter(Mandatory=$true)]$Form)
    if ($null -eq $Form -or $Form.IsDisposed) { return }
    if (-not ($Form.Tag -is [hashtable])) { $Form.Tag = @{} }
    $Form.ShowIcon = $true
    if (-not $Form.Tag.ContainsKey('FfBrandIconApplied')) {
        $Form.Tag.FfBrandIconApplied = $true
        $brandIcon = New-FfBrandDrawingIcon
        if ($brandIcon) {
            $Form.Icon = $brandIcon
            $Form.Add_Disposed({ try { $brandIcon.Dispose() } catch {} }.GetNewClosure())
        }
    }
    if (-not $Form.Tag.ContainsKey('FfTaskbarIdentityHooked')) {
        $Form.Tag.FfTaskbarIdentityHooked = $true
        $applyTbId = {
            try {
                if ($Form.IsDisposed -or -not $Form.IsHandleCreated) { return }
                $ih = if ($null -ne $Form.Icon) { $Form.Icon.Handle } else { [IntPtr]::Zero }
                [void](Set-FfWindowTaskbarIdentity -Handle $Form.Handle -IconHandle $ih)
            } catch {}
        }.GetNewClosure()
        $Form.Add_HandleCreated($applyTbId)
        if ($Form.IsHandleCreated) { & $applyTbId }
    } elseif ($Form.IsHandleCreated) {
        $ih = if ($null -ne $Form.Icon) { $Form.Icon.Handle } else { [IntPtr]::Zero }
        [void](Set-FfWindowTaskbarIdentity -Handle $Form.Handle -IconHandle $ih)
    }
}

function global:Get-FfBrandWpfImage {
    param([int]$Size = 32)
    $bytes = Get-FfBrandIconBytes
    if ($null -eq $bytes) { return }
    try {
        $stream = [IO.MemoryStream]::new($bytes, $false)
        try {
            $decoder = [Windows.Media.Imaging.IconBitmapDecoder]::new($stream, [Windows.Media.Imaging.BitmapCreateOptions]::None, [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
            $frame = $decoder.Frames | Sort-Object { [Math]::Abs($_.PixelWidth - $Size) } | Select-Object -First 1
            if ($frame) { $frame.Freeze(); return $frame }
        } finally { $stream.Dispose() }
    } catch {}
}

# Every WPF window of the app gets the brand icon (dialogs used to show the PowerShell one).
# A class handler on SizeChanged: unlike Loaded, WPF raises it for every window on its first
# layout, also for windows without a Loaded handler of their own. No compile on the startup path;
# the image is decoded on first use. All FF WPF windows live on the thread that loaded this file.
function global:Register-FfBrandWindowIcon {
    if ($global:FfBrandWindowIconRegistered) { return }
    $global:FfBrandWindowIconRegistered = $true
    try {
        $handler = [Windows.SizeChangedEventHandler]{
            param($src, $e)
            $null = $e
            try {
                if ($src -isnot [Windows.Window] -or $null -ne $src.Icon) { return }
                if ($null -eq $global:FfBrandWindowIconImage) { $global:FfBrandWindowIconImage = Get-FfBrandWpfImage -Size 32 }
                if ($null -ne $global:FfBrandWindowIconImage) { $src.Icon = $global:FfBrandWindowIconImage }
            } catch {}
        }
        [Windows.EventManager]::RegisterClassHandler([Windows.Window], [Windows.FrameworkElement]::SizeChangedEvent, $handler)
    } catch {}
}

function global:Set-FfBrandBadge {
    param([Windows.Controls.Border]$Badge)
    if ($null -eq $Badge) { return }
    $bitmap = Get-FfBrandWpfImage -Size 48
    if ($bitmap) {
        $image = New-Object Windows.Controls.Image
        $image.Source = $bitmap
        $image.IsHitTestVisible = $false
        $Badge.Child = $image
    } else {
        $Badge.Child = New-FfWpfIconPath -Name 'sparkles' -Size ($Badge.Width * 0.5) -BrushHex '#FFFFFF'
    }
}

function global:New-FfWpfIconPath {
    param(
        [Parameter(Mandatory=$true)][string]$Name,
        [double]$Size = 13,
        [string]$BrushHex = '#E3DAFF',
        [double]$StrokeThickness = 1.65
    )
    $spec = Get-FfWpfIconSpec $Name
    if ($null -eq $spec) { return $null }
    $geomKey = [string]$spec.data
    if ($null -eq $global:FfGeometryCache) { $global:FfGeometryCache = @{} }
    $geom = $global:FfGeometryCache[$geomKey]
    if ($null -eq $geom) {
        $geom = [System.Windows.Media.Geometry]::Parse($geomKey)
        if ($null -ne $geom -and $geom.CanFreeze -and -not $geom.IsFrozen) { $geom.Freeze() }
        $global:FfGeometryCache[$geomKey] = $geom
    }
    $p = New-Object System.Windows.Shapes.Path
    $p.Data = $geom
    $p.Width = $Size
    $p.Height = $Size
    $p.Stretch = [System.Windows.Media.Stretch]::Uniform
    $p.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $p.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    $p.SnapsToDevicePixels = $true
    $brush = New-FfWpfBrush $BrushHex
    if ($spec.fill) {
        $p.Fill = $brush
    } else {
        $p.Stroke = $brush
        $p.StrokeThickness = $StrokeThickness
        $p.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
        $p.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
        $p.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    }
    return $p
}

function global:Set-FfWpfBtnIconText {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Controls.Button]$Button,
        [string]$IconName = '',
        [string]$Text = '',
        [string]$IconHex = '#DFD6FF',
        [double]$IconSize = 13,
        [double]$Gap = 6,
        [string]$ShortcutTag = '',
        [string]$ShortcutBg = '#22FFFFFF',
        [string]$ShortcutFg = '#DFD6FF',
        [switch]$UseButtonForeground
    )
    $icon = if ($IconName) { New-FfWpfIconPath -Name $IconName -Size $IconSize -BrushHex $IconHex } else { $null }
    if ($null -eq $icon -and -not $ShortcutTag) {
        $Button.Content = $Text
        return
    }
    if ($null -ne $icon -and $UseButtonForeground) {
        $binding = [Windows.Data.Binding]::new('Foreground')
        $binding.Source = $Button
        $property = if ($null -ne $icon.Fill) { [Windows.Shapes.Shape]::FillProperty } else { [Windows.Shapes.Shape]::StrokeProperty }
        [void]$icon.SetBinding($property, $binding)
    }
    $sp = New-Object System.Windows.Controls.StackPanel
    $sp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $sp.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    if ($null -ne $icon) {
        if ($Text) { $icon.Margin = New-Object System.Windows.Thickness(0, 0, $Gap, 0) }
        [void]$sp.Children.Add($icon)
    }
    if ($Text) {
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Text = $Text
        $tb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        [void]$sp.Children.Add($tb)
    }
    if ($ShortcutTag) {
        $kbdBd = New-Object System.Windows.Controls.Border
        $kbdBd.Background = New-FfWpfBrush $ShortcutBg
        $kbdBd.CornerRadius = New-Object System.Windows.CornerRadius(4)
        $kbdBd.Padding = New-Object System.Windows.Thickness(5, 1, 5, 1)
        $kbdBd.Margin = New-Object System.Windows.Thickness(7, 0, 0, 0)
        $kbdBd.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $kbdTb = New-Object System.Windows.Controls.TextBlock
        $kbdTb.Text = $ShortcutTag
        $kbdTb.FontFamily = Get-FfWpfConsolasFont
        $kbdTb.FontSize = 9.5
        $kbdTb.Foreground = New-FfWpfBrush $ShortcutFg
        $kbdTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $kbdBd.Child = $kbdTb
        [void]$sp.Children.Add($kbdBd)
    }
    $Button.Content = $sp
}

function global:Set-FfWpfNotionRefChipContent {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Controls.Button]$Button,
        [Parameter(Mandatory=$true)][string]$TagText,
        [Parameter(Mandatory=$true)][string]$TitleText,
        [double]$FontSize = 10.5,
        [switch]$Light
    )
    $sp = New-Object System.Windows.Controls.StackPanel
    $sp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $sp.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

    $tagBd = New-Object System.Windows.Controls.Border
    $tagBd.Background = New-FfWpfBrush $(if ($Light) { '#ECF8F6' } else { '#143B47' })
    $tagBd.BorderBrush = New-FfWpfBrush $(if ($Light) { '#A7DCD5' } else { '#2B7A8E' })
    $tagBd.BorderThickness = New-Object System.Windows.Thickness(1)
    $tagBd.CornerRadius = New-Object System.Windows.CornerRadius(3)
    $tagBd.Padding = New-Object System.Windows.Thickness(4, 0.5, 4, 0.5)
    $tagBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
    $tagBd.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

    $tagTb = New-Object System.Windows.Controls.TextBlock
    $tagTb.Text = $TagText
    $tagTb.Foreground = New-FfWpfBrush $(if ($Light) { '#0F766E' } else { '#5EEAD4' })
    $tagTb.FontFamily = Get-FfWpfConsolasFont
    $tagTb.FontSize = [Math]::Max(9.0, $FontSize - 1.0)
    $tagTb.FontWeight = [System.Windows.FontWeights]::SemiBold
    $tagTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $tagBd.Child = $tagTb
    [void]$sp.Children.Add($tagBd)

    $titleTb = New-Object System.Windows.Controls.TextBlock
    $titleTb.Text = $TitleText
    $titleTb.Foreground = New-FfWpfBrush $(if ($Light) { '#3C3C4C' } else { '#CBEAE6' })
    $titleTb.FontSize = $FontSize
    $titleTb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [void]$sp.Children.Add($titleTb)

    $extIcon = New-FfWpfIconPath -Name 'external' -Size ([Math]::Max(8.5, $FontSize - 1.5)) -BrushHex $(if ($Light) { '#0F766E' } else { '#5EEAD4' }) -StrokeThickness 1.65
    if ($null -ne $extIcon) {
        $extIcon.Margin = New-Object System.Windows.Thickness(5, 0, 1, 0)
        $extIcon.Opacity = 0.82
        [void]$sp.Children.Add($extIcon)
    }
    $Button.Content = $sp
}

function global:Get-FfWpfDarkControlStylesXaml {
    return @'
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="8"/>
      <Setter Property="MinWidth" Value="8"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="Transparent" Margin="2,4,2,4">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.Thumb>
                  <Thumb>
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border x:Name="thumbBd" Background="#3B3E68" CornerRadius="4"/>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True">
                            <Setter TargetName="thumbBd" Property="Background" Value="#6D54D8"/>
                          </Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBoxItem">
      <Setter Property="Foreground" Value="#E6E8F7"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Padding" Value="9,6"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBoxItem">
            <Border x:Name="itemBd" Background="{TemplateBinding Background}" CornerRadius="6" Padding="{TemplateBinding Padding}" Margin="1">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsHighlighted" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#2D2754"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
              <Trigger Property="IsSelected" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#4A3594"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
                <Setter Property="FontWeight" Value="SemiBold"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBox">
      <Setter Property="Foreground" Value="#EEF0FA"/>
      <Setter Property="Background" Value="#1A1C34"/>
      <Setter Property="BorderBrush" Value="#363A63"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,5"/>
      <Setter Property="MinHeight" Value="30"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="SnapsToDevicePixels" Value="True"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBox">
            <Grid>
              <Border x:Name="comboBd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8"/>
              <ContentPresenter x:Name="ContentSite" IsHitTestVisible="False" Content="{TemplateBinding SelectionBoxItem}" ContentTemplate="{TemplateBinding SelectionBoxItemTemplate}" Margin="10,0,28,0" VerticalAlignment="Center" HorizontalAlignment="Left"/>
              <TextBox x:Name="PART_EditableTextBox" Visibility="Hidden" Background="Transparent" Foreground="#F4F5FA" CaretBrush="#A88BFF" SelectionBrush="#6D4AD8" BorderThickness="0" Padding="6,2,0,2" Margin="4,0,28,0" VerticalAlignment="Center" Focusable="True" IsReadOnly="{TemplateBinding IsReadOnly}"/>
              <ToggleButton x:Name="ToggleBtn" Focusable="False" ClickMode="Press" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" IsChecked="{Binding IsDropDownOpen, Mode=TwoWay, RelativeSource={RelativeSource TemplatedParent}}">
                <ToggleButton.Template>
                  <ControlTemplate TargetType="ToggleButton">
                    <Grid Background="Transparent">
                      <Path Data="M 0 0 L 4.5 4.5 L 9 0" Stroke="#B5A6FF" StrokeThickness="1.65" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round" HorizontalAlignment="Right" VerticalAlignment="Center" Margin="0,0,11,0"/>
                    </Grid>
                  </ControlTemplate>
                </ToggleButton.Template>
              </ToggleButton>
              <Popup x:Name="Popup" Placement="Bottom" IsOpen="{TemplateBinding IsDropDownOpen}" AllowsTransparency="True" Focusable="False" PopupAnimation="Slide">
                <Border x:Name="DropDownBorder" MinWidth="{TemplateBinding ActualWidth}" MaxHeight="{TemplateBinding MaxDropDownHeight}" Background="#15172D" BorderBrush="#524199" BorderThickness="1" CornerRadius="10" Margin="0,4,0,0" Padding="4">
                  <ScrollViewer SnapsToDevicePixels="True" VerticalScrollBarVisibility="Auto">
                    <StackPanel IsItemsHost="True" KeyboardNavigation.DirectionalNavigation="Contained"/>
                  </ScrollViewer>
                </Border>
              </Popup>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsEditable" Value="True">
                <Setter TargetName="PART_EditableTextBox" Property="Visibility" Value="Visible"/>
                <Setter TargetName="ContentSite" Property="Visibility" Value="Hidden"/>
                <Setter TargetName="ToggleBtn" Property="Width" Value="28"/>
                <Setter TargetName="ToggleBtn" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="comboBd" Property="Background" Value="#212442"/>
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#8E6BFF"/>
              </Trigger>
              <Trigger Property="IsDropDownOpen" Value="True">
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#A78BFA"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="comboBd" Property="Opacity" Value="0.55"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
'@
}

# Production readiness R2-1: motion. 120 ms for hover, 200 ms for a card, view or window that
# appears, ease-out. Off when Windows has "Animation effects" turned off (ClientAreaAnimation)
# or FF_REDUCED_MOTION=1; FF_REDUCED_MOTION=0 keeps them on (tests on machines with animations off).
function global:Test-FfWpfMotionEnabled {
    if ([string]$env:FF_REDUCED_MOTION -eq '1') { return $false }
    if ([string]$env:FF_REDUCED_MOTION -eq '0') { return $true }
    try { return [bool][System.Windows.SystemParameters]::ClientAreaAnimation } catch { return $true }
}

# Parses window XAML for XamlReader.Load. Template triggers that recolour a named Border on
# IsMouseOver (Background / BorderBrush) get a hover layer in the hover colours that fades in
# and out in $HoverMs instead of switching at once. The Border's name moves to a Grid that holds
# the original Border (renamed <name>__bg), the hover layer (<name>__hv) and the content
# (<name>__ct), and every other trigger is pointed at the part it changes. With motion off, or
# if anything is not as expected, the XAML is returned unchanged.
function global:ConvertTo-FfWpfMotionXml {
    param([Parameter(Mandatory = $true)][string]$Xaml, [int]$HoverMs = 120)
    if (-not (Test-FfWpfMotionEnabled)) { return [xml]$Xaml }
    try {
        if (-not ('FfWpfMotionXml' -as [type])) { Initialize-FfNativeInterop }
        if ('FfWpfMotionXml' -as [type]) {
            return [FfWpfMotionXml]::Transform($Xaml, $HoverMs)
        }
        return [xml]$Xaml
    } catch {
        return [xml]$Xaml
    }
}

# Fades an element in (and lifts it by $Offset DIP) over $Ms with ease-out. The element ends at
# its own opacity and position; nothing happens with motion off.
function global:Invoke-FfWpfAppear {
    param([System.Windows.UIElement]$Element, [int]$Ms = 200, [double]$Offset = 6)
    if ($null -eq $Element -or -not (Test-FfWpfMotionEnabled)) { return }
    $duration = New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds($Ms))
    $ease = New-Object System.Windows.Media.Animation.CubicEase
    $ease.EasingMode = [System.Windows.Media.Animation.EasingMode]::EaseOut
    $fade = New-Object System.Windows.Media.Animation.DoubleAnimation(0.0, 1.0, $duration)
    $fade.EasingFunction = $ease
    $fade.FillBehavior = [System.Windows.Media.Animation.FillBehavior]::Stop
    $shift = $null
    $lift = $null
    if ($Offset -ne 0) {
        $shift = $Element.RenderTransform -as [System.Windows.Media.TranslateTransform]
        if ($null -eq $shift -or $shift.IsFrozen) {
            if ($null -eq $Element.RenderTransform -or $Element.RenderTransform.Value.IsIdentity) {
                $shift = New-Object System.Windows.Media.TranslateTransform
                $Element.RenderTransform = $shift
            } else { $shift = $null }
        }
        if ($null -ne $shift) {
            $lift = New-Object System.Windows.Media.Animation.DoubleAnimation($Offset, 0.0, $duration)
            $lift.EasingFunction = $ease
            $lift.FillBehavior = [System.Windows.Media.Animation.FillBehavior]::Stop
        }
    }
    # Hidden at once; the fade starts after the new content has been laid out, so a slow first
    # layout does not eat the animation.
    $hold = New-Object System.Windows.Media.Animation.DoubleAnimation(0.0, 0.0, (New-Object System.Windows.Duration ([TimeSpan]::Zero)))
    $Element.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $hold)
    if ($null -ne $shift) {
        $holdLift = New-Object System.Windows.Media.Animation.DoubleAnimation($Offset, $Offset, (New-Object System.Windows.Duration ([TimeSpan]::Zero)))
        $shift.BeginAnimation([System.Windows.Media.TranslateTransform]::YProperty, $holdLift)
    }
    $start = {
        $Element.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $fade)
        if ($null -ne $shift -and $null -ne $lift) { $shift.BeginAnimation([System.Windows.Media.TranslateTransform]::YProperty, $lift) }
    }.GetNewClosure()
    [void]$Element.Dispatcher.BeginInvoke([System.Windows.Threading.DispatcherPriority]::Loaded, [Action]$start)
}

# Same controls in the shell palette: embedded modules and dialogs follow the light main window;
# only the hint card stays a dark overlay (it keeps Get-FfWpfDarkControlStylesXaml).
function global:Get-FfWpfLightControlStylesXaml {
    return @'
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="8"/>
      <Setter Property="MinWidth" Value="8"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="Transparent" Margin="2,4,2,4">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.Thumb>
                  <Thumb>
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border x:Name="thumbBd" Background="#B4B1CA" CornerRadius="4"/>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True">
                            <Setter TargetName="thumbBd" Property="Background" Value="#6036D4"/>
                          </Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBoxItem">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Padding" Value="9,6"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBoxItem">
            <Border x:Name="itemBd" Background="{TemplateBinding Background}" CornerRadius="6" Padding="{TemplateBinding Padding}" Margin="1">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsHighlighted" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#EFEBFC"/>
                <Setter Property="Foreground" Value="#1D2032"/>
              </Trigger>
              <Trigger Property="IsSelected" Value="True">
                <Setter TargetName="itemBd" Property="Background" Value="#EFE9FF"/>
                <Setter Property="Foreground" Value="#1D2032"/>
                <Setter Property="FontWeight" Value="SemiBold"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ComboBox">
      <Setter Property="Foreground" Value="#1D2032"/>
      <Setter Property="Background" Value="#FFFFFF"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,5"/>
      <Setter Property="MinHeight" Value="30"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="SnapsToDevicePixels" Value="True"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBox">
            <Grid>
              <Border x:Name="comboBd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8"/>
              <ContentPresenter x:Name="ContentSite" IsHitTestVisible="False" Content="{TemplateBinding SelectionBoxItem}" ContentTemplate="{TemplateBinding SelectionBoxItemTemplate}" Margin="10,0,28,0" VerticalAlignment="Center" HorizontalAlignment="Left"/>
              <TextBox x:Name="PART_EditableTextBox" Visibility="Hidden" Background="Transparent" Foreground="#1D2032" CaretBrush="#5127BB" SelectionBrush="#6036D4" BorderThickness="0" Padding="6,2,0,2" Margin="4,0,28,0" VerticalAlignment="Center" Focusable="True" IsReadOnly="{TemplateBinding IsReadOnly}"/>
              <ToggleButton x:Name="ToggleBtn" Focusable="False" ClickMode="Press" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" IsChecked="{Binding IsDropDownOpen, Mode=TwoWay, RelativeSource={RelativeSource TemplatedParent}}">
                <ToggleButton.Template>
                  <ControlTemplate TargetType="ToggleButton">
                    <Grid Background="Transparent">
                      <Path Data="M 0 0 L 4.5 4.5 L 9 0" Stroke="#5127BB" StrokeThickness="1.65" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round" HorizontalAlignment="Right" VerticalAlignment="Center" Margin="0,0,11,0"/>
                    </Grid>
                  </ControlTemplate>
                </ToggleButton.Template>
              </ToggleButton>
              <Popup x:Name="Popup" Placement="Bottom" IsOpen="{TemplateBinding IsDropDownOpen}" AllowsTransparency="True" Focusable="False" PopupAnimation="Slide">
                <Border x:Name="DropDownBorder" MinWidth="{TemplateBinding ActualWidth}" MaxHeight="{TemplateBinding MaxDropDownHeight}" Background="#FFFFFF" BorderBrush="#DCDDE9" BorderThickness="1" CornerRadius="10" Margin="0,4,0,0" Padding="4">
                  <ScrollViewer SnapsToDevicePixels="True" VerticalScrollBarVisibility="Auto">
                    <StackPanel IsItemsHost="True" KeyboardNavigation.DirectionalNavigation="Contained"/>
                  </ScrollViewer>
                </Border>
              </Popup>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsEditable" Value="True">
                <Setter TargetName="PART_EditableTextBox" Property="Visibility" Value="Visible"/>
                <Setter TargetName="ContentSite" Property="Visibility" Value="Hidden"/>
                <Setter TargetName="ToggleBtn" Property="Width" Value="28"/>
                <Setter TargetName="ToggleBtn" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="comboBd" Property="Background" Value="#FFFFFF"/>
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
              <Trigger Property="IsDropDownOpen" Value="True">
                <Setter TargetName="comboBd" Property="BorderBrush" Value="#5127BB"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="comboBd" Property="Opacity" Value="0.55"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
'@
}

function global:Set-FfWpfWindowDarkChrome {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Window]$Window,
        [int]$CaptionColorRef = 0x001E100F,
        [int]$TextColorRef = 0x00FAF5F4,
        [int]$BorderColorRef = 0x00522D32,
        # Light title bar in the shell palette (white caption, ink text, line border).
        [switch]$Light
    )
    if ($Light) { $CaptionColorRef = 0x00FFFFFF; $TextColorRef = 0x001C1414; $BorderColorRef = 0x00ECE4E4 }
    if (-not ('FfDwmChromeWin32' -as [type])) {
        Initialize-FfNativeInterop
    }
    $applyFn = {
        try {
            $helper = New-Object System.Windows.Interop.WindowInteropHelper($Window)
            $h = $helper.Handle
            if ($h -eq [IntPtr]::Zero) { return }
            if ($env:FF_PRIVATE_DISPLAY -eq '1') {
                $Window.Opacity = 0
                if (![FfDwmChromeWin32]::TryExclude($h)) { $Window.IsEnabled = $false; return }
                $Window.Opacity = 1
            }
            if ($env:FF_P0_TECHNICAL -eq '1' -and -not [FfDwmChromeWin32]::TryExclude($h)) {
                $Window.Title = 'P0 - NIE UDOSTEPNIAJ EKRANU'
            }
            [int]$dark = if ($Light) { 0 } else { 1 }
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 19, [ref]$dark, 4)
            [int]$cap = $CaptionColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 35, [ref]$cap, 4)
            [int]$txt = $TextColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 36, [ref]$txt, 4)
            [int]$brd = $BorderColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 34, [ref]$brd, 4)
        } catch {}
    }.GetNewClosure()
    $Window.Add_SourceInitialized($applyFn)
    & $applyFn
}

function global:Set-FfWpfDialogOwner {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Window]$Window,
        [object]$Owner = $null
    )
    if ($Owner -is [System.Windows.Window]) {
        try {
            $Window.Owner = $Owner
            return
        } catch {}
    } elseif ($null -ne $Owner -and $Owner.PSObject.Properties['IsHandleCreated'] -and $Owner.IsHandleCreated) {
        try {
            [System.Windows.Interop.WindowInteropHelper]::new($Window).Owner = $Owner.Handle
            return
        } catch {}
    }
    $Window.WindowStartupLocation = [System.Windows.WindowStartupLocation]::CenterScreen
}

function global:ConvertFrom-FfInlineMarkdown {
    param([string]$Text)
    $parts = [Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrEmpty($Text)) { return $parts }
    $regex = [regex]'(\[[^\]\r\n]+\]\(https?://[^\s\)\r\n]+\)|\*\*[^*\r\n]+?\*\*|__[^_\r\n]+?__|`[^`\r\n]+?`|\*[^*\r\n]+?\*)'
    $pos = 0
    foreach ($m in $regex.Matches($Text)) {
        if ($m.Index -gt $pos) {
            [void]$parts.Add(@{ text = $Text.Substring($pos, $m.Index - $pos); url = ''; bold = $false; italic = $false; code = $false })
        }
        $tok = $m.Value
        if ($tok.StartsWith('[') -and $tok -match '^\[([^\]\r\n]+)\]\((https?://[^\s\)\r\n]+)\)$') {
            $lbl = $Matches[1]
            $rawUrl = $Matches[2]
            $parsedUri = $null
            if ([Uri]::TryCreate($rawUrl, [UriKind]::Absolute, [ref]$parsedUri) -and $parsedUri.Scheme -in @('http', 'https')) {
                # FF-133: a model answer can carry a link planted in the transcript; the real host is always shown.
                $linkHost = $parsedUri.IdnHost
                $shown = if ($lbl.IndexOf($linkHost, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $lbl } else { $lbl + ' (' + $linkHost + ')' }
                [void]$parts.Add(@{ text = $shown; url = $parsedUri.AbsoluteUri; bold = $false; italic = $false; code = $false })
            } else {
                [void]$parts.Add(@{ text = $tok; url = ''; bold = $false; italic = $false; code = $false })
            }
        } elseif ((($tok.StartsWith('**') -and $tok.EndsWith('**')) -or ($tok.StartsWith('__') -and $tok.EndsWith('__'))) -and $tok.Length -gt 4) {
            [void]$parts.Add(@{ text = $tok.Substring(2, $tok.Length - 4); url = ''; bold = $true; italic = $false; code = $false })
        } elseif ($tok.StartsWith('`') -and $tok.EndsWith('`') -and $tok.Length -gt 2) {
            [void]$parts.Add(@{ text = $tok.Substring(1, $tok.Length - 2); url = ''; bold = $false; italic = $false; code = $true })
        } elseif ($tok.StartsWith('*') -and $tok.EndsWith('*') -and $tok.Length -gt 2) {
            [void]$parts.Add(@{ text = $tok.Substring(1, $tok.Length - 2); url = ''; bold = $false; italic = $true; code = $false })
        } else {
            [void]$parts.Add(@{ text = $tok; url = ''; bold = $false; italic = $false; code = $false })
        }
        $pos = $m.Index + $m.Length
    }
    if ($pos -lt $Text.Length) {
        [void]$parts.Add(@{ text = $Text.Substring($pos); url = ''; bold = $false; italic = $false; code = $false })
    }
    return $parts
}

function global:ConvertFrom-FfInlineBold {
    param([string]$Text)
    return (ConvertFrom-FfInlineMarkdown -Text $Text)
}

function global:ConvertTo-FfPlainText {
    param([string]$Markdown)
    if ([string]::IsNullOrWhiteSpace($Markdown)) { return '' }
    $lines = ($Markdown -replace "\r\n", "`n") -split "`n"
    $out = [Collections.Generic.List[string]]::new()
    $inFence = $false
    foreach ($raw in $lines) {
        $line = $raw.TrimEnd()
        $trimmed = $line.Trim()
        if ($trimmed -match '^```') {
            $inFence = -not $inFence
            continue
        }
        if ($inFence) {
            [void]$out.Add($line)
            continue
        }
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne '') { [void]$out.Add('') }
            continue
        }
        if ($trimmed -match '^([-*_])\1{2,}\s*$') {
            if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne '') { [void]$out.Add('') }
            continue
        }
        if ($trimmed -match '^\|(?:\s*:?-{2,}:?\s*\|)+\s*$') {
            continue
        }
        if ($trimmed -match '^\|(.+)\|\s*$') {
            $cells = @($trimmed.Trim('|').Split('|') | ForEach-Object { ($_.Trim() -replace '\[([^\]\r\n]+)\]\((https?://[^\s\)\r\n]+)\)', '$1 ($2)' -replace '\*\*([^*]+?)\*\*', '$1' -replace '__([^_]+?)__', '$1' -replace '`([^`]+?)`', '$1' -replace '\*([^*\r\n]+?)\*', '$1') })
            [void]$out.Add(($cells -join ' | '))
            continue
        }
        $expanded = $line -replace "`t", '  '
        $indentCount = $expanded.Length - $expanded.TrimStart().Length
        $clean = $trimmed -replace '^#{1,4}\s+', ''
        $clean = $clean -replace '^>\s*', ''
        if ($clean -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $prefix = if ($indentCount -ge 2) { '  ' + ([string][char]0x25E6) + ' ' } else { ([string][char]0x2022) + ' ' }
            $clean = $prefix + $Matches[1]
        } elseif ($indentCount -ge 2 -and $clean -match '^(\d+[\.\)])\s+(.+)$') {
            $clean = '  ' + $Matches[1] + ' ' + $Matches[2]
        }
        $clean = $clean -replace '\[([^\]\r\n]+)\]\((https?://[^\s\)\r\n]+)\)', '$1 ($2)'
        $clean = $clean -replace '\*\*([^*]+?)\*\*', '$1'
        $clean = $clean -replace '__([^_]+?)__', '$1'
        $clean = $clean -replace '`([^`]+?)`', '$1'
        $clean = $clean -replace '\*([^*\r\n]+?)\*', '$1'
        [void]$out.Add($clean)
    }
    while ($out.Count -gt 0 -and $out[$out.Count - 1] -eq '') { $out.RemoveAt($out.Count - 1) }
    return ($out -join [Environment]::NewLine)
}

function global:Add-FfInlineRuns {
    param(
        [System.Windows.Controls.TextBlock]$TextBlock,
        [string]$Content,
        $CodeFgBrush,
        $StrongBrush = $null,
        $LinkBrush = $null
    )
    [System.Windows.Media.TextOptions]::SetTextFormattingMode($TextBlock, [System.Windows.Media.TextFormattingMode]::Display)
    foreach ($seg in (ConvertFrom-FfInlineMarkdown $Content)) {
        if ($seg.url) {
            try {
                $linkRun = New-Object System.Windows.Documents.Run([string]$seg.text)
                $link = New-Object System.Windows.Documents.Hyperlink($linkRun)
                $link.NavigateUri = [Uri]$seg.url
                $link.ToolTip = [string]$seg.url
                $link.Foreground = if ($null -ne $LinkBrush) { $LinkBrush } else { New-FfWpfBrush '#93C5FD' }
                $link.Cursor = [System.Windows.Input.Cursors]::Hand
                $link.Add_RequestNavigate({
                    param($sender, $e)
                    $null = $sender
                    try {
                        if ($null -ne $e -and $null -ne $e.Uri -and $e.Uri.Scheme -in @('http', 'https')) {
                            Start-Process -FilePath $e.Uri.AbsoluteUri
                        }
                    } catch {}
                    if ($null -ne $e) { $e.Handled = $true }
                }.GetNewClosure())
                [void]$TextBlock.Inlines.Add($link)
                continue
            } catch {}
        }
        $run = New-Object System.Windows.Documents.Run($seg.text)
        if ($seg.bold) {
            $run.FontWeight = [System.Windows.FontWeights]::SemiBold
            $run.Foreground = if ($null -ne $StrongBrush) { $StrongBrush } else { [System.Windows.Media.Brushes]::White }
        }
        if ($seg.italic) {
            $run.FontStyle = [System.Windows.FontStyles]::Italic
        }
        if ($seg.code) {
            $run.FontFamily = Get-FfWpfConsolasFont
            if ($null -ne $CodeFgBrush) { $run.Foreground = $CodeFgBrush }
        }
        [void]$TextBlock.Inlines.Add($run)
    }
}

function global:Set-FfWpfFormattedBody {
    param(
        [System.Windows.Controls.StackPanel]$Panel,
        [string]$Text,
        [switch]$FullDocument,
        [switch]$PlainStream,
        # Shell palette for light windows (full result, wrap-up, Knowledge brief); the hint card stays dark.
        [switch]$Light
    )
    if ([string]::IsNullOrWhiteSpace($Text)) {
        $Panel.Children.Clear()
        return
    }
    [System.Windows.Media.TextOptions]::SetTextFormattingMode($Panel, [System.Windows.Media.TextFormattingMode]::Display)
    [System.Windows.Media.TextOptions]::SetTextRenderingMode($Panel, [System.Windows.Media.TextRenderingMode]::ClearType)
    $whiteBrush = New-FfWpfBrush $(if ($Light) { '#14141C' } else { '#F2F1FA' })
    $baseFontSize = if ($FullDocument) { 14 } else { 13 }
    $bodyLineHeight = if ($FullDocument) { 21.5 } else { 19.5 }

    if ($PlainStream) {
        if ($Panel.Children.Count -eq 1 -and
            $Panel.Children[0] -is [System.Windows.Controls.TextBlock] -and
            [string]$Panel.Children[0].Tag -ceq 'stream') {
            $existing = [System.Windows.Controls.TextBlock]$Panel.Children[0]
            if ($existing.Text -cne $Text) { $existing.Text = $Text }
            return
        }
        $Panel.Children.Clear()
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Tag = 'stream'
        $tb.Text = $Text
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [System.Windows.Media.TextOptions]::SetTextFormattingMode($tb, [System.Windows.Media.TextFormattingMode]::Display)
        [void]$Panel.Children.Add($tb)
        return
    }

    if (-not $FullDocument -and $Text.Length -le 320 -and
        $Text.IndexOfAny([char[]]@("`r", "`n", '*', '_', '`', '|', '#', '>')) -lt 0 -and
        $Text -notmatch '^\s*(?:[-*]|\u2022|\d+[\.\)])\s') {
        $plain = $Text.TrimEnd()
        if ($Panel.Children.Count -eq 1 -and
            $Panel.Children[0] -is [System.Windows.Controls.TextBlock] -and
            [string]$Panel.Children[0].Tag -ceq 'plain') {
            $existing = [System.Windows.Controls.TextBlock]$Panel.Children[0]
            $existing.Background = $null
            if ($existing.Text -cne $plain) { $existing.Text = $plain }
            return
        }
        $Panel.Children.Clear()
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Tag = 'plain'
        $tb.Text = $plain
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
        [System.Windows.Media.TextOptions]::SetTextFormattingMode($tb, [System.Windows.Media.TextFormattingMode]::Display)
        [void]$Panel.Children.Add($tb)
        return
    }

    $Panel.Children.Clear()
    $headingBrush = New-FfWpfBrush $(if ($Light) { '#14141C' } else { '#E4DAFF' })
    $h1Brush = New-FfWpfBrush $(if ($Light) { '#14141C' } else { '#F5F3FF' })
    $h3Brush = New-FfWpfBrush $(if ($Light) { '#3C3C4C' } else { '#C9BAFF' })
    $accentBarBrush = New-FfWpfBrush $(if ($Light) { '#6A3DE8' } else { '#8F6EFF' })
    $ruleBrush = New-FfWpfBrush $(if ($Light) { '#E4E4EC' } else { '#2F2B4D' })
    $bulletBrush = New-FfWpfBrush $(if ($Light) { '#6A3DE8' } else { '#A78BFA' })
    $subBulletBrush = New-FfWpfBrush $(if ($Light) { '#6B6B80' } else { '#8E84B8' })
    $numBrush = New-FfWpfBrush $(if ($Light) { '#5830C7' } else { '#B794F4' })
    $quoteBg = New-FfWpfBrush $(if ($Light) { '#F4F1FF' } else { '#211D38' })
    $quoteBorder = New-FfWpfBrush $(if ($Light) { '#6A3DE8' } else { '#8F6EFF' })
    $codeBg = New-FfWpfBrush $(if ($Light) { '#F7F7FA' } else { '#111327' })
    $codeBorder = New-FfWpfBrush $(if ($Light) { '#E4E4EC' } else { '#3A3358' })
    $codeFg = New-FfWpfBrush $(if ($Light) { '#5830C7' } else { '#C4B5FD' })
    $tblHeaderBg = New-FfWpfBrush $(if ($Light) { '#F4F1FF' } else { '#282542' })
    $tblRowAltBg = New-FfWpfBrush $(if ($Light) { '#F7F7FA' } else { '#1B1D36' })
    $tblBorder = New-FfWpfBrush $(if ($Light) { '#E4E4EC' } else { '#393B60' })
    $strongBrush = if ($Light) { New-FfWpfBrush '#14141C' } else { $null }
    $linkBrush = if ($Light) { New-FfWpfBrush '#1D4ED8' } else { $null }
    $lines = ($Text -replace "\r\n", "`n") -split "`n"
    $i = 0
    $pendingGap = $false
    $lastBlockKind = ''
    $flushGap = {
        param([string]$nextKind)
        if ($pendingGap -and $Panel.Children.Count -gt 0 -and
            $lastBlockKind -notin @('heading', 'rule', 'quote', 'code', 'table') -and
            $nextKind -notin @('heading', 'rule')) {
            $spacer = New-Object System.Windows.Controls.Border
            $spacer.Height = if ($FullDocument) { 7 } else { 5 }
            [void]$Panel.Children.Add($spacer)
        }
        $pendingGap = $false
    }

    while ($i -lt $lines.Count) {
        $rawLine = $lines[$i]
        $line = $rawLine.TrimEnd()
        $trimmed = $line.TrimStart()

        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            $pendingGap = $true
            $i++
            continue
        }

        if ($trimmed -match '^([-*_])\1{2,}\s*$') {
            $pendingGap = $false
            $hr = New-Object System.Windows.Controls.Border
            $hr.Height = 1
            $hr.Background = $ruleBrush
            $hr.Margin = New-Object System.Windows.Thickness(0, 5, 0, 7)
            [void]$Panel.Children.Add($hr)
            $lastBlockKind = 'rule'
            $i++
            continue
        }

        if ($trimmed -match '^```') {
            & $flushGap 'code'
            $codeLines = [Collections.Generic.List[string]]::new()
            $i++
            while ($i -lt $lines.Count) {
                $cl = $lines[$i].TrimEnd()
                if ($cl.TrimStart() -match '^```') { $i++; break }
                [void]$codeLines.Add($cl)
                $i++
            }
            $cb = New-Object System.Windows.Controls.Border
            $cb.Background = $codeBg
            $cb.BorderBrush = $codeBorder
            $cb.BorderThickness = New-Object System.Windows.Thickness(1)
            $cb.CornerRadius = New-Object System.Windows.CornerRadius(8)
            $cb.Padding = New-Object System.Windows.Thickness(11, 8, 11, 8)
            $cb.Margin = New-Object System.Windows.Thickness(0, 4, 0, 8)
            $ctb = New-Object System.Windows.Controls.TextBlock
            $ctb.Text = ($codeLines -join [Environment]::NewLine)
            $ctb.FontFamily = Get-FfWpfConsolasFont
            $ctb.FontSize = $baseFontSize - 1
            $ctb.Foreground = $codeFg
            $ctb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            [System.Windows.Media.TextOptions]::SetTextFormattingMode($ctb, [System.Windows.Media.TextFormattingMode]::Display)
            $cb.Child = $ctb
            [void]$Panel.Children.Add($cb)
            $lastBlockKind = 'code'
            continue
        }

        if ($trimmed.StartsWith('|') -and $trimmed.EndsWith('|')) {
            & $flushGap 'table'
            $tableRows = [Collections.Generic.List[object]]::new()
            while ($i -lt $lines.Count) {
                $tl = $lines[$i].Trim()
                if (-not ($tl.StartsWith('|') -and $tl.EndsWith('|'))) { break }
                if ($tl -notmatch '^\|(?:\s*:?-{2,}:?\s*\|)+\s*$') {
                    $cells = @($tl.Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                    [void]$tableRows.Add($cells)
                }
                $i++
            }
            if ($tableRows.Count -gt 0) {
                $colCount = 1
                foreach ($r in $tableRows) { if ($r.Count -gt $colCount) { $colCount = $r.Count } }
                $tBorder = New-Object System.Windows.Controls.Border
                $tBorder.BorderBrush = $tblBorder
                $tBorder.BorderThickness = New-Object System.Windows.Thickness(1)
                $tBorder.CornerRadius = New-Object System.Windows.CornerRadius(8)
                $tBorder.Margin = New-Object System.Windows.Thickness(0, 4, 0, 8)
                $grid = New-Object System.Windows.Controls.Grid
                for ($cIdx = 0; $cIdx -lt $colCount; $cIdx++) {
                    $cd = New-Object System.Windows.Controls.ColumnDefinition
                    $cd.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
                    [void]$grid.ColumnDefinitions.Add($cd)
                }
                for ($rIdx = 0; $rIdx -lt $tableRows.Count; $rIdx++) {
                    $rd = New-Object System.Windows.Controls.RowDefinition
                    $rd.Height = [System.Windows.GridLength]::Auto
                    [void]$grid.RowDefinitions.Add($rd)
                    $rowCells = $tableRows[$rIdx]
                    for ($cIdx = 0; $cIdx -lt $colCount; $cIdx++) {
                        $cellBorder = New-Object System.Windows.Controls.Border
                        $cellBorder.BorderBrush = $tblBorder
                        $cellBorder.BorderThickness = New-Object System.Windows.Thickness($(if ($cIdx -gt 0) { 1 } else { 0 }), $(if ($rIdx -gt 0) { 1 } else { 0 }), 0, 0)
                        $cellBorder.Padding = New-Object System.Windows.Thickness(9, 6, 9, 6)
                        if ($rIdx -eq 0) { $cellBorder.Background = $tblHeaderBg }
                        elseif ($rIdx % 2 -eq 0) { $cellBorder.Background = $tblRowAltBg }
                        $cellText = New-Object System.Windows.Controls.TextBlock
                        $cellText.TextWrapping = [System.Windows.TextWrapping]::Wrap
                        $cellText.FontSize = $baseFontSize - 1
                        $cellText.LineHeight = if ($FullDocument) { 19 } else { 17.5 }
                        $cellText.Foreground = if ($rIdx -eq 0) { $headingBrush } else { $whiteBrush }
                        if ($rIdx -eq 0) { $cellText.FontWeight = [System.Windows.FontWeights]::SemiBold }
                        $val = if ($cIdx -lt $rowCells.Count) { [string]$rowCells[$cIdx] } else { '' }
                        Add-FfInlineRuns -TextBlock $cellText -Content $val -CodeFgBrush $codeFg -StrongBrush $strongBrush -LinkBrush $linkBrush
                        $cellBorder.Child = $cellText
                        [System.Windows.Controls.Grid]::SetRow($cellBorder, $rIdx)
                        [System.Windows.Controls.Grid]::SetColumn($cellBorder, $cIdx)
                        [void]$grid.Children.Add($cellBorder)
                    }
                }
                $tBorder.Child = $grid
                [void]$Panel.Children.Add($tBorder)
                $lastBlockKind = 'table'
            }
            continue
        }

        if ($trimmed -match '^(#{1,4})\s+(.+)$') {
            $pendingGap = $false
            $lvl = $Matches[1].Length
            $hText = $Matches[2].Trim()
            $topPad = if ($Panel.Children.Count -eq 0) { 0 } elseif ($FullDocument) { 10 } else { 6 }
            $tb = New-Object System.Windows.Controls.TextBlock
            $tb.Foreground = if ($lvl -eq 1) { $h1Brush } elseif ($lvl -eq 2) { $headingBrush } else { $h3Brush }
            $tb.FontSize = if ($FullDocument) {
                if ($lvl -eq 1) { 17.5 } elseif ($lvl -eq 2) { 15.5 } else { 14 }
            } else {
                if ($lvl -eq 1) { 14.5 } elseif ($lvl -eq 2) { 13.5 } else { 13 }
            }
            $tb.FontWeight = [System.Windows.FontWeights]::SemiBold
            $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
            Add-FfInlineRuns -TextBlock $tb -Content $hText -CodeFgBrush $codeFg -StrongBrush $strongBrush -LinkBrush $linkBrush
            if ($lvl -le 2) {
                $hGrid = New-Object System.Windows.Controls.Grid
                $hGrid.Margin = New-Object System.Windows.Thickness(0, $topPad, 0, 4)
                $hc1 = New-Object System.Windows.Controls.ColumnDefinition
                $hc1.Width = [System.Windows.GridLength]::Auto
                $hc2 = New-Object System.Windows.Controls.ColumnDefinition
                $hc2.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
                [void]$hGrid.ColumnDefinitions.Add($hc1)
                [void]$hGrid.ColumnDefinitions.Add($hc2)
                $bar = New-Object System.Windows.Controls.Border
                $bar.Width = 3
                $bar.CornerRadius = New-Object System.Windows.CornerRadius(1.5)
                $bar.Background = $accentBarBrush
                $bar.Margin = New-Object System.Windows.Thickness(0, 2, 8, 2)
                [System.Windows.Controls.Grid]::SetColumn($bar, 0)
                [System.Windows.Controls.Grid]::SetColumn($tb, 1)
                [void]$hGrid.Children.Add($bar)
                [void]$hGrid.Children.Add($tb)
                [void]$Panel.Children.Add($hGrid)
            } else {
                $tb.Margin = New-Object System.Windows.Thickness(0, $topPad, 0, 3)
                [void]$Panel.Children.Add($tb)
            }
            $lastBlockKind = 'heading'
            $i++
            continue
        }

        if ($trimmed -match '^>\s*(.*)$') {
            & $flushGap 'quote'
            $qLines = [Collections.Generic.List[string]]::new()
            while ($i -lt $lines.Count) {
                $ql = $lines[$i].Trim()
                if ($ql -notmatch '^>\s*(.*)$') { break }
                if ($Matches[1]) { [void]$qLines.Add($Matches[1]) }
                $i++
            }
            if ($qLines.Count -gt 0) {
                $qb = New-Object System.Windows.Controls.Border
                $qb.Background = $quoteBg
                $qb.BorderBrush = $quoteBorder
                $qb.BorderThickness = New-Object System.Windows.Thickness(3, 0, 0, 0)
                $qb.CornerRadius = New-Object System.Windows.CornerRadius(0, 8, 8, 0)
                $qb.Padding = New-Object System.Windows.Thickness(11, 7, 11, 7)
                $qb.Margin = New-Object System.Windows.Thickness(0, 4, 0, 7)
                $qStack = New-Object System.Windows.Controls.StackPanel
                for ($qi = 0; $qi -lt $qLines.Count; $qi++) {
                    $qtb = New-Object System.Windows.Controls.TextBlock
                    $qtb.Foreground = $whiteBrush
                    $qtb.FontSize = $baseFontSize
                    $qtb.LineHeight = $bodyLineHeight
                    $qtb.TextWrapping = [System.Windows.TextWrapping]::Wrap
                    if ($qi -lt ($qLines.Count - 1)) { $qtb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 3) }
                    Add-FfInlineRuns -TextBlock $qtb -Content $qLines[$qi] -CodeFgBrush $codeFg -StrongBrush $strongBrush -LinkBrush $linkBrush
                    [void]$qStack.Children.Add($qtb)
                }
                $qb.Child = $qStack
                [void]$Panel.Children.Add($qb)
                $lastBlockKind = 'quote'
            }
            continue
        }

        & $flushGap 'body'
        $expanded = $line -replace "`t", '  '
        $indentSpaces = $expanded.Length - $expanded.TrimStart().Length
        $indentLevel = [Math]::Min(3, [int][Math]::Floor($indentSpaces / 2))
        $isBullet = $false
        $isOrdered = $false
        $bulletGlyph = if ($indentLevel -gt 0) { [string][char]0x25E6 } else { [string][char]0x2022 }
        $content = $trimmed
        if ($trimmed -match '^(?:[-*]|\u2022)\s+(.+)$') {
            $isBullet = $true
            $content = $Matches[1]
        } elseif ($trimmed -match '^(\d+[\.\)])\s+(.+)$') {
            $isBullet = $true
            $isOrdered = $true
            $bulletGlyph = $Matches[1]
            $content = $Matches[2]
        }
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Foreground = $whiteBrush
        $tb.FontSize = $baseFontSize
        $tb.LineHeight = $bodyLineHeight
        $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
        Add-FfInlineRuns -TextBlock $tb -Content $content -CodeFgBrush $codeFg -StrongBrush $strongBrush -LinkBrush $linkBrush
        if ($isBullet) {
            $grid = New-Object System.Windows.Controls.Grid
            $leftIndent = $indentLevel * 14
            $grid.Margin = New-Object System.Windows.Thickness($leftIndent, 1, 0, 4)
            $c1 = New-Object System.Windows.Controls.ColumnDefinition
            $c1.Width = [System.Windows.GridLength]::Auto
            $c2 = New-Object System.Windows.Controls.ColumnDefinition
            $c2.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
            [void]$grid.ColumnDefinitions.Add($c1)
            [void]$grid.ColumnDefinitions.Add($c2)
            $dot = New-Object System.Windows.Controls.TextBlock
            $dot.Text = $bulletGlyph
            $dot.Foreground = if ($isOrdered) { $numBrush } elseif ($indentLevel -gt 0) { $subBulletBrush } else { $bulletBrush }
            $dot.FontSize = if ($isOrdered) { $baseFontSize - 0.5 } else { $baseFontSize }
            $dot.FontWeight = [System.Windows.FontWeights]::SemiBold
            if ($isOrdered) {
                if ($bulletGlyph.Length -gt 2) { $dot.MinWidth = 18 }
                $dot.Margin = New-Object System.Windows.Thickness(1, 0, 4.5, 0)
            } else {
                $dot.Margin = New-Object System.Windows.Thickness(2, 0, 6.5, 0)
            }
            [System.Windows.Media.TextOptions]::SetTextFormattingMode($dot, [System.Windows.Media.TextFormattingMode]::Display)
            [System.Windows.Controls.Grid]::SetColumn($dot, 0)
            [System.Windows.Controls.Grid]::SetColumn($tb, 1)
            [void]$grid.Children.Add($dot)
            [void]$grid.Children.Add($tb)
            [void]$Panel.Children.Add($grid)
            $lastBlockKind = 'list'
        } else {
            $tb.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
            [void]$Panel.Children.Add($tb)
            $lastBlockKind = 'paragraph'
        }
        $i++
    }
}

function global:Get-FfSystemDpiScale {
    param([IntPtr]$Handle = [IntPtr]::Zero)
    try {
        $g = [System.Drawing.Graphics]::FromHwnd($Handle)
        try { return [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() }
    } catch {}
    return 1.0
}

function global:Set-FfWpfClampWindowToScreen {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Window]$Window,
        [double]$MinW = 460,
        [double]$MinH = 340,
        $OwnerWindow = $null,
        $OverrideWorkingArea = $null,
        [double]$OverrideDpiScale = 0
    )
    try {
        $targetHwnd = [IntPtr]::Zero
        $screen = $null
        if ($null -ne $OwnerWindow) {
            try {
                if ($OwnerWindow -is [System.Windows.Forms.Control] -and $OwnerWindow.IsHandleCreated) {
                    $targetHwnd = $OwnerWindow.Handle
                    $screen = [Windows.Forms.Screen]::FromControl($OwnerWindow)
                } elseif ($OwnerWindow -is [System.Windows.Window]) {
                    $h = (New-Object System.Windows.Interop.WindowInteropHelper($OwnerWindow)).Handle
                    if ($h -ne [IntPtr]::Zero) {
                        $targetHwnd = $h
                        $screen = [Windows.Forms.Screen]::FromHandle($h)
                    }
                }
            } catch {}
        }
        if ($targetHwnd -eq [IntPtr]::Zero) {
            try {
                $wh = (New-Object System.Windows.Interop.WindowInteropHelper($Window)).Handle
                if ($wh -ne [IntPtr]::Zero) {
                    $targetHwnd = $wh
                    if ($null -eq $screen) { $screen = [Windows.Forms.Screen]::FromHandle($wh) }
                }
            } catch {}
        }
        if ($null -eq $screen) {
            try { $screen = [Windows.Forms.Screen]::FromPoint([Windows.Forms.Cursor]::Position) } catch {}
        }
        if ($null -eq $screen) { $screen = [Windows.Forms.Screen]::PrimaryScreen }
        $dpiScale = if ($OverrideDpiScale -ge 1.0) { $OverrideDpiScale } else { Get-FfSystemDpiScale -Handle $targetHwnd }
        $wa = if ($null -ne $OverrideWorkingArea) { $OverrideWorkingArea } else { $screen.WorkingArea }
        $usedTransform = $false
        $waL = 0.0; $waT = 0.0; $waR = 0.0; $waB = 0.0
        if ($null -eq $OverrideWorkingArea -and $OverrideDpiScale -lt 1.0) {
            try {
                $presSrc = [System.Windows.PresentationSource]::FromVisual($Window)
                if ($null -ne $presSrc -and $null -ne $presSrc.CompositionTarget) {
                    $mat = $presSrc.CompositionTarget.TransformFromDevice
                    $tl = $mat.Transform((New-Object System.Windows.Point([double]$wa.Left, [double]$wa.Top)))
                    $br = $mat.Transform((New-Object System.Windows.Point([double]$wa.Right, [double]$wa.Bottom)))
                    if ($br.X -gt $tl.X -and $br.Y -gt $tl.Y) {
                        $waL = $tl.X; $waT = $tl.Y; $waR = $br.X; $waB = $br.Y
                        $usedTransform = $true
                    }
                }
            } catch {}
        }
        if (-not $usedTransform) {
            $waL = [double]$wa.Left / $dpiScale
            $waT = [double]$wa.Top / $dpiScale
            $waR = [double]$wa.Right / $dpiScale
            $waB = [double]$wa.Bottom / $dpiScale
        }
        $waW = $waR - $waL
        $waH = $waB - $waT
        $maxW = [Math]::Max(320, $waW - 40)
        $maxH = [Math]::Max(240, $waH - 48)
        $effMinW = [Math]::Min($MinW, $maxW)
        $effMinH = [Math]::Min($MinH, $maxH)
        if ($Window.MinWidth -gt ($waW - 32)) { $Window.MinWidth = [Math]::Max(300, [Math]::Min($effMinW, $waW - 32)) }
        if ($Window.MinHeight -gt ($waH - 40)) { $Window.MinHeight = [Math]::Max(220, [Math]::Min($effMinH, $waH - 40)) }
        if (-not [double]::IsNaN($Window.Width) -and $Window.Width -gt $maxW) { $Window.Width = [Math]::Max($effMinW, $maxW) }
        if (-not [double]::IsNaN($Window.Height) -and $Window.Height -gt $maxH) { $Window.Height = [Math]::Max($effMinH, $maxH) }
        $curW = if (-not [double]::IsNaN($Window.Width) -and $Window.Width -gt 0) { $Window.Width } elseif ($Window.ActualWidth -gt 0) { $Window.ActualWidth } else { $effMinW }
        $curH = if (-not [double]::IsNaN($Window.Height) -and $Window.Height -gt 0) { $Window.Height } elseif ($Window.ActualHeight -gt 0) { $Window.ActualHeight } else { $effMinH }
        if (-not [double]::IsNaN($Window.Left)) {
            $Window.Left = [Math]::Max($waL + 8, [Math]::Min($Window.Left, $waR - $curW - 8))
        }
        if (-not [double]::IsNaN($Window.Top)) {
            $Window.Top = [Math]::Max($waT + 8, [Math]::Min($Window.Top, $waB - $curH - 8))
        }
    } catch {}
}

function global:Get-FfWpfSavedPosition {
    param([switch]$Desktop, [double]$Width = 468, [double]$Height = 240)
    $folder = if ($Desktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    $path = Join-Path (Join-Path $env:LOCALAPPDATA $folder) 'widget-position.json'
    $dpiScale = Get-FfSystemDpiScale
    $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $waLeft = [double]$wa.Left / $dpiScale
    $waTop = [double]$wa.Top / $dpiScale
    $waRight = [double]$wa.Right / $dpiScale
    $waBottom = [double]$wa.Bottom / $dpiScale
    $defaultX = [Math]::Max($waLeft + 16, $waRight - $Width - 20)
    $defaultY = $waTop + 72
    $defaultHeight = $waBottom - $waTop
    try {
        if ([IO.File]::Exists($path)) {
            $v = [IO.File]::ReadAllText($path, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
            $rx = [double]$v.x; $ry = [double]$v.y
            if ($v.PSObject.Properties['width'] -and $v.width -ge 508 -and $v.width -le 900) {
                $Width = [double]$v.width
            }
            $pt = New-Object Drawing.Point([int][Math]::Round(($rx + ($Width / 2.0)) * $dpiScale), [int][Math]::Round(($ry + 24) * $dpiScale))
            $matchedScreen = $null
            foreach ($s in [Windows.Forms.Screen]::AllScreens) {
                if ($s.Bounds.Contains($pt)) { $matchedScreen = $s; break }
            }
            if ($null -ne $matchedScreen) {
                $scr = $matchedScreen.WorkingArea
                $sL = [double]$scr.Left / $dpiScale; $sR = [double]$scr.Right / $dpiScale
                $sT = [double]$scr.Top / $dpiScale; $sB = [double]$scr.Bottom / $dpiScale
                $Width = [Math]::Max(508.0,[Math]::Min($Width, $sR - $sL - 16))
                $x = [Math]::Max($sL + 8, [Math]::Min($rx, $sR - $Width - 8))
                $y = [Math]::Max($sT + 8, [Math]::Min($ry, $sB - $Height - 8))
                return @{ x = [double]$x; y = [double]$y; saved = $true; width = $Width; screenWaHeight = [double]($sB - $sT) }
            }
        }
    } catch {}
    return @{ x = [double]$defaultX; y = [double]$defaultY; saved = $false; width = 508; screenWaHeight = [double]$defaultHeight }
}

function global:Save-FfWpfPosition {
    param([double]$Left, [double]$Top, [switch]$Desktop, [double]$Width = 508)
    $profile = if ($Desktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    try {
        $folder = Join-Path $env:LOCALAPPDATA $profile
        [void](New-Item -ItemType Directory -Path $folder -Force)
        $data = @{ x = [int][Math]::Round($Left); y = [int][Math]::Round($Top); width = [int][Math]::Round($Width) } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path $folder 'widget-position.json'), $data, [Text.UTF8Encoding]::new($false))
    } catch {}
}

function global:New-FfWpfNotification {
    param(
        [switch]$Desktop,
        [int]$AutoHideSeconds = 14,
        [scriptblock]$OnCopy,
        [scriptblock]$OnFullResult,
        [scriptblock]$OnSwitchCommand,
        [scriptblock]$OnClose,
        [scriptblock]$OnOpenNotionUrl,
        [scriptblock]$OnFreshCapture,
        [scriptblock]$OnErrorAction,
        [scriptblock]$OnSubmitAdHoc,
        [scriptblock]$OnHistoryStep,
        [scriptblock]$OnSelectAmbiguousClient,
        [scriptblock]$OnBoundaryDecision,
        [scriptblock]$OnCalendar,
        [scriptblock]$OnCoach,
        [scriptblock]$OnAutoAction,
        [scriptblock]$OnQuickSaveNotion,
        [scriptblock]$OnInstantLookup,
        [scriptblock]$OnRequestTitles,
        [scriptblock]$OnOpenNotionOutline,
        [switch]$Deferred
    )
    if ($Deferred) {
        # Capture the original callbacks before switching to the lazy factory's scope.
        $options = @{} + $PSBoundParameters
        $options.Remove('Deferred')
        return New-FfDeferredNotice -Create ({ New-FfWpfNotification @options }.GetNewClosure())
    }
    Initialize-FfWpfRuntime
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant"
        Width="508"
        SizeToContent="Height"
        MaxHeight="580"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        ShowActivated="False"
        Topmost="True"
        FontFamily="Segoe UI">
  <Window.Resources>
    <Style x:Key="FfPillBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#F2EFFC"/>
      <Setter Property="Background" Value="#323146"/>
      <Setter Property="BorderBrush" Value="#595870"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,4"/>
      <Setter Property="Margin" Value="0,0,6,6"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="12" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#3A3358"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#8F6EFF"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.68"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfActionBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#EFEBF8"/>
      <Setter Property="Background" Value="#2C2742"/>
      <Setter Property="BorderBrush" Value="#4C4170"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="11,5"/>
      <Setter Property="Margin" Value="0,0,8,0"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#43386B"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#71638D"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.4"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfIconBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#B5AECB"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="7,3"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#2D2A40"/>
                <Setter Property="Foreground" Value="#FFFFFF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfNotionRefBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#CBEAE6"/>
      <Setter Property="Background" Value="#0C212A"/>
      <Setter Property="BorderBrush" Value="#225568"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="5,2.5,6,2.5"/>
      <Setter Property="Margin" Value="0,0,6,4"/>
      <Setter Property="FontSize" Value="10.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="5" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#12313E"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#38BDF8"/>
                <Setter Property="Foreground" Value="#F0FDFA"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    __FF_CARD_SCROLLBAR__
  </Window.Resources>
  <Grid Margin="12" UseLayoutRounding="True" SnapsToDevicePixels="True">
    <Border CornerRadius="16" Background="#EA12111C" IsHitTestVisible="False">
      <Border.Effect>
        <DropShadowEffect BlurRadius="22" ShadowDepth="6" Opacity="0.58" Color="#000000"/>
      </Border.Effect>
    </Border>
    <Border x:Name="CardRoot" CornerRadius="16" BorderThickness="1" BorderBrush="#6653526B" TextOptions.TextFormattingMode="Display" TextOptions.TextRenderingMode="ClearType">
      <Border.Background>
        <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
          <GradientStop Color="#FD28243D" Offset="0"/>
          <GradientStop Color="#FD191928" Offset="1"/>
        </LinearGradientBrush>
      </Border.Background>
      <Grid Margin="16,13,16,13">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>
      <!-- Header (draggable) -->
      <Grid x:Name="HeaderDrag" Grid.Row="0" Background="Transparent" Margin="0,0,0,9">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <Border x:Name="HeaderBrandBadge" Grid.Column="0" Width="24" Height="24" CornerRadius="7" Margin="0,0,9,0" VerticalAlignment="Center">
          <Border.Background>
            <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
              <GradientStop Color="#A855F7" Offset="0"/>
              <GradientStop Color="#6D28D9" Offset="1"/>
            </LinearGradientBrush>
          </Border.Background>
        </Border>
        <Grid Grid.Column="1" VerticalAlignment="Center" Margin="0,0,6,0">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="TitleText" Grid.Column="0" Text="FF Assistant" Foreground="#EDE7FF" FontWeight="SemiBold" FontSize="13" VerticalAlignment="Center" TextTrimming="CharacterEllipsis"/>
          <Border x:Name="CopiedBadge" Grid.Column="1" Visibility="Collapsed" Margin="7,0,0,0" Padding="7,2" CornerRadius="9" Background="#2522C55E" BorderBrush="#6622C55E" BorderThickness="1" VerticalAlignment="Center">
            <TextBlock x:Name="CopiedBadgeText" Text="Skopiowano" Foreground="#86EFAC" FontSize="10.5" FontWeight="SemiBold"/>
          </Border>
        </Grid>
        <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
          <Border x:Name="HistoryNavPanel" Visibility="Collapsed" Background="#1D1A30" BorderBrush="#353054" BorderThickness="1" CornerRadius="7" Padding="2,1" Margin="0,0,6,0" VerticalAlignment="Center">
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <Button AutomationProperties.Name="Poprzednia odpowied&#378;" x:Name="HistPrevBtn" Style="{StaticResource FfIconBtn}" Padding="4,2" Margin="0"/>
              <Button x:Name="HistoryListBtn" Style="{StaticResource FfIconBtn}" Padding="2,0" ToolTip="Historia odpowiedzi" AutomationProperties.Name="Historia odpowiedzi"><TextBlock x:Name="HistCounterText" Text="1/1" Foreground="#C4BCE0" FontSize="10" FontFamily="Consolas" VerticalAlignment="Center" Margin="3,0,3,0"/></Button>
              <Button AutomationProperties.Name="Nast&#281;pna odpowied&#378;" x:Name="HistNextBtn" Style="{StaticResource FfIconBtn}" Padding="4,2" Margin="0"/>
            </StackPanel>
          </Border>
          <Button x:Name="PinBtn" Style="{StaticResource FfIconBtn}" Content="Przypnij" Margin="0,0,2,0"/>
          <Button x:Name="CloseBtn" Style="{StaticResource FfIconBtn}" Content="X" FontWeight="Bold"/>
        </StackPanel>
      </Grid>
      <!-- Subtle divider -->
      <Border Grid.Row="3" BorderThickness="0,1,0,1" BorderBrush="#24FFFFFF" Padding="0,5" Margin="0,0,0,6">
        <DockPanel LastChildFill="True">
          <Button x:Name="CopyBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0,0,6,0" Background="#40375C" BorderBrush="#71638D" Content="Kopiuj" AutomationProperties.Name="Kopiuj wynik"/>
          <Button x:Name="FullBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0,0,6,0" Content="Pelny widok"/>
          <Button x:Name="QuickSaveNotionBtn" Style="{StaticResource FfActionBtn}" Padding="8.5,5" Margin="0,0,6,0" Content="+ Zapisz" ToolTip="Zapisz ustalenie do Notion (z podgl&#261;dem diff)" AutomationProperties.Name="Zapisz do Notion" Visibility="Collapsed"/>
          <Button x:Name="ViewModeBtn" DockPanel.Dock="Right" Style="{StaticResource FfPillBtn}" Content="Mini" ToolTip="Prze&#322;&#261;cz widok czytania" Padding="8,4"/>
          <Button AutomationProperties.Name="Rozmiar tekstu" x:Name="ZoomTextBtn" DockPanel.Dock="Right" Style="{StaticResource FfPillBtn}" Content="A+" ToolTip="Rozmiar tekstu: 100%, 115%, 130%" Padding="7,4" Margin="0,0,5,0"/>
          <TextBlock x:Name="SourceText" Foreground="#D1CFE0" FontSize="10.5" Margin="5,0,0,0" VerticalAlignment="Center" TextWrapping="Wrap" MaxHeight="32" Visibility="Collapsed"/>
        </DockPanel>
      </Border>
      <!-- Formatted scrollable response body -->
      <ScrollViewer x:Name="BodyScroll" Grid.Row="1" MaxHeight="520" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Padding="0,0,4,0" Margin="0,0,0,8">
        <StackPanel x:Name="BodyPanel" Margin="0,0,4,0"/>
      </ScrollViewer>
      <ScrollViewer Grid.Row="1" x:Name="HistorySheet" Visibility="Collapsed" Background="#171625" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
        <StackPanel x:Name="HistoryRows"/>
      </ScrollViewer>
      <!-- Notion Source Attribution Strip -->
      <Border x:Name="NotionSourcesBar" Grid.Row="2" Visibility="Collapsed" Margin="0,2,0,6" Padding="0,6,0,2" BorderBrush="#232138" BorderThickness="0,1,0,0">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="*"/>
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="NotionSourcesLabel" Grid.Column="0" Text="ZRODLA" Foreground="#5EEAD4" FontSize="9.5" FontWeight="SemiBold" VerticalAlignment="Top" Margin="0,5,8,4" Opacity="0.85"/>
          <WrapPanel x:Name="NotionSourcesPanel" Grid.Column="1" Visibility="Collapsed"/>
        </Grid>
      </Border>
      <!-- Quick command pills (re-run on same context) -->
      <StackPanel x:Name="CardTools" Grid.Row="4">
      <ScrollViewer MaxHeight="72" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
      <WrapPanel x:Name="CommandPills" Margin="0,2,0,4" Visibility="Collapsed"/>
      </ScrollViewer>
      <WrapPanel x:Name="NotionQuickPills" Margin="0,0,0,4" Visibility="Collapsed"/>
      <WrapPanel x:Name="NotionPinnedPills" Margin="0,0,0,4" Visibility="Collapsed"/>
      <Border x:Name="NotionAutoCompleteBar" Background="#1D1933" BorderBrush="#6D4AD8" BorderThickness="1" CornerRadius="8" Padding="4" Margin="0,0,0,4" Visibility="Collapsed">
        <ListBox x:Name="NotionAutoCompleteList" Background="Transparent" BorderThickness="0" Foreground="#F3F0FF" FontSize="11.5" MaxHeight="116" Focusable="False" IsTabStop="False"/>
      </Border>
      <!-- Inline custom prompt bar (keeps layout cohesive, activates only on explicit click) -->
      <Border x:Name="AdHocPanel" Grid.Row="5" Background="#242338" BorderBrush="#77738E" BorderThickness="1" CornerRadius="10" Padding="8,5" Margin="0,2,0,8" Visibility="Collapsed" Cursor="IBeam">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <Grid Grid.Column="0" VerticalAlignment="Center">
            <TextBlock x:Name="AdHocPlaceholder" Text="Zapytaj..." Foreground="#A39CC2" FontSize="11.5" Margin="4,0,4,0" VerticalAlignment="Center" IsHitTestVisible="False" TextTrimming="CharacterEllipsis"/>
            <TextBox x:Name="AdHocInputBox"
                     Focusable="False"
                     IsTabStop="False"
                     Background="Transparent"
                     Foreground="#F3F0FF"
                     CaretBrush="#A88BFF"
                     SelectionBrush="#40375C"
                     BorderThickness="0"
                     FontSize="11.5"
                     Padding="2,1"
                     VerticalAlignment="Center"
                     AcceptsReturn="False"
                     TextWrapping="Wrap"
                     MaxHeight="52"
                     VerticalScrollBarVisibility="Auto"
                     MaxLength="2000"/>
          </Grid>
          <Button Grid.Column="1" x:Name="AdHocFollowUpToggle" Style="{StaticResource FfPillBtn}" Content="Dopytaj" ToolTip="Kolejne pytanie dotyczy poprzedniej odpowiedzi" Padding="8,3.5" Margin="6,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False" Visibility="Collapsed"/>
          <Button Grid.Column="2" x:Name="AdHocNotionToggle" Style="{StaticResource FfPillBtn}" Content="+ Notion" ToolTip="Dodaj kontekst z notatek klienta w Notion do spotkania" Padding="8,3.5" Margin="6,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False"/>
          <Button Grid.Column="3" x:Name="AdHocNotionOnlyToggle" Style="{StaticResource FfPillBtn}" Content="Tylko Notion" ToolTip="Zapytaj wy&#322;&#261;cznie baz&#281; Notion (bez Fireflies)" Padding="8,3.5" Margin="6,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False"/>
          <Button Grid.Column="4" x:Name="AdHocInstantBtn" Style="{StaticResource FfPillBtn}" Content="Szybko" ToolTip="Natychmiastowy podgl&#261;d sekcji bez AI (Shift+Enter, 0 USD)" Padding="7,3.5" Margin="5,0,0,0" VerticalAlignment="Center" Focusable="False" IsTabStop="False" Visibility="Collapsed"/>
          <Button Grid.Column="5" x:Name="AdHocSendBtn" Style="{StaticResource FfActionBtn}" Background="#5B3DB8" BorderBrush="#8B6EFF" Padding="10,4" Margin="6,0,0,0" Content="Zapytaj" VerticalAlignment="Center"/>
        </Grid>
      </Border>
      </StackPanel>
      <!-- Footer -->
      <StackPanel Grid.Row="6">
        <Border x:Name="BoundaryDecisionBar" Background="#2C213D" BorderBrush="#F59E0B" BorderThickness="1" CornerRadius="8" Padding="9,7" Margin="0,0,0,8" Visibility="Collapsed">
          <StackPanel>
            <TextBlock x:Name="BoundaryDecisionLabel" Text="" Foreground="#FDE68A" FontSize="11" FontWeight="SemiBold" Margin="0,0,0,6" TextWrapping="Wrap"/>
            <WrapPanel Orientation="Horizontal">
              <Button x:Name="BoundaryContinueBtn" Style="{StaticResource FfActionBtn}" Background="#5B3DB8" BorderBrush="#8B6EFF" Padding="9,4" Margin="0,0,6,4" Content="Ta sama rozmowa"/>
              <Button x:Name="BoundaryNewBtn" Style="{StaticResource FfActionBtn}" Background="#2C2742" BorderBrush="#64588F" Padding="9,4" Margin="0,0,6,4" Content="Nowa rozmowa"/>
              <Button x:Name="BoundaryCancelBtn" Style="{StaticResource FfActionBtn}" Background="#4A2736" BorderBrush="#F87171" Foreground="#FFE4E6" Padding="9,4" Margin="0,0,0,4" Content="Anuluj"/>
            </WrapPanel>
          </StackPanel>
        </Border>
        <Border x:Name="NotionAmbiguousBar" Background="#251C3D" BorderBrush="#9F7AEA" BorderThickness="1" CornerRadius="8" Padding="8,6" Margin="0,0,0,8" Visibility="Collapsed">
          <StackPanel>
            <TextBlock x:Name="NotionAmbiguousLabel" Text="Wybierz klienta Notion:" Foreground="#DDD6FE" FontSize="11" FontWeight="SemiBold" Margin="0,0,0,5"/>
            <WrapPanel x:Name="NotionCandidatesPanel" Orientation="Horizontal"/>
          </StackPanel>
        </Border>
        <WrapPanel x:Name="CaptureActions" Orientation="Horizontal">
          <Button x:Name="PreviewCaptureBtn" Style="{StaticResource FfActionBtn}" Content="Podgl&#261;d" ToolTip="Pobierz fragment do zatwierdzenia przed wysy&#322;k&#261; do AI" Margin="0,0,6,6" Visibility="Collapsed"/>
          <Button x:Name="FreshBtn" Style="{StaticResource FfActionBtn}" Content="Aktualizuj z AI" Margin="0,0,8,6" Visibility="Collapsed"/>
          <CheckBox x:Name="FullRange" Content="Pe&#322;ny fragment" Foreground="#DDD6FE" VerticalAlignment="Center" Margin="6,0,10,6" Visibility="Collapsed" ToolTip="Podsumowanie, francuski i ryzyka. Zaznacz, aby ponownie przetworzy&#263; ca&#322;y dost&#281;pny fragment."/>
        </WrapPanel>
        <WrapPanel>
          <Button x:Name="ErrorActionBtn" Style="{StaticResource FfActionBtn}" Background="#4A2736" BorderBrush="#F87171" Foreground="#FFE4E6" Content="" Margin="0,0,8,6" Visibility="Collapsed"/>
        </WrapPanel>
        <StackPanel x:Name="AutoControls" Orientation="Horizontal" Visibility="Collapsed">
              <Button x:Name="AutoPauseBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0,0,6,0" Content="Pauza"/>
              <Button x:Name="AutoStopBtn" Style="{StaticResource FfActionBtn}" Padding="9.5,5" Margin="0" Content="Stop"/>
            </StackPanel>
      </StackPanel>
    </Grid>
    </Border>
    <Thumb x:Name="WidthGrip" Width="12" HorizontalAlignment="Left" Margin="0,32,0,32" Cursor="SizeWE" ToolTip="Przeci&#261;gnij, aby zmieni&#263; szeroko&#347;&#263;" AutomationProperties.Name="Szeroko&#347;&#263; okna">
      <Thumb.Template>
        <ControlTemplate TargetType="Thumb">
          <Border Background="Transparent"><Border Width="3" Height="26" CornerRadius="1.5" Background="#665C5290"/></Border>
        </ControlTemplate>
      </Thumb.Template>
    </Thumb>
  </Grid>
</Window>
'@
    $darkStylesXml = Get-FfWpfDarkControlStylesXaml
    $xaml = $xaml.Replace('__FF_CARD_SCROLLBAR__', $darkStylesXml)
    $xaml = $xaml.Replace('__FF_FULL_STYLES__', $darkStylesXml)
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    try { [System.Windows.Forms.Integration.ElementHost]::EnableModelessKeyboardInterop($win) } catch {}
    Set-FfWpfWindowDarkChrome -Window $win

    $cardRoot = $win.FindName('CardRoot')
    if ($OnCalendar -or $OnCoach) {
        $calendarMenu = New-Object Windows.Controls.ContextMenu
        if ($OnCalendar) {
            $calendarItem = New-Object Windows.Controls.MenuItem
            $calendarItem.Header = 'Kalendarz spotka' + [char]0x0144
            $calendarItem.Add_Click({ & $OnCalendar }.GetNewClosure())
            [void]$calendarMenu.Items.Add($calendarItem)
        }
        if ($OnCoach) {
            $coachMenuItem = New-Object Windows.Controls.MenuItem
            $coachMenuItem.Header = 'Coach'
            $coachMenuItem.Add_Click({ & $OnCoach }.GetNewClosure())
            [void]$calendarMenu.Items.Add($coachMenuItem)
        }
        $cardRoot.ContextMenu = $calendarMenu
    }
    $headerBrandBadge = $win.FindName('HeaderBrandBadge')
    $headerDrag = $win.FindName('HeaderDrag')
    $titleText = $win.FindName('TitleText')
    $copiedBadge = $win.FindName('CopiedBadge')
    $copiedBadgeText = $win.FindName('CopiedBadgeText')
    $historyNavPanel = $win.FindName('HistoryNavPanel')
    $histPrevBtn = $win.FindName('HistPrevBtn')
    $histCounterText = $win.FindName('HistCounterText')
    $histNextBtn = $win.FindName('HistNextBtn')
    $pinBtn = $win.FindName('PinBtn')
    $closeBtn = $win.FindName('CloseBtn')
    $bodyScroll = $win.FindName('BodyScroll')
    $bodyPanel = $win.FindName('BodyPanel')
    $notionSourcesBar = $win.FindName('NotionSourcesBar')
    $notionSourcesLabel = $win.FindName('NotionSourcesLabel')
    $notionSourcesPanel = $win.FindName('NotionSourcesPanel')
    $commandPills = $win.FindName('CommandPills')
    $notionQuickPills = $win.FindName('NotionQuickPills')
    $notionPinnedPills = $win.FindName('NotionPinnedPills')
    $notionAutoCompleteBar = $win.FindName('NotionAutoCompleteBar')
    $notionAutoCompleteList = $win.FindName('NotionAutoCompleteList')
    $copyBtn = $win.FindName('CopyBtn')
    $fullBtn = $win.FindName('FullBtn')
    $quickSaveNotionBtn = $win.FindName('QuickSaveNotionBtn')
    $sourceText = $win.FindName('SourceText')
    $freshBtn = $win.FindName('FreshBtn')
    $previewBtn = $win.FindName('PreviewCaptureBtn')
    $viewModeBtn = $win.FindName('ViewModeBtn')
    $zoomBtn = $win.FindName('ZoomTextBtn')
    $setReading = {
        param([bool]$mini)
        $visibility = if ($mini) { 'Collapsed' } else { 'Visible' }
        $win.FindName('CardTools').Visibility = $visibility
        $win.FindName('CaptureActions').Visibility = $visibility
        $viewModeBtn.Content = if ($mini) { 'Akcje' } else { 'Mini' }
        $viewModeBtn.Tag = $mini
        $win.FindName('CardRoot').Child.Margin = if ($mini) { '14,6,14,6' } else { '16,13,16,13' }
        $win.FindName('HeaderDrag').Margin = if ($mini) { '0,0,0,4' } else { '0,0,0,9' }
        $bodyScroll.Margin = if ($mini) { '0' } else { '0,0,0,8' }
        if ($mini) { $win.FindName('FullRange').IsChecked = $false }
    }.GetNewClosure()
    $viewModeBtn.Add_Click({ & $setReading (!$viewModeBtn.Tag) }.GetNewClosure())
    $zoomBtn.Add_Click({
        $step = ([int]$zoomBtn.Tag + 1) % 3
        $zoomBtn.Tag = $step
        $scale = 1.0 + 0.15 * $step
        $bodyPanel.LayoutTransform = [Windows.Media.ScaleTransform]::new($scale,$scale)
        $zoomBtn.Content = @('A+','A++','A-')[$step]
    }.GetNewClosure())
    $errorActionBtn = $win.FindName('ErrorActionBtn')
    $adHocPanel = $win.FindName('AdHocPanel')
    $adHocPlaceholder = $win.FindName('AdHocPlaceholder')
    $adHocInputBox = $win.FindName('AdHocInputBox')
    $adHocFollowUpToggle = $win.FindName('AdHocFollowUpToggle')
    $adHocNotionToggle = $win.FindName('AdHocNotionToggle')
    $adHocNotionOnlyToggle = $win.FindName('AdHocNotionOnlyToggle')
    $adHocInstantBtn = $win.FindName('AdHocInstantBtn')
    $adHocSendBtn = $win.FindName('AdHocSendBtn')
    $boundaryDecisionBar = $win.FindName('BoundaryDecisionBar')
    $boundaryDecisionLabel = $win.FindName('BoundaryDecisionLabel')
    $boundaryContinueBtn = $win.FindName('BoundaryContinueBtn')
    $boundaryNewBtn = $win.FindName('BoundaryNewBtn')
    $boundaryCancelBtn = $win.FindName('BoundaryCancelBtn')
    $notionAmbiguousBar = $win.FindName('NotionAmbiguousBar')
    $notionAmbiguousLabel = $win.FindName('NotionAmbiguousLabel')
    $notionCandidatesPanel = $win.FindName('NotionCandidatesPanel')
    if ($null -ne $headerBrandBadge) {
        $headerBrandBadge.Child = New-FfWpfIconPath -Name 'sparkles' -Size 13 -BrushHex '#FFFFFF'
    }
    if ($Desktop -and $OnFreshCapture) {
        $freshBtn.Visibility = [System.Windows.Visibility]::Visible
        $previewBtn.Visibility = 'Visible'
        $previewBtn.Add_Click({ & $OnFreshCapture $true }.GetNewClosure())
        $freshBtn.Add_Click({ & $OnFreshCapture }.GetNewClosure())
    }
    if ($Desktop -and $OnSubmitAdHoc) {
        $adHocPanel.Visibility = [System.Windows.Visibility]::Visible
    }

    # Polish labels via ASCII code points (keeps source strictly ASCII for PS 5.1).
    $txtFull = 'Pe' + [char]0x0142 + 'ny wynik'
    if ($null -ne $notionSourcesLabel) {
        $notionSourcesLabel.Text = [string][char]0x0179 + 'R' + [char]0x00D3 + 'D' + [char]0x0141 + 'A'
    }
    $txtPin = 'Przypnij'
    $txtUnpin = 'Odepnij'
    $txtCopied = 'Skopiowano ' + [char]0x2713
    Set-FfWpfBtnIconText -Button $fullBtn -IconName 'expand' -Text $txtFull -IconHex '#DFD6FF' -IconSize 12
    Set-FfWpfBtnIconText -Button $adHocSendBtn -IconName 'send' -Text 'Zapytaj' -IconHex '#FFFFFF' -IconSize 12
    $adHocSendBtn.ToolTip = ('Wy' + [char]0x015B + 'lij w' + [char]0x0142 + 'asne pytanie (Enter)')
    if ($null -ne $adHocNotionToggle) {
        $adHocNotionToggle.ToolTip = ('Do' + [char]0x0142 + [char]0x0105 + 'cz wiedz' + [char]0x0119 + ' z notatek Notion do w' + [char]0x0142 + 'asnego pytania')
    }
    if ($null -ne $adHocFollowUpToggle) {
        $adHocFollowUpToggle.ToolTip = ('Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' z karty (zamiast zaczyna' + [char]0x0107 + ' od nowa)')
    }
    Set-FfWpfBtnIconText -Button $pinBtn -IconName 'pin' -Text $txtPin -IconHex '#B5AECB' -IconSize 11.5
    if ($null -ne $histPrevBtn) {
        $histPrevBtn.Content = New-FfWpfIconPath -Name 'prev' -Size 10 -BrushHex '#D6D0EC' -StrokeThickness 1.8
        $histPrevBtn.ToolTip = ('Poprzednia podpowied' + [char]0x017A + ' w sesji')
    }
    if ($null -ne $histNextBtn) {
        $histNextBtn.Content = New-FfWpfIconPath -Name 'next' -Size 10 -BrushHex '#D6D0EC' -StrokeThickness 1.8
        $histNextBtn.ToolTip = ('Nast' + [char]0x0119 + 'pna podpowied' + [char]0x017A + ' w sesji')
    }
    $copiedBadgeText.Text = $txtCopied
    $closeBtn.Content = New-FfWpfIconPath -Name 'close' -Size 11.5 -BrushHex '#B5AECB' -StrokeThickness 1.8
    $closeBtn.ToolTip = 'Zamknij'

    $pos = Get-FfWpfSavedPosition -Desktop:$Desktop -Width 508 -Height 220
    $win.Width = $pos.width
    $win.Left = $pos.x
    $win.Top = $pos.y
    # SizeToContent handles short answers. Keep taller answers on the current screen.
    $win.Add_SizeChanged({
        if (!$win.IsVisible -or !$win.ActualHeight) { return }
        $scale = Get-FfSystemDpiScale
        $point = [Drawing.Point]::new([int](($win.Left + 30)*$scale),[int](($win.Top + 20)*$scale))
        $area = [Windows.Forms.Screen]::FromPoint($point).WorkingArea
        $limit = [Math]::Max(260.0,[Math]::Min(580.0,($area.Height / $scale - 48)))
        if ($win.MaxHeight -ne $limit) { $win.MaxHeight = $limit }
        $win.Top = [Math]::Max($area.Top / $scale + 8,[Math]::Min($win.Top,$area.Bottom / $scale - $win.ActualHeight - 8))
    }.GetNewClosure())
    $grip = $win.FindName('WidthGrip')
    $grip.Add_DragDelta({
        param($sender,$eventArgs)
        $right = $win.Left + $win.Width
        $scale = Get-FfSystemDpiScale
        $point = [Drawing.Point]::new([int](($right - 20)*$scale),[int](($win.Top + 24)*$scale))
        $leftLimit = [Windows.Forms.Screen]::FromPoint($point).WorkingArea.Left / $scale + 8
        $max = [Math]::Min(900.0, $right - $leftLimit)
        $win.Width = [Math]::Max(508.0,[Math]::Min($max,$win.Width - $eventArgs.HorizontalChange))
        $win.Left = $right - $win.Width
    }.GetNewClosure())
    $grip.Add_DragCompleted({
        Save-FfWpfPosition -Left $win.Left -Top $win.Top -Desktop:$Desktop -Width $win.Width
    }.GetNewClosure())
    if ($pos.screenWaHeight -gt 100) {
        $win.MaxHeight = [Math]::Max(260, [Math]::Min(580, ($pos.screenWaHeight - 48)))
    }

    if ($win.MaxHeight -lt 440) { & $setReading $true }
    $ctx = [pscustomobject]@{
        Window = $win
        Handle = [IntPtr]::Zero
        Initialized = $false
        Closing = $false
        Pinned = $false
        Hovered = $false
        IsBusy = $false
        Invalidated = $false
        PlainText = ''
        LastStreamSource = ''
        AutoHideSeconds = $AutoHideSeconds
        Timer = $null
        Commands = @()
        ActiveCommandId = ''
        PillButtons = @()
        OriginalItems = @()
        UserOrder = @()
        PillSignature = ''
        LastPillActiveId = ''
        LastPillAllowClick = $null
        Desktop = [bool]$Desktop
        ErrorActionId = ''
        PendingBoundaryId = ''
        EditingAdHoc = $false
        UseNotionForAdHoc = $false
        NotionOnlyForAdHoc = $false
        FollowUpForAdHoc = $false
        FollowUpAvailable = $false
        AdHocShortcutLabel = 'Ctrl+Alt+Q'
        LastSubmittedAdHoc = ''
        PrevForegroundHandle = [IntPtr]::Zero
        HistoryCurrent = 0
        HistoryTotal = 0
        OnSwitchCommand = $OnSwitchCommand
        Controls = @{
            Title = $titleText
            BodyPanel = $bodyPanel
            BodyScroll = $bodyScroll
            CopiedBadge = $copiedBadge
            HistoryNavPanel = $historyNavPanel
            HistPrevBtn = $histPrevBtn
            HistCounterText = $histCounterText
            HistNextBtn = $histNextBtn
            CopyBtn = $copyBtn
            FullBtn = $fullBtn
            QuickSaveNotionBtn = $quickSaveNotionBtn
            PinBtn = $pinBtn
            CloseBtn = $closeBtn
            SourceText = $sourceText
            FreshBtn = $freshBtn
            FullRange = $win.FindName('FullRange')
            ErrorActionBtn = $errorActionBtn
            AdHocPanel = $adHocPanel
            AdHocInput = $adHocInputBox
            AdHocPlaceholder = $adHocPlaceholder
            AdHocFollowUpToggle = $adHocFollowUpToggle
            AdHocNotionToggle = $adHocNotionToggle
            AdHocNotionOnlyToggle = $adHocNotionOnlyToggle
            AdHocInstantBtn = $adHocInstantBtn
            AdHocSendBtn = $adHocSendBtn
            NotionQuickPills = $notionQuickPills
            NotionPinnedPills = $notionPinnedPills
            NotionAutoCompleteBar = $notionAutoCompleteBar
            NotionAutoCompleteList = $notionAutoCompleteList
            NotionAmbiguousBar = $notionAmbiguousBar
            NotionCandidatesPanel = $notionCandidatesPanel
            CommandPills = $commandPills
            NotionSourcesPanel = $notionSourcesPanel
        }
    }

    $applyActionShortcuts = {
        param($ActionShortcuts = $null)
        $pick = {
            param([string]$prop, [string]$fallback)
            if ($null -eq $ActionShortcuts) { return $fallback }
            $p = $ActionShortcuts.PSObject.Properties[$prop]
            if ($null -eq $p -or $null -eq $p.Value) { return $fallback }
            return ([string]$p.Value).Trim()
        }
        $scAdHoc = & $pick 'adhocFocus' 'Ctrl+Alt+Q'
        $scCopy = & $pick 'copyAnswer' 'Ctrl+Alt+K'
        $scRefresh = & $pick 'refreshCapture' 'Ctrl+Alt+R'
        $scPin = & $pick 'togglePin' 'Ctrl+Alt+P'
        $scFull = & $pick 'openFull' 'Ctrl+Alt+F'
        $ctx.AdHocShortcutLabel = $scAdHoc
        $adHocPlaceholder.Text = if ($ctx.FollowUpForAdHoc) {
            'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } elseif ($scAdHoc) {
            'Zapytaj' + [char]0x2026 + ' (' + $scAdHoc + ')'
        } else {
            'Zapytaj' + [char]0x2026
        }
        Set-FfWpfBtnIconText -Button $copyBtn -IconName 'copy' -Text 'Kopiuj' -IconHex '#FFFFFF' -IconSize 12
        $copyBtn.ToolTip = 'Kopiuj odpowied' + [char]0x017A + ' do schowka' + $(if ($scCopy) { ' (' + $scCopy + ')' } else { '' })
        Set-FfWpfBtnIconText -Button $freshBtn -IconName 'refresh' -Text 'Aktualizuj z AI' -IconHex '#C4B5FD' -IconSize 12
        $freshBtn.ToolTip = 'Od' + [char]0x015B + 'wie' + [char]0x017C + ': pobierz fragment z Fireflies i wykonaj polecenie AI' + $(if ($scRefresh) { ' (' + $scRefresh + ')' } else { '' })
        $pinBtn.ToolTip = 'Przypnij / odepnij kart' + [char]0x0119 + ' nad innymi oknami' + $(if ($scPin) { ' (' + $scPin + ')' } else { '' })
        $fullBtn.ToolTip = 'Pe' + [char]0x0142 + 'ny widok i lokalna edycja' + $(if ($scFull) { ' (' + $scFull + ')' } else { '' })
    }.GetNewClosure()
    & $applyActionShortcuts $null

    $win.Add_SourceInitialized({
        $helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
        $ctx.Handle = $helper.Handle
        [FfWpfPopupWin32]::ApplyNoActivateStyle($ctx.Handle)
    }.GetNewClosure())

    $timer = New-Object System.Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds([Math]::Max(3, $AutoHideSeconds))
    $ctx.Timer = $timer

    $restorePreviousForeground = {
        $prev = $ctx.PrevForegroundHandle
        $ctx.PrevForegroundHandle = [IntPtr]::Zero
        if ($prev -ne [IntPtr]::Zero -and $prev -ne $ctx.Handle -and [FfWpfPopupWin32]::IsWindow($prev)) {
            [void][FfWpfPopupWin32]::SetForegroundWindow($prev)
        }
    }.GetNewClosure()

    $endAdHocFocus = {
        $ctx.EditingAdHoc = $false
        $adHocInputBox.Focusable = $false
        if ($adHocInputBox.IsKeyboardFocusWithin) {
            [System.Windows.Input.Keyboard]::ClearFocus()
        }
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [FfWpfPopupWin32]::SetNoActivate($ctx.Handle, $true)
        }
        $adHocPanel.BorderBrush = New-FfWpfBrush '#3F3666'
        $adHocPanel.Background = New-FfWpfBrush '#1B182C'
    }.GetNewClosure()

    $activateAdHocFocus = {
        if ($ctx.IsBusy -or (-not $adHocInputBox.IsEnabled)) { return }
        $timer.Stop()
        if (-not $ctx.EditingAdHoc -and $ctx.Handle -ne [IntPtr]::Zero) {
            $fg = [FfWpfPopupWin32]::GetForegroundWindow()
            if ($fg -ne [IntPtr]::Zero -and $fg -ne $ctx.Handle) {
                $ctx.PrevForegroundHandle = $fg
            }
        }
        $ctx.EditingAdHoc = $true
        $adHocInputBox.Focusable = $true
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [FfWpfPopupWin32]::SetNoActivate($ctx.Handle, $false)
            [void][FfWpfPopupWin32]::SetForegroundWindow($ctx.Handle)
        }
        $win.Topmost = $true
        try { [void]$win.Activate() } catch {}
        [void]$adHocInputBox.Focus()
        [void][System.Windows.Input.Keyboard]::Focus($adHocInputBox)
        $adHocInputBox.CaretIndex = $adHocInputBox.Text.Length
    }.GetNewClosure()

    $canPresentPrivateCard = {
        if ($env:FF_PRIVATE_DISPLAY -ne '1') { return $true }
        try {
            $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($win)).EnsureHandle()
            if ([FfDwmChromeWin32]::TryExclude($hwnd)) { return $true }
        } catch {}
        $win.Hide()
        return $false
    }.GetNewClosure()
    $presentCardAdHocFocus = {
        if (!(& $canPresentPrivateCard)) { return }
        & $setReading $false
        if ($ctx.IsBusy) { return }
        $adHocInputBox.IsEnabled = $true
        $adHocSendBtn.IsEnabled = $true
        $adHocPanel.Opacity = 1.0
        if (-not $ctx.Initialized) {
            $win.Show()
            $ctx.Initialized = $true
        }
        if ([string]::IsNullOrWhiteSpace($ctx.PlainText) -and $bodyPanel.Children.Count -eq 0) {
            $titleText.Text = 'W' + [char]0x0142 + 'asne pytanie'
            $hintBody = 'Wpisz pytanie poni' + [char]0x017C + 'ej i zatwierd' + [char]0x017A + ' Enterem ' + [char]0x2014 + ' asystent pobierze aktualny fragment i odpowie.'
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $hintBody
        }
        if ($ctx.Handle -ne [IntPtr]::Zero -and -not [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_SHOWNA)
        } elseif (-not $win.IsVisible) {
            $win.Show()
        }
        & $activateAdHocFocus
    }.GetNewClosure()

    $dismissImpl = {
        & $endAdHocFocus
        $timer.Stop()
        if ($ctx.Handle -ne [IntPtr]::Zero) {
            [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_HIDE)
        } elseif ($win.IsVisible) {
            $win.Hide()
        }
    }.GetNewClosure()

    $restartTimer = {
        $timer.Stop()
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy -and -not $ctx.EditingAdHoc -and $ctx.AutoHideSeconds -gt 0) {
            $timer.Interval = [TimeSpan]::FromSeconds($ctx.AutoHideSeconds)
            $timer.Start()
        }
    }.GetNewClosure()

    $timer.Add_Tick({
        if (-not $ctx.Pinned -and -not $ctx.Hovered -and -not $ctx.IsBusy -and -not $ctx.EditingAdHoc) {
            & $dismissImpl
        } else {
            $timer.Stop()
        }
    }.GetNewClosure())

    $cardRoot.Add_MouseEnter({
        $ctx.Hovered = $true
        $timer.Stop()
    }.GetNewClosure())

    $cardRoot.Add_MouseLeave({
        $ctx.Hovered = $false
        if ($ctx.Handle -ne [IntPtr]::Zero -and [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            & $restartTimer
        }
    }.GetNewClosure())

    $headerDrag.Add_MouseLeftButtonDown({
        if ($_.LeftButton -eq [System.Windows.Input.MouseButtonState]::Pressed) {
            try { $win.DragMove() } catch {}
            Save-FfWpfPosition -Left $win.Left -Top $win.Top -Desktop:$ctx.Desktop -Width $win.Width
        }
    }.GetNewClosure())

    $showCopyStatus = {
        param([bool]$Success = $true)
        $copiedBadgeText.Text = if ($Success) { $txtCopied } else { "B" + [char]0x0142 + [char]0x0105 + "d kopiowania" }
        $copiedBadgeText.Foreground = if ($Success) { [Windows.Media.Brushes]::LightGreen } else { [Windows.Media.Brushes]::Salmon }
        $copiedBadge.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure()
    $copyCurrent = {
        if (!$copyBtn.IsEnabled -or !$OnCopy -or $ctx.IsBusy) { return }
        try { $success = (& $OnCopy) -eq $true } catch { $success = $false }
        & $showCopyStatus ([bool]$success)
    }.GetNewClosure()

    $win.Add_PreviewKeyDown({
        if ($_.Key -eq [System.Windows.Input.Key]::Escape) {
            if ($ctx.EditingAdHoc) {
                $wasIdlePrompt = (-not $copyBtn.IsEnabled -and [string]::IsNullOrEmpty($ctx.PlainText) -and [string]::IsNullOrEmpty($adHocInputBox.Text))
                & $endAdHocFocus
                if ($wasIdlePrompt) { & $dismissImpl }
                & $restorePreviousForeground
                $_.Handled = $true
                return
            }
            & $dismissImpl
            if ($OnClose) { & $OnClose }
            $_.Handled = $true
            return
        }
        if ([System.Windows.Input.Keyboard]::Modifiers -eq ([System.Windows.Input.ModifierKeys]::Control -bor [System.Windows.Input.ModifierKeys]::Alt)) {
            if ($_.Key -eq [System.Windows.Input.Key]::Q -and $adHocPanel.Visibility -eq [System.Windows.Visibility]::Visible) {
                & $presentCardAdHocFocus
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::K -and $copyBtn.IsEnabled -and $OnCopy) {
                & $copyCurrent
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::R -and -not $ctx.IsBusy -and $freshBtn.IsEnabled -and $OnFreshCapture) {
                & $endAdHocFocus
                & $OnFreshCapture
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::P) {
                & $togglePin
                $_.Handled = $true
            } elseif ($_.Key -eq [System.Windows.Input.Key]::F -and $fullBtn.IsEnabled -and $OnFullResult) {
                & $OnFullResult
                $_.Handled = $true
            }
        }
    }.GetNewClosure())

    $pillActiveBg = New-FfWpfBrush '#4C388C'
    $pillActiveBorder = New-FfWpfBrush '#9F7AEA'
    $pillActiveFg = [System.Windows.Media.Brushes]::White
    $pillStyle = $win.FindResource('FfPillBtn')
    $notionRefStyle = $win.FindResource('FfNotionRefBtn')

    $setPillActiveVisual = {
        param($pillBtn, [bool]$active)
        if ($null -eq $pillBtn) { return }
        if ($active) {
            $pillBtn.Background = $pillActiveBg
            $pillBtn.BorderBrush = $pillActiveBorder
            $pillBtn.Foreground = $pillActiveFg
        } else {
            $pillBtn.ClearValue([System.Windows.Controls.Control]::BackgroundProperty)
            $pillBtn.ClearValue([System.Windows.Controls.Control]::BorderBrushProperty)
            $pillBtn.ClearValue([System.Windows.Controls.Control]::ForegroundProperty)
        }
    }.GetNewClosure()

    $syncAdHocPlaceholder = {
        $scA = [string]$ctx.AdHocShortcutLabel
        $adHocPlaceholder.Text = if ($ctx.FollowUpForAdHoc) {
            'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' ' + [char]0x2014 + ' Enter wysy' + [char]0x0142 + 'a' + [char]0x2026
        } elseif ($ctx.NotionOnlyForAdHoc) {
            'Zapytaj tylko Notion (bez Fireflies)' + [char]0x2026
        } elseif ($ctx.UseNotionForAdHoc) {
            'Zapytaj spotkanie + Notion' + [char]0x2026
        } elseif ($scA) {
            'Zapytaj' + [char]0x2026 + ' (' + $scA + ')'
        } else {
            'Zapytaj' + [char]0x2026
        }
    }.GetNewClosure()

    $syncAdHocNotionUi = {
        & $setPillActiveVisual $adHocNotionToggle ([bool]$ctx.UseNotionForAdHoc)
        & $setPillActiveVisual $adHocNotionOnlyToggle ([bool]$ctx.NotionOnlyForAdHoc)
        & $setPillActiveVisual $adHocFollowUpToggle ([bool]$ctx.FollowUpForAdHoc)
        $showQuick = ([bool]$ctx.UseNotionForAdHoc -or [bool]$ctx.NotionOnlyForAdHoc)
        if ($null -ne $notionQuickPills) {
            $notionQuickPills.Visibility = if ($showQuick) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
        if ($null -ne $notionPinnedPills) {
            $notionPinnedPills.Visibility = if ($showQuick -and $notionPinnedPills.Children.Count -gt 0) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
        if ($null -ne $adHocInstantBtn) {
            $adHocInstantBtn.Visibility = if ($showQuick -and $null -ne $OnInstantLookup) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        }
        & $syncAdHocPlaceholder
    }.GetNewClosure()
    if ($null -ne $notionQuickPills) {
        $quickPillSpecs = @(
            @{ Label = 'Ostatnie spotkanie'; Query = ('Co ustalono na ostatnim spotkaniu z klientem?') },
            @{ Label = 'Otwarte zadania'; Query = ('Jakie s' + [char]0x0105 + ' otwarte zadania i ustalenia dla klienta?') },
            @{ Label = 'Ceny i terminy'; Query = ('Jakie ceny, stawki i terminy zosta' + [char]0x0142 + 'y ustalone z klientem?') },
            @{ Label = 'Ryzyka i blokery'; Query = ('Jakie ryzyka i blokery pojawi' + [char]0x0142 + 'y si' + [char]0x0119 + ' w notatkach klienta?') }
        )
        foreach ($qSpec in $quickPillSpecs) {
            $qb = New-Object System.Windows.Controls.Button
            $qb.Style = $pillStyle
            $qb.Content = [string]$qSpec.Label
            $qb.ToolTip = [string]$qSpec.Query
            $qb.Tag = [string]$qSpec.Query
            $qb.Focusable = $false
            $qb.IsTabStop = $false
            $qb.Margin = New-Object System.Windows.Thickness(0, 0, 5, 4)
            $qb.Padding = New-Object System.Windows.Thickness(8, 3, 8, 3)
            $qb.Add_Click({
                param($sender, $e)
                $null = $e
                if ($ctx.IsBusy) { return }
                $qText = [string]$sender.Tag
                if (-not $qText) { return }
                $ctx.LastSubmittedAdHoc = $qText
                & $endAdHocFocus
                & $restorePreviousForeground
                if ($OnSubmitAdHoc) { & $OnSubmitAdHoc $qText $true $false ([bool]$ctx.NotionOnlyForAdHoc) }
            }.GetNewClosure())
            [void]$notionQuickPills.Children.Add($qb)
        }
    }
    & $syncAdHocNotionUi

    $setCardSource = {
        param([string]$TextValue = '')
        if ($sourceText.Text -cne $TextValue) { $sourceText.Text = $TextValue }
        if ([string]$sourceText.ToolTip -cne $TextValue) { $sourceText.ToolTip = $TextValue }
        $vis = if ([string]::IsNullOrWhiteSpace($TextValue)) { [System.Windows.Visibility]::Collapsed } else { [System.Windows.Visibility]::Visible }
        if ($sourceText.Visibility -ne $vis) { $sourceText.Visibility = $vis }
    }.GetNewClosure()

    $setBoundaryPromptImpl = {
        param([string]$BoundaryId = '')
        $ctx.PendingBoundaryId = ([string]$BoundaryId).Trim()
        if ($null -eq $boundaryDecisionBar) { return }
        if ([string]::IsNullOrWhiteSpace($ctx.PendingBoundaryId)) {
            if ($null -ne $boundaryDecisionLabel) { $boundaryDecisionLabel.Text = '' }
            $boundaryDecisionBar.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        if ($null -ne $boundaryDecisionLabel) {
            $boundaryDecisionLabel.Text = ('Granica spotkania ' + [char]0x2014 + ' potwierd' + [char]0x017A + ', jak kontynuowa' + [char]0x0107 + ':')
        }
        $boundaryDecisionBar.Visibility = [System.Windows.Visibility]::Visible
        $timer.Stop()
    }.GetNewClosure()

    $dispatchBoundaryChoice = {
        param([string]$Answer)
        $bid = [string]$ctx.PendingBoundaryId
        & $setBoundaryPromptImpl ''
        if ($bid -and $OnBoundaryDecision) {
            & $OnBoundaryDecision $bid $Answer
        }
    }.GetNewClosure()

    if ($null -ne $boundaryContinueBtn) {
        $boundaryContinueBtn.Add_Click({ & $dispatchBoundaryChoice 'continue' }.GetNewClosure())
    }
    if ($null -ne $boundaryNewBtn) {
        $boundaryNewBtn.Add_Click({ & $dispatchBoundaryChoice 'new' }.GetNewClosure())
    }
    if ($null -ne $boundaryCancelBtn) {
        $boundaryCancelBtn.Add_Click({ & $dispatchBoundaryChoice 'cancel' }.GetNewClosure())
    }

    $setNotionCandidatesImpl = {
        param([object[]]$Candidates = @())
        if ($null -eq $notionAmbiguousBar -or $null -eq $notionCandidatesPanel) { return }
        $notionCandidatesPanel.Children.Clear()
        $cleanList = @($Candidates | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        if ($cleanList.Count -eq 0) {
            $notionAmbiguousBar.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        if ($null -ne $notionAmbiguousLabel) {
            $notionAmbiguousLabel.Text = ('Wykryto kilku pasuj' + [char]0x0105 + 'cych klient' + [char]0x00F3 + 'w Notion ' + [char]0x2014 + ' wybierz, aby ponowi' + [char]0x0107 + ':')
        }
        $candCb = $OnSelectAmbiguousClient
        $candIdx = 0
        foreach ($cand in $cleanList) {
            if ($candIdx -ge 8) { break }
            $cb = New-Object System.Windows.Controls.Button
            $cb.Style = $pillStyle
            $cb.Content = $cand
            $cb.Tag = @{ candidate = $cand; bar = $notionAmbiguousBar; panel = $notionCandidatesPanel; cb = $OnSelectAmbiguousClient }
            $cb.Focusable = $false
            $cb.IsTabStop = $false
            $cb.Margin = New-Object System.Windows.Thickness(0, 0, 6, 4)
            $cb.Add_Click({
                param($sender, $e)
                $null = $e
                $meta = $sender.Tag
                if ($null -ne $meta.bar) { $meta.bar.Visibility = [System.Windows.Visibility]::Collapsed }
                if ($null -ne $meta.panel) { $meta.panel.Children.Clear() }
                if ($meta.cb -and $meta.candidate) { & $meta.cb ([string]$meta.candidate) }
            }.GetNewClosure())
            [void]$notionCandidatesPanel.Children.Add($cb)
            $candIdx++
        }
        $notionAmbiguousBar.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure()

    $submitAdHocPrompt = {
        if ($ctx.IsBusy) { return }
        $cleaned = [regex]::Replace([string]$adHocInputBox.Text, '[\x00-\x1F\x7F\s]+', ' ').Trim()
        if ($cleaned.Length -gt 2000) {
            $cleaned = $cleaned.Substring(0, 2000).Trim()
        }
        if (-not $cleaned) {
            & $activateAdHocFocus
            return
        }
        $ctx.LastSubmittedAdHoc = $cleaned
        $adHocInputBox.Text = ''
        & $endAdHocFocus
        & $restorePreviousForeground
        if ($OnSubmitAdHoc) { & $OnSubmitAdHoc $cleaned ([bool]$ctx.UseNotionForAdHoc) ([bool]$ctx.FollowUpForAdHoc) ([bool]$ctx.NotionOnlyForAdHoc) }
    }.GetNewClosure()

    $hideAutoComplete = {
        if ($null -ne $notionAutoCompleteBar) { $notionAutoCompleteBar.Visibility = [System.Windows.Visibility]::Collapsed }
        if ($null -ne $notionAutoCompleteList) { $notionAutoCompleteList.Items.Clear() }
    }.GetNewClosure()

    $acceptAutoCompleteSelection = {
        if ($null -eq $notionAutoCompleteList -or $notionAutoCompleteList.SelectedIndex -lt 0) { return $false }
        $selItem = $notionAutoCompleteList.SelectedItem
        if ($null -eq $selItem -or $null -eq $selItem.Tag) { return $false }
        $docTitle = [string]$selItem.Tag
        if (-not $docTitle) { return $false }
        $cur = [string]$adHocInputBox.Text
        $replacement = '@"' + $docTitle + '" '
        if ($cur -match '(^|\s)@[^\s@"]{0,40}$') {
            $adHocInputBox.Text = [regex]::Replace($cur, '(^|\s)@[^\s@"]{0,40}$', ('$1' + $replacement))
        } else {
            $adHocInputBox.Text = ($cur.TrimEnd() + ' ' + $replacement).TrimStart()
        }
        $adHocInputBox.CaretIndex = $adHocInputBox.Text.Length
        & $hideAutoComplete
        return $true
    }.GetNewClosure()

    $setNotionTitleSuggestionsImpl = {
        param([object[]]$Items = @())
        if ($null -eq $notionAutoCompleteBar -or $null -eq $notionAutoCompleteList) { return }
        $notionAutoCompleteList.Items.Clear()
        $cleanItems = @($Items | Where-Object { $null -ne $_ -and -not [string]::IsNullOrWhiteSpace([string]$_.title) } | Select-Object -First 8)
        if ($cleanItems.Count -eq 0) {
            $notionAutoCompleteBar.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        foreach ($it in $cleanItems) {
            $li = New-Object System.Windows.Controls.ListBoxItem
            $t = [string]$it.title
            $meta = @()
            if ($null -ne $it.PSObject.Properties['pinned'] -and $it.pinned -eq $true) { $meta += '[*]' }
            if ($null -ne $it.PSObject.Properties['meetingDate'] -and $it.meetingDate) { $meta += [string]$it.meetingDate }
            if ($null -ne $it.PSObject.Properties['sourceRole'] -and [string]$it.sourceRole -eq 'knowledge_base') { $meta += 'Baza wiedzy' }
            elseif ($null -ne $it.PSObject.Properties['client'] -and $it.client) { $meta += [string]$it.client }
            $li.Content = if ($meta.Count -gt 0) { $t + '  (' + ($meta -join ' | ') + ')' } else { $t }
            $li.Tag = $t
            $li.Padding = New-Object System.Windows.Thickness(6, 3, 6, 3)
            [void]$notionAutoCompleteList.Items.Add($li)
        }
        $notionAutoCompleteList.SelectedIndex = 0
        $notionAutoCompleteBar.Visibility = [System.Windows.Visibility]::Visible
    }.GetNewClosure()

    $setNotionPinnedDocsImpl = {
        param([string[]]$Docs = @())
        if ($null -eq $notionPinnedPills) { return }
        $notionPinnedPills.Children.Clear()
        $cleanDocs = @($Docs | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ } | Select-Object -First 6)
        foreach ($dTitle in $cleanDocs) {
            $pb = New-Object System.Windows.Controls.Button
            $pb.Style = $pillStyle
            $short = if ($dTitle.Length -gt 22) { $dTitle.Substring(0, 21) + [char]0x2026 } else { $dTitle }
            $pb.Content = ('@' + $short)
            $pb.ToolTip = ('Wstaw dokument: ' + $dTitle)
            $pb.Tag = @{ Title = $dTitle; Ctx = $ctx; SyncUi = $syncAdHocNotionUi; Input = $adHocInputBox; Focus = $activateAdHocFocus }
            $pb.Focusable = $false
            $pb.IsTabStop = $false
            $pb.Margin = New-Object System.Windows.Thickness(0, 0, 5, 4)
            $pb.Padding = New-Object System.Windows.Thickness(7, 2.5, 7, 2.5)
            $pb.Add_Click({
                param($sender, $e)
                $null = $e
                $meta = $sender.Tag
                if ($null -eq $meta -or -not $meta.Title) { return }
                $meta.Ctx.UseNotionForAdHoc = $true
                $meta.Ctx.NotionOnlyForAdHoc = $true
                & $meta.SyncUi
                $meta.Input.Text = ('@"' + [string]$meta.Title + '" ')
                & $meta.Focus
                $meta.Input.CaretIndex = $meta.Input.Text.Length
            }.GetNewClosure())
            [void]$notionPinnedPills.Children.Add($pb)
        }
        & $syncAdHocNotionUi
    }.GetNewClosure()

    if ($null -ne $notionAutoCompleteList) {
        $notionAutoCompleteList.Add_PreviewMouseLeftButtonUp({
            [void](& $acceptAutoCompleteSelection)
        }.GetNewClosure())
    }

    $submitInstantLookup = {
        if ($ctx.IsBusy -or $null -eq $OnInstantLookup) { return }
        $cleaned = [regex]::Replace([string]$adHocInputBox.Text, '[\x00-\x1F\x7F\s]+', ' ').Trim()
        if (-not $cleaned) {
            & $activateAdHocFocus
            return
        }
        & $hideAutoComplete
        $ctx.LastSubmittedAdHoc = $cleaned
        & $endAdHocFocus
        & $restorePreviousForeground
        & $OnInstantLookup $cleaned
    }.GetNewClosure()

    if ($null -ne $adHocInstantBtn) {
        $adHocInstantBtn.Add_Click({ & $submitInstantLookup }.GetNewClosure())
    }

    $adHocPanel.Add_PreviewMouseLeftButtonDown({
        param($sender, $e)
        $null = $sender
        $null = $e
        if ($adHocSendBtn.IsMouseOver -or ($null -ne $adHocInstantBtn -and $adHocInstantBtn.IsMouseOver) -or ($null -ne $adHocNotionToggle -and $adHocNotionToggle.IsMouseOver) -or ($null -ne $adHocNotionOnlyToggle -and $adHocNotionOnlyToggle.IsMouseOver) -or ($null -ne $adHocFollowUpToggle -and $adHocFollowUpToggle.IsMouseOver)) { return }
        if (-not $adHocInputBox.IsKeyboardFocusWithin) {
            & $activateAdHocFocus
        }
    }.GetNewClosure())

    if ($null -ne $adHocFollowUpToggle) {
        $adHocFollowUpToggle.Add_Click({
            if (-not $ctx.FollowUpAvailable) { return }
            $ctx.FollowUpForAdHoc = -not [bool]$ctx.FollowUpForAdHoc
            if ($ctx.FollowUpForAdHoc) { $ctx.NotionOnlyForAdHoc = $false }
            & $syncAdHocNotionUi
        }.GetNewClosure())
    }

    if ($null -ne $adHocNotionToggle) {
        $adHocNotionToggle.Add_Click({
            $ctx.UseNotionForAdHoc = -not [bool]$ctx.UseNotionForAdHoc
            if (-not $ctx.UseNotionForAdHoc) { $ctx.NotionOnlyForAdHoc = $false }
            & $syncAdHocNotionUi
        }.GetNewClosure())
    }

    if ($null -ne $adHocNotionOnlyToggle) {
        $adHocNotionOnlyToggle.Add_Click({
            $ctx.NotionOnlyForAdHoc = -not [bool]$ctx.NotionOnlyForAdHoc
            if ($ctx.NotionOnlyForAdHoc) {
                $ctx.UseNotionForAdHoc = $true
                $ctx.FollowUpForAdHoc = $false
            }
            & $syncAdHocNotionUi
        }.GetNewClosure())
    }

    $adHocInputBox.Add_GotKeyboardFocus({
        $adHocPanel.BorderBrush = New-FfWpfBrush '#9B7BFF'
        $adHocPanel.Background = New-FfWpfBrush '#231E3A'
    }.GetNewClosure())

    $adHocInputBox.Add_LostKeyboardFocus({
        & $endAdHocFocus
        if ($ctx.Handle -ne [IntPtr]::Zero -and [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)) {
            & $restartTimer
        }
    }.GetNewClosure())

    $adHocInputBox.Add_TextChanged({
        $adHocPlaceholder.Visibility = if ([string]::IsNullOrEmpty($adHocInputBox.Text)) {
            [System.Windows.Visibility]::Visible
        } else {
            [System.Windows.Visibility]::Collapsed
        }
        if ($null -ne $OnRequestTitles) {
            $rawT = [string]$adHocInputBox.Text
            if ($rawT -match '(?:^|\s)@([^\s@"]{0,40})$') {
                $prefix = [string]$Matches[1]
                & $OnRequestTitles $prefix
            } else {
                & $hideAutoComplete
            }
        }
    }.GetNewClosure())

    $adHocInputBox.Add_PreviewKeyDown({
        $acOpen = ($null -ne $notionAutoCompleteBar -and $notionAutoCompleteBar.Visibility -eq [System.Windows.Visibility]::Visible -and $notionAutoCompleteList.Items.Count -gt 0)
        if ($acOpen) {
            if ($_.Key -eq [System.Windows.Input.Key]::Down) {
                $notionAutoCompleteList.SelectedIndex = [Math]::Min($notionAutoCompleteList.Items.Count - 1, $notionAutoCompleteList.SelectedIndex + 1)
                $_.Handled = $true
                return
            } elseif ($_.Key -eq [System.Windows.Input.Key]::Up) {
                $notionAutoCompleteList.SelectedIndex = [Math]::Max(0, $notionAutoCompleteList.SelectedIndex - 1)
                $_.Handled = $true
                return
            } elseif ($_.Key -eq [System.Windows.Input.Key]::Tab -or $_.Key -eq [System.Windows.Input.Key]::Return) {
                if (& $acceptAutoCompleteSelection) {
                    $_.Handled = $true
                    return
                }
            } elseif ($_.Key -eq [System.Windows.Input.Key]::Escape) {
                & $hideAutoComplete
                $_.Handled = $true
                return
            }
        }
        if ($_.Key -eq [System.Windows.Input.Key]::Return) {
            $_.Handled = $true
            if (([System.Windows.Input.Keyboard]::Modifiers -band [System.Windows.Input.ModifierKeys]::Shift) -ne 0 -and $null -ne $OnInstantLookup) {
                & $submitInstantLookup
            } else {
                & $submitAdHocPrompt
            }
        } elseif ($_.Key -eq [System.Windows.Input.Key]::Up -and [string]::IsNullOrEmpty($adHocInputBox.Text) -and -not [string]::IsNullOrEmpty($ctx.LastSubmittedAdHoc)) {
            $adHocInputBox.Text = $ctx.LastSubmittedAdHoc
            $adHocInputBox.CaretIndex = $adHocInputBox.Text.Length
            $_.Handled = $true
        }
    }.GetNewClosure())

    $adHocSendBtn.Add_Click({
        & $submitAdHocPrompt
    }.GetNewClosure())

    $win.Add_Closing({
        if (-not $ctx.Closing) {
            $_.Cancel = $true
            & $dismissImpl
        }
    }.GetNewClosure())

    $copyBtn.Add_Click({ & $copyCurrent }.GetNewClosure())

    $fullBtn.Add_Click({
        if ($OnFullResult) { & $OnFullResult }
    }.GetNewClosure())

    if ($null -ne $quickSaveNotionBtn) {
        $quickSaveNotionBtn.Add_Click({
            if ($OnQuickSaveNotion -and -not $ctx.IsBusy) {
                & $OnQuickSaveNotion ([string]$titleText.Text) ([string]$ctx.PlainText)
            }
        }.GetNewClosure())
    }

    $autoControls = $win.FindName('AutoControls')
    $autoPauseBtn = $win.FindName('AutoPauseBtn')
    $autoStopBtn = $win.FindName('AutoStopBtn')
    if ($null -ne $autoPauseBtn) {
        $autoPauseBtn.Add_Click({
            if ($OnAutoAction) {
                $act = if ($autoPauseBtn.Tag -eq 'paused') { 'resume' } else { 'pause' }
                & $OnAutoAction $act
            }
        }.GetNewClosure())
    }
    if ($null -ne $autoStopBtn) {
        $autoStopBtn.Add_Click({
            if ($OnAutoAction) { & $OnAutoAction 'stop' }
        }.GetNewClosure())
    }

    $errorActionBtn.Add_Click({
        if ($OnErrorAction -and $ctx.ErrorActionId) { & $OnErrorAction ([string]$ctx.ErrorActionId) }
    }.GetNewClosure())

    $togglePin = {
        $ctx.Pinned = -not $ctx.Pinned
        $win.Topmost = $true
        $pinHex = if ($ctx.Pinned) { '#C4B5FD' } else { '#B5AECB' }
        Set-FfWpfBtnIconText -Button $pinBtn -IconName 'pin' -Text $(if ($ctx.Pinned) { $txtUnpin } else { $txtPin }) -IconHex $pinHex -IconSize 11.5
        $pinBtn.Foreground = New-FfWpfBrush $pinHex
        if ($ctx.Pinned) { $timer.Stop() } else { & $restartTimer }
    }.GetNewClosure()

    $pinBtn.Add_Click($togglePin)

    $sheet = $win.FindName('HistorySheet')
    $rows = $win.FindName('HistoryRows')
    $historyListBtn = $win.FindName('HistoryListBtn')
    $historyListBtn.Add_Click({
        if ($ctx.IsBusy -or !$rows.Children.Count) { return }
        $sheet.Visibility = if ($sheet.Visibility -eq 'Visible') { 'Collapsed' } else { 'Visible' }
        if ($sheet.Visibility -eq 'Visible') { $sheet.ScrollToTop() }
    }.GetNewClosure())
    $syncHistNavUi = {
        $sheet.Visibility = 'Collapsed'
        $historyListBtn.IsEnabled = !$ctx.IsBusy
        if ($null -eq $historyNavPanel) { return }
        if ($ctx.HistoryTotal -le 1) {
            $historyNavPanel.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        $historyNavPanel.Visibility = [System.Windows.Visibility]::Visible
        $histPrevBtn.ToolTip = 'Poprzednia odpowied' + [char]0x017A
        $histNextBtn.ToolTip = 'Nast' + [char]0x0119 + 'pna odpowied' + [char]0x017A
        $histCounterText.Text = ([string]$ctx.HistoryCurrent + '/' + [string]$ctx.HistoryTotal)
        $histPrevBtn.IsEnabled = (-not $ctx.IsBusy) -and ($ctx.HistoryCurrent -gt 1)
        $histNextBtn.IsEnabled = (-not $ctx.IsBusy) -and ($ctx.HistoryCurrent -lt $ctx.HistoryTotal)
        $histPrevBtn.Opacity = if ($histPrevBtn.IsEnabled) { 1.0 } else { 0.35 }
        $histNextBtn.Opacity = if ($histNextBtn.IsEnabled) { 1.0 } else { 0.35 }
    }.GetNewClosure()

    if ($null -ne $histPrevBtn) {
        $histPrevBtn.Add_Click({
            if (-not $ctx.IsBusy -and $OnHistoryStep) { & $OnHistoryStep -1 }
        }.GetNewClosure())
    }
    if ($null -ne $histNextBtn) {
        $histNextBtn.Add_Click({
            if (-not $ctx.IsBusy -and $OnHistoryStep) { & $OnHistoryStep 1 }
        }.GetNewClosure())
    }

    $closeBtn.Add_Click({
        & $dismissImpl
        if ($OnClose) { & $OnClose }
    }.GetNewClosure())

    $pillClickHandler = {
        param($sender, $e)
        $null = $e
        if ($ctx.OnSwitchCommand) { & $ctx.OnSwitchCommand ([string]$sender.Tag) }
    }.GetNewClosure()

    $rebuildPills = {
        param([object[]]$Items, [string]$ActiveId, [bool]$AllowClick)
        if ($null -eq $Items -or $Items.Count -lt 2) {
            $commandPills.Children.Clear()
            $ctx.PillButtons = @()
            $ctx.PillSignature = ''
            $ctx.LastPillActiveId = ''
            $ctx.LastPillAllowClick = $null
            $commandPills.Visibility = [System.Windows.Visibility]::Collapsed
            return
        }
        $entries = [Collections.Generic.List[object]]::new()
        $sigParts = [Collections.Generic.List[string]]::new()
        $shown = 0
        foreach ($item in $Items) {
            if ($shown -ge 6) { break }
            $cid = [string]$item.Id
            $label = [string]$item.Name
            if ($label.Length -gt 24) { $label = $label.Substring(0, 23) + [char]0x2026 }
            [void]$entries.Add(@{ Id = $cid; Label = $label })
            [void]$sigParts.Add($cid + '=' + $label)
            $shown++
        }
        $sig = ($sigParts -join "`n")
        $rebuilt = $false
        if ($ctx.PillSignature -cne $sig -or $ctx.PillButtons.Count -ne $entries.Count) {
            $commandPills.Children.Clear()
            $btns = [Collections.Generic.List[object]]::new()
            foreach ($entry in $entries) {
                $b = New-Object System.Windows.Controls.Button
                $b.Style = $pillStyle
                $b.Content = $entry.Label
                $b.Tag = $entry.Id
                $b.Add_Click($pillClickHandler)
                [void]$commandPills.Children.Add($b)
                [void]$btns.Add($b)
            }
            $ctx.PillButtons = @($btns)
            $ctx.PillSignature = $sig
            $ctx.LastPillActiveId = ''
            $ctx.LastPillAllowClick = $null
            $rebuilt = $true
        }
        if ($rebuilt -or $ctx.LastPillAllowClick -ne $AllowClick) {
            foreach ($b in $ctx.PillButtons) { $b.IsEnabled = $AllowClick }
            $ctx.LastPillAllowClick = $AllowClick
        }
        if ($rebuilt -or $ctx.LastPillActiveId -cne $ActiveId) {
            foreach ($b in $ctx.PillButtons) {
                if ([string]$b.Tag -ceq $ActiveId) {
                    $b.Background = $pillActiveBg
                    $b.BorderBrush = $pillActiveBorder
                    $b.Foreground = $pillActiveFg
                } else {
                    $b.ClearValue([System.Windows.Controls.Control]::BackgroundProperty)
                    $b.ClearValue([System.Windows.Controls.Control]::BorderBrushProperty)
                    $b.ClearValue([System.Windows.Controls.Control]::ForegroundProperty)
                }
            }
            $ctx.LastPillActiveId = $ActiveId
        }
        if ($commandPills.Visibility -ne [System.Windows.Visibility]::Visible) {
            $commandPills.Visibility = [System.Windows.Visibility]::Visible
        }
    }.GetNewClosure()

    $api = [pscustomobject]@{
        Context = $ctx
        Window = $win
        Prepare = {
            if (-not $ctx.Initialized) {
                $win.Opacity = 0
                $win.Show()
                $ctx.Initialized = $true
                & $dismissImpl
                $win.Opacity = 1
            }
        }.GetNewClosure()
        Present = {
            if (!(& $canPresentPrivateCard)) { return }
            $wasShown = $ctx.Initialized -and $ctx.Handle -ne [IntPtr]::Zero -and [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)
            if (-not $ctx.Initialized) {
                $win.Show()
                $ctx.Initialized = $true
            }
            if (-not $wasShown) { Invoke-FfWpfAppear -Element $cardRoot -Ms 200 -Offset 8 }
            if ($win.Visibility -ne [System.Windows.Visibility]::Visible) {
                $win.Visibility = [System.Windows.Visibility]::Visible
            }
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                [void][FfWpfPopupWin32]::ShowWindow($ctx.Handle, [FfWpfPopupWin32]::SW_SHOWNA)
            } else {
                $win.Show()
            }
            & $restartTimer
        }.GetNewClosure()
        Dismiss = $dismissImpl
        Invalidate = {
            param(
                [string]$ReasonText = '',
                [bool]$DismissImmediately = $true
            )
            if ([string]::IsNullOrWhiteSpace($ReasonText)) {
                $ReasonText = 'Transkrypcja zmieni' + [char]0x0142 + 'a si' + [char]0x0119 + ' - poprzednia podpowied' + [char]0x017A + ' zosta' + [char]0x0142 + 'a wycofana.'
            }
            $ctx.IsBusy = $false
            $rows.Children.Clear()
            $sheet.Visibility = 'Collapsed'
            $ctx.PlainText = ''
            $ctx.Pinned = $false
            $ctx.Invalidated = $true
            Set-FfWpfBtnIconText -Button $pinBtn -IconName 'pin' -Text $txtPin -IconHex '#B5AECB' -IconSize 11.5
            $pinBtn.Foreground = New-FfWpfBrush '#B5AECB'
            $copyBtn.IsEnabled = $false
            $fullBtn.IsEnabled = $false
            $copiedBadge.Visibility = [System.Windows.Visibility]::Collapsed
            if ($null -ne $adHocFollowUpToggle) {
                $ctx.FollowUpAvailable = $false
                $ctx.FollowUpForAdHoc = $false
                $adHocFollowUpToggle.IsEnabled = $false
                $adHocFollowUpToggle.Visibility = [System.Windows.Visibility]::Collapsed
            }
            $notionSourcesPanel.Children.Clear()
            & $setBoundaryPromptImpl ''
            $titleText.Text = 'FF Assistant'
            & $setCardSource ''
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $ReasonText
            $timer.Stop()
            if ($DismissImmediately) { & $dismissImpl }
        }.GetNewClosure()
        SetAutoPaused = {
            param([bool]$Paused)
            if ($null -ne $autoPauseBtn) {
                $autoPauseBtn.Tag = if ($Paused) { 'paused' } else { 'active' }
                $autoPauseBtn.Content = if ($Paused) { 'Wzn' + [char]0x00F3 + 'w' } else { 'Pauza' }
            }
        }.GetNewClosure()
        Close = {
            $ctx.Closing = $true
            $timer.Stop()
            try { $win.Close() } catch {}
        }.GetNewClosure()
        IsShown = {
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                return [FfWpfPopupWin32]::IsWindowVisible($ctx.Handle)
            }
            return [bool]$win.IsVisible
        }.GetNewClosure()
        IsEnabled = {
            if ($ctx.Handle -ne [IntPtr]::Zero) {
                return [FfWpfPopupWin32]::IsWindowEnabled($ctx.Handle)
            }
            return $true
        }.GetNewClosure()
        SetOrder = {
            param([string[]]$Order)
            $ctx.UserOrder = @($Order)
            if ($ctx.OriginalItems.Count) {
                $ctx.Commands = @(Get-FfOrderedTiles $ctx.OriginalItems $Order)
                & $rebuildPills $ctx.Commands $ctx.ActiveCommandId ([bool]$ctx.LastPillAllowClick)
            }
        }.GetNewClosure()
        SetCommands = {
            param([object[]]$Items, [string]$ActiveId = '', [bool]$AllowSwitch = $false)
            $ctx.OriginalItems = @($Items)
            $ctx.Commands = @(Get-FfOrderedTiles $Items $ctx.UserOrder)
            $ctx.ActiveCommandId = $ActiveId
            & $rebuildPills $ctx.Commands $ActiveId $AllowSwitch
        }.GetNewClosure()
        SetState = {
            param(
                [string]$Title = 'FF Assistant',
                [string]$Body = '',
                [string]$Source = '',
                [bool]$CanCopy = $false,
                [bool]$Copied = $false,
                [bool]$Busy = $false,
                [string]$ActiveCommandId = '',
                [bool]$AllowSwitch = $false,
                [bool]$CanFull = $false,
                [object[]]$NotionSources = @(),
                [object[]]$NotionConflicts = @(),
                [string]$ErrorActionId = '',
                [string]$ErrorActionLabel = ''
            )
            $preserveOffset = ($ctx.PlainText -ceq $Body -or ($ctx.IsBusy -and $bodyPanel.Children.Count -eq 1 -and $bodyPanel.Children[0].Tag -eq 'stream')) -and ($bodyScroll.ScrollableHeight - $bodyScroll.VerticalOffset -gt 3)
            $oldOffset = $bodyScroll.VerticalOffset
            $ctx.IsBusy = $Busy
            $ctx.Invalidated = $false
            if ($null -ne $autoControls) {
                $autoControls.Visibility = if ($Source -ceq 'Automatyczna sugestia' -and $OnAutoAction) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            }
            $ctx.PlainText = $Body
            $ctx.ErrorActionId = $ErrorActionId
            if ($Busy) { & $endAdHocFocus }
            $titleText.Text = $Title
            & $setCardSource $Source
            $freshBtn.IsEnabled = -not $Busy
            $previewBtn.IsEnabled = -not $Busy
            $range = $win.FindName('FullRange')
            $range.Visibility = if ($Desktop -and $OnFreshCapture -and $ActiveCommandId -in @('summarize','translate-fr','assess-risk')) { 'Visible' } else { 'Collapsed' }
            $range.IsEnabled = !$Busy
            if (!$Busy) { $range.IsChecked = $false }
            $adHocInputBox.IsEnabled = -not $Busy
            $adHocSendBtn.IsEnabled = -not $Busy
            if ($null -ne $adHocNotionToggle) { $adHocNotionToggle.IsEnabled = -not $Busy }
            $followUpAvail = ($CanCopy -or $AllowSwitch) -and (-not $Busy) -and (-not [string]::IsNullOrWhiteSpace($Body)) -and ([string]::IsNullOrWhiteSpace($ErrorActionId))
            $ctx.FollowUpAvailable = $followUpAvail
            if (-not $followUpAvail) { $ctx.FollowUpForAdHoc = $false }
            if ($null -ne $adHocFollowUpToggle) {
                $adHocFollowUpToggle.IsEnabled = $followUpAvail
                $adHocFollowUpToggle.Visibility = if ($followUpAvail) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
            }
            & $syncAdHocNotionUi
            $adHocPanel.Opacity = if ($Busy) { 0.68 } else { 1.0 }
            & $setNotionCandidatesImpl @()
            & $setBoundaryPromptImpl ''
            $adHocSendBtn.ToolTip = if ($ctx.FollowUpForAdHoc) {
                'Dopytaj o bie' + [char]0x017C + [char]0x0105 + 'c' + [char]0x0105 + ' odpowied' + [char]0x017A + ' z karty'
            } elseif ($ctx.NotionOnlyForAdHoc) {
                'Zapytaj wy' + [char]0x0142 + [char]0x0105 + 'cznie baz' + [char]0x0119 + ' Notion (bez Fireflies)'
            } elseif ($ctx.UseNotionForAdHoc) {
                'Zapytaj na podstawie spotkania oraz notatek Notion'
            } elseif ($AllowSwitch) {
                'Zadaj pytanie na aktualnie pobranym fragmencie'
            } else {
                'Pobierze aktualny fragment i odpowie na pytanie'
            }
            $copyBtn.IsEnabled = $CanCopy -and !$Busy -and ![string]::IsNullOrWhiteSpace($Body)
            $fullBtn.IsEnabled = ($CanCopy -or $CanFull)
            if ($null -ne $quickSaveNotionBtn) {
                $quickSaveNotionBtn.Visibility = if ($null -ne $OnQuickSaveNotion) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
                $quickSaveNotionBtn.IsEnabled = $CanCopy -and !$Busy -and ![string]::IsNullOrWhiteSpace($Body)
            }
            if (-not [string]::IsNullOrWhiteSpace($ErrorActionId) -and -not [string]::IsNullOrWhiteSpace($ErrorActionLabel)) {
                $errorActionBtn.Content = $ErrorActionLabel
                $errorActionBtn.Visibility = [System.Windows.Visibility]::Visible
                $errorActionBtn.IsEnabled = -not $Busy
                if ([string]::IsNullOrEmpty($adHocInputBox.Text) -and -not [string]::IsNullOrEmpty($ctx.LastSubmittedAdHoc)) {
                    $adHocInputBox.Text = $ctx.LastSubmittedAdHoc
                }
            } else {
                $errorActionBtn.Content = ''
                $errorActionBtn.Visibility = [System.Windows.Visibility]::Collapsed
            }
            if ($Copied) { & $showCopyStatus $true } else { $copiedBadge.Visibility = [System.Windows.Visibility]::Collapsed }
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Body
            $notionSourcesPanel.Children.Clear()
            $nsArr = @($NotionSources | Where-Object { $null -ne $_ })
            $ncArr = @($NotionConflicts | Where-Object { $null -ne $_ })
            $partialIndexFlag = ($Source -match 'niepe')
            if ($nsArr.Count -gt 0 -or $ncArr.Count -gt 0 -or $partialIndexFlag) {
                $nOpenCb = $OnOpenNotionUrl
                $kindMap = @{
                    'decision' = 'Decyzja'
                    'task' = 'Zadanie'
                    'comment' = 'Komentarz'
                    'property_metadata' = ('W' + [char]0x0142 + 'a' + [char]0x015B + 'ciwo' + [char]0x015B + [char]0x0107)
                    'unconfirmed' = 'Niepotwierdzone'
                    'note' = 'Notatka'
                }
                $srcIdx = 1
                foreach ($ns in $nsArr) {
                    if ($srcIdx -gt 3) { break }
                    $sb = New-Object System.Windows.Controls.Button
                    $sb.Style = $notionRefStyle
                    $stitle = [string]$ns.title
                    if ($stitle.Length -gt 24) { $stitle = $stitle.Substring(0, 23) + [char]0x2026 }
                    Set-FfWpfNotionRefChipContent -Button $sb -TagText ('N' + $srcIdx) -TitleText $stitle -FontSize 10.5
                    $sb.Tag = [pscustomobject]@{
                        Url = [string]$ns.url
                        PageId = $(if ($null -ne $ns.PSObject.Properties['pageId']) { [string]$ns.pageId } else { '' })
                        Title = [string]$ns.title
                    }
                    $rawDate = if ($null -ne $ns.PSObject.Properties['meetingDate'] -and -not [string]::IsNullOrWhiteSpace([string]$ns.meetingDate)) { ([string]$ns.meetingDate).Trim() } else { 'brak daty' }
                    $rawKind = if ($null -ne $ns.PSObject.Properties['evidenceKind']) { ([string]$ns.evidenceKind).Trim().ToLowerInvariant() } else { '' }
                    $kindLabel = if ($kindMap.ContainsKey($rawKind)) { $kindMap[$rawKind] } else { 'Notatka' }
                    $snipText = ''
                    if ($null -ne $ns.PSObject.Properties['snippet'] -and -not [string]::IsNullOrWhiteSpace([string]$ns.snippet)) {
                        $snipText = ([string]$ns.snippet).Trim()
                    } elseif ($null -ne $ns.PSObject.Properties['excerpt'] -and -not [string]::IsNullOrWhiteSpace([string]$ns.excerpt)) {
                        $snipText = ([string]$ns.excerpt).Trim()
                    }
                    $tipText = ([string]$ns.title + ' (' + $rawDate + ', ' + $kindLabel + ')')
                    if ($snipText) {
                        if ($snipText.Length -gt 140) { $snipText = $snipText.Substring(0, 139) + [char]0x2026 }
                        $tipText = $tipText + [Environment]::NewLine + $snipText
                    }
                    $sb.ToolTip = $tipText
                    $nOutlineCb = $OnOpenNotionOutline
                    $sb.Add_Click({
                        param($sender, $e)
                        $meta = $sender.Tag
                        if ($null -eq $meta) { return }
                        if ($nOutlineCb -and $meta.PageId) {
                            & $nOutlineCb ([string]$meta.PageId) ([string]$meta.Title) ([string]$meta.Url)
                        } elseif ($nOpenCb -and $meta.Url) {
                            & $nOpenCb ([string]$meta.Url)
                        }
                    }.GetNewClosure())
                    [void]$notionSourcesPanel.Children.Add($sb)
                    $srcIdx++
                }
                if ($ncArr.Count -gt 0) {
                    $warnBd = New-Object System.Windows.Controls.Border
                    $warnBd.Background = New-FfWpfBrush '#362418'
                    $warnBd.BorderBrush = New-FfWpfBrush '#D69E2E'
                    $warnBd.BorderThickness = New-Object System.Windows.Thickness(1)
                    $warnBd.CornerRadius = New-Object System.Windows.CornerRadius(5)
                    $warnBd.Padding = New-Object System.Windows.Thickness(7, 2, 7, 2)
                    $warnBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 4)
                    $wt = New-Object System.Windows.Controls.TextBlock
                    $wt.Text = ('Konflikt (' + $ncArr.Count + ')')
                    $wt.Foreground = New-FfWpfBrush '#FBD38D'
                    $wt.FontSize = 10.5
                    $warnBd.Child = $wt
                    [void]$notionSourcesPanel.Children.Add($warnBd)
                }
                if ($partialIndexFlag) {
                    $partBd = New-Object System.Windows.Controls.Border
                    $partBd.Background = New-FfWpfBrush '#2E233A'
                    $partBd.BorderBrush = New-FfWpfBrush '#A78BFA'
                    $partBd.BorderThickness = New-Object System.Windows.Thickness(1)
                    $partBd.CornerRadius = New-Object System.Windows.CornerRadius(5)
                    $partBd.Padding = New-Object System.Windows.Thickness(7, 2, 7, 2)
                    $partBd.Margin = New-Object System.Windows.Thickness(0, 0, 6, 4)
                    $pt = New-Object System.Windows.Controls.TextBlock
                    $pt.Text = ('Indeks niepe' + [char]0x0142 + 'ny')
                    $pt.Foreground = New-FfWpfBrush '#DDD6FE'
                    $pt.FontSize = 10.5
                    $partBd.Child = $pt
                    $partBd.ToolTip = ('Odpowied' + [char]0x017A + ' na podstawie niepe' + [char]0x0142 + 'nego indeksu Notion ' + [char]0x2014 + ' od' + [char]0x015B + 'wie' + [char]0x017C + ' w zak' + [char]0x0142 + 'adce Wiedza.')
                    [void]$notionSourcesPanel.Children.Add($partBd)
                }
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Visible
                if ($null -ne $notionSourcesBar) { $notionSourcesBar.Visibility = [System.Windows.Visibility]::Visible }
            } else {
                $notionSourcesPanel.Visibility = [System.Windows.Visibility]::Collapsed
                if ($null -ne $notionSourcesBar) { $notionSourcesBar.Visibility = [System.Windows.Visibility]::Collapsed }
            }
            if ($preserveOffset) { $bodyScroll.ScrollToVerticalOffset($oldOffset) } else { $bodyScroll.ScrollToTop() }
            if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
            & $rebuildPills $ctx.Commands $ctx.ActiveCommandId ($AllowSwitch -and (-not $Busy))
            if ($Busy) { $timer.Stop() }
            & $syncHistNavUi
        }.GetNewClosure()
        SetStream = {
            param(
                [string]$Title = 'FF Assistant',
                [string]$Body = '',
                [string]$Source = '',
                [string]$ActiveCommandId = ''
            )
            $alreadyStreaming = ($ctx.IsBusy -and $bodyPanel.Children.Count -eq 1 -and
                $bodyPanel.Children[0] -is [System.Windows.Controls.TextBlock] -and
                [string]$bodyPanel.Children[0].Tag -ceq 'stream')
            $ctx.IsBusy = $true
            $ctx.Invalidated = $false
            if ($null -ne $autoControls) { $autoControls.Visibility = [System.Windows.Visibility]::Collapsed }
            $ctx.PlainText = $Body
            if ($alreadyStreaming) {
                $existingStream = [System.Windows.Controls.TextBlock]$bodyPanel.Children[0]
                if ($existingStream.Text -cne $Body) {
                    $followTail = $bodyScroll.ScrollableHeight - $bodyScroll.VerticalOffset -le 3
                    $existingStream.Text = $Body
                    if ($followTail) { $bodyScroll.ScrollToEnd() }
                }
                if ($titleText.Text -cne $Title) { $titleText.Text = $Title }
                if ($ctx.LastStreamSource -cne $Source) {
                    $ctx.LastStreamSource = $Source
                    & $setCardSource $Source
                }
                if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
                if ($ctx.LastPillAllowClick -ne $false -or $ctx.LastPillActiveId -cne $ctx.ActiveCommandId) {
                    & $rebuildPills $ctx.Commands $ctx.ActiveCommandId $false
                }
                return
            }
            $ctx.ErrorActionId = ''
            $ctx.LastStreamSource = $Source
            & $endAdHocFocus
            $freshBtn.IsEnabled = $false
            $previewBtn.IsEnabled = $false
            $win.FindName('FullRange').IsEnabled = $false
            $adHocInputBox.IsEnabled = $false
            $adHocSendBtn.IsEnabled = $false
            if ($null -ne $adHocNotionToggle) { $adHocNotionToggle.IsEnabled = $false }
            if ($null -ne $adHocNotionOnlyToggle) { $adHocNotionOnlyToggle.IsEnabled = $false }
            $ctx.FollowUpAvailable = $false
            if ($null -ne $adHocFollowUpToggle) { $adHocFollowUpToggle.IsEnabled = $false }
            $adHocPanel.Opacity = 0.68
            & $setNotionCandidatesImpl @()
            & $setBoundaryPromptImpl ''
            $errorActionBtn.Content = ''
            $errorActionBtn.Visibility = [System.Windows.Visibility]::Collapsed
            if ($titleText.Text -cne $Title) { $titleText.Text = $Title }
            & $setCardSource $Source
            if ($copyBtn.IsEnabled) { $copyBtn.IsEnabled = $false }
            if ($fullBtn.IsEnabled) { $fullBtn.IsEnabled = $false }
            if ($null -ne $quickSaveNotionBtn -and $quickSaveNotionBtn.IsEnabled) { $quickSaveNotionBtn.IsEnabled = $false }
            if ($copiedBadge.Visibility -ne [System.Windows.Visibility]::Collapsed) {
                $copiedBadge.Visibility = [System.Windows.Visibility]::Collapsed
            }
            Set-FfWpfFormattedBody -Panel $bodyPanel -Text $Body -PlainStream
            $bodyScroll.ScrollToEnd()
            if ($ActiveCommandId) { $ctx.ActiveCommandId = $ActiveCommandId }
            if ($ctx.LastPillAllowClick -ne $false -or $ctx.LastPillActiveId -cne $ctx.ActiveCommandId) {
                & $rebuildPills $ctx.Commands $ctx.ActiveCommandId $false
            }
            $timer.Stop()
            & $syncHistNavUi
        }.GetNewClosure()
        HighlightChanges = {
            param([string]$Previous)
            if (!$Previous -or $ctx.IsBusy) { return }
            $before = (ConvertTo-FfPlainText $Previous) -replace '\s+', ' '
            $pending = [Collections.Stack]::new()
            $pending.Push($bodyPanel)
            while ($pending.Count) {
                $block = $pending.Pop()
                if ($block -is [Windows.Controls.Panel]) {
                    foreach ($child in $block.Children) { $pending.Push($child) }
                } elseif ($block -is [Windows.Controls.Border] -and $block.Child) {
                    $pending.Push($block.Child)
                } elseif ($block -is [Windows.Controls.TextBlock]) {
                    $rangeText = [Windows.Documents.TextRange]::new($block.ContentStart,$block.ContentEnd)
                    $line = ($rangeText.Text -replace '\s+', ' ').Trim()
                    if ($line -match '[\p{L}\p{N}]' -and !$before.Contains($line)) {
                        $block.Background = New-FfWpfBrush '#352957'
                    }
                }
            }
        }.GetNewClosure()
        SetHistory = {
            param([int]$Current = 0, [int]$Total = 0, [object[]]$Entries = @())
            $rows.Children.Clear()
            for ($h=$Entries.Count-1; $h -ge 0; $h--) {
                $row = [Windows.Controls.Button]::new()
                $row.Style = $win.FindResource('FfActionBtn')
                $row.HorizontalContentAlignment = 'Left'
                $row.Margin = '0,0,4,4'
                $delta = $h + 1 - $Current
                $label = [Windows.Controls.TextBlock]::new()
                $label.Text = $Entries[$h].Time + '    ' + $Entries[$h].Title
                $label.TextTrimming = 'CharacterEllipsis'
                $row.Content = $label
                if (!$delta) { $row.Background = New-FfWpfBrush '#50368B' }
                $historyView = $sheet
                $historyCtx = $ctx
                $stepHistory = $OnHistoryStep
                $row.Add_Click({
                    $historyView.Visibility = 'Collapsed'
                    if ($delta -and !$historyCtx.IsBusy -and $stepHistory) { & $stepHistory $delta }
                }.GetNewClosure())
                [void]$rows.Children.Add($row)
            }
            $ctx.HistoryCurrent = [Math]::Max(0, $Current)
            $ctx.HistoryTotal = [Math]::Max(0, $Total)
            & $syncHistNavUi
        }.GetNewClosure()
        SetAdHocNotion = {
            param([bool]$Enabled = $false)
            $ctx.UseNotionForAdHoc = [bool]$Enabled
            if (-not $Enabled) { $ctx.NotionOnlyForAdHoc = $false }
            & $syncAdHocNotionUi
        }.GetNewClosure()
        SetAdHocNotionOnly = {
            param([bool]$Enabled = $true)
            $ctx.NotionOnlyForAdHoc = [bool]$Enabled
            if ($Enabled) {
                $ctx.UseNotionForAdHoc = $true
                $ctx.FollowUpForAdHoc = $false
            }
            & $syncAdHocNotionUi
        }.GetNewClosure()
        SetNotionTitleSuggestions = $setNotionTitleSuggestionsImpl
        SetNotionPinnedDocs = $setNotionPinnedDocsImpl
        SetNotionCandidates = $setNotionCandidatesImpl
        SetBoundaryPrompt = $setBoundaryPromptImpl
        SetActionShortcuts = $applyActionShortcuts
        TogglePin = $togglePin
        SubmitAdHoc = $submitAdHocPrompt
        FocusAdHoc = $presentCardAdHocFocus
        EndAdHocFocus = $endAdHocFocus
        MarkCopied = $showCopyStatus
    }
    return $api
}

function global:New-FfWpfFullResultWindow {
    param(
        [string]$Title = 'FF Assistant',
        [string]$Source = '',
        [string]$Markdown = '',
        [scriptblock]$OnCopyText,
        [scriptblock]$OnCopyMarkdown,
        [scriptblock]$OnEdited,
        [object[]]$NotionSources = @(),
        [object[]]$NotionConflicts = @(),
        [string]$NotionClient = '',
        [scriptblock]$OnOpenNotionUrl,
        [scriptblock]$OnSaveNotion = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'New-FfWpfFullResultWindow' @PSBoundParameters
}

function global:New-FfWpfEmotionWindow {
    param(
        [string]$Title = 'Analiza tonu (Emotion)',
        [string]$Source = 'Opt-in (tylko sesja)',
        [string[]]$Tone = @(),
        [string]$Valence = 'neutralny',
        [string]$Intensity = 'niska',
        [string]$Uncertainty = 'wysoka',
        [bool]$InsufficientEvidence = $false,
        [object[]]$Evidence = @(),
        [string[]]$CommunicationRisks = @(),
        [string]$Rewrite = '',
        [string[]]$Coaching = @(),
        [string]$Disclaimer = '',
        [scriptblock]$OnCopyRewrite
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'New-FfWpfEmotionWindow' @PSBoundParameters
}

function global:Set-FfWindowDarkChrome {
    param(
        [Parameter(Mandatory=$true)][System.Windows.Forms.Form]$Form,
        [int]$CaptionColorRef = 0x001E100F,
        [int]$TextColorRef = 0x00FAF5F4,
        [int]$BorderColorRef = 0x004F2E2B,
        [switch]$Light
    )
    if ($Light) {
        $CaptionColorRef = 0x00FFFFFF
        $TextColorRef = 0x001C1414
        $BorderColorRef = 0x00ECE4E4
    }
    if (-not ('FfDwmChromeWin32' -as [type])) {
        Initialize-FfNativeInterop
    }
    Set-FfFormBrandIcon -Form $Form
    if ($null -eq $Form.Icon) { try {
        $bmp = New-Object System.Drawing.Bitmap(32, 32)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
            $g.Clear([System.Drawing.Color]::Transparent)
            $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
            $r = 8
            $gp.AddArc(1, 1, $r * 2, $r * 2, 180, 90)
            $gp.AddArc(30 - $r * 2, 1, $r * 2, $r * 2, 270, 90)
            $gp.AddArc(30 - $r * 2, 30 - $r * 2, $r * 2, $r * 2, 0, 90)
            $gp.AddArc(1, 30 - $r * 2, $r * 2, $r * 2, 90, 90)
            $gp.CloseFigure()
            $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                ([System.Drawing.Rectangle]::new(0, 0, 32, 32)),
                ([System.Drawing.Color]::FromArgb(156, 122, 255)),
                ([System.Drawing.Color]::FromArgb(104, 67, 230)),
                45.0
            )
            try { $g.FillPath($grad, $gp) } finally { $grad.Dispose(); $gp.Dispose() }
            $fnt = New-Object System.Drawing.Font('Segoe UI', 16, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
            $sf = New-Object System.Drawing.StringFormat
            $sf.Alignment = [System.Drawing.StringAlignment]::Center
            $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
            try { $g.DrawString('F', $fnt, [System.Drawing.Brushes]::White, ([System.Drawing.RectangleF]::new(0, 1, 32, 31)), $sf) } finally { $fnt.Dispose(); $sf.Dispose() }
        } finally {
            $g.Dispose()
        }
        $hIcon = $bmp.GetHicon()
        try {
            $tmpIcon = [System.Drawing.Icon]::FromHandle($hIcon)
            $clonedIcon = $tmpIcon.Clone()
            $Form.Icon = $clonedIcon
            $tmpIcon.Dispose()
        } finally {
            [void][FfDwmChromeWin32]::DestroyIcon($hIcon)
            $bmp.Dispose()
        }
    } catch {} }

    $applyDwm = {
        try {
            $h = $Form.Handle
            if ($h -eq [IntPtr]::Zero) { return }
            if ($env:FF_PRIVATE_DISPLAY -eq '1') {
                $Form.Opacity = 0
                if (![FfDwmChromeWin32]::TryExclude($h)) { $Form.Enabled = $false; return }
                $Form.Opacity = 1
            }
            if ($env:FF_P0_TECHNICAL -eq '1') { [void][FfDwmChromeWin32]::TryExclude($h) }
            [int]$dark = -not $Light
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 19, [ref]$dark, 4)
            [int]$cap = $CaptionColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 35, [ref]$cap, 4)
            [int]$txt = $TextColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 36, [ref]$txt, 4)
            [int]$brd = $BorderColorRef
            [void][FfDwmChromeWin32]::DwmSetWindowAttribute($h, 34, [ref]$brd, 4)
        } catch {}
    }.GetNewClosure()

    if ($Form.IsHandleCreated) { & $applyDwm }
    $Form.Add_HandleCreated($applyDwm)
}

function global:Get-FfOrderedTiles {
    param([object[]]$Items,[string[]]$Order)
    foreach ($id in $Order) {
        foreach ($cmd in $Items) { if ($cmd.Id -ceq $id) { $cmd; break } }
    }
    foreach ($cmd in $Items) { if ($cmd.Id -cnotin $Order) { $cmd } }
}

function global:New-FfWpfMainSurface {
    param(
        [string]$ModeBadgeText = 'Desktop Live',
        [bool]$IsDesktop = $true,
        [bool]$HasExport = $false,
        [string]$StartLabel = 'Uruchom Desktop',
        [string]$ApproveLabel = 'Wyslij do OpenAI',
        [scriptblock]$OnStart,
        [scriptblock]$OnStop,
        [scriptblock]$OnHint,
        [scriptblock]$OnAdHoc,
        [scriptblock]$OnAutoQuestions,
        [scriptblock]$OnAutoIntervalChanged,
        [scriptblock]$OnAutoRoleChanged,
        [scriptblock]$OnCancel,
        [scriptblock]$OnSelectCommand,
        [scriptblock]$OnCommands,
        [scriptblock]$OnApiKey,
        [scriptblock]$OnEmotion,
        [scriptblock]$OnCalendar,
        [scriptblock]$OnCoach,
        [scriptblock]$OnKnowledge,
        [scriptblock]$OnSuggestions,
        [scriptblock]$OnToggleFast,
        [scriptblock]$OnSlice,
        [scriptblock]$OnComparePreview,
        [scriptblock]$OnRestoreSlice,
        [scriptblock]$OnApprove,
        [scriptblock]$OnExport,
        [scriptblock]$OnMinimizeToTray,
        [scriptblock]$OnDiagAction,
        [scriptblock]$OnClipboardAssist,
        [scriptblock]$OnClipboardChooser,
        [scriptblock]$OnWrapUp,
        [scriptblock]$OnToggleMemory,
        [scriptblock]$OnToggleAutoMemory,
        [scriptblock]$OnResetMemory,
        [scriptblock]$OnViewMemory,
        [scriptblock]$OnProductivity,
        [scriptblock]$OnSettings,
        [scriptblock]$OnOrderChanged
    )
    Initialize-FfWpfRuntime

    $xaml = @'
<Grid xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
      xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
      Background="#F7F8FB" TextElement.FontFamily="Segoe UI" TextElement.Foreground="#1D2032"
      SnapsToDevicePixels="True" UseLayoutRounding="True" TextOptions.TextFormattingMode="Display">
  <Grid.Resources>
    __MAIN_COMBO__
    <SolidColorBrush x:Key="FfMainInk" Color="#1D2032"/>
    <SolidColorBrush x:Key="FfMainMuted" Color="#545970"/>
    <SolidColorBrush x:Key="FfMainAccent" Color="#6036D4"/>
    <SolidColorBrush x:Key="FfMainTint" Color="#EFEBFC"/>
    <SolidColorBrush x:Key="FfMainFocus" Color="#47289E"/>
    <!-- Thin scroll bar matching the card (was the grey native one). The main surface only scrolls vertically. -->
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="10"/>
      <Setter Property="MinWidth" Value="10"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="Transparent" Margin="2,4,2,4">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.Thumb>
                  <Thumb>
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border x:Name="thumbBd" Background="#B4B1CA" CornerRadius="4"/>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True">
                            <Setter TargetName="thumbBd" Property="Background" Value="#6036D4"/>
                          </Trigger>
                          <Trigger Property="IsDragging" Value="True">
                            <Setter TargetName="thumbBd" Property="Background" Value="#5127BB"/>
                          </Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <SolidColorBrush x:Key="FfMainLine" Color="#E2E3ED"/>

    <Style x:Key="FfMainCard" TargetType="Border">
      <Setter Property="Background" Value="White"/>
      <Setter Property="BorderBrush" Value="{DynamicResource FfMainLine}"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="CornerRadius" Value="16"/>
      <Setter Property="Padding" Value="14"/>
    </Style>
    <Style x:Key="FfMainHeading" TargetType="TextBlock">
      <Setter Property="Foreground" Value="{DynamicResource FfMainInk}"/>
      <Setter Property="FontSize" Value="16"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="TextWrapping" Value="Wrap"/>
    </Style>
    <Style x:Key="FfMainBody" TargetType="TextBlock">
      <Setter Property="Foreground" Value="{DynamicResource FfMainMuted}"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="TextWrapping" Value="Wrap"/>
    </Style>
    <Style x:Key="FfSecondaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#32344C"/>
      <Setter Property="Background" Value="White"/>
      <Setter Property="BorderBrush" Value="#DCDDE9"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="10,6"/>
      <Setter Property="MinHeight" Value="32"/>
      <Setter Property="HorizontalContentAlignment" Value="Center"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                    BorderThickness="{TemplateBinding BorderThickness}" Padding="{TemplateBinding Padding}" CornerRadius="8">
              <ContentPresenter HorizontalAlignment="{TemplateBinding HorizontalContentAlignment}" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="BorderBrush" Value="{StaticResource FfMainAccent}"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Opacity" Value="0.84"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="bd" Property="BorderBrush" Value="{StaticResource FfMainFocus}"/>
                <Setter TargetName="bd" Property="BorderThickness" Value="2"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#EFEFF4"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="{DynamicResource FfMainLine}"/>
                <Setter Property="Foreground" Value="#545970"/>
                <Setter Property="Cursor" Value="Arrow"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfPrimaryBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="Foreground" Value="White"/>
      <Setter Property="Background" Value="{StaticResource FfMainAccent}"/>
      <Setter Property="BorderBrush" Value="{StaticResource FfMainAccent}"/>
    </Style>
    <Style x:Key="FfDangerBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="Foreground" Value="#B4232A"/>
      <Setter Property="Background" Value="#FDEEEE"/>
      <Setter Property="BorderBrush" Value="#F4C4C4"/>
    </Style>
    <Style x:Key="FfMainNavBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="BorderBrush" Value="Transparent"/>
      <Setter Property="MinHeight" Value="36"/>
      <Setter Property="HorizontalContentAlignment" Value="Left"/>
    </Style>
    <Style x:Key="FfMainTile" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="MinHeight" Value="50"/>
      <Setter Property="Padding" Value="10,6"/>
      <Setter Property="Margin" Value="0,0,6,6"/>
      <Setter Property="HorizontalContentAlignment" Value="Stretch"/>
    </Style>
    <Style x:Key="FfDiagPillBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="HorizontalContentAlignment" Value="Stretch"/>
      <Setter Property="MinHeight" Value="28"/>
      <Setter Property="Padding" Value="8,4"/>
      <Setter Property="FontSize" Value="13"/>
    </Style>
    <Style x:Key="FfAutoQBtn" TargetType="Button" BasedOn="{StaticResource FfSecondaryBtn}">
      <Setter Property="ContentTemplate">
        <Setter.Value>
          <DataTemplate>
            <StackPanel Orientation="Horizontal">
              <Path Data="M2 8V6 M5 11.5V2.5 M8 9.5V4.5 M11 12.5V1.5 M13.5 8.5V5.5" Width="13" Height="13" Stretch="Uniform"
                    Stroke="{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}" StrokeThickness="1.65" StrokeStartLineCap="Round" StrokeEndLineCap="Round" Margin="0,0,7,0"/>
              <TextBlock Text="{Binding}" VerticalAlignment="Center"/>
            </StackPanel>
          </DataTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FfToggleSwitch" TargetType="CheckBox">
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="MinHeight" Value="26"/>
      <Setter Property="Foreground" Value="{DynamicResource FfMainInk}"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <Grid Background="Transparent">
              <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
              <Border x:Name="track" Width="36" Height="20" CornerRadius="10" Background="#EFEFF4" BorderBrush="#61677B"
                      BorderThickness="1" Margin="0,0,8,0" VerticalAlignment="Center">
                <Ellipse x:Name="knob" Width="14" Height="14" Fill="#545970" HorizontalAlignment="Left" Margin="2,0"/>
              </Border>
              <TextBlock Grid.Column="1" Text="{Binding Content, RelativeSource={RelativeSource TemplatedParent}}" TextWrapping="Wrap" VerticalAlignment="Center"/>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="track" Property="Background" Value="{StaticResource FfMainAccent}"/>
                <Setter TargetName="track" Property="BorderBrush" Value="{StaticResource FfMainAccent}"/>
                <Setter TargetName="knob" Property="Fill" Value="White"/>
                <Setter TargetName="knob" Property="HorizontalAlignment" Value="Right"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="track" Property="BorderBrush" Value="{StaticResource FfMainAccent}"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="track" Property="BorderBrush" Value="{StaticResource FfMainFocus}"/>
                <Setter TargetName="track" Property="BorderThickness" Value="2"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.6"/>
                <Setter Property="Cursor" Value="Arrow"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Grid.Resources>

  <Grid>
    <Grid.RowDefinitions>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <ScrollViewer x:Name="MainScroll" Grid.Row="0" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Focusable="False">
      <Grid x:Name="MainShell" MinHeight="{Binding ViewportHeight, ElementName=MainScroll}">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="0"/>
          <ColumnDefinition Width="*"/>
        </Grid.ColumnDefinitions>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>

        <Border x:Name="MainNavigation" Grid.Column="1" Background="White" BorderBrush="{DynamicResource FfMainLine}" BorderThickness="0,0,0,1" Padding="12">
          <StackPanel>
            <Grid Margin="0,0,0,10">
              <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
              <Border x:Name="MainBrandBadge" Width="36" Height="36" CornerRadius="9" Margin="0,0,9,0">
                <Border.Background>
                  <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                    <GradientStop Color="#9B7BFF" Offset="0"/>
                    <GradientStop Color="#6843E6" Offset="1"/>
                  </LinearGradientBrush>
                </Border.Background>
              </Border>
              <TextBlock Grid.Column="1" Style="{StaticResource FfMainHeading}" Text="FF Assistant" VerticalAlignment="Center"/>
            </Grid>
            <WrapPanel x:Name="MainNavItems">
              <Border CornerRadius="8" Background="{DynamicResource FfMainTint}" Padding="10,8" Margin="0,0,0,3" AutomationProperties.Name="Asystent, bie&#x017C;&#x0105;cy widok">
                <StackPanel Orientation="Horizontal">
                  <Path Data="M7.5 1L9 5L13 6.5L9 8L7.5 12L6 8L2 6.5L6 5Z" Fill="{StaticResource FfMainAccent}" Width="14" Height="14" Stretch="Uniform" Margin="0,0,7,0"/>
                  <TextBlock Text="Asystent" Foreground="#5127BB" FontWeight="SemiBold" FontSize="12.5"/>
                </StackPanel>
              </Border>
              <Button x:Name="BtnCommands" Style="{StaticResource FfMainNavBtn}" Content="Polecenia" AutomationProperties.Name="Polecenia"/>
              <Button x:Name="BtnCalendar" Style="{StaticResource FfMainNavBtn}" Content="Kalendarz"/>
              <Button x:Name="BtnCoach" Style="{StaticResource FfMainNavBtn}" Content="Coach" Visibility="Collapsed" AutomationProperties.Name="Executive Coach"/>
              <Button x:Name="BtnKnowledge" Style="{StaticResource FfMainNavBtn}" Content="Wiedza" AutomationProperties.Name="Wiedza"/>
              <Button x:Name="BtnProductivity" Style="{StaticResource FfMainNavBtn}" Content="Produktywno&#x015B;&#x0107;" Visibility="Collapsed" AutomationProperties.Name="Produktywno&#x015B;&#x0107;"/>
              <Button x:Name="BtnEmotion" Style="{StaticResource FfMainNavBtn}" Content="Ton" AutomationProperties.Name="Ton wypowiedzi"/>
              <Button x:Name="BtnSettings" Style="{StaticResource FfMainNavBtn}" Content="Ustawienia" AutomationProperties.Name="Ustawienia"/>
              <Button x:Name="BtnApiKey" Style="{StaticResource FfMainNavBtn}" Visibility="Collapsed" AutomationProperties.Name="Klucz API">
                <StackPanel x:Name="BtnApiKeyInner" Orientation="Horizontal" VerticalAlignment="Center">
                  <Ellipse x:Name="ApiKeyDot" Width="7" Height="7" Fill="#8A5000" Margin="0,0,6,0" VerticalAlignment="Center"/>
                  <TextBlock Text="Klucz API" VerticalAlignment="Center"/>
                </StackPanel>
              </Button>
            </WrapPanel>
          </StackPanel>
        </Border>

        <StackPanel x:Name="MainWorkspace" Grid.Row="1" Grid.Column="1" Margin="16,12,16,16">
          <Grid Margin="0,0,0,14">
            <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
            <StackPanel Margin="0,0,10,0">
              <TextBlock x:Name="HeaderSubtitle" Style="{StaticResource FfMainHeading}" Text="Asystent spotka&#x0144;" FontSize="24"/>
              <WrapPanel Margin="0,6,0,0">
                <Border x:Name="ModeBadge" Background="{DynamicResource FfMainTint}" CornerRadius="8" Padding="8,3" Margin="0,0,6,3">
                  <TextBlock x:Name="ModeBadgeText" Text="Desktop Live" Foreground="#5127BB" FontSize="11.5" FontWeight="SemiBold"/>
                </Border>
                <Border x:Name="PrivateBadge" Visibility="Collapsed" CornerRadius="8" Padding="8,3" Background="#DCFCE7" Margin="0,0,6,3" ToolTip="Tryb prywatny Windows. Przed spotkaniem sprawd&#378; ekran odbiorcy.">
                  <TextBlock Text="Tryb prywatny" FontSize="11.5" Foreground="#166534" FontWeight="SemiBold"/>
                </Border>
                <Border x:Name="ConnBadge" Background="#EFEFF4" BorderBrush="{DynamicResource FfMainLine}" BorderThickness="1" CornerRadius="8" Padding="8,2" Margin="0,0,0,3">
                  <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                    <Ellipse x:Name="ConnDot" Width="7" Height="7" Fill="#61677B" Margin="0,0,6,0" VerticalAlignment="Center"/>
                    <TextBlock x:Name="ConnText" Text="Sesja nieaktywna" Foreground="#545970" FontSize="11.5" FontWeight="SemiBold"/>
                  </StackPanel>
                </Border>
              </WrapPanel>
            </StackPanel>
            <Button Grid.Column="1" x:Name="BtnSessionToggle" Style="{StaticResource FfPrimaryBtn}" Content="Uruchom Desktop" MinHeight="36" VerticalAlignment="Center"/>
          </Grid>

          <Grid x:Name="WorkspaceLayout">
            <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="0"/><ColumnDefinition Width="0"/></Grid.ColumnDefinitions>
            <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
            <StackPanel>
              <Border x:Name="ManualModeCard" Style="{StaticResource FfMainCard}" Background="{DynamicResource FfMainTint}" BorderBrush="#DCD4F6" Padding="10,6" Margin="0,0,0,8">
                <StackPanel>
                  <CheckBox x:Name="ToggleFastMode" AutomationProperties.HelpText="Tryb dotyczy r&#x0119;cznych podpowiedzi. Tryb szybki pomija podgl&#x0105;d przed wys&#x0142;aniem do OpenAI." Style="{StaticResource FfToggleSwitch}" Content="Tryb szybki"/>
                  <TextBlock x:Name="PrivacyModeText" Visibility="Collapsed" AutomationProperties.LiveSetting="Polite" Style="{StaticResource FfMainBody}" TextWrapping="Wrap" Margin="0,3,0,2"/>
                </StackPanel>
              </Border>

              <Border Style="{StaticResource FfMainCard}" Margin="0,0,0,12" Padding="14,12,6,6">
                <StackPanel>
                  <DockPanel Margin="0,0,8,0">
                    <TextBlock DockPanel.Dock="Top" Margin="0,0,0,8" x:Name="CmdSectionLabel" Style="{StaticResource FfMainHeading}" Text="Szybkie polecenia" VerticalAlignment="Center"/>
                    <WrapPanel HorizontalAlignment="Left" VerticalAlignment="Center">
                      <ComboBox x:Name="CmbWorkProfile" MinWidth="112" MinHeight="28" FontSize="11.5" Margin="0,0,4,2" AutomationProperties.Name="Aktywny profil pracy" ToolTip="Filtruj polecenia wed&#x0142;ug profilu pracy"/>
                      <ComboBox x:Name="CmbCategoryFilter" MinWidth="96" MinHeight="28" FontSize="11.5" Margin="0,0,4,2" AutomationProperties.Name="Filtr kategorii polece&#x0144;" ToolTip="Filtruj polecenia wed&#x0142;ug kategorii"/>
                      <Button x:Name="BtnFavFilter" Style="{StaticResource FfSecondaryBtn}" Content="&#x2605; Ulubione" MinHeight="28" Padding="8,3" Margin="0,0,4,2" AutomationProperties.Name="Tylko ulubione polecenia"/>
                      <Button x:Name="BtnQuickMenu" Style="{StaticResource FfSecondaryBtn}" Content="Szybkie menu" MinHeight="28" Padding="8,3" Margin="0,0,0,2" AutomationProperties.Name="Szybkie menu komend"/>
                    </WrapPanel>
                  </DockPanel>
                  <TextBlock x:Name="ActiveCmdHint" AutomationProperties.LiveSetting="Polite" Foreground="{DynamicResource FfMainMuted}" FontSize="12" TextTrimming="CharacterEllipsis" Margin="0,3,8,8"/>
                  <UniformGrid x:Name="CommandPillsPanel" Columns="2"/>
                </StackPanel>
              </Border>

              </StackPanel>
            <StackPanel x:Name="StudioAssistant" Grid.Row="1">
              <Border BorderBrush="{DynamicResource MainRim}" Background="{DynamicResource StudioPanel}" Style="{StaticResource FfMainCard}" Margin="0,0,0,12" Padding="14,12,6,8">
                <StackPanel>
                  <TextBlock Style="{StaticResource FfMainHeading}" Text="Asystent AI" Margin="0,0,8,8"/>
                  <WrapPanel>
                    <Button x:Name="BtnHint" Style="{StaticResource FfSecondaryBtn}" Content="Podpowiedz" AutomationProperties.Name="Podpowied&#x017A;" Margin="0,0,8,6" IsEnabled="False"/>
                    <Button x:Name="BtnAdHoc" Style="{StaticResource FfSecondaryBtn}" Content="Wlasne polecenie" AutomationProperties.Name="W&#x0142;asne polecenie" Margin="0,0,8,6" IsEnabled="False"/>
                    <Button x:Name="BtnCancel" Style="{StaticResource FfSecondaryBtn}" Content="Anuluj" AutomationProperties.Name="Anuluj" Margin="0,0,8,6" IsEnabled="False"/>
                    <Button x:Name="BtnWrapUp" Style="{StaticResource FfSecondaryBtn}" Content="Podsumuj spotkanie" Margin="0,0,8,6" IsEnabled="False" Visibility="Collapsed"/>
                    <Button x:Name="BtnClipboardAssist" Style="{StaticResource FfSecondaryBtn}" Content="Ze schowka" Margin="0,0,8,6" IsEnabled="False" Visibility="Collapsed"/>
                    <Button x:Name="BtnClipboardPick" AutomationProperties.Name="Wybierz akcj&#x0119; dla schowka" Style="{StaticResource FfSecondaryBtn}" Content="..." Margin="0,0,8,6" IsEnabled="False" Visibility="Collapsed"/>
                  </WrapPanel>
                </StackPanel>
              </Border>
              <Grid>
              <Border x:Name="ReadyCard" Style="{StaticResource FfMainCard}" Margin="0,0,0,12">
                <StackPanel>
                  <TextBlock x:Name="ReadyHeadline" Style="{StaticResource FfMainHeading}" Text="Gotowy do pracy w tle"/>
                  <TextBlock x:Name="ReadyDesc" Style="{StaticResource FfMainBody}" Margin="0,4,0,4"/>
                  <TextBlock x:Name="ResultsLocation" Style="{StaticResource FfMainBody}"/>
                </StackPanel>
              </Border>
              <Border x:Name="PreviewCard" Visibility="Collapsed" Style="{StaticResource FfMainCard}" BorderBrush="#B9A1FF" Margin="0,0,0,12">
                <StackPanel>
                  <WrapPanel Margin="0,0,0,4">
                    <TextBlock x:Name="PreviewHeader" Style="{StaticResource FfMainHeading}" Text="Podglad pobranej transkrypcji" Margin="0,0,8,3"/>
                    <Border Background="{DynamicResource FfMainTint}" CornerRadius="6" Padding="8,2" Margin="0,0,0,3">
                      <TextBlock x:Name="PreviewCharCount" Text="0 zn." Foreground="#5127BB" FontSize="11" FontWeight="SemiBold"/>
                    </Border>
                  </WrapPanel>
                  <TextBlock x:Name="PreviewTip" Style="{StaticResource FfMainBody}" Text="Zaznacz tekst, aby przyciac zakres" Margin="0,0,0,8"/>
                  <TextBox x:Name="PreviewTextBox" IsReadOnly="True" AcceptsReturn="True" TextWrapping="Wrap" Height="160"
                           VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled"
                           Foreground="{DynamicResource FfMainInk}" Background="#F7F8FB" BorderBrush="{DynamicResource FfMainLine}"
                           SelectionBrush="#6036D4" Padding="8" FontSize="13.5"/>
                  <WrapPanel Margin="0,10,-6,-6">
                    <Button x:Name="BtnSlice" Style="{StaticResource FfSecondaryBtn}" Content="Wyslij zaznaczenie" Margin="0,0,6,6" IsEnabled="False"/>
                    <Button x:Name="BtnComparePreview" Style="{StaticResource FfSecondaryBtn}" Content="Porownaj fragment" Margin="0,0,6,6" IsEnabled="False"/>
                    <Button x:Name="BtnRestoreSlice" Style="{StaticResource FfSecondaryBtn}" Content="Calosc" Margin="0,0,6,6" IsEnabled="False"/>
                    <Button x:Name="BtnApprove" Style="{StaticResource FfPrimaryBtn}" Content="Wyslij do OpenAI" Margin="0,0,6,6" IsEnabled="False"/>
                  </WrapPanel>
                </StackPanel>
              </Border>
              </Grid>
            </StackPanel>

            <StackPanel x:Name="SessionRail" Grid.Row="2" VerticalAlignment="Top" Visibility="Collapsed">
              <Border Style="{StaticResource FfMainCard}" Margin="0,0,0,12">
                <StackPanel>
                  <TextBlock Style="{StaticResource FfMainHeading}" Text="Sterowanie sesj&#x0105;" Margin="0,0,0,8"/>
                  <WrapPanel Margin="0,0,0,-4">
                    <Button x:Name="BtnAutoQuestions" Style="{StaticResource FfAutoQBtn}" Content="Auto pytania: wyl." IsEnabled="False" Margin="0,0,6,6"/>
                    <Button x:Name="BtnSuggestions" Style="{StaticResource FfSecondaryBtn}" Content="Sugestie" Margin="0,0,0,6" Visibility="Collapsed" AutomationProperties.Name="Sugestie na &#x017C;ywo"/>
                  </WrapPanel>
                  <TextBlock x:Name="AutoSchedule" Visibility="Collapsed" Style="{StaticResource FfMainBody}" TextWrapping="Wrap" Margin="0,6,0,0"/>
                  <StackPanel x:Name="MemoryBar" Margin="0,8,0,0" Visibility="Collapsed">
                    <CheckBox x:Name="ToggleMemory" Style="{StaticResource FfToggleSwitch}" Content="Pamiec spotkania" IsChecked="True"/>
                    <CheckBox x:Name="ToggleAutoMemory" Style="{StaticResource FfToggleSwitch}" Content="Bufor lokalny (bez OpenAI)" IsChecked="False"/>
                    <TextBlock x:Name="MemoryStatusText" Style="{StaticResource FfMainBody}" Text="0 wypowiedzi (RAM)" Margin="0,2,0,6"/>
                    <WrapPanel>
                      <Button x:Name="BtnViewMemory" Style="{StaticResource FfSecondaryBtn}" Content="Podglad osi czasu" Padding="8,3" MinHeight="28" Margin="0,0,6,6" IsEnabled="False"/>
                      <Button x:Name="BtnResetMemory" Style="{StaticResource FfSecondaryBtn}" Content="Resetuj pamiec" Padding="8,3" MinHeight="28" Margin="0,0,0,6" IsEnabled="False"/>
                    </WrapPanel>
                  </StackPanel>
                  <Expander x:Name="SessionSettings" Foreground="{DynamicResource FfMainInk}" Margin="0,5,0,0" AutomationProperties.Name="Ustawienia sesji">
                    <Expander.Header><TextBlock FontWeight="SemiBold" Text="Ustawienia sesji"/></Expander.Header>
                    <StackPanel Margin="0,8,0,0">
                      <StackPanel x:Name="AutoQuestionSettings">
                        <TextBlock Style="{StaticResource FfMainBody}" Text="Cz&#x0119;stotliwo&#x015B;&#x0107; pyta&#x0144;" Margin="0,0,0,3"/>
                        <ComboBox x:Name="AutoInterval" AutomationProperties.Name="Cz&#x0119;stotliwo&#x015B;&#x0107; pyta&#x0144; automatycznych" SelectedIndex="1" Width="82" MinHeight="26" HorizontalAlignment="Left" Margin="0,0,0,8">
                          <ComboBoxItem Content="1 min"/><ComboBoxItem Content="2 min"/><ComboBoxItem Content="5 min"/>
                        </ComboBox>
                        <TextBlock Style="{StaticResource FfMainBody}" Text="Rola" Margin="0,0,0,3"/>
                        <ComboBox x:Name="AutoRole" AutomationProperties.Name="Rola pyta&#x0144; automatycznych" SelectedIndex="0" Width="174" MinHeight="26" HorizontalAlignment="Left">
                          <ComboBoxItem Content="PM / Service Mgr"/>
                          <ComboBoxItem Content="Project Manager"/>
                          <ComboBoxItem Content="Service Manager"/>
                          <ComboBoxItem Content="Tech Lead"/>
                          <ComboBoxItem Content="Ogolna (brak roli)"/>
                        </ComboBox>
                      </StackPanel>
                      <Button x:Name="BtnExport" Style="{StaticResource FfSecondaryBtn}" Content="Eksportuj pomiary" Visibility="Collapsed" HorizontalAlignment="Left" Margin="0,8,0,0"/>
                    </StackPanel>
                  </Expander>
                </StackPanel>
              </Border>

              <Border Style="{StaticResource FfMainCard}">
                <StackPanel>
                  <TextBlock Style="{StaticResource FfMainHeading}" Text="Diagnostyka" Margin="0,0,0,8"/>
                  <Button x:Name="BtnDiagFireflies" Style="{StaticResource FfDiagPillBtn}" Margin="0,0,0,5">
                    <DockPanel>
                      <Ellipse x:Name="DiagFirefliesDot" Width="7" Height="7" Fill="#61677B" Margin="0,0,6,0" VerticalAlignment="Center"/>
                      <TextBlock x:Name="DiagFirefliesText" Text="Fireflies UIA: ..." TextWrapping="Wrap" VerticalAlignment="Center"/>
                    </DockPanel>
                  </Button>
                  <Button x:Name="BtnDiagOpenAi" Style="{StaticResource FfDiagPillBtn}" Margin="0,0,0,5">
                    <DockPanel>
                      <Ellipse x:Name="DiagOpenAiDot" Width="7" Height="7" Fill="#61677B" Margin="0,0,6,0" VerticalAlignment="Center"/>
                      <TextBlock x:Name="DiagOpenAiText" Text="OpenAI: ..." TextWrapping="Wrap" VerticalAlignment="Center"/>
                    </DockPanel>
                  </Button>
                  <Button x:Name="BtnDiagBudgetNotion" Style="{StaticResource FfDiagPillBtn}">
                    <DockPanel>
                      <Ellipse x:Name="DiagBudgetDot" Width="7" Height="7" Fill="#61677B" Margin="0,0,6,0" VerticalAlignment="Center"/>
                      <TextBlock x:Name="DiagBudgetText" Text="Budzet/Notion: ..." TextWrapping="Wrap" VerticalAlignment="Center"/>
                    </DockPanel>
                  </Button>
                </StackPanel>
              </Border>
            </StackPanel>
          </Grid>
        </StackPanel>
      </Grid>
    </ScrollViewer>

    <Border Grid.Row="1" Background="White" BorderBrush="{DynamicResource FfMainLine}" BorderThickness="0,1,0,0" Padding="12,6">
      <Grid>
        <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
        <Grid Grid.Column="0" Margin="0,0,10,0">
          <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
          <Grid Grid.Column="0" VerticalAlignment="Center">
            <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
            <Ellipse x:Name="FooterDot" Grid.Column="0" Width="8" Height="8" Fill="#6036D4" Margin="0,0,8,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="FooterStatusText" AutomationProperties.LiveSetting="Polite" Grid.Column="1" Text="Gotowy." Foreground="#32344C" FontSize="12.5" TextWrapping="Wrap" VerticalAlignment="Center" ToolTip="Gotowy."/>
          </Grid>
          <Button Grid.Column="1" x:Name="BtnFooterFix" Style="{StaticResource FfDangerBtn}" Content="" Padding="8,3" Margin="8,0,0,0" Visibility="Collapsed" VerticalAlignment="Center"/>
        </Grid>
        <StackPanel Grid.Column="1" Orientation="Horizontal">
          <Button x:Name="ToggleNavigation" Content="Menu" Style="{StaticResource FfSecondaryBtn}" ToolTip="Poka&#380; lub ukryj nawigacj&#281;" Margin="0,0,6,0"/>
          <Button x:Name="ChangeTheme" MinWidth="84" Content="Jasny" Style="{StaticResource FfSecondaryBtn}" ToolTip="Motyw okna: jasny, ciemny lub systemowy" Margin="0,0,6,0"/>
          <Button x:Name="BtnMinimizeTray" Style="{StaticResource FfSecondaryBtn}" Content="Do zasobnika" VerticalAlignment="Center"/>
        </StackPanel>
      </Grid>
    </Border>
  </Grid>
</Grid>
'@

    # Reuse the rounded dropdown templates without replacing the shell's scrollbar.
    $combo = Get-FfWpfLightControlStylesXaml
    $xaml = $xaml.Replace('__MAIN_COMBO__',$combo.Substring($combo.IndexOf('<Style TargetType="ComboBoxItem">')))
    $palette = @{
        FfMainInk=@('#1D2032','#F6F5FF'); FfMainMuted=@('#545970','#C6C4D8')
        FfMainTint=@('#EFEBFC','#332856'); FfMainLine=@('#E2E3ED','#38374D')
        MainCanvas=@('#F7F8FB','#13131E'); MainSurface=@('#FFFFFF','#1F1E2F')
        MainText=@('#32344C','#E7E5F8'); MainEdge=@('#DCDDE9','#514F69')
        MainViolet=@('#5127BB','#CEBBFF'); MainSoft=@('#EFEFF4','#343348')
        MainRim=@('#DCD4F6','#53467D'); MainSubtle=@('#61677B','#C2C0D4')
    }
    $xaml = $xaml.Replace('Background="White"','Background="#FFFFFF"').Replace('Property="Background" Value="White"','Property="Background" Value="#FFFFFF"')
    foreach ($key in $palette.Keys) {
        $hex = $palette[$key][0]
        foreach ($attr in 'Background','Foreground','TextElement.Foreground','BorderBrush','Value') {
            $xaml = $xaml.Replace(($attr + '="' + $hex + '"'), ($attr + '="{DynamicResource ' + $key + '}"'))
        }
    }
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $root = [Windows.Markup.XamlReader]::Load($reader)

    $layoutFolder = if ($IsDesktop) { 'FfAssistant-P0' } else { 'FfAssistant-Preview' }
    $layoutFile = Join-Path (Join-Path $env:LOCALAPPDATA $layoutFolder) 'main-layout.json'
    $prefs = @{ Hidden=$false; Theme='light'; Order=@(); Render=$null }
    try {
        if ([IO.File]::Exists($layoutFile)) {
            $saved = [IO.File]::ReadAllText($layoutFile) | ConvertFrom-Json
            $prefs.Hidden = ($saved.hidden -eq $true)
            if ($saved.theme -in @('light','dark','system')) { $prefs.Theme = $saved.theme }
            $prefs.Order = @($saved.order | Where-Object { $_ -is [string] -and $_ -match '^[a-z0-9_-]{1,100}$' } | Select-Object -Unique -First 100)
        }
    } catch { }
    $saveLayout = {
        try {
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($layoutFile))
            $json = @{hidden=$prefs.Hidden;theme=$prefs.Theme;order=$prefs.Order} | ConvertTo-Json -Compress
            [IO.File]::WriteAllText($layoutFile,$json)
        } catch { $root.FindName('FooterStatusText').Text = 'Nie zapisano ustawienia widoku.' }
    }.GetNewClosure()
    if ($OnOrderChanged) { & $OnOrderChanged $prefs.Order }
    $themeBtn = $root.FindName('ChangeTheme')
    $applyPalette = {
        $dark = $prefs.Theme -eq 'dark'
        if ($prefs.Theme -eq 'system') {
            $dark = [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize','AppsUseLightTheme',1) -eq 0
        }
        foreach ($key in $palette.Keys) { $root.Resources[$key] = New-FfWpfBrush $palette[$key][[int]$dark] }
        $panelBrush = [Windows.Media.LinearGradientBrush]::new()
        $panelBrush.GradientStops.Add([Windows.Media.GradientStop]::new($root.Resources['FfMainTint'].Color,0))
        $panelBrush.GradientStops.Add([Windows.Media.GradientStop]::new($root.Resources['MainSurface'].Color,0.65))
        $panelBrush.Freeze()
        $root.Resources['StudioPanel'] = $panelBrush
        $themeBtn.Content = @{light='Jasny';dark='Ciemny';system='System'}[$prefs.Theme]
    }.GetNewClosure()
    & $applyPalette
    $themeBtn.Add_Click({
        $prefs.Theme = @{light='dark';dark='system';system='light'}[$prefs.Theme]
        & $applyPalette
        & $saveLayout
    }.GetNewClosure())
    if ($env:FF_PRIVATE_DISPLAY -eq '1') { $root.FindName('PrivateBadge').Visibility = 'Visible' }
    $mainBrandBadge = $root.FindName('MainBrandBadge')
    $modeBadgeTb = $root.FindName('ModeBadgeText')
    $connBadge = $root.FindName('ConnBadge')
    $connDot = $root.FindName('ConnDot')
    $connText = $root.FindName('ConnText')
    $headerSubtitle = $root.FindName('HeaderSubtitle')
    $btnCommands = $root.FindName('BtnCommands')
    $btnApiKey = $root.FindName('BtnApiKey')
    $btnApiKeyInner = $root.FindName('BtnApiKeyInner')
    $apiKeyDot = $root.FindName('ApiKeyDot')
    $btnEmotion = $root.FindName('BtnEmotion')
    $calendarButton = $root.FindName('BtnCalendar')
    if ($OnCalendar) { $calendarButton.Add_Click({ & $OnCalendar }.GetNewClosure()) }
    else { $calendarButton.Visibility = [Windows.Visibility]::Collapsed }
    $btnCoach = $root.FindName('BtnCoach')
    if ($null -ne $btnCoach) {
        if ($OnCoach) {
            $btnCoach.Visibility = [System.Windows.Visibility]::Visible
            $btnCoach.Add_Click({ & $OnCoach }.GetNewClosure())
        } else {
            $btnCoach.Visibility = [System.Windows.Visibility]::Collapsed
        }
    }
    $btnKnowledge = $root.FindName('BtnKnowledge')
    $btnSettings = $root.FindName('BtnSettings')
    if ($null -ne $btnSettings) {
        if ($OnSettings) { $btnSettings.Add_Click({ & $OnSettings }.GetNewClosure()) }
    }
    $btnProductivity = $root.FindName('BtnProductivity')
    if ($null -ne $btnProductivity) {
        if ($IsDesktop -and $OnProductivity) {
            $btnProductivity.Visibility = [System.Windows.Visibility]::Visible
            $btnProductivity.Add_Click({ & $OnProductivity }.GetNewClosure())
        } else { $btnProductivity.Visibility = [System.Windows.Visibility]::Collapsed }
    }
    $suggest = $root.FindName('BtnSuggestions')
    if ($null -ne $suggest) {
        if ($IsDesktop -and $OnSuggestions) {
            $suggest.Visibility = [System.Windows.Visibility]::Visible
            $menu = New-Object System.Windows.Controls.ContextMenu
            # FF-119: restored from suggestion-profile.json; every change is saved at once.
            $suggestionSettings = @{ Profile = (Read-FfSuggestionProfile); Refresh = $null }
            $suggestionSettings.Seconds = [int]$suggestionSettings.Profile.seconds
            $categoryItems = @{}
            $optionItems = New-Object System.Collections.ArrayList
            $fieldLabels = [ordered]@{
                level = [ordered]@{ Header = 'Poziom'; off = ('Wy' + [char]0x0142 + [char]0x0105 + 'czone'); offer = ('Propozycja (wysy' + [char]0x0142 + 'a po klikni' + [char]0x0119 + 'ciu)'); auto = ('Automatycznie (wysy' + [char]0x0142 + 'a od razu)') }
                threshold = [ordered]@{ Header = ('Pr' + [char]0x00F3 + 'g'); strict = ('Ostro' + [char]0x017C + 'ny (tylko pytania i pro' + [char]0x015B + 'by)'); balanced = ('Zr' + [char]0x00F3 + 'wnowa' + [char]0x017C + 'ony'); sensitive = ('Czu' + [char]0x0142 + 'y (wi' + [char]0x0119 + 'cej propozycji)') }
                detail = [ordered]@{ Header = ('Szczeg' + [char]0x00F3 + [char]0x0142 + 'owo' + [char]0x015B + [char]0x0107); brief = ('Kr' + [char]0x00F3 + 'tko'); standard = 'Standardowo'; detailed = ('Szczeg' + [char]0x00F3 + [char]0x0142 + 'owo') }
                language = [ordered]@{ Header = ('J' + [char]0x0119 + 'zyk'); auto = 'Jak w rozmowie'; pl = 'Polski'; en = 'Angielski'; fr = 'Francuski' }
            }
            $levelShort = @{ off = ('wy' + [char]0x0142 + [char]0x0105 + 'czone'); offer = 'propozycja'; auto = 'automatycznie' }
            $catLabels = [ordered]@{
                question = 'Pytania'
                risk = 'Ryzyka'
                action = 'Decyzje i terminy'
                conflict = ('Rozbie' + [char]0x017C + 'no' + [char]0x015B + 'ci')
                reply = 'Pytanie do mnie'
                language = ('Wsparcie j' + [char]0x0119 + 'zykowe')
                negotiation = 'Negocjacje i zakres'
                english = ('Wsparcie EN na ' + [char]0x017C + 'ywo (opcja OFF dom.)')
            }
            # Each category: its own level, threshold, detail and language (FF-119). The category item is
            # checked when its level is not 'off'; changes apply from the next start of suggestions.
            foreach ($entry in $catLabels.GetEnumerator()) {
                $item = New-Object System.Windows.Controls.MenuItem
                $item.Tag = $entry.Value
                $catKey = $entry.Key
                foreach ($fEntry in $fieldLabels.GetEnumerator()) {
                    $group = New-Object System.Windows.Controls.MenuItem
                    $group.Header = $fEntry.Value.Header
                    foreach ($oEntry in $fEntry.Value.GetEnumerator()) {
                        if ($oEntry.Key -ceq 'Header') { continue }
                        $opt = New-Object System.Windows.Controls.MenuItem
                        $opt.Header = $oEntry.Value
                        $opt.Tag = @{ Category = $catKey; Field = $fEntry.Key; Value = $oEntry.Key }
                        $opt.Add_Click({
                            param($sender, $e)
                            $t = $sender.Tag
                            $suggestionSettings.Profile.categories[$t.Category][$t.Field] = $t.Value
                            [void](Save-FfSuggestionProfile $suggestionSettings.Profile)
                            & $suggestionSettings.Refresh
                        }.GetNewClosure())
                        [void]$optionItems.Add($opt)
                        [void]$group.Items.Add($opt)
                    }
                    [void]$item.Items.Add($group)
                }
                $categoryItems[$catKey] = $item
                [void]$menu.Items.Add($item)
            }
            $period = New-Object System.Windows.Controls.MenuItem
            $periodPrefix = 'Odst' + [char]0x0119 + 'p odczytu'
            foreach ($s in @(2, 30, 60, 180)) {
                $item = New-Object System.Windows.Controls.MenuItem
                $item.Header = if ($s -eq 2) { "2 s (pasywny)" } else { "$s s" }
                $secVal = $s
                $item.Add_Click({
                    $suggestionSettings.Seconds = $secVal
                    $suggestionSettings.Profile.seconds = $secVal
                    [void](Save-FfSuggestionProfile $suggestionSettings.Profile)
                    & $suggestionSettings.Refresh
                }.GetNewClosure())
                [void]$period.Items.Add($item)
            }
            [void]$menu.Items.Add($period)
            $suggestionSettings.Refresh = {
                $p = $suggestionSettings.Profile
                foreach ($k in @($categoryItems.Keys)) {
                    $lvl = [string]$p.categories[$k].level
                    $categoryItems[$k].Header = ([string]$categoryItems[$k].Tag + ': ' + $levelShort[$lvl])
                    $categoryItems[$k].IsChecked = ($lvl -cne 'off')
                }
                foreach ($o in $optionItems) {
                    $o.IsChecked = ([string]$p.categories[$o.Tag.Category][$o.Tag.Field] -ceq $o.Tag.Value)
                }
                $period.Header = ($periodPrefix + ' (' + $suggestionSettings.Seconds + ' s)')
            }.GetNewClosure()
            & $suggestionSettings.Refresh
            $suggestionArgs = {
                $p = $suggestionSettings.Profile
                $on = @($categoryItems.Keys | Where-Object { [string]$p.categories[$_].level -cne 'off' })
                $autoCount = @($on | Where-Object { [string]$p.categories[$_].level -ceq 'auto' }).Count
                return @(($on -join ','), (ConvertTo-FfSuggestionProfileArg $p), $autoCount)
            }.GetNewClosure()
            $actionLabels = [ordered]@{
                local = 'Rozpocznij lokalnie'
                paid = ('Rozpocznij z OpenAI' + [char]0x2026)
                notion = ('Rozpocznij z OpenAI i Notion' + [char]0x2026)
                pause = 'Pauza'
                resume = ('Wzn' + [char]0x00F3 + 'w')
                mute = ('Wycisz ostatni' + [char]0x0105 + ' kategori' + [char]0x0119)
                helpful = 'Ostatnia sugestia pomocna'
                unhelpful = 'Ostatnia sugestia nieprzydatna'
                stats = 'Statystyki odczytu i diagnostyka'
                'health-repair' = 'Napraw czytnik'
                'health-export' = 'Eksportuj raport JSON i HTML'
                stop = 'Zatrzymaj sugestie'
            }
            foreach ($entry in $actionLabels.GetEnumerator()) {
                $item = New-Object System.Windows.Controls.MenuItem
                $item.Header = $entry.Value
                $action = $entry.Key
                $item.Add_Click({
                    $a = & $suggestionArgs
                    & $OnSuggestions $action $suggestionSettings.Seconds $a[0] $a[1] $a[2]
                }.GetNewClosure())
                [void]$menu.Items.Add($item)
            }
            [void]$menu.Items.Add((New-Object System.Windows.Controls.Separator))
            $extraProdActions = [ordered]@{
                closing_30 = 'Domykanie: ustaw T-5/2 min (30 min)'
                closing_check = ('Domykanie: sprawd' + [char]0x017A + ' luki teraz')
                productivity_open = ('Panel produktywno' + [char]0x015B + 'ci' + [char]0x2026)
            }
            foreach ($pEntry in $extraProdActions.GetEnumerator()) {
                $pItem = New-Object System.Windows.Controls.MenuItem
                $pItem.Header = $pEntry.Value
                $pAct = $pEntry.Key
                $pItem.Add_Click({
                    $a = & $suggestionArgs
                    & $OnSuggestions $pAct $suggestionSettings.Seconds $a[0] $a[1] $a[2]
                }.GetNewClosure())
                [void]$menu.Items.Add($pItem)
            }
            $suggest.ContextMenu = $menu
            $suggest.Add_Click({ $menu.PlacementTarget = $suggest; $menu.IsOpen = $true }.GetNewClosure())
        } else {
            $suggest.Visibility = [System.Windows.Visibility]::Collapsed
        }
    }
    $btnMinimizeTray = $root.FindName('BtnMinimizeTray')
    $btnDiagFireflies = $root.FindName('BtnDiagFireflies')
    $diagFirefliesDot = $root.FindName('DiagFirefliesDot')
    $diagFirefliesText = $root.FindName('DiagFirefliesText')
    $btnDiagOpenAi = $root.FindName('BtnDiagOpenAi')
    $diagOpenAiDot = $root.FindName('DiagOpenAiDot')
    $diagOpenAiText = $root.FindName('DiagOpenAiText')
    $btnDiagBudgetNotion = $root.FindName('BtnDiagBudgetNotion')
    $diagBudgetDot = $root.FindName('DiagBudgetDot')
    $diagBudgetText = $root.FindName('DiagBudgetText')
    $btnSession = $root.FindName('BtnSessionToggle')
    $cmdSectionLabel = $root.FindName('CmdSectionLabel')
    $cmbWorkProfile = $root.FindName('CmbWorkProfile')
    $cmbCategoryFilter = $root.FindName('CmbCategoryFilter')
    $btnFavFilter = $root.FindName('BtnFavFilter')
    $btnQuickMenu = $root.FindName('BtnQuickMenu')
    $activeCmdHint = $root.FindName('ActiveCmdHint')
    $privacyModeText = $root.FindName('PrivacyModeText')
    $settings = $root.FindName('SessionSettings')
    $toggleFast = $root.FindName('ToggleFastMode')
    $pillsPanel = $root.FindName('CommandPillsPanel')
    $mainShell = $root.FindName('MainShell')
    $navigation = $root.FindName('MainNavigation')
    $navItems = $root.FindName('MainNavItems')
    $workspace = $root.FindName('MainWorkspace')
    $workspaceLayout = $root.FindName('WorkspaceLayout')
    $sessionRail = $root.FindName('SessionRail')
    $studioAssistant = $root.FindName('StudioAssistant')
    $mainScrollView = $root.FindName('MainScroll')
    # Side navigation stays in view and fills the window height: it lives inside MainScroll, so it is
    # shifted by the scroll offset (render transform, no layout pass) and stretched to the viewport.
    $navShift = New-Object Windows.Media.TranslateTransform
    $navigation.RenderTransform = $navShift
    [Windows.Controls.Panel]::SetZIndex($navigation, 1)
    $pinNavigation = {
        $sidebar = [Windows.Controls.Grid]::GetColumn($navigation) -eq 0
        $navShift.Y = if ($sidebar) { $mainScrollView.VerticalOffset } else { 0 }
        $navigation.MinHeight = if ($sidebar) { [Math]::Max(0, $mainScrollView.ViewportHeight) } else { 0 }
    }.GetNewClosure()
    if ($null -ne $mainScrollView) { $mainScrollView.Add_ScrollChanged({ & $pinNavigation }.GetNewClosure()) }
    # Move the existing controls in DIP-based breakpoints without reparenting or resetting focus.
    $layoutMain = {
        param([double]$width)
        $navigation.Visibility = if ($prefs.Hidden) { 'Collapsed' } else { 'Visible' }
        $hasSidebar = !$prefs.Hidden -and $width -ge 720
        $hasRail = $width -ge 960
        $navWidth = if ($hasSidebar) { 174 } else { 0 }
        $mainShell.ColumnDefinitions[0].Width = [Windows.GridLength]::new($navWidth)
        $navItems.ItemWidth = if ($hasSidebar) { 149 } else { [double]::NaN }
        $navigation.BorderThickness = if ($hasSidebar) { [Windows.Thickness]::new(0,0,1,0) } else { [Windows.Thickness]::new(0,0,0,1) }
        [Windows.Controls.Grid]::SetColumn($navigation, $(if ($hasSidebar) { 0 } else { 1 }))
        [Windows.Controls.Grid]::SetRow($workspace, $(if ($hasSidebar) { 0 } else { 1 }))
        if ($null -ne $mainScrollView) { & $pinNavigation }
        # Keep the protected answer in its own window. Reflow only the existing actions and preview.
        $split = ($width - $navWidth) -ge 860
        $railWidth = if ($split) { [Math]::Floor(($width - $navWidth - 64) * 0.42) } else { 0 }
        $railGap = if ($split) { 16 } else { 0 }
        [Windows.Controls.Grid]::SetRow($studioAssistant, [int](!$split))
        [Windows.Controls.Grid]::SetColumn($studioAssistant, $(if ($split) { 2 } else { 0 }))

        $workspaceLayout.ColumnDefinitions[1].Width = [Windows.GridLength]::new($railGap)
        $workspaceLayout.ColumnDefinitions[2].Width = [Windows.GridLength]::new($railWidth)
        [Windows.Controls.Grid]::SetColumn($sessionRail, $(if ($hasRail) { 2 } else { 0 }))
        [Windows.Controls.Grid]::SetRow($sessionRail, $(if ($hasRail) { 0 } else { 2 }))
        [Windows.Controls.Grid]::SetRowSpan($sessionRail, $(if ($hasRail) { 2 } else { 1 }))
        $tilesWidth = $width - $navWidth - $railGap - $railWidth - 82
        $pillsPanel.Columns = if ($tilesWidth -ge 460 -and ($split -or $tilesWidth -ge 540)) { 3 } elseif ($tilesWidth -ge 320) { 2 } else { 1 }
    }.GetNewClosure()
    $root.Add_SizeChanged({
        param($sender,$eventArgs)
        if ($eventArgs.WidthChanged) { & $layoutMain $eventArgs.NewSize.Width }
    }.GetNewClosure())
    $root.FindName('ToggleNavigation').Add_Click({
        $prefs.Hidden = !$prefs.Hidden
        & $layoutMain $root.ActualWidth
        & $saveLayout
    }.GetNewClosure())
    $btnHint = $root.FindName('BtnHint')
    $btnAdHoc = $root.FindName('BtnAdHoc')
    $btnClipboardAssist = $root.FindName('BtnClipboardAssist')
    $btnClipboardPick = $root.FindName('BtnClipboardPick')
    $btnWrapUp = $root.FindName('BtnWrapUp')
    $btnAutoQuestions = $root.FindName('BtnAutoQuestions')
    $autoInterval = $root.FindName('AutoInterval')
    $autoRole = $root.FindName('AutoRole')
    $autoSchedule = $root.FindName('AutoSchedule')
    $memoryBar = $root.FindName('MemoryBar')
    $toggleMemory = $root.FindName('ToggleMemory')
    $toggleAutoMemory = $root.FindName('ToggleAutoMemory')
    $memoryStatusText = $root.FindName('MemoryStatusText')
    $btnViewMemory = $root.FindName('BtnViewMemory')
    $btnResetMemory = $root.FindName('BtnResetMemory')
    $btnCancel = $root.FindName('BtnCancel')
    $readyCard = $root.FindName('ReadyCard')
    $readyHeadline = $root.FindName('ReadyHeadline')
    $readyDesc = $root.FindName('ReadyDesc')
    $resultsLocation = $root.FindName('ResultsLocation')
    $previewCard = $root.FindName('PreviewCard')
    $previewHeader = $root.FindName('PreviewHeader')
    $previewCharCount = $root.FindName('PreviewCharCount')
    $previewTip = $root.FindName('PreviewTip')
    $previewBox = $root.FindName('PreviewTextBox')
    $btnSlice = $root.FindName('BtnSlice')
    $btnComparePreview = $root.FindName('BtnComparePreview')
    $btnRestoreSlice = $root.FindName('BtnRestoreSlice')
    $btnApprove = $root.FindName('BtnApprove')
    $footerDot = $root.FindName('FooterDot')
    $footerStatus = $root.FindName('FooterStatusText')
    $btnFooterFix = $root.FindName('BtnFooterFix')
    $btnExport = $root.FindName('BtnExport')

    Set-FfBrandBadge -Badge $mainBrandBadge
    if ($null -ne $btnApiKeyInner) {
        $keyIco = New-FfWpfIconPath -Name 'key' -Size 12 -BrushHex '#5127BB'
        if ($null -ne $keyIco) {
            $keyIco.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
            [void]$btnApiKeyInner.Children.Insert(1, $keyIco)
        }
    }

    # Set crisp Polish Unicode text and Fireflies icons cleanly from ASCII source
    $modeBadgeTb.Text = switch ($ModeBadgeText) {
        'Desktop Live' { 'Na ' + [char]0x017C + 'ywo' }
        'Desktop Demo' { 'Demo offline' }
        default { $ModeBadgeText }
    }
    if ($IsDesktop) { $StartLabel = 'Rozpocznij sesj' + [char]0x0119 }
    $headerSubtitle.Text = 'Asystent spotka' + [char]0x0144
    $cmdSectionLabel.Text = 'Szybkie polecenia'
    $toggleFast.Content = 'Tryb szybki'
    if (-not $IsDesktop) { $root.FindName('ManualModeCard').Visibility = [Windows.Visibility]::Collapsed }
    Set-FfWpfBtnIconText -Button $btnCommands -IconName 'sliders' -Text 'Polecenia' -UseButtonForeground -IconSize 14
    Set-FfWpfBtnIconText -Button $btnEmotion -IconName 'wave' -Text 'Ton' -UseButtonForeground -IconSize 14
    Set-FfWpfBtnIconText -Button $btnKnowledge -IconName 'book' -Text 'Wiedza' -UseButtonForeground -IconSize 14
    if ($null -ne $btnSettings) {
        Set-FfWpfBtnIconText -Button $btnSettings -IconName 'gear' -Text 'Ustawienia' -UseButtonForeground -IconSize 14
        [Windows.Automation.AutomationProperties]::SetName($btnSettings, 'Ustawienia')
        $btnSettings.ToolTip = 'Sterowanie sesja, klucze API i diagnostyka polaczen'
    }
    if ($null -ne $btnProductivity) {
        Set-FfWpfBtnIconText -Button $btnProductivity -IconName 'check' -Text ('Produktywno' + [char]0x015B + [char]0x0107) -UseButtonForeground -IconSize 14
        [Windows.Automation.AutomationProperties]::SetName($btnProductivity, ('Produktywno' + [char]0x015B + [char]0x0107))
        $btnProductivity.ToolTip = ('Zobowi' + [char]0x0105 + 'zania, ryzyka, follow-up, EN Coach, ocena spotkania i domykanie')
    }
    if ($null -ne $suggest) {
        Set-FfWpfBtnIconText -Button $suggest -IconName 'sparkles' -Text 'Sugestie' -UseButtonForeground -IconSize 11.5
        $suggest.ToolTip = ('Automatyczne sugestie na ' + [char]0x017C + 'ywo oraz alarm domykania spotkania')
    }
    Set-FfWpfBtnIconText -Button $calendarButton -IconName 'calendar' -Text 'Kalendarz' -UseButtonForeground -IconSize 14
    if ($null -ne $btnCoach) {
        Set-FfWpfBtnIconText -Button $btnCoach -IconName 'sparkles' -Text 'Coach' -UseButtonForeground -IconSize 14
        [Windows.Automation.AutomationProperties]::SetName($btnCoach, 'Coach')
        $btnCoach.ToolTip = ('Otw' + [char]0x00F3 + 'rz Executive Communication Coach (analiza audio, dykcja, EN i trening)')
    }
    Set-FfWpfBtnIconText -Button $btnMinimizeTray -IconName 'tray' -Text 'Do zasobnika' -UseButtonForeground -IconSize 14
    [Windows.Automation.AutomationProperties]::SetName($btnMinimizeTray, 'Do zasobnika')
    [Windows.Automation.AutomationProperties]::SetName($calendarButton, 'Kalendarz')
    $btnEmotion.ToolTip = 'Analiza tonu wypowiedzi (opt-in)'
    $btnKnowledge.ToolTip = 'Przegl' + [char]0x0105 + 'darka notatek Notion (tylko odczyt)'
    Set-FfWpfBtnIconText -Button $btnHint -IconName 'sparkles' -Text ('Podpowied' + [char]0x017A) -UseButtonForeground -IconSize 13
    Set-FfWpfBtnIconText -Button $btnAdHoc -IconName 'chat' -Text ('W' + [char]0x0142 + 'asne polecenie') -UseButtonForeground -IconSize 12.5
    $btnAutoQuestions.ToolTip = if ($ModeBadgeText -eq 'Desktop Demo') {
        'Symulacja: bez wysy' + [char]0x0142 + 'ki do OpenAI.'
    } else {
        'Po osobnej zgodzie asystent wysy' + [char]0x0142 + 'a fragmenty rozmowy do OpenAI bez podgl' + [char]0x0105 + 'du.'
    }
    $btnAdHoc.ToolTip = ('Jednorazowe w' + [char]0x0142 + 'asne pytanie (skr' + [char]0x00F3 + 't na karcie: Ctrl+Alt+Q, Enter wysy' + [char]0x0142 + 'a)')
    if ($null -ne $btnClipboardAssist) {
        $btnClipboardAssist.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnClipboardAssist -IconName 'copy' -Text 'Ze schowka' -UseButtonForeground -IconSize 12
        $btnClipboardAssist.ToolTip = ('Przetw' + [char]0x00F3 + 'rz tekst ze schowka lub zaznaczenia poza spotkaniem')
    }
    if ($null -ne $btnClipboardPick) {
        $btnClipboardPick.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnClipboardPick -IconName 'sliders' -Text 'Akcja...' -UseButtonForeground -IconSize 14
        $btnClipboardPick.ToolTip = ('Wybierz konkretn' + [char]0x0105 + ' akcj' + [char]0x0119 + ' lub wpisz pytanie dla tekstu ze schowka')
    }
    if ($null -ne $btnWrapUp) {
        $btnWrapUp.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        Set-FfWpfBtnIconText -Button $btnWrapUp -IconName 'book' -Text 'Podsumuj spotkanie' -UseButtonForeground -IconSize 12
        $btnWrapUp.ToolTip = ('Wygeneruj podsumowanie spotkania (MoM), Action Items i szkic maila follow-up')
    }
    if ($null -ne $memoryBar) {
        $memoryBar.Visibility = if ($IsDesktop) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    }
    if ($null -ne $toggleMemory) {
        $toggleMemory.Content = ('Pami' + [char]0x0119 + [char]0x0107 + ' spotkania')
    }
    if ($null -ne $toggleAutoMemory) {
        $toggleAutoMemory.Content = 'Bufor lokalny (bez OpenAI)'
        $toggleAutoMemory.ToolTip = ('Co 2 min lokalnie pobiera now' + [char]0x0105 + ' tre' + [char]0x015B + [char]0x0107 + ' z Fireflies wy' + [char]0x0142 + [char]0x0105 + 'cznie do pami' + [char]0x0119 + 'ci RAM (bez OpenAI). Mo' + [char]0x017C + 'e na chwil' + [char]0x0119 + ' rozwin' + [char]0x0105 + [char]0x0107 + ' panel Fireflies.')
    }
    if ($null -ne $btnViewMemory) {
        Set-FfWpfBtnIconText -Button $btnViewMemory -IconName 'book' -Text ('Podgl' + [char]0x0105 + 'd osi czasu') -UseButtonForeground -IconSize 14
    }
    if ($null -ne $btnResetMemory) {
        Set-FfWpfBtnIconText -Button $btnResetMemory -IconName 'undo' -Text ('Resetuj pami' + [char]0x0119 + [char]0x0107) -UseButtonForeground -IconSize 14
    }
    Set-FfWpfBtnIconText -Button $btnCancel -IconName 'close' -Text 'Anuluj' -UseButtonForeground -IconSize 11.5
    Set-FfWpfBtnIconText -Button $btnSession -IconName 'play' -Text $StartLabel -UseButtonForeground -IconSize 11.5
    [Windows.Automation.AutomationProperties]::SetName($btnSession, $StartLabel)
    $previewHeader.Text = 'Podgl' + [char]0x0105 + 'd pobranej transkrypcji'
    $previewTip.Text = 'Zaznacz tekst, aby wys' + [char]0x0142 + 'a' + [char]0x0107 + ' tylko wycinek'
    Set-FfWpfBtnIconText -Button $btnSlice -IconName 'copy' -Text ('Wy' + [char]0x015B + 'lij zaznaczenie') -UseButtonForeground -IconSize 12
    $btnComparePreview.Content = 'Por' + [char]0x00F3 + 'wnaj fragment'
    Set-FfWpfBtnIconText -Button $btnRestoreSlice -IconName 'undo' -Text ('Ca' + [char]0x0142 + 'o' + [char]0x015B + [char]0x0107) -UseButtonForeground -IconSize 12
    Set-FfWpfBtnIconText -Button $btnApprove -IconName 'send' -Text $ApproveLabel -UseButtonForeground -IconSize 12.5
    Set-FfWpfBtnIconText -Button $btnExport -IconName 'folder' -Text 'Eksportuj pomiary' -UseButtonForeground -IconSize 12
    if ($HasExport) { $btnExport.Visibility = [System.Windows.Visibility]::Visible }
    if (-not $IsDesktop) {
        $root.FindName('AutoQuestionSettings').Visibility = [System.Windows.Visibility]::Collapsed
        if (-not $HasExport) { $settings.Visibility = [System.Windows.Visibility]::Collapsed }
    }

    $ctx = [pscustomobject]@{
        Connected = $false
        Busy = $false
        FastMode = $false
        StartLabel = $StartLabel
        AllCommands = @()
        Commands = @()
        ActiveCommandId = ''
        WorkProfile = 'all'
        CategoryFilter = 'all'
        FavoritesOnly = $false
        SuppressFilterEvents = $false
        SuppressToggle = $false
        ForcePreview = $false
        LastConnected = $null
        LastBusy = $null
        LivePaused = $false
        AudioMuted = $false
        AwaitingApproval = $false
        StatusErr = $false
        LastHasApiKey = $null
        LastReadyKey = ''
        LastStatusKind = ''
        LastShowPreview = $null
        PendingPreviewReveal = $null
        LastDiagKey = ''
        LastFooterFixKey = ''
        FooterFixActionId = ''
        FirefliesDiagActionId = 'fireflies_launch'
        OpenAiDiagActionId = 'open_api_key'
        BudgetDiagActionId = 'open_budget_config'
    }

    $applyDiodeUi = {
        param($Btn, $Dot, $Tb, $Info)
        if ($null -eq $Info -or $null -eq $Btn) { return '' }
        $lvl = if ($Info.PSObject.Properties['Level']) { [string]$Info.Level } else { 'idle' }
        $lbl = if ($Info.PSObject.Properties['Label']) { [string]$Info.Label } else { '' }
        $dtl = if ($Info.PSObject.Properties['Detail']) { [string]$Info.Detail } else { '' }
        $act = if ($Info.PSObject.Properties['ActionId']) { [string]$Info.ActionId } else { '' }
        if ($lbl -and $Tb.Text -cne $lbl) { $Tb.Text = $lbl }
        [Windows.Automation.AutomationProperties]::SetName($Btn, $Tb.Text)
        if ([string]$Btn.ToolTip -cne $dtl) { $Btn.ToolTip = $dtl }
        switch ($lvl) {
            'ok' {
                $Dot.Fill = New-FfWpfBrush '#0F7A3E'
                $Btn.Background = New-FfWpfBrush '#EAF7EF'
                $Btn.BorderBrush = New-FfWpfBrush '#BFE6CD'
                $Btn.Foreground = New-FfWpfBrush '#0F7A3E'
            }
            'warn' {
                $Dot.Fill = New-FfWpfBrush '#8A5000'
                $Btn.Background = New-FfWpfBrush '#FFF6E6'
                $Btn.BorderBrush = New-FfWpfBrush '#F6D69C'
                $Btn.Foreground = New-FfWpfBrush '#8A5000'
            }
            'err' {
                $Dot.Fill = New-FfWpfBrush '#B4232A'
                $Btn.Background = New-FfWpfBrush '#FDEEEE'
                $Btn.BorderBrush = New-FfWpfBrush '#F4C4C4'
                $Btn.Foreground = New-FfWpfBrush '#B4232A'
            }
            default {
                $Dot.Fill = New-FfWpfBrush '#61677B'
                $Btn.Background = New-FfWpfBrush '#FFFFFF'
                $Btn.BorderBrush = New-FfWpfBrush '#DCDDE9'
                $Btn.Foreground = New-FfWpfBrush '#545970'
            }
        }
        return $act
    }.GetNewClosure()

    $tileStyle = $root.FindResource('FfMainTile')
    $dangerBtnStyle = $root.FindResource('FfDangerBtn')
    $primaryBtnStyle = $root.FindResource('FfPrimaryBtn')
    $secondaryBtnStyle = $root.FindResource('FfSecondaryBtn')

    $refreshReadyCopy = {
        if ($IsDesktop) {
            $privacyModeText.Visibility = 'Visible'
            $privacyModeText.Text = if ($ModeBadgeText -eq 'Desktop Demo') {
                'Demo: bez po' + [char]0x0142 + [char]0x0105 + 'czenia z OpenAI i Fireflies.'
            } elseif ($ctx.FastMode) {
                'R' + [char]0x0119 + 'czne podpowiedzi (tryb szybki): wysy' + [char]0x0142 + 'ka fragmentu transkrypcji do OpenAI bez podgl' + [char]0x0105 + 'du.'
            } else {
                'R' + [char]0x0119 + 'czne podpowiedzi (tryb podgl' + [char]0x0105 + 'du): sprawdzasz fragment transkrypcji przed wys' + [char]0x0142 + 'aniem do OpenAI.'
            }
        } else {
            $privacyModeText.Visibility = [System.Windows.Visibility]::Collapsed
        }
        if ($ctx.Connected) {
            $readyHeadline.Text = if ($IsDesktop -and -not $ctx.FastMode) { 'Podgl' + [char]0x0105 + 'd rozmowy' } else { 'Wyniki na ' + [char]0x017C + 'ywo' }
            $readyDesc.Text = if ($IsDesktop -and -not $ctx.FastMode) {
                'Wybierz polecenie i naci' + [char]0x015B + 'nij Podpowied' + [char]0x017A + ', aby sprawdzi' + [char]0x0107 + ' pobrany fragment.'
            } else {
                'Wybierz polecenie i naci' + [char]0x015B + 'nij Podpowied' + [char]0x017A + ' lub u' + [char]0x017C + 'yj skr' + [char]0x00F3 + 'tu.'
            }
        } else {
            $readyHeadline.Text = 'Akcje dost' + [char]0x0119 + 'pne po rozpocz' + [char]0x0119 + 'ciu sesji'
            $readyDesc.Text = 'Po starcie skr' + [char]0x00F3 + 'ty dzia' + [char]0x0142 + 'aj' + [char]0x0105 + ' tak' + [char]0x017C + 'e w tle.'
        }
        $resultsLocation.Text = 'Odpowied' + [char]0x017A + ' pojawia si' + [char]0x0119 + ' na karcie lub w oknie wyniku, zgodnie z ustawieniami polecenia.'
    }.GetNewClosure()

    $syncFilterCombos = {
        param([object[]]$AllDefs)
        if ($null -eq $cmbWorkProfile -or $null -eq $cmbCategoryFilter) { return }
        $ctx.SuppressFilterEvents = $true
        try {
            $wps = New-Object System.Collections.ArrayList
            $cats = New-Object System.Collections.ArrayList
            $wpSeen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
            $catSeen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
            foreach ($sWp in @('all', 'meeting', 'sales', 'delivery', 'executive')) { if ($wpSeen.Add($sWp)) { [void]$wps.Add($sWp) } }
            $catOgolne = 'og' + [char]0x00F3 + 'lne'
            $catJezyk = 'j' + [char]0x0119 + 'zyk'
            foreach ($sCat in @('all', $catOgolne, 'podsumowanie', 'ryzyko', $catJezyk, 'notion', 'ton')) { if ($catSeen.Add($sCat)) { [void]$cats.Add($sCat) } }
            foreach ($d in @($AllDefs)) {
                if ($null -eq $d) { continue }
                if ($d.PSObject.Properties['WorkProfile'] -and -not [string]::IsNullOrWhiteSpace([string]$d.WorkProfile)) {
                    $w = ([string]$d.WorkProfile).Trim(); if ($wpSeen.Add($w)) { [void]$wps.Add($w) }
                }
                if ($d.PSObject.Properties['Category'] -and -not [string]::IsNullOrWhiteSpace([string]$d.Category)) {
                    $c = ([string]$d.Category).Trim(); if ($catSeen.Add($c)) { [void]$cats.Add($c) }
                }
            }
            $cmbWorkProfile.Items.Clear()
            foreach ($w in $wps) {
                $it = New-Object Windows.Controls.ComboBoxItem
                $it.Tag = $w
                $it.Content = if ($w -ieq 'all') { 'Profil: wszystkie' } else { $w }
                [void]$cmbWorkProfile.Items.Add($it)
            }
            $wpSel = 0
            for ($wi = 0; $wi -lt $cmbWorkProfile.Items.Count; $wi++) {
                if ([string]$cmbWorkProfile.Items[$wi].Tag -ieq $ctx.WorkProfile) { $wpSel = $wi; break }
            }
            $cmbWorkProfile.SelectedIndex = $wpSel

            $cmbCategoryFilter.Items.Clear()
            foreach ($c in $cats) {
                $it = New-Object Windows.Controls.ComboBoxItem
                $it.Tag = $c
                $it.Content = if ($c -ieq 'all') { 'Kat.: wszystkie' } else { $c }
                [void]$cmbCategoryFilter.Items.Add($it)
            }
            $catSel = 0
            for ($ci = 0; $ci -lt $cmbCategoryFilter.Items.Count; $ci++) {
                if ([string]$cmbCategoryFilter.Items[$ci].Tag -ieq $ctx.CategoryFilter) { $catSel = $ci; break }
            }
            $cmbCategoryFilter.SelectedIndex = $catSel
        } finally {
            $ctx.SuppressFilterEvents = $false
        }
    }.GetNewClosure()

    $renderCommands = {
        param([object[]]$CommandDefs, [string]$ActiveId)
        $ctx.AllCommands = @($CommandDefs)
        & $syncFilterCombos $ctx.AllCommands
        $wpF = ([string]$ctx.WorkProfile).ToLowerInvariant()
        $catF = ([string]$ctx.CategoryFilter).ToLowerInvariant()
        $favOnly = [bool]$ctx.FavoritesOnly
        $favList = New-Object System.Collections.ArrayList
        $normList = New-Object System.Collections.ArrayList
        foreach ($d in $ctx.AllCommands) {
            if ($null -eq $d) { continue }
            $dWp = if ($d.PSObject.Properties['WorkProfile'] -and [string]$d.WorkProfile) { ([string]$d.WorkProfile).Trim().ToLowerInvariant() } else { 'all' }
            $dCat = if ($d.PSObject.Properties['Category'] -and [string]$d.Category) { ([string]$d.Category).Trim().ToLowerInvariant() } else { ('og' + [char]0x00F3 + 'lne') }
            $isFav = if ($d.PSObject.Properties['Favorite']) { [bool]$d.Favorite } else { $false }
            if ($wpF -ne 'all' -and $dWp -ne 'all' -and $dWp -ne $wpF) { continue }
            if ($catF -ne 'all' -and $dCat -ne $catF) { continue }
            if ($favOnly -and -not $isFav) { continue }
            if ($isFav) { [void]$favList.Add($d) } else { [void]$normList.Add($d) }
        }
        $ctx.Commands = @($favList.ToArray() + $normList.ToArray())
        if ($prefs.Order.Count) { $ctx.Commands = @(Get-FfOrderedTiles $ctx.Commands $prefs.Order) }
        $ctx.ActiveCommandId = $ActiveId
        $focusedElement = [Windows.Input.Keyboard]::FocusedElement
        $focusedId = if ($pillsPanel.IsKeyboardFocusWithin -and $focusedElement -is [Windows.Controls.Button]) { [string]$focusedElement.Tag } else { '' }
        $pillsPanel.Children.Clear()
        $focusedTile = $null
        $selectedLabel = ''

        $idx = 0
        foreach ($cmd in $ctx.Commands) {
            $cid = [string]$cmd.Id
            $cname = [string]$cmd.Name
            $csc = if ($cmd.PSObject.Properties['Shortcut']) { [string]$cmd.Shortcut } else { '' }
            $isAct = ($cid -ceq $ctx.ActiveCommandId)
            $label = if ($isAct) { 'Wybrane: ' + $cname } else { $cname }
            if ($isAct) { $selectedLabel = $label }
            $accessLabel = if ($csc) { $label + ', skr' + [char]0x00F3 + 't: ' + $csc } else { $label }
            $pillBtn = New-Object Windows.Controls.Button
            $pillBtn.Style = $tileStyle
            $pillBtn.Tag = $cid
            $pillBtn.ToolTip = $accessLabel + [Environment]::NewLine + 'Prawy przycisk myszy: zmiana kolejno' + [char]0x15B + 'ci'
            [Windows.Automation.AutomationProperties]::SetName($pillBtn, $accessLabel)
            if ($isAct) {
                $pillBtn.SetResourceReference([Windows.Controls.Button]::BackgroundProperty,'FfMainTint')
                $pillBtn.BorderBrush = New-FfWpfBrush '#6A3DE8'
                $pillBtn.SetResourceReference([Windows.Controls.Button]::ForegroundProperty,'MainViolet')
            }

            $tile = New-Object Windows.Controls.DockPanel
            $symbol = New-Object Windows.Controls.Border
            $symbol.Background = New-FfWpfBrush '#EBE5FF'
            $symbol.CornerRadius = [Windows.CornerRadius]::new(6)
            $symbol.Width = 23
            $symbol.Height = 23
            $symbol.Margin = [Windows.Thickness]::new(0,0,8,0)
            $symbol.VerticalAlignment = 'Center'
            $tileText = New-Object Windows.Controls.StackPanel
            $iconName = switch -Wildcard ($cid) {
                'summar*' { 'book' }
                '*question*' { 'chat' }
                '*action*' { 'check' }
                default { 'sparkles' }
            }
            $symbol.Child = New-FfWpfIconPath -Name $iconName -Size 12 -BrushHex '#5127BB'
            [void]$tile.Children.Add($symbol)

            $lbl = New-Object Windows.Controls.TextBlock
            $lbl.Text = $cname
            $lbl.TextWrapping = [Windows.TextWrapping]::Wrap
            $lbl.MaxHeight = 38
            $lbl.TextTrimming = [Windows.TextTrimming]::CharacterEllipsis
            $lbl.Margin = [Windows.Thickness]::new(0)
            [void]$tileText.Children.Add($lbl)
            if ($csc) {
                $scTb = New-Object Windows.Controls.TextBlock
                $scTb.Text = $csc
                $scTb.TextTrimming = [Windows.TextTrimming]::CharacterEllipsis
                $scTb.SetResourceReference([Windows.Controls.TextBlock]::ForegroundProperty,'FfMainMuted')
                $scTb.FontFamily = Get-FfWpfConsolasFont
                $scTb.FontSize = 11
                $scTb.Margin = [Windows.Thickness]::new(0,2,0,0)
                [void]$tileText.Children.Add($scTb)
            }
            [void]$tile.Children.Add($tileText)
            $pillBtn.Content = $tile
            $menu = [Windows.Controls.ContextMenu]::new()
            $uiPrefs = $prefs
            $savePrefs = $saveLayout
            $notifyOrder = $OnOrderChanged
            $commandState = $ctx
            $pin = [Windows.Controls.MenuItem]::new()
            $pin.Header = 'Przenie' + [char]0x15B + ' na pocz' + [char]0x105 + 'tek'
            $pin.Add_Click({
                $uiPrefs.Order = @($cid) + @($uiPrefs.Order | Where-Object { $_ -cne $cid })
                & $savePrefs
                if ($notifyOrder) { & $notifyOrder $uiPrefs.Order }
                & $uiPrefs.Render $commandState.AllCommands $commandState.ActiveCommandId
            }.GetNewClosure())
            [void]$menu.Items.Add($pin)
            $reset = [Windows.Controls.MenuItem]::new()
            $reset.Header = 'Przywr' + [char]0xF3 + [char]0x107 + ' domy' + [char]0x15B + 'lny uk' + [char]0x142 + 'ad'
            $reset.Add_Click({
                $uiPrefs.Order = @()
                & $savePrefs
                if ($notifyOrder) { & $notifyOrder $uiPrefs.Order }
                & $uiPrefs.Render $commandState.AllCommands $commandState.ActiveCommandId
            }.GetNewClosure())
            [void]$menu.Items.Add($reset)
            $pillBtn.ContextMenu = $menu
            if ($focusedId -and $focusedId -ceq $cid) { $focusedTile = $pillBtn }
            $capturedIdx = [array]::IndexOf($ctx.AllCommands,$cmd)
            $capturedId = $cid
            $cbSelect = $OnSelectCommand
            $pillBtn.Add_Click({
                if ($cbSelect) { & $cbSelect $capturedIdx $capturedId }
            }.GetNewClosure())
            [void]$pillsPanel.Children.Add($pillBtn)
            $idx++
        }
        if ($null -ne $focusedTile) { [void]$focusedTile.Focus() }
        $activeCmdHint.Text = $selectedLabel
        $activeCmdHint.ToolTip = if ($selectedLabel) { $selectedLabel } else { $null }
    }.GetNewClosure()

    $prefs.Render = $renderCommands
    if ($null -ne $cmbWorkProfile) {
        $cmbWorkProfile.Add_SelectionChanged({
            if ($ctx.SuppressFilterEvents) { return }
            $sel = $cmbWorkProfile.SelectedItem
            $ctx.WorkProfile = if ($sel -is [Windows.Controls.ComboBoxItem] -and $null -ne $sel.Tag) { [string]$sel.Tag } else { 'all' }
            & $renderCommands $ctx.AllCommands $ctx.ActiveCommandId
        }.GetNewClosure())
    }
    if ($null -ne $cmbCategoryFilter) {
        $cmbCategoryFilter.Add_SelectionChanged({
            if ($ctx.SuppressFilterEvents) { return }
            $sel = $cmbCategoryFilter.SelectedItem
            $ctx.CategoryFilter = if ($sel -is [Windows.Controls.ComboBoxItem] -and $null -ne $sel.Tag) { [string]$sel.Tag } else { 'all' }
            & $renderCommands $ctx.AllCommands $ctx.ActiveCommandId
        }.GetNewClosure())
    }
    if ($null -ne $btnFavFilter) {
        $btnFavFilter.Add_Click({
            $ctx.FavoritesOnly = -not [bool]$ctx.FavoritesOnly
            if ($ctx.FavoritesOnly) {
                $btnFavFilter.Background = New-FfWpfBrush '#EFEBFC'
                $btnFavFilter.BorderBrush = New-FfWpfBrush '#6A3DE8'
                $btnFavFilter.Foreground = New-FfWpfBrush '#5127BB'
            } else {
                $btnFavFilter.ClearValue([Windows.Controls.Control]::BackgroundProperty)
                $btnFavFilter.ClearValue([Windows.Controls.Control]::BorderBrushProperty)
                $btnFavFilter.ClearValue([Windows.Controls.Control]::ForegroundProperty)
            }
            & $renderCommands $ctx.AllCommands $ctx.ActiveCommandId
        }.GetNewClosure())
    }
    if ($null -ne $btnQuickMenu) {
        $qmCbSelect = $OnSelectCommand
        $btnQuickMenu.Add_Click({
            $menu = New-Object Windows.Controls.ContextMenu
            $items = @($ctx.Commands)
            if ($items.Count -eq 0) {
                $emptyItem = New-Object Windows.Controls.MenuItem
                $emptyItem.Header = 'Brak polece' + [char]0x0144 + ' dla bie' + [char]0x017C + [char]0x0105 + 'cych filtr' + [char]0x00F3 + 'w'
                $emptyItem.IsEnabled = $false
                [void]$menu.Items.Add($emptyItem)
            } else {
                $miIdx = 0
                foreach ($cmd in $items) {
                    $mItem = New-Object Windows.Controls.MenuItem
                    $star = if ($cmd.PSObject.Properties['Favorite'] -and [bool]$cmd.Favorite) { [string][char]0x2605 + ' ' } else { '' }
                    $sc = if ($cmd.PSObject.Properties['Shortcut'] -and [string]$cmd.Shortcut) { ' [' + [string]$cmd.Shortcut + ']' } else { '' }
                    $cat = if ($cmd.PSObject.Properties['Category'] -and [string]$cmd.Category) { (' ' + [char]0x00B7 + ' ' + [string]$cmd.Category) } else { '' }
                    $mItem.Header = $star + [string]$cmd.Name + $cat + $sc
                    $mItem.Tag = [string]$cmd.Id
                    $cId = [string]$cmd.Id
                    $cIdx = $miIdx
                    $mItem.Add_Click({
                        if ($qmCbSelect) { & $qmCbSelect $cIdx $cId }
                    }.GetNewClosure())
                    [void]$menu.Items.Add($mItem)
                    $miIdx++
                }
            }
            $btnQuickMenu.ContextMenu = $menu
            $menu.PlacementTarget = $btnQuickMenu
            $menu.IsOpen = $true
        }.GetNewClosure())
    }

    $revealPreview = [Action]({
        $ctx.PendingPreviewReveal = $null
        if ($ctx.LastShowPreview -eq $true -and $previewCard.IsVisible) {
            $previewCard.BringIntoView()
        }
    }.GetNewClosure())

    # Session pill while connected. Pause wins (no new requests are sent), then work in progress, then
    # the normal state; muted audio is noted next to it. Colours: warn / accent / ok tokens.
    $paintConnBadge = {
        if (-not $ctx.Connected) { return }
        if ($ctx.LivePaused) {
            $connBadge.Background = New-FfWpfBrush '#FFF7E6'
            $connBadge.BorderBrush = New-FfWpfBrush '#F5D08A'
            $connDot.Fill = New-FfWpfBrush '#B45309'
            $connText.Text = 'Wstrzymano'
            $connText.Foreground = New-FfWpfBrush '#8A4A06'
        } elseif ($ctx.AwaitingApproval) {
            $connBadge.Background = New-FfWpfBrush '#EFEBFC'
            $connBadge.BorderBrush = New-FfWpfBrush '#B9A1FF'
            $connDot.Fill = New-FfWpfBrush '#6A3DE8'
            $connText.Text = 'Czeka na zatwierdzenie'
            $connText.Foreground = New-FfWpfBrush '#5127BB'
        } elseif ($ctx.Busy) {
            $connBadge.Background = New-FfWpfBrush '#EFEBFC'
            $connBadge.BorderBrush = New-FfWpfBrush '#B9A1FF'
            $connDot.Fill = New-FfWpfBrush '#6A3DE8'
            $connText.Text = 'Przetwarzam' + [char]0x2026
            $connText.Foreground = New-FfWpfBrush '#5127BB'
        } else {
            $connBadge.Background = New-FfWpfBrush '#EAF7EF'
            $connBadge.BorderBrush = New-FfWpfBrush '#BFE6CD'
            $connDot.Fill = New-FfWpfBrush '#0F7A3E'
            $connText.Text = 'Sesja trwa'
            $connText.Foreground = New-FfWpfBrush '#0F7A3E'
        }
        if ($ctx.AudioMuted -and -not $ctx.LivePaused) {
            $connText.Text += ' ' + [char]0x00B7 + ' bez d' + [char]0x017A + 'wi' + [char]0x0119 + 'ku'
        }
        [Windows.Automation.AutomationProperties]::SetName($connBadge, $connText.Text)
    }.GetNewClosure()

    # Footer dot follows the same states as the pill: error, paused (warn), working, ok, idle.
    $paintFooterDot = {
        $statusKind = if ($ctx.StatusErr) { 'err' } elseif ($ctx.Connected -and $ctx.LivePaused) { 'warn' } elseif ($ctx.Busy -or $ctx.AwaitingApproval) { 'busy' } elseif ($ctx.Connected) { 'ok' } else { 'idle' }
        if ($ctx.LastStatusKind -cne $statusKind) {
            $footerDot.Fill = switch ($statusKind) {
                'err' { New-FfWpfBrush '#B4232A' }
                'warn' { New-FfWpfBrush '#B45309' }
                'busy' { New-FfWpfBrush '#6A3DE8' }
                'ok' { New-FfWpfBrush '#0F7A3E' }
                default { New-FfWpfBrush '#8A8AA0' }
            }
            $ctx.LastStatusKind = $statusKind
        }
    }.GetNewClosure()

    $setLiveFlags = {
        param([bool]$Paused, [bool]$Muted)
        $ctx.LivePaused = $Paused
        $ctx.AudioMuted = $Muted
        & $paintConnBadge
        & $paintFooterDot
    }.GetNewClosure()

    $syncState = {
        param(
            [bool]$Connected,
            [bool]$StartEnabled,
            [bool]$StopEnabled,
            [bool]$HintEnabled,
            [bool]$CancelEnabled,
            [bool]$FastChecked,
            [bool]$ApproveEnabled,
            [bool]$SliceEnabled,
            [bool]$RestoreEnabled,
            [string]$StatusText,
            [string]$PreviewText,
            [bool]$HasApiKey,
            [string]$ApiKeyMasked = '',
            [object]$DiagState = $null,
            [string]$FooterActionId = '',
            [string]$FooterActionLabel = ''
        )
        $ctx.Connected = $Connected
        # A preview waiting for the user also enables Cancel; that is not work in progress.
        $ctx.AwaitingApproval = $Connected -and $ApproveEnabled
        $ctx.Busy = $CancelEnabled -and -not $ApproveEnabled
        $ctx.FastMode = $FastChecked

        $connChanged = ($ctx.LastConnected -ne $Connected)
        $busyChanged = ($ctx.LastBusy -ne $CancelEnabled)
        if ($connChanged -or $busyChanged) {
            if ($Connected) {
                if ($connChanged) {
                    $stopLabel = 'Zatrzymaj sesj' + [char]0x0119
                    Set-FfWpfBtnIconText -Button $btnSession -IconName 'stop' -Text $stopLabel -UseButtonForeground -IconSize 11.5
                    [Windows.Automation.AutomationProperties]::SetName($btnSession, $stopLabel)
                    $btnSession.Style = $dangerBtnStyle
                }
                $btnSession.IsEnabled = $StopEnabled
                & $paintConnBadge
            } else {
                $ctx.LivePaused = $false
                $ctx.AudioMuted = $false
                if ($connChanged) {
                    Set-FfWpfBtnIconText -Button $btnSession -IconName 'play' -Text $ctx.StartLabel -UseButtonForeground -IconSize 11.5
                    [Windows.Automation.AutomationProperties]::SetName($btnSession, $ctx.StartLabel)
                    $btnSession.Style = $primaryBtnStyle
                    $connBadge.SetResourceReference([Windows.Controls.Border]::BackgroundProperty,'MainSoft')
                    $connBadge.BorderBrush = New-FfWpfBrush '#E2E3ED'
                    $connDot.Fill = New-FfWpfBrush '#61677B'
                    $connText.Text = 'Sesja nieaktywna'
                    $connText.SetResourceReference([Windows.Controls.TextBlock]::ForegroundProperty,'FfMainMuted')
                }
                $btnSession.IsEnabled = $StartEnabled
            }
            $ctx.LastConnected = $Connected
            $ctx.LastBusy = $CancelEnabled
        } else {
            if ($Connected) { $btnSession.IsEnabled = $StopEnabled } else { $btnSession.IsEnabled = $StartEnabled }
        }

        $btnHint.IsEnabled = $HintEnabled
        $hintStyle = if ($Connected -and $HintEnabled -and -not $ApproveEnabled) { $primaryBtnStyle } else { $secondaryBtnStyle }
        if ($btnHint.Style -ne $hintStyle) { $btnHint.Style = $hintStyle }
        $btnAdHoc.IsEnabled = $HintEnabled -and $IsDesktop
        if ($null -ne $btnClipboardAssist) { $btnClipboardAssist.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $btnClipboardPick) { $btnClipboardPick.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $btnWrapUp) { $btnWrapUp.IsEnabled = $HintEnabled -and $IsDesktop }
        if ($null -ne $toggleMemory) { $toggleMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $toggleAutoMemory) { $toggleAutoMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $btnViewMemory) { $btnViewMemory.IsEnabled = $Connected -and $IsDesktop }
        if ($null -ne $btnResetMemory) { $btnResetMemory.IsEnabled = $Connected -and $IsDesktop }
        $btnAutoQuestions.IsEnabled = $Connected -and $IsDesktop
        $btnCancel.IsEnabled = $CancelEnabled
        $btnApprove.IsEnabled = $ApproveEnabled
        $btnSlice.IsEnabled = $SliceEnabled
        $btnComparePreview.IsEnabled = $ApproveEnabled
        $btnRestoreSlice.IsEnabled = $RestoreEnabled

        $ctx.SuppressToggle = $true
        try { if ($toggleFast.IsChecked -ne $FastChecked) { $toggleFast.IsChecked = $FastChecked } } finally { $ctx.SuppressToggle = $false }

        if ($ctx.LastHasApiKey -ne $HasApiKey) {
            $apiKeyDot.Fill = if ($HasApiKey) { New-FfWpfBrush '#0F7A3E' } else { New-FfWpfBrush '#8A5000' }
            $ctx.LastHasApiKey = $HasApiKey
        }
        $tipTxt = if ($HasApiKey -and $ApiKeyMasked) { 'Klucz API: ' + $ApiKeyMasked } elseif ($HasApiKey) { 'Klucz API skonfigurowany' } else { 'Kliknij, aby zapisa' + [char]0x0107 + ' klucz OpenAI (DPAPI)' }
        if ([string]$btnApiKey.ToolTip -cne $tipTxt) { $btnApiKey.ToolTip = $tipTxt }

        $showPreview = $ApproveEnabled -or (-not [string]::IsNullOrWhiteSpace($PreviewText) -and $IsDesktop)
        if ($showPreview) {
            if ($previewBox.Text -cne $PreviewText) { $previewBox.Text = $PreviewText }
            $cntTxt = ([string]$PreviewText.Length) + ' zn.'
            if ($previewCharCount.Text -cne $cntTxt) { $previewCharCount.Text = $cntTxt }
            if ($ctx.LastShowPreview -ne $true) {
                $readyCard.Visibility = [System.Windows.Visibility]::Collapsed
                $previewCard.Visibility = [System.Windows.Visibility]::Visible
                $ctx.LastShowPreview = $true
                # Wait for layout; scroll the preview into view without moving focus or the caret.
                $ctx.PendingPreviewReveal = $previewCard.Dispatcher.BeginInvoke([Windows.Threading.DispatcherPriority]::Background, $revealPreview)
            }
        } else {
            if ($previewBox.Text) { $previewBox.Text = '' }
            if ($ctx.LastShowPreview -ne $false) {
                $previewCard.Visibility = [System.Windows.Visibility]::Collapsed
                $readyCard.Visibility = [System.Windows.Visibility]::Visible
                $ctx.LastShowPreview = $false
                if ($null -ne $ctx.PendingPreviewReveal) {
                    [void]$ctx.PendingPreviewReveal.Abort()
                    $ctx.PendingPreviewReveal = $null
                }
            }
        }

        $nextFooter = if ([string]::IsNullOrWhiteSpace($StatusText)) { 'Gotowy.' } else { $StatusText }
        if ($footerStatus.Text -cne $nextFooter) { $footerStatus.Text = $nextFooter }
        if ([string]$footerStatus.ToolTip -cne $nextFooter) { $footerStatus.ToolTip = $nextFooter }
        $fixKey = "$FooterActionId|$FooterActionLabel"
        if ($ctx.LastFooterFixKey -cne $fixKey) {
            $ctx.FooterFixActionId = $FooterActionId
            if (-not [string]::IsNullOrWhiteSpace($FooterActionId) -and -not [string]::IsNullOrWhiteSpace($FooterActionLabel)) {
                $btnFooterFix.Content = $FooterActionLabel
                $btnFooterFix.Visibility = [System.Windows.Visibility]::Visible
            } else {
                $btnFooterFix.Content = ''
                $btnFooterFix.Visibility = [System.Windows.Visibility]::Collapsed
            }
            $ctx.LastFooterFixKey = $fixKey
        }
        if ($null -ne $DiagState) {
            $ffD = $DiagState.Fireflies
            $oaD = $DiagState.OpenAi
            $bnD = $DiagState.BudgetNotion
            $diagKey = (@(
                [string]$ffD.Level, [string]$ffD.Label, [string]$ffD.ActionId,
                [string]$oaD.Level, [string]$oaD.Label, [string]$oaD.ActionId,
                [string]$bnD.Level, [string]$bnD.Label, [string]$bnD.ActionId
            ) -join '|')
            if ($ctx.LastDiagKey -cne $diagKey) {
                $ctx.FirefliesDiagActionId = & $applyDiodeUi $btnDiagFireflies $diagFirefliesDot $diagFirefliesText $ffD
                $ctx.OpenAiDiagActionId = & $applyDiodeUi $btnDiagOpenAi $diagOpenAiDot $diagOpenAiText $oaD
                $ctx.BudgetDiagActionId = & $applyDiodeUi $btnDiagBudgetNotion $diagBudgetDot $diagBudgetText $bnD
                $ctx.LastDiagKey = $diagKey
            }
        }
        $ctx.StatusErr = [bool]($StatusText -match 'b' + [char]0x0142 + [char]0x0105 + 'd|Brak|odrzuc|Nie uda|niepoprawn')
        & $paintFooterDot
        $readyKey = "$Connected|$FastChecked"
        if ($ctx.LastReadyKey -cne $readyKey) {
            & $refreshReadyCopy
            $ctx.LastReadyKey = $readyKey
        }
    }.GetNewClosure()

    $btnSession.Add_Click({
        if ($ctx.Connected) { if ($OnStop) { & $OnStop } }
        else { if ($OnStart) { & $OnStart } }
    }.GetNewClosure())
    $btnHint.Add_Click({ if ($OnHint) { & $OnHint } }.GetNewClosure())
    $btnAdHoc.Add_Click({ if ($OnAdHoc) { & $OnAdHoc } }.GetNewClosure())
    if ($null -ne $btnClipboardAssist) {
        $btnClipboardAssist.Add_Click({ if ($OnClipboardAssist) { & $OnClipboardAssist } }.GetNewClosure())
    }
    if ($null -ne $btnClipboardPick) {
        $btnClipboardPick.Add_Click({ if ($OnClipboardChooser) { & $OnClipboardChooser } }.GetNewClosure())
    }
    if ($null -ne $btnWrapUp) {
        $btnWrapUp.Add_Click({ if ($OnWrapUp) { & $OnWrapUp } }.GetNewClosure())
    }
    if ($null -ne $toggleMemory) {
        $toggleMemory.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleMemory) { & $OnToggleMemory $true } }.GetNewClosure())
        $toggleMemory.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleMemory) { & $OnToggleMemory $false } }.GetNewClosure())
    }
    if ($null -ne $toggleAutoMemory) {
        $toggleAutoMemory.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleAutoMemory) { & $OnToggleAutoMemory $true } }.GetNewClosure())
        $toggleAutoMemory.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleAutoMemory) { & $OnToggleAutoMemory $false } }.GetNewClosure())
    }
    if ($null -ne $btnViewMemory) {
        $btnViewMemory.Add_Click({ if ($OnViewMemory) { & $OnViewMemory } }.GetNewClosure())
    }
    if ($null -ne $btnResetMemory) {
        $btnResetMemory.Add_Click({ if ($OnResetMemory) { & $OnResetMemory } }.GetNewClosure())
    }

    $setMemoryStats = {
        param($stats = $null)
        if ($null -eq $memoryStatusText) { return }
        if ($null -eq $stats) {
            $memoryStatusText.Text = '0 wypowiedzi (RAM)'
            if ($null -ne $toggleAutoMemory) {
                $ctx.SuppressToggle = $true
                try { $toggleAutoMemory.IsChecked = $false } finally { $ctx.SuppressToggle = $false }
            }
            return
        }
        $en = if ($null -ne $stats.PSObject.Properties['enabled']) { [bool]$stats.enabled } else { $true }
        $cnt = if ($null -ne $stats.PSObject.Properties['utteranceCount']) { [int]$stats.utteranceCount } else { 0 }
        $ch = if ($null -ne $stats.PSObject.Properties['totalChars']) { [int]$stats.totalChars } else { 0 }
        if ($null -ne $toggleMemory) {
            $ctx.SuppressToggle = $true
            try { if ($toggleMemory.IsChecked -ne $en) { $toggleMemory.IsChecked = $en } } finally { $ctx.SuppressToggle = $false }
        }
        if (-not $en -and $null -ne $toggleAutoMemory -and $toggleAutoMemory.IsChecked -eq $true) {
            $ctx.SuppressToggle = $true
            try { $toggleAutoMemory.IsChecked = $false } finally { $ctx.SuppressToggle = $false }
        }
        if (-not $en) {
            $memoryStatusText.Text = ('Wy' + [char]0x0142 + [char]0x0105 + 'czona')
        } elseif ($cnt -eq 0) {
            $memoryStatusText.Text = '0 wypowiedzi (RAM)'
        } else {
            $spList = if ($null -ne $stats.PSObject.Properties['speakers'] -and $null -ne $stats.speakers) { @($stats.speakers) } else { @() }
            $spTxt = if ($spList.Count -gt 0) { ' ' + [char]0x2022 + ' uczestnicy: ' + $spList.Count } else { '' }
            $memoryStatusText.Text = ([string]$cnt + ' linii (' + [string]$ch + ' zn.)' + $spTxt)
        }
    }.GetNewClosure()
    $btnAutoQuestions.Add_Click({
        if ($OnAutoQuestions) {
            $enabled = & $OnAutoQuestions
            $btnAutoQuestions.Content = if ($enabled) { 'Auto pytania: WL.' } else { 'Auto pytania: wyl.' }
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    $autoInterval.Add_SelectionChanged({
        if ($OnAutoIntervalChanged -and $autoInterval.SelectedIndex -ge 0) {
            $minutes = @(1,2,5)[$autoInterval.SelectedIndex]
            & $OnAutoIntervalChanged $minutes
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    if ($null -ne $autoRole -and $autoRole.Items.Count -ge 5) {
        $autoRole.Items[4].Content = ('Og' + [char]0x00F3 + 'lna (brak roli)')
    }
    $autoRole.Add_SelectionChanged({
        if ($OnAutoRoleChanged -and $autoRole.SelectedIndex -ge 0) {
            $roles = @('pm-sm', 'pm', 'service-manager', 'tech-lead', 'neutral')
            & $OnAutoRoleChanged $roles[$autoRole.SelectedIndex]
            & $refreshReadyCopy
        }
    }.GetNewClosure())
    $btnCancel.Add_Click({ if ($OnCancel) { & $OnCancel } }.GetNewClosure())
    $btnCommands.Add_Click({ if ($OnCommands) { & $OnCommands } }.GetNewClosure())
    $btnApiKey.Add_Click({ if ($OnApiKey) { & $OnApiKey } }.GetNewClosure())
    $btnEmotion.Add_Click({ if ($OnEmotion) { & $OnEmotion } }.GetNewClosure())
    $btnKnowledge.Add_Click({ if ($OnKnowledge) { & $OnKnowledge } }.GetNewClosure())
    $btnMinimizeTray.Add_Click({ if ($OnMinimizeToTray) { & $OnMinimizeToTray } }.GetNewClosure())
    $btnDiagFireflies.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.FirefliesDiagActionId) { [string]$ctx.FirefliesDiagActionId } else { 'fireflies_launch' }) } }.GetNewClosure())
    $btnDiagOpenAi.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.OpenAiDiagActionId) { [string]$ctx.OpenAiDiagActionId } else { 'open_api_key' }) } }.GetNewClosure())
    $btnDiagBudgetNotion.Add_Click({ if ($OnDiagAction) { & $OnDiagAction $(if ($ctx.BudgetDiagActionId) { [string]$ctx.BudgetDiagActionId } else { 'open_budget_config' }) } }.GetNewClosure())
    $btnFooterFix.Add_Click({ if ($OnDiagAction -and $ctx.FooterFixActionId) { & $OnDiagAction ([string]$ctx.FooterFixActionId) } }.GetNewClosure())
    $toggleFast.Add_Checked({ if (-not $ctx.SuppressToggle -and $OnToggleFast) { & $OnToggleFast $true } }.GetNewClosure())
    $toggleFast.Add_Unchecked({ if (-not $ctx.SuppressToggle -and $OnToggleFast) { & $OnToggleFast $false } }.GetNewClosure())
    $btnSlice.Add_Click({
        if ($OnSlice) { & $OnSlice ([int]$previewBox.SelectionStart) ([int]$previewBox.SelectionLength) }
    }.GetNewClosure())
    $btnComparePreview.Add_Click({ if ($OnComparePreview) { & $OnComparePreview } }.GetNewClosure())
    $btnRestoreSlice.Add_Click({ if ($OnRestoreSlice) { & $OnRestoreSlice } }.GetNewClosure())
    $btnApprove.Add_Click({ if ($OnApprove) { & $OnApprove } }.GetNewClosure())
    $btnExport.Add_Click({ if ($OnExport) { & $OnExport } }.GetNewClosure())

    return [pscustomobject]@{
        Root = $root
        Context = $ctx
        Controls = @{
            BtnSession = $btnSession
            BtnHint = $btnHint
            BtnAdHoc = $btnAdHoc
            BtnClipboardAssist = $btnClipboardAssist
            BtnClipboardPick = $btnClipboardPick
            BtnWrapUp = $btnWrapUp
            ToggleMemory = $toggleMemory
            ToggleAutoMemory = $toggleAutoMemory
            MemoryStatusText = $memoryStatusText
            BtnViewMemory = $btnViewMemory
            BtnResetMemory = $btnResetMemory
            BtnAutoQuestions = $btnAutoQuestions
            AutoInterval = $autoInterval
            AutoRole = $autoRole
            AutoSchedule = $autoSchedule
            BtnCancel = $btnCancel
            BtnCommands = $btnCommands
            BtnApiKey = $btnApiKey
            BtnEmotion = $btnEmotion
            BtnSettings = $btnSettings
            BtnCalendar = $calendarButton
            BtnCoach = $btnCoach
            BtnKnowledge = $btnKnowledge
            BtnProductivity = $btnProductivity
            SessionRail = $sessionRail
            WorkspaceLayout = $workspaceLayout
            BtnSuggestions = $suggest
            BtnMinimizeTray = $btnMinimizeTray
            BtnDiagFireflies = $btnDiagFireflies
            DiagFirefliesDot = $diagFirefliesDot
            DiagFirefliesText = $diagFirefliesText
            BtnDiagOpenAi = $btnDiagOpenAi
            DiagOpenAiDot = $diagOpenAiDot
            DiagOpenAiText = $diagOpenAiText
            BtnDiagBudgetNotion = $btnDiagBudgetNotion
            DiagBudgetDot = $diagBudgetDot
            DiagBudgetText = $diagBudgetText
            BtnFooterFix = $btnFooterFix
            ToggleFast = $toggleFast
            WorkProfileCombo = $cmbWorkProfile
            CategoryFilterCombo = $cmbCategoryFilter
            FavFilterBtn = $btnFavFilter
            QuickMenuBtn = $btnQuickMenu
            CommandPills = $pillsPanel
            ShortcutsPanel = $null
            ReadyCard = $readyCard
            PreviewCard = $previewCard
            PreviewBox = $previewBox
            BtnSlice = $btnSlice
            BtnComparePreview = $btnComparePreview
            BtnRestoreSlice = $btnRestoreSlice
            BtnApprove = $btnApprove
            FooterStatus = $footerStatus
            ConnText = $connText
            BtnExport = $btnExport
        }
        SetCommands = $renderCommands
        SyncState = $syncState
        SetLiveFlags = $setLiveFlags
        SetMemoryStats = $setMemoryStats
    }
}

function global:Show-FfWpfAdHocDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialInstruction = '',
        [string]$InitialRole = 'auto'
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfAdHocDialog' @PSBoundParameters
}

function global:Show-FfWpfApiKeyDialog {
    param(
        $OwnerForm = $null,
        [scriptblock]$OnGetStatus,
        [scriptblock]$OnSaveKey,
        [scriptblock]$OnClearKey
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfApiKeyDialog' @PSBoundParameters
}

function global:Show-FfWpfBudgetDialog {
    param(
        $OwnerForm = $null,
        $Summary,
        [scriptblock]$OnOpenConfigDir,
        [scriptblock]$OnOpenKnowledge,
        [scriptblock]$OnOpenPricingUrl = $null,
        [scriptblock]$OnRenewBudget = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfBudgetDialog' @PSBoundParameters
}

function global:Show-FfWpfConfirmDialog {
    param(
        [object]$OwnerForm = $null,
        [string]$Title = 'FF Assistant',
        [string]$Message = '',
        [ValidateSet('Ok','YesNo','YesNoCancel')][string]$Buttons = 'Ok',
        [ValidateSet('Info','Warning','Question','Danger')][string]$Tone = 'Info',
        [string]$OkLabel = 'OK',
        [string]$YesLabel = 'Tak',
        [string]$NoLabel = 'Nie',
        [string]$CancelLabel = 'Anuluj'
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfConfirmDialog' @PSBoundParameters
}


function global:New-FfWpfWrapUpWindow {
    param(
        [string]$Title = 'Podsumowanie spotkania',
        [string]$SummaryMarkdown = '',
        [string]$ActionItemsMarkdown = '',
        [string]$EmailDraftMarkdown = '',
        [string]$NotionBodyMarkdown = '',
        [string]$NotionClient = '',
        [object[]]$NotionSources = @(),
        [object]$MemoryStats = $null,
        [bool]$InitialUseNotion = $false,
        [string]$InitialModel = '',
        [scriptblock]$OnCopyText = $null,
        [scriptblock]$OnSaveToNotion = $null,
        [scriptblock]$OnRegenerate = $null,
        [scriptblock]$OnOpenNotionUrl = $null,
        [scriptblock]$OnOpenProductivity = $null,
        [scriptblock]$OnSendToCoach = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'New-FfWpfWrapUpWindow' @PSBoundParameters
}

function global:New-FfWpfProductivityWindow {
    param(
        [string]$Client = '',
        [string]$MeetingTitle = 'Spotkanie',
        [scriptblock]$OnAnalyze = $null,
        [scriptblock]$OnWeekly = $null,
        [scriptblock]$OnConfirmDeadline = $null,
        [scriptblock]$OnConfigureClosing = $null,
        [scriptblock]$OnCheckClosing = $null,
        [scriptblock]$OnCopyText = $null,
        [scriptblock]$OnSaveToNotion = $null,
        [scriptblock]$OnOpenUrl = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'New-FfWpfProductivityWindow' @PSBoundParameters
}

function global:Show-FfWpfNotionWritePreviewDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialTitle = '',
        [string]$InitialContent = '',
        [string]$InitialClient = '',
        $SourcesConfig = $null,
        [scriptblock]$OnSaveWriteTarget = $null,
        [scriptblock]$OnInspectTarget = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfNotionWritePreviewDialog' @PSBoundParameters
}

function global:New-FfWpfMemoryTimelineWindow {
    param(
        [object[]]$Lines = @(),
        $Stats = $null,
        [scriptblock]$OnRefreshNow = $null,
        [scriptblock]$OnDeleteLine = $null,
        [scriptblock]$OnResetMemory = $null,
        [scriptblock]$OnRunWrapUp = $null
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'New-FfWpfMemoryTimelineWindow' @PSBoundParameters
}

# FF-119: per-category suggestion profile (level, threshold, detail, language) and the read interval.
# Mirrors integration/live/suggestion-profile.mjs; the worker normalises it again. Saved on every change,
# restored on start. A missing or damaged file gives the defaults (and is not overwritten until a change).
function global:Get-FfSuggestionProfileSchema {
    return [ordered]@{
        Categories = @('question','risk','action','conflict','reply','language','negotiation','english')
        level = @('off','offer','auto')
        threshold = @('strict','balanced','sensitive')
        detail = @('brief','standard','detailed')
        language = @('auto','pl','en','fr')
        Seconds = @(2,30,60,180)
    }
}
function global:Get-FfSuggestionProfilePath {
    if (-not [string]::IsNullOrWhiteSpace($env:FF_SUGGESTION_PROFILE_FILE)) { return [string]$env:FF_SUGGESTION_PROFILE_FILE }
    return (Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'suggestion-profile.json')
}
function global:ConvertTo-FfSuggestionProfile {
    param($Raw)
    $schema = Get-FfSuggestionProfileSchema
    $get = {
        param($o, [string]$k)
        if ($o -is [System.Collections.IDictionary]) { if ($o.Contains($k)) { return $o[$k] } else { return $null } }
        if ($null -ne $o -and $o -isnot [string] -and $o -isnot [array] -and $null -ne $o.PSObject.Properties[$k]) { return $o.$k }
        return $null
    }
    $cats = & $get $Raw 'categories'
    $secondsRaw = & $get $Raw 'seconds'
    $seconds = 60
    if (($secondsRaw -is [int] -or $secondsRaw -is [long]) -and [int]$secondsRaw -in $schema.Seconds) { $seconds = [int]$secondsRaw }
    $out = [ordered]@{}
    foreach ($c in $schema.Categories) {
        $e = & $get $cats $c
        $entry = [ordered]@{}
        foreach ($field in @('level','threshold','detail','language')) {
            $fallback = switch ($field) { 'level' { if ($c -ceq 'english') { 'off' } else { 'offer' } } 'threshold' { 'balanced' } 'detail' { 'standard' } default { 'auto' } }
            $v = & $get $e $field
            $entry[$field] = if ($v -is [string] -and $schema[$field] -ccontains $v) { $v } else { $fallback }
        }
        $out[$c] = $entry
    }
    return [ordered]@{ version = 1; seconds = $seconds; categories = $out }
}
function global:Read-FfSuggestionProfile {
    param([string]$Path = (Get-FfSuggestionProfilePath))
    try {
        if ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-Item -LiteralPath $Path).Length -le 65536) {
            $raw = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
            if ($null -ne $raw -and $raw.PSObject.Properties['version'] -and $raw.version -eq 1) { return (ConvertTo-FfSuggestionProfile $raw) }
        }
    } catch { }
    return (ConvertTo-FfSuggestionProfile $null)
}
function global:Save-FfSuggestionProfile {
    param($SuggestionProfile, [string]$Path = (Get-FfSuggestionProfilePath))
    try {
        $dir = Split-Path -Parent $Path
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
        $json = (ConvertTo-FfSuggestionProfile $SuggestionProfile) | ConvertTo-Json -Depth 5 -Compress
        $tmp = $Path + '.tmp'
        [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding $false))
        Move-Item -LiteralPath $tmp -Destination $Path -Force
        return $true
    } catch { return $false }
}
function global:ConvertTo-FfSuggestionProfileArg {
    param($SuggestionProfile)
    $json = (ConvertTo-FfSuggestionProfile $SuggestionProfile) | ConvertTo-Json -Depth 5 -Compress
    return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
}

# FF-116: discreet "prepare a hint?" offer. A small translucent pill in the corner that never takes
# focus and disappears on its own. Clicking "Przygotuj" is the only way the utterance is sent.
function global:Get-FfOfferCategoryLabel {
    param([string]$Category)
    $e = [char]0x0119
    switch ($Category) {
        'question' { return 'Pytanie' }
        'reply' { return 'Pytanie do Ciebie' }
        'action' { return "Zadanie lub termin" }
        'risk' { return 'Ryzyko' }
        'conflict' { return "Sprzeczno" + [char]0x015B + [char]0x0107 }
        'language' { return "J${e}zyk" }
        'negotiation' { return 'Negocjacje' }
        'english' { return 'English' }
        default { return 'Sugestia' }
    }
}

function global:New-FfWpfOfferPill {
    param(
        [scriptblock]$OnAccept,
        [scriptblock]$OnDismiss
    )
    Initialize-FfWpfRuntime
    $xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="FF Assistant - propozycja" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" SizeToContent="WidthAndHeight" ShowInTaskbar="False" ShowActivated="False" Topmost="True"
        Focusable="False" Opacity="0.9">
  <Border x:Name="PillBorder" CornerRadius="15" Background="#E615172D" BorderBrush="#524199" BorderThickness="1" Padding="10,5,6,5" Margin="6">
    <StackPanel Orientation="Horizontal">
      <Ellipse Width="7" Height="7" Fill="#A78BFA" VerticalAlignment="Center" Margin="0,0,8,0"/>
      <TextBlock x:Name="PillText" Foreground="#D8D4F2" FontSize="12" VerticalAlignment="Center" Margin="0,0,10,0"/>
      <Button x:Name="AcceptBtn" Focusable="False" Cursor="Hand" Padding="9,2" Margin="0,0,4,0" FontSize="11.5" FontWeight="SemiBold"
              Foreground="#FFFFFF" Background="#6D4AE0" BorderThickness="0"/>
      <Button x:Name="DismissBtn" Focusable="False" Cursor="Hand" Padding="6,1" FontSize="12" Foreground="#9A94C4" Background="Transparent" BorderThickness="0" Content="x"/>
    </StackPanel>
  </Border>
</Window>
"@
    $reader = New-Object System.Xml.XmlNodeReader (ConvertTo-FfWpfMotionXml $xaml)
    $win = [Windows.Markup.XamlReader]::Load($reader)
    $pillText = $win.FindName('PillText')
    $acceptBtn = $win.FindName('AcceptBtn')
    $dismissBtn = $win.FindName('DismissBtn')
    $acceptBtn.Content = 'Przygotuj'
    $acceptBtn.ToolTip = "Wy" + [char]0x015B + "lij ten fragment rozmowy do AI i przygotuj podpowied" + [char]0x017A
    $dismissBtn.ToolTip = 'Zamknij propozycje'
    $ctx = @{ Window = $win; OfferId = ''; Handle = [IntPtr]::Zero; Shown = $false }
    $timer = New-Object System.Windows.Threading.DispatcherTimer
    $win.Add_SourceInitialized({
        $ctx.Handle = (New-Object System.Windows.Interop.WindowInteropHelper($win)).Handle
        [FfWpfPopupWin32]::SetNoActivate($ctx.Handle, $true)
    }.GetNewClosure())
    $hide = {
        $timer.Stop()
        $ctx.OfferId = ''
        if ($ctx.Shown) { $win.Hide(); $ctx.Shown = $false }
    }.GetNewClosure()
    $timer.Add_Tick({ & $hide }.GetNewClosure())
    $acceptBtn.Add_Click({
        $id = $ctx.OfferId
        & $hide
        if ($id -and $OnAccept) { & $OnAccept $id }
    }.GetNewClosure())
    $dismissBtn.Add_Click({
        $id = $ctx.OfferId
        & $hide
        if ($id -and $OnDismiss) { & $OnDismiss $id }
    }.GetNewClosure())
    $show = {
        param([string]$OfferId, [string]$Category, [int]$Seconds = 30)
        if (-not $OfferId) { return }
        $ctx.OfferId = $OfferId
        $pillText.Text = (Get-FfOfferCategoryLabel $Category) + ' ' + [char]0x00B7 + ' przygotowa' + [char]0x0107 + ' podpowied' + [char]0x017A + '?'
        if ($env:FF_PRIVATE_DISPLAY -eq '1') { & $hide; return }
        if (-not $ctx.Shown) {
            $win.Show(); $ctx.Shown = $true
        }
        $win.UpdateLayout()
        $area = [System.Windows.SystemParameters]::WorkArea
        $win.Left = $area.Right - $win.ActualWidth - 16
        $win.Top = $area.Bottom - $win.ActualHeight - 16
        $timer.Stop()
        $timer.Interval = [TimeSpan]::FromSeconds([Math]::Max(1, [Math]::Min(120, $Seconds)))
        $timer.Start()
    }.GetNewClosure()
    $withdraw = {
        param([string]$OfferId)
        if (-not $OfferId -or $OfferId -ceq $ctx.OfferId) { & $hide }
    }.GetNewClosure()
    return @{
        Context = $ctx
        Show = $show
        Withdraw = $withdraw
        Hide = $hide
        Close = { & $hide; try { $win.Close() } catch {} }.GetNewClosure()
    }
}
function global:Show-FfWpfClipboardActionDialog {
    param(
        $OwnerForm = $null,
        [string]$InitialText = '',
        [string]$SourceKind = 'clipboard',
        [string]$WindowTitle = '',
        [object[]]$Commands = @()
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfClipboardActionDialog' @PSBoundParameters
}
function global:Show-FfWpfDiagnosticsDialog {
    param(
        $OwnerForm = $null,
        $StatsMessage = $null,
        [string]$LegacySummaryText = '',
        [string]$UiResourceLine = '',
        [long]$MaxUiDelayMs = 0,
        [scriptblock]$OnExportReport = $null,
        [scriptblock]$OnCopySummary = $null,
        [switch]$PassThru
    )
    if (-not (Import-FfWpfDialogsModule)) { throw 'Brak modulu dialogow WPF (scripts\WpfDialogs.ps1).' }
    & 'Show-FfWpfDiagnosticsDialog' @PSBoundParameters
}
