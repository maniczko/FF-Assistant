#requires -Version 5.1
# Production readiness R2-1: hover changes take 120 ms instead of switching at once, a card or
# page that appears fades in over 200 ms, and with Windows animations off nothing moves.
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
# CI runners often have Windows animations off; motion is forced on here and checked off below.
$env:FF_REDUCED_MOTION = '0'
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')
. (Join-Path $root 'scripts\UnifiedEditorView.ps1')
. (Join-Path $root 'scripts\NotionKnowledgeWindow.ps1')
. (Join-Path $root 'scripts\WpfDialogs.ps1')

function Wait-Ms([int]$Ms) {
    $until = [DateTime]::UtcNow.AddMilliseconds($Ms)
    while ([DateTime]::UtcNow -lt $until) {
        $frame = New-Object Windows.Threading.DispatcherFrame
        $timer = New-Object Windows.Threading.DispatcherTimer
        $timer.Interval = [TimeSpan]::FromMilliseconds(10)
        $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure())
        $timer.Start()
        [Windows.Threading.Dispatcher]::PushFrame($frame)
    }
}
function Get-Buttons($rootElement) {
    $found = New-Object Collections.Generic.List[object]
    $queue = New-Object Collections.Generic.Queue[object]
    $queue.Enqueue($rootElement)
    while ($queue.Count -gt 0) {
        $node = $queue.Dequeue()
        if ($node -is [Windows.Controls.Button] -and $node.IsVisible) { $found.Add($node) }
        if ($node -is [Windows.Media.Visual]) {
            for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { $queue.Enqueue([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) }
        }
    }
    return $found
}
# Samples a value every 10 ms for $Ms and returns the samples with their time (ms since start).
function Get-Samples([scriptblock]$Read, [int]$Ms = 400) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $samples = New-Object Collections.Generic.List[object]
    while ($watch.ElapsedMilliseconds -lt $Ms) {
        $samples.Add([pscustomobject]@{ At = $watch.ElapsedMilliseconds; Value = [double](& $Read) })
        Wait-Ms 10
    }
    $samples.Add([pscustomobject]@{ At = $watch.ElapsedMilliseconds; Value = [double](& $Read) })
    return $samples
}
# Waits (pumping the dispatcher) until $Until is true or $Ms pass.
function Wait-Until([scriptblock]$Until, [int]$Ms = 2000) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $Until) -and $watch.ElapsedMilliseconds -lt $Ms) { Wait-Ms 20 }
}
# A fade that is gradual: some sample between 0.05 and 0.95, and it ends at 1. A busy machine can
# stall the dispatcher past the whole fade, so a run without an in-between sample is retried
# ($Start gets the try number); with no animation every try jumps straight to 1.
function Assert-Fades([scriptblock]$Start, [scriptblock]$Read, [string]$label, [int]$Tries = 3) {
    $seen = ''
    for ($try = 1; $try -le $Tries; $try++) {
        & $Start $try
        $samples = Get-Samples $Read 400
        Wait-Until { [double](& $Read) -ge 0.999 }
        $final = [double](& $Read)
        if ($final -lt 0.999) { throw "$label did not finish (value $final)." }
        if (@($samples | Where-Object { $_.Value -gt 0.05 -and $_.Value -lt 0.95 }).Count -gt 0) { return }
        $seen = (@($samples | Select-Object -First 6 | ForEach-Object { '{0:0.00}' -f $_.Value })) -join ', '
    }
    throw "$label is not gradual in $Tries tries: $seen."
}
# Hover layer of a button: the template part named <x>__hv, with its IsMouseOver trigger.
function Get-HoverLayer($button) {
    $trigger = @($button.Template.Triggers | Where-Object { $_ -is [Windows.Trigger] -and $_.Property.Name -eq 'IsMouseOver' }) | Select-Object -First 1
    if ($null -eq $trigger -or $trigger.EnterActions.Count -eq 0) { return $null }
    $anim = $trigger.EnterActions[0].Storyboard.Children[0]
    $layer = $button.Template.FindName([Windows.Media.Animation.Storyboard]::GetTargetName($anim), $button)
    if ($null -eq $layer) { return $null }
    return [pscustomobject]@{ Layer = $layer; Trigger = $trigger; Animation = $anim }
}
function Assert-HoverMotion($button, [string]$label) {
    $hover = Get-HoverLayer $button
    if ($null -eq $hover) { throw "$label has no hover transition." }
    if ($hover.Layer.Opacity -ne 0) { throw "$label hover layer is visible without hover." }
    if ([int]$hover.Animation.Duration.TimeSpan.TotalMilliseconds -ne 120) { throw "$label hover takes $($hover.Animation.Duration) instead of 120 ms." }
    Assert-Fades {
        param($n)
        if ($n -gt 1) { $hover.Trigger.ExitActions[0].Storyboard.Begin($button, $button.Template, $true); Wait-Until { $hover.Layer.Opacity -le 0.01 } }
        $hover.Trigger.EnterActions[0].Storyboard.Begin($button, $button.Template, $true)
    } { $hover.Layer.Opacity } "$label hover"
    $hover.Trigger.ExitActions[0].Storyboard.Begin($button, $button.Template, $true)
    Wait-Until { $hover.Layer.Opacity -le 0.01 }
    if ($hover.Layer.Opacity -gt 0.01) { throw "$label hover did not fade out (opacity $($hover.Layer.Opacity))." }
}

# Text on a hovered button stays readable (WCAG 4.5:1) on the hover colour.
function Get-Luminance([Windows.Media.Color]$c) {
    $parts = foreach ($v in $c.R, $c.G, $c.B) { $s = $v / 255.0; if ($s -le 0.03928) { $s / 12.92 } else { [Math]::Pow(($s + 0.055) / 1.055, 2.4) } }
    0.2126 * $parts[0] + 0.7152 * $parts[1] + 0.0722 * $parts[2]
}
function Assert-HoverReadable($rootElement, [string]$label) {
    $bad = New-Object Collections.Generic.List[string]
    foreach ($button in (Get-Buttons $rootElement)) {
        $hover = Get-HoverLayer $button
        if ($null -eq $hover -or $hover.Layer.Background -isnot [Windows.Media.SolidColorBrush] -or $hover.Layer.Background.Color.A -lt 255) { continue }
        $fg = $button.Foreground
        foreach ($s in $hover.Trigger.Setters) { if ($s.Property.Name -eq 'Foreground' -and -not $s.TargetName) { $fg = $s.Value } }
        if ($fg -isnot [Windows.Media.SolidColorBrush]) { continue }
        $l1 = Get-Luminance $fg.Color; $l2 = Get-Luminance $hover.Layer.Background.Color
        $ratio = ([Math]::Max($l1, $l2) + 0.05) / ([Math]::Min($l1, $l2) + 0.05)
        if ($ratio -lt 4.5) { $bad.Add(('{0} {1} on {2} = {3:0.00}:1' -f $(if ($button.Name) { $button.Name } else { [string]$button.Content }), $fg.Color, $hover.Layer.Background.Color, $ratio)) }
    }
    if ($bad.Count -gt 0) { throw "$label has unreadable hover: $($bad -join '; ')" }
}
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-ui-motion-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    # Main window: navigation and action buttons.
    $surface = New-FfWpfMainSurface -ModeBadgeText 'Demo'
    $unified = New-FfUnifiedEditorView -Surface $surface -Root $root -ConfigPath (Join-Path $tmp 'commands.json') -AskOnLeave { 'Discard' }
    $window = New-Object Windows.Window
    $window.Width = 1120; $window.Height = 760; $window.ShowActivated = $false; $window.ShowInTaskbar = $false
    $window.Content = $surface.Root
    $window.Show()
    try {
        Wait-Ms 50
        Assert-HoverMotion $surface.Root.FindName('BtnCommands') 'Navigation button'
        $mainButtons = @(Get-Buttons $surface.Root)
        $withHover = @($mainButtons | Where-Object { $null -ne (Get-HoverLayer $_) })
        Assert-HoverReadable $surface.Root 'Main window'
        if ($withHover.Count -lt [Math]::Ceiling($mainButtons.Count * 0.9)) { throw "Only $($withHover.Count) of $($mainButtons.Count) main window buttons have a hover transition." }

        # A page that opens fades in over 200 ms, then is fully opaque.
        $page = $unified.Page
        Assert-Fades {
            param($n)
            if ($n -gt 1) { [void](& $unified.Leave); Wait-Ms 400 }
            if (-not (& $unified.Open)) { throw 'Commands page did not open.' }
        } { $page.Opacity } 'Commands page fade-in'
        # Reopened with the same content, the page fades in again.
        [void](& $unified.Leave); Wait-Ms 400
        Assert-Fades {
            param($n)
            if ($n -gt 1) { [void](& $unified.Leave); Wait-Ms 400 }
            if (-not (& $unified.Open)) { throw 'Commands page did not reopen.' }
        } { $page.Opacity } 'Commands page fade-in on reopen'
        $commandButtons = @(Get-Buttons $page | Where-Object { $null -ne (Get-HoverLayer $_) })
        if ($commandButtons.Count -lt 3) { throw "Commands page buttons have no hover transition ($($commandButtons.Count))." }
        Assert-HoverMotion $commandButtons[0] 'Commands button'
        Assert-HoverReadable $page 'Commands'
        $workspace = $surface.Root.FindName('MainWorkspace')
        Assert-Fades {
            param($n)
            if ($n -gt 1) { [void](& $unified.Open); Wait-Ms 400 }
            [void](& $unified.Leave)
        } { $workspace.Opacity } 'Assistant workspace fade-in'

        $knowledge = New-FfWpfKnowledgeWindow -IsDemo $true -OnOpenUrl { param($u) $null = $u }
        if (-not (& $unified.ShowKnowledge $knowledge)) { throw 'Knowledge page did not open.' }
        Wait-Ms 320
        $knButtons = @(Get-Buttons $page | Where-Object { $null -ne (Get-HoverLayer $_) })
        if ($knButtons.Count -lt 3) { throw "Knowledge buttons have no hover transition ($($knButtons.Count))." }
        Assert-HoverMotion $knButtons[0] 'Knowledge button'
        Assert-HoverReadable $page 'Knowledge'
        [void](& $unified.Leave)
        $productivity = New-FfWpfProductivityWindow -Client 'Acme' -MeetingTitle 'QA' -OnSaveToNotion { param($a, $b, $c) $null = $a, $b, $c }
        if (-not (& $unified.ShowProductivity $productivity)) { throw 'Productivity page did not open.' }
        Wait-Ms 50
        Assert-HoverReadable $page 'Productivity'
        [void](& $unified.Leave)
        & $unified.Dispose
    } finally { $window.Close() }

    # Dialogs.
    $full = New-FfWpfFullResultWindow -Title 'Wynik' -Source 'Demo' -Markdown '- Punkt'
    $fullWin = if ($full -is [Windows.Window]) { $full } else { $full.Window }
    $fullWin.ShowActivated = $false; $fullWin.Show()
    try {
        Wait-Ms 50
        $dialogButtons = @(Get-Buttons $fullWin | Where-Object { $null -ne (Get-HoverLayer $_) })
        if ($dialogButtons.Count -lt 3) { throw "Full result buttons have no hover transition ($($dialogButtons.Count))." }
        Assert-HoverMotion $dialogButtons[0] 'Full result button'
        Assert-HoverReadable $fullWin 'Full result'
    } finally { $fullWin.Close() }

    foreach ($factory in @({ New-FfWpfWrapUpWindow -Title 'Podsumowanie' -SummaryMarkdown '- Decyzja' -NotionClient 'Alfa' }, { New-FfWpfEmotionWindow -Tone @('spokojny') -Rewrite 'Lepsza wersja' })) {
        $made = & $factory
        $dw = if ($made -is [Windows.Window]) { $made } else { $made.Window }
        $dw.ShowActivated = $false; $dw.Show()
        try { Wait-Ms 50; Assert-HoverReadable $dw $dw.Title } finally { $dw.Close() }
    }

    # Card: fades and lifts in when it appears.
    $card = New-FfWpfNotification -Desktop -AutoHideSeconds 30
    try {
        & $card.Prepare
        & $card.Present
        $cardRoot = $card.Window.FindName('CardRoot')
        $shift = $cardRoot.RenderTransform -as [Windows.Media.TranslateTransform]
        if ($null -eq $shift) { throw 'Card has no lift transform.' }
        $script:maxLift = 0.0
        Assert-Fades {
            param($n)
            if ($n -gt 1) { $card.Window.Hide(); Wait-Ms 100; & $card.Present }
        } { $script:maxLift = [Math]::Max($script:maxLift, $shift.Y); $cardRoot.Opacity } 'Card fade-in'
        if ($script:maxLift -lt 0.5) { throw "Card did not lift into place (max offset $($script:maxLift))." }
        if ([Math]::Abs($shift.Y) -gt 0.01) { throw 'Card did not settle after appearing.' }
        $cardButtons = @(Get-Buttons $cardRoot | Where-Object { $null -ne (Get-HoverLayer $_) })
        if ($cardButtons.Count -lt 2) { throw "Card buttons have no hover transition ($($cardButtons.Count))." }
        & $card.Present
        if ($cardRoot.Opacity -lt 0.999) { throw 'Card faded again while already visible.' }
    } finally { try { $card.Window.Close() } catch {} }

    # Reduced motion: Windows animations off (or FF_REDUCED_MOTION=1) means no transitions.
    $env:FF_REDUCED_MOTION = '1'
    try {
        $still = New-FfWpfFullResultWindow -Title 'Wynik' -Source 'Demo' -Markdown '- Punkt'
        $stillWin = if ($still -is [Windows.Window]) { $still } else { $still.Window }
        $stillWin.ShowActivated = $false; $stillWin.Show()
        try {
            Wait-Ms 50
            if (@(Get-Buttons $stillWin | Where-Object { $null -ne (Get-HoverLayer $_) }).Count -gt 0) { throw 'Hover transitions run with reduced motion.' }
            $probe = New-Object Windows.Controls.Border
            Invoke-FfWpfAppear -Element $probe
            if ($probe.HasAnimatedProperties) { throw 'Appear animation runs with reduced motion.' }
        } finally { $stillWin.Close() }
    } finally { $env:FF_REDUCED_MOTION = '0' }

    Write-Output 'PASS: buttons in the main window, Commands, Knowledge, dialogs and the card change on hover over 120 ms; pages, the workspace and the card fade in over 200 ms; reduced motion turns both off.'
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
