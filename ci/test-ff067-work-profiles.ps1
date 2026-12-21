#requires -version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff067-work-profiles.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'apps\desktop-windows-test\Commands.ps1')
. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('ff067-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $cmdPath = Join-Path $tmpDir 'commands.json'
    $seed = @(
        [pscustomobject]@{ Id='cmd-a'; Name='Oferta'; Prompt='Przygotuj oferte.'; Shortcut='Ctrl+Alt+1'; Enabled=$true; WorkProfile='sales'; Category='podsumowanie'; Favorite=$false },
        [pscustomobject]@{ Id='cmd-b'; Name='Ryzyko SLA'; Prompt='Wskaz ryzyko SLA.'; Shortcut='Ctrl+Alt+2'; Enabled=$true; WorkProfile='delivery'; Category='ryzyko'; Favorite=$true },
        [pscustomobject]@{ Id='cmd-c'; Name='Decyzja zarzadu'; Prompt='BLUF decyzja.'; Shortcut='Ctrl+Alt+3'; Enabled=$true; WorkProfile='executive'; Category='podsumowanie'; Favorite=$true }
    )
    Export-FirefliesCommands -Path $cmdPath -Commands $seed

    # 1) Global hotkey conflict check must reject duplicate Ctrl+Alt+2 even across DIFFERENT work profiles!
    $conflict = @(
        $seed[0],
        $seed[1],
        ([pscustomobject]@{ Id='cmd-dup'; Name='Kolizja'; Prompt='Test'; Shortcut='Ctrl+Alt+2'; Enabled=$true; WorkProfile='executive'; Category='ogólne'; Favorite=$false })
    )
    $rejected = $false
    try { [void](Assert-FirefliesCommands $conflict) } catch { $rejected = $true }
    if (-not $rejected) { throw 'Duplicate shortcut across different work profiles must be rejected!' }

    # 2) Command Studio Editor: filter by profile/category/favorites + edit WorkProfile/Category/Favorite
    $ed = & (Join-Path $repoRoot 'apps\desktop-windows-test\Edytor-polecen.ps1') -ConfigPath $cmdPath -PassThru
    try {
        foreach ($prop in @('WorkProfileBox','CategoryBox','FavoriteBox','FilterProfileBox','FilterCategoryBox','FilterFavBox')) {
            if ($null -eq $ed.$prop) { throw "Missing FF-067 editor control: $prop" }
        }
        $ed.FilterFavBox.IsChecked = $true
        if ($ed.ListBox.Items.Count -ne 2) { throw "Expected 2 favorite commands in filtered list, got $($ed.ListBox.Items.Count)" }
        $ed.FilterFavBox.IsChecked = $false
        for ($i = 0; $i -lt $ed.FilterProfileBox.Items.Count; $i++) {
            if ([string]$ed.FilterProfileBox.Items[$i].Tag -ceq 'sales') { $ed.FilterProfileBox.SelectedIndex = $i; break }
        }
        if ($ed.ListBox.Items.Count -ne 1) { throw "Expected 1 sales command, got $($ed.ListBox.Items.Count)" }
        $ed.FavoriteBox.IsChecked = $true
        $ed.WorkProfileBox.Text = 'executive'
        $ed.CategoryBox.Text = 'ryzyko'
        $ed.SaveBtn.RaiseEvent((New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
        if ($ed.StatusLabel.Text -notlike 'Zapisano*') { throw "FF-067 save unexpected: $($ed.StatusLabel.Text)" }
    } finally {
        if ($null -ne $ed.Window) { $ed.Window.Close() }
    }

    $reloaded = @(Read-FirefliesCommands -Path $cmdPath)
    if (-not $reloaded[0].Favorite -or $reloaded[0].WorkProfile -cne 'executive' -or $reloaded[0].Category -cne 'ryzyko') {
        throw 'FF-067 persistence mismatch after reload.'
    }

    # 3) Main Surface WorkProfile / Category / Favorites filtering & Quick Menu
    $selectedFromMenu = ''
    $surf = New-FfWpfMainSurface -IsDesktop:$true -OnSelectCommand ({ param($idx, $cid) $script:picked = $cid }.GetNewClosure())
    & $surf.SetCommands $reloaded 'cmd-a'
    if ($surf.Controls.CommandPills.Children.Count -ne 3) { throw 'Expected all 3 commands under profile=all.' }
    # Switch WorkProfile to 'delivery' -> only cmd-b
    $wpCombo = $surf.Controls.WorkProfileCombo
    for ($i = 0; $i -lt $wpCombo.Items.Count; $i++) {
        if ([string]$wpCombo.Items[$i].Tag -ceq 'delivery') { $wpCombo.SelectedIndex = $i; break }
    }
    if ($surf.Controls.CommandPills.Children.Count -ne 1 -or [string]$surf.Controls.CommandPills.Children[0].Tag -cne 'cmd-b') {
        throw "WorkProfile filter failed, count=$($surf.Controls.CommandPills.Children.Count)"
    }
    # Switch back to 'all', toggle Favorites only -> all 3 are now favorite
    $wpCombo.SelectedIndex = 0
    $surf.Controls.FavFilterBtn.RaiseEvent((New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
    if ($surf.Controls.CommandPills.Children.Count -ne 3) { throw 'Favorites toggle mismatch.' }
    # QuickMenu click builds ContextMenu with matching items
    $surf.Controls.QuickMenuBtn.RaiseEvent((New-Object System.Windows.RoutedEventArgs ([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
    if ($null -eq $surf.Controls.QuickMenuBtn.ContextMenu -or $surf.Controls.QuickMenuBtn.ContextMenu.Items.Count -ne 3) {
        throw 'QuickMenu did not populate command items.'
    }
    $surf.Controls.QuickMenuBtn.ContextMenu.IsOpen = $false

    Write-Output 'PASS: FF-067 WorkProfiles, Categories, Favorites, cross-profile conflict guard, and QuickMenu verified.'
} finally {
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}