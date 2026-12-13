#requires -Version 5.1
function global:New-FfEmbeddedCommandEditor {
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        [Parameter(Mandatory=$true)][string]$ConfigPath,
        [Parameter(Mandatory=$true)][scriptblock]$AskOnLeave,
        $OwnerForm = $null,
        [scriptblock]$OnSaved,
        [scriptblock]$OnError
    )
    $scriptPath = Join-Path $Root 'apps\desktop-windows-test\Edytor-polecen.ps1'
    $editor = & $scriptPath -ConfigPath $ConfigPath -PassThru -Embedded -OwnerForm $OwnerForm -OnSaved $OnSaved
    $view = $editor.Window.Content
    if ($null -eq $view) { throw 'Editor content unavailable.' }
    $editor.Window.Content = $null
    $view.Resources.MergedDictionaries.Add($editor.Window.Resources)
    $canLeave = {
        if (-not $editor.EditorState.Dirty) { return $true }
        $decision = & $AskOnLeave
        if ($decision -eq 'Cancel') { return $false }
        if ($decision -eq 'Save') {
            try { & $editor.PersistAll; return (-not $editor.EditorState.Dirty) }
            catch { if ($OnError) { & $OnError ([string]$_.Exception.Message) }; return $false }
        }
        if ($decision -eq 'Discard') {
            $editor.DiscardBtn.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
            return (-not $editor.EditorState.Dirty)
        }
        return $false
    }.GetNewClosure()
    return [pscustomobject]@{ View = $view; Editor = $editor; CanLeave = $canLeave }
}
