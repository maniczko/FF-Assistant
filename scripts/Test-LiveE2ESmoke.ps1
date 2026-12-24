#requires -Version 5.1
<#
  Reusable live E2E smoke test for FF Assistant (ASCII-only for Windows PowerShell 5.1).
  Launches the installed build using the REAL user environment (no FF_LIVE_BUDGET_FILE override),
  clicks Podpowiedz twice against an active Fireflies recording, inspects the rendered WPF card
  for error text (without printing transcript or AI answer text), verifies diagnostics, and checks
  that zero live-manual.mjs worker processes remain after exit.
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = '',
    [int]$WaitSeconds = 18,
    [int]$Rounds = 2,
    [int]$IntervalMs = 900
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

if ([string]::IsNullOrWhiteSpace($InstallRoot)) {
    $progDir = Join-Path $env:LOCALAPPDATA 'Programs\FfAssistant-P0'
    $latest = Get-ChildItem $progDir -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($null -eq $latest) { throw 'No installed FF Assistant build found under Programs\FfAssistant-P0.' }
    $InstallRoot = $latest.FullName
}
$startScript = Join-Path $InstallRoot 'scripts\Start-Windows-LiveManual.ps1'
if (-not (Test-Path -LiteralPath $startScript -PathType Leaf)) {
    throw "Missing launcher script: $startScript"
}

# Real user environment: never override user budget or model.
Remove-Item Env:\FF_LIVE_BUDGET_FILE -ErrorAction SilentlyContinue
Remove-Item Env:\FF_OPENAI_MODEL -ErrorAction SilentlyContinue
Remove-Item Env:\FF_LIVE_LEDGER_PATH -ErrorAction SilentlyContinue

$diagLog = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\fireflies-capture-diag.jsonl'
$beforeLines = if (Test-Path -LiteralPath $diagLog) { @(Get-Content -LiteralPath $diagLog).Count } else { 0 }

$errRegex = 'za d\S*ugi|odrzuci\S*o|nie uda\S*o si|nie potwierdzono|granica spotkania|worker nie odpowiada|wyga\S*|brak klucza|budget_|pricing_unavailable|ai_unauthorized|user_changed|transcript_tab_required'
$btnCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$txtCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)

function Find-FfBtn($win, [string]$pat) {
    $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
    foreach ($b in $all) { if ([string]$b.Current.Name -match $pat) { return $b } }
    return $null
}

function Get-FfCardState([int]$procId) {
    $pc = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $procId)
    $wins = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $pc)
    $texts = [Collections.Generic.List[string]]::new()
    $cardCount = 0
    foreach ($w in $wins) {
        if ([string]$w.Current.Name -like 'FF Assistant | *') { continue }
        $cardCount++
        $txs = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $txtCond)
        foreach ($t in $txs) {
            $n = [string]$t.Current.Name
            if (-not [string]::IsNullOrWhiteSpace($n)) { $texts.Add($n) }
        }
    }
    $joined = ($texts -join ' ')
    $hasErr = ($joined -match $errRegex)
    return [pscustomobject]@{
        CardCount = $cardCount
        TextLen = $joined.Length
        HasError = $hasErr
        ErrToken = $(if ($hasErr) { [string]$Matches[0] } else { '' })
    }
}

$p = Start-Process powershell.exe -ArgumentList @('-NoLogo','-NoProfile','-STA','-File',"`"$startScript`"",'-DesktopMode','Live') -PassThru -WindowStyle Normal
$failed = $false
try {
    $ffWin = $null
    $pidCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $p.Id)
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 300
        $c = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $pidCond)
        if ($null -ne $c -and [string]$c.Current.Name -like 'FF Assistant | *') { $ffWin = $c; break }
    }
    if ($null -eq $ffWin) { Write-Output 'S1_WINDOW=FAIL'; exit 1 }
    Write-Output ("S1_TITLE=" + $ffWin.Current.Name)

    $stopBtn = $null
    for ($i = 0; $i -lt 30; $i++) {
        $stopBtn = Find-FfBtn $ffWin 'Zatrzymaj sesj'
        if ($null -ne $stopBtn -and $stopBtn.Current.IsEnabled) { break }
        $startBtn = Find-FfBtn $ffWin 'Rozpocznij sesj'
        if ($null -ne $startBtn -and $startBtn.Current.IsEnabled) {
            $startBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        Start-Sleep -Milliseconds 400
    }
    if ($null -eq $stopBtn) { Write-Output 'S2_SESSION=FAIL'; exit 1 }
    Write-Output 'S2_SESSION=PASS'

    $maxPolls = [Math]::Max(4, [int]($WaitSeconds * 2))
    $totalRounds = [Math]::Max(1, [Math]::Min(50, $Rounds))
    foreach ($round in 1..$totalRounds) {
        Start-Sleep -Milliseconds ([Math]::Max(200, $IntervalMs))
        $hintBtn = $null
        for ($w = 0; $w -lt 24; $w++) {
            $cand = Find-FfBtn $ffWin '^Podpowied'
            if ($null -ne $cand -and $cand.Current.IsEnabled) { $hintBtn = $cand; break }
            Start-Sleep -Milliseconds 500
        }
        if ($null -eq $hintBtn) { Write-Output "S${round}_HINT=FAIL(button_disabled_or_missing)"; $failed = $true; break }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hintBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $card = $null
        for ($i = 0; $i -lt $maxPolls; $i++) {
            Start-Sleep -Milliseconds 500
            $card = Get-FfCardState $p.Id
            if ($card.HasError) { break }
            if ($i -ge 6 -and $card.CardCount -ge 1 -and $card.TextLen -ge 60) { break }
        }
        $sw.Stop()
        Write-Output ("S_CLICK_${round} ms=$([int]$sw.ElapsedMilliseconds) cards=$($card.CardCount) textLen=$($card.TextLen) hasError=$($card.HasError) errToken='$($card.ErrToken)'")
        if ($card.HasError) { $failed = $true }
    }

    $stopEnd = Find-FfBtn $ffWin 'Zatrzymaj sesj'
    $alive = ($null -ne $stopEnd -and $stopEnd.Current.IsEnabled)
    Write-Output ("S_SESSION_ALIVE=" + $(if ($alive) { 'PASS' } else { 'FAIL' }))
    if (-not $alive) { $failed = $true }

    $afterLines = if (Test-Path -LiteralPath $diagLog) { @(Get-Content -LiteralPath $diagLog) } else { @() }
    if ($afterLines.Count -gt $beforeLines) {
        $afterLines[$beforeLines..($afterLines.Count - 1)] | ForEach-Object {
            try {
                $o = $_ | ConvertFrom-Json
                $t = if ($o.timing) { ($o.timing | ConvertTo-Json -Compress) } else { '' }
                $d = if ($o.diag) { " diag=$($o.diag)" } else { '' }
                Write-Output ("DIAG: $($o.ts) kind=$($o.kind) ok=$($o.ok) code=$($o.code)$d timing=$t")
            } catch {}
        }
    }

    if ($null -ne $stopEnd) {
        $stopEnd.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        Start-Sleep -Seconds 2
    }
} finally {
    try { if (-not $p.HasExited) { [void]$p.CloseMainWindow(); Start-Sleep -Milliseconds 1200 } } catch {}
    try { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } catch {}
}

Start-Sleep -Milliseconds 800
$leftNode = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'live-manual\.mjs' })
Write-Output ("S_CLEAN_EXIT_NODE_LEFT=" + $leftNode.Count)
if ($leftNode.Count -gt 0) { $failed = $true }
if ($failed) { exit 1 }
exit 0
