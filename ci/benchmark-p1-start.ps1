# Fresh process and isolated profile per trial. OS file cache is not flushed.
param([ValidateRange(1,50)][int]$Trials=20,[switch]$Enforce)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$launcher=Join-Path $root 'scripts\Start-Windows-LiveManual.ps1'
$data=for($i=0;$i -lt $Trials;$i++){
    $id=[guid]::NewGuid().ToString('N')
    $dir=Join-Path ([IO.Path]::GetTempPath()) "ff-p1-$id"
    [void][IO.Directory]::CreateDirectory($dir)
    $file=Join-Path $dir 'timings.json'
    $p=New-Object Diagnostics.ProcessStartInfo
    $p.FileName='powershell.exe'
    $p.Arguments='-NoProfile -NonInteractive -STA -WindowStyle Hidden -File "'+$launcher+'" -DesktopMode Demo'
    $p.UseShellExecute=$false
    $p.CreateNoWindow=$true
    $p.WindowStyle='Hidden'
    $p.EnvironmentVariables['LOCALAPPDATA']=$dir
    $p.EnvironmentVariables['FF_INSTANCE_MUTEX_NAME']="Local\FFBenchmark$id"
    $p.EnvironmentVariables['FF_NO_GUI_PROMPTS']='1'
    $p.EnvironmentVariables['FF_STARTUP_BENCH_EXIT']='1'
    $p.EnvironmentVariables['FF_STARTUP_TELEMETRY_PATH']=$file
    $p.EnvironmentVariables['FF_LAUNCH_T0_MS']=[string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $proc=[Diagnostics.Process]::Start($p)
    try{
        if(!$proc.WaitForExit(20000)){ $proc.Kill();throw 'Demo startup timeout' }
        if($proc.ExitCode -ne 0){throw "Demo startup failed $($proc.ExitCode)"}
        $row=[IO.File]::ReadAllText($file)|ConvertFrom-Json
        foreach($key in 'time_to_ui_ms','time_to_controls_ms','time_to_worker_ms'){
            if(!([double]$row.$key -gt 0)){throw "No metric $key"}
        }
        $row
    }finally{$proc.Dispose()}
}
$failed=$false
foreach($key in 'time_to_ui_ms','time_to_controls_ms','time_to_worker_ms'){
    $v=@($data | ForEach-Object {[double]$_.$key} | Sort-Object)
    $p95=$v[[math]::Ceiling($Trials*.95)-1]
    $limit=@{time_to_ui_ms=1000;time_to_controls_ms=1200;time_to_worker_ms=2000}[$key]
    if($p95 -ge $limit){$failed=$true}
    Write-Output "$key n=$Trials p50=$($v[[math]::Ceiling($Trials*.5)-1]) p95=$p95 target<$limit"
}
if($Enforce -and ($failed -or $Trials -lt 20)){throw 'Startup acceptance failed'}
