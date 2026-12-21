import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzePolishOrthophony,
  ARTICULATION_EXERCISES,
  selectArticulationDrills,
  buildArticulationCards,
  AUDIO_ONLY_CATEGORIES,
  NO_ACOUSTIC_DATA_LABEL
} from '../coach/polish-orthophony.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { TrainingPlanner } from '../coach/training-planner.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const ERRORS_TRANSCRIPT = [
  'Iwo 0:05: Generalnie musimy włanczać tą ofertę wcześniej, tak naprawdę czeba wziąść półtorej roku.',
  'Anna 0:20: Generalnie z tą ofertą się zgadzam.',
  'Iwo 0:31: Generalnie dwa osoby, a w dwutysięcznym dwudziestym piątym roku ilość klientów wzrosła. Tak naprawdę poszłem dalej.'
].join('\n');

const CORRECT_TRANSCRIPT = [
  'Iwo 0:05: Włączam mikrofon i trzeba wziąć tę ofertę. Z tą ofertą zgoda, tą się zajmę.',
  'Iwo 0:40: Półtora roku, półtorej godziny, dwie osoby, obie strony, liczba osób i ilość wody.',
  'Iwo 1:10: W dwa tysiące dwudziestym piątym roku poszedłem dalej. Generalnie dobrze.'
].join('\n');

const SR = 16000;
function writeToneWav(file, seconds = 1.5, hz = 160) {
  const n = Math.round(SR * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i += 1) {
    const on = (i / SR) % 0.5 < 0.4;
    buf.writeInt16LE(on ? Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / SR)) : 0, 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

test('FF-254 AC: detects normative, inflection, accusative, numeral and lexical errors with quote + correction', () => {
  const r = analyzePolishOrthophony({ transcriptText: ERRORS_TRANSCRIPT, userSpeaker: 'Iwo' });
  assert.equal(r.status, 'evaluated');
  assert.equal(r.scope, 'user_turns');
  const pairs = Object.fromEntries(r.findings.map(f => [f.wrongForm.toLowerCase(), f.correctedForm]));
  assert.equal(pairs['włanczać'], 'włączać');
  assert.equal(pairs['wziąść'], 'wziąć');
  assert.equal(pairs['czeba'], 'trzeba');
  assert.equal(pairs['tą ofertę'], 'tę ofertę');
  assert.equal(pairs['półtorej roku'], 'półtora roku');
  assert.equal(pairs['dwa osoby'], 'dwie osoby');
  assert.equal(pairs['dwutysięcznym dwudziestym'], 'dwa tysiące dwudziestym');
  assert.equal(pairs['ilość klientów'], 'liczba klientów');
  assert.equal(pairs['poszłem'], 'poszedłem');
  for (const f of r.findings) {
    assert.ok(ERRORS_TRANSCRIPT.includes(f.wrongForm), `quote must come from the transcript: ${f.wrongForm}`);
    assert.ok(f.originalUtterance.includes(f.wrongForm));
    assert.ok(f.correctedUtterance.includes(f.correctedForm));
    assert.ok(f.rule.length > 10);
    assert.equal(f.evidence, 'transcript');
    assert.ok([5000, 31000].includes(f.timestampMs), `timestamp ${f.timestampMs}`);
  }
  assert.ok(!r.findings.some(f => f.speaker === 'Anna'), "other speakers' turns are not analysed");
  const bw = Object.fromEntries(r.buzzwords.map(b => [b.word, b.count]));
  assert.equal(bw.generalnie, 2, 'Anna\'s "generalnie" is not counted');
  assert.equal(bw['tak naprawdę'], 2);
});

test('FF-282: orthographic spacing is not classified as a pronunciation error', () => {
  const r = analyzePolishOrthophony({ transcriptText: 'Iwo 00:01: Wogóle napewno poprostu to zrobimy. Włanczam projekt.', userSpeaker: 'Iwo' });
  assert.ok(!r.findings.some(f => /^(wogóle|napewno|poprostu)$/i.test(f.wrongForm)));
  const finding = r.findings.find(f => f.wrongForm.toLowerCase() === 'włanczam');
  assert.equal(finding.category, 'lexical_form');
  assert.equal(finding.evidence, 'transcript');
  assert.match(finding.rule, /nie potwierdza wymowy/);
});

test('FF-254: correct Polish is not flagged (instrumental tą, tą się, półtora roku, dwie osoby, ilość wody)', () => {
  const r = analyzePolishOrthophony({ transcriptText: CORRECT_TRANSCRIPT, userSpeaker: 'Iwo' });
  assert.deepEqual(r.findings.map(f => f.wrongForm), []);
  assert.deepEqual(r.buzzwords, [], 'a single "generalnie" is not a habit');
});

test('FF-254 AC: audio-only errors are never guessed from text; with audio only anchored AI observations survive', () => {
  const aiObs = [
    { category: 'nasal_endings', word: 'ofertę', note: 'końcówka -ę zanika' },
    { category: 'sibilant_series_merge', word: 'nieistniejące słowo' },
    { category: 'grammar', word: 'ofertę' }
  ];
  const textOnly = analyzePolishOrthophony({ transcriptText: ERRORS_TRANSCRIPT, userSpeaker: 'Iwo', hasAudio: false, aiAudioObservations: aiObs });
  assert.equal(textOnly.acoustic.status, 'no_acoustic_data');
  assert.equal(textOnly.acoustic.label, NO_ACOUSTIC_DATA_LABEL);
  assert.deepEqual(textOnly.acoustic.items, []);
  assert.ok(!textOnly.findings.some(f => AUDIO_ONLY_CATEGORIES.includes(f.category)));

  const withAudio = analyzePolishOrthophony({ transcriptText: ERRORS_TRANSCRIPT, userSpeaker: 'Iwo', hasAudio: true, aiAudioObservations: aiObs });
  assert.equal(withAudio.acoustic.status, 'ai_observation_only');
  assert.equal(withAudio.acoustic.items.length, 1);
  assert.equal(withAudio.acoustic.items[0].confidence, 'ai_observation');
  assert.ok(withAudio.habits.includes('endings'));

  const draft = buildLocalCoachDraft({
    meetingId: 'm-ff254',
    transcriptText: ERRORS_TRANSCRIPT,
    userSpeaker: 'Iwo',
    mode: 'text_only',
    hasAudio: false,
    rawAiReport: { polishCoach: { status: 'evaluated', overallScore: 3.5, audioObservations: aiObs } }
  });
  assert.equal(draft.polishCoach.overallScore, 3.5, 'AI Polish report fields are preserved');
  assert.equal(draft.polishCoach.audioObservations, undefined, 'raw AI audio claims removed in text-only mode');
  assert.equal(draft.polishCoach.orthophony.acoustic.status, 'no_acoustic_data');
  assert.ok(draft.polishCoach.orthophony.findings.length >= 9);

  // Regression: Polish text without the old keyword list (jest/nie/oraz...) but with orthophony errors is evaluated.
  const short = buildLocalCoachDraft({ meetingId: 'm-short', transcriptText: 'Iwo 0:05: Czeba wziąść półtorej roku.', userSpeaker: 'Iwo', mode: 'text_only', hasAudio: false });
  assert.equal(short.polishCoach.status, 'evaluated');
  assert.equal(short.polishCoach.orthophony.findings.find(f => f.wrongForm === 'Czeba').label, 'czeba → trzeba');
});

test('FF-254 AC: at least 12 drills covering lips/tongue/jaw/soft palate and s/sz/ś series, linked to habits', () => {
  assert.ok(ARTICULATION_EXERCISES.length >= 12);
  assert.equal(new Set(ARTICULATION_EXERCISES.map(e => e.id)).size, ARTICULATION_EXERCISES.length);
  const areas = new Set(ARTICULATION_EXERCISES.filter(e => e.group === 'gymnastics').map(e => e.area));
  for (const a of ['wargi', 'język', 'żuchwa', 'podniebienie miękkie']) assert.ok(areas.has(a), a);
  const twisterAreas = new Set(ARTICULATION_EXERCISES.filter(e => e.group === 'twister').map(e => e.area));
  for (const a of ['s/z/c', 'sz/ż/cz', 'ś/ź/ć', 'grupy spółgłoskowe', 'liczby i daty']) assert.ok(twisterAreas.has(a), a);

  const drills = selectArticulationDrills(['numerals', 'normative_forms', 'sibilant_series']).map(d => d.id);
  assert.equal(ARTICULATION_EXERCISES.find(e => e.id === drills[0]).group, 'gymnastics');
  assert.ok(drills.includes('tw_numbers'));
  assert.ok(drills.includes('tw_normative'));
  assert.ok(drills.includes('tw_contrast'));
  assert.deepEqual(selectArticulationDrills([]), []);

  const r = analyzePolishOrthophony({ transcriptText: ERRORS_TRANSCRIPT, userSpeaker: 'Iwo' });
  assert.ok(r.recommendedDrillIds.includes('tw_numbers'));
  assert.ok(r.recommendedDrillIds.includes('tw_pause_not_filler') || r.recommendedDrillIds.length === 5);
});

test('FF-254: training planner turns detected habits into diction cards in the daily plan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-orthophony-plan-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-ff254-orthophony-0123456789' });
  const planner = new TrainingPlanner({ vault });
  const report = buildLocalCoachDraft({ meetingId: 'm-plan', transcriptText: ERRORS_TRANSCRIPT, userSpeaker: 'Iwo', mode: 'text_only', hasAudio: false });
  const cards = buildArticulationCards(report.polishCoach.orthophony);
  assert.equal(cards.length, 3);
  assert.ok(cards[0].prompt.includes(report.polishCoach.orthophony.findings[0].correctedUtterance));
  planner.ingestReport({ profileId: 'prywatne', report });
  const plan = planner.getDueDailyPlan({ profileId: 'prywatne', maxMinutes: 30 });
  const diction = plan.exercises.filter(e => e.category === 'diction');
  assert.ok(diction.length >= 1, `diction cards: ${diction.length}`);
  const languageCards = plan.exercises.filter(e => e.category === 'polish_language');
  assert.ok(languageCards.some(c => c.referenceAnswer === report.polishCoach.orthophony.findings[0].correctedForm));
  assert.ok(!diction.some(c => c.referenceAnswer === report.polishCoach.orthophony.findings[0].correctedForm));
  assert.deepEqual(buildArticulationCards(null), []);
});

test('FF-254 routes: drill base in view data, A/B takes from server-held recordings, local comparison', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-orthophony-routes-'));
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff254-routes-0123456789' });
  const src = { A: path.join(dir, 'a.wav'), B: path.join(dir, 'b.wav') };
  writeToneWav(src.A, 1.5, 150);
  writeToneWav(src.B, 2.0, 170);
  let nextSrc = src.A;
  const handler = createCoachApiHandler({
    vault,
    recordingsDir: path.join(dir, 'recordings'),
    captureStartFn: ({ wavPath: outWav }) => {
      fs.mkdirSync(path.dirname(outWav), { recursive: true });
      return { pid: 4242, wavPath: outWav, stop: async () => { fs.copyFileSync(nextSrc, outWav); return { wavPath: outWav, exists: true }; } };
    }
  });

  const view = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'prywatne' });
  assert.ok(view.articulation.exercises.length >= 12);
  assert.equal(view.articulation.recommendedFromReport, false);
  assert.ok(view.articulation.recommendedDrillIds.length >= 3);
  const pl = await handler({ action: 'get_view_data', view: 'polish_coach', profileId: 'prywatne' });
  assert.ok(pl.articulation);
  assert.equal((await handler({ action: 'get_view_data', view: 'dashboard', profileId: 'prywatne' })).articulation, null);

  assert.equal((await handler({ action: 'save_drill_take', profileId: 'prywatne', drillId: 'tw_clusters', take: 'A' })).reason, 'no_training_recording');
  assert.equal((await handler({ action: 'save_drill_take', profileId: 'prywatne', drillId: 'nope', take: 'A' })).reason, 'unknown_drill');
  assert.equal((await handler({ action: 'save_drill_take', profileId: 'prywatne', drillId: 'tw_clusters', take: 'C' })).reason, 'invalid_drill_take');

  for (const take of ['A', 'B']) {
    nextSrc = src[take];
    assert.equal((await handler({ action: 'stream_deck', streamDeckAction: 'start_training', profileId: 'prywatne', recordingConsent: true })).ok, true);
    assert.equal((await handler({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId: 'prywatne' })).ok, true);
    const saved = await handler({ action: 'save_drill_take', profileId: 'prywatne', drillId: 'tw_clusters', take });
    assert.equal(saved.ok, true, take);
  }
  const resolved = await handler({ action: 'resolve_drill_take', profileId: 'prywatne', take: 'B' });
  assert.equal(resolved.ok, true);
  assert.ok(resolved.path.startsWith(path.join(dir, 'recordings')), 'path comes from the server-held recording');
  assert.equal((await handler({ action: 'resolve_drill_take', profileId: 'onedynamics', take: 'A' })).ok, false, 'takes are per profile');

  const cmp = await handler({ action: 'compare_drill_takes', profileId: 'prywatne' });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.drillId, 'tw_clusters');
  assert.equal(cmp.costUsd, 0);
  assert.ok(cmp.before && cmp.after);

  const after = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'prywatne' });
  assert.deepEqual(after.articulation.takes, { drillId: 'tw_clusters', hasA: true, hasB: true });
  // switching drill resets the pair
  await handler({ action: 'save_drill_take', profileId: 'prywatne', drillId: 'tw_numbers', take: 'A' });
  assert.equal((await handler({ action: 'compare_drill_takes', profileId: 'prywatne' })).reason, 'drill_takes_incomplete');
});
