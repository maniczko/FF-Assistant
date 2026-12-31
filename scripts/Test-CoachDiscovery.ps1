#requires -Version 5.1
# FF-231: Read-only discovery probe for Executive Communication Coach.
# Reads keys via DPAPI/env or secure prompt and emits zero-secret JSON/console status.

[CmdletBinding()]
param(
    [switch]$OfflineSelfTest,
    [switch]$Json,
    [switch]$PromptMissingKeys
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$secretStorePath = Join-Path $scriptDir 'ApiSecretStore.ps1'

if (-not (Test-Path $secretStorePath)) {
    throw "Missing ApiSecretStore.ps1 at $secretStorePath"
}
. $secretStorePath

function ConvertFrom-SecureStringPlain {
    param([System.Security.SecureString]$SecureValue)
    if ($null -eq $SecureValue) { return '' }
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        if ($bstr -ne [IntPtr]::Zero) {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }
}

$openAiStatus = Get-FfOpenAiApiKeyStatus
$ffSecretPath = Get-FfProfileSecretPath -FileName 'fireflies-api-key.dpapi'
$ffStatus = Get-FfProtectedSecretStatus -Path $ffSecretPath -EnvVarName 'FIREFLIES_API_KEY'

if ($OfflineSelfTest) {
    $offlineReport = [pscustomobject]@{
        mode = 'offline_self_test'
        repoRoot = $repoRoot
        openAiConfigured = [bool]$openAiStatus.HasKey
        openAiSource = [string]$openAiStatus.Source
        firefliesConfigured = [bool]$ffStatus.HasKey
        firefliesSource = [string]$ffStatus.Source
        pricingConfigExists = [bool]((Test-Path (Join-Path $repoRoot 'config\coach-budget-2026-12-31.json')) -or (Test-Path (Join-Path $repoRoot 'config\coach-budget-2026-12-13.json')))
    }
    if ($Json) {
        $offlineReport | ConvertTo-Json -Depth 4 -Compress
    } else {
        $offlineReport | Format-List
    }
    exit 0
}

$openAiKey = Read-FfOpenAiApiKey
$ffKey = Read-FfProtectedSecret -Path $ffSecretPath -EnvVarName 'FIREFLIES_API_KEY'

if ($PromptMissingKeys) {
    if ([string]::IsNullOrWhiteSpace($openAiKey)) {
        $sec = Read-Host -Prompt 'OpenAI API key (hidden, read-only models check)' -AsSecureString
        $openAiKey = ConvertFrom-SecureStringPlain -SecureValue $sec
    }
    if ([string]::IsNullOrWhiteSpace($ffKey)) {
        $sec = Read-Host -Prompt 'Fireflies API key (hidden, read-only user/transcripts check)' -AsSecureString
        $ffKey = ConvertFrom-SecureStringPlain -SecureValue $sec
    }
}

$prevOpenAi = $env:FF_COACH_DISCOVERY_OPENAI_KEY
$prevFf = $env:FF_COACH_DISCOVERY_FIREFLIES_KEY

try {
    $env:FF_COACH_DISCOVERY_OPENAI_KEY = $openAiKey
    $env:FF_COACH_DISCOVERY_FIREFLIES_KEY = $ffKey

    $nodeCode = @'
import { runCoachDiscovery } from './integration/coach/discovery-client.mjs';
const report = await runCoachDiscovery({
  openAiKey: process.env.FF_COACH_DISCOVERY_OPENAI_KEY || '',
  firefliesKey: process.env.FF_COACH_DISCOVERY_FIREFLIES_KEY || ''
});
console.log(JSON.stringify(report));
'@
    Push-Location $repoRoot
    try {
        $rawJson = & node --input-type=module -e $nodeCode
        if ($LASTEXITCODE -ne 0) {
            throw "Discovery node check exited with $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }

    if ($Json) {
        Write-Output ($rawJson -join '')
    } else {
        $parsed = ($rawJson -join '') | ConvertFrom-Json
        Write-Host '=== FF-231 Executive Coach Discovery (Zero-Spend Read-Only) ==='
        Write-Host ("OpenAI models reachable: {0} (total: {1})" -f $parsed.openai.ok, $parsed.openai.totalModels)
        Write-Host ("  gpt-6.3-astra: {0}" -f $parsed.openai.availableTargetModels.'gpt-6.3-astra')
        Write-Host ("  gpt-6.1-terra: {0}" -f $parsed.openai.availableTargetModels.'gpt-6.1-terra')
        Write-Host ("Fireflies GraphQL ok: {0} (admin: {1}, transcripts: {2}, audio_url_samples: {3})" -f $parsed.fireflies.ok, $parsed.fireflies.isAdmin, $parsed.fireflies.numTranscripts, $parsed.fireflies.transcriptsWithAudioUrl)
        Write-Host ("Recommended mode: {0}" -f $parsed.readiness.recommendedPrimaryMode)
    }
} finally {
    if ($null -eq $prevOpenAi) { Remove-Item Env:FF_COACH_DISCOVERY_OPENAI_KEY -ErrorAction SilentlyContinue } else { $env:FF_COACH_DISCOVERY_OPENAI_KEY = $prevOpenAi }
    if ($null -eq $prevFf) { Remove-Item Env:FF_COACH_DISCOVERY_FIREFLIES_KEY -ErrorAction SilentlyContinue } else { $env:FF_COACH_DISCOVERY_FIREFLIES_KEY = $prevFf }
    $openAiKey = ''
    $ffKey = ''
}
