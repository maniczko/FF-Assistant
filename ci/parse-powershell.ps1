#requires -Version 5.1
# Static parser only: no installers, no GUI and no source PowerShell execution.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$paths=@(Join-Path $root 'legacy\v4-recovered-candidate';Join-Path $root 'legacy\reference-tests-unverified';Join-Path $root 'integration';Join-Path $root 'ci';Join-Path $root 'apps\desktop-windows-test';Join-Path $root 'scripts')
$files=@($paths | ForEach-Object {Get-ChildItem -LiteralPath $_ -Filter '*.ps1' -File -ErrorAction Stop})
if($files.Count -lt 10){throw 'Unexpectedly few PowerShell scripts'}
$failures=@()
foreach($f in $files){
  $tokens=$null;$issues=$null
  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName,[ref]$tokens,[ref]$issues)
  if($issues -and $issues.Count -gt 0){
    foreach($err in $issues){$failures+=($f.Name+': '+$err.Message)}
  }
}
if($failures.Count -gt 0){$failures | ForEach-Object {Write-Error $_};exit 1}
Write-Host ('PowerShell 5.1 syntax PASS: '+$files.Count+' scripts. Static parse only.')
