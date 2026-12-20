#requires -Version 5.1
# Offline PowerShell 5.1 contract test for Commands.ps1 & shortcut normalization (ASCII-only).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\Commands.ps1')

$defaults = @(Get-DefaultFirefliesCommands)
if ($defaults.Count -ne 7) { throw ('Expected 7 default commands, got ' + $defaults.Count) }
if ($defaults[0].Id -cne 'summarize' -or $defaults[0].Shortcut -cne 'Ctrl+Alt+1' -or $defaults[0].Profile -cne 'extended') {
    throw 'Default command 0 mismatch'
}
if ($defaults[1].Id -cne 'translate-fr' -or $defaults[1].Shortcut -cne 'Ctrl+Alt+2') {
    throw 'Default command 1 mismatch'
}
if ($defaults[2].Id -cne 'assess-risk' -or $defaults[2].Shortcut -cne 'Ctrl+Alt+3') {
    throw 'Default command 2 mismatch'
}
if ($defaults[3].Id -cne 'answer-short' -or $defaults[3].Shortcut -cne 'Ctrl+Alt+7' -or $defaults[3].Profile -cne 'short') {
    throw 'Default command 3 mismatch'
}
if ($defaults[4].Id -cne 'ask-risk' -or $defaults[5].Id -cne 'next-step' -or $defaults[6].Id -cne 'translate-last-fr' -or $defaults[4].Shortcut -or $defaults[5].Shortcut -or $defaults[6].Shortcut) {
    throw 'Missing shortcut-free default live commands'
}

$n1 = ConvertTo-NormalizedFirefliesShortcut '  ctrl + alt + f12  '
if ($n1 -cne 'Ctrl+Alt+F12') { throw ('Normalization failed: ' + $n1) }
$n2 = ConvertTo-NormalizedFirefliesShortcut 'alt+shift+ctrl+a'
if ($n2 -cne 'Ctrl+Alt+Shift+A') { throw ('Shift normalization failed: ' + $n2) }
$n3 = ConvertTo-NormalizedFirefliesShortcut '   '
if ($n3 -cne '') { throw ('Blank normalization failed: ' + $n3) }

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff-cmd-ps-test-' + [guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($tmpDir)
    $cmdPath = Join-Path $tmpDir 'commands.json'
    $list = @(
        [pscustomobject]@{ Id = 'summarize'; Name = 'Podsumuj'; Prompt = 'Podsumuj.'; Shortcut = $n1; Enabled = $true; Profile = 'extended'; Model = 'gpt-5.4'; ReasoningEffort = 'medium' },
        [pscustomobject]@{ Id = 'custom-a'; Name = 'Krotko'; Prompt = 'Odpowiedz.'; Shortcut = $n2; Enabled = $true; Profile = 'short' }
    )
    Save-FirefliesCommands -Path $cmdPath -Commands $list
    $bytes = [IO.File]::ReadAllBytes($cmdPath)
    if ($bytes.Length -lt 3 -or $bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF) {
        throw 'commands.json must be saved with UTF-8 BOM for PowerShell 5.1'
    }
    $readBack = @(Read-FirefliesCommands $cmdPath)
    if ($readBack.Count -ne 2 -or $readBack[0].Shortcut -cne 'Ctrl+Alt+F12' -or $readBack[1].Profile -cne 'short') {
        throw 'Read-FirefliesCommands round-trip mismatch'
    }
    if ($readBack[0].Model -cne 'gpt-5.4' -or $readBack[0].ReasoningEffort -cne 'medium' -or $readBack[1].Model -cne '' -or $readBack[1].ReasoningEffort -cne 'auto') {
        throw 'Model / ReasoningEffort round-trip mismatch'
    }
    $dup = @(
        [pscustomobject]@{ Id = 'a'; Name = 'A'; Prompt = 'P1'; Shortcut = 'Ctrl+Alt+1'; Enabled = $true; Profile = 'extended' },
        [pscustomobject]@{ Id = 'b'; Name = 'B'; Prompt = 'P2'; Shortcut = 'Ctrl+Alt+1'; Enabled = $true; Profile = 'extended' }
    )
    $threw = $false
    try { [void](Assert-FirefliesCommands $dup) } catch { $threw = $true }
    if (-not $threw) { throw 'Duplicate shortcut validation did not throw' }

    # Legacy v4 migration + 150 commands + shortcut warning + export/import/.bak rollback
    $v4Path = Join-Path $tmpDir 'v4-commands.json'
    [IO.File]::WriteAllText($v4Path, (ConvertTo-Json -InputObject @(
        [pscustomobject]@{ Id = 'pl'; Name = 'Popraw PL'; Prompt = 'Popraw.'; Shortcut = 'Ctrl+Alt+1'; Enabled = $true }
    ) -Depth 3), [Text.UTF8Encoding]::new($true))
    $migratedV4 = @(Read-FirefliesCommands $v4Path)
    if ($migratedV4.Count -ne 1 -or $migratedV4[0].OutputMode -cne 'both' -or $migratedV4[0].Language -cne 'auto' -or $migratedV4[0].AutoCopy -ne $false) {
        throw 'Legacy v4 migration defaults failed'
    }

    $w1 = Get-FirefliesShortcutWarning -Shortcut 'ctrl+alt+a' -Commands $list -ExcludeId 'other'
    if (-not $w1.valid -or -not $w1.altGr) { throw 'Expected AltGr warning for Ctrl+Alt+A' }
    $w2 = Get-FirefliesShortcutWarning -Shortcut 'Ctrl+Alt+F12' -Commands $list -ExcludeId 'other'
    if ($w2.conflictName -cne 'Podsumuj') { throw ('Expected conflict name Podsumuj, got ' + $w2.conflictName) }

    $many = New-Object Collections.ArrayList
    for ($i = 1; $i -le 150; $i++) {
        [void]$many.Add([pscustomobject]@{ Id = ('cmd_' + $i); Name = ('Polecenie ' + $i); Prompt = ('Prompt ' + $i); Shortcut = ''; Enabled = $true; Profile = 'extended'; OutputMode = 'both'; Style = 'structured'; Language = 'pl'; TriggerMode = 'manual'; AutoCopy = $false; AutoHideSeconds = 14 })
    }
    $manyPath = Join-Path $tmpDir 'many-commands.json'
    Save-FirefliesCommands -Path $manyPath -Commands @($many.ToArray())
    $manyRead = @(Read-FirefliesCommands $manyPath)
    if ($manyRead.Count -ne 150) { throw ('Expected 150 commands, got ' + $manyRead.Count) }

    $expPath = Join-Path $tmpDir 'export.json'
    Export-FirefliesCommands -Path $expPath -Commands $readBack
    Start-Sleep -Milliseconds 30
    $modified = @([pscustomobject]@{ Id = 'new-only'; Name = 'Tylko nowe'; Prompt = 'Nowy prompt.'; Shortcut = 'Ctrl+Alt+9'; Enabled = $true; Profile = 'short'; OutputMode = 'widget' })
    Save-FirefliesCommands -Path $cmdPath -Commands $modified
    $badPath = Join-Path $tmpDir 'bad.json'
    [IO.File]::WriteAllText($badPath, '{ broken json', [Text.UTF8Encoding]::new($false))
    $importFailed = $false
    try { [void](Import-FirefliesCommands -SourcePath $badPath -TargetPath $cmdPath) } catch { $importFailed = $true }
    if (-not $importFailed) { throw 'Malformed import did not fail' }
    if (@(Read-FirefliesCommands $cmdPath)[0].Id -cne 'new-only') { throw 'Failed import modified existing commands file' }
    $rolled = @(Restore-FirefliesCommandsBackup -Path $cmdPath)
    if ($rolled.Count -ne 2 -or $rolled[0].Id -cne 'summarize') { throw 'Backup .bak rollback failed' }

    $pumpWpf = {
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.Invoke([Action]{}, [System.Windows.Threading.DispatcherPriority]::Background)
    }
    $ed = & (Join-Path $root 'apps\desktop-windows-test\Edytor-polecen.ps1') -ConfigPath $manyPath -PassThru
    try {
        $previewJson = Get-FirefliesExportJson -Commands $readBack
        $previewPath = Join-Path $tmpDir 'preview-check.json'
        Export-FirefliesCommands -Path $previewPath -Commands $readBack
        if ([IO.File]::ReadAllText($previewPath, [Text.Encoding]::UTF8) -cne $previewJson) { throw 'Preview differs from exported content.' }
        $previewWin = New-FirefliesExportPreviewWindow -Json $previewJson
        if ($previewWin.Tag.TextBox.Text -cne $previewJson -or -not $previewWin.Tag.TextBox.IsReadOnly -or -not $previewWin.Tag.CancelButton.IsCancel) {
            throw 'Export preview must show the exact JSON read-only with a cancel action.'
        }
        $previewTimer = New-Object System.Windows.Threading.DispatcherTimer
        $previewTimer.Interval = [TimeSpan]::FromMilliseconds(100)
        $previewTimer.Add_Tick({ $previewTimer.Stop(); $previewWin.Tag.AcceptButton.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)) })
        $previewTimer.Start()
        if ($previewWin.ShowDialog() -ne $true) { throw 'Export preview acceptance failed.' }
        $cancelWin = New-FirefliesExportPreviewWindow -Json $previewJson
        $cancelTimer = New-Object System.Windows.Threading.DispatcherTimer
        $cancelTimer.Interval = [TimeSpan]::FromMilliseconds(100)
        $cancelTimer.Add_Tick({ $cancelTimer.Stop(); $cancelWin.Tag.CancelButton.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)) })
        $cancelTimer.Start()
        if ($cancelWin.ShowDialog() -eq $true) { throw 'Export preview cancellation failed.' }
        if (-not ($ed.Window -is [System.Windows.Window])) {
            throw 'Edytor-polecen must host natively inside System.Windows.Window (zero WinForms).'
        }
        $ed.Window.Show()
        & $pumpWpf
        if ($ed.ListBox.Items.Count -ne 150) { throw 'Editor did not load 150 items' }
        $ed.SearchBox.Text = 'Polecenie 150'
        & $pumpWpf
        if ($ed.ListBox.Items.Count -ne 1) { throw 'Editor search filter failed on 150 commands' }
        $ed.SearchBox.Text = ''
        & $pumpWpf
        $ed.ModelBox.Text = 'gpt-5.4'
        $ed.ReasoningBox.SelectedIndex = 3
        $clickEv = [System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)
        $ed.DuplicateBtn.RaiseEvent($clickEv)
        & $pumpWpf
        if ($ed.Commands.Count -ne 151 -or $ed.Commands[150].Enabled -ne $false -or $ed.Commands[150].Shortcut -cne '') {
            throw ('Duplicate must create disabled shortcut-free clone, got count=' + $ed.Commands.Count)
        }
        if ($ed.Commands[150].Model -cne 'gpt-5.4' -or $ed.Commands[150].ReasoningEffort -cne 'medium') {
            throw ('Duplicate lost model strength: model=' + $ed.Commands[150].Model + ', effort=' + $ed.Commands[150].ReasoningEffort)
        }
        $ed.SaveBtn.RaiseEvent($clickEv)
        & $pumpWpf
        $savedMany = @(Read-FirefliesCommands $manyPath)
        if ($savedMany[150].Model -cne 'gpt-5.4' -or $savedMany[150].ReasoningEffort -cne 'medium') {
            throw 'Editor did not persist selected Model / ReasoningEffort'
        }
        $templates = @(Get-FirefliesCommandTemplates)
        if ($templates.Count -ne 17) {
            throw ('Expected 17 command templates, got ' + $templates.Count)
        }
        foreach ($requiredId in @('template-ask-risk','template-next-step','template-translate-last-fr','exec-bluf-30s','exec-scqa')) {
            if (@($templates | Where-Object { $_.Id -ceq $requiredId }).Count -ne 1) { throw ('Missing template ' + $requiredId) }
        }
        foreach ($tpl in $templates) {
            if ($tpl.Enabled -ne $false -or $tpl.Shortcut -cne '') {
                throw ('Template must start disabled and without shortcut: ' + $tpl.Id)
            }
        }
        if ($ed.TemplateBox.Items.Count -ne 17) {
            throw ('Expected 17 items in TemplateBox, got ' + $ed.TemplateBox.Items.Count)
        }
        if ($migratedV4[0].UseNotion -ne $false) { throw 'Legacy v4 migration must keep UseNotion=false' }
        $ed.TemplateBox.SelectedIndex = 0
        $ed.AddTemplateBtn.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        & $pumpWpf
        if ($ed.Commands.Count -ne 152 -or $ed.Commands[151].Enabled -ne $false -or $ed.Commands[151].Shortcut -cne '') {
            throw ('AddTemplateBtn must append disabled shortcut-free template clone, got count=' + $ed.Commands.Count)
        }
        $lenPath = Join-Path $tmpDir 'length-roundtrip.json'
        $lenCmds = @(
            [pscustomobject]@{ Id='len-brief'; Name='Krotko'; Prompt='Odpowiedz krotko'; Shortcut='Ctrl+Alt+1'; Enabled=$true; OutputMode='both'; Language='pl'; Style='plain'; Role='pm'; TriggerMode='manual'; AutoCopy=$false; AutoHideSeconds=10; Length='brief'; UseNotion=$false },
            [pscustomobject]@{ Id='len-std'; Name='Standard'; Prompt='Standardowo'; Shortcut='Ctrl+Alt+2'; Enabled=$true; OutputMode='widget'; Language='en'; Style='structured'; Role='service-manager'; TriggerMode='oneClick'; AutoCopy=$false; AutoHideSeconds=12; Length='standard'; UseNotion=$true; NotionMode='decisions'; NotionLimit=3 },
            [pscustomobject]@{ Id='len-det'; Name='Szczegolowo'; Prompt='Szczegolowo'; Shortcut=''; Enabled=$false; OutputMode='full'; Language='fr'; Style='table'; Role='Audit Lead'; TriggerMode='manual'; AutoCopy=$true; AutoHideSeconds=15; Length='detailed'; UseNotion=$false }
        )
        $null = Save-FirefliesCommands -Path $lenPath -Commands $lenCmds
        $reloaded = Read-FirefliesCommands -Path $lenPath
        $reloadedList = if ($reloaded -is [System.Collections.IDictionary] -and $reloaded.Contains('Commands')) { @($reloaded['Commands']) } elseif ($reloaded -and $reloaded.PSObject.Properties['Commands']) { @($reloaded.Commands) } else { @($reloaded) }
        if ($reloadedList.Count -ne 3 -or $reloadedList[0].Length -cne 'brief' -or $reloadedList[1].Length -cne 'standard' -or $reloadedList[2].Length -cne 'detailed' -or $reloadedList[1].UseNotion -ne $true -or $reloadedList[1].NotionMode -cne 'decisions' -or $reloadedList[1].NotionLimit -ne 3) {
            throw 'Length/Notion round-trip failed across Save-FirefliesCommands / Read-FirefliesCommands'
        }
        if ($reloadedList[0].Role -cne 'pm' -or $reloadedList[1].Role -cne 'service-manager' -or $reloadedList[2].Role -cne 'Audit Lead' -or $migratedV4[0].Role -cne 'auto') {
            throw 'Role round-trip or migration default failed'
        }
        $badRole = @([pscustomobject]@{ Id='bad-role'; Name='Bad'; Prompt='P'; Shortcut=''; Enabled=$true; Role=('x' * 121) })
        $roleRejected = $false
        try { [void](Assert-FirefliesCommands $badRole) } catch { $roleRejected = $true }
        if (-not $roleRejected) { throw 'Overlong Role was not rejected by Assert-FirefliesCommands' }
        $badModel = @([pscustomobject]@{ Id='bad-model'; Name='Bad'; Prompt='P'; Shortcut=''; Enabled=$true; Model='bad model name!' })
        $modelRejected = $false
        try { [void](Assert-FirefliesCommands $badModel) } catch { $modelRejected = $true }
        if (-not $modelRejected) { throw 'Invalid Model was not rejected by Assert-FirefliesCommands' }
        $badEffort = @([pscustomobject]@{ Id='bad-effort'; Name='Bad'; Prompt='P'; Shortcut=''; Enabled=$true; ReasoningEffort='turbo' })
        $effortRejected = $false
        try { [void](Assert-FirefliesCommands $badEffort) } catch { $effortRejected = $true }
        if (-not $effortRejected) { throw 'Invalid ReasoningEffort was not rejected by Assert-FirefliesCommands' }
        if ($null -eq $ed.RoleBox -or $ed.RoleBox.Items.Count -lt 5) { throw 'Missing RoleBox presets in Edytor-polecen' }
        if ($null -eq $ed.ModelBox -or $ed.ModelBox.Items.Count -lt 5) { throw 'Missing ModelBox presets in Edytor-polecen' }
        if ($null -eq $ed.ReasoningBox -or $ed.ReasoningBox.Items.Count -lt 6) { throw 'Missing ReasoningBox presets in Edytor-polecen' }

        # Tab 2: Action hotkeys (Q/K/R/P/F/V) + XButton1/XButton2 configuration + cross-conflict checks
        $ed.TabActionsBtn.RaiseEvent($clickEv)
        & $pumpWpf
        if ($ed.TabActionsPanel.Visibility -ne [System.Windows.Visibility]::Visible -or $ed.TabCommandsPanel.Visibility -ne [System.Windows.Visibility]::Collapsed) {
            throw 'TabActionsBtn did not switch to TabActionsPanel cleanly.'
        }
        $ed.ActionAdHocBox.Text = 'Ctrl+Alt+F9'
        $ed.ActionCopyBox.Text = 'Ctrl+Alt+F10'
        $ed.ActionClipBox.Text = 'Ctrl+Alt+F11'
        $ed.MouseHookCheck.IsChecked = $true
        $ed.MouseX1Box.SelectedIndex = 7
        $ed.MouseX2Box.SelectedIndex = 4
        $ed.SaveBtn.RaiseEvent($clickEv)
        & $pumpWpf
        $savedAct = Read-FirefliesActionShortcuts -Path $ed.ActionShortcutsPath
        if ($savedAct.adhocFocus -cne 'Ctrl+Alt+F9' -or $savedAct.copyAnswer -cne 'Ctrl+Alt+F10' -or $savedAct.clipboardAssist -cne 'Ctrl+Alt+F11' -or $savedAct.mouseHookEnabled -ne $true -or $savedAct.mouseXButton1 -cne 'clipboard_assist' -or $savedAct.mouseXButton2 -cne 'copy_answer') {
            throw 'Edytor-polecen did not persist custom action hotkeys (including clipboardAssist) and mouse button bindings.'
        }
        $ed.ActionCopyBox.Text = 'Ctrl+Alt+F9'
        & $pumpWpf
        if ($ed.ActionWarningLabel.Text -notmatch 'przypisany do') {
            throw ('Action shortcut conflict warning missing, got: ' + $ed.ActionWarningLabel.Text)
        }
        $conflictRejected = $false
        try {
            $badAct = ConvertTo-NormalizedFirefliesActionShortcuts ([pscustomobject]@{ adhocFocus = 'Ctrl+Alt+1'; copyAnswer = 'Ctrl+Alt+K' })
            [void](Assert-FirefliesActionShortcuts -ActionShortcuts $badAct -Commands $lenCmds)
        } catch { $conflictRejected = $true }
        if (-not $conflictRejected) { throw 'Assert-FirefliesActionShortcuts did not reject conflict with enabled command shortcut.' }
        $ed.ActionResetBtn.RaiseEvent($clickEv)
        & $pumpWpf
        if ($ed.ActionAdHocBox.Text -cne 'Ctrl+Alt+Q' -or $ed.ActionCopyBox.Text -cne 'Ctrl+Alt+K' -or $ed.ActionClipBox.Text -cne 'Ctrl+Alt+V' -or $ed.MouseHookCheck.IsChecked -ne $false) {
            throw 'ActionResetBtn did not restore default Q/K/R/P/F/V and disabled mouse hook.'
        }
    } finally {
        $ed.Window.Close()
    }
    Write-Output 'PASS: Commands registry (150+), pure WPF Command Studio, action hotkeys & mouse bindings, templates, Length round-trip, v4 migration, AltGr/conflict warnings, .bak rollback verified'
} finally {
    if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force }
}
