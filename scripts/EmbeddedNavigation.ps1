#requires -Version 5.1
# In-process page host; views remain alive while hidden so unsaved edits are not lost.
function global:New-FfEmbeddedNavigationHost {
    param([Parameter(Mandatory=$true)][Windows.Controls.ContentControl]$Container)
    $state = [pscustomobject]@{ Current = ''; Views = @{}; Hooks = @{} }
    $register = {
        param([string]$Id, [Windows.FrameworkElement]$View, [scriptblock]$BeforeLeave)
        if ([string]::IsNullOrWhiteSpace($Id) -or $null -eq $View) { throw 'A view id and element are required.' }
        if ($state.Views.ContainsKey($Id)) { throw 'Duplicate view id.' }
        if ($null -ne $View.Parent) { throw 'The view already has a parent.' }
        $state.Views[$Id] = $View
        $state.Hooks[$Id] = $BeforeLeave
    }.GetNewClosure()
    $navigate = {
        param([string]$Id)
        if (-not $state.Views.ContainsKey($Id)) { throw 'Unknown view id.' }
        if ($state.Current -eq $Id) { return $true }
        if ($state.Current -and $state.Hooks[$state.Current]) {
            if (-not (& $state.Hooks[$state.Current])) { return $false }
        }
        $Container.Content = $null
        $Container.Content = $state.Views[$Id]
        $state.Current = $Id
        return $true
    }.GetNewClosure()
    return [pscustomobject]@{ State = $state; Register = $register; Navigate = $navigate }
}
