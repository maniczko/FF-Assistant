// FF-117: fully automatic text suggestions (profile level 'Automatycznie') with safeguards.
// LC-Q17..Q22: one trigger per turn to the user, none for rhetorical/other-person questions, cautious on overlap or
// unknown speaker, no spam in a conversation without questions, Pause stops analysis, cooldown + single-flight.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAutoSuggestions, autoConfident} from '../live/auto-suggestions.mjs';
import {createLiveControls} from '../live/live-controls.mjs';
import {evaluateAppSuggestions, SUITES} from '../live/eval-app-suggestions.mjs';

const AUTO = {categories: {question: {level: 'auto'}, risk: {level: 'auto'}, action: {level: 'auto'}, conflict: {level: 'auto'}, reply: {level: 'auto'}}};

function fixture({generate, ...opts} = {}) {
  let queued, clock = 10000;
  const events = [], calls = [];
  const frame = {ok: true, sourceId: 's1', meetingHint: 'meeting117', text: 'Początek spotkania.', speakers: [], restore: {panel: 'not_needed'}, effects: {clipboard: 'untouched'}};
  const auto = createAutoSuggestions({now: () => clock, emit: e => events.push(e), canRead: () => true,
    setTimer: fn => { queued = fn; return 1; }, clearTimer: () => { queued = null; },
    reader: {capture: async () => ({...frame, speakers: [...frame.speakers], capturedAt: clock}), verify: async () => ({ok: true})},
    generate: generate || (async args => { calls.push(args); return {ok: true, text: 'Odpowiedz: w piątek.', attempted: true}; })});
  auto.start({token: 'a'.repeat(32), seconds: 60, paid: true, offerTtlMs: 600000, profile: AUTO, selfNames: ['Iwo'], ...opts});
  // Each line is [speaker, text]; speaker null = not shown on screen.
  const say = async (...lines) => {
    for (const [who, text] of lines) { frame.text += '\n' + text; if (who) frame.speakers.push([who, text]); }
    clock += 60000; const fn = queued; queued = null; await fn?.();
  };
  return {auto, events, calls, frame, say, advance: ms => { clock += ms; },
    cards: () => events.filter(e => e.type === 'auto.suggestion'), offers: () => events.filter(e => e.type === 'auto.offer')};
}

test('LC-Q17: a question to the user from a known speaker - exactly one automatic suggestion', async () => {
  const f = fixture();
  await f.say();
  await f.say(['Anna Kowalska', 'Iwo, kiedy możesz wysłać ofertę?']);
  assert.equal(f.calls.length, 1);
  assert.equal(f.cards().length, 1);
  // The same turn seen again in later captures does not fire again.
  await f.say(); await f.say();
  assert.equal(f.calls.length, 1);
  assert.equal(f.offers().length, 0);
});

test('LC-Q18: rhetorical questions and questions to someone else - no automatic request', async () => {
  const f = fixture();
  await f.say();
  await f.say(['Anna Kowalska', "Who doesn't love a good deadline?"]);
  await f.say(['Anna Kowalska', 'Marek, kiedy wyślesz specyfikację?']);
  await f.say(['Iwo', 'Kiedy dostaniemy raport z testów?']);
  assert.equal(f.calls.length, 0, 'nothing sent without a click');
  assert.ok(f.offers().every(o => o.reason === 'low_confidence'), 'at most a discreet offer');
});

test('LC-Q19: unknown speaker or a question without a clear addressee - an offer, never sent at once', async () => {
  const f = fixture();
  await f.say();
  await f.say([null, 'Iwo, kiedy możesz wysłać ofertę?']);
  assert.equal(f.calls.length, 0);
  assert.equal(f.offers().at(-1).reason, 'low_confidence');
  assert.equal(autoConfident('Iwo, kiedy możesz wysłać ofertę?', {speaker: null, selfNames: ['Iwo']}), false);
  assert.equal(autoConfident('Iwo, kiedy możesz wysłać ofertę?', {speaker: 'Iwo', selfNames: ['Iwo']}), false, 'own speech');
  assert.equal(autoConfident('Kiedy dostaniemy raport z testów bezpieczeństwa?', {speaker: 'Anna', selfNames: ['Iwo'], participants: ['Anna', 'Marek']}), false, 'no addressee');
  // An unfinished line (the reader has no proof the turn is closed) stays an offer.
  for (const cut of ['Iwo, możesz', 'Iwo, czy możesz potwierdzić termin,', 'Iwo, potwierdź termin do piątku', 'Iwo, kiedy wyślesz ofertę'])
    assert.equal(autoConfident(cut, {speaker: 'Anna', selfNames: ['Iwo']}), false, cut);
  assert.equal(autoConfident('Iwo, czy możesz potwierdzić termin?', {speaker: 'Anna', selfNames: ['Iwo']}), true, 'complete question');
  const g = fixture();
  await g.say();
  await g.say(['Anna', 'Iwo, czy możesz potwierdzić termin,']);
  assert.equal(g.calls.length, 0);
  assert.equal(g.offers().at(-1).reason, 'low_confidence');
});

test('LC-Q20: a long conversation without questions - no requests, no notifications', async () => {
  const f = fixture();
  await f.say();
  const lines = ['Wczoraj skończyliśmy migrację bazy.', 'Testy przeszły na stagingu.', 'Klient był zadowolony z demo.',
    'Następny sprint zaczynamy w poniedziałek.', 'Dokumentacja jest w repozytorium.', 'Zespół pracuje zdalnie w tym tygodniu.'];
  for (let i = 0; i < 30; i++) await f.say(['Anna Kowalska', lines[i % lines.length] + ' (' + i + ')']);
  assert.equal(f.calls.length, 0);
  assert.equal(f.cards().length, 0);
});

test('LC-Q21: Pause / Stop - no new analysis, the running stream is aborted, nothing arrives after Stop', async () => {
  let release, seenSignal;
  const f = fixture({generate: async ({signal}) => { seenSignal = signal; await new Promise(r => { release = r; }); return {ok: true, text: 'Za późno', attempted: true}; }});
  await f.say();
  const running = f.say(['Anna Kowalska', 'Iwo, kiedy możesz wysłać ofertę?']);
  await new Promise(r => setImmediate(r));
  assert.ok(seenSignal && !seenSignal.aborted, 'request in flight');
  f.auto.stop();
  assert.equal(seenSignal.aborted, true, '0 active streams after stop');
  release(); await running;
  assert.equal(f.cards().length, 0, 'a late answer is dropped');
  // Pause Live (FF-125) holds the loop: new questions are not analysed.
  const g = fixture();
  const c = createLiveControls({auto: g.auto});
  await g.say();
  c.pause();
  await g.say(['Anna Kowalska', 'Iwo, kiedy możesz wysłać ofertę?']);
  assert.equal(g.calls.length, 0);
  c.resume();
  await g.say();   // the first capture after resume is a new baseline: speech from the pause is not analysed
  await g.say(['Anna Kowalska', 'Iwo, a jaka jest cena za licencję?']);
  assert.equal(g.calls.length, 1);
});

test('LC-Q22: ten questions in a short time - cooldown, single-flight, no overlapping answers, a session cap', async () => {
  let inFlight = 0, maxInFlight = 0;
  const calls = [];
  const f = fixture({autoCooldownMs: 90000, maxAuto: 2, generate: async args => {
    calls.push(args); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(r => setTimeout(r, 5)); inFlight--; return {ok: true, text: 'OK', attempted: true}; }});
  await f.say();
  const qs = ['kiedy wyślesz ofertę', 'jaka jest cena licencji', 'kto prowadzi wdrożenie', 'ile trwa szkolenie', 'czy jest SLA',
    'kiedy demo', 'jaki jest zakres', 'czy macie referencje', 'kiedy podpiszemy umowę', 'jak wygląda wsparcie'];
  // Ten questions in one capture: one automatic suggestion, the rest stays on screen.
  await f.say(...qs.map(q => ['Anna Kowalska', 'Iwo, ' + q + '?']));
  assert.equal(calls.length, 1);
  // Next question inside the cooldown: an offer, not a second request.
  await f.say(['Anna Kowalska', 'Iwo, a co z gwarancją?']);
  assert.equal(calls.length, 1);
  assert.equal(f.offers().at(-1).reason, 'cooldown');
  // After the cooldown a new question goes out; the cap stops automatic sending for the session.
  f.advance(90000);
  await f.say(['Anna Kowalska', 'Iwo, jaki jest termin płatności?']);
  assert.equal(calls.length, 2);
  f.advance(90000);
  await f.say(['Anna Kowalska', 'Iwo, kto podpisze umowę?']);
  assert.equal(calls.length, 2, 'cap of 2 automatic requests in this session');
  assert.equal(f.offers().at(-1).reason, 'auto_limit');
  assert.equal(maxInFlight, 1, 'never two requests at once');
});

test('FF-117 measurement: no automatic send on a non-question in any suite; the rest of the questions stay offers', () => {
  const rows = SUITES.map(file => evaluateAppSuggestions(file, {gate: 'auto'}));
  // Measured 2026-12-18: 0/47, 0/19, 0/25 on 'none'; sent at once 6/60, 2/21, 1/20 questions to the user.
  for (const r of rows) assert.equal(r.noise, 0, `${r.file}: automatic send on 'none' ${r.noisy.join(',')}`);
  assert.ok(rows.every(r => r.reached >= 1), 'the automatic path is reachable on every suite');
  assert.ok(rows.every(r => r.reached / r.toUser <= 0.25), 'full auto stays the exception; the classifier keeps the rest as offers');
});