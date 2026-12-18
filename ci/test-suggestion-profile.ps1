#requires -Version 5.1
# FF-119: per-category suggestion profile - save, restore, the real WPF menu and the worker argument (ASCII-only).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework
$root = Split-Path -Parent $PSScriptRoot
$profilePath = Join-Path ([IO.Path]::GetTempPath()) ('ff-suggestion-profile-' + [guid]::NewGuid().ToString('N') + '.json')
$env:FF_SUGGESTION_PROFILE_FILE = $profilePath
. (Join-Path $root 'apps/desktop-windows-test/LiveManualUi.ps1')
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw ('FF-119 profile: ' + $Message) } }

# 1. Missing and damaged files give the defaults.
$d = Read-FfSuggestionProfile
Assert-True ($d.seconds -eq 60 -and $d.categories.question.level -ceq 'offer' -and $d.categories.english.level -ceq 'off') 'defaults'
[IO.File]::WriteAllText($profilePath, '{"version":1,"categories":{"risk":{"level":"auto","threshold":"paranoid"}},"seconds":45')
$broken = Read-FfSuggestionProfile
Assert-True ($broken.categories.risk.level -ceq 'offer' -and $broken.seconds -eq 60) 'damaged JSON gives the defaults'
[IO.File]::WriteAllText($profilePath, '{"version":1,"seconds":45,"categories":{"risk":{"level":"auto","threshold":"paranoid","detail":"brief"},"bogus":{"level":"auto"}}}')
$partial = Read-FfSuggestionProfile
Assert-True ($partial.categories.risk.level -ceq 'auto' -and $partial.categories.risk.threshold -ceq 'balanced' -and $partial.categories.risk.detail -ceq 'brief') 'invalid fields fall back one by one'
Assert-True ($partial.seconds -eq 60 -and -not $partial.categories.Contains('bogus')) 'unknown categories and seconds dropped'

# 2. Save and restore; the worker reads the same profile from the auto-start argument.
$p = ConvertTo-FfSuggestionProfile $null
$p.seconds = 30
$p.categories.question.level = 'auto'; $p.categories.question.threshold = 'strict'; $p.categories.question.language = 'en'
$p.categories.risk.level = 'off'
Assert-True (Save-FfSuggestionProfile $p) 'save'
$r = Read-FfSuggestionProfile
Assert-True (($r | ConvertTo-Json -Depth 5 -Compress) -ceq ($p | ConvertTo-Json -Depth 5 -Compress)) 'restore equals saved'
$arg = ConvertTo-FfSuggestionProfileArg $r
$moduleUrl = 'file:///' + ((Join-Path $root 'integration/live/suggestion-profile.mjs') -replace '\\', '/')
$js = "import('" + $moduleUrl + "').then(m=>{const p=m.parseProfileArg(process.argv[1]);process.stdout.write(JSON.stringify(p));})"
$fromWorker = (& node -e $js $arg) | ConvertFrom-Json
Assert-True ($null -ne $fromWorker -and $fromWorker.seconds -eq 30 -and $fromWorker.categories.question.level -ceq 'auto' -and $fromWorker.categories.question.threshold -ceq 'strict' -and $fromWorker.categories.question.language -ceq 'en' -and $fromWorker.categories.risk.level -ceq 'off') 'worker parses the UI argument'

# 3. The real menu restores the saved profile and saves a change of one category only.
$form = New-Object Windows.Forms.Form
$form.ClientSize = New-Object Drawing.Size(900, 640)
$status = New-Object Windows.Forms.Label
$preview = New-Object Windows.Forms.TextBox
$form.Controls.AddRange(@($status, $preview))
try {
    $form.Show()
    Register-FfLiveManualUi -Form $form -Status $status -Root $root -DesktopMode Demo -DesktopPreview $preview
    $menu = $form.Tag.WpfMainHost.Root.FindName('BtnSuggestions').ContextMenu
    $items = @($menu.Items | Where-Object { $_ -is [System.Windows.Controls.MenuItem] })
    $question = @($items | Where-Object { [string]$_.Header -like 'Pytania:*' })[0]
    $risk = @($items | Where-Object { [string]$_.Header -like 'Ryzyka:*' })[0]
    $action = @($items | Where-Object { [string]$_.Header -like 'Decyzje*' })[0]
    $period = @($items | Where-Object { [string]$_.Header -like 'Odst*' })[0]
    Assert-True ($null -ne $question -and $null -ne $risk -and $null -ne $action -and $null -ne $period) 'menu items'
    Assert-True ([string]$question.Header -like '*automatycznie' -and $question.IsChecked) 'question restored as automatic'
    Assert-True (-not $risk.IsChecked) 'risk restored as off'
    Assert-True ([string]$period.Header -like '*(30 s)') 'interval restored'
    $checked = { param($cat, $group) @(@($cat.Items)[$group].Items | Where-Object { $_.IsChecked }) }
    Assert-True ((& $checked $question 1).Count -eq 1 -and (& $checked $question 1)[0].Tag.Value -ceq 'strict') 'one threshold option checked'
    $click = [System.Windows.Controls.MenuItem]::ClickEvent
    $offOpt = @(@($action.Items)[0].Items | Where-Object { $_.Tag.Value -ceq 'off' })[0]
    $offOpt.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    $sensitive = @(@($question.Items)[1].Items | Where-Object { $_.Tag.Value -ceq 'sensitive' })[0]
    $sensitive.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    $saved = Read-FfSuggestionProfile
    Assert-True ($saved.categories.action.level -ceq 'off' -and -not $action.IsChecked) 'action switched off and saved'
    Assert-True ($saved.categories.question.threshold -ceq 'sensitive' -and $saved.categories.question.level -ceq 'auto' -and $saved.categories.question.language -ceq 'en') 'question threshold changed, its other fields kept'
    foreach ($c in @('conflict', 'reply', 'language', 'negotiation')) {
        Assert-True (($saved.categories[$c] | ConvertTo-Json -Compress) -ceq ((ConvertTo-FfSuggestionProfile $null).categories[$c] | ConvertTo-Json -Compress)) ('untouched category changed: ' + $c)
    }
    $p60 = @($period.Items | Where-Object { [string]$_.Header -ceq '60 s' })[0]
    $p60.RaiseEvent([System.Windows.RoutedEventArgs]::new($click))
    Assert-True ((Read-FfSuggestionProfile).seconds -eq 60 -and [string]$period.Header -like '*(60 s)') 'interval saved'
    Write-Output 'PASS: FF-119 profile defaults, damaged file, save/restore, menu per category, worker argument.'
} finally {
    $form.Close(); $form.Dispose()
    Remove-Item -LiteralPath $profilePath -Force -ErrorAction SilentlyContinue
}
