# FF-138 — Recovery findings (2026-11-23)

Recovered five v4 test builds from user-supplied PowerShell installers. Each embeds a ZIP as a Base64 literal. The selected source is the latest supplied **layout-test** installer (created 2026-11-22 around 20:15 UTC), not an independently verified installed build. See `source-lineage.json` for complete file hashes and variant differences.

- `legacy/v4-recovered-candidate` is a byte-for-byte extraction from layout-test, **read-only historical baseline**; do not modify these source files until actual installed files are compared.
- This installer includes `PanelStyle.ps1`, and `Copy-Transcript.ps1` has been modified to cope with a collapsed Fireflies pill. **Its own STATUS-AKTUALNY explicitly says automatic collapse can freeze Fireflies**, so stable pill behavior remains unproven.
- Earlier installer `poprawka-test` includes three old test scripts. They are archived at `legacy/reference-tests-unverified`, not treated as regression tests against the selected baseline.
- `modules/live-copilot` is an exact copy of the v0.2 archive, SHA256 `0121a7a4120c1383edf0e5092e1bf3ead6b4439d708914c3d253f04bd217fd04`. No live credentials or Fireflies auth confirmed.
- This workspace is **not** a copy of the user's installed Windows folder, does **not** prove the active version, and **does not** contain production API keys.

## Baseline entry criteria

1. Compare the SHA-256 of installed `FirefliesGPT.ps1`, `Copy-Transcript.ps1`, `PanelStyle.ps1`, `Commands.ps1`, `OpenAI.ps1` with the selected hashes in `docs/selected-baseline-sha256.json`. If different, analyze rather than overwrite.
2. Manually verify Fireflies in both expanded and collapsed forms and focus restoration on Windows.
3. Confirm global hotkey and Logitech state; selected v4 test installer intentionally configures neither.
4. Only then tag a canonical `baseline-windows` ref / commit and select the permanent private GitHub repository.
