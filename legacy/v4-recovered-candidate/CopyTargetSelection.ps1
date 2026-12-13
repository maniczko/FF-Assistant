#requires -version 5.1
# Fail closed: the pill's enabled generic Copy button alone does not prove
# that Transcript, rather than Notes, is shown. Search is an additional cue.
function Test-FirefliesControlUsable {
    param([string]$View,[bool]$Enabled,[bool]$Offscreen)
    # Fireflies reports hidden pill controls as offscreen while their UIA
    # patterns remain callable. Full-window controls must still be onscreen.
    return ($Enabled -and ($View -eq 'pill' -or !$Offscreen))
}
function Select-FirefliesCopyTarget {
    param([object[]]$Candidates)
    $valid=@($Candidates | Where-Object {
        $_.ProcessName -ieq 'Fireflies' -and $_.Visible -and
        $_.StopCount -eq 1 -and $_.CopyCount -eq 1 -and
        (($_.View -eq 'full' -and $_.TranscriptCount -eq 1) -or
         ($_.View -eq 'pill' -and $_.TranscriptCount -eq 1 -and $_.SearchCount -eq 1))
    })
    if ($valid.Count -ne 1) { return $null }
    return $valid[0]
}
function Select-FirefliesExpandablePill {
    param([object[]]$Candidates)
    $active=@($Candidates | Where-Object {$_.ProcessName -ieq 'Fireflies' -and $_.Visible -and $_.StopCount -eq 1})
    if($active.Count -ne 1 -or $active[0].View -ne 'pill'){return $null}
    return $active[0]
}
