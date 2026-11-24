# FF-102 / FF-108 / FF-141 — Live Manual UI v0.5

**State:** source implementation, offline-tested contract. **Not verified on Windows.**

## What changed

The *derived* `apps/desktop-windows-test/FirefliesGPT.ps1` now starts a persistent Node worker through `LiveManualUi.ps1`. The old historical scripts in `legacy/v4-recovered-candidate` and the imported Live v0.2 module remain byte-for-byte unchanged. The previous `LiveMockUi.ps1` is retained as an unused historical test fixture.

User interaction:

1. Launch the separate **test** app: `RUN-WINDOWS-LIVE-DEMO.cmd` (default synthetic mode).
2. Click `Demo Start`; one process `integration/live-manual.mjs --demo` starts.
3. Choose a command and click `Podpowiedz`, or press **Ctrl+Alt+7** anywhere while the session is connected. In Logitech Options+, the same shortcut can be assigned to a button; this is **not** configured automatically.
4. Receive one short sentence in a no-activate floating window. Click `Kopiuj` to put the answer into the clipboard; the source transcript/clipboard is never captured or changed by hint generation.
5. Click `Stop` to end the session, clear in-memory GUI answer, hide the widget and unregister the hotkey. On process exit the worker is terminated.

## Explicit LIVE opt-in

A separate `RUN-WINDOWS-LIVE-OPTIN.cmd` launches the **test** host with `-AllowLive`. Before it can connect, its process environment needs `FIREFLIES_API_KEY`, `FIREFLIES_TRANSCRIPT_ID` and `OPENAI_API_KEY`; a fresh **Yes/No confirmation** is required before every session.

- A connection may receive transient transcription from the **one selected authorized meeting** after Start; **nothing** from that buffer goes to OpenAI until a manual hint is requested.
- OpenAI request calls use `store:false` and no tools; user must verify allowed enterprise/meeting data and Fireflies beta access first.
- `-AllowLive` is not in the default demo launcher, and there is no timer-triggered automatic hint or TTS.
- `socket.io-client` is a declared dependency of the imported Live module. Real Live mode requires `npm --prefix modules/live-copilot install` where permitted; demo mode uses only Node core.
- No audio, microphone, autostart, installation or automatic updating is performed.

## Protocol and error handling

`Start` → `session.status connected` enables `Podpowiedz` and registers native `RegisterHotKey` (Ctrl+Alt+7). Existing collisions do not break the button. The UI polls asynchronous JSONL lines via `ReadLineAsync()`, with **max 8 events per 100-ms tick**. It accepts only bounded fields, the expected `origin`, a non-stale response and nonempty source IDs.

`reconnecting` disables hint and temporarily unregisters the hotkey. `degraded` requires explicit stop/restart (no silent acceptance of a possible transcript gap). `stopped`/`error` or unexpected protocol content ends the session and clears the widget. No raw transcript or API key is put into UI status or local logs.

The worker allows at most one in-flight generation, an 8-second cooldown, a limit of 20 attempts and a 60-second bounded context. The stop command aborts the request, with a **2-second safety kill** from the GUI if the child does not exit.

## Verified automatically in this environment

- Imported Live module: 41 unit tests; context/epoch/reconnect/validation.
- Integration: CLI demo protocol plus static WinForms wiring, hotkey cleanup, startup permission gates and bounded JSON contract.
- Legacy v4 and imported Live v0.2 hashes unchanged.
- Node.js version and exact test counts are in the archived test output.

## Deferred tests on Windows / blockers

- [ ] Windows PowerShell 5.1 parser and actual WinForms startup; confirm `Add-Type` Win32 C# helper compiles on Windows.
- [ ] Test global Ctrl+Alt+7 from Notepad/Teams and the physical Logitech button; test collision with existing shortcuts and `Stop` unregistering.
- [ ] Test focus stays in the original app when hint popup appears; manually copy text after click.
- [ ] Verify 3 commands, busy/cooldown, second meeting, reconnect, no stale text and 20 rapid key presses.
- [ ] Confirm executable Node dependency and real Fireflies API `auth.success` + 30 events, if available.
- [ ] Validate one real OpenAI request only with non-sensitive meeting data and explicit policy approval.
- [ ] Run GitHub Actions with exact SHA after establishing a dedicated private repository; no automatic merge.

**Gate D3 remains OPEN.** No documentation or offline unit tests should be interpreted as a passed Windows E2E run.
