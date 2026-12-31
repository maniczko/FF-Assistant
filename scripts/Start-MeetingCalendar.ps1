#requires -Version 5.1
param([switch]$Offline, [switch]$Coach)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$profileDir = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
$lifecycleScript = Join-Path $PSScriptRoot 'FfProcessLifecycle.ps1'
if ([IO.File]::Exists($lifecycleScript)) { . $lifecycleScript }
$handoffJsonInMemory = ''
if (-not [string]::IsNullOrWhiteSpace($env:FF_COACH_HANDOFF_B64)) {
    try {
        $handoffJsonInMemory = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:FF_COACH_HANDOFF_B64))
    } catch { $handoffJsonInMemory = '' }
    $env:FF_COACH_HANDOFF_B64 = $null
}
if ([string]::IsNullOrWhiteSpace($handoffJsonInMemory) -and (Test-Path 'Function:\Unprotect-FfCoachPendingHandoff')) {
    $handoffJsonInMemory = [string](Unprotect-FfCoachPendingHandoff -ProfileRoot $profileDir -Consume)
}
$handoffWritten = (-not [string]::IsNullOrWhiteSpace($handoffJsonInMemory))
$sendLoopbackHandoff = {
    param([string]$Origin, [string]$SessionToken, [string]$RawHandoffJson)
    if ([string]::IsNullOrWhiteSpace($RawHandoffJson) -or [string]::IsNullOrWhiteSpace($Origin) -or [string]::IsNullOrWhiteSpace($SessionToken)) { return }
    try {
        $parsed = $RawHandoffJson | ConvertFrom-Json -ErrorAction Stop
        $payload = (@{ action = 'set_handoff'; handoff = $parsed } | ConvertTo-Json -Depth 6 -Compress)
        $req = [System.Net.HttpWebRequest]::Create(($Origin + '/coach'))
        $req.Method = 'POST'
        $req.ContentType = 'application/json; charset=utf-8'
        $req.Headers.Add('x-ff-calendar', $SessionToken)
        $req.Timeout = 3000
        $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
        $req.ContentLength = $bytes.Length
        $st = $req.GetRequestStream()
        try { $st.Write($bytes, 0, $bytes.Length) } finally { $st.Close() }
        $rs = $req.GetResponse()
        try {} finally { $rs.Close() }
    } catch {}
}
$mutex = New-Object Threading.Mutex($false, 'Local\FfAssistantMeetingCalendar')
$owned = $false
$worker = $null
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) {
        $shell = New-Object -ComObject WScript.Shell
        $targetTitle = if ($Coach) { 'Executive Communication Coach' } else { 'Kalendarz spotkań' }
        if (-not $handoffWritten -and $shell.AppActivate($targetTitle)) { return }
        $runtimePath = Join-Path $profileDir 'Calendar\coach-runtime.json'
        if ([IO.File]::Exists($runtimePath)) {
            try {
                $rt = [IO.File]::ReadAllText($runtimePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
                $edge = @(
                    (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft\Edge\Application\msedge.exe')
                    (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Microsoft\Edge\Application\msedge.exe')
                ) | Where-Object { [IO.File]::Exists($_) } | Select-Object -First 1
                if ($edge -and $rt.origin -and $rt.session) {
                    if ($handoffWritten) { & $sendLoopbackHandoff ([string]$rt.origin) ([string]$rt.session) $handoffJsonInMemory; $handoffJsonInMemory = '' }
                    $targetUrl = if ($Coach) { "$($rt.origin)/coach-ui#$($rt.session)" } else { "$($rt.origin)/#$($rt.session)" }
                    $edgeInfo = New-Object Diagnostics.ProcessStartInfo
                    $edgeInfo.FileName = $edge
                    $edgeInfo.UseShellExecute = $false
                    $edgeInfo.Arguments = '--no-first-run --disable-background-mode --disable-sync --disable-extensions --user-data-dir="' + (Join-Path $profileDir 'CalendarWindow') + '" --app="' + $targetUrl + '"'
                    foreach ($name in @('NOTION_API_KEY','OPENAI_API_KEY','FIREFLIES_API_KEY')) { $edgeInfo.EnvironmentVariables.Remove($name) }
                    [void][Diagnostics.Process]::Start($edgeInfo)
                    return
                }
            } catch {}
        }
        [void]$shell.AppActivate('Kalendarz spotkań')
        return
    }
    . (Join-Path $PSScriptRoot 'ApiSecretStore.ps1')
    $edge = @(
        (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft\Edge\Application\msedge.exe')
        (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Microsoft\Edge\Application\msedge.exe')
    ) | Where-Object { [IO.File]::Exists($_) } | Select-Object -First 1
    if (-not $edge) { throw 'Nie znaleziono Microsoft Edge.' }
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $psi.Arguments = '"' + (Join-Path $root 'integration\calendar\server.mjs') + '"'
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardInput = $true
    if ($Offline) {
        $psi.EnvironmentVariables.Remove('NOTION_API_KEY')
        $psi.EnvironmentVariables.Remove('OPENAI_API_KEY')
        $psi.EnvironmentVariables.Remove('FIREFLIES_API_KEY')
    } else {
        $psi.EnvironmentVariables['NOTION_API_KEY'] = [string](Read-FfNotionApiToken)
        $psi.EnvironmentVariables['OPENAI_API_KEY'] = [string](Read-FfOpenAiApiKey)
        $ffTok = if (Test-Path 'Function:\Read-FfFirefliesApiKey') { [string](Read-FfFirefliesApiKey) } else { '' }
        if (-not [string]::IsNullOrWhiteSpace($ffTok)) { $psi.EnvironmentVariables['FIREFLIES_API_KEY'] = $ffTok }
    }
    if (-not $env:FF_LIVE_BUDGET_FILE) {
        $psi.EnvironmentVariables['FF_LIVE_BUDGET_FILE'] = Join-Path $root 'config\acceptance-budget-2026-12-23.json'
    }
    if (-not $env:FF_COACH_BUDGET_FILE) {
        $coachBundled = Join-Path $root 'config\coach-budget-2026-12-31.json'
        if (-not [IO.File]::Exists($coachBundled)) { $coachBundled = Join-Path $root 'config\coach-budget-2026-12-13.json' }
        $coachResolved = $coachBundled
        if (-not [string]::IsNullOrWhiteSpace($profileDir) -and [IO.File]::Exists($coachBundled)) {
            $coachUserCopy = Join-Path $profileDir 'coach-budget.json'
            try {
                if (-not [IO.Directory]::Exists($profileDir)) { [void][IO.Directory]::CreateDirectory($profileDir) }
                $needsSeed = -not [IO.File]::Exists($coachUserCopy)
                if (-not $needsSeed) {
                    $uObj = [IO.File]::ReadAllText($coachUserCopy, [Text.Encoding]::UTF8) | ConvertFrom-Json
                    $vu = [string]$uObj.validUntil
                    if ($vu -notmatch '^\d{4}-\d{2}-\d{2}$' -or $vu -lt [DateTime]::UtcNow.ToString('yyyy-MM-dd')) { $needsSeed = $true }
                }
                if ($needsSeed) { Copy-Item -LiteralPath $coachBundled -Destination $coachUserCopy -Force }
                if ([IO.File]::Exists($coachUserCopy)) { $coachResolved = $coachUserCopy }
            } catch {}
        }
        $psi.EnvironmentVariables['FF_COACH_BUDGET_FILE'] = $coachResolved
    }
    $worker = [Diagnostics.Process]::Start($psi)
    if (Test-Path 'Function:\Register-FfChildProcessInJob') {
        [void](Register-FfChildProcessInJob -Process $worker)
    }
    $startup = $worker.StandardOutput.ReadLineAsync()
    if (-not $startup.Wait(15000) -or $startup.Result -notmatch '^(http://127\.0\.0\.1:\d+)/#(\w{64})$') {
        throw 'Nie udało się otworzyć lokalnego kalendarza.'
    }
    $startedOrigin = $Matches[1]
    $startedSession = $Matches[2]
    if ($handoffWritten) { & $sendLoopbackHandoff $startedOrigin $startedSession $handoffJsonInMemory; $handoffJsonInMemory = '' }
    $calDir = Join-Path $profileDir 'Calendar'
    [void][IO.Directory]::CreateDirectory($calDir)
    $runtimePath = Join-Path $calDir 'coach-runtime.json'
    $runtimeObj = [pscustomobject]@{
        origin = $startedOrigin
        session = $startedSession
        pid = $worker.Id
        updatedAtUtc = [DateTime]::UtcNow.ToString('o')
    }
    [IO.File]::WriteAllText($runtimePath, ($runtimeObj | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    $launchUrl = if ($Coach) { $startup.Result -replace '/#', '/coach-ui#' } else { $startup.Result }
    $edgeInfo = New-Object Diagnostics.ProcessStartInfo
    $edgeInfo.FileName = $edge
    $edgeInfo.UseShellExecute = $false
    $edgeInfo.Arguments = '--no-first-run --disable-background-mode --disable-sync --disable-extensions --user-data-dir="' + (Join-Path $profileDir 'CalendarWindow') + '" --app="' + $launchUrl + '"'
    foreach ($name in @('NOTION_API_KEY','OPENAI_API_KEY','FIREFLIES_API_KEY')) { $edgeInfo.EnvironmentVariables.Remove($name) }
    $windowProcess = [Diagnostics.Process]::Start($edgeInfo)
    $windowProcess.WaitForExit()
} catch {
    Add-Type -AssemblyName PresentationFramework
    [void][Windows.MessageBox]::Show("Nie udało się uruchomić kalendarza. Sprawdź instalację Node.js i Microsoft Edge. " + $_.Exception.Message, 'FF Assistant')
} finally {
    if ($runtimePath -and [IO.File]::Exists($runtimePath)) { try { [IO.File]::Delete($runtimePath) } catch {} }
    if ($worker) {
        if (-not $worker.HasExited) { $worker.StandardInput.Close(); if (-not $worker.WaitForExit(3000)) { $worker.Kill() } }
        $worker.Dispose()
    }
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
