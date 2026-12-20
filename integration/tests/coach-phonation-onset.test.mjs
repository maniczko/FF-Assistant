import test from 'node:test';
import assert from 'node:assert/strict';
import { PHONIATRIC_ALERT } from '../coach/voice-warmup.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { containsForcedRegisterAdvice, phonationMotorFixes } from '../coach/phonation-onset.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { buildHybridAstraInstruction } from '../coach/coach-orchestrator.mjs';

const SR = 16000;

function makeRng(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s / 0x7fffffff) * 2 - 1; };
}

// One synthetic phrase: soft = 120 ms amplitude ramp, hard = instant start with overshoot,
// breathy = 120 ms low-pass (aspiration-like) noise before voicing, sibilant = 120 ms high-pass noise ("s").
function phrase(kind, rnd, { sec = 1.2, f0 = 150, noise = 0 } = {}) {
  const n = Math.round(sec * SR);
  const out = new Float64Array(n);
  const leadN = kind === 'breathy' || kind === 'sibilant' ? Math.round(0.12 * SR) : 0;
  let ph = 0; let ma = 0; let prevW = 0;
  for (let i = 0; i < n; i += 1) {
    if (i < leadN) {
      const w = rnd();
      if (kind === 'breathy') { ma = ma * 0.9 + w * 0.1; out[i] = 0.9 * ma; } else { out[i] = (0.35 * (w - prevW)) / 2; prevW = w; }
      continue;
    }
    const j = i - leadN;
    ph += (2 * Math.PI * f0) / SR;
    let amp = 0.6;
    if (kind === 'soft') amp *= Math.min(1, j / (0.12 * SR));
    if (kind === 'hard' && j < 0.03 * SR) amp *= 1.3;
    out[i] = (amp * (Math.sin(ph) + 0.4 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph))) / 1.6 + noise * rnd();
  }
  return out;
}

function clip(kinds, opts = {}) {
  const rnd = makeRng(11);
  const parts = [];
  for (const k of kinds) { parts.push(phrase(k, rnd, opts)); parts.push(new Float64Array(Math.round(0.6 * SR))); }
  const lead = Math.round(0.3 * SR);
  const pcm = new Int16Array(parts.reduce((a, p) => a + p.length, 0) + lead);
  let o = lead;
  for (const p of parts) {
    for (let i = 0; i < p.length; i += 1) pcm[o + i] = Math.round(Math.max(-1, Math.min(1, p[i])) * 20000);
    o += p.length;
  }
  return pcm;
}

const phonationOf = (kinds, opts) => computeVadAndAcoustics({ pcm16Samples: clip(kinds, opts), sampleRateHz: SR }).objectiveMetrics.phonation;

test('FF-253 DSP: onset classified soft / hard / breathy from the real segmenter; sibilant lead is not "breathy"', () => {
  const soft = phonationOf(['soft', 'soft', 'soft']);
  assert.equal(soft.dominantOnset, 'soft');
  assert.ok(soft.onsetRiseMsMedian >= 40, `soft rise ${soft.onsetRiseMsMedian}`);
  const hard = phonationOf(['hard', 'hard', 'hard']);
  assert.equal(hard.dominantOnset, 'hard');
  assert.ok(hard.onsetRiseMsMedian <= 15 && hard.onsetSharpness > soft.onsetSharpness);
  const breathy = phonationOf(['breathy', 'breathy', 'breathy']);
  assert.equal(breathy.dominantOnset, 'breathy');
  assert.ok(breathy.onsets.every(o => o.voicingLeadMs >= 60 && o.leadZcr < 0.25));

  const s = phonationOf(['sibilant', 'sibilant', 'sibilant']);
  assert.equal(s.evaluatedOnsets, 0);
  assert.equal(s.skippedConsonantOnsets, 3);
  assert.equal(s.dominantOnset, null);
  assert.equal(s.dominantReason, 'too_few_onsets');

  const mixed = phonationOf(['soft', 'hard', 'breathy', 'sibilant']);
  assert.deepEqual(mixed.counts, { soft: 1, hard: 1, breathy: 1 });
  assert.equal(mixed.dominantOnset, 'mixed');
  assert.equal(mixed.confidence, 'estimate');
  assert.ok(mixed.onsets[0].tMs >= 250 && mixed.onsets[0].tMs <= 340, `timestamp ${mixed.onsets[0].tMs}`);

  const empty = computeVadAndAcoustics({ pcm16Samples: new Int16Array(0) });
  assert.equal(empty.objectiveMetrics.phonation, null);
});

test('FF-253 DSP: HNR estimate drops with added noise (roughness), clean voice is not flagged', () => {
  const clean = phonationOf(['soft', 'soft', 'soft']);
  const noisy = phonationOf(['soft', 'soft', 'soft'], { noise: 0.25 });
  assert.ok(clean.hnrDbMedian > noisy.hnrDbMedian + 6, `${clean.hnrDbMedian} vs ${noisy.hnrDbMedian}`);
  assert.equal(clean.roughnessFlag, false);
  assert.equal(noisy.roughnessFlag, true);
  assert.equal(clean.f0InstabilityPct, 0);
});

test('FF-253 AC: guard blocks "speak lower to sound serious" (PL/EN) without false positives', () => {
  for (const bad of [
    'Mów niżej, żeby brzmieć poważniej.',
    'Mów trochę niżej na początku prezentacji',
    'Obniż głos o kilka tonów, by zyskać autorytet',
    'Używaj niższego głosu w negocjacjach',
    'Zejdź z tonem w dół, wtedy zabrzmisz pewniej',
    'Speak lower to sound more authoritative',
    'Lower your pitch at the end',
    'Try a deeper voice'
  ]) assert.equal(containsForcedRegisterAdvice(bad), true, bad);
  for (const ok of [
    'Mów wolniej i rób pauzę po liczbach',
    'Obniż tempo na liczbach',
    'Poniżej znajdziesz ćwiczenie oddechowe',
    'Kończ zdanie kadencją w dół (↓) w naturalnym zakresie',
    'Lower the pace before key numbers'
  ]) assert.equal(containsForcedRegisterAdvice(ok), false, ok);
});

test('FF-253 AC: audio report carries onset type + release drills and drops forced-register advice; text mode returns null', () => {
  const metrics = computeVadAndAcoustics({ pcm16Samples: clip(['hard', 'hard', 'hard']), sampleRateHz: SR }).objectiveMetrics;
  const transcript = 'Iwo 0:01: Rekomenduję wdrożenie w marcu. Iwo 0:05: Budżet jest gotowy.';
  const raw = {
    voiceCoach: {
      status: 'evaluated',
      subjectiveObservations: {
        dictionScore: 4, intonationScore: 3, sentenceEndingsQualityScore: 3,
        strengthToKeep: 'Wyraźna dykcja',
        motorFixes: [
          { title: 'Autorytet', rootCause: 'Wysoki głos', drill: 'Mów niżej, żeby brzmieć poważniej', targetCue: 'Niżej' },
          { title: 'Tempo', rootCause: 'Pośpiech', drill: 'Pauza 1 s po każdej liczbie', targetCue: 'Pauza' }
        ],
        phonationOnset: { dominant: 'hard', examples: [{ time: '00:01', type: 'hard' }, { time: 'x', type: 'hard' }, { time: '00:05', type: 'loud' }] },
        notes: ['00:01–00:03 – twardy start frazy', '00:04–00:06 – obniż głos, będzie poważniej']
      }
    },
    postMeetingSummary: { topImprovements: ['Speak lower to sound senior', 'Domykaj zdania kadencją'], topActions: [], nextDayDrill: 'Mów niżej przez cały dzień' }
  };
  const audio = buildLocalCoachDraft({ meetingId: 'm253', transcriptText: transcript, userSpeaker: 'Iwo', mode: 'audio_plus_transcript', hasAudio: true, acousticMetrics: metrics, rawAiReport: raw });
  const vc = audio.voiceCoach;
  assert.equal(vc.objectiveMeasurements.phonation.dominantOnset, 'hard');
  const titles = vc.subjectiveObservations.motorFixes.map(f => f.title);
  assert.deepEqual(titles, ['Tempo', 'Twardy atak głosowy'], 'forced-lowering fix removed, local jaw/larynx release drill added');
  assert.match(vc.subjectiveObservations.motorFixes[1].drill, /żuchw/);
  assert.equal(vc.subjectiveObservations.notes.length, 1);
  assert.equal(vc.subjectiveObservations.blockedRegisterAdviceCount, 2);
  assert.deepEqual(vc.subjectiveObservations.phonationOnsetAi, [{ time: '00:01', type: 'hard', confidence: 'ai_observation' }]);
  assert.deepEqual(audio.postMeetingSummary.topImprovements, ['Domykaj zdania kadencją']);
  assert.ok(!containsForcedRegisterAdvice(audio.postMeetingSummary.nextDayDrill));

  const text = buildLocalCoachDraft({ meetingId: 'm253t', transcriptText: transcript, userSpeaker: 'Iwo', mode: 'text_only', hasAudio: false, acousticMetrics: metrics, rawAiReport: raw });
  assert.equal(text.voiceCoach.status, 'not_evaluated');
  assert.equal(text.voiceCoach.objectiveMeasurements, null, 'no onset type without audio');

  assert.deepEqual(phonationMotorFixes(null), []);
  assert.equal(phonationMotorFixes({ dominantOnset: 'breathy', roughnessFlag: true }).length, 2);
  const roughness = phonationMotorFixes({ dominantOnset: 'soft', roughnessFlag: true })[0];
  assert.ok(roughness.drill.includes(PHONIATRIC_ALERT), 'roughness and warm-up use the same safety guidance');
  assert.match(PHONIATRIC_ALERT, /dłużej niż 2 tygodnie/);
  assert.match(PHONIATRIC_ALERT, /Krwioplucie lub duszność wymagają pilnej pomocy medycznej/);
  assert.equal(phonationMotorFixes({ dominantOnset: 'soft', roughnessFlag: false }).length, 0);
  for (const fx of phonationMotorFixes({ dominantOnset: 'hard', roughnessFlag: true })) {
    assert.equal(containsForcedRegisterAdvice(`${fx.title} ${fx.rootCause} ${fx.drill} ${fx.targetCue}`), false);
  }
});

test('FF-253: Astra prompt asks for onset type with timestamps, forbids lowering the register and shows phonation telemetry', () => {
  const metrics = computeVadAndAcoustics({ pcm16Samples: clip(['soft', 'soft', 'soft']), sampleRateHz: SR }).objectiveMetrics;
  const p = buildHybridAstraInstruction({ userSpeaker: 'Iwo', vadMetrics: metrics });
  assert.match(p, /phonationOnset/);
  assert.match(p, /NEVER recommend speaking lower/);
  assert.match(p, /dominantOnset=soft/);
  assert.ok(!/Phonation estimate/.test(buildHybridAstraInstruction({ userSpeaker: 'Iwo' })));
});
