#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName PresentationFramework
$root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-calendar-embedded-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
$prev = $env:LOCALAPPDATA; $env:LOCALAPPDATA = $tmp
try {
    . (Join-Path $root 'scripts\EmbeddedCalendar.ps1')
    $calendar = New-FfEmbeddedCalendar -Root $root -Offline $true
    $window = New-Object Windows.Window
    $window.Width = 900; $window.Height = 650; $window.ShowActivated = $false; $window.ShowInTaskbar = $false
    $window.Content = $calendar.View
    $state = [pscustomobject]@{ Error = ''; Done = $false; Deadline = [DateTime]::UtcNow.AddSeconds(20) }
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromMilliseconds(150)
    $timer.Add_Tick({
        if ($calendar.State.PageLoaded) { $state.Done = $true; $timer.Stop(); $window.Close() }
        elseif ($calendar.State.Error) { $state.Error = $calendar.State.Error; $timer.Stop(); $window.Close() }
        elseif ([DateTime]::UtcNow -gt $state.Deadline) { $state.Error = 'Timed out'; $timer.Stop(); $window.Close() }
    }.GetNewClosure())
    $window.Add_Loaded({ & $calendar.Start; $timer.Start() }.GetNewClosure())
    $app = New-Object Windows.Application
    [void]$app.Run($window)
    & $calendar.Dispose
    if (-not $state.Done) { throw ('Embedded calendar failed: ' + $state.Error + '; started=' + $calendar.State.Started + '; navigation=' + $calendar.State.NavigationBegun + '; blocked=' + $calendar.State.NavigationBlocked + '; loaded=' + $calendar.State.PageLoaded + '; detail=' + $calendar.State.Error) }
    Write-Output 'PASS: offline calendar server and embedded browser start and stop.'
} finally {
    $env:LOCALAPPDATA = $prev
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
