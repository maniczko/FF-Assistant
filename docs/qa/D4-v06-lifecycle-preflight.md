# Ff Assistant v0.6 — lifecycle, cancellation, and preflight

**Artifact status:** test source, not an installed Windows update.

## Target changes

- Worker emits `hint.started` **only after** an operation passes quota,
  cooldown, available-context checks, and is assigned an in-flight job.
  Event contains only `commandId` and incrementing `requestNumber`, not transcript.
- Derived WinForms UI clears its previous answer on accepted work. If a
  second global shortcut returns `busy`, the original job remains cancellable.
- `Anuluj` requests cancellation of just the in-flight hint. `Stop` remains
  responsible for session lifecycle and global hotkey registration.
- On reconnect, degraded status, stopped, error or any other unconnected state,
  old hint text is removed from the widget and disabled as a Copy source.
- New read-only `scripts/Preflight-Windows.ps1` checks Windows, Node 20+,
  Windows PowerShell 5.1, core files, and syntax; optional selected historical
  install comparison is by **file hash** with aggregate output only.

## Offline automated verification

- Previous Live v0.2: 41 test cases.
- Previous Ff integration and current lifecycle/preflight tests: run with
  `node --test integration/tests/*.test.mjs`.
- Byte-identity: legacy v4 scripts and imported v0.2 manifest.
- A smoke test covers worker `hint.started` before `hint.ready`, including
  acceptance-only metadata; rejected jobs cannot emit new accepted events.
- No network requests or API keys are required for these tests.

## Manual acceptance on Windows (deferred)

1. Extract the versioned ZIP to a separate folder. **Do not overwrite** the
   running Fireflies GPT installation.
2. Launch `RUN-WINDOWS-PREFLIGHT.cmd` and then `RUN-OFFLINE-TESTS.cmd`.
3. Launch `RUN-WINDOWS-LIVE-DEMO.cmd`; verify Demo Start, one hint, and Copy.
4. During a hint, click `Anuluj`: request should stop but the same session
   should remain connected. It is acceptable that the extremely fast demo
   responds before the user can click Cancel; a controlled delayed generator
   is needed for full timing QA.
5. Trigger `Ctrl+Alt+7` quickly 20 times: at most one accepted request in a
   cooldown window. Check for a collision message if another app owns it.
6. Disconnect/stop the session and confirm the previous popup is hidden and
   Copy cannot return stale text; test lost worker / restart / failed auth.
7. Compare exact historical install files with `-InstalledRoot` only if the
   user authorizes the local folder. Do not upload settings or secrets.
8. Only on a non-sensitive, authorized Fireflies test meeting, after an opt-in,
   test real Realtime API, manual Responses call and real p50/p95 latency.

## Deliberate omissions and blockers

- No PowerShell 5.1 execution, WinForms rendering, Windows global hotkey,
  or real Fireflies API access was possible in the Linux build environment.
- No GitHub repo or PR has been created; GitHub Actions YAML is only a prepared
  workflow. The release is not production-ready.
- No automatic transcript processing, speech, microphone, audio routing,
  installation, service background scheduling, or cost-guaranteed billing cap.
- An aborted provider request can still incur token charges; cancellation does
  not guarantee cost avoidance. Runtime quota is 20 attempts/session.
