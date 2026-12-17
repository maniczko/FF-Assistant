import test from 'node:test';
import assert from 'node:assert/strict';
import { createHintPolicy, topicKey, similarity } from '../live/hint-policy.mjs';
import { createAutoTriggerPipeline } from '../live/auto-trigger-pipeline.mjs';
import { replayConversation } from './live-replay-helper.mjs';

const P2 = ['Ja', 'Klient'];
const T = (turnId, text, extra = {}) => ({ turnId, text, speakerLabel: 'Klient', isSelf: false, continuationOf: null, ...extra });
const AUTO = { intent: 'question', trigger: 'auto' };
const OFFER = { intent: 'question', trigger: 'offer' };

test('FF-115 LC-Q17: a question to the user streamed in pieces fires exactly one hint, after the turn ends', () => {
  const r = replayConversation([
    { speaker: 'Klient', text: 'Dzień dobry, zaczynamy od harmonogramu projektu na ten kwartał.', at: 0 },
    { speaker: 'Klient', text: 'Czy możemy przesunąć termin wdrożenia drugiego etapu o dwa tygodnie?', at: 6 }
  ], { participants: P2 });
  assert.equal(r.starts.length, 1);
  const start = r.starts[0];
  const lastChunkMs = Math.round((6 + 10 * 0.35) * 1000 + 400); // 10 words x 0.35 s + 400 ms latency
  assert.ok(start.t >= lastChunkMs + 900, `started ${start.t} ms, only after the turn went quiet (last chunk ${lastChunkMs} ms)`);
  assert.match(start.context, /drugiego etapu o dwa tygodnie\?$/, 'generator gets the complete question, not a partial');
  assert.equal(r.delivered.length, 1);
  assert.equal(r.maxConcurrent, 1);
});

test('FF-115 LC-Q22: 10 questions in quick succession -> single-flight, cooldown, queue of one, 0 overlapping answers', () => {
  const qs = ['Kiedy będzie gotowa wycena modułu płatności?', 'Kto zatwierdza budżet na drugi etap?', 'Ile osób będzie w zespole wdrożeniowym?',
    'Czy migracja danych zmieści się w marcu?', 'Jak wygląda plan testów akceptacyjnych?', 'Gdzie trzymamy dokumentację integracji?',
    'Dlaczego dostawca odrzucił naszą propozycję umowy?', 'Kiedy dostaniemy dostęp do środowiska testowego?',
    'Czy licencje obejmują również zespół w Krakowie?', 'Jaki jest koszt utrzymania po wdrożeniu?'];
  const script = qs.map((text, i) => ({ speaker: 'Klient', text, at: i * 4, dur: 2.5 }));
  const r = replayConversation(script, { participants: P2, genLatencyMs: 3000 });
  assert.equal(r.maxConcurrent, 1, 'never two hints generating at once');
  assert.ok(r.starts.length >= 2 && r.starts.length <= 3, `starts=${r.starts.length}`);
  for (let i = 1; i < r.starts.length; i++) assert.ok(r.starts[i].t - r.starts[i - 1].t >= 20_000, 'cooldown 20 s between automatic hints');
  const stats = r.pipeline.stats();
  assert.ok(stats.drop_superseded >= 6, 'older queued questions are replaced by the newest one');
  const shown = r.log.filter(a => a.type === 'hint.done' && a.deliver).length;
  const invalidated = r.invalidations.filter(a => a.reason === 'superseded').length;
  assert.equal(shown - invalidated, 1, 'at most one hint is visible at the end');
  assert.equal(r.starts.at(-1).turnId, r.log.filter(a => a.type === 'hint.queued').at(-1).turnId, 'the newest question wins the queue');
});

test('FF-115 LC-Q12/Q20: repeats are deduplicated; an hour of talk without questions stays silent', () => {
  const rep = replayConversation([
    { speaker: 'Klient', text: 'Czy możemy przesunąć termin wdrożenia o tydzień?', at: 0 },
    { speaker: 'Ja', text: 'Sprawdzę to z zespołem i wrócę z odpowiedzią.', at: 25 },
    { speaker: 'Klient', text: 'Czyli możemy przesunąć ten termin wdrożenia o tydzień?', at: 40 },
    { speaker: 'Klient', text: 'Przesuniemy termin wdrożenia o tydzień?', at: 70 }
  ], { participants: P2 });
  assert.equal(rep.starts.length, 1);
  assert.equal(rep.drops.filter(d => d.reason === 'duplicate').length, 2);

  const different = replayConversation([
    { speaker: 'Klient', text: 'Czy możemy przesunąć termin wdrożenia o tydzień?', at: 0 },
    { speaker: 'Klient', text: 'Czy możemy przesunąć termin wdrożenia o trzy tygodnie?', at: 40 }
  ], { participants: P2 });
  assert.equal(different.starts.length, 2, 'a different number is a different question');

  const lines = ['Wczoraj skończyliśmy migrację bazy klientów.', 'Zespół pracował nad raportem kwartalnym.', 'Wyniki sprzedaży są zgodne z planem.',
    'Testy obciążeniowe przeszły bez większych problemów.', 'Dokumentacja jest już w repozytorium.', 'Kiedy skończymy przegląd, wyślę podsumowanie.',
    'Co do budżetu, zostaje bez zmian.', 'To jest dobre rozwiązanie, prawda?', 'Jak tam weekend?', 'No i to by było na tyle z mojej strony.'];
  const script = [];
  for (let t = 0, i = 0; t < 3600; t += 9, i++) script.push({ speaker: i % 3 === 0 ? 'Ja' : 'Klient', text: lines[i % lines.length], at: t, dur: 3 });
  const hour = replayConversation(script, { participants: P2 });
  assert.equal(hour.starts.length, 0);
  assert.equal(hour.offers.length, 0);
  assert.equal(hour.log.filter(a => a.type === 'hint.queued').length, 0);
});

test('FF-115 validity: expiry, revised question while generating, late result, echo of our own hint', () => {
  let now = 0;
  const p = createHintPolicy({ now: () => now });
  const s1 = p.consider(T('t1', 'Kiedy będzie gotowa wycena modułu płatności?'), AUTO);
  assert.equal(s1.action, 'start');
  now = 2000;
  assert.equal(p.complete(s1.jobId, { hintText: 'Wycena modułu płatności będzie gotowa w piątek.' }).deliver, true);
  now = 2000 + 89_000;
  assert.deepEqual(p.tick().invalidate, []);
  now = 2000 + 90_000;
  assert.deepEqual(p.tick().invalidate.map(x => x.reason), ['expired'], 'hint is stale after 90 s');

  // echo: someone (or the speakers) repeats our hint -> no new trigger
  now = 30_000;
  const p2 = createHintPolicy({ now: () => now });
  const a = p2.consider(T('a', 'Kto zatwierdza budżet na drugi etap?'), AUTO);
  p2.complete(a.jobId, { hintText: 'Budżet drugiego etapu zatwierdza komitet sterujący do końca miesiąca.' });
  now = 60_000;
  const echo = p2.consider(T('b', 'Budżet drugiego etapu zatwierdza komitet sterujący do końca miesiąca?', { speakerLabel: null }), AUTO);
  assert.deepEqual([echo.action, echo.reason], ['drop', 'echo_of_hint']);

  // revision of the source question while the answer is being generated
  const pipeline = createAutoTriggerPipeline({ selfSpeakerLabels: ['Ja'], participants: P2, mode: 'auto' });
  pipeline.ingest({ chunkId: 'q', speakerLabel: 'Klient', text: 'Czy możemy przesunąć termin o tydzień?', startSeconds: 0, endSeconds: 2 }, 2000);
  const [started] = pipeline.poll(3000).filter(x => x.type === 'hint.start');
  assert.ok(started);
  const actions = pipeline.ingest({ chunkId: 'q', speakerLabel: 'Klient', text: 'Czy możemy przesunąć termin o dwa tygodnie?', startSeconds: 0, endSeconds: 2.4 }, 3500);
  assert.deepEqual(actions.filter(x => x.type === 'hint.cancel').map(x => [x.jobId, x.reason]), [[started.jobId, 'source_revised']]);
  const restarted = actions.find(x => x.type === 'hint.start');
  assert.ok(restarted && restarted.jobId !== started.jobId, 'regenerated for the corrected question without waiting for cooldown');
  assert.match(restarted.context, /dwa tygodnie/);
  const late = pipeline.complete(started.jobId, { ok: true }, 5000);
  assert.deepEqual([late.deliver, late.reason], [false, 'stale_job'], 'the answer to the old wording is never shown');
});

test('FF-115: afterthought replaces the hint, offers obey their own budget, own speech never triggers', () => {
  let now = 0;
  const p = createHintPolicy({ now: () => now });
  const s = p.consider(T('t1', 'Wyślesz mi raport?'), AUTO);
  now = 1500;
  const after = p.consider(T('t2', 'Ten z zeszłego tygodnia o kosztach chmury.', { continuationOf: 't1' }), AUTO);
  assert.equal(after.action, 'start');
  assert.deepEqual(after.cancel.map(c => c.jobId), [s.jobId]);

  now = 100_000;
  const q = createHintPolicy({ now: () => now, maxOffersPerWindow: 3 });
  const res = ['Kto prowadzi integrację z bankiem?', 'Jaki jest termin odbioru dokumentacji?', 'Ile kosztuje dodatkowa licencja?', 'Gdzie jest repozytorium testów?']
    .map((text, i) => { now = 100_000 + i * 30_000; return q.consider(T(`o${i}`, text), OFFER); });
  assert.deepEqual(res.map(r => r.action), ['offer', 'offer', 'offer', 'drop']);
  assert.equal(res[3].reason, 'offer_budget');
  // FF-116: offers have their own budget; a spent offer budget does not block an automatic hint.
  now += 30_000;
  assert.equal(q.consider(T('o9', 'Wyślesz mi umowę do piątku?'), AUTO).action, 'start');
  // …and automatic hints do not use up the offer budget.
  now = 0;
  const b = createHintPolicy({ now: () => now, maxOffersPerWindow: 1 });
  for (const [i, text] of ['Wyślesz mi raport kosztów?', 'Przygotujesz prezentację dla zarządu?'].entries()) {
    now = i * 60_000;
    const s = b.consider(T(`a${i}`, text), AUTO);
    assert.equal(s.action, 'start');
    b.complete(s.jobId, { ok: true });
  }
  now = 130_000;
  assert.equal(b.consider(T('b1', 'Kto prowadzi integrację z bankiem?'), OFFER).action, 'offer');

  assert.equal(createHintPolicy().consider(T('x', 'Czy to działa?', { isSelf: true }), AUTO).reason, 'own_speech');
  assert.ok(similarity(topicKey('Czy możemy przesunąć termin o tydzień?'), topicKey('Przesuniemy termin o tydzień?')) >= 0.6);
  assert.ok(similarity(topicKey('Termin 12 marca'), topicKey('Termin 19 marca')) < 1);
});

test('FF-115: an afterthought re-runs the hint on the merged question; a second question does not', () => {
  const r = replayConversation([
    { speaker: 'Klient', text: 'Wyślesz mi raport?', at: 0, dur: 1 },
    { speaker: 'Klient', text: 'Ten z zeszłego tygodnia o kosztach chmury.', at: 2.6, dur: 2 }
  ], { participants: P2, genLatencyMs: 4000 });
  assert.equal(r.starts.length, 2);
  assert.deepEqual(r.cancels.map(c => [c.jobId, c.reason]), [[r.starts[0].jobId, 'source_revised']]);
  assert.match(r.starts[1].context, /Wyślesz mi raport\?\nKlient: Ten z zeszłego tygodnia/);
  assert.equal(r.delivered.length, 1);

  const two = replayConversation([
    { speaker: 'Klient', text: 'Wyślesz mi raport?', at: 0, dur: 1 },
    { speaker: 'Klient', text: 'I kto zatwierdza budżet na drugi etap?', at: 2.6, dur: 2 }
  ], { participants: P2, genLatencyMs: 4000 });
  assert.equal(two.cancels.length, 0, 'a new question does not cancel the first answer');
  assert.equal(two.starts.length, 2);
  assert.ok(two.starts[1].t - two.starts[0].t >= 20_000, 'the second question waits for the cooldown');
});

test('FF-115 LC-Q21: pause cancels work and analyses nothing; stop forgets history', () => {
  const pipeline = createAutoTriggerPipeline({ selfSpeakerLabels: ['Ja'], participants: P2, mode: 'auto' });
  pipeline.ingest({ chunkId: 'a', speakerLabel: 'Klient', text: 'Kto zatwierdza budżet na drugi etap?', startSeconds: 0, endSeconds: 2 }, 2000);
  const [s] = pipeline.poll(3000).filter(x => x.type === 'hint.start');
  const paused = pipeline.pause();
  assert.deepEqual(paused.cancel.map(c => c.jobId), [s.jobId]);
  assert.equal(pipeline.complete(s.jobId, { ok: true }, 4000).deliver, false);
  assert.deepEqual(pipeline.ingest({ chunkId: 'b', speakerLabel: 'Klient', text: 'Ile osób będzie w zespole?', startSeconds: 3, endSeconds: 5 }, 5000), []);
  assert.deepEqual(pipeline.poll(9000), [], 'nothing is analysed while paused');
  pipeline.resume();
  pipeline.ingest({ chunkId: 'c', speakerLabel: 'Klient', text: 'Kto zatwierdza budżet na drugi etap?', startSeconds: 40, endSeconds: 42 }, 42_000);
  assert.equal(pipeline.poll(43_000).filter(x => x.type === 'trigger.dropped' && x.reason === 'duplicate').length, 1, 'pause keeps dedupe history');
  pipeline.stop();
  pipeline.ingest({ chunkId: 'd', speakerLabel: 'Klient', text: 'Kto zatwierdza budżet na drugi etap?', startSeconds: 50, endSeconds: 52 }, 52_000);
  assert.equal(pipeline.poll(53_000).filter(x => x.type === 'hint.start').length, 1, 'after stop the same question is new again');
});
