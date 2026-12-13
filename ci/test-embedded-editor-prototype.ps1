#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-embedded-editor-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $editor = & (Join-Path $root 'apps\desktop-windows-test\Edytor-polecen.ps1') -ConfigPath (Join-Path $tmpDir 'commands.json') -PassThru
    $view = $editor.Window.Content
    if ($null -eq $view) { throw 'Editor has no content.' }
    $editor.Window.Content = $null
    $view.Resources.MergedDictionaries.Add($editor.Window.Resources)
    $hostWindow = New-Object Windows.Window
    $hostWindow.Width = 1100
    $hostWindow.Height = 800
    $hostWindow.ShowActivated = $false
    $hostWindow.ShowInTaskbar = $false
    $hostWindow.Content = $view
    try {
        $hostWindow.Show()
        $view.UpdateLayout()
        if (-not $editor.NameBox.IsVisible -or -not $editor.SaveBtn.IsVisible) { throw 'Editor controls are not visible.' }
        $editor.NameBox.Text = 'Synthetic embedded edit'
        if ($editor.NameBox.Text -ne 'Synthetic embedded edit') { throw 'Editor field did not update.' }
        Write-Output 'PASS: editor content can be reparented and edited with isolated configuration.'
    } finally { $hostWindow.Close() }
} finally {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
