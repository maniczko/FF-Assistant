import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseScore,
  serializeScore,
  proposeScore,
  wordStressHint,
  syllabify,
  findStressExceptions,
  evaluateScoreReading,
  analyzeJournalistProsody,
  SCORE_GENRES,
  NO_ACOUSTIC_MEASUREMENT
} from '../coach/prosody-score.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const SR = 16000;

test('FF-258: short silent pauses are not reported as filled pauses', () => {
  const result = analyzeJournalistProsody({ hasAudio: true, mode: 'audio_plus_transcript',
    transcriptText: 'Iwo: yyy, eee, może jutro.',
    acousticMetrics: { hesitationCount: 20, rhetoricalCount: 2, speechMs: 60000, phraseCount: 4 } });
  assert.equal(result.pauses.shortPauses, 20);
  assert.equal(result.pauses.filled, null);
  assert.equal(result.pauses.transcriptFillers, 2);
  assert.ok(!result.priorities.some(p => p.id === 'filled_pauses'));
});

// Phrases of steady voice whose last 450 ms glide up (rise) or down (fall), separated by silences.
function synthPhrases(specs) {
  const parts = [];
  for (const s of specs) {
    const n = Math.round(s.sec * SR);
    const tail = Math.round(0.45 * SR);
    const buf = new Int16Array(n);
    let phase = 0;
    for (let i = 0; i < n; i += 1) {
      const k = i < n - tail ? 0 : (i - (n - tail)) / tail;
      // Natural ±3% vibrato: a perfectly steady synthetic tone is not voice-like and invites 2T lock-in.
      const vib = 1 + 0.03 * Math.sin((2 * Math.PI * 5.5 * i) / SR);
      const f0 = s.f0 * vib * (1 + (s.end === 'rise' ? 0.35 : s.end === 'fall' ? -0.25 : 0) * k);
      phase += (2 * Math.PI * f0) / SR;
      const env = 0.6 + 0.4 * Math.abs(Math.sin((2 * Math.PI * 4 * i) / SR)); // syllable-like amplitude bursts
      buf[i] = Math.round(7000 * env * (Math.sin(phase) + 0.25 * Math.sin(2 * phase)));
    }
    parts.push(buf, new Int16Array(Math.round((s.pauseAfter ?? 0.8) * SR)));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Int16Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function writeWav(file, samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) buf.writeInt16LE(samples[i], 44 + i * 2);
  fs.writeFileSync(file, buf);
}

const SCORE = '[informujesz] Wydatki wzrosną o *piętnaście procent* ↑ / do czterdziestu milionów. ↓ // ^\n[przekonujesz] Rekomenduję *jedną* decyzję ↓ //';

test('FF-255 AC: score markup supports / // ↑ ↓ *stress* ^breath [intent] and round-trips', () => {
  const p = parseScore(SCORE);
  assert.equal(p.stats.sentenceCount, 2);
  assert.equal(p.stats.phraseCount, 3);
  assert.equal(p.stats.pausesShort, 1);
  assert.equal(p.stats.pausesLong, 2);
  assert.equal(p.stats.rises, 1);
  assert.equal(p.stats.falls, 2);
  assert.equal(p.stats.breaths, 1);
  assert.equal(p.stats.stressedWords, 3, 'multi-word stress *piętnaście procent* counts both words');
  assert.equal(p.sentences[0].intent, 'informujesz');
  assert.equal(p.sentences[1].intent, 'przekonujesz');
  assert.deepEqual(p.sentences[0].phrases[0].words.filter(w => w.stressed).map(w => w.text), ['piętnaście', 'procent']);
  assert.equal(serializeScore(parseScore(SCORE)), SCORE);
  assert.equal(parseScore('').stats.wordCount, 0);
  assert.equal(parseScore('[nieznana] tekst').sentences[0].phrases[0].words[0].text, '[nieznana]', 'unknown intents stay as text');
});

test('FF-255: local score proposal closes every sentence with // and ↓ (↑ for questions), stresses numbers, never splits a number from its unit', () => {
  for (const g of SCORE_GENRES) {
    const markup = proposeScore(g.text);
    const p = parseScore(markup);
    assert.equal(serializeScore(p), markup, g.id);
    for (const s of p.sentences) {
      const last = s.phrases[s.phrases.length - 1];
      assert.equal(last.endPause, 'long', g.id);
      const isQ = last.words[last.words.length - 1].text.endsWith('?');
      assert.equal(last.contour, isQ ? 'rise' : 'fall', `${g.id}: ${last.words.map(w => w.text).join(' ')}`);
      assert.ok(s.phrases.flatMap(ph => ph.words).some(w => w.stressed), `${g.id}: every sentence has a logical stress`);
      assert.ok(s.intent, 'intent is set');
    }
    assert.ok(p.stats.breaths >= p.stats.sentenceCount, 'breath after each long pause');
  }
  const news = parseScore(proposeScore(SCORE_GENRES[0].text));
  const stressed = news.sentences.flatMap(s => s.phrases.flatMap(ph => ph.words)).filter(w => w.stressed).map(w => w.text.replace(/[,.]/g, ''));
  assert.ok(stressed.includes('piętnaście') && stressed.includes('procent'));
  assert.ok(!/trzy\s+↑\s+\/\s+dni/.test(proposeScore(SCORE_GENRES[1].text)));
  assert.match(proposeScore('Czy zdążymy do piątku?'), /↑ \/\/ \^$/);
  assert.match(proposeScore('Sprawdzamy co tydzień, nie co miesiąc.'), /nie co \*miesiąc\*/);
});

test('FF-255: word stress — Polish penultimate norm with model exceptions', () => {
  assert.equal(wordStressHint('prezentacja').display, 'pre-zen-TA-cja');
  assert.equal(wordStressHint('przestrzeń').display, 'PRZE-strzeń');
  assert.equal(wordStressHint('budżet').display, 'BU-dżet');
  assert.equal(wordStressHint('matematyka').display, 'ma-te-MA-ty-ka');
  assert.equal(wordStressHint('fizyka').display, 'FI-zy-ka');
  assert.equal(wordStressHint('uniwersytet').display, 'u-ni-WER-sy-tet');
  assert.ok(/PO|SPO/.test(wordStressHint('rzeczpospolita').display.split('-')[2]));
  assert.equal(wordStressHint('zrobilibyśmy').stressedFromEnd, 4);
  assert.equal(wordStressHint('zrobiliśmy').stressedFromEnd, 3);
  assert.equal(wordStressHint('prezentacja').exception, null);
  assert.deepEqual(syllabify('czterdziestu'), ['czter', 'dzie', 'stu']);
  const ex = findStressExceptions('Na uniwersytecie uczymy matematyki; zrobilibyśmy więcej. Budżet rośnie.').map(e => e.word);
  assert.deepEqual(ex, ['matematyki', 'zrobilibyśmy'], 'only true exceptions, regular inflected forms are not flagged');
});

test('FF-255 DSP: per-phrase ending contour from the real segmenter, aligned to the score', () => {
  const pcm = synthPhrases([
    { sec: 1.8, f0: 150, end: 'rise' },
    { sec: 1.8, f0: 150, end: 'fall' },
    { sec: 1.8, f0: 150, end: 'fall', pauseAfter: 0.3 }
  ]);
  const analysis = computeVadAndAcoustics({ pcm16Samples: pcm, sampleRateHz: SR });
  assert.equal(analysis.segments.length, 3, `segments: ${analysis.segments.length}`);
  assert.deepEqual(analysis.segments.map(s => s.ending?.contour), ['rise', 'fall', 'fall']);
  const r = evaluateScoreReading({ markup: SCORE, analysis });
  assert.equal(r.alignment, 'phrase');
  assert.equal(r.units.length, 3);
  assert.deepEqual(r.units.map(u => u.contourMatch), [true, true, true]);
  assert.equal(r.contourMatchPct, 100);
  assert.equal(r.units[0].hasNumber, true);
  assert.ok(r.units[0].pauseAfterMs >= 600);
  assert.equal(r.costUsd, 0);

  // Wrong intention: score asks for ↓ on the first phrase, the take rises -> mismatch is reported.
  const wrong = evaluateScoreReading({ markup: SCORE.replace('↑ /', '↓ /'), analysis });
  assert.equal(wrong.units[0].contourMatch, false);
  assert.equal(wrong.contourMatchPct, 67);

  // Counts that cannot be aligned are reported honestly instead of guessed.
  const none = evaluateScoreReading({ markup: 'Jedno / dwa / trzy / cztery //', analysis });
  assert.equal(none.alignment, 'none');
  assert.match(none.note, /Nie dopasowano fraz/);
});

test('FF-255 AC: report prosody — measured vs AI observation, max 3 causal priorities, nothing invented without audio', () => {
  const transcript = 'Iwo 0:05: Sprzedaż jest wyższa o piętnaście procent. Wzrost jest stabilny.';
  const ai = { observations: [
    { kind: 'logical_stress', quote: 'Sprzedaż jest wyższa o piętnaście procent', stressedWord: 'jest', expectedWord: 'wyższa', sentenceIndex: 3 },
    { kind: 'logical_stress', quote: 'zdanie, którego nie było', stressedWord: 'i', expectedWord: 'x' },
    { kind: 'logical_stress', quote: 'Wzrost jest stabilny', stressedWord: 'jest', expectedWord: 'kosmos' }
  ] };
  const metrics = { phraseCount: 10, endingUptalkCount: 5, endingCadenceDropPct: 50, endingFadeCount: 5, hesitationCount: 20, rhetoricalCount: 0, paceWpm: 190, avgPauseMs: 400, speechMs: 120000 };
  const audio = analyzeJournalistProsody({ mode: 'audio_plus_transcript', hasAudio: true, acousticMetrics: metrics, transcriptText: transcript, aiProsody: ai });
  assert.equal(audio.status, 'measured');
  assert.equal(audio.cadence.status, 'not_measured');
  assert.equal(audio.cadence.reason, 'sentence_timing_unavailable');
  assert.equal(audio.cadence.anticadencePct, null);
  assert.equal(audio.logicalStress.observations.length, 1, 'unanchored or inconsistent AI claims are dropped');
  assert.equal(audio.logicalStress.observations[0].text, 'W 3. zdaniu akcentujesz „jest” zamiast „wyższa”, przez co gubi się sens.');
  assert.ok(audio.priorities.length <= 3 && audio.priorities.length >= 2);
  assert.ok(!audio.priorities.some(p => p.id === 'anticadence'));
  for (const p of audio.priorities) {
    assert.ok(p.cause && p.drill && p.evidence, p.id);
    assert.ok(['measured', 'ai_observation'].includes(p.source));
  }

  const text = analyzeJournalistProsody({ mode: 'text_only', hasAudio: false, acousticMetrics: metrics, transcriptText: transcript, aiProsody: ai });
  assert.equal(text.status, 'no_acoustic_measurement');
  for (const k of ['cadence', 'pauses', 'tempo', 'endings']) assert.equal(text[k].status, NO_ACOUSTIC_MEASUREMENT, k);
  assert.deepEqual(text.logicalStress.observations, []);
  assert.deepEqual(text.priorities, []);

  const draft = buildLocalCoachDraft({ meetingId: 'm255', transcriptText: transcript, userSpeaker: 'Iwo', mode: 'text_only', hasAudio: false, acousticMetrics: metrics, rawAiReport: { prosody: ai } });
  assert.equal(draft.prosody.status, 'no_acoustic_measurement');
  assert.deepEqual(draft.prosody.priorities, []);
  const withAudio = buildLocalCoachDraft({ meetingId: 'm255a', transcriptText: transcript, userSpeaker: 'Iwo', mode: 'audio_plus_transcript', hasAudio: true, acousticMetrics: metrics, rawAiReport: { prosody: ai } });
  assert.equal(withAudio.prosody.status, 'measured');
});

test('FF-255 routes: propose, preview, save to history, record before/after in the view, evaluate and persist the reading', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-prosody-score-'));
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff255-prosody-0123456789' });
  const take = path.join(dir, 'take.wav');
  writeWav(take, synthPhrases([{ sec: 1.8, f0: 140, end: 'rise' }, { sec: 1.8, f0: 140, end: 'fall' }, { sec: 1.8, f0: 140, end: 'fall', pauseAfter: 0.3 }]));
  const handler = createCoachApiHandler({
    vault,
    recordingsDir: path.join(dir, 'recordings'),
    captureStartFn: ({ wavPath: outWav }) => {
      fs.mkdirSync(path.dirname(outWav), { recursive: true });
      return { pid: 4255, wavPath: outWav, stop: async () => { fs.copyFileSync(take, outWav); return { wavPath: outWav, exists: true }; } };
    }
  });

  const ed = await handler({ action: 'get_score_editor', profileId: 'prywatne' });
  assert.equal(ed.genres.length, 5);
  assert.deepEqual(ed.intents, ['informujesz', 'ostrzegasz', 'przekonujesz', 'relacjonujesz']);
  assert.deepEqual(ed.history, []);

  const prop = await handler({ action: 'propose_score', profileId: 'prywatne', text: SCORE_GENRES[4].text, intent: 'przekonujesz' });
  assert.equal(prop.ok, true);
  assert.equal(prop.source, 'local_rules');
  assert.equal(prop.costUsd, 0);
  assert.ok(prop.parsed.sentences.every(s => s.intent === 'przekonujesz'));
  assert.equal((await handler({ action: 'propose_score', profileId: 'prywatne', text: '  ' })).reason, 'score_text_required');

  const saved = await handler({ action: 'save_score', profileId: 'prywatne', markup: SCORE, title: 'Budżet', genre: 'news' });
  assert.equal(saved.ok, true);
  assert.match(saved.recordId, /^sc-\d{15}$/);
  assert.equal(saved.history.length, 1);
  assert.equal((await handler({ action: 'save_score', profileId: 'prywatne', markup: ' // ↑ ' })).reason, 'score_empty');
  const raw = fs.readFileSync(path.join(dir, 'vault', 'profiles', 'prywatne', 'prosody_scores', `${saved.recordId}.enc.json`), 'utf8');
  assert.ok(!raw.includes('piętnaście'), 'score stored encrypted');

  assert.equal((await handler({ action: 'save_score_take', profileId: 'prywatne', take: 'before' })).reason, 'no_training_recording');
  await handler({ action: 'stream_deck', streamDeckAction: 'start_training', profileId: 'prywatne', recordingConsent: true });
  await handler({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId: 'prywatne' });
  const kept = await handler({ action: 'save_score_take', profileId: 'prywatne', take: 'after' });
  assert.deepEqual([kept.ok, kept.before, kept.after], [true, false, true]);
  const resolved = await handler({ action: 'resolve_score_take', profileId: 'prywatne', take: 'after' });
  assert.ok(resolved.path.startsWith(path.join(dir, 'recordings')));
  assert.equal((await handler({ action: 'resolve_score_take', profileId: 'onedynamics', take: 'after' })).ok, false);

  const ev = await handler({ action: 'evaluate_score_reading', profileId: 'prywatne', take: 'after', markup: SCORE, recordId: saved.recordId });
  assert.equal(ev.ok, true);
  assert.equal(ev.reading.alignment, 'phrase');
  assert.equal(ev.reading.contourMatchPct, 100);
  const loaded = await handler({ action: 'load_score', profileId: 'prywatne', recordId: saved.recordId });
  assert.equal(loaded.markup, SCORE);
  assert.equal(loaded.lastReading.contourMatchPct, 100);
  assert.equal((await handler({ action: 'get_score_editor', profileId: 'prywatne' })).history[0].lastReading.alignment, 'phrase');
  assert.equal((await handler({ action: 'load_score', profileId: 'prywatne', recordId: '../../x' })).ok, false);
});
