import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import {
  READING_WORD_COUNT,
  TRIAL_IDS,
  summarizeVoiceTrial,
  buildVoiceBaselineProfile,
  compareVoiceBaselines,
  isRecalibrationDue,
  containsForcedLowering,
  derivePriorities
} from '../coach/voice-baseline.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const SR = 16000;

// Voiced glide between f0From and f0To (fundamental + 2nd harmonic), with short pauses between phrases.
function synthVoice({ f0From = 120, f0To = 240, seconds = 4, amp = 9000, noise = 40 } = {}) {
  const n = Math.round(seconds * SR);
  const out = new Int16Array(n);
  let phase = 0;
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const inPause = (t % 1.0) > 0.85; // 150 ms pause every second
    const f0 = f0From + (f0To - f0From) * (i / n);
    phase += (2 * Math.PI * f0) / SR;
    const voiced = inPause ? 0 : amp * (Math.sin(phase) + 0.3 * Math.sin(2 * phase));
    out[i] = Math.max(-32767, Math.min(32767, Math.round(voiced + noise * rnd())));
  }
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

function trial(trialId, over = {}) {
  return {
    trialId, durationSec: 40, speechSec: 32, pitchMinHz: 110, pitchMaxHz: 260, pitchMeanHz: 170, pitchStdDevHz: 28,
    pitchComfortLowHz: 145, pitchComfortHighHz: 195, pitchRangeSemitones: 14.9, wpm: 140, wpmSource: 'word_count',
    endingCadenceDropPct: 10, endingUptalkCount: 0, hesitationCount: 2, snrDb: 30, qualityGrade: 'good', qualityWarnings: [],
    ...over
  };
}

test('FF-251 DSP: SNR-gated free F0 range (P5/P95) and comfort zone from a 120->240 Hz glide', () => {
  const res = computeVadAndAcoustics({ pcm16Samples: synthVoice(), sampleRateHz: SR });
  const m = res.objectiveMetrics;
  assert.ok(m.pitchGatedFrames >= 20, `gated frames: ${m.pitchGatedFrames}`);
  assert.ok(m.pitchMinHz >= 105 && m.pitchMinHz <= 145, `min ${m.pitchMinHz}`);
  assert.ok(m.pitchMaxHz >= 205 && m.pitchMaxHz <= 255, `max ${m.pitchMaxHz}`);
  assert.ok(m.pitchComfortLowHz > m.pitchMinHz && m.pitchComfortHighHz < m.pitchMaxHz);
  assert.ok(m.pitchComfortLowHz <= m.pitchMeanHz && m.pitchMeanHz <= m.pitchComfortHighHz);
  assert.ok(m.pitchRangeSemitones >= 7 && m.pitchRangeSemitones <= 14, `semitones ${m.pitchRangeSemitones}`);
});

test('FF-251 DSP: frames below the SNR gate do not define the range; empty audio yields nulls', () => {
  const loud = synthVoice({ f0From: 150, f0To: 150, seconds: 3 });
  // ~6 dB above the pause noise floor: voiced and inside the VAD, but below the 10 dB pitch SNR gate.
  const quietHigh = synthVoice({ f0From: 320, f0To: 320, seconds: 1, amp: 32, noise: 40 });
  const mixed = new Int16Array(loud.length + quietHigh.length);
  mixed.set(loud, 0);
  mixed.set(quietHigh, loud.length);
  const m = computeVadAndAcoustics({ pcm16Samples: mixed, sampleRateHz: SR, speechThresholdDb: -66 }).objectiveMetrics;
  assert.ok(m.pitchMaxHz < 200, `low-SNR 320 Hz frames must be gated out, got max ${m.pitchMaxHz}`);
  const empty = computeVadAndAcoustics({ pcm16Samples: new Int16Array(0) }).objectiveMetrics;
  assert.equal(empty.pitchMinHz, null);
  assert.equal(empty.pitchMaxHz, null);
  assert.equal(empty.pitchRangeSemitones, null);
});

test('FF-251: trial summary uses the known reading word count for WPM, syllable estimate otherwise', () => {
  const analysis = { durationMs: 30000, speechMs: 24000, objectiveMetrics: { syllableRateHz: 5, pitchMinHz: 100, qualityGrade: 'good' } };
  const reading = summarizeVoiceTrial({ trialId: 'reading', analysis, wordCount: READING_WORD_COUNT });
  assert.equal(reading.wpm, Math.round(READING_WORD_COUNT / 0.5));
  assert.equal(reading.wpmSource, 'word_count');
  const spont = summarizeVoiceTrial({ trialId: 'spontaneous', analysis });
  assert.equal(spont.wpmSource, 'syllable_estimate');
  assert.equal(spont.wpm, Math.round(((5 * 60) / 2.2) * 0.8));
  assert.throws(() => summarizeVoiceTrial({ trialId: 'nope', analysis }), /unknown_voice_trial/);
});

test('FF-251: VoiceBaselineProfile combines 3 takes into full range, pressure shift and 3-5 priorities', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const p = buildVoiceBaselineProfile({
    profileId: 'prywatne',
    now,
    trials: [
      trial('reading', { pitchMinHz: 120, pitchMaxHz: 200, wpm: 150 }),
      trial('spontaneous', { pitchMinHz: 105, pitchMaxHz: 240, wpm: 140 }),
      trial('pressure', { pitchMinHz: 115, pitchMaxHz: 270, wpm: 182 })
    ]
  });
  assert.equal(p.kind, 'VoiceBaselineProfile');
  assert.equal(p.map.pitchMinHz, 105);
  assert.equal(p.map.pitchMaxHz, 270);
  assert.equal(p.map.pitchRangeSemitones, Number((12 * Math.log2(270 / 105)).toFixed(1)));
  assert.equal(p.map.pressureWpmShiftPct, 30);
  assert.ok(p.priorities.length >= 3 && p.priorities.length <= 5);
  assert.ok(p.priorities.some(x => x.id === 'pressure_pace'));
  assert.equal(p.recalibrateAfterUtc, '2027-01-12T10:00:00.000Z');
  assert.throws(() => buildVoiceBaselineProfile({ profileId: 'prywatne', trials: [trial('reading')] }), /voice_diagnosis_incomplete/);
});

test('FF-251 AC: recommendations never push the user to lower their voice, for any metric mix', () => {
  const variants = [
    {}, { wpm: 200 }, { wpm: 90 }, { pitchRangeSemitones: 3, pitchMinHz: 200, pitchMaxHz: 240 },
    { pitchStdDevHz: 4 }, { endingCadenceDropPct: 80, endingUptalkCount: 3 }, { qualityGrade: 'poor' },
    { pitchMeanHz: 260, pitchMinHz: 220, pitchMaxHz: 320 }, { hesitationCount: 40, speechSec: 30 }
  ];
  for (const v of variants) {
    const p = buildVoiceBaselineProfile({ profileId: 'prywatne', trials: TRIAL_IDS.map(id => trial(id, v)) });
    assert.ok(p.priorities.length >= 3 && p.priorities.length <= 5, JSON.stringify(v));
    for (const pr of p.priorities) assert.equal(containsForcedLowering(pr.text), false, pr.text);
  }
  assert.equal(containsForcedLowering('Obniż głos o tercję'), true);
  assert.equal(containsForcedLowering('Lower your pitch'), true);
  const narrow = derivePriorities({ pitchRangeSemitones: 4, wpm: 140, pitchMeanHz: 180, pitchStdDevHz: 20, pressureWpmShiftPct: 0 }, TRIAL_IDS.map(id => trial(id)));
  assert.equal(narrow[0].id, 'pitch_range');
});

test('FF-251: 4-week recalibration comparison reports deltas and resolved priorities', () => {
  const first = buildVoiceBaselineProfile({ profileId: 'prywatne', now: new Date('2026-12-01T00:00:00Z'), trials: TRIAL_IDS.map(id => trial(id, { wpm: 190 })) });
  const second = buildVoiceBaselineProfile({ profileId: 'prywatne', now: new Date('2026-12-30T00:00:00Z'), trials: TRIAL_IDS.map(id => trial(id, { wpm: 150, pitchMaxHz: 280 })) });
  const cmp = compareVoiceBaselines(first, second);
  assert.equal(cmp.daysBetween, 29);
  assert.equal(cmp.deltas.wpm, -40);
  assert.equal(cmp.deltas.pitchMaxHz, 20);
  assert.ok(cmp.resolvedPriorities.includes('pace_fast'));
  assert.equal(isRecalibrationDue(first, new Date('2026-12-28T00:00:00Z')), false);
  assert.equal(isRecalibrationDue(first, new Date('2026-12-29T00:00:00Z')), true);
  assert.equal(compareVoiceBaselines(null, second), null);
});

test('FF-251 routes: consent gate, 3-take wizard, encrypted save and view data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-voice-map-'));
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff251-voice-map-0123456789' });
  const handler = createCoachApiHandler({ vault });
  const wavs = {
    reading: path.join(dir, 'reading.wav'),
    spontaneous: path.join(dir, 'spontaneous.wav'),
    pressure: path.join(dir, 'pressure.wav')
  };
  writeWav(wavs.reading, synthVoice({ f0From: 130, f0To: 190, seconds: 4 }));
  writeWav(wavs.spontaneous, synthVoice({ f0From: 110, f0To: 230, seconds: 5 }));
  writeWav(wavs.pressure, synthVoice({ f0From: 140, f0To: 260, seconds: 3 }));

  const ok1 = await handler({ action: 'analyze_voice_trial', profileId: 'prywatne', trialId: 'reading', recordingConsent: true, audioFilePath: wavs.reading });
  assert.equal(ok1.ok, true);
  assert.deepEqual(ok1.pendingTrialIds, ['reading']);

  // Refusing consent aborts the diagnosis and drops already analysed takes; nothing is written.
  const refused = await handler({ action: 'analyze_voice_trial', profileId: 'prywatne', trialId: 'spontaneous', recordingConsent: false, audioFilePath: wavs.spontaneous });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'recording_consent_required');
  assert.deepEqual((await handler({ action: 'get_voice_diagnosis', profileId: 'prywatne' })).pendingTrialIds, []);
  assert.deepEqual(vault.listProfileRecordIds({ profileId: 'prywatne', kind: 'voice_baseline' }), []);

  for (const id of TRIAL_IDS) {
    const r = await handler({ action: 'analyze_voice_trial', profileId: 'prywatne', trialId: id, recordingConsent: true, audioFilePath: wavs[id] });
    assert.equal(r.ok, true, id);
  }
  const incompleteOther = await handler({ action: 'save_voice_baseline', profileId: 'onedynamics', recordingConsent: true });
  assert.equal(incompleteOther.reason, 'voice_diagnosis_incomplete', 'takes are isolated per profile');

  const saved = await handler({ action: 'save_voice_baseline', profileId: 'prywatne', recordingConsent: true });
  assert.equal(saved.ok, true);
  assert.ok(saved.baseline.map.pitchMinHz < saved.baseline.map.pitchMaxHz);
  assert.ok(saved.baseline.map.wpm > 0);
  assert.equal(saved.comparison, null);
  const ids = vault.listProfileRecordIds({ profileId: 'prywatne', kind: 'voice_baseline' });
  assert.equal(ids.length, 1);
  const raw = fs.readFileSync(path.join(dir, 'vault', 'profiles', 'prywatne', 'voice_baseline', `${ids[0]}.enc.json`), 'utf8');
  assert.ok(!raw.includes('pitchMinHz'), 'baseline is stored encrypted');

  const view = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'prywatne' });
  assert.equal(view.voiceBaseline.latest.kind, 'VoiceBaselineProfile');
  assert.equal(view.voiceBaseline.recalibrationDue, false);
  const other = await handler({ action: 'get_view_data', view: 'progress', profileId: 'onedynamics' });
  assert.equal(other.voiceBaseline.latest, null);

  const noTake = await handler({ action: 'analyze_voice_trial', profileId: 'prywatne', trialId: 'reading', recordingConsent: true });
  assert.equal(noTake.reason, 'no_trial_recording');
});
