#requires -version 5.1
# Experimental test only. No API calls, no transcript output and no panel changes.
# 0 means the clipboard changed and contains text, not that provenance is proven.
# 1 means the preconditions or clipboard check failed; 2 means the copy action
# may have occurred, but verification failed. Do not use for production.
$ErrorActionPreference = 'Stop'
$invoked = $false
try {
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA' }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type @'
using System.Runtime.InteropServices;
public static class FFGTestClipboard {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
}
'@
    $ae = [System.Windows.Automation.AutomationElement]
    $scope = [System.Windows.Automation.TreeScope]
    $windowCondition = New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty, 'Fireflies.ai')
    $windows = $ae::RootElement.FindAll($scope::Children, $windowCondition)
    $candidates = @()
    foreach ($window in $windows) {
        $proc = Get-Process -Id $window.Current.ProcessId -ErrorAction Stop
        if ($proc.ProcessName -ine 'Fireflies' -or $window.Current.IsOffscreen) { continue }
        $docsCondition = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
        $docs = $window.FindAll($scope::Descendants, $docsCondition)
        foreach ($doc in $docs) {
            $stopCondition = New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty, 'Stop recording')
            $copyCondition = New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty, 'Copy transcript')
            $stops = @(); foreach ($item in $doc.FindAll($scope::Descendants, $stopCondition)) { if ($item.Current.IsEnabled -and !$item.Current.IsOffscreen) { $stops += $item } }
            $copies = @(); foreach ($item in $doc.FindAll($scope::Descendants, $copyCondition)) { if ($item.Current.IsEnabled -and !$item.Current.IsOffscreen) { $copies += $item } }
            if ($stops.Count -eq 1 -and $copies.Count -eq 1) { $candidates += $copies[0] }
        }
    }
    if ($candidates.Count -ne 1) { throw 'PRECONDITIONS' }
    $pattern = $null
    if (!$candidates[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { throw 'INVOKE' }
    $before = [FFGTestClipboard]::GetClipboardSequenceNumber()
    $invoked = $true
    $pattern.Invoke()
    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do { Start-Sleep -Milliseconds 100; $after = [FFGTestClipboard]::GetClipboardSequenceNumber() } while ($before -eq $after -and [DateTime]::UtcNow -lt $deadline)
    if ($before -eq $after -or ![Windows.Forms.Clipboard]::ContainsText() -or [string]::IsNullOrWhiteSpace([Windows.Forms.Clipboard]::GetText())) { throw 'CLIPBOARD' }
    Write-Output 'SKOPIOWANO_DO_WERYFIKACJI'
    exit 0
} catch {
    if ($invoked) { Write-Output 'KOPIOWANIE_NIEPOTWIERDZONE'; exit 2 }
    Write-Output 'NIE_SPELNONO_WARUNKOW'; exit 1
}
