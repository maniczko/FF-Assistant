# D5 — v0.7: Worker heartbeat, correlation, recovery (offline candidate)

**Status:** API and UI source integration tested on Linux; Windows UIA/PowerShell 5.1 **not yet executed**, Fireflies Realtime beta **not yet authenticated**. All test instructions below are for a later authorized Windows smoke test.

## Changes (no real meeting data required)

1. Worker emits only `session.heartbeat {count, sessionStatus}` every 5 seconds; no transcript, token, speaker, audio, prompt or full meeting ID. Heartbeats are **process-liveness metadata**, never evidence of successful Fireflies authorization or availability of context.
2. The **WinForms host** updates a monotonic heartbeat counter and terminates the worker after >16 seconds without a new heartbeat while connected. Timeout fails closed: invalidates hint, clears popup and unregisters Ctrl+Alt+7. It does **not** automatically reconnect to paid APIs.
3. Accepted hints now carry `jobId` on `hint.started`, `hint.ready`, and any `hint.error` generated after acceptance. The UI displays a hint only if `jobId` matches the active request **and** the user has not clicked Cancel.
4. Cancel invalidates any in-flight output before the worker confirms cancellation. Busy/cooldown replies cannot terminate a different active job.
5. The preflight runs automatically when starting the derived TEST Windows host. If Node, PowerShell parsing or the required files are unavailable, the host is not launched.
6. The Windows PowerShell smoke test now requires `hint.started` before `hint.ready` and checks the same job ID, fixing a mismatch against v0.6 behavior.

## Test later on Windows (synthetic only)

- Run `RUN-WINDOWS-PREFLIGHT.cmd`; stop if `ready=false`.
- Run `RUN-OFFLINE-TESTS.cmd`; save console output and note exact local commit SHA.
- Run `RUN-WINDOWS-LIVE-DEMO.cmd`; click **Demo Start**, then **Podpowiedz**. Verify the popup displays a short test hint, and that it doesn't steal focus from Notepad.
- During an active demo, press `Ctrl+Alt+7` rapidly 20 times; verify only one accepted request, remaining invocations produce busy/cooldown and the window stays responsive.
- Press **Anuluj** during an actual pending response (use a deliberately delayed synthetic generator in QA only); verify no late response appears/can be copied. This scenario must be tested beyond the existing unit tests.
- Kill the Node worker from Task Manager; verify the UI clears the old hint, unregisters the hotkey and lets the operator explicitly restart.
- In a separate QA fixture with a silent but *still running* worker, verify the >16-second liveness watchdog fails closed. Do not interpret this as a Fireflies timeout.
- Stop/Start 10 times; confirm no orphan processes, duplicate shortcut handlers, lost focus, or credentials in logs.
- `RUN-WINDOWS-LIVE-OPTIN.cmd` may be used only in an authorized nonsensitive Fireflies test meeting, with independent privacy approval and a deliberately managed API key. Do **not** test live against customer conversations by default.

## Gates not closed

- Windows GUI and Win32 behavior, Logitech Options+, actual Socket.IO `auth.success` and 30+ broadcasts, OpenAI live latency and API costs; no GitHub Actions runs or remote PR.
- Baseline remains the last recovered test installer candidate, **not** the confirmed installed version.
- Avoid merging into main or publishing an installer until these are verified. Existing v4 source and v0.2 Live source must remain unchanged.
