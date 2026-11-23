# FF-106/107 — manual Live Copilot backend, prototype v0.4

Status: code and offline tests, **NOT tested with paid APIs, Windows UI, Logitech or real Fireflies Realtime**. Existing v4 and imported Live 0.2 are read-only. This component is not a background listener and runs only while explicitly launched.

## Delivered

- `integration/live-manual.mjs`: JSONL input (`hint [answer-short|ask-risk|next-step]`, `status`, `ack-gap`, `cancel`, `stop`), JSONL output (`hint.ready`, `hint.error`, `session.status`, `transcript.meta`). Real mode requires **both** `--consent` and `--send-to-openai` and env keys.
- `integration/live/manual-hint-service.mjs`: explicit trigger, 8-second cooldown, 20-request ceiling per session, one active request, abort on cancel/stop, short context max 3000 chars / 60 seconds, stale rejection on changed chunks or lost session.
- `integration/live/openai-hint-client.mjs`: one stateless OpenAI Responses API request per `hint`, fixed HTTPS host, `store:false`, no tools, max 240 output tokens, 10-second timeout, input treated as untrusted, provider errors redacted.
- `integration/live/commands.mjs`: three fixed business prompts (answer-short, ask-risk, next-step). Configurable commands and hotkeys will be later integration work, not claimed here.
- `scripts/Start-LiveManual.ps1`: PowerShell 5.1 read-only launcher for later Windows tests.

## Test offline (no keys, no network)

```powershell
node integration/live-manual.mjs --demo
```

Type one command at a time after seeing a JSON `session.status` line:

```text
hint
hint ask-risk
status
stop
```

The first `hint` returns an explicit `origin:synthetic-fixture-only`. Because the cooldown is 8 seconds, the next immediate `hint` is refused with `cooldown`. This is expected and protects from accidental repeated spending. You can also run the script as `powershell.exe -NoProfile -File .\scripts\Start-LiveManual.ps1` on Windows.

## Real test later (opt-in, potentially paid)

Only for a meeting for which you have permission and which organizational policy allows to be processed externally:

```powershell
# Set secrets securely in your local environment outside this repository.
# Do NOT paste actual secrets into chat or into version-controlled files.
npm --prefix modules/live-copilot install
powershell.exe -NoProfile -File .\scripts\Start-LiveManual.ps1 -Live -Consent -SendToOpenAI
```

Requires process environment variables `FIREFLIES_API_KEY`, `FIREFLIES_TRANSCRIPT_ID`, `OPENAI_API_KEY`; optional `FF_OPENAI_MODEL` (default `gpt-5.4-mini`). The CLI connects to Fireflies only after explicit opt-in; `hint` makes one paid OpenAI Responses call, and never on transcription arrival alone. `stop` disconnects and erases the in-memory buffer. `cancel` suppresses pending results. An outage requires `ack-gap` before new hints; acknowledge only after confirming the gap.

**No current Windows UI mapping to this real mode.** The derived UI `LIVE: DEMO` remains isolated synthetic-only. Do not imply button sends requests in production or that output is automatically spoken in headphones. The integration can be tested from the console first.

## Constraints

- Fireflies Realtime API is beta; connected Fireflies plugin does not prove direct Socket.IO access.
- The input protocol is local stdin text commands, **not** authenticated named-pipe IPC. Do not expose stdin/stdout to untrusted processes.
- These are request-count ceilings, not monetary caps. Pricing limits and cost calculator still to be implemented. Request errors may still incur charges; no automatic retries.
- No speaker attribution certainty. No turn-completion inference. Stale-suppression is intentionally conservative and may reject some helpful hints during continuous speech.
- No automatic start, persistent chat logs, audio output, microphone access, or use of clipboard.
- Not suitable for confidential or client meetings before privacy review and real QA.

## QA gates

- Node unit tests pass offline, including consent, no implicit API, single-flight, cooldown, quota, cancelled, stale, request content isolation, no token logs.
- CI Windows PowerShell 5.1 parser/CLI smoke unexecuted until a private GitHub PR exists.
- Real Fireflies and OpenAI network validation, latency p50/p95 and UI focus are blockers for closing FF-106/107.

API specs: [Fireflies Realtime](https://docs.fireflies.ai/realtime-api/getting-started), [Event schema](https://docs.fireflies.ai/realtime-api/event-schema), [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create).
