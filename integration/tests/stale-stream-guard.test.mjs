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
