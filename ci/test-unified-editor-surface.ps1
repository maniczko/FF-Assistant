#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\WpfNotification.ps1')
. (Join-Path $root 'scripts\UnifiedEditorView.ps1')
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-unified-surface-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
try {
    $surface = New-FfWpfMainSurface -ModeBadgeText 'Demo'
    $choice = [pscustomobject]@{ Value = 'Cancel'; Applied = 0; CalendarStarted = 0; CalendarDisposed = 0 }
    $calendarFactory = {
        [pscustomobject]@{
            View = (New-Object Windows.Controls.TextBlock)
            Start = ({ $choice.CalendarStarted++ }.GetNewClosure())
            Dispose = ({ $choice.CalendarDisposed++ }.GetNewClosure())
        }
    }.GetNewClosure()
    $unified = New-FfUnifiedEditorView -Surface $surface -Root $root -ConfigPath (Join-Path $tmp 'commands.json') -AskOnLeave ({ $choice.Value }.GetNewClosure()) -OnApply ({ $choice.Applied++ }.GetNewClosure()) -CalendarFactory $calendarFactory
    $window = New-Object Windows.Window
    $window.Width = 1100; $window.Height = 800; $window.ShowActivated = $false; $window.ShowInTaskbar = $false
    $window.Content = $surface.Root
    try {
        $window.Show()
        if (-not (& $unified.Open)) { throw 'Editor could not open.' }
        $unified.State.Editor.Editor.NameBox.Text = 'Synthetic surface test'
        if (& $unified.Leave) { throw 'Cancel failed.' }
        if (-not $unified.State.IsOpen) { throw 'Editor closed after cancel.' }
        $choice.Value = 'Save'
        if (-not (& $unified.Leave)) { throw 'Save blocked navigation.' }
        if ($choice.Applied -ne 1) { throw 'Saved configuration was not applied.' }
        if ($surface.Root.FindName('MainWorkspace').Visibility -ne [Windows.Visibility]::Visible) { throw 'Assistant not restored.' }
        [void](& $unified.Open)
        $unified.State.Editor.Editor.NameBox.Text = 'Save-button test'
        $unified.State.Editor.Editor.SaveBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        if ($choice.Applied -ne 2) { throw 'Save button did not trigger apply callback.' }
        if (-not (& $unified.ShowCalendar)) { throw 'Calendar page did not open.' }
        if (-not $unified.State.IsCalendar -or $choice.CalendarStarted -ne 1) { throw 'Calendar was not started in the main page.' }
        [void](& $unified.Leave)
        [void](& $unified.ShowCalendar)
        if ($choice.CalendarStarted -ne 2) { throw 'Calendar re-open not invoked.' }
        & $unified.Dispose
        if ($choice.CalendarDisposed -ne 1) { throw 'Calendar was not disposed.' }
        Write-Output 'PASS: editor is hosted on main surface and save/cancel transitions work.'
    } finally { $window.Close() }
} finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
