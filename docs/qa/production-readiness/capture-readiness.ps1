#requires -Version 5.1
# Production-readiness capture: drives FF Assistant (Demo) and saves real screen pixels of each
# view/state at 1120 and 780 DIP, plus Coach in its dark theme, and writes timings.json.
# The main window is TopMost while capturing, so no other application can end up in a frame.
param([Parameter(Mandatory = $true)][string]$Repo, [Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, PresentationFramework, PresentationCore, WindowsBase
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class FfCap {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static List<IntPtr> Windows(uint p) { var l = new List<IntPtr>(); EnumWindows((h, x) => { uint q; GetWindowThreadProcessId(h, out q); if (q == p && IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero); return l; }
}
'@
[void](New-Item -ItemType Directory -Force -Path $Out)
$root = $Repo
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
function script:Start-Process { param([Parameter(Position = 0)][string]$FilePath, $ArgumentList, [string]$WindowStyle, [switch]$PassThru) }
$log = [Collections.Generic.List[string]]::new()
$timings = [ordered]@{}
function Find-Visual($node, [string]$typeName) {
  if ($null -eq $node) { return $null }
  if ($node.GetType().FullName -eq $typeName) { return $node }
  $n = 0; try { $n = [Windows.Media.VisualTreeHelper]::GetChildrenCount($node) } catch { return $null }
  for ($i = 0; $i -lt $n; $i++) { $r = Find-Visual ([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) $typeName; if ($r) { return $r } }
  return $null
}
function Pump([int]$ms = 150) { $u = [DateTime]::UtcNow.AddMilliseconds($ms); do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 15 } while ([DateTime]::UtcNow -lt $u) }
function Wait-Until([scriptblock]$c, [int]$t = 8000) { $u = [DateTime]::UtcNow.AddMilliseconds($t); do { [Windows.Forms.Application]::DoEvents(); if (& $c) { return $true }; Start-Sleep -Milliseconds 25 } while ([DateTime]::UtcNow -lt $u); return $false }
function Snap-Hwnd([IntPtr]$h, [string]$name) {
  $r = New-Object FfCap+RECT; [void][FfCap]::GetWindowRect($h, [ref]$r)
  $w = $r.R - $r.L; $hh = $r.B - $r.T; if ($w -le 0 -or $hh -le 0) { $log.Add("SKIP $name (empty)"); return }
  $bmp = New-Object Drawing.Bitmap $w, $hh; $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size); $g.Dispose()
  $bmp.Save((Join-Path $Out "$name.png"), [Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); $log.Add("OK   $name ${w}x$hh")
}
function Snap-Form([string]$name) { $form.Activate(); [void][FfCap]::SetForegroundWindow($form.Handle); Pump 350; Snap-Hwnd $form.Handle $name }
function Click($b) { if ($null -eq $b) { throw 'missing button' }; $b.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent)); Pump 250 }
function Step([string]$name, [scriptblock]$s) { try { & $s } catch { $log.Add("FAIL $name : $($_.Exception.Message)") } }
# Snap the first non-main visible window of this process (a modal), then close it with one of the given buttons.
function Snap-Modal([string]$name, [scriptblock]$trigger, [string[]]$close = @('AdCancelBtn', 'KeyCloseBtn', 'BdCloseBtn', 'CbCancelBtn', 'NpCancelBtn', 'CloseBtn', 'CancelBtn')) {
  $script:mDone = $false; $script:mName = $name; $script:mClose = $close; $script:mTicks = 0
  $t = New-Object Windows.Forms.Timer; $t.Interval = 400
  $t.Add_Tick({
    $script:mTicks++
    if ($script:mDone) { $this.Stop(); return }
    foreach ($h in [FfCap]::Windows([uint32]$PID)) {
      if ($h -eq $form.Handle) { continue }
      $src = [Windows.Interop.HwndSource]::FromHwnd($h); if ($null -eq $src) { continue }
      $fe = $src.RootVisual -as [Windows.FrameworkElement]; if ($null -eq $fe) { continue }
      $btn = $null; foreach ($n in $script:mClose) { $b = $fe.FindName($n); if ($null -ne $b) { $btn = $b; break } }
      if ($null -eq $btn) { continue }
      if ($script:mTicks -lt 3) { return }   # let it render and settle
      $script:mDone = $true; $this.Stop()
      Snap-Hwnd $h $script:mName
      $btn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent)); return
    }
    if ($script:mTicks -gt 40) { $script:mDone = $true; $this.Stop(); $log.Add("FAIL $($script:mName): modal not found") }
  })
  $t.Start(); try { & $trigger } finally { $t.Stop() }; Pump 300
}

$form = New-Object Windows.Forms.Form
$form.StartPosition = 'Manual'; $form.Location = New-Object Drawing.Point(0, 0)
$form.ClientSize = New-Object Drawing.Size(1120, 680)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox; $preview.Multiline = $true; $preview.SetBounds(20, 130, 640, 250)
$form.Controls.AddRange(@($status, $preview))
$prevLocal = $env:LOCALAPPDATA; $env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) ('ff-ui-audit-' + [guid]::NewGuid().ToString('N'))
try {
  $form.TopMost = $true
  $form.Show()
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
  if (-not (Wait-Until { $null -ne $form.Tag.WpfMainHost })) { throw 'main surface missing' }
  $timings['register_to_surface_ms'] = $sw.ElapsedMilliseconds
  $main = $form.Tag.WpfMainHost; $c = $main.Controls; $st = & $form.Tag.GetSessionState
  $st.ShowLiveConfirmFn = { param($t, $m, $i, $y, $n) return $true }
  Pump 800
  Step 'idle' { Snap-Form '01-main-idle-1120' }
  foreach ($w in 780, 640) { Step "idle$w" { $form.ClientSize = New-Object Drawing.Size($w, 680); Pump 500; Snap-Form "02-main-idle-$w" } }
  $form.ClientSize = New-Object Drawing.Size(1120, 680); Pump 400
  Step 'connect' { Click $c.BtnSession; [void](Wait-Until { $st.Connected -and $c.BtnHint.IsEnabled } 15000); Pump 600; Snap-Form '03-main-connected' }
  Step 'preview' { Click $c.BtnHint; [void](Wait-Until { $c.BtnApprove.IsEnabled -and $c.PreviewBox.Text } 15000); Pump 500; Snap-Form '04-main-preview' }
  Step 'scroll' { $sc = $main.Root.FindName('MainScroll'); if ($sc) { $sc.ScrollToEnd(); Pump 300; Snap-Form '05-main-scrolled'; $sc.ScrollToTop() } }
  Step 'paused' { & $form.Tag.TriggerLiveControl 'pause'; Pump 500; Snap-Form '06-main-live-paused'; & $form.Tag.TriggerLiveControl 'pause'; Pump 300 }
  Step 'muted' { & $form.Tag.TriggerLiveControl 'mute'; Pump 700; Snap-Form '06b-main-muted'; & $form.Tag.TriggerLiveControl 'mute'; Pump 300 }
  Step 'notification' {
    $wpf = $form.Tag.WpfNotification
    $md = "## Podsumowanie`n- **Decyzja:** wdrożenie przesunięte na piątek.`n- Ryzyko: zależność od zespołu płatności, żółta flaga.`n- Następny krok: Iwo potwierdza termin z Anną do środy.`n`n> Źródło: transkrypt 10:42–10:51"
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $wpf.SetState 'Podsumuj' $md 'Demo' $true $false $false 'summarize' $true; & $wpf.Present
    $timings['card_setstate_present_ms'] = $sw.ElapsedMilliseconds; Pump 900
    foreach ($h in [FfCap]::Windows([uint32]$PID)) { if ($h -ne $form.Handle) { Snap-Hwnd $h '07-notification-card'; break } }
    $long = (("## Długi tekst z polskimi znakami: zażółć gęślą jaźń`n- " + ('Bardzo długi punkt wypowiedzi, który musi się zawinąć bez obcinania. ' * 3) + "`n") * 4)
    & $wpf.SetState 'Podsumuj' $long 'Demo' $true $true $false 'summarize' $true; Pump 700
    foreach ($h in [FfCap]::Windows([uint32]$PID)) { if ($h -ne $form.Handle) { Snap-Hwnd $h '08-notification-long'; break } }
    & $wpf.Dismiss; Pump 300
  }
  foreach ($v in @(@('BtnCommands', '10-view-commands'), @('BtnKnowledge', '11-view-knowledge'), @('BtnEmotion', '12-view-tone'), @('BtnSettings', '13-view-settings'), @('BtnCalendar', '14-view-calendar'), @('BtnProductivity', '15-view-productivity'), @('BtnCoach', '16-view-coach'))) {
    Step $v[1] {
      $b = $c[$v[0]]; if ($null -eq $b) { $b = $main.Root.FindName($v[0]) }
      if ($null -eq $b -or $b.Visibility -ne 'Visible') { $log.Add("SKIP $($v[1]) (button hidden)"); return }
      $sw = [Diagnostics.Stopwatch]::StartNew()
      $b.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
      $timings["switch_$($v[1])_ms"] = $sw.ElapsedMilliseconds
      Pump 1500; Snap-Form $v[1]
      if ($v[0] -eq 'BtnCoach') {
        $wv = Find-Visual $main.Root 'Microsoft.Web.WebView2.Wpf.WebView2'
        if ($wv -and $wv.CoreWebView2) {
          [void]$wv.CoreWebView2.ExecuteScriptAsync("document.getElementById('themeToggle') && document.getElementById('themeToggle').click()"); Pump 1200
          Snap-Form "$($v[1])-dark"
          [void]$wv.CoreWebView2.ExecuteScriptAsync("document.getElementById('themeToggle') && document.getElementById('themeToggle').click()"); Pump 600
        } else { $log.Add('SKIP coach-dark (WebView2 not found)') }
      }
      $form.ClientSize = New-Object Drawing.Size(780, 680); Pump 700; Snap-Form "$($v[1])-780"
      $form.ClientSize = New-Object Drawing.Size(1120, 680); Pump 400
      if ($st.UnifiedEditor -and $st.UnifiedEditor.Leave) { [void](& $st.UnifiedEditor.Leave) }; Pump 400
    }
  }
  Step 'adhoc' { Snap-Modal '20-modal-adhoc' { Click $c.BtnAdHoc } }
  Step 'apikey' { if ($st.UnifiedEditor) { [void](& $st.UnifiedEditor.ShowSettings) }; Pump 400; Snap-Modal '21-modal-apikey' { Click $c.BtnApiKey } }
  Step 'budget' { Snap-Modal '22-modal-budget-notion' { Click $c.BtnDiagBudgetNotion } }
  Step 'leave' { if ($st.UnifiedEditor -and $st.UnifiedEditor.Leave) { [void](& $st.UnifiedEditor.Leave) }; Pump 300 }
  Step 'tray' {
    if ($st.TrayMenu) { $st.TrayMenu.Show($form, (New-Object Drawing.Point(300, 120))); Pump 600
      foreach ($h in [FfCap]::Windows([uint32]$PID)) { if ($h -ne $form.Handle -and $h -eq $st.TrayMenu.Handle) { Snap-Hwnd $h '23-tray-menu' } }
      $st.TrayMenu.Close(); Pump 200 }
  }
  Step 'stop' { Click $c.BtnSession; Pump 800; Snap-Form '09-main-after-stop' }
} finally {
  $log | Set-Content -Encoding UTF8 (Join-Path $Out 'capture-log.txt'); $log
  ($timings | ConvertTo-Json) | Set-Content -Encoding UTF8 (Join-Path $Out 'timings.json')
  try { $form.Close(); $form.Dispose() } catch {}
  $env:LOCALAPPDATA = $prevLocal
}
