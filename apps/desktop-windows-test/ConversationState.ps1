#requires -version 5.1
# Conservative, pure comparison. The caller must supply an independently
# verified stable meeting identifier; a transcript prefix is not an identifier.
function Get-FirefliesDelta {
    param(
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$CurrentText,
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$MeetingId,
        [AllowNull()][object]$PreviousState
    )
    if ([string]::IsNullOrWhiteSpace($MeetingId)) { return [pscustomobject]@{Status='NO_MEETING_ID';Text=$null} }
    if ([string]::IsNullOrWhiteSpace($CurrentText)) { return [pscustomobject]@{Status='EMPTY';Text=$null} }
    if ($null -eq $PreviousState) { return [pscustomobject]@{Status='FIRST_REQUIRES_REVIEW';Text=$CurrentText} }
    if ([string]::IsNullOrWhiteSpace([string]$PreviousState.MeetingId) -or $MeetingId -cne [string]$PreviousState.MeetingId) { return [pscustomobject]@{Status='MEETING_CHANGED';Text=$null} }
    $previous = [string]$PreviousState.Transcript
    if ([string]::IsNullOrWhiteSpace($previous) -or !$CurrentText.StartsWith($previous,[StringComparison]::Ordinal)) { return [pscustomobject]@{Status='PRIOR_CHANGED';Text=$null} }
    $delta = $CurrentText.Substring($previous.Length)
    if ([string]::IsNullOrWhiteSpace($delta)) { return [pscustomobject]@{Status='NO_NEW_TEXT';Text=$null} }
    if ($previous -match '[\p{L}\p{N}]$' -and $delta -match '^[\p{L}\p{N}]') { return [pscustomobject]@{Status='UNCERTAIN_BOUNDARY';Text=$null} }
    return [pscustomobject]@{Status='NEW_REQUIRES_REVIEW';Text=$delta}
}
