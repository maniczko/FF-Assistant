import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoSuggestions, categories } from '../live/auto-suggestions.mjs';
import {
  STREAM_DECK_SUGGESTION_ACTIONS,
  createAutoSuggestionsAdapter,
  createStreamDeckSuggestionsController,
  createStreamDeckSuggestionsServer,
  buildStreamDeckButtonManifest
} from '../live/stream-deck-suggestions.mjs';

function buildLiveFixture() {
  let clock = 1_700_200_000_000;
  let queued = null;
  let generatedCount = 0;
  let fallbackHints = 0;
  const events = [];
  const secretTranscriptLine = 'Termin wdrożenia dla TAJNEGO_KLIENTA_999 to 15 maja.';
  const frame = {
    ok: true,
    sourceId: 'ff-sd-1',
    meetingHint: 'meeting-sd-1',
    text: 'Anchor 1 spotkania.\nAnchor 2 spotkania.',
    restore: { panel: 'not_needed' },
    effects: { clipboard: 'untouched' }
  };

  let adapter;
  const auto = createAutoSuggestions({
    now: () => clock,
    emit: e => {
      events.push(e);
      adapter?.observeEvent(e);
    },
    canRead: () => true,
    setTimer: fn => { queued = fn; return 1; },
    clearTimer: () => { queued = null; },
    reader: {
      capture: async () => ({ ...frame, capturedAt: clock }),
      readPassive: async () => ({ ...frame, capturedAt: clock }),
      resetPassive: () => {},
      verify: async () => ({ ok: true })
    },
    generate: async () => {
      generatedCount += 1;
      return { ok: true, attempted: true, text: 'TAJNA_ODPOWIEDZ_MODELU_NIE_WYCIEKAC' };
    }
  });

  adapter = createAutoSuggestionsAdapter({
    auto,
    triggerHint: async () => { fallbackHints += 1; return true; }
  });
  const controller = createStreamDeckSuggestionsController({
    adapter,
    now: () => clock,
    debounceMs: 350
  });

  const tick = async (line = null) => {
    if (typeof line === 'string') frame.text += '\n' + line;
    clock += 60000;
    const fn = queued;
    queued = null;
    if (fn) await fn();
  };

  return {
    auto,
    adapter,
    controller,
    events,
    secretTranscriptLine,
    tick,
    advanceMs: ms => { clock += ms; },
    get generatedCount() { return generatedCount; },
    get fallbackHints() { return fallbackHints; }
  };
}

test('FF-307: Stream Deck controller drives real FF-178 offers, pause/resume, ratings (single-vote lock) and zero-leak status', async () => {
  const f = buildLiveFixture();
  assert.equal(f.auto.start({ token: 'c'.repeat(32), seconds: 60, paid: true, confirm: true, enabled: categories }), true);
  await f.tick(); // baseline
  await f.tick(f.secretTranscriptLine); // creates offer o1

  const st1 = await f.controller.dispatch({ action: 'suggest_status' });
  assert.equal(st1.ok, true);
  assert.equal(st1.status.suggestionsState, 'active');
  assert.equal(st1.status.hasOffer, true);
  assert.equal(st1.status.offerCategory, 'action');
  assert.ok(!JSON.stringify(st1).includes('TAJNEGO_KLIENTA_999'));

  // Accept active offer once
  const acc = await f.controller.dispatch({ action: 'suggest_accept', pressId: 'sd-press-001' });
  assert.equal(acc.ok, true);
  assert.equal(acc.executed, true);
  assert.equal(acc.mode, 'offer_accept');
  assert.equal(f.generatedCount, 1);
  assert.equal(acc.status.hasOffer, false);
  assert.ok(!JSON.stringify(acc).includes('TAJNA_ODPOWIEDZ_MODELU'));

  // Rate helpful once -> accepted; second rating on same suggestion -> blocked by FF-309/auto-suggestions lock
  f.advanceMs(500);
  const r1 = await f.controller.dispatch({ action: 'suggest_rate_helpful', pressId: 'sd-rate-1' });
  assert.equal(r1.ok, true);
  assert.equal(r1.status.ratings.helpful, 1);

  f.advanceMs(500);
  const r2 = await f.controller.dispatch({ action: 'suggest_rate_unhelpful', pressId: 'sd-rate-2' });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'already_rated_or_none');
  assert.equal(r2.status.ratings.helpful, 1);
  assert.equal(r2.status.ratings.unhelpful, 0);

  // Toggle pause -> paused; toggle again -> active
  f.advanceMs(500);
  const p1 = await f.controller.dispatch({ action: 'suggest_toggle_pause', pressId: 'sd-pause-1' });
  assert.equal(p1.ok, true);
  assert.equal(p1.status.suggestionsState, 'paused');

  f.advanceMs(500);
  const p2 = await f.controller.dispatch({ action: 'suggest_toggle_pause', pressId: 'sd-pause-2' });
  assert.equal(p2.ok, true);
  assert.equal(p2.status.suggestionsState, 'active');

  // Dismiss flow on a new offer
  await f.tick(); // fresh baseline after resume
  await f.tick('Ryzyko: opóźnienie integracji płatności.');
  assert.equal(f.controller.getStatus().hasOffer, true);
  f.advanceMs(500);
  const dis = await f.controller.dispatch({ action: 'suggest_dismiss', pressId: 'sd-dis-1' });
  assert.equal(dis.ok, true);
  assert.equal(dis.status.hasOffer, false);
  assert.equal(f.generatedCount, 1); // dismissed offer costs 0

  f.auto.stop();
});

test('FF-307 KVM/USB resilience: guarantees single execution per click across pressId retries, 350 ms bounce and USB reconnect', async () => {
  const f = buildLiveFixture();
  f.auto.start({ token: 'd'.repeat(32), seconds: 60, paid: true, confirm: true, enabled: categories });
  await f.tick();

  // 1. Hardware bounce (two triggers 120 ms apart without pressId) -> single execution
  const click1 = await f.controller.dispatch({ action: 'suggest_accept' });
  assert.equal(click1.executed, true);
  assert.equal(f.fallbackHints, 1);

  f.advanceMs(120);
  const bounce = await f.controller.dispatch({ action: 'suggest_accept' });
  assert.equal(bounce.ok, true);
  assert.equal(bounce.executed, false);
  assert.equal(bounce.deduplicated, true);
  assert.equal(bounce.dedupReason, 'debounce_window');
  assert.equal(f.fallbackHints, 1);

  // 2. KVM/USB disconnect + reconnect: replayed pressId from before reconnect MUST NOT execute twice
  f.advanceMs(600);
  const preKvm = await f.controller.dispatch({ action: 'suggest_accept', pressId: 'kvm-click-42' });
  assert.equal(preKvm.executed, true);
  assert.equal(f.fallbackHints, 2);

  const recon = f.controller.notifyUsbReconnect();
  assert.equal(recon.ok, true);
  assert.equal(recon.kvmReconnectCount, 1);

  const replayedAfterKvm = await f.controller.dispatch({ action: 'suggest_accept', pressId: 'kvm-click-42' });
  assert.equal(replayedAfterKvm.ok, true);
  assert.equal(replayedAfterKvm.executed, false);
  assert.equal(replayedAfterKvm.deduplicated, true);
  assert.equal(replayedAfterKvm.dedupReason, 'press_id_replay');
  assert.equal(f.fallbackHints, 2);

  // 3. New press after KVM reconnect works immediately (debounce cleared on reconnect)
  const freshAfterKvm = await f.controller.dispatch({ action: 'suggest_accept', pressId: 'kvm-click-43' });
  assert.equal(freshAfterKvm.ok, true);
  assert.equal(freshAfterKvm.executed, true);
  assert.equal(f.fallbackHints, 3);
  assert.equal(freshAfterKvm.status.kvmReconnectCount, 1);

  f.auto.stop();
});

test('FF-307 local HTTP loopback server: enforces 127.0.0.1 binding, X-FF-Suggestions auth and action allowlist', async t => {
  const f = buildLiveFixture();
  f.auto.start({ token: 'e'.repeat(32), seconds: 60, paid: true, confirm: true, enabled: categories });
  await f.tick();

  // Reject non-loopback host immediately
  assert.throws(
    () => createStreamDeckSuggestionsServer({ controller: f.controller, host: '0.0.0.0' }),
    /stream_deck_loopback_only/
  );

  const bridge = createStreamDeckSuggestionsServer({ controller: f.controller, host: '127.0.0.1', port: 0 });
  const info = await bridge.start();
  t.after(async () => {
    await bridge.stop();
    f.auto.stop();
  });

  assert.match(info.origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  // Missing or wrong token -> 401
  const unauth = await fetch(`${info.origin}/suggestions/status`);
  assert.equal(unauth.status, 401);
  const wrongToken = await fetch(`${info.origin}/suggestions`, {
    method: 'POST',
    headers: { 'X-FF-Suggestions': 'wrong-token-value', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'suggest_pause' })
  });
  assert.equal(wrongToken.status, 401);

  const authHeaders = { 'X-FF-Suggestions': bridge.sessionToken, 'Content-Type': 'application/json' };

  // Valid GET status
  const stRes = await fetch(`${info.origin}/suggestions/status`, { headers: authHeaders });
  assert.equal(stRes.status, 200);
  const stJson = await stRes.json();
  assert.equal(stJson.ok, true);
  assert.equal(stJson.status.suggestionsState, 'active');

  // Valid POST pause + reconnect + resume over HTTP
  const pauseRes = await fetch(`${info.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'suggest_pause', pressId: 'http-p1' })
  });
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json()).status.suggestionsState, 'paused');

  const reconRes = await fetch(`${info.origin}/suggestions/reconnect`, { method: 'POST', headers: authHeaders });
  assert.equal(reconRes.status, 200);
  assert.equal((await reconRes.json()).kvmReconnectCount, 1);

  const resumeRes = await fetch(`${info.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'suggest_resume', pressId: 'http-r1' })
  });
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).status.suggestionsState, 'active');

  // Unknown action -> 400
  const badRes = await fetch(`${info.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'exec_shell' })
  });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).code, 'unknown_action');

  // Declarative manifest contains no session token and references only allowlisted actions
  const manifest = buildStreamDeckButtonManifest({ origin: info.origin });
  assert.equal(manifest.requiresHeader, 'X-FF-Suggestions');
  assert.ok(!JSON.stringify(manifest).includes(bridge.sessionToken));
  for (const btn of manifest.buttons) {
    assert.ok(STREAM_DECK_SUGGESTION_ACTIONS.includes(btn.action));
  }
});
