import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';

test('desktop truncation respects UTF-16 limits without splitting a surrogate pair', () => {
  const session = new DesktopSession();
  assert.equal(session.update('😀' + 'a'.repeat(2999)), true);
  const snapshot = session.safeSnapshot({ maxChars: 3000 }).snapshot;
  assert.equal(snapshot.text, 'a'.repeat(2999));
  session.update('😀ż');
  assert.equal(session.safeSnapshot({ maxChars: 2 }).snapshot.text, 'ż');
});

test('desktop context stays in memory and empty context never generates', async () => {
  const session = new DesktopSession();
  let calls = 0;
  const service = new ManualHintService({session, enabled:true, cooldownMs:0,
    generate: async ({context}) => { calls++; assert.equal(context, 'Zażółć gęślą'); return 'Odpowiedź'; }});
  assert.equal((await service.request()).code, 'empty_context');
  assert.equal(session.update('  '), false);
  assert.equal(calls, 0);
  assert.equal(session.update('Zażółć gęślą'), true);
  assert.equal((await service.request()).hint.shortAnswer, 'Odpowiedź');
  assert.equal(calls, 1);
  session.clear();
  assert.equal(session.safeSnapshot().snapshot.text, '');
  assert.equal((await service.request()).code, 'empty_context');
  assert.equal(calls, 1);
  session.stop();
  assert.equal(session.safeSnapshot().ok, false);
});

test('a changed desktop snapshot invalidates a pending response', async () => {
  const session = new DesktopSession();
  session.update('Pierwszy fragment');
  let finish;
  const service = new ManualHintService({session, enabled:true, cooldownMs:0,
    generate: () => new Promise(resolve => { finish = resolve; })});
  const pending = service.request();
  assert.equal((await service.request()).code, 'busy');
  session.update('Nowy fragment');
  finish('Odpowiedź');
  assert.equal((await pending).code, 'stale_context');
});

test('cancellation prevents a late desktop response from being used', async () => {
  const session = new DesktopSession();
  session.update('Tekst testowy');
  let finish;
  const service = new ManualHintService({session, enabled:true, cooldownMs:0,
    generate: () => new Promise(resolve => { finish = resolve; })});
  const pending = service.request();
  assert.equal(service.cancel(), true);
  finish('Spóźniona odpowiedź');
  assert.equal((await pending).code, 'cancelled');
});
