import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { createAdHocCommand } from '../live/commands.mjs';

const options = { commandId: 'adhoc', commandOverride: createAdHocCommand('fixture', {useNotion:true}) };
const context = {ok:true, status:'matched', indexVersion:1, snippets:[]};
const status = r => [r.ok, r.code ?? null, r.jobId ?? null, Object.hasOwn(r, 'hint')];
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
function fixture(generate, resolveContextForPrompt, overrides = {}) {
  const session = new DesktopSession();
  session.update('fixture');
  const service = new ManualHintService({session, generate, clock:()=>1000, cooldownMs:0, enabled:true,
    origin:'synthetic-fixture-only', notionService:{resolveContextForPrompt, getIndexVersion:()=>1}, ...overrides});
  return {session, service};
}

test('double trigger is busy during context preparation and cannot overrun quota', async () => {
  const wait = deferred();
  let generated = 0, lookups = 0, accepted = 0;
  const {service} = fixture(async () => { generated++; return 'ok'; }, () => { lookups++; return wait.promise; }, {maxRequests:1});
  const opt = {...options, onAccepted:()=>{accepted++;}};
  const first = service.request(opt);
  const second = service.request(opt);
  wait.resolve(context);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.deepEqual(status(b), [false, 'busy', null, false]);
  assert.deepEqual([lookups, accepted, generated, service.stats.requests], [1, 1, 1, 1]);
  assert.equal((await service.request()).code, 'quota_exceeded');
});

for (const action of ['cancel', 'stop']) {
  test(`${action} during preparation suppresses acceptance even if lookup finishes late`, async () => {
    const wait = deferred();
    let generated = 0, accepted = 0, signal;
    const {service} = fixture(async () => { generated++; return 'ok'; }, o => { signal = o.signal; return wait.promise; });
    const pending = service.request({...options, onAccepted:()=>{accepted++;}});
    service[action]();
    wait.resolve(context);
    assert.deepEqual(status(await pending), [false, 'cancelled', null, false]);
    assert.equal(signal.aborted, true);
    assert.deepEqual([accepted, generated, service.stats.requests, service.stats.active], [0, 0, 0, false]);
    const retry = await service.request();
    if (action === 'stop') assert.equal(retry.code, 'ai_disabled');
    else assert.equal(retry.ok, true);
  });
}

const turn = () => new Promise(resolve => setImmediate(resolve));
function observe(promise) {
  const state = { result: 'pending' };
  promise.then(r => { state.result = status(r); }, () => { state.result = 'rejected'; });
  return state;
}

for (const [action, tail] of [['cancel', 'never'], ['stop', 'never'], ['external', 'never'],
  ['cancel', 'resolve'], ['external', 'reject']]) {
  test(`${action} releases unpaid preparation without waiting for lookup (${tail})`, async () => {
    const old = deferred(), current = deferred(), external = new AbortController();
    let lookupSignal, oldAccepted = 0, oldGenerated = 0, newGenerated = 0, reserves = 0, settlements = 0;
    const {service} = fixture(o => {
      if (o.commandId === 'adhoc') { oldGenerated++; return 'old'; }
      newGenerated++; return current.promise;
    }, o => {
      lookupSignal = o.signal;
      return tail === 'never' ? new Promise(() => {}) : old.promise;
    }, {budgetGuard:{reserve:()=>({ok:true, reservationId:++reserves}), settle:()=>{settlements++; return true;}}});
    const first = observe(service.request({...options, signal:external.signal, onAccepted:()=>{oldAccepted++;}}));
    if (action === 'external') external.abort();
    else service[action]();
    const stopped = action === 'stop';
    const expectedNew = stopped ? 0 : 1;
    const retry = observe(service.request()); // Same turn, before any lookup result or cancellation continuation.
    await turn();
    assert.deepEqual(first.result, [false, 'cancelled', null, false]);
    assert.deepEqual(retry.result, stopped ? [false, 'ai_disabled', null, false] : 'pending');
    if (tail === 'resolve') old.resolve(context);
    if (tail === 'reject') old.reject(Error('fixture_late_rejection'));
    await turn();
    assert.equal(service.stats.active, !stopped);
    assert.equal(lookupSignal.aborted, true);
    assert.equal(getEventListeners(lookupSignal, 'abort').length, 0);
    assert.equal(getEventListeners(external.signal, 'abort').length, 0);
    assert.deepEqual([oldAccepted, oldGenerated, newGenerated, reserves, settlements], [0, 0, expectedNew, expectedNew, 0]);
    if (!stopped) {
      assert.deepEqual(status(await service.request()), [false, 'busy', null, false]);
      current.resolve('new');
      await turn();
      assert.deepEqual(retry.result, [true, null, null, true]);
      assert.equal(settlements, 1);
    }
    assert.equal(service.stats.active, false);
    assert.equal(service.stats.requests, expectedNew);
  });
}

test('preparation removes its abort listener when a lookup completes or rejects normally', async () => {
  for (const rejects of [false, true]) {
    let lookupSignal;
    const {service} = fixture(async () => 'ok', o => {
      lookupSignal = o.signal;
      if (rejects) throw Error('fixture_lookup_error');
      return context;
    });
    const request = service.request({...options, signal:new AbortController().signal});
    if (rejects) await assert.rejects(request, /fixture_lookup_error/);
    else assert.equal((await request).ok, true);
    assert.equal(getEventListeners(lookupSignal, 'abort').length, 0);
  }
});

test('a rejected lookup releases the preparation lock and preserves the original error', async () => {
  const wait = deferred();
  const {service} = fixture(async () => 'ok', () => wait.promise);
  const pending = service.request(options);
  const failure = Error('fixture_lookup_error');
  wait.reject(failure);
  await assert.rejects(pending, err => err === failure);
  assert.equal(service.stats.active, false);
  assert.equal(service.stats.requests, 0);
  assert.equal((await service.request()).ok, true);
});

test('clearing in-memory context suppresses the final hint; new context can generate', async () => {
  const wait = deferred();
  let generated = 0;
  const {session, service} = fixture(() => ++generated === 1 ? wait.promise : 'new');
  const pending = service.request();
  session.clear();
  wait.resolve('old');
  assert.deepEqual(status(await pending), [false, 'stale_context', 'manual-1', false]);
  assert.equal((await service.request()).code, 'empty_context');
  session.update('new fixture');
  assert.equal((await service.request()).ok, true);
  assert.equal(generated, 2);
});
