import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { createAdHocCommand } from '../live/commands.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('changed transcript during Notion preparation never reaches the generator or consumes a request', async () => {
  const session = new DesktopSession(); session.update('first');
  const lookup = deferred(); let generated = 0;
  const notionService = { resolveContextForPrompt: () => lookup.promise, getIndexVersion: () => 1 };
  const service = new ManualHintService({ session, enabled: true, notionService,
    generate: async () => { generated++; return 'answer'; } });
  const pending = service.request({ commandId: 'adhoc', commandOverride: createAdHocCommand('test', { useNotion: true }) });
  session.update('corrected');
  lookup.resolve({ ok: true, status: 'matched', indexVersion: 1, snippets: [] });
  assert.equal((await pending).code, 'stale_context');
  assert.equal(generated, 0); assert.equal(service.stats.requests, 0);
});

test('changed transcript stops subsequent stream fragments, aborts provider and rejects stale response', async () => {
  const session = new DesktopSession(); session.update('first');
  const wait = deferred(); const observed = []; let provider;
  const service = new ManualHintService({ session, enabled: true,
    generate: async request => { provider = request; return wait.promise; } });
  const pending = service.request({ onDelta: event => observed.push(event.delta) });
  provider.onDelta({ delta: 'before' });
  session.update('corrected');
  provider.onDelta({ delta: 'after' });
  assert.equal(provider.signal.aborted, true);
  provider.onDelta({ delta: 'late' });
  wait.resolve('old answer');
  assert.deepEqual(observed, ['before']);
  assert.equal((await pending).code, 'stale_context');
});

test('provider rejection after staleness reports stale context, not a network error', async () => {
  const session = new DesktopSession(); session.update('first');
  let provider, reject;
  const service = new ManualHintService({ session, enabled: true,
    generate: request => { provider = request; return new Promise((_, r) => { reject = r; }); } });
  const pending = service.request({ onDelta: () => assert.fail('stale delta escaped') });
  session.update('corrected'); provider.onDelta({ delta: 'stale' }); reject(Error('aborted'));
  assert.equal((await pending).code, 'stale_context');
});

test('source change in acceptance callback blocks the provider call', async () => {
  const session = new DesktopSession(); session.update('first'); let called = false;
  const service = new ManualHintService({ session, enabled: true,
    generate: async () => { called = true; return 'answer'; } });
  const result = await service.request({ onAccepted: () => session.update('changed') });
  assert.equal(result.code, 'stale_context');
  assert.equal(called, false);
});

import { createAutoSuggestions } from '../live/auto-suggestions.mjs';

test('FF-118: auto-suggestions immediately withdraws active offer when its source line is corrected', async () => {
  const events = [];
  let step = 0;
  let scheduled = null;
  let clockMs = 1000;
  const reader = {
    async capture() {
      step++;
      if (step === 1) {
        return { ok: true, sourceId: 's1', capturedAt: clockMs, restore: { panel: 'not_needed' }, effects: { clipboard: 'untouched' }, notices: [], text: 'Klient: Dzień dobry.\nKlient: Jakie jest SLA?' };
      }
      if (step === 2) {
        return { ok: true, sourceId: 's1', capturedAt: clockMs, restore: { panel: 'not_needed' }, effects: { clipboard: 'untouched' }, notices: [], text: 'Klient: Dzień dobry.\nKlient: Jakie jest SLA?\nKlient: Czy możemy zmienić termin wdrożenia?' };
      }
      return { ok: true, sourceId: 's1', capturedAt: clockMs, restore: { panel: 'not_needed' }, effects: { clipboard: 'untouched' }, notices: [], text: 'Klient: Dzień dobry.\nKlient: Jakie jest SLA?\nKlient: Zostańmy przy starym terminie.' };
    }
  };
  const auto = createAutoSuggestions({
    reader,
    generate: async () => ({ text: 'ok' }),
    canRead: () => true,
    emit: ev => events.push(ev),
    now: () => clockMs,
    setTimer: fn => { scheduled = fn; return 1; },
    clearTimer: () => { scheduled = null; },
    meetingIdentity: { current: () => null, resolve: () => ({ meetingId: 'ff-m1', epoch: 1 }) }
  });
  assert.equal(auto.start({ token: '0123456789abcdef0123456789abcdef', seconds: 30, paid: true, confirm: true }), true);
  for (let i = 0; i < 3; i++) {
    clockMs += 30000;
    const fn = scheduled;
    scheduled = null;
    if (fn) await fn();
  }
  auto.stop('done');
  assert.ok(events.some(e => e.type === 'auto.offer'), 'expected an initial offer');
  assert.ok(events.some(e => e.type === 'auto.offer.withdraw' && (e.reason === 'source_corrected' || e.reason === 'continuity_lost')));
});

test('FF-118: withholds auto.suggestion in full-auto when transcript is corrected in-flight during generate', async () => {
  const events = [];
  let scheduled = null;
  let clockMs = 1000;
  let text = 'Klient: Dzień dobry.';
  const reader = {
    capture: async () => ({
      ok: true,
      sourceId: 's1',
      capturedAt: clockMs,
      restore: { panel: 'not_needed' },
      effects: { clipboard: 'untouched' },
      notices: [],
      text
    }),
    verify: async () => ({ ok: true }) // sourceId stays identical while line text changes
  };
  const auto = createAutoSuggestions({
    reader,
    generate: async () => {
      text = 'Klient: Dzień dobry.\nKlient: Cofam pytanie o termin.';
      return { ok: true, text: 'Przestarzała odpowiedź', attempted: true };
    },
    canRead: () => true,
    emit: ev => events.push(ev),
    now: () => clockMs,
    setTimer: fn => { scheduled = fn; return 1; },
    clearTimer: () => { scheduled = null; },
    meetingIdentity: { current: () => null, resolve: () => ({ meetingId: 'ff-m1', epoch: 1 }) }
  });
  assert.equal(auto.start({ token: '0123456789abcdef0123456789abcdef', seconds: 30, paid: true, confirm: false }), true);
  const runNext = async () => { const fn = scheduled; scheduled = null; clockMs += 30000; if (fn) await fn(); };
  await runNext();
  text += '\nKlient: Kiedy wdrożenie?';
  await runNext();
  auto.stop('done');
  assert.equal(events.filter(e => e.type === 'auto.suggestion').length, 0);
  assert.ok(events.some(e => e.type === 'auto.suggestion.withdrawn' && e.reason === 'source_corrected'));
});

test('FF-118: rejects acceptOffer without emitting auto.suggestion when transcript is corrected during generate', async () => {
  const events = [];
  let scheduled = null;
  let clockMs = 1000;
  let text = 'Klient: Dzień dobry.';
  const reader = {
    capture: async () => ({
      ok: true,
      sourceId: 's1',
      capturedAt: clockMs,
      restore: { panel: 'not_needed' },
      effects: { clipboard: 'untouched' },
      notices: [],
      text
    }),
    verify: async () => ({ ok: true })
  };
  const auto = createAutoSuggestions({
    reader,
    generate: async () => {
      text = 'Klient: Dzień dobry.\nKlient: Jednak zostańmy przy starym terminie.';
      return { ok: true, text: 'Przestarzała odpowiedź', attempted: true };
    },
    canRead: () => true,
    emit: ev => events.push(ev),
    now: () => clockMs,
    setTimer: fn => { scheduled = fn; return 1; },
    clearTimer: () => { scheduled = null; },
    meetingIdentity: { current: () => null, resolve: () => ({ meetingId: 'ff-m1', epoch: 1 }) }
  });
  assert.equal(auto.start({ token: '0123456789abcdef0123456789abcdef', seconds: 30, paid: true, confirm: true }), true);
  const runNext = async () => { const fn = scheduled; scheduled = null; clockMs += 30000; if (fn) await fn(); };
  await runNext();
  text += '\nKlient: Czy możemy zmienić termin wdrożenia?';
  await runNext();
  const offer = events.find(e => e.type === 'auto.offer');
  assert.ok(offer, 'expected offer');
  await auto.accept(offer.offerId);
  auto.stop('done');
  assert.equal(events.filter(e => e.type === 'auto.suggestion').length, 0);
  assert.ok(events.some(e => e.type === 'auto.offer.rejected' && e.offerId === offer.offerId && e.reason === 'source_corrected'));
});
