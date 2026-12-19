#requires -Version 5.1
# The calendar server keeps its existing loopback session token and API guard.
function global:Resolve-FfWebView2RuntimePaths {
    $candidates = New-Object Collections.Generic.List[object]
    $vendorDir = Join-Path $PSScriptRoot 'vendor\webview2'
    $candidates.Add(@{
        Sdk = $vendorDir
        Native = Join-Path $vendorDir 'runtimes\win-x64\native\WebView2Loader.dll'
    })
    if ($env:USERPROFILE) {
        $nugetRoot = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.web.webview2'
        if ([IO.Directory]::Exists($nugetRoot)) {
            $pkg = Get-ChildItem -LiteralPath $nugetRoot -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
            if ($pkg) {
                $candidates.Add(@{
                    Sdk = Join-Path $pkg.FullName 'lib\net462'
                    Native = Join-Path $pkg.FullName 'runtimes\win-x64\native\WebView2Loader.dll'
                })
            }
        }
    }
    foreach ($pf in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
        if (-not $pf) { continue }
        foreach ($ed in @('BuildTools', 'Community', 'Professional', 'Enterprise')) {
            $vs = Join-Path $pf ("Microsoft Visual Studio\2022\$ed\Common7\IDE")
            $candidates.Add(@{
                Sdk = Join-Path $vs 'PrivateAssemblies'
                Native = Join-Path $vs 'CommonExtensions\Microsoft\Markdown\runtimes\win-x64\native\WebView2Loader.dll'
            })
        }
    }
    foreach ($c in $candidates) {
        $core = Join-Path $c.Sdk 'Microsoft.Web.WebView2.Core.dll'
        $wpf = Join-Path $c.Sdk 'Microsoft.Web.WebView2.Wpf.dll'
        if ([IO.File]::Exists($core) -and [IO.File]::Exists($wpf) -and [IO.File]::Exists($c.Native)) {
            return [pscustomobject]@{ Core = $core; Wpf = $wpf; Native = $c.Native }
        }
    }
    return $null
}

function global:New-FfEmbeddedCalendar {
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        [bool]$Offline = $true,
        [scriptblock]$OnError,
        [scriptblock]$OnOpenUrl
    )
    if (-not [Environment]::Is64BitProcess) { throw 'Wymagany jest 64-bitowy proces PowerShell do uruchomienia widoku WebView2.' }
    $wv = Resolve-FfWebView2RuntimePaths
    if ($null -eq $wv) { throw 'Brak bibliotek WebView2 (Core/Wpf/Loader) w pakiecie aplikacji oraz w systemie.' }
    if (-not ('FfWebViewNative' -as [type])) {
        Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FfWebViewNative { [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr LoadLibrary(string path); }'
    }
    if ([FfWebViewNative]::LoadLibrary($wv.Native) -eq [IntPtr]::Zero) { throw 'Nie udalo sie zaladowac natywnej biblioteki WebView2Loader.' }
    if (-not ('Microsoft.Web.WebView2.Wpf.WebView2' -as [type])) {
        Add-Type -Path $wv.Core
        Add-Type -Path $wv.Wpf
    }
    $state = [pscustomobject]@{ Process = $null; ReadTask = $null; InitTask = $null; Origin = ''; Session = ''; Url = ''; TargetMode = 'calendar'; Started = $false; NavigationBegun = $false; NavigationBlocked = $false; PageLoaded = $false; Error = ''; Deadline = [DateTime]::MinValue }
    $grid = New-Object Windows.Controls.Grid
    $browser = New-Object Microsoft.Web.WebView2.Wpf.WebView2
    $props = New-Object Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties
    $props.UserDataFolder = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\CalendarEmbedded'
    $browser.CreationProperties = $props
    $browser.Add_NavigationStarting({
        param($sender, $eventArgs)
        $null = $sender
        $state.NavigationBegun = $true
        $candidate = $null
        if (-not $state.Origin -or -not [Uri]::TryCreate([string]$eventArgs.Uri, [UriKind]::Absolute, [ref]$candidate) -or $candidate.GetLeftPart([UriPartial]::Authority) -cne $state.Origin) {
            $eventArgs.Cancel = $true
            $state.NavigationBlocked = $true
        }
    }.GetNewClosure())
    $browser.Add_NavigationCompleted({
        param($sender, $eventArgs)
        $null = $sender
        $state.PageLoaded = [bool]$eventArgs.IsSuccess
        if (-not $eventArgs.IsSuccess) { $state.Error = 'Nie udalo sie zaladowac strony kalendarza.' }
    }.GetNewClosure())
    [void]$grid.Children.Add($browser)
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromMilliseconds(100)
    $timer.Add_Tick({
        try {
            if ([DateTime]::UtcNow -gt $state.Deadline) { throw 'Przekroczono czas startu kalendarza.' }
            if ($state.ReadTask -and $state.ReadTask.IsCompleted -and -not $state.Origin) {
                $url = [string]$state.ReadTask.GetAwaiter().GetResult()
                if ($url -notmatch '^(http://127\.0\.0\.1:[0-9]+)/#([a-f0-9]{64})$') { throw 'Nieprawidlowa odpowiedz serwera kalendarza.' }
                $state.Origin = $Matches[1]
                $state.Session = $Matches[2]
                $state.Url = if ($state.TargetMode -eq 'coach') { "$($state.Origin)/coach-ui?embedded=1#$($state.Session)" } else { "$($state.Origin)/?embedded=1#$($state.Session)" }
            }
            if ($state.Origin -and -not $state.InitTask) { $state.InitTask = $browser.EnsureCoreWebView2Async() }
            if ($state.InitTask -and $state.InitTask.IsCompleted -and -not $state.Started) {
                $state.InitTask.GetAwaiter().GetResult()
                $fnOpenUrl = $OnOpenUrl
                $browser.CoreWebView2.Add_NewWindowRequested({
                    param($sender, $eventArgs)
                    $null = $sender
                    $eventArgs.Handled = $true
                    if ($fnOpenUrl -and (Get-Command Test-FfSafeNotionUrl -ErrorAction SilentlyContinue) -and (Test-FfSafeNotionUrl ([string]$eventArgs.Uri))) { & $fnOpenUrl ([string]$eventArgs.Uri) }
                }.GetNewClosure())
                $targetUrl = if ($state.TargetMode -eq 'coach') { "$($state.Origin)/coach-ui?embedded=1#$($state.Session)" } else { "$($state.Origin)/?embedded=1#$($state.Session)" }
                $state.Url = $targetUrl
                $browser.CoreWebView2.Navigate($targetUrl)
                $state.Started = $true
            }
            if ($state.PageLoaded) { $timer.Stop() }
        } catch {
            $timer.Stop(); $state.Error = [string]$_.Exception.Message
            if ($OnError) { & $OnError 'Nie udalo sie uruchomic widoku w aplikacji.' }
        }
    }.GetNewClosure())
    $navigate = {
        param([ValidateSet('calendar','coach')][string]$Mode = 'calendar')
        $state.TargetMode = $Mode
        if ($state.Started -and $browser.CoreWebView2 -and $state.Origin -and $state.Session) {
            $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $targetUrl = if ($Mode -eq 'coach') { "$($state.Origin)/coach-ui?embedded=1&ts=$ts#$($state.Session)" } else { "$($state.Origin)/?embedded=1&ts=$ts#$($state.Session)" }
            $state.Url = $targetUrl
            $browser.CoreWebView2.Navigate($targetUrl)
            return
        }
        if ($state.ReadTask) { return }
        . (Join-Path $Root 'scripts\ApiSecretStore.ps1')
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $psi.Arguments = '"' + (Join-Path $Root 'integration\calendar\server.mjs') + '"'
        $psi.WorkingDirectory = $Root; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true; $psi.RedirectStandardInput = $true
        if ($Offline) {
            $psi.EnvironmentVariables.Remove('NOTION_API_KEY')
            $psi.EnvironmentVariables.Remove('OPENAI_API_KEY')
            $psi.EnvironmentVariables.Remove('FIREFLIES_API_KEY')
        } else {
            $psi.EnvironmentVariables['NOTION_API_KEY'] = [string](Read-FfNotionApiToken -PreferEnv)
            $psi.EnvironmentVariables['OPENAI_API_KEY'] = [string](Read-FfOpenAiApiKey -PreferEnv)
            $ffTok = if (Get-Command Read-FfFirefliesApiKey -CommandType Function -ErrorAction SilentlyContinue) { [string](Read-FfFirefliesApiKey -PreferEnv) } else { '' }
            if (-not [string]::IsNullOrWhiteSpace($ffTok)) { $psi.EnvironmentVariables['FIREFLIES_API_KEY'] = $ffTok }
        }
        if (-not $env:FF_LIVE_BUDGET_FILE) { $psi.EnvironmentVariables['FF_LIVE_BUDGET_FILE'] = Join-Path $Root 'config\acceptance-budget-2026-11-24.json' }
        if (-not $env:FF_COACH_BUDGET_FILE) { $psi.EnvironmentVariables['FF_COACH_BUDGET_FILE'] = Join-Path $Root 'config\coach-budget-2026-12-13.json' }
        $state.Process = [Diagnostics.Process]::Start($psi)
        $state.ReadTask = $state.Process.StandardOutput.ReadLineAsync()
        $state.Deadline = [DateTime]::UtcNow.AddSeconds(15)
        $timer.Start()
    }.GetNewClosure()
    $start = { & $navigate 'calendar' }.GetNewClosure()
    $dispose = {
        $timer.Stop()
        $browser.Dispose()
        if ($state.Process) {
            try { if (-not $state.Process.HasExited) { $state.Process.StandardInput.Close(); if (-not $state.Process.WaitForExit(3000)) { $state.Process.Kill() } } } catch {}
            $state.Process.Dispose()
        }
    }.GetNewClosure()
    return [pscustomobject]@{ View = $grid; Start = $start; Navigate = $navigate; Dispose = $dispose; State = $state }
}
