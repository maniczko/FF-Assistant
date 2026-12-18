import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSuite, evaluateSuite, formatReport, DEFAULT_SUITE } from '../live/eval-question-suite.mjs';
import { replayConversation } from './live-replay-helper.mjs';
import { simulatePilotHour } from './live-pilot-sim.mjs';

const HOLDOUT = fileURLToPath(new URL('../live/fixtures/question-suite-holdout.json', import.meta.url));
const GROUP = ['Ja', 'Klient', 'Marek Nowak', 'Anna Kowalska'];

test('FF-120: suites are well formed and the main suite has >= 50 questions to the user', () => {
  for (const path of [DEFAULT_SUITE, HOLDOUT]) {
    const s = loadSuite(path);
    const ids = s.items.map(i => i.id);
    assert.equal(new Set(ids).size, ids.length, 'unique ids');
    for (const i of s.items) {
      assert.ok(['auto', 'offer', 'none'].includes(i.expect), i.id);
      assert.ok(s.meetings[i.meeting], i.id);
      assert.ok(typeof i.text === 'string' && i.text.length > 1, i.id);
    }
  }
  const main = loadSuite();
  assert.ok(main.items.filter(i => i.cat === 'question_to_user').length >= 50);
  for (const cat of ['rhetorical', 'to_other', 'overlap', 'incomplete', 'smalltalk', 'statement', 'group_question'])
    assert.ok(main.items.some(i => i.cat === cat), cat);
});

test('FF-120: main (tuning) suite - regression guard', t => {
  const m = evaluateSuite();
  t.diagnostic(formatReport(m).split('\n').slice(0, 5).join(' | '));
  assert.ok(m.questionRecall >= 0.98, `question recall ${m.questionRecall}`);
  assert.ok(m.accuracy >= 0.98, `accuracy ${m.accuracy}`);
  assert.ok(m.unwantedAutoRate <= 0.03, `unwanted auto ${m.unwantedAutoRate}`);
});

test('FF-120: held-out suite - floors from the blind run, NOT targets (see docs/qa/FF-120-question-detection.md)', t => {
  const m = evaluateSuite(loadSuite(HOLDOUT));
  t.diagnostic(formatReport(m).split('\n').slice(0, 5).join(' | '));
  // Measured 2026-12-15: accuracy 75.0%, question recall 83.3%, unwanted auto 26.3%.
  assert.ok(m.accuracy >= 0.75, `accuracy ${m.accuracy}`);
  assert.ok(m.questionRecall >= 0.83, `question recall ${m.questionRecall}`);
  assert.ok(m.unwantedAutoRate <= 0.27, `unwanted auto ${m.unwantedAutoRate}`);
});

test('FF-120 scenarios: interleaving, questions to others, overlap, no end of turn, afterthought', () => {
  // Interleaving in a group call: only the question addressed to the user fires.
  const inter = replayConversation([
    { speaker: 'Klient', text: 'Marku, kiedy będzie gotowy raport kwartalny?', at: 0 },
    { speaker: 'Marek Nowak', text: 'Raport będzie gotowy w czwartek po południu.', at: 4 },
    { speaker: 'Anna Kowalska', text: 'Iwo, czy licencje obejmują również zespół w Krakowie?', at: 8 },
    { speaker: 'Klient', text: 'Dobrze, to mamy ustalone.', at: 13 }
  ], { participants: GROUP });
  assert.equal(inter.starts.length, 1);
  assert.match(inter.starts[0].context, /Iwo, czy licencje/);
  assert.equal(inter.offers.length, 0);

  // Questions to other people, answered by them: nothing.
  const others = replayConversation([
    { speaker: 'Klient', text: 'Anno, co powiedział dział prawny?', at: 0 },
    { speaker: 'Anna Kowalska', text: 'Że umowa jest do akceptacji.', at: 3 },
    { speaker: 'Klient', text: 'Marek, can you share the deck?', at: 6 },
    { speaker: 'Marek Nowak', text: 'Sure, sending it now.', at: 9 }
  ], { participants: GROUP });
  assert.equal(others.starts.length + others.offers.length, 0);

  // Overlap: the client asks while the user is still talking -> only an offer.
  const overlap = replayConversation([
    { speaker: 'Ja', text: 'Wydaje mi się, że harmonogram jest realny, ale', at: 0, dur: 3 },
    { speaker: 'Klient', text: 'Czy możemy przesunąć termin wdrożenia o tydzień?', at: 2.2, dur: 2.5 }
  ], { participants: ['Ja', 'Klient'] });
  assert.equal(overlap.starts.length, 0);
  assert.equal(overlap.offers.length, 1);

  // No end of turn: the speaker trails off -> at most an offer, never an automatic hint.
  const trail = replayConversation([
    { speaker: 'Klient', text: 'Chciałbym zapytać, czy moglibyśmy', at: 0, dur: 2 }
  ], { participants: ['Ja', 'Klient'] });
  assert.equal(trail.starts.length, 0);
  assert.equal(trail.offers.length, 1);

  // Afterthought completes the question: one hint shown, built on both parts.
  const after = replayConversation([
    { speaker: 'Klient', text: 'Wyślesz mi raport?', at: 0, dur: 1 },
    { speaker: 'Klient', text: 'Ten z zeszłego tygodnia o kosztach chmury.', at: 2.6, dur: 2 }
  ], { participants: ['Ja', 'Klient'], genLatencyMs: 4000 });
  assert.equal(after.delivered.length, 1);
});

test('FF-120: 60-minute simulated pilot - measured, with the QA target kept honest', t => {
  const main = simulatePilotHour(DEFAULT_SUITE);
  const hold = simulatePilotHour(HOLDOUT);
  t.diagnostic(`main: ${JSON.stringify({ ...main, policy: undefined })}`);
  t.diagnostic(`holdout: ${JSON.stringify({ ...hold, policy: undefined })}`);
  for (const r of [main, hold]) {
    assert.equal(r.maxConcurrent, 1, 'single-flight holds for the whole hour');
    assert.ok(r.hintsStarted <= 6 * 6, 'budget caps automatic hints at 6 per 10 min');
  }
  // Main suite distractors: every question answered, nothing unwanted on screen.
  assert.equal(main.recall, 1);
  assert.equal(main.unwantedShown, 0);
  assert.ok(main.unwantedShownPer10Min <= 1, 'QA target: <= 1 unwanted trigger per 10 min');
  // Held-out distractors: measured 2026-12-15 recall 0.5 and 4.17 unwanted per 10 min.
  // The QA target (<= 1 per 10 min) is NOT met here; these are regression ceilings, not acceptance.
  assert.ok(hold.recall >= 0.5, `holdout recall ${hold.recall}`);
  assert.ok(hold.unwantedShownPer10Min <= 4.2, `holdout unwanted ${hold.unwantedShownPer10Min}`);
});
