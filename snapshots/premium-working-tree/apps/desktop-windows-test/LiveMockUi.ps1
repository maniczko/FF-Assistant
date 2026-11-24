#requires -Version 5.1
<#
FF-141 experimental integration into the RECOVERED v4 WinForms host.
NO Fireflies or OpenAI access, NO audio, NO clipboard modification, NO transcript
capture, NO background listening. A user-clicked button reads synthetic fixtures
from a separate Node.js worker and writes a short hint to v4's STATUS label.
This file is deliberately outside legacy/v4-recovered-candidate/.
#>
function Register-FfLiveMockUi {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)]$Form,
        [Parameter(Mandatory=$true)]$Status,
        [Parameter(Mandatory=$true)][string]$Root
    )
    $bridge = Join-Path $Root 'integration\mock-hint.mjs'
    $button = New-Object Windows.Forms.Button
    $button.Name = 'FfLiveMockButton'
    $button.Text = 'LIVE: DEMO'
    $button.SetBounds(423,19,105,27)
    $button.Anchor = 'Top, Right'
    $button.FlatStyle = 'Flat'
    $button.BackColor = [Drawing.Color]::FromArgb(54,44,74)
    $button.ForeColor = [Drawing.Color]::White
    $button.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(88,71,126)
    $button.Font = New-Object Drawing.Font('Segoe UI',8)
    $button.TabStop = $true
    $Form.Controls.Add($button)

    $state = [pscustomobject]@{ Process = $null; DeadlineUtc = [DateTime]::MinValue }
    $poll = New-Object Windows.Forms.Timer
    $poll.Interval = 150
    $poll.Add_Tick({
        if ($null -eq $state.Process) { return }
        $p = $state.Process
        if (-not $p.HasExited) {
            if ([DateTime]::UtcNow -gt $state.DeadlineUtc) {
                try { $p.Kill() } catch {}
                $Status.Text = 'LIVE MOCK: przekroczono czas. Nie uruchomiono API.'
                $p.Dispose()
                $state.Process = $null
                $button.Enabled = $true
            }
            return
        }
        $state.Process = $null
        $button.Enabled = $true
        try {
            if ($p.ExitCode -ne 0) { throw 'Node worker failed' }
            $json = $p.StandardOutput.ReadToEnd().Trim()
            if ($json.Length -lt 2 -or $json.Length -gt 8192 -or $json.Contains("`n")) { throw 'Invalid JSON length or multiple messages' }
            $hint = ConvertFrom-Json -InputObject $json -ErrorAction Stop
            if ($hint.schemaVersion -ne 1 -or $hint.type -ne 'hint.ready' -or
                $hint.origin -ne 'synthetic-fixture-only' -or $hint.stale -ne $false -or
                [string]::IsNullOrWhiteSpace([string]$hint.shortAnswer) -or
                ([string]$hint.shortAnswer).Length -gt 240 -or
                [string]::IsNullOrWhiteSpace([string]$hint.jobId) -or
                [string]::IsNullOrWhiteSpace([string]$hint.meetingId) -or
                @($hint.sourceChunkIds).Count -lt 1) { throw 'Invalid test hint response' }
            $Status.Text = 'LIVE MOCK: ' + [string]$hint.shortAnswer
        } catch {
            $Status.Text = 'LIVE MOCK: błąd odpowiedzi testowej. Nie wysłano danych do AI.'
        } finally {
            $p.Dispose()
        }
    }.GetNewClosure())

    $button.Add_Click({
        if ($null -ne $state.Process) { return }
        try {
            if (-not (Test-Path -LiteralPath $bridge -PathType Leaf)) { throw 'Node bridge missing' }
            $node = Get-Command node.exe -ErrorAction SilentlyContinue
            if (-not $node) { $node = Get-Command node -ErrorAction Stop }
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = $node.Source
            $psi.Arguments = '"' + $bridge + '" --mock'
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $false
            $state.Process = [Diagnostics.Process]::Start($psi)
            if (-not $state.Process) { throw 'Process not started' }
            $state.DeadlineUtc = [DateTime]::UtcNow.AddSeconds(10)
            $button.Enabled = $false
            $Status.Text = 'LIVE MOCK: przygotowuję testową podpowiedź…'
        } catch {
            if ($state.Process) { try { $state.Process.Dispose() } catch {} }
            $state.Process = $null
            $button.Enabled = $true
            $Status.Text = 'LIVE MOCK: wymaga Node.js i plików projektu. Bez transmisji danych.'
        }
    }.GetNewClosure())

    $Form.Add_FormClosed({
        $poll.Stop()
        $poll.Dispose()
        if ($state.Process) {
            try { if (-not $state.Process.HasExited) { $state.Process.Kill() } } catch {}
            $state.Process.Dispose()
            $state.Process = $null
        }
    }.GetNewClosure())
    $poll.Start()
}
