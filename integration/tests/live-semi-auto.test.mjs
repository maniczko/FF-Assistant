import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoTriggerPipeline } from '../live/auto-trigger-pipeline.mjs';
import { evaluateTwoVoice } from '../live/eval-two-voice.mjs';
import { classifyTurn } from '../live/intent-classifier.mjs';
import { replayConversation } from './live-replay-helper.mjs';
import { simulatePilotHour } from './live-pilot-sim.mjs';
import { fileURLToPath } from 'node:url';

// Written before the offer-noise work and run once, blind (see docs/qa/FF-116-FF-114-semi-auto.md).
const HOLDOUT2 = fileURLToPath(new URL('../live/fixtures/question-suite-holdout2.json', import.meta.url));

const P2 = ['Ja', 'Klient'];

// 20 distinct questions to the user (different topics and facts, so dedupe never merges them).
const QUESTIONS = [
  'Czy możesz przesłać harmonogram wdrożenia do piątku?',
  'Ile licencji potrzebujemy na start?',
  'Kiedy dostaniemy raport z testów bezpieczeństwa?',
  'Jak oceniasz ryzyko migracji bazy klientów?',
  'Czy możesz potwierdzić budżet na drugi kwartał?',
  'Kto po waszej stronie odpowiada za integrację z bankiem?',
  'Jaki jest termin odbioru dokumentacji technicznej?',
  'Czy szkolenie dla działu sprzedaży jest wliczone w cenę?',
  'Gdzie będą przechowywane kopie zapasowe?',
  'Could you send me the revised quote?',
  'Ile osób z waszego zespołu pracuje nad modułem płatności?',
  'Czy możesz sprawdzić status zamówienia sprzętu?',
  'Jak długo potrwa wsparcie po uruchomieniu systemu?',
  'What is your plan for the data migration weekend?',
  'Czy możesz przygotować prezentację dla zarządu?',
  'Kiedy planujesz przegląd umowy serwisowej?',
  'Jakie są warunki rozwiązania umowy przed czasem?',
  'Czy możesz zerknąć na fakturę za październik?',
  'Ile kosztuje dodatkowe środowisko testowe?',
  'Who on your side approves the change requests?'
];

function twentyTriggers() {
  const script = [];
  QUESTIONS.forEach((q, i) => {
    script.push({ speaker: 'Klient', text: q, at: i * 75 });
    script.push({ speaker: 'Ja', text: 'Dobrze, zanotowałem.', at: i * 75 + 25 });
  });
  return script;
}

const textOf = (r, chunkIds) => chunkIds.map(c => r.script[Number(c.slice(1))].text).join(' ');

test('FF-116 AC: 20 triggers in semi mode - without acceptance 0 paid requests and no text leaves', () => {
  const script = twentyTriggers();
  const r = replayConversation(script, { participants: P2, mode: 'semi' });
  assert.equal(r.pipeline.mode, 'semi');
  assert.equal(r.starts.length, 0, 'no hint.start = no context handed to the generator = no paid request');
  assert.equal(r.offers.length, 20, 'every question got exactly one offer');
  assert.deepEqual(r.offers.map(o => script[Number(o.chunkIds[0].slice(1))].text), QUESTIONS);
  assert.ok(r.offers.every(o => o.suggested === 'auto' && o.uncertain === false));
  // Nothing but ids and flags in what the UI receives before acceptance.
  const allowed = new Set(['type', 'offerId', 'turnId', 'chunkIds', 'intent', 'suggested', 'uncertain', 'expiresAtMs', 'reason', 't', 'jobId']);
  for (const a of r.log) for (const k of Object.keys(a)) assert.ok(allowed.has(k), `unexpected field ${k} in ${a.type}`);
  const dump = JSON.stringify(r.log);
  for (const q of QUESTIONS) assert.ok(!dump.includes(q.split(' ').slice(2, 5).join(' ')), 'question text must not appear in actions');
  // Unanswered offers expire on their own.
  assert.equal(r.withdrawals.filter(w => w.reason === 'expired').length, 20);
  assert.equal(r.pipeline.pendingOffers, 0);
});

test('FF-116 AC: 20 triggers in semi mode - with acceptance each gets the right answer', () => {
  const script = twentyTriggers();
  const r = replayConversation(script, { participants: P2, mode: 'semi', acceptOffer: () => true, acceptDelayMs: 1500 });
  r.script = script;
  assert.equal(r.starts.length, 20, 'one paid request per accepted offer');
  assert.ok(r.starts.every(s => s.accepted === true && s.offerId));
  assert.equal(r.rejected.length, 0);
  assert.equal(r.delivered.length, 20);
  assert.equal(r.maxConcurrent, 1);
  r.starts.forEach((s, i) => {
    // The context sent after acceptance ends with exactly the question that was offered.
    assert.equal(textOf(r, s.chunkIds), QUESTIONS[i]);
    assert.ok(s.context.endsWith(`Klient: ${QUESTIONS[i]}`), s.context);
  });
});

// --- deterministic lifecycle checks on a hand-driven pipeline ---------------------------------
function driver(opts = {}) {
  const p = createAutoTriggerPipeline({ selfSpeakerLabels: ['Ja'], selfNames: ['Iwo'], participants: P2, mode: 'semi', offerTtlMs: 30_000, ...opts });
  let n = 0;
  const say = (speaker, text, ms, id = `c${n++}`) => {
    const sec = ms / 1000;
    // The turn closes on silence (~1.5 s); an offer is shown after a further hold (offerHoldMs, 1.2 s).
    return [...p.ingest({ chunkId: id, speakerLabel: speaker, text, startSeconds: sec - 2, endSeconds: sec }, ms), ...p.poll(ms + 1500), ...p.poll(ms + 3000)];
  };
  return { p, say };
}
const only = (acts, type) => acts.filter(a => a.type === type);

test('FF-116: offers expire, newer ones supersede, late or withdrawn offers are rejected', () => {
  const { p, say } = driver();
  const o1 = only(say('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000), 'hint.offer')[0];
  assert.ok(o1);
  const later = say('Klient', 'Ile kosztuje wdrożenie modułu raportów?', 20_000);
  assert.deepEqual(only(later, 'hint.offer.withdraw').map(w => [w.offerId, w.reason]), [[o1.offerId, 'superseded']]);
  const o2 = only(later, 'hint.offer')[0];
  assert.deepEqual(p.accept(o1.offerId, 24_000), [{ type: 'offer.rejected', offerId: o1.offerId, reason: 'withdrawn' }]);
  // Accepting exactly at expiry is too late, and nothing is started.
  const atExpiry = p.accept(o2.offerId, o2.expiresAtMs);
  assert.deepEqual(atExpiry.map(a => [a.type, a.reason]), [['hint.offer.withdraw', 'expired'], ['offer.rejected', 'expired']]);
  assert.equal(p.busy, false);

  const { p: q, say: say2 } = driver();
  const o3 = only(say2('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000), 'hint.offer')[0];
  const expired = q.poll(o3.expiresAtMs + 1);
  assert.deepEqual(only(expired, 'hint.offer.withdraw').map(w => w.reason), ['expired']);
  assert.equal(q.accept(o3.offerId, o3.expiresAtMs + 2)[0].reason, 'withdrawn');
  assert.equal(q.stats().start_accepted, undefined);
});

test('FF-116: dismiss, correction of the source, pause and stop withdraw the offer', () => {
  const { p, say } = driver();
  const o1 = only(say('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000, 'x1'), 'hint.offer')[0];
  assert.deepEqual(p.dismiss(o1.offerId), [{ type: 'hint.offer.withdraw', offerId: o1.offerId, reason: 'dismissed' }]);
  assert.deepEqual(p.dismiss(o1.offerId), []);
  // The same question again within minutes is remembered: no second offer.
  const again = say('Klient', 'Czy możesz przesłać umowę do piątku?', 40_000);
  assert.equal(only(again, 'hint.offer').length, 0);
  assert.deepEqual(only(again, 'trigger.dropped').map(d => d.reason), ['duplicate']);

  // A corrected source turn withdraws its offer and offers the corrected question instead.
  const { p: q, say: say2 } = driver();
  const first = only(say2('Klient', 'Czy możesz przesłać ofertę do piątku?', 10_000, 'k1'), 'hint.offer')[0];
  const fixed = q.ingest({ chunkId: 'k1', speakerLabel: 'Klient', text: 'Czy możesz przesłać ofertę do czwartku?', startSeconds: 8, endSeconds: 10 }, 14_000);
  // The withdrawal is immediate; the corrected question is offered after the hold.
  fixed.push(...q.poll(15_500));
  assert.deepEqual(only(fixed, 'hint.offer.withdraw').map(w => [w.offerId, w.reason]), [[first.offerId, 'source_revised']]);
  const second = only(fixed, 'hint.offer')[0];
  assert.ok(second && second.offerId !== first.offerId);
  const st = q.accept(second.offerId, 16_000).find(a => a.type === 'hint.start');
  assert.ok(st.context.includes('do czwartku') && !st.context.includes('do piątku'));

  // Pause withdraws the visible offer; accepting during pause sends nothing.
  const { p: r, say: say3 } = driver();
  const o3 = only(say3('Klient', 'Kiedy dostaniemy raport z testów?', 10_000), 'hint.offer')[0];
  const paused = r.pause();
  assert.deepEqual(paused.withdraw.map(w => [w.offerId, w.reason]), [[o3.offerId, 'paused']]);
  assert.deepEqual(r.accept(o3.offerId, 14_000), [{ type: 'offer.rejected', offerId: o3.offerId, reason: 'paused' }]);
  r.resume();
  assert.equal(r.accept(o3.offerId, 15_000)[0].reason, 'withdrawn');

  const { p: s, say: say4 } = driver();
  const o4 = only(say4('Klient', 'Kiedy dostaniemy raport z testów?', 10_000), 'hint.offer')[0];
  assert.deepEqual(s.stop().withdraw.map(w => [w.offerId, w.reason]), [[o4.offerId, 'stopped']]);
  assert.equal(s.pendingOffers, 0);
});

test('FF-116: failure after acceptance, and a second acceptance while generating', () => {
  const { p, say } = driver();
  const o1 = only(say('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000), 'hint.offer')[0];
  const s1 = p.accept(o1.offerId, 14_000).find(a => a.type === 'hint.start');
  const failed = p.complete(s1.jobId, { ok: false }, 15_000);
  assert.deepEqual([failed.deliver, failed.reason], [false, 'failed']);

  const o2 = only(say('Klient', 'Ile kosztuje wdrożenie modułu raportów?', 20_000), 'hint.offer')[0];
  const s2 = p.accept(o2.offerId, 24_000).find(a => a.type === 'hint.start');
  const o3 = only(say('Klient', 'Kto zatwierdza zmiany w zakresie projektu?', 26_000), 'hint.offer')[0];
  const acts = p.accept(o3.offerId, 30_000);
  // The user asked for the newer one: the running job is cancelled, never two at once.
  assert.deepEqual(only(acts, 'hint.cancel').map(c => [c.jobId, c.reason]), [[s2.jobId, 'superseded_by_user']]);
  const s3 = only(acts, 'hint.start')[0];
  assert.equal(p.complete(s2.jobId, { ok: true }, 31_000).reason, 'stale_job');
  assert.equal(p.complete(s3.jobId, { ok: true, hintText: 'Zmiany zatwierdza komitet sterujący.' }, 32_000).deliver, true);
  // Accepted hints do not use up the automatic budget.
  assert.equal(p.stats().start, undefined);
  assert.equal(p.stats().start_accepted, 3);
});

test('FF-116/FF-114: in auto mode clear questions start at once; uncertain ones are offers that need acceptance', () => {
  const { p, say } = driver({ mode: 'auto' });
  const a1 = say('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000);
  assert.equal(only(a1, 'hint.start').length, 1);
  assert.equal(only(a1, 'hint.offer').length, 0);

  // Roster not declared: two labels seen, but a third person may not have spoken yet.
  const { p: q, say: say2 } = driver({ mode: 'auto', participants: [] });
  say2('Ja', 'Dzień dobry.', 5_000);
  const a2 = say2('Klient', 'Czy możesz przesłać umowę do piątku?', 10_000);
  assert.equal(only(a2, 'hint.start').length, 0);
  const off = only(a2, 'hint.offer')[0];
  assert.deepEqual([off.uncertain, off.suggested], [true, 'offer']);
  assert.equal(only(q.accept(off.offerId, 14_000), 'hint.start').length, 1);
  assert.throws(() => createAutoTriggerPipeline({ mode: 'always' }), /Unknown Live trigger mode/);
});

test('FF-114 AC: two-voice conversations - no confident wrong addressee, every ambiguous turn flagged', () => {
  const r = evaluateTwoVoice();
  assert.ok(r.dialogs >= 12 && r.turns >= 50);
  assert.equal(r.wrongConfident, 0, JSON.stringify(r.problems));
  assert.equal(r.wrongAuto, 0, JSON.stringify(r.problems));
  assert.equal(r.ambiguousUnflagged, 0, JSON.stringify(r.problems));
  assert.ok(r.ambiguous >= 15);
  // Caution must not switch off the clear cases.
  assert.equal(r.clearMissed, 0);
  assert.equal(r.clearAuto, r.clearToUser);
});

test('FF-114: speaker label is only a hint - flags and reasons', () => {
  const T = (text, speakerLabel, extra = {}) => ({ text, speakerLabel, speakerKnown: true, isSelf: false, endsAs: 'complete', closedBy: 'silence', ...extra });
  const c1 = classifyTurn(T('Czy możesz to wysłać?', 'Iwo (telefon)'), { selfNames: ['Iwo'], participants: ['Ja', 'Klient', 'Iwo (telefon)'] });
  assert.deepEqual([c1.trigger, c1.uncertain], ['none', true]);
  assert.ok(c1.uncertainty.includes('label_resembles_user'));
  const c2 = classifyTurn(T('Czy możesz to wysłać?', 'Speaker 2'), { selfNames: ['Iwo'], participants: ['Speaker 1', 'Speaker 2'] });
  assert.deepEqual([c2.trigger, c2.addresseeBasis], ['offer', 'inferred']);
  assert.ok(c2.uncertainty.includes('generic_speaker_label'));
  const c3 = classifyTurn(T('Czy możesz to wysłać?', 'Klient'), { selfNames: ['Iwo'], participants: ['Ja', 'Klient'], rosterDeclared: true });
  assert.deepEqual([c3.trigger, c3.uncertain, c3.addresseeBasis], ['auto', false, 'inferred']);
  const c4 = classifyTurn(T('Iwo, czy możesz to wysłać?', 'Klient'), { selfNames: ['Iwo'], participants: ['Ja', 'Klient', 'Anna Kowalska'] });
  assert.deepEqual([c4.trigger, c4.addresseeBasis], ['auto', 'explicit']);
  // No transcript text in the result, only codes.
  assert.ok(!JSON.stringify(c4).includes('wysłać'));
});

test('FF-116: an offer waits a moment unseen - a corrected turn never flashes an offer', () => {
  const { p } = driver();
  const acts = [
    ...p.ingest({ chunkId: 'k1', speakerLabel: 'Klient', text: 'Czy możesz przesłać ofertę do piątku?', startSeconds: 8, endSeconds: 10 }, 10_000),
    ...p.poll(11_500)                                  // turn closed, offer created but still on hold
  ];
  assert.equal(only(acts, 'hint.offer').length, 0);
  assert.equal(p.pendingOffers, 1);
  assert.equal(p.accept('o1', 11_600)[0].reason, 'withdrawn', 'an offer on hold cannot be accepted');
  // Fireflies corrects the text within the hold: the hidden offer goes quietly, no withdraw event.
  acts.push(...p.ingest({ chunkId: 'k1', speakerLabel: 'Klient', text: 'Czy możesz przesłać ofertę do czwartku?', startSeconds: 8, endSeconds: 10 }, 12_000));
  acts.push(...p.poll(13_000), ...p.poll(14_000));
  assert.equal(only(acts, 'hint.offer.withdraw').length, 0);
  const shown = only(acts, 'hint.offer');
  assert.equal(shown.length, 1, 'only the corrected question is ever shown');
  assert.ok(only(p.accept(shown[0].offerId, 15_000), 'hint.start')[0].context.includes('do czwartku'));
});

test('FF-116: 60-minute pilot on a blind held-out set - semi vs auto (measured, see docs/qa/FF-116-FF-114-semi-auto.md)', () => {
  const auto = simulatePilotHour(HOLDOUT2, { mode: 'auto' });
  const semi = simulatePilotHour(HOLDOUT2, { mode: 'semi', accept: 'questions' });
  const noHold = simulatePilotHour(HOLDOUT2, { mode: 'semi', accept: 'questions', offerHoldMs: 0 });
  const idle = simulatePilotHour(HOLDOUT2, { mode: 'semi', accept: 'none' });
  // Without a click nothing is paid for, whatever the classifier thinks.
  assert.equal(idle.paidRequests, 0);
  // A user who accepts only real questions pays only for those and sees no unwanted hint.
  assert.equal(semi.paidRequests, semi.questionsAnswered);
  assert.equal(semi.unwantedShown, 0);
  // Offers have their own budget, so false alarms no longer starve real questions.
  assert.ok(semi.recall > auto.recall, `${semi.recall} vs ${auto.recall}`);
  assert.ok(semi.paidRequests < auto.paidRequests);
  // The hold drops offers on turns the speaker goes on with (self-answered questions), at no recall cost.
  assert.ok(semi.unwantedOfferPer10Min < noHold.unwantedOfferPer10Min, `${semi.unwantedOfferPer10Min} vs ${noHold.unwantedOfferPer10Min}`);
  assert.equal(semi.recall, noHold.recall);
  // Honest about the noise: on new wording the false alarms remain (QA target is <= 1 per 10 min).
  assert.ok(semi.unwantedOfferPer10Min > 1, 'if this starts passing, update the report: the offer noise target may be met');
});