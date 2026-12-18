/**
 * FF-116/114: how many discreet offers the app's suggestion mode (auto-suggestions.mjs) would make on
 * the question suites, with the plain rules ('rules') or with the FF-113/114 classifier ('classifier').
 *   node integration/live/eval-app-suggestions.mjs
 */
import { fileURLToPath } from 'node:url';
import { loadSuite } from './eval-question-suite.mjs';
import { allCategories, classify, classifyWithSpeaker, autoConfident } from './auto-suggestions.mjs';

export const SUITES = ['question-suite.json', 'question-suite-holdout.json', 'question-suite-holdout2.json'];

export function evaluateAppSuggestions(file, { gate = 'classifier', threshold = 'balanced' } = {}) {
  const suite = loadSuite(fileURLToPath(new URL('./fixtures/' + file, import.meta.url)));
  let none = 0, noise = 0, toUser = 0, reached = 0;
  const noisy = [], missed = [];
  for (const item of suite.items) {
    const speaker = item.self ? 'Ja' : (item.speakerUnknown ? null : (item.speaker || 'Klient'));
    // FF-117 'auto': what the 'Automatycznie' level would send without a click (strict rule + confident turn).
    const ctx = { speaker, selfNames: suite.selfNames, selfLabels: ['Ja'], participants: suite.meetings[item.meeting], previousSpeakerIsSelf: Boolean(item.prevSelf) };
    const rule = gate === 'auto'
      ? (classifyWithSpeaker(item.text, allCategories, { ...ctx, thresholdOf: () => threshold }) && autoConfident(item.text, ctx) ? ['auto'] : null)
      : gate === 'rules'
      ? classify(item.text, allCategories)
      : classifyWithSpeaker(item.text, allCategories, {
          speaker, selfNames: suite.selfNames, selfLabels: ['Ja'],
          participants: suite.meetings[item.meeting], previousSpeakerIsSelf: Boolean(item.prevSelf),
          thresholdOf: () => threshold
        });
    if (item.expect === 'none') { none++; if (rule) { noise++; noisy.push(item.id); } }
    if (item.cat === 'question_to_user' || item.cat === 'action_to_user') { toUser++; if (rule) reached++; else missed.push(item.id); }
  }
  return { file, gate, threshold, none, noise, noiseRate: noise / none, toUser, reached, recall: reached / toUser, noisy, missed };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pct = x => (100 * x).toFixed(1) + '%';
  const runs = [['rules', 'balanced'], ['classifier', 'sensitive'], ['classifier', 'balanced'], ['classifier', 'strict'], ['auto', 'balanced']];
  for (const file of SUITES) for (const [gate, threshold] of runs) {
    const r = evaluateAppSuggestions(file, { gate, threshold });
    console.log(`${file.padEnd(28)} ${(gate === 'classifier' ? threshold : gate).padEnd(10)} offers on 'none' ${r.noise}/${r.none} (${pct(r.noiseRate)})  questions/requests to the user reached ${r.reached}/${r.toUser} (${pct(r.recall)})`);
  }
}
