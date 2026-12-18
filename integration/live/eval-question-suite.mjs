/**
 * FF-120: evaluate the Live L2 trigger (FF-113 classifier on FF-112 turns)
 * against the labelled suite. Usage:
 *   node integration/live/eval-question-suite.mjs [--json] [--suite path]
 * Exit code is always 0; thresholds are asserted in integration/tests/live-question-suite.test.mjs.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classifyTurn } from './intent-classifier.mjs';

const LABELS = ['auto', 'offer', 'none'];
export const DEFAULT_SUITE = fileURLToPath(new URL('./fixtures/question-suite.json', import.meta.url));

export function loadSuite(path = DEFAULT_SUITE) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function turnFromItem(item, suite) {
  const label = item.self ? 'Ja' : (item.speakerUnknown ? null : (item.speaker || 'Klient'));
  return {
    turnId: item.id, text: item.text, speakerLabel: label, speakerKnown: label !== null, isSelf: Boolean(item.self),
    overlap: Boolean(item.overlap), endsAs: item.incomplete ? 'incomplete' : 'complete', closedBy: 'silence', continuationOf: null
  };
}

export function evaluateSuite(suite = loadSuite()) {
  const confusion = Object.fromEntries(LABELS.map(e => [e, Object.fromEntries(LABELS.map(p => [p, 0]))]));
  const byCat = {};
  const mismatches = [];
  for (const item of suite.items) {
    const participants = suite.meetings[item.meeting];
    const r = classifyTurn(turnFromItem(item, suite), { selfNames: suite.selfNames, participants, previousSpeakerIsSelf: Boolean(item.prevSelf) });
    confusion[item.expect][r.trigger]++;
    const c = (byCat[item.cat] ||= { n: 0, ok: 0 });
    c.n++;
    if (r.trigger === item.expect) c.ok++;
    else mismatches.push({ id: item.id, cat: item.cat, expect: item.expect, got: r.trigger, reasons: r.reasons, text: item.text });
  }
  const n = suite.items.length;
  const correct = LABELS.reduce((s, l) => s + confusion[l][l], 0);
  const predAuto = LABELS.reduce((s, l) => s + confusion[l].auto, 0);
  const expAuto = LABELS.reduce((s, l) => s + confusion.auto[l], 0);
  const expNone = LABELS.reduce((s, l) => s + confusion.none[l], 0);
  const questions = suite.items.filter(i => i.cat === 'question_to_user');
  const qAuto = mismatches.filter(m => m.cat === 'question_to_user').length;
  const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
  return {
    items: n,
    questionsToUser: questions.length,
    accuracy: ratio(correct, n),
    autoPrecision: ratio(confusion.auto.auto, predAuto),
    autoRecall: ratio(confusion.auto.auto, expAuto),
    // A question to the user that only got an "offer" is a miss, but a harmless one (the user can still ask).
    autoReachedUser: ratio(confusion.auto.auto + confusion.auto.offer, expAuto),
    questionRecall: ratio(questions.length - qAuto, questions.length),
    unwantedAutoRate: ratio(confusion.none.auto, expNone),
    unwantedAnyRate: ratio(confusion.none.auto + confusion.none.offer, expNone),
    confusion,
    byCategory: Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, { ...v, accuracy: ratio(v.ok, v.n) }])),
    mismatches
  };
}

export function formatReport(m) {
  const pct = x => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
  const lines = [
    `Items: ${m.items} (questions to the user: ${m.questionsToUser})`,
    `Accuracy (exact trigger): ${pct(m.accuracy)}`,
    `auto precision: ${pct(m.autoPrecision)} | auto recall: ${pct(m.autoRecall)} | reached user (auto+offer): ${pct(m.autoReachedUser)}`,
    `Question-to-user recall (auto): ${pct(m.questionRecall)}`,
    `Unwanted auto on "none": ${pct(m.unwantedAutoRate)} | unwanted auto+offer: ${pct(m.unwantedAnyRate)}`,
    'Confusion (rows = expected, cols = got):',
    `           auto  offer  none`,
    ...LABELS.map(e => `  ${e.padEnd(7)} ${String(m.confusion[e].auto).padStart(5)} ${String(m.confusion[e].offer).padStart(6)} ${String(m.confusion[e].none).padStart(5)}`),
    'By category:',
    ...Object.entries(m.byCategory).map(([k, v]) => `  ${k.padEnd(17)} ${v.ok}/${v.n} (${pct(v.accuracy)})`),
    `Mismatches (${m.mismatches.length}):`,
    ...m.mismatches.map(x => `  ${x.id} [${x.cat}] expected ${x.expect}, got ${x.got} (${x.reasons.join(',')}) :: ${x.text}`)
  ];
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--suite');
  const m = evaluateSuite(loadSuite(i > 0 ? process.argv[i + 1] : DEFAULT_SUITE));
  console.log(process.argv.includes('--json') ? JSON.stringify(m, null, 2) : formatReport(m));
}
