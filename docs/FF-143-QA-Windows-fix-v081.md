# Ff Assistant 0.8.1 — Windows QA fix

## Root cause (diagnostic report 2026-11-23)

The test `integration/tests/windows-qa-diagnostics.test.mjs` previously asserted `summary.passed === 3` on **all** operating systems. On Windows, in `--smoke` mode, the 4 Windows-only checks run and only the recursive `unit` check is skipped: **7 passed, 1 skipped**. On non-Windows the expected result remains **3 passed, 5 skipped**. This was a test assertion problem, not evidence that any tested Windows application component failed.

## Changes

- Platform-aware expected summary and explicit 8-check and skipped unit assertions.
- `ci/windows-qa.mjs` reads report `version` from `package.json` instead of hardcoded `0.7.3`; CLI title uses same value.
- New test assertion ensures reported version stays in sync with package.json.
- Existing safety, source integrity, PowerShell and GUI code not changed.

## Pending validation

- Node 22 Linux offline tests: execution evidence in associated test log.
- On Windows: run diagnostics shortcut of v0.8.1; expected 8/8 PASS and 0 skipped; separately test manual demo and Fireflies workflow.
- No real Fireflies or OpenAI calls and no API keys required for diagnostics.
