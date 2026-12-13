#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'scripts\EmbeddedCommandEditor.ps1')
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-editor-adapter-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    $cfg = Join-Path $tmp 'commands.json'
    $choice = [pscustomobject]@{ Value = 'Cancel' }
    $adapter = New-FfEmbeddedCommandEditor -Root $root -ConfigPath $cfg -AskOnLeave ({ $choice.Value }.GetNewClosure())
    $hostWindow = New-Object Windows.Window
    $hostWindow.Content = $adapter.View
    $hostWindow.ShowInTaskbar = $false
    $hostWindow.ShowActivated = $false
    try {
        $hostWindow.Show()
        $adapter.Editor.NameBox.Text = 'Synthetic embedded edit'
        if (-not $adapter.Editor.EditorState.Dirty) { throw 'Edit not marked dirty.' }
        if (& $adapter.CanLeave) { throw 'Cancel did not prevent leaving.' }
        if ([IO.File]::Exists($cfg)) { throw 'Cancel wrote the configuration.' }
        $choice.Value = 'Save'
        if (-not (& $adapter.CanLeave)) { throw 'Save did not permit leaving.' }
        if (-not [IO.File]::Exists($cfg)) { throw 'Save did not write the configuration.' }
        . (Join-Path $root 'apps\desktop-windows-test\Commands.ps1')
        if (@(Read-FirefliesCommands $cfg)[0].Name -cne 'Synthetic embedded edit') { throw 'Saved command was not preserved.' }
        $adapter.Editor.NameBox.Text = 'Discard this edit'
        $choice.Value = 'Discard'
        if (-not (& $adapter.CanLeave)) { throw 'Discard did not permit leaving.' }
        if ($adapter.Editor.NameBox.Text -cne 'Synthetic embedded edit') { throw 'Discard did not restore saved data.' }
        Write-Output 'PASS: embedded editor cancel, save and discard use isolated configuration.'
    } finally { $hostWindow.Close() }
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
