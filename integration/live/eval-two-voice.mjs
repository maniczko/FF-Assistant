// FF-114: does the classifier ever confidently pick the wrong addressee?
// Replays each dialog of two-voice-suite.json turn by turn, with the same context the
// pipeline gives the classifier (declared roster + labels seen so far, whether the user
// spoke last), and counts:
//   wrongConfident – the addressee is asserted without the uncertainty flag and is wrong
//                    (user when it was not, or other/none when it was the user): must be 0;
//   wrongAuto      – an automatic hint on a turn not addressed to the user: must be 0;
//   ambiguous      – turns whose addressee text and labels cannot prove: each one must be
//                    flagged uncertain (when it is a question/request at all) and never auto.
// Usage: node integration/live/eval-two-voice.mjs [--json]
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classifyTurn } from './intent-classifier.mjs';

export const DEFAULT_TWO_VOICE = fileURLToPath(new URL('./fixtures/two-voice-suite.json', import.meta.url));

export function evaluateTwoVoice(path = DEFAULT_TWO_VOICE) {
  const suite = JSON.parse(fs.readFileSync(path, 'utf8'));
  const selfLabels = new Set(suite.selfSpeakerLabels || []);
  const rows = [];
  for (const d of suite.dialogs) {
    const seen = new Set(d.roster || []);
    let prevSelf = false;
    d.turns.forEach((u, i) => {
      const isSelf = selfLabels.has(u.speaker);
      if (u.speaker) seen.add(u.speaker);
      const turn = { turnId: `${d.id}.${i}`, text: u.text, speakerLabel: u.speaker ?? null, speakerKnown: u.speaker != null, isSelf, overlap: Boolean(u.overlap), endsAs: 'complete', closedBy: 'silence' };
      const c = classifyTurn(turn, { selfNames: suite.selfNames, participants: [...seen], previousSpeakerIsSelf: prevSelf, rosterDeclared: Array.isArray(d.roster) });
      prevSelf = isSelf;
      rows.push({ id: turn.turnId, dialog: d.id, text: u.text, speaker: u.speaker, truth: u.truth, ambiguous: Boolean(u.ambiguous),
        intent: c.intent, addressee: c.addressee, trigger: c.trigger, uncertain: c.uncertain, uncertainty: c.uncertainty, basis: c.addresseeBasis });
    });
  }
  const acting = r => r.intent !== 'none';
  const wrongConfident = rows.filter(r => acting(r) && !r.uncertain && !r.ambiguous && (
    (r.addressee === 'user' && r.truth !== 'user') || (r.addressee !== 'user' && r.truth === 'user' && r.trigger === 'none')));
  const wrongAuto = rows.filter(r => r.trigger === 'auto' && r.truth !== 'user');
  const ambiguous = rows.filter(r => r.ambiguous);
  const ambiguousUnflagged = ambiguous.filter(r => r.trigger === 'auto' || (acting(r) && !r.uncertain));
  const clear = rows.filter(r => !r.ambiguous && r.truth === 'user');
  const clearAuto = clear.filter(r => r.trigger === 'auto');
  const clearMissed = clear.filter(r => r.trigger === 'none');
  return {
    dialogs: suite.dialogs.length, turns: rows.length,
    wrongConfident: wrongConfident.length, wrongAuto: wrongAuto.length,
    ambiguous: ambiguous.length, ambiguousFlaggedOrSilent: ambiguous.length - ambiguousUnflagged.length, ambiguousUnflagged: ambiguousUnflagged.length,
    clearToUser: clear.length, clearAuto: clearAuto.length, clearMissed: clearMissed.length,
    problems: [...wrongConfident, ...wrongAuto, ...ambiguousUnflagged, ...clearMissed].map(r => ({ id: r.id, truth: r.truth, got: `${r.trigger}/${r.addressee}${r.uncertain ? '?' : ''}`, uncertainty: r.uncertainty, text: r.text })),
    rows
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = evaluateTwoVoice();
  if (process.argv.includes('--json')) { console.log(JSON.stringify(r, null, 1)); process.exit(0); }
  console.log(`Dialogs: ${r.dialogs}, turns: ${r.turns}`);
  console.log(`Wrong confident addressee: ${r.wrongConfident} | wrong automatic hints: ${r.wrongAuto}`);
  console.log(`Ambiguous turns flagged or silent: ${r.ambiguousFlaggedOrSilent}/${r.ambiguous}`);
  console.log(`Clear questions to the user: ${r.clearToUser}, automatic: ${r.clearAuto}, missed entirely: ${r.clearMissed}`);
  for (const row of r.rows) console.log(`  ${row.id.padEnd(6)} ${row.truth.padEnd(7)}${row.ambiguous ? '*' : ' '} -> ${row.trigger.padEnd(5)} ${row.addressee.padEnd(7)} ${row.uncertain ? row.uncertainty.join(',') : ''} :: ${row.text}`);
  if (r.problems.length) { console.log('Problems:'); for (const p of r.problems) console.log(' ', JSON.stringify(p)); }
}
