// FF-134: fallback when the AI provider is not available (LC-Q36: controlled degradation, no invisible AI calls).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {rateLimitErrorCode, toAiErrorCode, isPermanentAiFailure, PERMANENT_AI_CODES, TRANSIENT_AI_CODES} from '../live/api-availability.mjs';
import {createOpenAIHintGenerator} from '../live/openai-hint-client.mjs';
import {createAutoSuggestions} from '../live/auto-suggestions.mjs';

test('FF-134: a 429 is a rate limit unless the body says the credit is gone; the body never leaks', async () => {
  const res = body => new Response(body, {status: 429});
  assert.equal(await rateLimitErrorCode(res('{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')), 'openai_quota_exhausted');
  assert.equal(await rateLimitErrorCode(res('{"error":{"code":"rate_limit_exceeded"}}')), 'openai_rate_limited');
  assert.equal(await rateLimitErrorCode({text: async () => { throw Error('socket'); }}), 'openai_rate_limited');
  assert.equal(await rateLimitErrorCode(null), 'openai_rate_limited');
  // Only the first 4 KiB are inspected.
  assert.equal(await rateLimitErrorCode(res('x'.repeat(5000) + 'insufficient_quota')), 'openai_rate_limited');
  assert.deepEqual(['openai_unauthorized', 'openai_quota_exhausted', 'openai_rate_limited', 'openai_timeout', 'boom'].map(m => toAiErrorCode(m)),
    ['ai_unauthorized', 'ai_quota_exhausted', 'ai_rate_limited', 'ai_timeout', 'ai_unavailable']);
  assert.ok(PERMANENT_AI_CODES.every(isPermanentAiFailure) && !TRANSIENT_AI_CODES.some(isPermanentAiFailure));
});

test('FF-134: the OpenAI client reports exhausted credit separately, streaming and not', async () => {
  const quota = '{"error":{"type":"insufficient_quota","code":"insufficient_quota"}}';
  for (const onDelta of [undefined, () => {}]) {
    const gen = createOpenAIHintGenerator({apiKey: 'sk-test-quota', fetchImpl: async () => new Response(quota, {status: 429})});
    await assert.rejects(() => gen({context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta}), {message: 'openai_quota_exhausted'});
    const rl = createOpenAIHintGenerator({apiKey: 'sk-test-quota', fetchImpl: async () => new Response('{}', {status: 429})});
    await assert.rejects(() => rl({context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta}), {message: 'openai_rate_limited'});
  }
  const pj = createOpenAIHintGenerator({apiKey: 'sk-test-quota', fetchImpl: async () => new Response(quota, {status: 429})});
  await assert.rejects(() => pj.postJson({body: {input: 'x'}}), {message: 'openai_quota_exhausted'});
  const pjRl = createOpenAIHintGenerator({apiKey: 'sk-test-quota', fetchImpl: async () => new Response('{}', {status: 429})});
  await assert.rejects(() => pjRl.postJson({body: {input: 'x'}}), {message: 'openai_rate_limited'});
  const sse = createOpenAIHintGenerator({apiKey: 'sk-test-quota', fetchImpl: async () => new Response(
    'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"insufficient_quota"}}}\n\n',
    {status: 200, headers: {'content-type': 'text/event-stream'}})});
  await assert.rejects(() => sse({context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {}}), {message: 'openai_quota_exhausted'});
});

function fixture(generate) {
  let queued, clock = 10000, calls = 0;
  const events = [];
  const frame = {ok: true, sourceId: 'source1', meetingHint: 'meeting012', text: 'Początek spotkania.', restore: {panel: 'not_needed'}, effects: {clipboard: 'untouched'}};
  const auto = createAutoSuggestions({now: () => clock, emit: e => events.push(e), canRead: () => true,
    setTimer: fn => { queued = fn; return 1; }, clearTimer: () => { queued = null; },
    reader: {capture: async () => ({...frame, capturedAt: clock}), verify: async () => ({ok: true})},
    generate: async args => { calls++; return generate(args); }});
  const tick = async line => { if (line) frame.text += '\n' + line; clock += 60000; const fn = queued; queued = null; await fn?.(); };
  return {auto, events, tick, get calls() { return calls; }, get scheduled() { return Boolean(queued); }};
}

test('FF-134: a key or account that cannot work stops AI suggestions for good and offers the local mode', async () => {
  for (const code of PERMANENT_AI_CODES) {
    const f = fixture(async () => ({ok: false, code, attempted: true}));
    f.auto.start({token: 'a'.repeat(32), seconds: 60, paid: true});
    await f.tick();
    await f.tick('Mamy ryzyko opóźnienia dostawy serwerów.');
    assert.equal(f.calls, 1);
    assert.deepEqual(f.events.at(-1), {type: 'auto.status', token: 'a'.repeat(32), state: 'off', reason: code, fallback: 'local'});
    // Nothing more is tried in the background: no timer, no call on later speech, resume does nothing.
    assert.equal(f.scheduled, false);
    await f.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
    assert.equal(f.auto.resume(), false);
    assert.equal(f.calls, 1, code);
    // The local mode (no AI) can be started right away.
    assert.equal(f.auto.start({token: 'b'.repeat(32), seconds: 60, paid: false}), true);
  }
});

test('FF-134: a rate limit or outage only pauses; nothing is sent while paused', async () => {
  for (const code of TRANSIENT_AI_CODES) {
    const f = fixture(async () => ({ok: false, code, attempted: true}));
    f.auto.start({token: 'a'.repeat(32), seconds: 60, paid: true});
    await f.tick();
    await f.tick('Mamy ryzyko opóźnienia dostawy serwerów.');
    const last = f.events.at(-1);
    assert.deepEqual([last.state, last.reason, 'fallback' in last], ['paused', code, false]);
    await f.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
    assert.equal(f.calls, 1, code);
  }
});

test('FF-134: a permanent failure after clicking an offer also stops AI suggestions', async () => {
  const f = fixture(async () => ({ok: false, code: 'ai_quota_exhausted', attempted: true}));
  f.auto.start({token: 'a'.repeat(32), seconds: 60, paid: true, confirm: true, offerTtlMs: 120000});
  await f.tick();
  await f.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
  const offer = f.events.find(e => e.type === 'auto.offer');
  await f.auto.accept(offer.offerId);   // the click is accepted; the request then fails
  const tail = f.events.slice(-2).map(e => [e.type, e.reason, e.fallback]);
  assert.deepEqual(tail, [['auto.offer.rejected', 'ai_quota_exhausted', undefined], ['auto.status', 'ai_quota_exhausted', 'local']]);
  await f.tick('Ryzyko opóźnienia dostawy serwerów.');
  assert.equal(f.events.filter(e => e.type === 'auto.offer').length, 1, 'no new offers after the stop');
});

test('FF-134: the desktop UI explains the stop in plain Polish and points to the local mode', () => {
  const ui = readFileSync(new URL('../../apps/desktop-windows-test/LiveManualUi.ps1', import.meta.url), 'utf8');
  for (const needle of ["[string]$msg.fallback -ceq 'local'", 'Sugestie z AI wyłączone, nic więcej nie jest wysyłane.', 'sugestie lokalne (bez AI)',
    "ai_quota_exhausted = 'Na koncie OpenAI skończyły się środki.", "'ai_quota_exhausted','ai_rate_limited'", 'Wznów je, gdy usługa wróci.'])
    assert.ok(ui.includes(needle), 'missing in LiveManualUi.ps1: ' + needle);
});
