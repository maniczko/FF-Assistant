import test from 'node:test';
import assert from 'node:assert/strict';
import { blindCards } from '../coach/blind-assessment.mjs';
import {
  evaluateRepeatabilityAndGain,
  evaluateCorpusValidation,
  formatValidationReport,
  continuousPairStats
} from '../coach/validation-comparator.mjs';

test('FF-265 (T-04): 3 identical-sample repeats + 2 mic gain takes pass human-approved thresholds while lufs remains informational', () => {
  const appRuns = [
    {
      sampleId: 'I1',
      takeType: 'repeat',
      runIndex: 1,
      metrics: { f0MedianHz: 142.1, pitchRangeSt: 7.4, speechRateSps: 4.3, endingFadeDb: -3.2, fillerCount: 2, lufs: -18.5 },
      scores: { voice: 4.0, prosody: 3.5 }
    },
    {
      sampleId: 'I1',
      takeType: 'repeat',
      runIndex: 2,
      metrics: { f0MedianHz: 142.3, pitchRangeSt: 7.5, speechRateSps: 4.3, endingFadeDb: -3.1, fillerCount: 2, lufs: -18.5 },
      scores: { voice: 4.0, prosody: 3.5 }
    },
    {
      sampleId: 'I1',
      takeType: 'repeat',
      runIndex: 3,
      metrics: { f0MedianHz: 142.0, pitchRangeSt: 7.4, speechRateSps: 4.4, endingFadeDb: -3.3, fillerCount: 2, lufs: -18.6 },
      scores: { voice: 4.0, prosody: 3.5 }
    },
    {
      sampleId: 'I1',
      takeType: 'gain_low',
      runIndex: 4,
      metrics: { f0MedianHz: 141.9, pitchRangeSt: 7.3, speechRateSps: 4.3, endingFadeDb: -3.4, fillerCount: 2, lufs: -26.0 },
      scores: { voice: 4.0, prosody: 3.5 }
    },
    {
      sampleId: 'I1',
      takeType: 'gain_high',
      runIndex: 5,
      metrics: { f0MedianHz: 142.4, pitchRangeSt: 7.5, speechRateSps: 4.4, endingFadeDb: -3.0, fillerCount: 2, lufs: -14.2 },
      scores: { voice: 4.0, prosody: 3.5 }
    }
  ];

  const thresholds = {
    approvedByHuman: true,
    metrics: {
      f0MedianHz: { maxRepeatSpread: 2.0, maxGainDiff: 3.0 },
      pitchRangeSt: { maxRepeatSpread: 0.5, maxGainDiff: 0.8 },
      speechRateSps: { maxRepeatSpread: 0.3, maxGainDiff: 0.4 },
      endingFadeDb: { maxRepeatSpread: 1.0, maxGainDiff: 1.5 },
      fillerCount: { maxRepeatSpread: 1, maxGainDiff: 1 },
      lufs: { informational: true }
    },
    scores: {
      voice: { maxRepeatSpread: 0.5, maxGainDiff: 0.5 },
      prosody: { maxRepeatSpread: 0.5, maxGainDiff: 0.5 }
    }
  };

  const report = evaluateRepeatabilityAndGain({ sampleId: 'I1', appRuns, thresholds });
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.samplesReady, true);
  assert.equal(report.metrics.f0MedianHz.repeat.spread, 0.3);
  assert.equal(report.metrics.f0MedianHz.gain.absDiff, 0.5);
  assert.equal(report.metrics.lufs.status, 'INFORMATIONAL');
  assert.equal(report.metrics.lufs.gain.absDiff, 11.8);
  assert.equal(report.metrics.hnrDb.repeat.mean, null); // missing metric stays null, never 0

  // Without human threshold approval, verdict must not be PASS
  const unapproved = evaluateRepeatabilityAndGain({
    sampleId: 'I1',
    appRuns,
    thresholds: { ...thresholds, approvedByHuman: false }
  });
  assert.equal(unapproved.verdict, 'PENDING_THRESHOLD_APPROVAL');

  const md = formatValidationReport(report);
  assert.match(md, /FF-265 \(T-04\)/);
  assert.match(md, /PASS/);
});

test('FF-265 (T-04): fails closed on excessive gain drift or incomplete repeats (< 3)', () => {
  const onlyTwo = [
    { sampleId: 'I1', takeType: 'repeat', metrics: { f0MedianHz: 140 }, scores: { voice: 4 } },
    { sampleId: 'I1', takeType: 'repeat', metrics: { f0MedianHz: 140 }, scores: { voice: 4 } }
  ];
  const pending = evaluateRepeatabilityAndGain({
    sampleId: 'I1',
    appRuns: onlyTwo,
    thresholds: { approvedByHuman: true, metrics: { f0MedianHz: { maxRepeatSpread: 1, maxGainDiff: 2 } } }
  });
  assert.equal(pending.verdict, 'PENDING_SAMPLES');
  assert.equal(pending.samplesReady, false);

  const drifted = [
    ...onlyTwo,
    { sampleId: 'I1', takeType: 'repeat', metrics: { f0MedianHz: 140 }, scores: { voice: 4 } },
    { sampleId: 'I1', takeType: 'gain_low', metrics: { f0MedianHz: 140 }, scores: { voice: 4 } },
    { sampleId: 'I1', takeType: 'gain_high', metrics: { f0MedianHz: 165 }, scores: { voice: 2.5 } }
  ];
  const failed = evaluateRepeatabilityAndGain({
    sampleId: 'I1',
    appRuns: drifted,
    thresholds: {
      approvedByHuman: true,
      metrics: { f0MedianHz: { maxRepeatSpread: 1, maxGainDiff: 3 } },
      scores: { voice: { maxRepeatSpread: 0.5, maxGainDiff: 0.5 } }
    }
  });
  assert.equal(failed.verdict, 'FAIL');
  assert.equal(failed.metrics.f0MedianHz.status, 'FAIL');
  assert.equal(failed.scores.voice.status, 'FAIL');
});

test('FF-270 (T-09): compares corpus against Praat reference, blind trainers (blind-assessment.mjs) and listener panel', () => {
  const sampleCount = 20;
  const appRuns = [];
  const praatReference = [];
  const blindSpec = [];
  const listenerPanel = [];

  for (let i = 0; i < sampleCount; i += 1) {
    const sid = `S${String(i + 1).padStart(2, '0')}`;
    const baseF0 = 115 + i * 4.5;
    const baseRate = 3.2 + (i % 5) * 0.45;
    const baseScore = 2.0 + Math.floor(i / 4) * 0.5; // 2.0 .. 4.0
    appRuns.push({
      sampleId: sid,
      takeType: 'corpus',
      metrics: {
        f0MedianHz: baseF0 + (i % 2 === 0 ? 0.8 : -0.6),
        speechRateSps: Number((baseRate + 0.08).toFixed(2)),
        endingFadeDb: -2.0 - (i % 4) * 0.6
      },
      scores: { voice: baseScore, prosody: baseScore }
    });
    praatReference.push({
      sampleId: sid,
      metrics: {
        f0MedianHz: baseF0,
        speechRateSps: baseRate,
        endingFadeDb: -2.1 - (i % 4) * 0.6
      }
    });
    blindSpec.push({
      permission: 'synthetic',
      language: i % 2 === 0 ? 'pl' : 'en',
      scenario: i % 3 === 0 ? 'decision' : 'question'
    });
    listenerPanel.push(
      { sampleId: sid, raterId: 'L1', listenability: Math.min(5, baseScore + 0.2), listeningEffort: Math.max(1, 5.2 - baseScore) },
      { sampleId: sid, raterId: 'L2', listenability: Math.min(5, baseScore), listeningEffort: Math.max(1, 5.0 - baseScore) }
    );
  }

  const { cards, key } = blindCards(blindSpec);
  for (const deck of cards) {
    for (const card of deck) {
      const idx = key[card.code].index;
      const aiScore = appRuns[idx].scores.voice;
      card.scores.voice = aiScore;
      card.scores.prosody = Math.min(5, aiScore + 0.5);
      card.timestampMs = 1500;
      card.strength = 'Wyraźne zamknięcie frazy';
      card.exercise = 'Pauza przed liczbą';
      card.confidence = 'high';
      card.wrongSpeaker = false;
      card.unsupportedAudio = false;
    }
  }

  const thresholds = {
    approvedByHuman: true,
    minSamples: 20,
    praat: {
      f0MedianHz: { maxMae: 2.0, maxAbsBias: 1.0, minSpearman: 0.95, minPearson: 0.95 },
      speechRateSps: { maxMae: 0.25, minSpearman: 0.9 },
      endingFadeDb: { maxMae: 0.5, minSpearman: 0.9 }
    },
    trainers: {
      voice: { maxMae: 0.5, minWithinHalf: 0.8, minSpearman: 0.8 },
      prosody: { maxMae: 0.6, minWithinHalf: 0.8, minSpearman: 0.8 }
    },
    listeners: {
      minSpearmanWithVoice: 0.8,
      minListenabilityMean: 2.5
    }
  };

  const report = evaluateCorpusValidation({
    appRuns,
    praatReference,
    blindTrainers: { key, decks: cards, sampleOrder: appRuns.map(r => r.sampleId) },
    listenerPanel,
    thresholds
  });

  assert.equal(report.overallVerdict, 'PASS');
  assert.equal(report.corpusSize, 20);
  assert.equal(report.praatMatchedSamples, 20);
  assert.equal(report.humanEquivalenceVerified, false); // never overclaimed
  assert.equal(report.praat.f0MedianHz.status, 'PASS');
  assert.equal(report.praat.f0MedianHz.mae, 0.7);
  assert.ok(report.praat.f0MedianHz.spearman > 0.99);
  assert.equal(report.praat.hnrDb.mae, null); // missing metric strictly null
  assert.equal(report.trainers.ready, true);
  assert.equal(report.trainers.dimensions.voice.status, 'PASS');
  assert.equal(report.trainers.dimensions.voice.aiVsHumanMean.mae, 0);
  assert.equal(report.listeners.status, 'PASS');
  assert.ok(report.listeners.voiceVsListenabilitySpearman > 0.9);
  assert.ok(report.listeners.voiceVsEffortSpearman < -0.9);

  const md = formatValidationReport(report);
  assert.match(md, /FF-270 \(T-09\)/);
  assert.match(md, /praat \| f0MedianHz/);
  assert.match(md, /trainers \| voice/);
  assert.match(md, /listeners \| listenability/);
});

test('FF-270 (T-09): empty or undersized corpus stays PENDING_CORPUS with null metrics', () => {
  const report = evaluateCorpusValidation({
    appRuns: [{ sampleId: 'S01', takeType: 'corpus', metrics: { f0MedianHz: 150 }, scores: { voice: 4 } }],
    praatReference: [{ sampleId: 'S01', metrics: { f0MedianHz: 149 } }],
    thresholds: {
      approvedByHuman: true,
      minSamples: 20,
      praat: { f0MedianHz: { maxMae: 2.0 } }
    }
  });
  assert.equal(report.overallVerdict, 'PENDING_CORPUS');
  assert.equal(report.praat.f0MedianHz.status, 'PENDING_CORPUS');
  assert.deepEqual(continuousPairStats([]), {
    n: 0, mae: null, rmse: null, bias: null, maxAbsError: null, pearson: null, spearman: null
  });
});

test('FF-265/FF-270 privacy guard: rejects WAV files, audio data URIs, paths and speaker/transcript fields', () => {
  assert.throws(() => evaluateRepeatabilityAndGain({
    sampleId: 'I1',
    appRuns: [{ sampleId: 'I1', takeType: 'repeat', audioFilePath: 'C:\\Users\\Iwo\\voice.wav', metrics: {} }]
  }), /validation_forbidden_field/);

  assert.throws(() => evaluateCorpusValidation({
    appRuns: [{ sampleId: 'C:\\Users\\Iwo\\I1.wav', takeType: 'corpus', metrics: {} }]
  }), /validation_personal_or_audio_ref_blocked/);

  assert.throws(() => evaluateCorpusValidation({
    appRuns: [{ sampleId: 'S01', takeType: 'corpus', metrics: {}, transcript: 'Tajna rozmowa klienta' }]
  }), /validation_forbidden_field/);
});
