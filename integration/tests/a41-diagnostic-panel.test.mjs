import test from 'node:test';
import assert from 'node:assert/strict';
import { createReliability } from '../capture/reliability.mjs';
import {
  CORE_PROBE_IDS,
  EXTRA_PROBE_IDS,
  PROBE_IDS,
  PROBE_DETAIL_ALLOWLIST,
  buildDiagnosticSnapshot,
  createDiagnosticPanel,
  formatDiagnosticSummary
} from '../capture/diagnostic-panel-model.mjs';

test('A-41: unified panel exposes all 10 probes (5 core + 5 missing) with default unknown state', () => {
  let t = 1_700_000_000_000;
  const rel = createReliability({ now: () => t });
  const panel = createDiagnosticPanel({ reliability: rel, now: () => t });

  const snap = panel.snapshot();
  assert.equal(snap.schemaVersion, 1);
  assert.equal(snap.probes.length, 10);
  assert.deepEqual(snap.probes.map(p => p.id), [...CORE_PROBE_IDS, ...EXTRA_PROBE_IDS]);
  assert.equal(snap.overall, 'unknown');
  assert.equal(snap.counts.unknown, 10);
  for (const id of PROBE_IDS) {
    assert.equal(snap.byId[id].status, 'unknown');
    assert.equal(snap.byId[id].detailCode, 'unknown');
  }
});

test('A-41: healthy signals across all 10 probes produce overall ok and clean summary', () => {
  let t = 1_700_000_000_000;
  const rel = createReliability({ now: () => t, rss: () => 92 * 1048576 });
  const panel = createDiagnosticPanel({ reliability: rel, now: () => t, forwardToReliability: true });

  rel.sample();
  panel.observe({ type: 'health.sample' });
  panel.observe({ type: 'notion.connection', ok: true });
  panel.observe({ type: 'desktop.passive', state: 'ready' });
  panel.observe({ type: 'hint.started', jobId: 'j1' });
  t += 420;
  panel.observe({ type: 'hint.delta', jobId: 'j1' });
  panel.observe({ type: 'hint.ready', jobId: 'j1' });
  panel.observe({ type: 'audio.status', status: 'opt_in_off' });
  panel.observe({ type: 'budget.status', pricingDaysLeft: 14, ok: true });
  panel.observe({ type: 'hotkeys.status', status: 'ok' });
  panel.observe({ type: 'storage.status', writable: true, journalPending: false });

  const snap = panel.snapshot();
  assert.equal(snap.overall, 'ok');
  assert.equal(snap.counts.ok, 10);
  assert.equal(snap.counts.error, 0);
  assert.equal(snap.counts.warn, 0);
  assert.equal(snap.counts.stale, 0);
  assert.equal(snap.byId.audio.detailCode, 'opt_in_off');
  assert.equal(snap.byId.budget.detailCode, 'ok');
  assert.equal(snap.budgetMeta.pricingDaysLeft, 14);
  assert.equal(snap.storageMeta.writable, true);
  assert.equal(snap.storageMeta.journalPending, false);
  assert.equal(snap.reliability.firstTextP50, 420);
  assert.equal(snap.reliability.ramMB, 92);

  const text = formatDiagnosticSummary(snap);
  assert.match(text, /Panel diagnostyczny \(A-41\)/);
  assert.match(text, /Stan ogólny: OK/);
  assert.match(text, /Fireflies Desktop \(fireflies\): kod=ok/);
  assert.match(text, /cennik=14 dni/);
});

test('A-41: all 5 extra probes map allowlisted detail codes to ok/warn/error deterministically', () => {
  let t = 5_000_000;
  const panel = createDiagnosticPanel({ now: () => t });

  const cases = [
    ['fireflies', 'ok', 'ok'],
    ['fireflies', 'no_recording', 'warn'],
    ['fireflies', 'hung', 'error'],
    ['fireflies', 'not_running', 'error'],
    ['fireflies', 'layout_suspected', 'error'],
    ['audio', 'ready', 'ok'],
    ['audio', 'opt_in_off', 'ok'],
    ['audio', 'muted', 'warn'],
    ['audio', 'disconnected', 'error'],
    ['budget', 'ok', 'ok'],
    ['budget', 'warning', 'warn'],
    ['budget', 'pricing_unavailable', 'warn'],
    ['budget', 'limit_reached', 'error'],
    ['hotkeys', 'ok', 'ok'],
    ['hotkeys', 'reregistered', 'warn'],
    ['hotkeys', 'failed', 'error'],
    ['storage', 'ok', 'ok'],
    ['storage', 'journal_pending', 'warn'],
    ['storage', 'read_only', 'error']
  ];

  for (const [id, detail, expectedStatus] of cases) {
    assert.ok(PROBE_DETAIL_ALLOWLIST[id].includes(detail));
    assert.equal(panel.setProbe(id, detail), true);
    const snap = panel.snapshot();
    assert.equal(snap.byId[id].detailCode, detail);
    assert.equal(snap.byId[id].status, expectedStatus, `${id}:${detail}`);
  }
});

test('A-41: probes expire independently according to per-probe staleness thresholds', () => {
  let t = 1_000_000;
  const rel = createReliability({ now: () => t });
  const panel = createDiagnosticPanel({ reliability: rel, now: () => t, forwardToReliability: true });

  rel.sample();
  panel.observe({ type: 'health.sample' });
  panel.observe({ type: 'desktop.passive', state: 'ready' });
  panel.observe({ type: 'budget.status', pricingDaysLeft: 20, ok: true });
  panel.observe({ type: 'hotkeys.status', status: 'ok' });

  // After 80 s: ui (75 s) and process (75 s) are stale, fireflies (180 s), hotkeys (300 s), budget (600 s) stay ok
  t += 80_000;
  let snap = panel.snapshot();
  assert.equal(snap.byId.ui.status, 'stale');
  assert.equal(snap.byId.process.status, 'stale');
  assert.equal(snap.byId.fireflies.status, 'ok');
  assert.equal(snap.byId.hotkeys.status, 'ok');
  assert.equal(snap.byId.budget.status, 'ok');
  assert.equal(snap.overall, 'warn');

  // After 200 s total: fireflies (180 s) becomes stale while budget (600 s) stays ok
  t += 120_000;
  snap = panel.snapshot();
  assert.equal(snap.byId.fireflies.status, 'stale');
  assert.equal(snap.byId.hotkeys.status, 'ok');
  assert.equal(snap.byId.budget.status, 'ok');

  // After 350 s total: hotkeys (300 s) becomes stale, budget (600 s) still ok
  t += 150_000;
  snap = panel.snapshot();
  assert.equal(snap.byId.hotkeys.status, 'stale');
  assert.equal(snap.byId.budget.status, 'ok');
});

test('A-41: desktop.error updates fireflies probe passively and triggers overall error', () => {
  let t = 2_000_000;
  const rel = createReliability({ now: () => t });
  const panel = createDiagnosticPanel({ reliability: rel, now: () => t, forwardToReliability: true });

  panel.observe({ type: 'desktop.error', code: 'fireflies_layout_changed', diag: 'PRIVATE_WINDOW_TITLE' });
  const snap = panel.snapshot();
  assert.equal(snap.byId.fireflies.detailCode, 'layout_suspected');
  assert.equal(snap.byId.fireflies.status, 'error');
  assert.equal(snap.overall, 'error');

  // Subsequent passive recovery restores fireflies to ok
  t += 1000;
  panel.observe({ type: 'desktop.passive', state: 'ready' });
  assert.equal(panel.snapshot().byId.fireflies.status, 'ok');
  assert.equal(panel.snapshot().byId.fireflies.detailCode, 'ok');
});

test('A-41: strict allowlist blocks conversation text, audio device names, API keys and file paths', () => {
  let t = 3_000_000;
  const rel = createReliability({ now: () => t });
  const panel = createDiagnosticPanel({ reliability: rel, now: () => t, forwardToReliability: true });

  const secretTranscript = 'TAJNA_ROZMOWA_KLIENTA_ACME_50000_PLN';
  const secretKey = 'sk-proj-FAKESECRETTOKEN9999999999';
  const privateDevice = 'Jabra Evolve2 75 Hands-Free AG Audio (Iwo)';
  const privatePath = 'C:\\Users\\PrivateUser\\Documents\\contract.pdf';

  panel.observe({ type: 'desktop.error', code: secretTranscript, text: secretTranscript, diag: privatePath });
  panel.observe({ type: 'audio.telemetry', status: privateDevice, deviceName: privateDevice, transcript: secretTranscript });
  panel.observe({ type: 'budget.status', status: secretKey, apiKey: secretKey, pricingDaysLeft: 5 });
  panel.observe({ type: 'hotkeys.status', status: '<script>alert(1)</script>' });
  panel.observe({ type: 'storage.status', status: privatePath, filePath: privatePath });
  panel.setProbe('fireflies', 'TAJNY_KOD_SPOZA_LISTY');

  const snap = panel.snapshot();
  const serialized = JSON.stringify(snap);
  const summary = formatDiagnosticSummary(snap);

  for (const forbidden of [secretTranscript, secretKey, privateDevice, privatePath, 'TAJNY_KOD_SPOZA_LISTY', '<script>']) {
    assert.ok(!serialized.includes(forbidden), `JSON leaked ${forbidden}`);
    assert.ok(!summary.includes(forbidden), `Summary leaked ${forbidden}`);
  }
  assert.equal(snap.byId.fireflies.detailCode, 'unknown');
  assert.equal(snap.byId.audio.detailCode, 'unknown');
  assert.equal(snap.byId.budget.detailCode, 'unknown');
  assert.equal(snap.byId.hotkeys.detailCode, 'unknown');
  assert.equal(snap.byId.storage.detailCode, 'unknown');
  assert.equal(snap.reliability.recentIncidents[0].code, 'other');
});

test('A-41: partial health reports partial rather than false ok or false warn', () => {
  const snap = buildDiagnosticSnapshot({
    reliabilitySnapshot: { components: { process: 'ok', reader: 'ok', ui: 'ok', api: 'unknown', notion: 'unknown' } },
    extraSignals: { fireflies: { detailCode: 'ok', updatedAtMs: 1000 } },
    nowMs: 2000
  });
  assert.equal(snap.overall, 'partial');
  assert.equal(snap.counts.ok, 4);
  assert.equal(snap.counts.unknown, 6);
  assert.equal(snap.counts.error, 0);
  assert.equal(snap.counts.warn, 0);
});
