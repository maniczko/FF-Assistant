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
    $state = [pscustomobject]@{ Process = $null; ReadTask = $null; InitTask = $null; Origin = ''; Session = ''; Url = ''; TargetMode = 'calendar'; Started = $false; NavigationBegun = $false; NavigationBlocked = $false; PageLoaded = $false; Error = ''; Deadline = [DateTime]::MinValue; PendingHandoffJson = '' }
    $grid = New-Object Windows.Controls.Grid
    $browser = New-Object Microsoft.Web.WebView2.Wpf.WebView2
    try {
        Add-Type -AssemblyName System.Drawing -ErrorAction SilentlyContinue
        $browser.DefaultBackgroundColor = [System.Drawing.Color]::FromArgb(255, 244, 244, 248)
    } catch {}
    $props = New-Object Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties
    $props.UserDataFolder = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\CalendarEmbedded'
    try {
        if ($null -ne $props.PSObject.Properties['IsInPrivateModeEnabled']) {
            $props.IsInPrivateModeEnabled = $true
        }
    } catch {}
    $browser.CreationProperties = $props

    $flushPendingHandoff = {
        if ([string]::IsNullOrWhiteSpace($state.PendingHandoffJson) -or -not $state.Origin -or -not $state.Session) { return }
        $rawJson = $state.PendingHandoffJson
        $state.PendingHandoffJson = ''
        try {
            $parsedObj = $rawJson | ConvertFrom-Json -ErrorAction Stop
            $bodyJson = (@{ action = 'set_handoff'; handoff = $parsedObj } | ConvertTo-Json -Depth 6 -Compress)
            $req = [System.Net.HttpWebRequest]::Create(($state.Origin + '/coach'))
            $req.Method = 'POST'
            $req.ContentType = 'application/json; charset=utf-8'
            $req.Headers.Add('x-ff-calendar', $state.Session)
            $req.Timeout = 3000
            $bytes = [Text.Encoding]::UTF8.GetBytes($bodyJson)
            $req.ContentLength = $bytes.Length
            $reqStream = $req.GetRequestStream()
            try { $reqStream.Write($bytes, 0, $bytes.Length) } finally { $reqStream.Close() }
            $resp = $req.GetResponse()
            try {} finally { $resp.Close() }
        } catch {}
    }.GetNewClosure()

    $setCoachHandoff = {
        param([string]$HandoffB64 = '')
        if ([string]::IsNullOrWhiteSpace($HandoffB64)) { return }
        try {
            $state.PendingHandoffJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($HandoffB64))
            & $flushPendingHandoff
        } catch {}
    }.GetNewClosure()

    $errorCard = New-Object Windows.Controls.Border
    $errorCard.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#FFFFFF')
    $errorCard.BorderBrush = [Windows.Media.BrushConverter]::new().ConvertFromString('#FCA5A5')
    $errorCard.BorderThickness = [Windows.Thickness]::new(1)
    $errorCard.CornerRadius = [Windows.CornerRadius]::new(10)
    $errorCard.Padding = [Windows.Thickness]::new(18)
    $errorCard.Margin = [Windows.Thickness]::new(24)
    $errorCard.VerticalAlignment = [Windows.VerticalAlignment]::Center
    $errorCard.HorizontalAlignment = [Windows.HorizontalAlignment]::Center
    $errorCard.MaxWidth = 460
    $errorCard.Visibility = [Windows.Visibility]::Collapsed
    $errStack = New-Object Windows.Controls.StackPanel
    $errTitle = New-Object Windows.Controls.TextBlock
    $errTitle.Text = ('Widok osadzony nie za' + [char]0x0142 + 'adowa' + [char]0x0142 + ' si' + [char]0x0119 + ' poprawnie.')
    $errTitle.FontSize = 15
    $errTitle.FontWeight = [Windows.FontWeights]::SemiBold
    $errTitle.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString('#14141C')
    $errTitle.Margin = [Windows.Thickness]::new(0, 0, 0, 6)
    $errMsgTb = New-Object Windows.Controls.TextBlock
    $errMsgTb.Text = ''
    $errMsgTb.FontSize = 12.5
    $errMsgTb.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString('#55556A')
    $errMsgTb.TextWrapping = [Windows.TextWrapping]::Wrap
    $errMsgTb.Margin = [Windows.Thickness]::new(0, 0, 0, 12)
    $errBtns = New-Object Windows.Controls.WrapPanel
    $btnRetryWeb = New-Object Windows.Controls.Button
    $btnRetryWeb.Content = ('Spr' + [char]0x00F3 + 'buj ponownie')
    $btnRetryWeb.Padding = [Windows.Thickness]::new(12, 6, 12, 6)
    $btnRetryWeb.Margin = [Windows.Thickness]::new(0, 0, 8, 0)
    $btnOpenBrowser = New-Object Windows.Controls.Button
    $btnOpenBrowser.Content = ('Otw' + [char]0x00F3 + 'rz w przegl' + [char]0x0105 + 'darce')
    $btnOpenBrowser.Padding = [Windows.Thickness]::new(12, 6, 12, 6)
    $btnOpenBrowser.Visibility = [Windows.Visibility]::Collapsed
    [void]$errBtns.Children.Add($btnRetryWeb)
    [void]$errBtns.Children.Add($btnOpenBrowser)
    [void]$errStack.Children.Add($errTitle)
    [void]$errStack.Children.Add($errMsgTb)
    [void]$errStack.Children.Add($errBtns)
    $errorCard.Child = $errStack

    $showWebError = {
        param([string]$msg)
        $errMsgTb.Text = $msg
        $btnOpenBrowser.Visibility = if ($state.Url) { [Windows.Visibility]::Visible } else { [Windows.Visibility]::Collapsed }
        $browser.Visibility = [Windows.Visibility]::Collapsed
        $errorCard.Visibility = [Windows.Visibility]::Visible
    }.GetNewClosure()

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
        if ($eventArgs.IsSuccess) {
            $errorCard.Visibility = [Windows.Visibility]::Collapsed
            $browser.Visibility = [Windows.Visibility]::Visible
        } else {
            $state.Error = 'Nie udalo sie zaladowac strony kalendarza.'
            & $showWebError 'Sprawdz, czy lokalny serwer WebView2 uruchomil sie poprawnie.'
        }
    }.GetNewClosure())
    [void]$grid.Children.Add($browser)
    [void]$grid.Children.Add($errorCard)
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
                & $flushPendingHandoff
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
                    if ($fnOpenUrl -and (Test-Path 'Function:\Test-FfSafeNotionUrl') -and (Test-FfSafeNotionUrl ([string]$eventArgs.Uri))) { & $fnOpenUrl ([string]$eventArgs.Uri) }
                }.GetNewClosure())
                $targetUrl = if ($state.TargetMode -eq 'coach') { "$($state.Origin)/coach-ui?embedded=1#$($state.Session)" } else { "$($state.Origin)/?embedded=1#$($state.Session)" }
                $state.Url = $targetUrl
                $browser.CoreWebView2.Navigate($targetUrl)
                $state.Started = $true
            }
            if ($state.PageLoaded) { $timer.Stop() }
        } catch {
            $timer.Stop(); $state.Error = [string]$_.Exception.Message
            & $showWebError ([string]$_.Exception.Message)
            if ($OnError) { & $OnError 'Nie udalo sie uruchomic widoku w aplikacji.' }
        }
    }.GetNewClosure())
    $navigate = {
        param([ValidateSet('calendar','coach')][string]$Mode = 'calendar')
        $state.TargetMode = $Mode
        $errorCard.Visibility = [Windows.Visibility]::Collapsed
        $browser.Visibility = [Windows.Visibility]::Visible
        if ($state.Started -and $browser.CoreWebView2 -and $state.Origin -and $state.Session) {
            & $flushPendingHandoff
            $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $targetUrl = if ($Mode -eq 'coach') { "$($state.Origin)/coach-ui?embedded=1&ts=$ts#$($state.Session)" } else { "$($state.Origin)/?embedded=1&ts=$ts#$($state.Session)" }
            $state.Url = $targetUrl
            $browser.CoreWebView2.Navigate($targetUrl)
            return
        }
        if ($state.ReadTask -and -not $state.Error) { return }
        if ($state.Error) {
            $state.Error = ''
            $state.ReadTask = $null
            $state.InitTask = $null
            $state.Origin = ''
            $state.Started = $false
            if ($state.Process) {
                try { if (-not $state.Process.HasExited) { $state.Process.Kill() } } catch {}
                try { $state.Process.Dispose() } catch {}
                $state.Process = $null
            }
        }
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
            $psi.EnvironmentVariables['NOTION_API_KEY'] = [string](Read-FfNotionApiToken)
            $psi.EnvironmentVariables['OPENAI_API_KEY'] = [string](Read-FfOpenAiApiKey)
            $ffTok = if (Test-Path 'Function:\Read-FfFirefliesApiKey') { [string](Read-FfFirefliesApiKey) } else { '' }
            if (-not [string]::IsNullOrWhiteSpace($ffTok)) { $psi.EnvironmentVariables['FIREFLIES_API_KEY'] = $ffTok }
        }
        if (-not $env:FF_LIVE_BUDGET_FILE) { $psi.EnvironmentVariables['FF_LIVE_BUDGET_FILE'] = Join-Path $Root 'config\acceptance-budget-2026-12-23.json' }
        if (-not $env:FF_COACH_BUDGET_FILE) {
            $coachBundled = Join-Path $Root 'config\coach-budget-2026-12-31.json'
            if (-not [IO.File]::Exists($coachBundled)) { $coachBundled = Join-Path $Root 'config\coach-budget-2026-12-13.json' }
            $coachResolved = $coachBundled
            if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA) -and [IO.File]::Exists($coachBundled)) {
                $coachProfileDir = Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
                $coachUserCopy = Join-Path $coachProfileDir 'coach-budget.json'
                try {
                    if (-not [IO.Directory]::Exists($coachProfileDir)) { [void][IO.Directory]::CreateDirectory($coachProfileDir) }
                    $needsSeed = -not [IO.File]::Exists($coachUserCopy)
                    if (-not $needsSeed) {
                        $uObj = [IO.File]::ReadAllText($coachUserCopy, [Text.Encoding]::UTF8) | ConvertFrom-Json
                        $vu = [string]$uObj.validUntil
                        if ($vu -notmatch '^\d{4}-\d{2}-\d{2}$' -or $vu -lt [DateTime]::UtcNow.ToString('yyyy-MM-dd')) { $needsSeed = $true }
                    }
                    if ($needsSeed) { Copy-Item -LiteralPath $coachBundled -Destination $coachUserCopy -Force }
                    if ([IO.File]::Exists($coachUserCopy)) { $coachResolved = $coachUserCopy }
                } catch {}
            }
            $psi.EnvironmentVariables['FF_COACH_BUDGET_FILE'] = $coachResolved
        }
        $state.Process = [Diagnostics.Process]::Start($psi)
        if (Test-Path 'Function:\Register-FfChildProcessInJob') {
            [void](Register-FfChildProcessInJob -Process $state.Process)
        }
        $state.ReadTask = $state.Process.StandardOutput.ReadLineAsync()
        $state.Deadline = [DateTime]::UtcNow.AddSeconds(15)
        $timer.Start()
    }.GetNewClosure()
    $start = { & $navigate 'calendar' }.GetNewClosure()
    $btnRetryWeb.Add_Click({
        $state.Error = ''
        $state.ReadTask = $null
        $state.InitTask = $null
        $state.Origin = ''
        $state.Started = $false
        if ($state.Process) {
            try { if (-not $state.Process.HasExited) { $state.Process.Kill() } } catch {}
            try { $state.Process.Dispose() } catch {}
            $state.Process = $null
        }
        & $navigate $state.TargetMode
    }.GetNewClosure())
    $btnOpenBrowser.Add_Click({
        if ($state.Url -and $state.Url -match '^http://127\.0\.0\.1:[0-9]+/') {
            try { Start-Process $state.Url | Out-Null } catch {}
        }
    }.GetNewClosure())
    $dispose = {
        $timer.Stop()
        $state.PendingHandoffJson = ''
        $browser.Dispose()
        if ($state.Process) {
            try { if (-not $state.Process.HasExited) { $state.Process.StandardInput.Close(); if (-not $state.Process.WaitForExit(150)) { $state.Process.Kill() } } } catch {}
            $state.Process.Dispose()
        }
    }.GetNewClosure()
    return [pscustomobject]@{ View = $grid; Start = $start; Navigate = $navigate; SetCoachHandoff = $setCoachHandoff; Dispose = $dispose; State = $state }
}
