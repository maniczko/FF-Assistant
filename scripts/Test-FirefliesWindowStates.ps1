#requires -Version 5.1
<#
  Read-only diagnostic probe for Hypotheses A1-A4 (Chromium UIA freshness across window states)
  and Hypothesis C (scrollArea direct children structure) on Fireflies Desktop 2.x.
  ASCII-only. NEVER prints transcript text, speaker speech, or user paths - numbers/codes only.
#>
[CmdletBinding()]
param(
    [int]$DwellSeconds = 6,
    [switch]$SkipMinimize
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
. (Join-Path $PSScriptRoot 'FirefliesTranscriptTokens.ps1')

Initialize-FfCollapseWin32
$ids = @(Get-FfProcessIds)
if (-not $ids.Count) { Write-Output '{"ok":false,"code":"fireflies_not_running"}'; exit 1 }

$open = Invoke-FfOpenLiveSurface -ProcessIds $ids -TimeoutMs 5000
if (-not $open.ok) { Write-Output ('{"ok":false,"code":"' + [string]$open.code + '"}'); exit 1 }
Start-Sleep -Milliseconds 350

$obs = Get-FfObservation -ProcessIds $ids
if ($obs.ok -and $obs.state.tab -ne 'transcript' -and $null -ne $obs.transcript) {
    [void](Invoke-FfElement $obs.transcript)
    Start-Sleep -Milliseconds 400
    $obs = Get-FfObservation -ProcessIds $ids
}
if (-not $obs.ok -or $obs.state.tab -ne 'transcript') {
    Write-Output ('{"ok":false,"code":"transcript_not_ready","obsCode":"' + [string]$obs.code + '"}')
    exit 1
}

$win = $obs.window
$hwnd = [IntPtr][int64]$win.Current.NativeWindowHandle

function Measure-FfProbeOnce {
    param($Window, [string]$Label)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $b = Find-FfSurfaceBucketed -Window $Window
    $res = Get-FfTranscriptTokens -Window $Window -SurfaceBuckets $b
    $sw.Stop()
    $off = $false
    try { $off = [bool]$Window.Current.IsOffscreen } catch {}
    $lastStamp = ''
    if ($res.ok -and $null -ne $res.tokens) {
        for ($i = $res.tokens.Count - 1; $i -ge 0; $i--) {
            if ([string]$res.tokens[$i] -match '(?:\d{1,3}:)?\d{1,3}:[0-5]\d') {
                $lastStamp = $Matches[0]
                break
            }
        }
    }
    return [ordered]@{
        state = $Label
        ok = [bool]$res.ok
        code = $(if ($res.code) { [string]$res.code } else { $null })
        diag = [string]$res.diag
        tokens = $(if ($res.ok -and $null -ne $res.tokens) { $res.tokens.Count } else { 0 })
        lastStamp = $lastStamp
        offscreen = $off
        ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 1)
    }
}

# Hypothesis C: inspect scrollArea direct child hierarchy (counts & types only, zero text).
$scrollInfo = [ordered]@{ ok = $false }
try {
    $b0 = Find-FfSurfaceBucketed -Window $win
    $surf0 = Get-FfTranscriptSurface -Window $win -Buckets $b0
    if ($surf0.ok) {
        $scrollers = @($surf0.panel.FindAll([System.Windows.Automation.TreeScope]::Descendants, $script:FfTokScrollCond))
        $scrollInfo.scrollerCount = $scrollers.Count
        if ($scrollers.Count -ge 1) {
            $sc = $scrollers[0]
            $kids = @($sc.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition))
            $scrollInfo.ok = $true
            $scrollInfo.directChildCount = $kids.Count
            $scrollInfo.directChildTypes = @($kids | Select-Object -First 8 | ForEach-Object { [string]$_.Current.ControlType.ProgrammaticName })
            if ($kids.Count -eq 1) {
                $grandKids = @($kids[0].FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition))
                $scrollInfo.level2ChildCount = $grandKids.Count
            }
        }
    }
} catch {
    $scrollInfo.error = 'inspect_failed'
}

$samples = [Collections.Generic.List[object]]::new()
try {
    # State 0: Normal visible baseline
    [void]$samples.Add((Measure-FfProbeOnce -Window $win -Label 'normal_t0'))

    # State A3: Occluded behind other windows (HWND_BOTTOM, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)
    [void][FfUiaCollapseWin32]::SetWindowPos($hwnd, [IntPtr]::new(1), 0, 0, 0, 0, [uint32]0x0013)
    Start-Sleep -Seconds ([Math]::Max(1, $DwellSeconds))
    [void]$samples.Add((Measure-FfProbeOnce -Window $win -Label 'occluded_hwnd_bottom'))

    # State A1: Minimized (SW_MINIMIZE = 6)
    if (-not $SkipMinimize) {
        [void][FfUiaCollapseWin32]::ShowWindowAsync($hwnd, 6)
        Start-Sleep -Seconds ([Math]::Max(1, $DwellSeconds))
        [void]$samples.Add((Measure-FfProbeOnce -Window $win -Label 'minimized_sw_minimize'))
        # Restore non-activating (SW_SHOWNOACTIVATE = 4)
        [void][FfUiaCollapseWin32]::ShowWindowAsync($hwnd, 4)
        Start-Sleep -Milliseconds 500
        [void]$samples.Add((Measure-FfProbeOnce -Window $win -Label 'after_restore_shownoactivate'))
    }
} finally {
    try { [void][FfUiaCollapseWin32]::ShowWindowAsync($hwnd, 4) } catch {}
}

$out = [ordered]@{
    ok = $true
    dwellSeconds = $DwellSeconds
    hypothesisC_scrollHierarchy = $scrollInfo
    hypothesisA_windowStates = $samples.ToArray()
}
Write-Output ($out | ConvertTo-Json -Depth 6)
