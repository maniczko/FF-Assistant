import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { computeLoudnessLufs, computeVadAndAcoustics, COACH_VOICE_THRESHOLDS } from '../coach/vad-segmenter.mjs';
import { analyzeJournalistProsody, classifyIntonationSemitones, classifyPolishSyllableRate } from '../coach/prosody-score.mjs';
import { evaluateTrainingCriteria } from '../coach/training-criteria.mjs';
import { createProgramState, recordProgramSession, buildDailySession } from '../coach/voice-program.mjs';

const root = resolve(import.meta.dirname, '../..');

function makeSine(freqHz, sampleRateHz, seconds, amplitude) {
  const n = Math.round(sampleRateHz * seconds);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz));
  }
  return out;
}

test('FF-281: computeLoudnessLufs computes deterministic ITU-R BS.1770 LUFS, peak dBFS, and silence floor', () => {
  // 1 kHz sine at -20 dBFS RMS (amp = 0.1 * sqrt(2) ~= 0.14142) gives ~ -20.0 LUFS at both 48 kHz and 16 kHz.
  const amp = 0.1 * Math.SQRT2;
  const s48 = computeLoudnessLufs(makeSine(1000, 48000, 2, amp), 48000);
  const s16 = computeLoudnessLufs(makeSine(1000, 16000, 2, amp), 16000);
  assert.ok(Math.abs(s48.integratedLufs - (-20.0)) < 0.9, `48 kHz LUFS=${s48.integratedLufs}`);
  assert.ok(Math.abs(s16.integratedLufs - (-20.0)) < 0.9, `16 kHz LUFS=${s16.integratedLufs}`);
  assert.ok(Math.abs(s48.peakDbfs - (-16.99)) < 0.2, `peak=${s48.peakDbfs}`);
  assert.ok(s48.loudnessRangeLu >= 0 && s48.loudnessRangeLu < 0.5);

  const silence = computeLoudnessLufs(new Int16Array(16000 * 2), 16000);
  assert.equal(silence.integratedLufs, -70);
  assert.equal(silence.peakDbfs, -96);

  const empty = computeLoudnessLufs(new Int16Array(0), 16000);
  assert.equal(empty.integratedLufs, null);

  const vad = computeVadAndAcoustics({ pcm16Samples: makeSine(200, 16000, 2, 0.25), sampleRateHz: 16000 });
  assert.ok(typeof vad.objectiveMetrics.integratedLufs === 'number' && vad.objectiveMetrics.integratedLufs < 0);
  assert.ok(typeof vad.objectiveMetrics.peakDbfs === 'number' && vad.objectiveMetrics.peakDbfs < 0);
});

test('FF-283: shared COACH_VOICE_THRESHOLDS define consistent canonical bounds', () => {
  assert.equal(COACH_VOICE_THRESHOLDS.shortPauseMinMs, 300);
  assert.equal(COACH_VOICE_THRESHOLDS.shortPauseMaxMs, 599);
  assert.equal(COACH_VOICE_THRESHOLDS.endingFadeDropDb, 6);
  assert.equal(COACH_VOICE_THRESHOLDS.paceFastWpmBaseline, 170);
  assert.equal(COACH_VOICE_THRESHOLDS.paceSlowWpmBaseline, 105);
  assert.ok(COACH_VOICE_THRESHOLDS.lufsTargetLow < COACH_VOICE_THRESHOLDS.lufsTargetHigh);
});

test('FF-260: anticadence is measured only with verified sentence-end alignment and stays not_measured otherwise', () => {
  const segs = [
    { startMs: 0, endMs: 1800, ending: { contour: 'rise' } },
    { startMs: 2500, endMs: 4200, ending: { contour: 'rise' } },
    { startMs: 5000, endMs: 6800, ending: { contour: 'fall' } },
    { startMs: 7500, endMs: 9000, ending: { contour: 'rise' } }
  ];
  const metrics = { phraseCount: 4, hesitationCount: 0, rhetoricalCount: 3, speechMs: 10000 };

  const unverified = analyzeJournalistProsody({ hasAudio: true, acousticMetrics: metrics, segments: segs });
  assert.equal(unverified.cadence.status, 'not_measured');
  assert.equal(unverified.cadence.anticadenceCount, null);

  // Only 3 of 4 segments align to explicit sentence end times (2 rises, 1 fall => 67% anticadence).
  const verified = analyzeJournalistProsody({
    hasAudio: true,
    acousticMetrics: metrics,
    segments: segs,
    sentenceEndsMs: [1850, 4150, 6900]
  });
  assert.equal(verified.cadence.status, 'measured');
  assert.equal(verified.cadence.alignment, 'sentence_verified');
  assert.equal(verified.cadence.phrases, 3);
  assert.equal(verified.cadence.anticadenceCount, 2);
  assert.equal(verified.cadence.anticadencePct, 67);
  assert.ok(verified.priorities.some(p => p.id === 'anticadence' && p.source === 'measured'));

  // No sentence ends within tolerance -> stays fail-closed not_measured.
  const mismatch = analyzeJournalistProsody({
    hasAudio: true,
    acousticMetrics: metrics,
    segments: segs,
    sentenceEndsMs: [12000]
  });
  assert.equal(mismatch.cadence.status, 'not_measured');
});

test('FF-276: LUFS/endingFadeCount criteria and validated session evaluations advance voice program levels', () => {
  const crit = [
    { metric: 'integratedLufs', operator: 'min', value: -23 },
    { metric: 'integratedLufs', operator: 'max', value: -14 },
    { metric: 'endingFadeCount', operator: 'max', value: 1 },
    { metric: 'rhetoricalPauseRatioPct', operator: 'min', value: 30 }
  ];
  assert.equal(evaluateTrainingCriteria(crit, { integratedLufs: -18.5, endingFadeCount: 0, rhetoricalPauseRatioPct: 45 }).status, 'passed');
  assert.equal(evaluateTrainingCriteria(crit, { integratedLufs: -26, endingFadeCount: 0, rhetoricalPauseRatioPct: 45 }).status, 'failed');
  assert.equal(evaluateTrainingCriteria(crit, { integratedLufs: -18.5, endingFadeCount: 2, rhetoricalPauseRatioPct: 45 }).status, 'failed');

  const now = new Date('2026-12-21T10:00:00Z');
  let st = createProgramState({ now });
  const baseline = { priorities: [{ id: 'ending_fade', text: 'Domykaj zdania.' }] };
  const firstEx = buildDailySession({ state: st, baseline, now }).elements[1].exerciseId;
  assert.equal(buildDailySession({ state: st, baseline, now }).elements[1].level, 1);

  // Two unverified passes do NOT advance level.
  st = recordProgramSession(st, { exerciseId: firstEx, now });
  st = recordProgramSession(st, { exerciseId: firstEx, now });
  assert.equal(st.sessions.filter(s => s.evaluation.source === 'validated_metrics').length, 0);

  // Two validated passing sessions DO advance level from 1 -> 2 when that exercise is selected again.
  st = recordProgramSession(st, {
    exerciseId: firstEx,
    now,
    criteria: crit,
    measurements: { integratedLufs: -18, endingFadeCount: 0, rhetoricalPauseRatioPct: 50 }
  });
  st = recordProgramSession(st, {
    exerciseId: firstEx,
    now,
    criteria: crit,
    measurements: { integratedLufs: -17, endingFadeCount: 1, rhetoricalPauseRatioPct: 40 }
  });
  // Pick a different drill once so the next daily session returns to firstEx without back-to-back repeat.
  const otherEx = 'posture_release';
  st = recordProgramSession(st, { exerciseId: firstEx === otherEx ? 'soft_onset' : otherEx, now });
  const nextDaily = buildDailySession({ state: st, baseline, now });
  assert.equal(nextDaily.elements[1].exerciseId, firstEx);
  assert.equal(nextDaily.elements[1].level, 2);
});

test('FF-278: Coach web UI labels hedging separately from fillers and short pauses honestly', () => {
  const src = fs.readFileSync(resolve(root, 'integration/calendar/web/coach.mjs'), 'utf8');
  assert.ok(!/Wypełniacze\s*\/?\s*100 słów/.test(src), 'hedgingPer100Words must not be labeled as Wypełniacze');
  assert.ok(src.includes('Zmiękczenia / 100 słów'));
  assert.ok(src.includes('Wypełniacze (szacunek modelu):'));
  assert.ok(src.includes('Energia końcówek fraz (DSP)'));
  assert.ok(src.includes('Ocena barwy (AI):'));
  assert.ok(src.includes('krótkie pauzy (300–650 ms):'));
  assert.ok(src.includes('ITU-R BS.1770'));
  assert.ok(src.includes('norma PL orientacyjnie 3.5–5.5 syl/s'));
});

test('FF-272: adaptiveNoiseThreshold raises effective threshold above constant room noise', () => {
  const sr = 16000;
  const n = sr * 2;
  const noisy = new Int16Array(n);
  // Deterministic PRNG pseudo-noise around -28 dBFS RMS (loud enough to trip fixed -38 dB gate).
  let seed = 1337;
  for (let i = 0; i < n; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u = ((seed / 0xffffffff) * 2 - 1);
    noisy[i] = Math.round(u * 2200);
  }
  const fixed = computeVadAndAcoustics({ pcm16Samples: noisy, sampleRateHz: sr, adaptiveNoiseThreshold: false });
  const adaptive = computeVadAndAcoustics({ pcm16Samples: noisy, sampleRateHz: sr, adaptiveNoiseThreshold: true });
  assert.ok(adaptive.objectiveMetrics.effectiveSpeechThresholdDb > fixed.objectiveMetrics.effectiveSpeechThresholdDb);
  assert.ok(adaptive.speechRatio < fixed.speechRatio, 'adaptive VAD suppresses constant background noise');

  // R1 gain invariance: default adaptive VAD keeps speechRatio, pauses, SNR and F0 stable across 0 / -6 / -12 dB gain.
  const totalSec = 5;
  const base = new Int16Array(sr * totalSec);
  let s2 = 42;
  for (let i = 0; i < base.length; i += 1) {
    s2 = (s2 * 1664525 + 1013904223) >>> 0;
    const noise = ((s2 / 0xffffffff) * 2 - 1) * 140;
    const t = i / sr;
    const inPhrase = (t >= 0.4 && t < 1.8) || (t >= 2.6 && t < 4.3);
    const voice = inPhrase ? 4800 * (Math.sin(2 * Math.PI * 155 * t) + 0.35 * Math.sin(2 * Math.PI * 310 * t)) : 0;
    base[i] = Math.max(-32768, Math.min(32767, Math.round(voice + noise)));
  }
  const scaleDb = (arr, db) => {
    const g = Math.pow(10, db / 20);
    const out = new Int16Array(arr.length);
    for (let i = 0; i < arr.length; i += 1) out[i] = Math.round(arr[i] * g);
    return out;
  };
  const g0 = computeVadAndAcoustics({ pcm16Samples: base, sampleRateHz: sr });
  const g6 = computeVadAndAcoustics({ pcm16Samples: scaleDb(base, -6), sampleRateHz: sr });
  const g12 = computeVadAndAcoustics({ pcm16Samples: scaleDb(base, -12), sampleRateHz: sr });
  assert.ok(Math.abs(g0.speechRatio - g6.speechRatio) <= 0.02, `speechRatio 0 vs -6 dB: ${g0.speechRatio} vs ${g6.speechRatio}`);
  assert.ok(Math.abs(g0.speechRatio - g12.speechRatio) <= 0.02, `speechRatio 0 vs -12 dB: ${g0.speechRatio} vs ${g12.speechRatio}`);
  assert.equal(g0.objectiveMetrics.rhetoricalCount, g12.objectiveMetrics.rhetoricalCount);
  assert.ok(Math.abs(g0.objectiveMetrics.pitchMeanHz - g12.objectiveMetrics.pitchMeanHz) <= 1.0);
  assert.ok(Math.abs(g0.objectiveMetrics.snrDb - g12.objectiveMetrics.snrDb) <= 0.5);
  assert.ok(Math.abs((g0.objectiveMetrics.integratedLufs - g12.objectiveMetrics.integratedLufs) - 12) <= 0.2);
});

test('FF-273 / FF-280: semitone intonation classification and Polish syllable-rate reference bands', () => {
  assert.equal(classifyIntonationSemitones({ pitchRangeSemitones: 3.5 }).band, 'monotone');
  assert.equal(classifyIntonationSemitones({ pitchRangeSemitones: 6.0 }).band, 'narrow');
  assert.equal(classifyIntonationSemitones({ pitchRangeSemitones: 9.0 }).band, 'balanced');
  assert.equal(classifyIntonationSemitones({ pitchRangeSemitones: 13.5 }).band, 'expressive');
  assert.equal(classifyIntonationSemitones({}).band, 'unknown');

  const monoReport = analyzeJournalistProsody({
    hasAudio: true,
    acousticMetrics: { phraseCount: 4, pitchRangeSemitones: 3.2, pitchMeanHz: 150, pitchStdDevHz: 8, syllableRateHz: 6.3, speechMs: 10000 }
  });
  assert.equal(monoReport.intonation.band, 'monotone');
  assert.ok(monoReport.priorities.some(p => p.id === 'monotony'));
  assert.equal(monoReport.tempo.syllableRate.band, 'fast');
  assert.equal(classifyPolishSyllableRate(4.2).band, 'optimal');
  assert.equal(classifyPolishSyllableRate(2.8).band, 'slow');
  assert.equal(classifyPolishSyllableRate(null).band, 'unknown');
});
