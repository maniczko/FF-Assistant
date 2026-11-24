#requires -Version 5.1
# One-shot restore process for an interrupted capture (FF-010 / FF-011). ASCII-only source.
# Reads ONE journal entry (JSON line) from stdin and prints ONE result line:
#   {"ev":"restore","op":"...","panel":"not_needed|restored|user_changed|target_gone|unconfirmed"}
# It undoes only the changes recorded in the journal and only when Fireflies is still in the
# state FF Assistant left it in. A deliberate change by the user is never reverted.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$op = ''
$panel = 'unconfirmed'
try {
    $line = [Console]::ReadLine()
    if ($null -eq $line -or $line.Length -gt 4096) { throw 'invalid' }
    $entry = $line | ConvertFrom-Json
    $op = [string]$entry.op
    if ([string]$entry.cmd -ne 'restore' -or $op -notmatch '^[a-f0-9]{32}$') { throw 'invalid' }
    . (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')
    $panel = Restore-FfState -Target $entry.target -Before $entry.before -Left $entry.expect -TimeoutMs 4000
} catch {
    $panel = 'unconfirmed'
}
[Console]::Out.WriteLine((ConvertTo-Json -InputObject ([ordered]@{ ev = 'restore'; op = $op; panel = $panel }) -Compress))
[Console]::Out.Flush()
