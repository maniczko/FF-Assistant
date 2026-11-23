#requires -Version 5.1
<# Desktop shortcut entrypoint. Local QA only, no actual Fireflies/OpenAI calls. #>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root=Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'Run-WindowsQA.ps1')
$result=$LASTEXITCODE
Write-Host ''
Write-Host 'Raport i lista testów ręcznych:' -ForegroundColor Cyan
Write-Host (Join-Path $env:LOCALAPPDATA 'FfAssistant-Preview\Diagnostyka')
if($result -ne 0){
  Write-Host 'Nie wszystkie testy zakończyły się powodzeniem. Nie uruchamiaj trybu LIVE.' -ForegroundColor Yellow
}
[void](Read-Host 'Naciśnij Enter, aby zamknąć okno')
exit $result
