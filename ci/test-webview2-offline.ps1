#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Windows.Forms
$sdk = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\PrivateAssemblies'
if (-not [IO.File]::Exists((Join-Path $sdk 'Microsoft.Web.WebView2.Wpf.dll'))) { throw 'WebView2 WPF SDK unavailable.' }
$native = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\Markdown\runtimes\win-x64\native'
$env:PATH = $native + ';' + $sdk + ';' + $env:PATH
Add-Type -Path (Join-Path $sdk 'Microsoft.Web.WebView2.Core.dll')
Add-Type -Path (Join-Path $sdk 'Microsoft.Web.WebView2.Wpf.dll')
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-webview-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
$window = New-Object Windows.Window
$window.ShowInTaskbar = $false; $window.ShowActivated = $false; $window.Width = 500; $window.Height = 300
$web = New-Object Microsoft.Web.WebView2.Wpf.WebView2
$props = New-Object Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties
$props.UserDataFolder = $tmp
$web.CreationProperties = $props
$window.Content = $web
try {
    $state = [pscustomobject]@{ Task = $null; Error = ''; Navigated = $false; Done = $false; Deadline = [DateTime]::UtcNow.AddSeconds(15) }
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromMilliseconds(100)
    $timer.Add_Tick({
        try {
            if ($null -eq $state.Task) { $state.Task = $web.EnsureCoreWebView2Async() }
            if ($state.Task.IsCompleted -and -not $state.Navigated) {
                $state.Task.GetAwaiter().GetResult()
                $web.Add_NavigationCompleted({ param($sender, $eventArgs) $state.Done = [bool]$eventArgs.IsSuccess }.GetNewClosure())
                $web.CoreWebView2.NavigateToString('<html><body><h1>Offline synthetic calendar</h1></body></html>')
                $state.Navigated = $true
            }
            if ($state.Done) {
                $timer.Stop(); $window.Close()
            } elseif ([DateTime]::UtcNow -gt $state.Deadline) { throw 'WebView2 initialisation timed out.' }
        } catch { $state.Error = [string]$_.Exception.Message; $timer.Stop(); $window.Close() }
    }.GetNewClosure())
    $window.Add_Loaded({ $timer.Start() }.GetNewClosure())
    $app = New-Object Windows.Application
    [void]$app.Run($window)
    if (-not $state.Done) { throw ('WebView2 failed: ' + $state.Error) }
    Write-Output 'PASS: WebView2 initialised for a local synthetic page.'
} finally {
    $web.Dispose()
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
