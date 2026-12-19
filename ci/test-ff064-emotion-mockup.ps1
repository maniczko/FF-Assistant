#requires -version 5.1
param()
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'Run test-ff064-emotion-mockup.ps1 with powershell.exe -STA'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$mockupPath = Join-Path $repoRoot 'docs\design\ff-assistant-premium.html'
if (-not (Test-Path $mockupPath)) { throw 'Missing ff-assistant-premium.html' }
$html = [IO.File]::ReadAllText($mockupPath, [Text.Encoding]::UTF8)

foreach ($needle in @(
    'id="v7"',
    'label for="v7"',
    'class="scr scr-v7"',
    'FF-064',
    'Niewystarczające dane',
    'Wymaga zgody opt-in',
    'Odrzucono wynik modelu',
    'Zasada interpretacji bez diagnoz'
)) {
    if ($html.IndexOf($needle, [StringComparison]::Ordinal) -lt 0) {
        throw "Mockup missing FF-064 element: $needle"
    }
}

. (Join-Path $repoRoot 'apps\desktop-windows-test\WpfNotification.ps1')
$emoLow = New-FfWpfEmotionWindow -Tone @('niejednoznaczny') -Uncertainty 'wysoka' -InsufficientEvidence $true -Evidence @() -Rewrite 'Nieprawidlowa redakcja przy braku danych'
try {
    & $emoLow.Show
    if ($emoLow.Controls.UncertaintyAlert.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'Insufficient-evidence alert collapsed.'
    }
    if ($emoLow.Controls.UncertaintyAlertText.Text -notlike 'Niewystarczaj*') {
        throw "Unexpected insufficient-evidence text: $($emoLow.Controls.UncertaintyAlertText.Text)"
    }
    if ($emoLow.Controls.RewriteBox.Text -cne '' -or -not $emoLow.Controls.RewriteBox.IsReadOnly) {
        throw 'Insufficient-evidence panel must fail-closed and clear/lock RewriteBox even if model supplied text.'
    }
    if ($emoLow.Controls.CopyRewriteBtn.IsEnabled) {
        throw 'Insufficient-evidence rewrite copy button must stay disabled.'
    }
} finally {
    & $emoLow.Close
}

$emoHigh = New-FfWpfEmotionWindow -Tone @('stanowczy') -Uncertainty 'wysoka' -InsufficientEvidence $false -Evidence @(@{ quote = 'Potrzebujemy decyzji dzis.'; observation = 'Bezposrednie.' }) -Rewrite 'Zabezpieczmy decyzje dzis.'
try {
    & $emoHigh.Show
    if ($emoHigh.Controls.UncertaintyAlert.Visibility -ne [System.Windows.Visibility]::Visible) {
        throw 'High-uncertainty alert should be visible.'
    }
    if ($emoHigh.Controls.UncertaintyAlertText.Text -notlike 'Wysoka niepewno*') {
        throw "Unexpected high-uncertainty text: $($emoHigh.Controls.UncertaintyAlertText.Text)"
    }
} finally {
    & $emoHigh.Close
}

Write-Output 'PASS: FF-064 Emotion mockup (scr-v7 + stany) and WPF insufficient-data state verified.'