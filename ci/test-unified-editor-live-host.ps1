#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-unified-live-host-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
$prev = $env:LOCALAPPDATA
$env:LOCALAPPDATA = $tmp
try {
    . (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')
    $form = New-Object Windows.Forms.Form
    $form.ClientSize = New-Object Drawing.Size(1060,690)
    $status = New-Object Windows.Forms.Label
    $preview = New-Object Windows.Forms.TextBox
    $form.Controls.Add($status); $form.Controls.Add($preview)
    try {
        Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
        $form.Show()
        # The notification/main surface is prepared on a short timer after Shown (faster first paint).
        $until = [DateTime]::UtcNow.AddSeconds(5)
        do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 } while (-not $form.Tag.WpfMainHost -and [DateTime]::UtcNow -lt $until)
        if (-not $form.Tag.WpfMainHost) { throw ('Main surface missing: ' + $status.Text) }
        $surface = $form.Tag.WpfMainHost
        $surface.Controls.BtnCommands.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        [Windows.Forms.Application]::DoEvents()
        $workspace = $surface.Root.FindName('MainWorkspace')
        if ($workspace.Visibility -ne [Windows.Visibility]::Collapsed) { throw ('Commands did not open in place: ' + $status.Text) }
        $unified = $form.Tag.UnifiedEditor
        if (-not $unified) { throw 'Editor bridge missing.' }
        $unified.State.Editor.Editor.NameBox.Text = 'Synthetic reloaded command'
        $unified.State.Editor.Editor.SaveBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        [Windows.Forms.Application]::DoEvents()
        $cfg = [string]$form.Tag.ConfigPath
        $stored = @(Read-FirefliesCommands $cfg)
        if ($stored[0].Name -cne 'Synthetic reloaded command') { throw ('Saved data missing from expected file: ' + $cfg + ' first=' + $stored[0].Name) }
        $names = @($surface.Controls.CommandPills.Children | ForEach-Object {
            [Windows.Automation.AutomationProperties]::GetName($_)
            foreach ($ch in @($_.Content.Children)) {
                if ($ch -is [Windows.Controls.TextBlock]) { $ch.Text }
                elseif ($ch -is [Windows.Controls.Panel]) { foreach ($sub in @($ch.Children)) { if ($sub -is [Windows.Controls.TextBlock]) { $sub.Text } } }
            }
        })
        if (($names -join ' ') -notmatch 'Synthetic reloaded command') { throw ('Saved command did not refresh main surface: ' + ($names -join ', ') + ' / ' + $status.Text + ' / editor=' + $unified.State.Editor.Editor.StatusLabel.Text + ' / dirty=' + $unified.State.Editor.Editor.EditorState.Dirty) }
        $nav = $surface.Root.FindName('MainNavItems')
        if ($nav.Children[0] -isnot [Windows.Controls.Button]) { throw 'Assistant navigation is not a button.' }
        $nav.Children[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($workspace.Visibility -ne [Windows.Visibility]::Visible) { throw 'Assistant navigation did not restore the page.' }
        $surface.Controls.BtnKnowledge.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        [Windows.Forms.Application]::DoEvents()
        if (-not $unified.State.IsKnowledge -or $workspace.Visibility -ne [Windows.Visibility]::Collapsed) { throw ('Knowledge did not open in place: ' + $status.Text) }
        $nav.Children[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($unified.State.IsKnowledge -or $workspace.Visibility -ne [Windows.Visibility]::Visible) { throw 'Knowledge page did not close.' }
        $surface.Controls.BtnKnowledge.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if (-not $unified.State.IsKnowledge) { throw 'Knowledge page could not reopen.' }
        $nav.Children[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $beforeTone = $status.Text
        $surface.Controls.BtnEmotion.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if (-not $unified.State.IsTone) { throw 'Tone page did not open in place.' }
        if ($status.Text -ne $beforeTone) { throw 'Opening tone page invoked analysis.' }
        $nav.Children[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $surface.Controls.BtnSession.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $until = [DateTime]::UtcNow.AddSeconds(12)
        do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 } while (-not $surface.Controls.BtnHint.IsEnabled -and [DateTime]::UtcNow -lt $until)
        if (-not $surface.Controls.BtnHint.IsEnabled) { throw ('Demo session did not start: ' + $status.Text) }
        $surface.Controls.BtnHint.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $until = [DateTime]::UtcNow.AddSeconds(12)
        do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 } while (-not $surface.Controls.BtnApprove.IsEnabled -and [DateTime]::UtcNow -lt $until)
        if (-not $surface.Controls.BtnApprove.IsEnabled) { throw ('Demo preview did not open: ' + $status.Text) }
        $surface.Controls.BtnCancel.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        $surface.Controls.BtnSession.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        Write-Output 'PASS: commands, knowledge and tone open in place and return to assistant.'
    } finally { $form.Close(); $form.Dispose() }
} finally {
    $env:LOCALAPPDATA = $prev
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
