# FF Assistant — kanoniczne źródło (wersja eksperymentalna 0.8.3-p0.2)

**NIE jest gotowe do spotkań.** Odczyt ze zwiniętej pastylki Fireflies Desktop i odporne przywracanie
stanu (FF-009/010/011) są zaimplementowane, ale sprawdzone wyłącznie testami syntetycznymi.
Odbiór na prawdziwym Windows i Fireflies: `docs/WINDOWS-ACCEPTANCE.md`. Projekt rozwiązania:
`docs/CAPTURE-RECOVERY.md`. Pochodzenie kodu i mapa migracji: `docs/MIGRATION-MAP.md`.

---

# Ff Assistant — D1 mock integration candidate

**Status: offline integration/recovery candidate, NOT a Windows release.** This workspace brings together the recovered Fireflies GPT v4 test-source candidate and the pre-existing Live Copilot v0.2 module in one source tree. Neither replaces the user's installed Windows files. No deployment, no keys, no GitHub push.

## Layout

- `legacy/v4-recovered-candidate/`: original PowerShell 5.1 + WinForms test build, recovered byte-for-byte from the latest supplied installer. Treat it as **read-only**.
- `legacy/reference-tests-unverified/`: archived old tests from a different build; **not** claimed to work with this candidate.
- `modules/live-copilot/`: untouched Live Copilot v0.2 Node.js source from the previously generated ZIP.
- `integration/`: proof-of-concept cross-process **mock** JSON contract (Node → PowerShell) — not connected to v4 UI or a real Fireflies meeting.
- `.github/workflows/ci.yml`: GitHub Actions Node 22 (Linux) and PowerShell 5.1 parser checks (Windows). No deployments or auto-merge.
- `docs/source-lineage.json`: file-by-file SHA256 of all five source installer variants.

## Run offline (no API keys)

From the root folder, on Windows with Node.js >=20:

```powershell
node ci/verify-sources.mjs
npm --prefix modules/live-copilot test
node --test integration/tests/*.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\ci\parse-powershell.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integration\Invoke-LiveMockHint.ps1
```

The last command invokes a Node process and receives a synthetic one-line hint as JSON — **no audio, no OpenAI, no UI, no microphone, no Fireflies API**. It proves a minimal compatibility seam between Node and Windows PowerShell 5.1. `integration/Show-LiveMockHint.ps1` shows a **separate, disposable WinForms test window** only; it is not integrated with the existing widget.

**Next critical step:** verify the real installed v4 source and selected Fireflies Realtime API beta on an authorized test meeting. Do not merge to main or run the v4 installer automatically.

## D1 — Safe demonstration in the SAME WinForms UI (Windows only)

New derived test entry: `apps/desktop-windows-test/FirefliesGPT.ps1` is a **copy**
of the recovered v4 host with one added **LIVE: DEMO** button, handled by
`LiveMockUi.ps1`.

**All legacy action buttons are disabled in this derived test version:** capture,
OpenAI processing, copy and settings. The UI does not call Fireflies, OpenAI,
microphones, speech engines or overwrite the clipboard. The original recovered
legacy source remains byte-for-byte unchanged. The new mock button runs one
child Node.js process and, asynchronously via a WinForms timer, displays a
one-sentence synthetic suggestion in the existing v4 status field.

On Windows (Node.js 20+ and Windows PowerShell 5.1):

```powershell
.\scripts\Start-Windows-Integration-Demo.ps1
```

Click **LIVE: DEMO**. Expected outcome: the original dark Fireflies GPT v4
window shows `LIVE MOCK: Dopytaj o wpływ zmiany terminu...` in its status field.
This is a local **manual test**, not an E2E result measured in this environment.

**Source audit on user's Windows installation (READ ONLY, optional):**

```powershell
.\scripts\Compare-InstalledV4.ps1 -InstalledRoot 'C:\path\to\your\FirefliesGPT-v4-test'
```

The JSON output contains only expected script names, SHA256 hashes and match
statuses. It does not read `commands.json` or transmit user content. If versions
differ, **do not overwrite** the installed directory; reconcile versions first.

### D1 CI enhancement

`ci/verify-artifacts.mjs` checks all 18 source hash entries of Live v0.2 plus
byte-identical inherited legacy files. GitHub Actions (not yet executed) includes
Windows PowerShell static parsing and a real `node -> powershell.exe` mock smoke
script `ci/test-windows-integration.ps1`.

```powershell
node ci/verify-sources.mjs
node ci/verify-artifacts.mjs
npm test
```

**No CI assertions about GUI visibility, Logitech, deployed code, real API,
latency or audio are made until they are tested on Windows.**

## v0.4 — manual hint backend (offline-tested, opt-in for paid APIs)

Added `integration/live-manual.mjs` with three commands, bounded 60-second
context, one active hint, cooldown, session cap and automatic stale-result
suppression. The default `--demo` mode uses **only synthetic fixtures**.

```sh
node integration/live-manual.mjs --demo
# Then type: hint, status, stop
```

A separate `--live --consent --send-to-openai` mode can connect to an authorised
Fireflies meeting and make **only manually-triggered** OpenAI Responses calls
when three API credentials are provided as local environment variables. It
uses `store:false`, no tools, no transcript logging or persistent session,
and does not silently connect on startup of the Windows app. This endpoint
is **not** yet tested against a real meeting. See
`docs/qa/D2-live-manual-prep.md` for privacy and testing guidance.

The existing Windows button remains LIVE: DEMO, not connected to paid API.
No source file in the historical v4 baseline or imported Live v0.2 was changed.


## v0.5 — One persistent manual Live session in the SAME TEST WinForms host

The derived Windows host now uses `apps/desktop-windows-test/LiveManualUi.ps1`:

- Start / Podpowiedz / Stop (single worker for the session).
- Native global **Ctrl+Alt+7** bound only while connected; you may map a Logitech button to this hotkey in Logi Options+. No Logitech configuration is changed by the app.
- One small, nonactivating hint popup; **Kopiuj** is an explicit user action only.
- Three command options, user-triggered only; cooldown 8 seconds, at most 20 requests per session.
- Worker stdout is bounded JSONL read asynchronously, with timeouts and teardown; Fireflies reconnect turns hint generation off until a fresh state is available.

**Offline Windows test:** Windows PowerShell 5.1, Node >=20, unzip in a new directory, then double-click `RUN-WINDOWS-LIVE-DEMO.cmd`. Click `Demo Start`, then `Podpowiedz`, finally `Stop`. This demo uses synthetic data and makes **no paid calls**, does not need API keys and cannot change the source Fireflies pill.

**Live mode is an entirely separate, opt-in test launcher:** `RUN-WINDOWS-LIVE-OPTIN.cmd`. It requires three environment variables, an authorized active Fireflies meeting, `socket.io-client` installed under `modules/live-copilot`, and a fresh in-app Yes/No consent. It must never be used with confidential meetings without required permissions and organizational approval. A real OpenAI call is **only** initiated by a manual trigger, not automatically during transcription.

The original `legacy/` source remains unchanged. The previous one-shot demo file is retained but no longer the default UI hook. The `ci/test-windows-live-ui.ps1` script **only compiles** a C# helper on a Windows runner; it cannot prove popup visibility, global hotkey delivery or real API access. See `docs/qa/D3-live-manual-ui-v05.md` for complete QA gates.


## v0.6 — Cancel, stale-popup safety and read-only Windows preflight

This version adds **Anuluj** beside the Live command selector. After `hint.started`
from the Node worker the old popup is cleared and the new operation can be
cancelled **without ending the Fireflies session**. `busy` from rapid shortcut
presses does not cancel the current job. A lost or degraded stream hides the
old hint and removes it from the in-memory Copy action. Stop remains separate.
Cancellation asks the OpenAI request to abort; a request that the provider has
already processed **may still incur a charge**, so this is not a monetary cap.

The new worker event is deliberately metadata-only:

```json
{"type":"hint.started","commandId":"answer-short","requestNumber":1}
```

**Read-only PC check** (no install, no API or data capture):

```powershell
.\RUN-WINDOWS-PREFLIGHT.cmd
# or manually:
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\Preflight-Windows.ps1
```

Optional **read-only** comparison of a specifically chosen installed folder:

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\Preflight-Windows.ps1 -InstalledRoot 'C:\path\to\installed\FirefliesGPT'
```

The output shows statuses and **aggregate** counts of matching / differing
historical `.ps1` files; it does **not** print file contents or read application
configuration, credentials, or transcripts. If any files differ, leave the
installed version untouched and compare the source versions separately.

**Windows acceptance still pending.** The new static contract tests on Linux
do not prove that Windows PowerShell 5.1, WinForms, the non-activating popup,
Logitech or the real Fireflies Realtime beta stream work on your computer.
`ci.yml` includes the preflight for future Windows GitHub Actions runs, but no
real GitHub Actions run has taken place. See `docs/qa/D4-v06-lifecycle-preflight.md`.

## v0.7 — correlated manual jobs and fail-closed worker heartbeat

- Every **accepted** Live hint carries a bounded `jobId` across `hint.started`, successful `hint.ready` and accepted `hint.error`; the derived Windows test host discards results that don't belong to its current active job, and discards all responses after the user clicks **Anuluj**.
- The Node worker emits `session.heartbeat` every 5 seconds (metadata only, no transcript); the derived WinForms host shuts the session down after >16 seconds without a heartbeat when connected, clears the popup and unregisters the shortcut. **This only proves the worker is alive, not that Fireflies is streaming.**
- The Windows test launcher now runs a **read-only** preflight before starting the GUI and fails closed on missing files, Node, or parser failures. In particular it never modifies the installed v4 application or Logitech setup.
- Fixed the Windows PowerShell smoke test sequence: it expects `hint.started` and correlates `hint.ready` using the same `jobId`.
- Offline Linux test suite and source provenance checks remain independent of any real Fireflies or OpenAI API. More detail: `docs/qa/D5-v07-watchdog-correlation.md`.

**Still NOT tested in this environment:** Windows PowerShell 5.1, WinForms and global hotkey, private GitHub CI, Fireflies beta access, live OpenAI cost, or unattended behavior after a Windows restart. The host is still a **separate test derivative**, not an installed or production release.

## v0.7.3 — Jednoprzyciskowy audyt Windows i raport QA

- Kliknij **RUN-DIAGNOSTYKA.cmd** w katalogu projektu lub skrót **Ff Assistant v0.7.3 (DIAGNOSTYKA)** utworzony przez instalator (historyczna wersja); w pakiecie v0.8.0 użyj skrótu v0.8.0.
- Testy są tylko offline. QA uruchamia automatycznie kontrole integralności, istniejący zestaw Node, preflight Windows PowerShell 5.1 i mosty komunikacyjne oraz statyczną kompilację komponentów UI.
- Zapisuje raport JSON w `%LOCALAPPDATA%\FfAssistant-Preview\Diagnostyka`. Wynik nie zawiera treści rozmów, kluczy API ani pełnych ścieżek z nazwą użytkownika; nie jest wysyłany automatycznie.
- `ODBIOR-WINDOWS.txt` w tym samym folderze zawiera listę testów ręcznych wyglądu i skrótu Ctrl+Alt+7.
- Środowisko API jest usuwane z podprocesów testowych; istniejące dane i instalacje Windows nie są modyfikowane.
- **Ważne:** CI lokalnie na Linux potwierdza tylko statyczną strukturę skryptów i testy Node. Wyniki Windows/Logitech/Fireflies pozostają osobną bramką.


## v0.8.0 — FF-109/FF-110 (offline tested)

Zabezpieczenie kosztów Live z konfiguracją użytkownika (brak cennika = brak wysyłki do OpenAI), trwałym licznikiem limitów dziennych i spotkaniowych; aktualność podpowiedzi / korekty transkrypcji; bez zmiany źródeł v4 i Live v0.2. Testowy UI nadal uruchamiany tylko na Windows, bez zatwierdzonego E2E. Szczegóły: `docs/FF-109-110-v08.md`.
