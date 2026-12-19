#requires -Version 5.1
# Production readiness R1-10: correct size and sharp text at 125% / 150% scaling.
# powershell.exe declares no DPI awareness. WPF switched the process to system awareness only
# while the app was starting, after WinForms had read 96 DPI, so at 150% the main window opened at
# its 96-DPI pixel size (about 707x460 DIP, the cramped layout). The launcher now opts in before
# any window. Checked here: the opt-in takes effect at once (and FF_DPI_AWARENESS=unaware skips
# it), the real app (Demo, isolated profile) shows only system-aware windows, and its main window
# is at least 780 DIP wide at the machine's scale and fits the work area. The size check tells the
# old behaviour apart only on a scaled screen; at 100% (CI) both behaviours give the same pixels.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'apps\desktop-windows-test'
. (Join-Path $root 'scripts\DpiAwareness.ps1')
# This process measures window rectangles in physical pixels, like the app does.
if ((Enable-FfProcessDpiAwareness) -ne 1) { throw 'Enable-FfProcessDpiAwareness did not make this process system DPI aware.' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if (-not ('FfDpiTestWin32' -as [type])) {
    Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class FfDpiTestWin32 {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr c);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    public static List<IntPtr> Windows(uint p) { var l = new List<IntPtr>(); EnumWindows((h, x) => { uint q; GetWindowThreadProcessId(h, out q); if (q == p && IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero); return l; }
}
'@
}

# Static order: the launcher and the standalone editor opt in before anything can create a window.
$gpt = [IO.File]::ReadAllText((Join-Path $app 'FirefliesGPT.ps1'))
$enableAt = $gpt.IndexOf('Enable-FfProcessDpiAwareness')
foreach ($marker in @('Add-Type -AssemblyName System.Windows.Forms', '[Windows.Forms.MessageBox]::Show', 'New-Object Windows.Forms.Form')) {
    $at = $gpt.IndexOf($marker)
    if ($enableAt -lt 0 -or $at -lt 0 -or $enableAt -gt $at) { throw "FirefliesGPT.ps1 must enable DPI awareness before '$marker'." }
}
$editor = [IO.File]::ReadAllText((Join-Path $app 'Edytor-polecen.ps1'))
$editorEnable = $editor.IndexOf('Enable-FfProcessDpiAwareness'); $editorRuntime = $editor.IndexOf('Initialize-FfWpfRuntime')
if ($editorEnable -lt 0 -or $editorEnable -gt $editorRuntime) { throw 'Edytor-polecen.ps1 (separate process) must enable DPI awareness before loading WPF.' }

# The opt-in itself, in fresh processes: system aware at once; the escape hatch leaves it unaware.
$probe = ". '" + (Join-Path $root 'scripts\DpiAwareness.ps1') + "'; Enable-FfProcessDpiAwareness"
$prevMode = $env:FF_DPI_AWARENESS
try {
    $env:FF_DPI_AWARENESS = ''
    $on = (@(powershell.exe -NoProfile -NonInteractive -Command $probe) | Select-Object -Last 1)
    $env:FF_DPI_AWARENESS = 'unaware'
    $off = (@(powershell.exe -NoProfile -NonInteractive -Command $probe) | Select-Object -Last 1)
} finally { $env:FF_DPI_AWARENESS = $prevMode }
if ([string]$on -ne '1') { throw "Enable-FfProcessDpiAwareness gave awareness '$on' in a fresh process (expected 1, system aware)." }
if ([string]$off -ne '0') { throw "FF_DPI_AWARENESS=unaware gave awareness '$off' (expected 0)." }

function Start-FfApp([string]$DpiMode) {
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-dpi-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($tmp)
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = 'powershell.exe'
    $info.Arguments = '-NoLogo -NoProfile -NonInteractive -STA -File "' + (Join-Path $app 'FirefliesGPT.ps1') + '" -DesktopMode Demo'
    $info.UseShellExecute = $false
    $info.EnvironmentVariables['LOCALAPPDATA'] = $tmp
    $info.EnvironmentVariables['FF_INSTANCE_MUTEX_NAME'] = 'Local\FfAssistant-DpiTest-' + [guid]::NewGuid().ToString('N')
    $info.EnvironmentVariables['FF_DPI_AWARENESS'] = $DpiMode
    $proc = [Diagnostics.Process]::Start($info)
    return [pscustomobject]@{ Process = $proc; Temp = $tmp }
}
function Stop-FfApp($run) {
    try {
        foreach ($child in @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $run.Process.Id) -ErrorAction SilentlyContinue)) { Stop-Process -Id ([int]$child.ProcessId) -Force -ErrorAction SilentlyContinue }
        if (-not $run.Process.HasExited) { [void]$run.Process.CloseMainWindow(); if (-not $run.Process.WaitForExit(5000)) { $run.Process.Kill() } }
    } catch {}
    try { Remove-Item -LiteralPath $run.Temp -Recurse -Force -ErrorAction SilentlyContinue } catch {}
}
# Waits for the app's main window (the one with the WPF surface is large) and returns its windows.
function Wait-FfAppWindows($run) {
    $until = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $until) {
        if ($run.Process.HasExited) { throw "The app exited early (code $($run.Process.ExitCode))." }
        $wins = @([FfDpiTestWin32]::Windows([uint32]$run.Process.Id))
        $big = @($wins | Where-Object { $r = New-Object FfDpiTestWin32+RECT; [void][FfDpiTestWin32]::GetWindowRect($_, [ref]$r); ($r.R - $r.L) -ge 400 })
        if ($big.Count -gt 0) { Start-Sleep -Milliseconds 1500; return @([FfDpiTestWin32]::Windows([uint32]$run.Process.Id)) }
        Start-Sleep -Milliseconds 250
    }
    throw 'The app showed no main window within 60 s.'
}
function Get-Awareness([IntPtr]$h) { [FfDpiTestWin32]::GetAwarenessFromDpiAwarenessContext([FfDpiTestWin32]::GetWindowDpiAwarenessContext($h)) }

function Get-FfSystemScale { $g = [Drawing.Graphics]::FromHwnd([IntPtr]::Zero); try { [double]$g.DpiX / 96.0 } finally { $g.Dispose() } }
$scale = Get-FfSystemScale
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea

$run = Start-FfApp ''
try {
    $windows = Wait-FfAppWindows $run
    $report = foreach ($h in $windows) {
        $r = New-Object FfDpiTestWin32+RECT; [void][FfDpiTestWin32]::GetWindowRect($h, [ref]$r)
        [pscustomobject]@{ Handle = $h; Awareness = (Get-Awareness $h); W = $r.R - $r.L; H = $r.B - $r.T; L = $r.L; T = $r.T; R = $r.R; B = $r.B }
    }
    $unaware = @($report | Where-Object { $_.Awareness -ne 1 })
    if ($unaware.Count -gt 0) { throw "App windows are not system DPI aware: $(($unaware | ForEach-Object { '{0}x{1} awareness={2}' -f $_.W, $_.H, $_.Awareness }) -join '; ')" }
    $main = $report | Sort-Object { $_.W * $_.H } -Descending | Select-Object -First 1
    # The main window is sized in DIP times the scale (at least 780 DIP wide) and fits the work area.
    if ($main.W -lt [Math]::Min($area.Width - 40, [Math]::Round(780 * $scale)) - 2) { throw "Main window is $($main.W) px wide at scale $scale (expected at least 780 DIP)." }
    $tolerance = [Math]::Ceiling(12 * $scale)
    if ($main.L -lt $area.Left - $tolerance -or $main.T -lt $area.Top - $tolerance -or $main.R -gt $area.Right + $tolerance -or $main.B -gt $area.Bottom + $tolerance) {
        throw "Main window ($($main.L),$($main.T))-($($main.R),$($main.B)) does not fit the work area $area."
    }
    $mainLine = '{0}x{1} px' -f $main.W, $main.H
} finally { Stop-FfApp $run }

'PASS: DPI opt-in before the first window; FF Assistant windows are system DPI aware (scale {0}); main window {1} is at least 780 DIP wide and fits the work area.' -f $scale, $mainLine
