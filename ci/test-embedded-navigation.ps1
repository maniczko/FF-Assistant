#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName PresentationFramework
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\EmbeddedNavigation.ps1')
$container = New-Object Windows.Controls.ContentControl
$hostNav = New-FfEmbeddedNavigationHost -Container $container
$first = New-Object Windows.Controls.TextBox
$second = New-Object Windows.Controls.TextBox
$guard = [pscustomobject]@{ Allow = $false }
& $hostNav.Register 'first' $first ({ $guard.Allow }.GetNewClosure())
& $hostNav.Register 'second' $second $null
if (-not (& $hostNav.Navigate 'first')) { throw 'First navigation failed.' }
$first.Text = 'unsaved draft'
if (& $hostNav.Navigate 'second') { throw 'Navigation ignored cancelled leave.' }
if ($container.Content -ne $first -or $hostNav.State.Current -ne 'first') { throw 'Cancelled navigation changed page.' }
$guard.Allow = $true
if (-not (& $hostNav.Navigate 'second')) { throw 'Second navigation failed.' }
if (-not (& $hostNav.Navigate 'first')) { throw 'Return navigation failed.' }
if ($first.Text -cne 'unsaved draft') { throw 'Draft was lost.' }
try { & $hostNav.Navigate 'missing'; throw 'Unknown view accepted.' } catch { if ($_.Exception.Message -eq 'Unknown view accepted.') { throw } }
Write-Output 'PASS: embedded navigation preserves views and respects cancelled navigation.'
