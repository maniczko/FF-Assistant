#requires -Version 5.1
# FF-225: Stream Deck MK.2 local HTTP command bridge for Executive Communication Coach.

[CmdletBinding()]
param(
    [ValidateSet('start_training','stop_recording','analyze_last_meeting','analyze_last_utterance','show_top_feedback','start_daily_drill')]
    [string]$Action = 'show_top_feedback',
    [ValidateSet('prywatne','onedynamics','alfavox')]
    [string]$Profile = 'prywatne',
    [switch]$Consent,
    [switch]$CloudAiAuthorized,
    [string]$TranscriptId = '',
    [string]$AudioFilePath = '',
    [switch]$SelfTest,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

$supportedActions = @(
    'start_training',
    'stop_recording',
    'analyze_last_meeting',
    'analyze_last_utterance',
    'show_top_feedback',
    'start_daily_drill'
)

if ($SelfTest) {
    $res = [pscustomobject]@{
        ok = $true
        mode = 'self_test'
        actions = $supportedActions
        runtimePath = (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\Calendar\coach-runtime.json')
    }
    if ($Json) { $res | ConvertTo-Json -Compress } else { $res | Format-List }
    exit 0
}

$runtimePath = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\Calendar\coach-runtime.json'
if (-not [IO.File]::Exists($runtimePath)) {
    throw 'COACH_NOT_RUNNING: Uruchom najpierw Executive Coach (Start-MeetingCalendar.ps1 -Coach).'
}

$runtime = [IO.File]::ReadAllText($runtimePath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
if (-not $runtime.origin -or -not $runtime.session) {
    throw 'COACH_RUNTIME_INVALID: Brak adresu lub tokenu sesji lokalnego serwera.'
}

$payload = @{
    action = 'stream_deck'
    streamDeckAction = $Action
    profileId = $Profile
    recordingConsent = [bool]$Consent
    cloudAiAuthorized = [bool]$CloudAiAuthorized
}
if (-not [string]::IsNullOrWhiteSpace($TranscriptId)) { $payload.transcriptId = $TranscriptId.Trim() }
if (-not [string]::IsNullOrWhiteSpace($AudioFilePath)) { $payload.audioFilePath = $AudioFilePath.Trim() }

$jsonBody = $payload | ConvertTo-Json -Compress
$headers = @{
    'X-FF-Calendar' = [string]$runtime.session
    'Content-Type' = 'application/json; charset=utf-8'
}

$resp = Invoke-RestMethod -Method Post -Uri ($runtime.origin.TrimEnd('/') + '/coach') -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($jsonBody)) -TimeoutSec 120

if ($Json) {
    $resp | ConvertTo-Json -Depth 6 -Compress
} else {
    $resp | Format-List
}
