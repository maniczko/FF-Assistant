#requires -Version 5.1
# Select only a uniquely identified full-window recording with Transcript selected.
function Select-FFFullTarget {
 param([object[]]$Candidates)
 $active=@($Candidates | Where-Object {$_.StopCount -gt 0})
 if ($active.Count -ne 1 -or $active[0].StopCount -ne 1) { return $null }
 $c=$active[0]
 if ($c.CopyCount -ne 1 -or $c.TranscriptCount -ne 1 -or !$c.TranscriptSelected) { return $null }
 return $c
}
