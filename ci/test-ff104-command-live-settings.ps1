#requires -version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff104-command-live-settings.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'apps\desktop-windows-test\Commands.ps1')
. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff104-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $cmdPath = Join-Path $tmpDir 'commands.json'
    $actPath = Join-Path $tmpDir 'action-shortcuts.json'
    # Legacy command with non-preset custom AutoHideSeconds / CooldownSeconds / MaxCostUsd
    $seed = @(
        [pscustomobject]@{
            Id = 'ff104-legacy'
            Name = 'Legacy Live Test'
            Prompt = 'Podsumuj krotko.'
            Shortcut = ''
            Enabled = $true
            Profile = 'extended'
            OutputMode = 'both'
            Language = 'pl'
            Style = 'structured'
            Length = 'detailed'
            TriggerMode = 'oneClick'
            AutoHideSeconds = 18
            WindowSeconds = 60
            CooldownSeconds = 42
            MaxCostUsd = 0.15
            AutoAudio = $false
        }
    )
    Export-FirefliesCommands -Path $cmdPath -Commands $seed

    $ed = & (Join-Path $repoRoot 'apps\desktop-windows-test\Edytor-polecen.ps1') -ConfigPath $cmdPath -PassThru
    try {
        foreach ($prop in @('LengthBox','TriggerModeBox','WindowSecondsBox','AutoHideBox','CooldownBox','MaxCostBox','AutoAudioBox')) {
            if ($null -eq $ed.$prop) { throw "Missing editor control: $prop" }
        }
        # 1) Legacy custom values must load losslessly into combo tags
        if ([string]$ed.LengthBox.SelectedItem.Tag -cne 'detailed') { throw "Expected detailed, got $($ed.LengthBox.SelectedItem.Tag)" }
        if ([string]$ed.TriggerModeBox.SelectedItem.Tag -cne 'oneClick') { throw "Expected oneClick, got $($ed.TriggerModeBox.SelectedItem.Tag)" }
        if ([string]$ed.WindowSecondsBox.SelectedItem.Tag -cne '60') { throw "Expected WindowSeconds 60, got $($ed.WindowSecondsBox.SelectedItem.Tag)" }
        if ([string]$ed.AutoHideBox.SelectedItem.Tag -cne '18') { throw "Expected custom AutoHide 18, got $($ed.AutoHideBox.SelectedItem.Tag)" }
        if ([string]$ed.CooldownBox.SelectedItem.Tag -cne '42') { throw "Expected custom Cooldown 42, got $($ed.CooldownBox.SelectedItem.Tag)" }
        if ([string]$ed.MaxCostBox.SelectedItem.Tag -cne '0.15') { throw "Expected custom MaxCost 0.15, got $($ed.MaxCostBox.SelectedItem.Tag)" }
        if ([bool]$ed.AutoAudioBox.IsChecked) { throw 'Expected AutoAudio false by default' }

        # 2) Edit fields via WPF controls and persist
        $selectTag = {
            param($cb, [string]$t)
            for ($i = 0; $i -lt $cb.Items.Count; $i++) {
                if ([string]$cb.Items[$i].Tag -ceq $t) { $cb.SelectedIndex = $i; return }
            }
            throw "Tag '$t' not found in $($cb.Name)"
        }
        & $selectTag $ed.LengthBox 'brief'
        & $selectTag $ed.TriggerModeBox 'manual'
        & $selectTag $ed.WindowSecondsBox '120'
        & $selectTag $ed.AutoHideBox '30'
        & $selectTag $ed.CooldownBox '15'
        & $selectTag $ed.MaxCostBox '0.05'
        $ed.AutoAudioBox.IsChecked = $true

        $ed.SaveBtn.RaiseEvent((New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
        if ($ed.StatusLabel.Text -notlike 'Zapisano*') { throw "Save status unexpected: $($ed.StatusLabel.Text)" }
    } finally {
        if ($null -ne $ed.Window) { $ed.Window.Close() }
    }

    $reloaded = @(Read-FirefliesCommands -Path $cmdPath)
    if ($reloaded.Count -ne 1) { throw 'Expected 1 reloaded command' }
    $r = $reloaded[0]
    if ($r.Length -cne 'brief') { throw "Reloaded Length mismatch: $($r.Length)" }
    if ($r.TriggerMode -cne 'manual') { throw "Reloaded TriggerMode mismatch: $($r.TriggerMode)" }
    if ($r.WindowSeconds -ne 120) { throw "Reloaded WindowSeconds mismatch: $($r.WindowSeconds)" }
    if ($r.AutoHideSeconds -ne 30) { throw "Reloaded AutoHideSeconds mismatch: $($r.AutoHideSeconds)" }
    if ($r.CooldownSeconds -ne 15) { throw "Reloaded CooldownSeconds mismatch: $($r.CooldownSeconds)" }
    if ([math]::Abs([double]$r.MaxCostUsd - 0.05) -gt 0.0001) { throw "Reloaded MaxCostUsd mismatch: $($r.MaxCostUsd)" }
    if (-not $r.AutoAudio) { throw 'Reloaded AutoAudio expected True' }

    Write-Output 'PASS: FF-104 Command Studio Live settings & lossless persistence verified.'
} finally {
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}