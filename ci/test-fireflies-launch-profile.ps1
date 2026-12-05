#requires -Version 5.1
# Synthetic filesystem/process fixtures only: no installed app, real LOCALAPPDATA, CIM, UI or process launches.
param([Parameter(Mandatory=$true)][string]$Fixture)
. (Join-Path $PSScriptRoot '..\scripts\FirefliesLaunchProfile.ps1')
$p = 'C:\Program Files\Fireflies\Fireflies.exe'
$exe = '"' + $p + '"'
function Assert-Profile($expected, $actual) { if ($expected -ne $actual) { throw 'profile contract failed' } }
Assert-Profile $true (Test-FfMainArguments "$exe $flag" $p 'candidate')
Assert-Profile $true (Test-FfMainArguments ($exe + ' "' + $flag + '"') $p 'candidate')
Assert-Profile $true (Test-FfMainArguments $exe $p 'control')
foreach ($bad in @($null,$exe,"$exe --type=renderer $flag","$exe --x=$flag","$exe $flag,Other","$exe $flag $flag",("$exe " + $flag.ToLowerInvariant()),("$exe " + '"data ' + $flag + '"'),"Fireflies.exe $flag")) {
    Assert-Profile $false (Test-FfMainArguments $bad $p 'candidate')
}
Assert-Profile $false (Test-FfMainArguments "$exe $flag" $p 'control')
foreach ($images in @(@(@{ExecutablePath=$null}),@(@{ExecutablePath=$p},@{ExecutablePath='D:\\Other\\Fireflies.exe'}),@(@{ExecutablePath='Fireflies.exe'}),@(@{ExecutablePath='\\\\server\\Fireflies.exe'}))) {
    $refused = $false
    try { [void](Find-FfImage $images @('C:\Program Files')) } catch { $refused = $true }
    Assert-Profile $true $refused
}
$aiRoot = [IO.Path]::Combine($Fixture, 'ai')
$aiVer = [IO.Path]::Combine($aiRoot, 'app-2.0.10')
[void][IO.Directory]::CreateDirectory($aiVer)
$aiApp = [IO.Path]::Combine($aiVer, 'Fireflies.exe')
[IO.File]::WriteAllBytes($aiApp, @())
Assert-Profile $aiApp (Find-FfImage @(@{ExecutablePath=$aiApp}) @('C:\Program Files', $aiRoot))
Assert-Profile $aiApp (Find-FfImage @() @('C:\Program Files', $aiRoot))
$root = @{Name='Fireflies.exe'; ProcessId=42; ParentProcessId=1; CreationDate=[datetime]'2025-01-01'; ExecutablePath=$p; CommandLine="$exe $flag"}
$renderer = $root.Clone(); $renderer.ProcessId=50; $renderer.ParentProcessId=42; $renderer.CommandLine="$exe --type=renderer $flag"
$process = @{Id=42; HasExited=$false}
function Get-FfSessionProcesses([int]$mainId = 0) { $script:inventory | Where-Object { !$mainId -or $_.ProcessId -eq $mainId } }
$script:inventory = @($root,$renderer)
Assert-Profile $true (Test-FfInstance $process $p 'candidate' 50)
Assert-Profile $false (Test-FfInstance $process $p 'control' 50)
Assert-Profile $false (Test-FfInstance $process $p 'candidate' 41)
Assert-Profile $false (Test-FfInstance @{Id=50; HasExited=$false} $p 'candidate' 50)
Assert-Profile $false (Test-FfInstance @{Id=42; HasExited=$true} $p 'candidate' 42)
foreach ($change in @(@{ExecutablePath='C:\Other\Fireflies.exe'},@{ExecutablePath=$null},@{ParentProcessId=50},@{ParentProcessId=1},@{CreationDate=[datetime]'2020-01-01'})) {
    $bad = $renderer.Clone(); foreach ($key in $change.Keys) { $bad[$key] = $change[$key] }
    $script:inventory = @($root,$bad)
    Assert-Profile $false (Test-FfInstance $process $p 'candidate' 50)
}
$root.CommandLine = $exe; $script:inventory = @($root,$renderer)
Assert-Profile $false (Test-FfInstance $process $p 'candidate' 50)
Assert-Profile $true (Test-FfInstance $process $p 'control' 50)
function Assert-Refused([scriptblock]$work) {
    $refused = $false
    try { [void](& $work) } catch { $refused = $true }
    Assert-Profile $true $refused
}
# Exercise the real Windows attributes, DACL and storage commands on a fresh fixture.
$local = [IO.Path]::Combine($Fixture,'local')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
[void][IO.Directory]::CreateDirectory($local,$acl)
function Get-FfLocalAppData { $script:local }
$env:LOCALAPPDATA = $local
$env:FF_CAPTURE_JOURNAL_DIR = '\\fixture\share'
Assert-Refused { Invoke-FfStorage 'prepare' ([guid]::Empty) }
$dir = [IO.Path]::Combine($local,'FfAssistant-P0')
Assert-Profile $false ([IO.Directory]::Exists($dir))
$env:FF_CAPTURE_JOURNAL_DIR = $null
Invoke-FfStorage 'prepare' ([guid]::Empty)
$guid = [guid]::NewGuid(); $run = [IO.Path]::Combine($dir,'ff011-run-' + $guid.ToString('D'))
[void][IO.Directory]::CreateDirectory($run)
Invoke-FfStorage 'seal' $guid
Assert-Profile $true ([IO.Directory]::GetAccessControl($run).AreAccessRulesProtected)
Invoke-FfStorage 'check' $guid
# A junction in LOCALAPPDATA or the report chain must stop traversal at the junction.
function Get-FfDriveType($root) { $script:driveType }
function Get-FfAttributes($path) {
    $script:visited += $path
    if ($path -eq $script:junction) { return [IO.FileAttributes]'Directory, ReparsePoint' }
    return [IO.FileAttributes]::Directory
}
$path = 'C:\user\local\FfAssistant-P0'
$script:driveType = 'Fixed'
foreach ($script:junction in @('C:\user','C:\user\local',$path)) {
    $script:visited = @(); Assert-Refused { Assert-FfDirectory $path -AllowMissingLeaf }
    Assert-Profile $script:junction $script:visited[-1]
}
$script:junction = ''; $script:visited = @()
Assert-Refused { Assert-FfDirectory '\\fixture\share\x' }
foreach ($script:driveType in @('Network','Removable','Unknown')) { Assert-Refused { Assert-FfDirectory $path } }
Assert-Profile 0 $script:visited.Count
Write-Output 'Profile contract PASS'
