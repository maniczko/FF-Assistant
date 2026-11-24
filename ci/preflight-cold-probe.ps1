#requires -Version 5.1
param([ValidateSet('child','in_process')][string]$Mode)
$ErrorActionPreference='Stop'
$preflight=Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\Preflight-Windows.ps1'
if($Mode -eq 'child') {
 $raw=& powershell.exe -NoLogo -NoProfile -NonInteractive -File $preflight
 if($LASTEXITCODE -ne 0){throw 'child failed'}
} else {
 $global:LASTEXITCODE=0
 $raw=& $preflight
 if($LASTEXITCODE -ne 0){throw 'preflight failed'}
}
$report=$raw | ConvertFrom-Json
if($report.check -ne 'ff_windows_offline_preflight' -or $report.ready -ne $true){throw 'invalid preflight report'}
