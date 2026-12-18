#requires -Version 5.1
# FF-125: Stop audio / Pause Live / Mute through the real UI dispatch (hotkey ids and mouse buttons), JSONL worker,
# synthetic desktop fixture. ASCII-only source.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = Split-Path -Parent $PSScriptRoot
$env:FF_SUGGESTION_PROFILE_FILE = Join-Path ([IO.Path]::GetTempPath()) ('ff-suggestion-profile-' + [guid]::NewGuid().ToString('N') + '.json')
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
function Assert-True($cond, $msg) { if (-not $cond) { throw "FAIL: $msg" } }

# Defaults: three separate shortcuts, valid, no clash with commands; Logitech/mouse buttons can take each action.
$d = Get-DefaultFirefliesActionShortcuts
Assert-True ($d.stopAudio -ceq 'Ctrl+Alt+Shift+S' -and $d.pauseLive -ceq 'Ctrl+Alt+Shift+P' -and $d.muteAudio -ceq 'Ctrl+Alt+Shift+M') 'default shortcuts'
Assert-True (Assert-FirefliesActionShortcuts -ActionShortcuts $d -Commands @(Get-DefaultFirefliesCommands)) 'defaults pass validation with default commands'
$mouse = Get-FirefliesAllowedMouseActions
Assert-True (('stop_audio', 'pause_live', 'mute_audio' | Where-Object { $_ -in $mouse }).Count -eq 3) 'mouse actions'
$custom = ConvertTo-NormalizedFirefliesActionShortcuts ([pscustomobject]@{ stopAudio = 'Ctrl+Alt+F12'; pauseLive = ''; mouseXButton1 = 'pause_live' })
Assert-True ($custom.stopAudio -ceq 'Ctrl+Alt+F12' -and $custom.pauseLive -ceq '' -and $custom.muteAudio -ceq 'Ctrl+Alt+Shift+M' -and $custom.mouseXButton1 -ceq 'pause_live') 'custom values kept, missing get defaults'
$clash = $false
try { [void](Assert-FirefliesActionShortcuts -ActionShortcuts ([pscustomobject]@{ stopAudio = 'Ctrl+Alt+Shift+P'; pauseLive = 'Ctrl+Alt+Shift+P' })) } catch { $clash = $true }
Assert-True $clash 'the same shortcut for two controls is refused'

$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(900,640)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$preview.Multiline = $true
$form.Controls.AddRange(@($status,$preview))
function Wait-State([scriptblock]$Condition,[string]$Step,[int]$Seconds=10) {
    $until = [datetime]::UtcNow.AddSeconds($Seconds)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 40
    } while ([datetime]::UtcNow -lt $until)
    $s = & $form.Tag.GetSessionState
    throw "FAIL at $Step (connected=$($s.Connected), paused=$($s.LivePaused), muted=$($s.AudioMuted), status='$($status.Text)')"
}
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $start = $form.Controls.Find('FfLiveStartButton',$true)[0]
    $hint = $form.Controls.Find('FfLiveHintButton',$true)[0]
    $start.PerformClick()
    Wait-State { $hint.Enabled } 'desktop start'
    $s = & $form.Tag.GetSessionState

    & $form.Tag.TriggerActionHotkey '__ff_action:pause_live'
    Wait-State { $s.LivePaused } 'pause by hotkey'
    Wait-State { $status.Text -like 'Live wstrzymany*' } 'pause status'
    $hint.PerformClick()
    Wait-State { $status.Text -like '*Live jest wstrzymany*' } 'hint refused while paused'
    Wait-State { -not $s.DesktopRequest } 'request cleared'

    & $form.Tag.TriggerActionHotkey '__ff_action:mute_audio'
    Wait-State { $s.AudioMuted } 'mute by hotkey'
    Assert-True $s.LivePaused 'mute keeps the pause'
    & $form.Tag.TriggerActionHotkey '__ff_action:stop_audio'
    Wait-State { $status.Text -like 'Nic nie jest teraz odczytywane*' } 'stop audio reported'
    Assert-True ($s.LivePaused -and $s.AudioMuted) 'stop audio changes neither pause nor mute'

    # Logitech / side mouse button mapped to Pause: the same toggle resumes.
    $s.ActionShortcuts = ConvertTo-NormalizedFirefliesActionShortcuts ([pscustomobject]@{ mouseHookEnabled = $true; mouseXButton1 = 'pause_live'; mouseXButton2 = 'mute_audio' })
    Assert-True (& $form.Tag.TriggerMouseAction 1) 'mouse button dispatches pause'
    Wait-State { -not $s.LivePaused } 'resume by mouse button'
    Assert-True $s.AudioMuted 'resume does not unmute'
    Assert-True (& $form.Tag.TriggerMouseAction 2) 'mouse button dispatches mute'
    Wait-State { -not $s.AudioMuted } 'unmute by mouse button'

    $stopSession = $form.Controls.Find('FfLiveStopButton',$true)[0]
    $stopSession.PerformClick()
    Wait-State { $start.Enabled } 'stop desktop session'
    Assert-True (-not (& $form.Tag.TriggerLiveControl 'pause')) 'controls do nothing without a session'
    Write-Output 'PASS: FF-125 Stop audio / Pause Live / Mute via hotkeys and mouse buttons; paused hint refused; toggles independent.'
} finally { $form.Close(); $form.Dispose() }
