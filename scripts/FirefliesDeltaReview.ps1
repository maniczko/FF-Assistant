#requires -Version 5.1
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'apps\desktop-windows-test\ConversationState.ps1')
Set-Item -Path 'Function:\global:Get-FirefliesDelta' -Value ${function:Get-FirefliesDelta}

# Called only after the UI has accepted a successful, current hint.ready.
# No transcript is sent in the acknowledgement: the worker confirms only that
# the already approved local preview exactly matched the processed context.
function global:Resolve-FfApprovedDeltaState {
    param([AllowNull()][object]$Pending, [AllowNull()][object]$Hint)
    if ($null -eq $Pending -or $null -eq $Hint -or [string]$Hint.type -cne 'hint.ready' -or $Hint.approvedContextMatches -isnot [bool] -or $Hint.approvedContextMatches -ne $true) { return $null }
    if ([string]::IsNullOrWhiteSpace([string]$Pending.OperationId) -or [string]$Pending.OperationId -cne [string]$Hint.operationId) { return $null }
    if ($null -eq $Hint.meeting -or [string]$Hint.meeting.stability -cne 'confirmed_cloud_id' -or [string]$Hint.meeting.id -cnotmatch '^ff-[A-Za-z0-9_-]{8,64}$') { return $null }
    $text = [string]$Pending.Text
    if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 12000 -or $text.Contains([char]0)) { return $null }
    return [pscustomobject]@{ MeetingId = [string]$Hint.meeting.id; Transcript = $text }
}

# Review only. A matching, independently verified meeting identity is required
# before any earlier text is displayed. This function never advances state or sends data.
function global:Get-FirefliesDeltaReview {
    param(
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$CurrentText,
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$MeetingId,
        [AllowNull()][object]$PreviousState,
        [bool]$SourceVerified = $false
    )
    $result = [ordered]@{ Status='SOURCE_UNVERIFIED'; ProcessedText=''; CandidateText=''; Message='Nie potwierdzono źródła spotkania.'; SendAllowed=$false }
    if (-not $SourceVerified) { return [pscustomobject]$result }
    if ($CurrentText.Contains([char]0) -or ($null -ne $PreviousState -and ([string]$PreviousState.Transcript).Contains([char]0))) {
        $result.Status='INVALID_TEXT'; $result.Message='Tekst zawiera niedozwolony znak.'; return [pscustomobject]$result
    }
    if ($CurrentText.Length -gt 12000 -or ($null -ne $PreviousState -and ([string]$PreviousState.Transcript).Length -gt 12000)) {
        $result.Status='TOO_LARGE'; $result.Message='Fragment jest zbyt długi do bezpiecznego porównania.'; return [pscustomobject]$result
    }
    $delta = Get-FirefliesDelta -CurrentText $CurrentText -MeetingId $MeetingId -PreviousState $PreviousState
    $result.Status = $delta.Status
    switch ($delta.Status) {
        'FIRST_REQUIRES_REVIEW' { $result.CandidateText = $CurrentText; $result.Message='Pierwszy fragment wymaga sprawdzenia.' }
        'NEW_REQUIRES_REVIEW' { $result.ProcessedText = [string]$PreviousState.Transcript; $result.CandidateText = [string]$delta.Text; $result.Message='Nowy fragment wymaga sprawdzenia.' }
        'NO_NEW_TEXT' { $result.ProcessedText = [string]$PreviousState.Transcript; $result.Message='Nie ma nowego fragmentu.' }
        'PRIOR_CHANGED' { $result.ProcessedText = [string]$PreviousState.Transcript; $result.CandidateText = $CurrentText; $result.Message='Wcześniejszy tekst zmienił się. Porównaj całość ręcznie.' }
        'UNCERTAIN_BOUNDARY' { $result.ProcessedText = [string]$PreviousState.Transcript; $result.CandidateText = $CurrentText; $result.Message='Granica zmiany jest niepewna. Porównaj całość ręcznie.' }
        'MEETING_CHANGED' { $result.Message='Spotkanie zmieniło się. Poprzedni tekst został ukryty.' }
        'NO_MEETING_ID' { $result.Message='Brak potwierdzonego identyfikatora spotkania.' }
        'EMPTY' { $result.Message='Brak tekstu do porównania.' }
    }
    return [pscustomobject]$result
}

# Read-only display; closing the dialog cannot approve or transmit a fragment.
function global:New-FirefliesDeltaReviewWindow {
    param([Parameter(Mandatory=$true)]$Review)
    $win = New-Object System.Windows.Window
    $win.Title='Porównanie fragmentów'; $win.Width=900; $win.Height=600; $win.MinWidth=500; $win.MinHeight=360
    $win.WindowStartupLocation='CenterScreen'
    $dock=New-Object System.Windows.Controls.DockPanel
    $message=New-Object System.Windows.Controls.TextBlock
    $message.Text=[string]$Review.Message; $message.Margin='12,12,12,8'; $message.TextWrapping='Wrap'
    [System.Windows.Controls.DockPanel]::SetDock($message,'Top'); [void]$dock.Children.Add($message)
    $close=New-Object System.Windows.Controls.Button
    $close.Content='Zamknij'; $close.Margin='12,8,12,12'; $close.MinWidth=100; $close.HorizontalAlignment='Right'
    $close.Add_Click({ $win.Close() }.GetNewClosure())
    [System.Windows.Controls.DockPanel]::SetDock($close,'Bottom'); [void]$dock.Children.Add($close)
    $grid=New-Object System.Windows.Controls.Grid; $grid.Margin='12,0,12,0'
    [void]$grid.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition))
    [void]$grid.ColumnDefinitions.Add((New-Object System.Windows.Controls.ColumnDefinition))
    $headerRow=New-Object System.Windows.Controls.RowDefinition; $headerRow.Height='Auto'
    [void]$grid.RowDefinitions.Add($headerRow); [void]$grid.RowDefinitions.Add((New-Object System.Windows.Controls.RowDefinition))
    $leftLabel=New-Object System.Windows.Controls.TextBlock; $leftLabel.Text='Wcześniej przetworzono'; $leftLabel.Margin='4'
    $rightLabel=New-Object System.Windows.Controls.TextBlock; $rightLabel.Text='Do porównania'; $rightLabel.Margin='4'
    [System.Windows.Controls.Grid]::SetColumn($rightLabel,1)
    [void]$grid.Children.Add($leftLabel); [void]$grid.Children.Add($rightLabel)
    $left=New-Object System.Windows.Controls.TextBox; $right=New-Object System.Windows.Controls.TextBox
    foreach ($box in @($left,$right)) { $box.IsReadOnly=$true; $box.AcceptsReturn=$true; $box.TextWrapping='Wrap'; $box.VerticalScrollBarVisibility='Auto'; $box.Margin='4' }
    $left.Text=[string]$Review.ProcessedText; $right.Text=[string]$Review.CandidateText
    [System.Windows.Controls.Grid]::SetColumn($right,1)
    [System.Windows.Controls.Grid]::SetRow($left,1); [System.Windows.Controls.Grid]::SetRow($right,1)
    [void]$grid.Children.Add($left); [void]$grid.Children.Add($right)
    [void]$dock.Children.Add($grid); $win.Content=$dock
    $win.Tag=[pscustomobject]@{ Processed=$left; Candidate=$right; CloseButton=$close }
    return $win
}
