#requires -Version 5.1
# Internal JSONL pipe. The parent process reads this stream in memory.
$ErrorActionPreference = 'Stop'
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    . (Join-Path $PSScriptRoot '../apps/desktop-windows-test/Get-FirefliesTranscript.ps1')
    while ($null -ne ($request = [Console]::ReadLine())) {
        if ($request -ne 'capture') { break }
        $result = Get-FirefliesTranscript
        [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 6))
        $result = $null
    }
} catch {
    [Console]::WriteLine('{"ok":false,"code":"capture_unavailable"}')
    exit 1
}
