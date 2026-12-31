import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const read = rel => readFileSync(resolve(ROOT, rel), 'utf8');

test('FF-RA-10: no hardcoded personal owner name in Live or Web UI defaults, and single FfChildJobManager definition', () => {
  const liveUi = read('apps/desktop-windows-test/LiveManualUi.ps1');
  const liveWorker = read('integration/live-manual.mjs');
  const coachWeb = read('integration/calendar/web/coach.mjs');
  const calendarUi = read('integration/calendar/web/ui.mjs');
  const lifecycle = read('scripts/FfProcessLifecycle.ps1');

  assert.doesNotMatch(liveUi, /'\bIwo\b'/, 'LiveManualUi.ps1 must not hardcode personal speaker name');
  assert.doesNotMatch(liveWorker, /\bIwo\b/, 'integration/live-manual.mjs must not hardcode personal speaker name');
  assert.doesNotMatch(coachWeb, /'\bIwo\b'/, 'coach.mjs must not hardcode personal speaker name');
  assert.doesNotMatch(calendarUi, /\bIwo\b/, 'calendar ui.mjs must not hardcode personal speaker name');

  // Single canonical FfChildJobManager inside FfProcessLifecycle.ps1
  assert.match(lifecycle, /public static class FfChildJobManager\b/);
  assert.doesNotMatch(liveUi, /public static class FfChildJobManager\b/, 'LiveManualUi.ps1 must not duplicate FfChildJobManager');
  assert.match(lifecycle, /SelfSpeaker/);
});

test('FF-RA-09: raw diagTag in Status.Text is gated behind FF_SHOW_RAW_DIAG=1 and WpfAudioSettingsCard uses async probe', () => {
  const liveUi = read('apps/desktop-windows-test/LiveManualUi.ps1');
  const audioCard = read('scripts/WpfAudioSettingsCard.ps1');

  assert.match(
    liveUi,
    /\$Status\.Text\s*=\s*if\s*\(\$diagTag\s*-and\s*\[string\]\$env:FF_SHOW_RAW_DIAG\s*-eq\s*'1'\)/,
    'LiveManualUi.ps1 must gate raw [obs:...] diagTag in $Status.Text behind FF_SHOW_RAW_DIAG=1'
  );
  assert.match(audioCard, /ReadToEndAsync\(\)/, 'WpfAudioSettingsCard must read audio probe asynchronously');
  assert.match(audioCard, /DispatcherTimer/, 'WpfAudioSettingsCard must poll async probe via DispatcherTimer');
  assert.match(audioCard, /Add_Unloaded/, 'WpfAudioSettingsCard must stop probe cleanly on Unloaded');
});
