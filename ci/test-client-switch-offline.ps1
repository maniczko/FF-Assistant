# Offline contract: exercise only the four message branches using in-memory controls.
$ErrorActionPreference = 'Stop'
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot '../apps/desktop-windows-test/LiveManualUi.ps1'),[ref]$null,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
$state=@{
    LastNotionStatus=[pscustomobject]@{pinnedClient='Alpha'}
    LastBriefOpId='old'; LastWeeklyOpId='old'; LastProductivityOpId='old'
    LastProductivityData='Alpha'; LastProductivityWeekly='Alpha'
    KnowledgeForm=[pscustomobject]@{
        IsDisposed=$false
        UpdateResults={param($data) $mock.results=$data}
        UpdateBrief={param($data) $mock.results=$data}
    }
}
$mock=@{results='Alpha'; dismissed=$false}
$dismissNotice={ $mock.dismissed=$true }
$header=@{Text='Brief Alpha'}
$resultLabel=@{Text='private'}
$sourceLabel=@{Text='Notion'}
$full=@{Enabled=$true}
$Status=@{Text=''}
$branches=@{}
$ast.FindAll({param($n) $n -is [System.Management.Automation.Language.IfStatementAst]},$true) |
    ForEach-Object {$_.Clauses} | ForEach-Object {
        $condition=$_.Item1.Extent.Text
        $name=switch -Regex ($condition) {
            'LastNotionStatus.*pinnedClient.*-cne' {'switch'}
            'LastBriefOpId -and' {'notion.brief'}
            "msg.type -eq 'productivity.(ready|weekly)'" {'productivity.'+$Matches[1]}
        }
        if ($name) { $branches[$name]=[scriptblock]::Create('if ('+$condition+') '+$_.Item2.Extent.Text) }
    }
if ($branches.Count -ne 4) {throw 'Expected four guards'}
$msg=[pscustomobject]@{pinnedClient='Alpha'}
& $branches['switch']
if ($mock.dismissed -or !$state.LastProductivityData) { throw 'Same client lost data' }
$msg.pinnedClient='Beta'
& $branches['switch']
if (!$mock.dismissed -or $mock.results -or $full.Enabled -or $resultLabel.Text) {throw 'Brief survived switch'}
$keys=@{'notion.brief'='LastBriefOpId';'productivity.ready'='LastProductivityOpId';'productivity.weekly'='LastWeeklyOpId'}
foreach ($event in $keys.Keys) {
    $msg=[pscustomobject]@{type=$event;operationId='old'}
    & $branches[$event]
}
if ($mock.results -or $state.LastProductivityData -or $state.LastProductivityWeekly) {throw 'Late response leaked'}
foreach ($event in $keys.Keys) {
    $state[$keys[$event]]='current'
    $msg=[pscustomobject]@{type=$event;operationId='current'}
    & $branches[$event]
    if ($state[$keys[$event]]) {throw 'Current response ignored'}
}
if (!$mock.results -or !$state.LastProductivityData -or !$state.LastProductivityWeekly) {throw 'Current result missing'}
'PASS: same client, switch, three stale and three current responses (mock controls)'
