#requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'STA required.' }
Add-Type -AssemblyName PresentationFramework
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'apps\desktop-windows-test\ConversationState.ps1')
$prev = [pscustomobject]@{MeetingId='meeting-a';Transcript='previous sentence.'}
$hidden = Get-FirefliesDeltaReview -CurrentText 'private current' -MeetingId 'meeting-a' -PreviousState $prev
if ($hidden.Status -cne 'SOURCE_UNVERIFIED' -or $hidden.ProcessedText -or $hidden.CandidateText -or $hidden.SendAllowed) { throw 'Unverified source leaked text.' }
$changedMeeting = Get-FirefliesDeltaReview -CurrentText 'other meeting' -MeetingId 'meeting-b' -PreviousState $prev -SourceVerified $true
if ($changedMeeting.Status -cne 'MEETING_CHANGED' -or $changedMeeting.ProcessedText -or $changedMeeting.CandidateText) { throw 'Cross-meeting text exposed.' }
$review = Get-FirefliesDeltaReview -CurrentText "previous sentence.`nnew sentence." -MeetingId 'meeting-a' -PreviousState $prev -SourceVerified $true
if ($review.Status -cne 'NEW_REQUIRES_REVIEW' -or $review.ProcessedText -cne 'previous sentence.' -or $review.CandidateText.Trim() -cne 'new sentence.' -or $review.SendAllowed) { throw 'Incorrect new text review.' }
$corrected = Get-FirefliesDeltaReview -CurrentText 'changed earlier sentence.' -MeetingId 'meeting-a' -PreviousState $prev -SourceVerified $true
if ($corrected.Status -cne 'PRIOR_CHANGED' -or $corrected.SendAllowed -or $corrected.CandidateText -cne 'changed earlier sentence.') { throw 'Correction did not require review.' }
$uncertainPrev = [pscustomobject]@{MeetingId='meeting-a';Transcript='word'}
$uncertain = Get-FirefliesDeltaReview -CurrentText 'words' -MeetingId 'meeting-a' -PreviousState $uncertainPrev -SourceVerified $true
if ($uncertain.Status -cne 'UNCERTAIN_BOUNDARY' -or $uncertain.SendAllowed) { throw 'Unsafe word boundary.' }
$large = Get-FirefliesDeltaReview -CurrentText ('x' * 12001) -MeetingId 'meeting-a' -PreviousState $prev -SourceVerified $true
if ($large.Status -cne 'TOO_LARGE' -or $large.ProcessedText -or $large.CandidateText) { throw 'Oversized input shown.' }
if ($prev.Transcript -cne 'previous sentence.') { throw 'Previous state was modified.' }
$win = New-FirefliesDeltaReviewWindow -Review $review
if (-not $win.Tag.Processed.IsReadOnly -or -not $win.Tag.Candidate.IsReadOnly -or $win.Tag.Candidate.Text -cne $review.CandidateText) { throw 'Unsafe review window.' }
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(100)
$timer.Add_Tick({ $timer.Stop(); $win.Tag.CloseButton.RaiseEvent([System.Windows.RoutedEventArgs]::new([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)) })
$timer.Start(); [void]$win.ShowDialog()
Write-Output 'PASS: delta review privacy, correction and read-only window.'
