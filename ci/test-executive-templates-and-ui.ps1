#requires -Version 5.1
# Verifies Executive Command Templates (BLUF, SCQA, PREP, Bridging, Bad News), Web Coach typography/sidebar polish, and EmbeddedCalendar error recovery.
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot

. (Join-Path $root 'apps\desktop-windows-test\Commands.ps1')
. (Join-Path $root 'scripts\ExecutiveCommandTemplates.ps1')

$tpls = @(Get-FfExecutiveCommandTemplates)
if ($tpls.Count -ne 5) { throw ('Expected 5 executive templates, got ' + $tpls.Count) }
$seenIds = @{}
foreach ($t in $tpls) {
    $norm = ConvertTo-NormalizedFirefliesCommand $t
    if ([string]::IsNullOrWhiteSpace($norm.Id) -or [string]::IsNullOrWhiteSpace($norm.Name) -or [string]::IsNullOrWhiteSpace($norm.Prompt)) {
        throw ('Normalized executive template invalid: ' + $t.Id)
    }
    if ($seenIds.ContainsKey($norm.Id)) { throw ('Duplicate template id: ' + $norm.Id) }
    $seenIds[$norm.Id] = $true
}

$coachHtml = [IO.File]::ReadAllText((Join-Path $root 'integration\calendar\web\coach.html'), [Text.Encoding]::UTF8)
if ($coachHtml -match '<details\s+id="sdDetails"\s+open') { throw 'Stream Deck details must start collapsed when optional/unconnected (H8)' }
if ($coachHtml -match '\$10\.00') { throw 'Hardcoded $10.00 wallet placeholder must not appear in coach.html' }

$coachCss = [IO.File]::ReadAllText((Join-Path $root 'integration\calendar\web\coach.css'), [Text.Encoding]::UTF8)
$fontSizes = [regex]::Matches($coachCss, 'font-size\s*:\s*([^;}\r\n]+)') | ForEach-Object { $_.Groups[1].Value.Trim() } | Select-Object -Unique
if (@($fontSizes).Count -gt 6) { throw ('Expected <= 6 font-size scale steps in coach.css, got ' + (@($fontSizes) -join ', ')) }

$embSrc = [IO.File]::ReadAllText((Join-Path $root 'scripts\EmbeddedCalendar.ps1'), [Text.Encoding]::UTF8)
if (-not $embSrc.Contains('DefaultBackgroundColor') -or -not $embSrc.Contains('btnRetryWeb')) {
    throw 'EmbeddedCalendar.ps1 must set DefaultBackgroundColor and visible retry error overlay'
}

Write-Output 'PASS: Executive templates (5/5), Coach Web H8/typography scale, and EmbeddedCalendar fallback verified.'
