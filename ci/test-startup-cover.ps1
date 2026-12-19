#requires -Version 5.1
# The main window is shown before the WPF surface mounts (a 320 ms timer plus the XAML load). Until then
# the legacy dark WinForms controls used to be on screen, so every start showed the old layout first.
# A light cover panel now hides them until the mount, and the bare form is light while controls move.
# Screen pixels cannot be read reliably on CI (PrintWindow waits for the busy UI thread), so this test
# checks the control tree at each stage instead.
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ff-startup-cover-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tmp)
$prev = $env:LOCALAPPDATA
$env:LOCALAPPDATA = $tmp
$light = [Drawing.Color]::FromArgb(247, 247, 250).ToArgb()

function New-FfCoverTestForm([int]$Width, [int]$Height) {
    $form = New-Object Windows.Forms.Form
    $form.ClientSize = New-Object Drawing.Size($Width, $Height)
    $form.BackColor = [Drawing.Color]::FromArgb(20, 19, 26)
    $status = New-Object Windows.Forms.Label
    $preview = New-Object Windows.Forms.TextBox
    $form.Controls.Add($status); $form.Controls.Add($preview)
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    return @{ Form = $form; Status = $status }
}
function Get-FfCover($form) { @($form.Controls.Find('FfStartupCover', $true)) | Select-Object -First 1 }

try {
    . (Join-Path $root 'apps\desktop-windows-test\LiveManualUi.ps1')

    # 1. Normal start: covered until the surface mounts, then the cover is gone and the form is light.
    $t = New-FfCoverTestForm 1060 690
    $form = $t.Form
    try {
        $cover = Get-FfCover $form
        if (-not $cover) { throw 'No startup cover before the window is shown: the legacy layout would flash.' }
        if ($form.Controls.GetChildIndex($cover) -ne 0) { throw ('Startup cover is not the top control (index ' + $form.Controls.GetChildIndex($cover) + ').') }
        if ($cover.BackColor.ToArgb() -ne $light) { throw 'Startup cover is not the light surface colour.' }
        $form.Show()
        if ($form.Tag.WpfMainHost) { throw 'Surface mounted synchronously; the test cannot observe the covered stage.' }
        # Checked synchronously: the mount timer may fire on the next message pump.
        $form.ClientSize = New-Object Drawing.Size(1180, 720)
        $cover = Get-FfCover $form
        if (-not $cover -or $cover.IsDisposed) { throw 'Startup cover vanished before the surface mounted.' }
        if ($cover.Bounds -ne $form.ClientRectangle) { throw ('Startup cover does not cover the window after a resize: ' + $cover.Bounds + ' vs ' + $form.ClientRectangle) }
        if ($form.Controls.GetChildIndex($cover) -ne 0) { throw 'Startup cover lost the top position before the mount.' }
        $until = [DateTime]::UtcNow.AddSeconds(8)
        do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 } while (-not $form.Tag.WpfMainHost -and [DateTime]::UtcNow -lt $until)
        if (-not $form.Tag.WpfMainHost) { throw ('Main surface missing: ' + $t.Status.Text) }
        [Windows.Forms.Application]::DoEvents()
        if (Get-FfCover $form) { throw 'Startup cover is still in the window after the surface mounted.' }
        if ($form.BackColor.ToArgb() -ne $light) { throw ('Form background stays dark after the mount (' + $form.BackColor + '): it flashes while controls move.') }
        $eh = @($form.Controls.Find('FfWpfMainElementHost', $false)) | Select-Object -First 1
        if (-not $eh -or $form.Controls.GetChildIndex($eh) -ne 0) { throw 'WPF surface is not the top control after the mount.' }
        $state = $form.Tag.State
        if ($null -ne $state -and $state.PSObject.Properties['UiRevealedMs'] -and $null -eq $state.UiRevealedMs) { throw 'Reveal time not recorded.' }
    } finally { $form.Close(); $form.Dispose() }

    # 2. No surface mounts (compact width below 680 px): the legacy controls are the UI, so the cover
    #    must go after the mount attempt instead of hiding the window for good.
    $t = New-FfCoverTestForm 600 500
    $form = $t.Form
    try {
        $form.Show()
        $until = [DateTime]::UtcNow.AddSeconds(2)
        do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 } while ((Get-FfCover $form) -and [DateTime]::UtcNow -lt $until)
        if (Get-FfCover $form) { throw 'Startup cover stays over the legacy controls when no surface mounts.' }
        if ($form.Tag.WpfMainHost) { throw 'A surface mounted below 680 px; the fallback case was not exercised.' }
    } finally { $form.Close(); $form.Dispose() }

    'PASS: the legacy layout is covered until the WPF surface mounts; the cover follows resizes, the form turns light before controls move, and the cover goes when nothing mounts.'
} finally {
    $env:LOCALAPPDATA = $prev
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
