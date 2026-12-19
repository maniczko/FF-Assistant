$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$work = $PSScriptRoot
$root = Join-Path $work 'unpacked\FF_Assistant_v0.8.1_Windows_QA_Fix'
$zipPath = Join-Path $work 'FF_Assistant_v0.8.2_Source.zip'
$installerPath = Join-Path $work 'FF-Assistant-Install-v0.8.2.cmd'
if (Test-Path -LiteralPath $zipPath) { throw 'Output ZIP already exists' }
$zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
try {
  foreach($file in Get-ChildItem -LiteralPath $root -File -Recurse -Force) {
    $rel = $file.FullName.Substring($root.Length + 1).Replace('\','/')
    if ($rel.StartsWith('.git/')) { continue }
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,('FF_Assistant_v0.8.2_Windows_QA_Fix/' + $rel),[IO.Compression.CompressionLevel]::Optimal)
  }
} finally { $zip.Dispose() }
$bytes=[IO.File]::ReadAllBytes($zipPath)
$digest=(Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$payload=[Convert]::ToBase64String($bytes,[Base64FormattingOptions]::InsertLineBreaks)
$script=[IO.File]::ReadAllText((Join-Path $work 'installer-v081.ps1'))
$script=$script.Replace('v0.8.1','v0.8.2').Replace('0.8.1','0.8.2').Replace('(TEST)','- DEMO').Replace('(DIAGNOSTYKA)','- DIAGNOSTYKA').Replace('-ExecutionPolicy Bypass ','').Replace("'-ExecutionPolicy','Bypass',",'')
$script=[regex]::Replace($script,"(?s)(\`$b64 = @'\r?\n).*?(\r?\n'@)",[Text.RegularExpressions.MatchEvaluator]{param($m) $m.Groups[1].Value+$payload+$m.Groups[2].Value},1)
$script=$script.Replace('9c7921396b4dcc5379cb13d94fd12d2b8c6fdc343b2fcd23be2baa9fd1fcdeb7',$digest)
$encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script),[Base64FormattingOptions]::InsertLineBreaks)
$prefix="@echo off`r`nsetlocal`r`nset `"FF_SETUP_SELF=%~f0`"`r`npowershell.exe -NoLogo -NoProfile -Command `"`$raw=[IO.File]::ReadAllText(`$env:FF_SETUP_SELF); `$mark='###FF_INSTALLER_SCRIPT###'; `$i=`$raw.LastIndexOf(`$mark); if(`$i -lt 0){throw 'Installer script missing'}; `$b=`$raw.Substring(`$i+`$mark.Length); `$script=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(`$b)); & ([ScriptBlock]::Create(`$script))`"`r`nset `"FF_SETUP_CODE=%errorlevel%`"`r`nif not `"%FF_SETUP_CODE%`"==`"0`" (echo Ff Assistant setup failed. & pause)`r`nexit /b %FF_SETUP_CODE%`r`n###FF_INSTALLER_SCRIPT###`r`n"
[IO.File]::WriteAllText($installerPath,$prefix+$encoded+[Environment]::NewLine,[Text.Encoding]::ASCII)
Write-Output "ZIP_SHA256=$digest"
Write-Output ('CMD_SHA256='+(Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant())
