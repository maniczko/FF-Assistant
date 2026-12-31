#requires -Version 5.1
# L3 Audio UI + CoreAudio Windows smoke verification (STA + real IMMDevice endpoint probe + WASAPI render check).
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName PresentationFramework

. (Join-Path $root 'scripts\WpfAudioSettingsCard.ps1')

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-l3-ui-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $cfgPath = Join-Path $tmpDir 'audio-output.json'
    Save-FfAudioOutputConfig -ConfigPath $cfgPath -Config ([pscustomobject]@{
        selectedId = 'hp-1'
        selectedName = 'Jabra Headphones'
        volume = 0.75
        duckingOptIn = $true
        duckFactor = 0.55
        voice = 'ash'
        model = 'gpt-4o-mini-tts'
    })

    $mockState = [pscustomobject]@{
        Outputs = @(
            [pscustomobject]@{ Id = 'hp-1'; Name = 'Jabra Headphones'; IsDefault = $false; RiskClass = 'safe_headphones' },
            [pscustomobject]@{ Id = 'spk-1'; Name = 'Realtek Speakers'; IsDefault = $true; RiskClass = 'caution_speakers' },
            [pscustomobject]@{ Id = 'vb-1'; Name = 'VB-Audio CABLE Input'; IsDefault = $false; RiskClass = 'blocked_virtual_loopback' }
        )
        CaptureDevices = @(
            [pscustomobject]@{ Id = 'mic-1'; Name = 'Microphone Array'; IsDefault = $true; RiskClass = 'capture_microphone' }
        )
        Played = New-Object 'System.Collections.Generic.List[object]'
    }

    $card = New-FfWpfAudioSettingsCard -Root $root -ConfigPath $cfgPath `
        -ListOutputsFn ({ [pscustomobject]@{ Outputs = $mockState.Outputs; CaptureDevices = $mockState.CaptureDevices } }.GetNewClosure()) `
        -PlayTestToneFn ({ param($id, $vol, $duck) [void]$mockState.Played.Add(@{ id = $id; vol = $vol; duck = $duck }); 'OK:' + $id }.GetNewClosure())

    $tag = $card.Tag
    if ($tag.RouteStatusText.Text -notmatch 'Bezpieczna trasa') { throw ('Expected safe route banner, got: ' + $tag.RouteStatusText.Text) }
    if (-not $tag.DuckCheckBox.IsChecked) { throw 'Expected persisted duckingOptIn checked' }

    # Click Test Sound on safe headphones
    $tag.TestButton.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Button]::ClickEvent)))
    if ($mockState.Played.Count -ne 1 -or $mockState.Played[0].id -ne 'hp-1') { throw 'Expected test tone call for hp-1' }

    # Switch to virtual loopback -> must block test tone and update warning banner
    $tag.Combo.SelectedIndex = 2
    if ($tag.RouteStatusText.Text -notmatch 'ZABLOKOWANE') { throw ('Expected blocked virtual banner, got: ' + $tag.RouteStatusText.Text) }
    $tag.TestButton.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Button]::ClickEvent)))
    if ($mockState.Played.Count -ne 1) { throw 'Virtual loopback should block test playback' }

    # Switch to headphones again, then simulate unplug -> fail closed without speaker fallback
    $tag.Combo.SelectedIndex = 0
    $tag.VolumeSlider.Value = 65
    $mockState.Outputs = @([pscustomobject]@{ Id = 'spk-1'; Name = 'Realtek Speakers'; IsDefault = $true; RiskClass = 'caution_speakers' })
    & $tag.RefreshOutputs
    if ($tag.Combo.SelectedIndex -ne -1) { throw 'Disconnected headphones must not fall back to speakers' }
    if ($tag.RouteStatusText.Text -notmatch 'Od') { throw ('Expected disconnected banner, got: ' + $tag.RouteStatusText.Text) }

    $reloaded = Read-FfAudioOutputConfig -ConfigPath $cfgPath
    if ($reloaded.selectedId -ne 'hp-1' -or [math]::Abs($reloaded.volume - 0.65) -gt 0.01 -or $reloaded.automaticOptIn -ne $false) {
        throw 'Audio config persistence contract violated'
    }

    # Verify real Windows CoreAudio output probe + WASAPI silent self-test + FF-RA-02 dispose/duck-guard contract
    $devs = & (Join-Path $root 'scripts\Get-FfAudioOutputs.ps1') -Detailed -IncludeCapture -Json | ConvertFrom-Json
    if ($devs.Outputs -and @($devs.Outputs).Count -gt 0) {
        $realId = @($devs.Outputs)[0].Id
        $selfOut = & (Join-Path $root 'scripts\Invoke-FfAudioPlayer.ps1') -SmokeSelfTest -DeviceId $realId
        if (($selfOut | Out-String) -notmatch 'PASS: WASAPI render self-test') { throw ('Unexpected WASAPI self-test output: ' + $selfOut) }
    } else {
        $selfOut = & (Join-Path $root 'scripts\Invoke-FfAudioPlayer.ps1') -SmokeSelfTest
        if (($selfOut | Out-String) -notmatch 'PASS: WASAPI render') { throw ('Unexpected compile self-test output: ' + $selfOut) }
    }

    # FF-RA-02: Verify concurrent DuckRestoreGuard calls execute restore strictly once across 8 OS threads
    $concurrentLedger = Join-Path $tmpDir 'duck-concurrent.json'
    [IO.File]::WriteAllText($concurrentLedger, '{"deviceId":"mock","items":[]}', [Text.UTF8Encoding]::new($false))
    [FfWasapiRender.DuckRestoreGuard]::VerifySingleRestoreConcurrency($concurrentLedger, 8)
    if ([IO.File]::Exists($concurrentLedger)) { throw 'FF-RA-02 ledger file was not deleted after atomic restore' }

    # FF-RA-09: Verify New-FfWpfAudioSettingsCard enumerates audio outputs asynchronously without blocking Dispatcher
    $asyncSw = [Diagnostics.Stopwatch]::StartNew()
    $asyncCard = New-FfWpfAudioSettingsCard -Root $root -ConfigPath $cfgPath
    $asyncSw.Stop()
    if ($asyncSw.ElapsedMilliseconds -gt 450) {
        throw ('FF-RA-09 async audio card blocked UI thread for ' + $asyncSw.ElapsedMilliseconds + ' ms')
    }
    if (-not $asyncCard.Tag.State.ProbeInFlight) {
        throw 'FF-RA-09 expected async ProbeInFlight=$true when no ListOutputsFn override is supplied'
    }
    # Pump WPF Dispatcher until async probe completes end-to-end (exercises DispatcherTimer.Tick closure cleanly)
    $waitUntil = [DateTime]::UtcNow.AddSeconds(6)
    while ($asyncCard.Tag.State.ProbeInFlight -and [DateTime]::UtcNow -lt $waitUntil) {
        $frame = New-Object Windows.Threading.DispatcherFrame
        $t = New-Object Windows.Threading.DispatcherTimer
        $t.Interval = [TimeSpan]::FromMilliseconds(50)
        $t.Add_Tick({ $t.Stop(); $frame.Continue = $false }.GetNewClosure())
        $t.Start()
        [Windows.Threading.Dispatcher]::PushFrame($frame)
    }
    if ($asyncCard.Tag.State.ProbeInFlight) {
        throw 'FF-RA-09 async probe did not complete within 6s when pumping Dispatcher'
    }
    # Also verify Unloaded cleans up an in-flight probe immediately
    & $asyncCard.Tag.RefreshOutputs $false
    $asyncCard.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.FrameworkElement]::UnloadedEvent)))
    if ($asyncCard.Tag.State.ProbeInFlight) {
        throw 'FF-RA-09 Unloaded event did not stop/dispose in-flight audio probe'
    }

    Write-Output 'PASS: L3 audio WPF settings card (-STA), async non-blocking probe, safe routing guard, unplug fail-closed, FF-RA-02 WASAPI Dispose/duck guard, and Windows WASAPI render self-test verified.'
} finally {
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
