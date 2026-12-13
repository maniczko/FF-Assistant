#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName PresentationFramework
. (Join-Path $root 'scripts\EmbeddedNavigation.ps1')
. (Join-Path $root 'scripts\EmbeddedCommandEditor.ps1')
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-integrated-navigation-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    $cfg = Join-Path $tmp 'commands.json'
    $choice = [pscustomobject]@{ Value = 'Cancel' }
    $editor = New-FfEmbeddedCommandEditor -Root $root -ConfigPath $cfg -AskOnLeave ({ $choice.Value }.GetNewClosure())
    $content = New-Object Windows.Controls.ContentControl
    $nav = New-FfEmbeddedNavigationHost -Container $content
    $assistant = New-Object Windows.Controls.TextBlock
    $assistant.Text = 'Synthetic assistant'
    & $nav.Register 'assistant' $assistant $null
    & $nav.Register 'commands' $editor.View $editor.CanLeave
    $window = New-Object Windows.Window
    $window.ShowActivated = $false
    $window.ShowInTaskbar = $false
    $window.Content = $content
    try {
        [void](& $nav.Navigate 'assistant')
        $window.Show()
        if (-not (& $nav.Navigate 'commands')) { throw 'Cannot open editor.' }
        $editor.Editor.NameBox.Text = 'Synthetic integrated command'
        if (& $nav.Navigate 'assistant') { throw 'Cancel failed to prevent leaving.' }
        if ($nav.State.Current -ne 'commands') { throw 'Page changed after cancel.' }
        $choice.Value = 'Save'
        if (-not (& $nav.Navigate 'assistant')) { throw 'Save did not permit navigation.' }
        if (-not [IO.File]::Exists($cfg)) { throw 'Changes not saved.' }
        if (-not (& $nav.Navigate 'commands')) { throw 'Cannot return to editor.' }
        if ($editor.Editor.NameBox.Text -cne 'Synthetic integrated command') { throw 'Editor state lost.' }
        Write-Output 'PASS: integrated navigation, editor and save/cancel flow.'
    } finally { $window.Close() }
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
