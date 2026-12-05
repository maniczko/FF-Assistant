#requires -version 5.1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Commands.ps1')
. (Join-Path $PSScriptRoot 'ConversationState.ps1')
function Expect($label,$actual,$expected) { if ($actual -cne $expected) { throw "FAIL $label" }; Write-Output "PASS $label" }
function MustThrow($label,[scriptblock]$action) { $threw=$false; try { & $action } catch { $threw=$true }; if (!$threw) { throw "FAIL $label" }; Write-Output "PASS $label" }
$state=[pscustomobject]@{MeetingId='meeting-one';Transcript='Ala ma kota.'}
Expect 'missing meeting id' (Get-FirefliesDelta -CurrentText 'Ala ma kota.' -MeetingId '' -PreviousState $null).Status 'NO_MEETING_ID'
Expect 'empty transcript' (Get-FirefliesDelta -CurrentText '' -MeetingId 'meeting-one' -PreviousState $null).Status 'EMPTY'
Expect 'first requires review' (Get-FirefliesDelta -CurrentText 'Ala ma kota.' -MeetingId 'meeting-one' -PreviousState $null).Status 'FIRST_REQUIRES_REVIEW'
Expect 'same prefix different meeting blocked' (Get-FirefliesDelta -CurrentText 'Ala ma kota. Inne.' -MeetingId 'meeting-two' -PreviousState $state).Status 'MEETING_CHANGED'
Expect 'new fragment requires review' (Get-FirefliesDelta -CurrentText 'Ala ma kota. Nowe.' -MeetingId 'meeting-one' -PreviousState $state).Text ' Nowe.'
Expect 'no new text' (Get-FirefliesDelta -CurrentText 'Ala ma kota.' -MeetingId 'meeting-one' -PreviousState $state).Status 'NO_NEW_TEXT'
Expect 'earlier revision blocked' (Get-FirefliesDelta -CurrentText 'Ala miała kota. Nowe.' -MeetingId 'meeting-one' -PreviousState $state).Status 'PRIOR_CHANGED'
$partial=[pscustomobject]@{MeetingId='meeting-one';Transcript='Ala ma kot'}
Expect 'partial word blocked' (Get-FirefliesDelta -CurrentText 'Ala ma kota' -MeetingId 'meeting-one' -PreviousState $partial).Status 'UNCERTAIN_BOUNDARY'
$dir=Join-Path ([IO.Path]::GetTempPath()) ('ffg-tests-'+[guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($dir)
    $path=Join-Path $dir 'commands.json'
    $commands=@(Get-DefaultFirefliesCommands)
    Save-FirefliesCommands -Path $path -Commands $commands
    $read=@(Read-FirefliesCommands -Path $path)
    Expect 'unicode round trip' $read[1].Prompt $commands[1].Prompt
    $read[0].Name='Zmienione polecenie'
    Save-FirefliesCommands -Path $path -Commands $read
    Expect 'atomic update' (@(Read-FirefliesCommands -Path $path)[0].Name) 'Zmienione polecenie'
    Expect 'backup preserved' (@(Get-ChildItem -LiteralPath $dir -Filter '*.bak').Count) 1
    $read[0].Shortcut='Ctrl+Alt+F12';$read[1].Shortcut='Ctrl+Alt+F12'
    MustThrow 'duplicate shortcuts rejected' { Assert-FirefliesCommands $read }
    $read[1].Shortcut='Ctrl+Win+Q'
    MustThrow 'invalid shortcut rejected' { Assert-FirefliesCommands $read }
    $read[1].Shortcut='';$read[1].Id=$read[0].Id
    MustThrow 'duplicate ids rejected' { Assert-FirefliesCommands $read }
    $read[1].Id='fr';$read[1].Prompt=' '
    MustThrow 'empty prompt rejected' { Assert-FirefliesCommands $read }
    [IO.File]::WriteAllText($path,'{not json}',(New-Object Text.UTF8Encoding($true)))
    MustThrow 'malformed configuration rejected' { Read-FirefliesCommands $path }
} finally {
    if ([IO.Directory]::Exists($dir)) {
        foreach ($file in [IO.Directory]::GetFiles($dir)) { [IO.File]::Delete($file) }
        [IO.Directory]::Delete($dir,$false)
    }
}
