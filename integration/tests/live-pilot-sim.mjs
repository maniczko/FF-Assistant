// FF-120: 60-minute simulated pilot (not a test file; used by live-question-suite.test.mjs
// and printable with `node integration/tests/live-pilot-sim.mjs`).
// A 1:1 call: one utterance every 30 s for an hour. 12 questions to the user at
// fixed positions; everything else is drawn from the "none" items of a suite
// (rhetorical, small talk, statements, questions to others) plus the user's own replies.
// Distractors are not repeated within 10 minutes, so dedupe does not flatter the result.
import { fileURLToPath } from 'node:url';
import { loadSuite } from '../live/eval-question-suite.mjs';
import { replayConversation } from './live-replay-helper.mjs';

// mode 'auto' (FF-115/117) or 'semi' (FF-116). In semi mode a simulated user decides on each offer:
// accept = 'questions' clicks only offers on real questions, 'all' clicks every offer, 'none' clicks nothing.
export function simulatePilotHour(suitePath, { minutes = 60, questionEveryMin = 5, mode = 'auto', accept = 'questions', offerHoldMs } = {}) {
  const suite = loadSuite(suitePath);
  const questions = suite.items.filter(i => i.cat === 'question_to_user' && i.meeting === '1:1');
  const distractors = suite.items.filter(i => i.expect === 'none' && i.meeting === '1:1' && !i.self && !i.overlap && !i.incomplete);
  const replies = ['Dobrze, sprawdzę to.', 'Rozumiem, zanotowałem.', 'Tak, zgadza się.', 'Wrócę z tym jutro.'];
  const script = [];
  const truth = new Map();
  let q = 0, d = 0;
  for (let k = 0; k < minutes * 2; k++) {
    const at = k * 30;
    if (k % (questionEveryMin * 2) === 1 && q < questions.length) {
      truth.set(script.length, 'question');
      script.push({ speaker: 'Klient', text: questions[q++ % questions.length].text, at });
    } else if (k % 4 === 2) {
      truth.set(script.length, 'reply');
      script.push({ speaker: 'Ja', text: replies[k % replies.length], at });
    } else {
      truth.set(script.length, 'distractor');
      script.push({ speaker: 'Klient', text: distractors[d++ % distractors.length].text, at });
    }
  }
  // Map each action back to the utterance(s) it came from via chunk ids (u<index>).
  const kindOf = a => (a.chunkIds.map(c => truth.get(Number(c.slice(1)))).includes('question') ? 'question' : 'other');
  const acceptOffer = mode !== 'semi' || accept === 'none' ? null : (accept === 'all' ? () => true : o => kindOf(o) === 'question');
  const r = replayConversation(script, { participants: ['Ja', 'Klient'], mode, acceptOffer, offerHoldMs });
  const startedOn = r.starts.map(kindOf);
  const offeredOn = r.offers.map(kindOf);
  const cancelled = r.cancels.length;
  const startById = new Map(r.starts.map(s => [s.jobId, s]));
  const unwantedShown = r.delivered.filter(d => kindOf(startById.get(d.jobId)) !== 'question').length;
  const asked = [...truth.values()].filter(v => v === 'question').length;
  // A question counts once even if its hint was restarted after a correction.
  const hit = new Set(r.starts.filter(s => kindOf(s) === 'question').map(s => s.chunkIds.find(c => truth.get(Number(c.slice(1))) === 'question'))).size;
  const unwantedAuto = startedOn.filter(v => v !== 'question').length;
  const unwantedOffer = offeredOn.filter(v => v !== 'question').length;
  const per10 = x => Math.round((x / (minutes / 10)) * 100) / 100;
  return {
    mode, accept: mode === 'semi' ? accept : null, paidRequests: r.starts.length,
    minutes, utterances: script.length, questions: asked, distractorPool: distractors.length,
    hintsStarted: r.starts.length, questionsAnswered: hit, recall: Math.round((hit / asked) * 1000) / 1000,
    unwantedAuto, unwantedAutoPer10Min: per10(unwantedAuto), unwantedOffer, unwantedOfferPer10Min: per10(unwantedOffer),
    unwantedShown, unwantedShownPer10Min: per10(unwantedShown), cancelledBeforeShown: cancelled, maxConcurrent: r.maxConcurrent, policy: r.pipeline.stats()
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const base = new URL('../live/fixtures/', import.meta.url);
  for (const f of ['question-suite.json', 'question-suite-holdout.json']) {
    for (const [mode, accept] of [['auto'], ['semi', 'questions'], ['semi', 'none'], ['semi', 'all']]) {
      const r = simulatePilotHour(fileURLToPath(new URL(f, base)), { mode, accept });
      const { policy, ...rest } = r;
      console.log(f, JSON.stringify(rest));
    }
  }
}
