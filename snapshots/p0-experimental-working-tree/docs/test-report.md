# FF-138–FF-141 — Test report, 2026-11-23

## Results measured in this environment

- Node.js v22.16.0 (Linux container); **41/41** original Live Copilot v0.2 unit tests passed.
- **5/5** new Node→PowerShell JSON contract mock tests passed (the PowerShell side was not executed).
- Legacy source SHA-256 integrity check: **11/11** extracted candidate files unchanged.
- Original Live v0.2 `SHA256SUMS.txt`: checked against all 18 listed files, all hashes passed.
- Deterministic mock CLI prints a single `hint.ready` JSON line, with no original transcript text.
- Literal credential scan of selected extracted legacy files: no OpenAI-style API key or plaintext email found by the limited regex checks; this is **not** a full security review.

## Explicitly not verified

- Windows PowerShell 5.1 parser and WinForms UI: CI script prepared for `windows-latest`, **not run** on Windows yet.
- Current user's actually installed FirefliesGPT-v4 files: **not inspected**.
- GitHub CI, PR, repository permissions, branch protection: no dedicated repository selected, thus **not run**.
- Fireflies Realtime beta active session, OpenAI request, real-time latency, Logitech, focus, clipboard, TTS: **not tested**.

## Provenance and scope

- Original embedded source candidates recovered from five previously attached test installers.
- Selected baseline = latest attached `layout-test` installer, not an approved production version.
- Live Copilot module v0.2 imported unchanged from the prior packaged ZIP.
- Cross-language integration is **mock only**: Node emits `hint.ready` and PowerShell reads the JSON. Not wired to the historical app yet.

## Next gate

1. Confirm selected source hash matches the Windows installation; decide canonical private GitHub repo.
2. Publish this workspace to a temporary `import/FF-138-140` branch, preserve `main`, run CI on exact SHA.
3. Run Windows PowerShell 5.1 syntax parser and manual script-level smoke.
4. Implement named-pipe or guarded process bridge after ADR; only then wire the existing widget.
