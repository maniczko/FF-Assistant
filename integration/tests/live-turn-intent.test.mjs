import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TurnDetector, classifyEnding } from '../live/turn-detector.mjs';
import { classifyTurn, splitSentences } from '../live/intent-classifier.mjs';
import { TranscriptBuffer } from '../../modules/live-copilot/src/transcript-buffer.js';
import { normalizeBroadcast } from '../../modules/live-copilot/src/contracts.js';

const chunk = (chunkId, speakerLabel, text, startSeconds, endSeconds) => ({ chunkId, speakerLabel, text, startSeconds, endSeconds });
const closed = events => events.filter(e => e.type === 'turn.closed').map(e => e.turn);

test('FF-112: ending classes drive how long the detector waits for more speech', () => {
  assert.equal(classifyEnding('Czy możemy przesunąć termin?'), 'complete');
  assert.equal(classifyEnding('Czy możemy przesunąć termin'), 'neutral');
  assert.equal(classifyEnding('Chciałbym zapytać, czy'), 'incomplete');
  assert.equal(classifyEnding('So the question is, and'), 'incomplete');
  assert.equal(classifyEnding('Myślę, że…'), 'incomplete');
  assert.equal(classifyEnding('no więc yyy'), 'incomplete');

  const d = new TurnDetector();
  d.ingest(chunk('a', 'Klient', 'Czy możemy przesunąć termin?', 0, 2), 1000);
  assert.deepEqual(d.poll(1800), [], 'complete sentence: not closed before 900 ms of quiet');
  const [ev] = d.poll(1900);
  assert.equal(ev.turn.closedBy, 'silence');
  assert.equal(ev.turn.text, 'Czy możemy przesunąć termin?');

  const d2 = new TurnDetector();
  d2.ingest(chunk('a', 'Klient', 'Chciałbym zapytać, czy', 0, 2), 1000);
  assert.deepEqual(d2.poll(3500), [], 'incomplete ending waits up to 3 s');
  d2.ingest(chunk('b', 'Klient', 'możemy przesunąć termin o tydzień?', 2.2, 4), 3600);
  const [t] = closed(d2.poll(4500));
  assert.equal(t.text, 'Chciałbym zapytać, czy możemy przesunąć termin o tydzień?');
  assert.deepEqual(t.chunkIds, ['a', 'b']);
});

test('FF-112: speaker change closes the turn at once; overlap is flagged on both sides', () => {
  const d = new TurnDetector({ selfSpeakerLabels: ['Ja'] });
  d.ingest(chunk('a', 'Klient', 'Czy budżet się zmieni?', 0, 2), 1000);
  const [first] = closed(d.ingest(chunk('b', 'Ja', 'Nie, zostaje.', 2.3, 3.5), 1200));
  assert.equal(first.closedBy, 'speaker_change');
  assert.equal(first.overlap, false);
  const [mine] = closed(d.poll(3000));
  assert.equal(mine.isSelf, true);

  const o = new TurnDetector();
  o.ingest(chunk('a', 'Klient', 'Czy możemy to zamknąć dzisiaj, bo', 0, 3), 1000);
  const [a] = closed(o.ingest(chunk('b', 'Marek', 'Ja bym jeszcze poczekał', 2.0, 3.5), 1100));
  assert.equal(a.overlap, true, 'earlier speaker was interrupted');
  const [b] = closed(o.flush(1200));
  assert.equal(b.overlap, true, 'interrupting speaker overlaps too');
});

test('FF-112: corrections update the open turn, and revise a closed one only if the text changed', () => {
  const d = new TurnDetector();
  d.ingest(chunk('a', 'Klient', 'Czy możemy przesunąć termin', 0, 2), 1000);
  d.ingest(chunk('a', 'Klient', 'Czy możemy przesunąć termin wdrożenia?', 0, 2.5), 1700);
  assert.deepEqual(d.poll(2000), [], 'a correction resets the quiet timer');
  const [t] = closed(d.poll(2700));
  assert.equal(t.text, 'Czy możemy przesunąć termin wdrożenia?');

  assert.deepEqual(d.ingest(chunk('a', 'Klient', 'Czy możemy przesunąć termin wdrożenia?', 0, 2.5), 3000), [], 'identical repeat is ignored');
  const [rev] = d.ingest(chunk('a', 'Klient', 'Czy możemy przesunąć termin wdrożenia o dwa tygodnie?', 0, 3), 3200);
  assert.equal(rev.type, 'turn.revised');
  assert.equal(rev.turn.turnId, t.turnId);
  assert.equal(rev.turn.revision, 2);
  assert.match(rev.turn.text, /dwa tygodnie/);
});

test('FF-112: source gap, afterthought continuation, monologue cap, unknown speaker and reset', () => {
  const d = new TurnDetector();
  d.ingest(chunk('a', 'Klient', 'Wyślesz mi raport?', 0, 1.5), 1000);
  const [q] = closed(d.ingest(chunk('b', 'Klient', 'Ten z zeszłego tygodnia.', 3.3, 4.5), 1300));
  assert.equal(q.closedBy, 'silence', 'gap of 1.8 s on the source timeline closes the turn even without polling');
  const [after] = closed(d.flush(1400));
  assert.equal(after.continuationOf, q.turnId, 'an afterthought within 3 s links back');

  const m = new TurnDetector({ maxTurnSeconds: 20 });
  let ev = [];
  for (let i = 0; i < 12; i++) ev = ev.concat(m.ingest(chunk(`c${i}`, 'Klient', `Zdanie numer ${i} i`, i * 2, i * 2 + 1.9), 1000 + i * 10));
  const capped = closed(ev);
  assert.equal(capped.length, 1);
  assert.equal(capped[0].closedBy, 'max_length');

  const u = new TurnDetector();
  u.ingest(chunk('x', null, 'Kto to przygotuje?', 0, 1), 0);
  const [anon] = closed(u.poll(1000));
  assert.equal(anon.speakerKnown, false);
  assert.equal(anon.isSelf, false);

  u.ingest(chunk('y', 'Klient', 'Coś jeszcze', 2, 3), 1100);
  u.reset();
  assert.equal(u.openTurn, null);
  const after2 = u.ingest(chunk('x', null, 'Kto to przygotuje do piątku?', 0, 1), 1200);
  assert.deepEqual(after2, [], 'after reset an old chunk id is a fresh turn, not a revision');
});

test('FF-112: works on the real event shape via TranscriptBuffer (duplicates dropped, correction merged)', () => {
  const events = JSON.parse(readFileSync(new URL('../../modules/live-copilot/fixtures/demo-events.json', import.meta.url), 'utf8'));
  const buffer = new TranscriptBuffer({ meetingId: 'meeting-demo' });
  const d = new TurnDetector({ selfSpeakerLabels: ['Ja'] });
  const turns = [];
  let revisions = 0;
  const apply = evs => {
    for (const e of evs) {
      if (e.type === 'turn.closed') turns.push(e.turn);
      else { revisions++; turns[turns.findIndex(t => t.turnId === e.turn.turnId)] = e.turn; }
    }
  };
  // Arrival = source end + 300 ms latency; the correction of chunk "a" lands after the
  // first version already went quiet, so it must come back as a revision, not a new turn.
  events.forEach((raw, i) => {
    const r = buffer.ingest(raw);
    if (r.kind === 'duplicate') return;
    apply(d.ingest(normalizeBroadcast(raw, 'meeting-demo'), raw.end_time * 1000 + 300 + i));
  });
  apply(d.flush(99999));
  assert.equal(revisions, 1);
  assert.equal(turns[0].revision, 2);
  assert.deepEqual(turns.map(t => [t.speakerLabel, t.text]), [
    ['Klient', 'Czy możemy przesunąć termin wdrożenia o tydzień?'],
    ['Ja', 'Sprawdzę dostępność zespołu i wpływ na budżet.'],
    ['Klient', 'Dobrze, potrzebujemy też potwierdzenia do piątku.']
  ]);
  const ctx = { selfNames: ['Iwo'], participants: ['Ja', 'Klient'] };
  assert.equal(classifyTurn(turns[0], ctx).trigger, 'auto');
  assert.equal(classifyTurn(turns[1], ctx).reasons[0], 'own_speech');
  const third = classifyTurn(turns[2], { ...ctx, previousSpeakerIsSelf: true });
  assert.equal(third.intent, 'action');
  assert.equal(third.trigger, 'auto');
});

const turn = (text, extra = {}) => ({ text, speakerLabel: 'Klient', speakerKnown: true, isSelf: false, endsAs: 'complete', overlap: false, closedBy: 'silence', ...extra });
const ONE_TO_ONE = { selfNames: ['Iwo'], participants: ['Iwo', 'Klient'] };
const GROUP = { selfNames: ['Iwo'], participants: ['Iwo', 'Klient', 'Marek Nowak', 'Anna'] };

test('FF-113: questions and requests to the user trigger; rhetorical, small talk and statements do not', () => {
  const cases = [
    ['Czy możemy przesunąć termin wdrożenia o tydzień?', ONE_TO_ONE, 'question', 'auto'],
    ['Ile to będzie kosztowało', ONE_TO_ONE, 'question', 'auto'],
    ['What is the rollout date for phase two', ONE_TO_ONE, 'question', 'auto'],
    ['Zastanawiam się, czy budżet wystarczy na drugi etap.', ONE_TO_ONE, 'question', 'auto'],
    ['Prześlij proszę ofertę do piątku.', ONE_TO_ONE, 'action', 'auto'],
    ['Could you send me the updated budget by Friday?', ONE_TO_ONE, 'question', 'auto'],
    ['Iwo, czy możemy przesunąć termin?', GROUP, 'question', 'auto'],
    ['Iwonie, co myślisz?', { ...GROUP, selfNames: ['Iwon'] }, 'question', 'auto'],
    ['Marku, kiedy będzie gotowy raport?', GROUP, 'question', 'none'],
    ['Kiedy będzie gotowy raport, Anno?', GROUP, 'question', 'none'],
    ['Czy ktoś z was wie, kto odpowiada za migrację?', GROUP, 'question', 'offer'],
    ['Czy licencje obejmują również zespół w Krakowie?', ONE_TO_ONE, 'question', 'auto'], // topic, not an addressee
    ['Czy możemy przesunąć termin?', GROUP, 'question', 'offer'],
    ['To jest dobre rozwiązanie, prawda?', ONE_TO_ONE, 'none', 'none'],
    ['Co to oznacza? To oznacza, że musimy przyspieszyć.', ONE_TO_ONE, 'none', 'none'],
    ['Who would have thought it would be that easy?', ONE_TO_ONE, 'none', 'none'],
    ['Jak tam weekend?', ONE_TO_ONE, 'none', 'none'],
    ['Słychać mnie?', ONE_TO_ONE, 'none', 'none'],
    ['Kiedy skończymy testy, wyślę raport.', ONE_TO_ONE, 'none', 'none'],
    ['Co do budżetu, zostaje bez zmian.', ONE_TO_ONE, 'none', 'none'],
    ['We finished the migration yesterday and it went well.', ONE_TO_ONE, 'none', 'none'],
    ['Okej.', ONE_TO_ONE, 'none', 'none']
  ];
  for (const [text, ctx, intent, trigger] of cases) {
    const r = classifyTurn(turn(text), ctx);
    assert.equal(r.intent, intent, `${text} -> intent`);
    assert.equal(r.trigger, trigger, `${text} -> trigger (${r.reasons.join(',')})`);
  }
  const reply = classifyTurn(turn('A co myślisz o tym podejściu?'), { ...GROUP, previousSpeakerIsSelf: true });
  assert.equal(reply.addressee, 'user');
  assert.ok(reply.reasons.includes('follows_user_turn'));
});

test('FF-113: cautious downgrades for overlap, unknown speaker, unfinished turn; own speech ignored; no text in output', () => {
  const q = 'Czy możemy przesunąć termin wdrożenia o tydzień?';
  assert.equal(classifyTurn(turn(q, { overlap: true }), ONE_TO_ONE).trigger, 'offer');
  assert.ok(classifyTurn(turn(q, { overlap: true }), ONE_TO_ONE).confidence < classifyTurn(turn(q), ONE_TO_ONE).confidence);
  assert.equal(classifyTurn(turn(q, { speakerLabel: null, speakerKnown: false }), ONE_TO_ONE).trigger, 'offer');
  assert.equal(classifyTurn(turn('Czy możemy przesunąć termin i', { endsAs: 'incomplete' }), ONE_TO_ONE).trigger, 'offer');
  assert.equal(classifyTurn(turn(q, { closedBy: 'max_length' }), ONE_TO_ONE).trigger, 'offer');
  const own = classifyTurn(turn(q, { isSelf: true }), ONE_TO_ONE);
  assert.deepEqual([own.intent, own.trigger, own.reasons[0]], ['none', 'none', 'own_speech']);
  const r = classifyTurn(turn(q), ONE_TO_ONE);
  const json = JSON.stringify(r);
  for (const w of ['przesunąć', 'termin', 'wdrożenia', 'Klient']) assert.ok(!json.includes(w), `result must not carry "${w}"`);
  assert.ok(Object.isFrozen(r));
  assert.deepEqual(splitSentences('Co to jest? To jest test. I koniec'), ['Co to jest?', 'To jest test.', 'I koniec']);
});
