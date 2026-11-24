Ff Assistant v0.7.1 — Windows PowerShell 5.1 encoding fix

Fix: Four PowerShell .ps1 files with Polish Unicode/curly punctuation were UTF-8 without BOM.
Windows PowerShell 5.1 reads these as ANSI, which can create syntax errors.
Added BOM to those 4 derived/new files. Historical legacy v4 and Live Copilot v0.2 are unchanged.

Diagnostics: Preflight-Windows.ps1 now prints parseErrorDetails (file, line, column, error message)
when it reports parseErrors>0; never disables or bypasses preflight.

Start: FF-Assistant-Install-v0.7.1-WindowsFix.cmd (single file)
Installs side-by-side under LOCALAPPDATA/Programs/FfAssistant-Preview/v0.7.1.
Node.js existing 24.20.0 on user's machine is sufficient. No download should be needed.
No autostart, no real Fireflies/OpenAI, no updates to the previous installation.

If preflight fails, please share the new parseErrorDetails section.
