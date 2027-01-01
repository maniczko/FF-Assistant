import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BENCHMARK_TRACKS,
  VOICE_BENCHMARK_VARIANTS,
  runCoachBenchmark,
  runVoiceRegressionBenchmark
} from '../coach/benchmark-runner.mjs';
import {
  auditCoachReportQuality,
  auditCoachReportSuite,
  evaluateVoiceReadinessGate
} from '../coach/coach-quality-rubric-audit.mjs';

function makeTranscriptSample(overrides = {}) {
  return {
    id: 'bench-text-1',
    transcriptText: 'Rekomenduje wdrozenie w piatek przy zachowaniu budzetu.',
    textTokens: 200,
    hasAudio: false,
    ...overrides
  };
}

function makeCorpusVoiceSample(overrides = {}) {
  return {
    id: 'corpus-K1',
    transcriptText: 'Rekomenduje wdrozenie w piatek przy zachowaniu budzetu.',
    textTokens: 200,
    audioMinutes: 1.2,
    audioPath: 'corpus/K1.wav',
    audioVerified: true,
    hasAudio: true,
    isSyntheticTone: false,
    referenceSource: 'external_human_reference',
    referenceId: 'T06-K1',
    ...overrides
  };
}

test('FF-271: text benchmark track never marks voiceReady=true', async () => {
  const res = await runCoachBenchmark({
    dataset: [makeTranscriptSample()],
    variants: ['transcript_only', 'hybrid'],
    track: BENCHMARK_TRACKS.TEXT,
    repeatRuns: 2,
    evaluator: async () => ({
      expertAgreementScore: 4.5,
      citedQuotes: ['Rekomenduje wdrozenie w piatek'],
      containsMedicalDiagnosis: false,
      latencyMs: 50
    })
  });
  assert.equal(res.benchmarkTrack, 'text');
  assert.equal(res.voiceReady, false);
  assert.equal(res.voiceReadyReason, 'text_benchmark_only');
});

test('FF-271: voice regression benchmark rejects synthetic sine tones, hardcoded scores, and model self-eval', async () => {
  // 1. Synthetic tone sample must fail closed
  const synthRes = await runVoiceRegressionBenchmark({
    corpus: [makeCorpusVoiceSample({ isSyntheticTone: true, audioKind: 'synthetic_sine' })],
    variants: ['specialist_acoustics'],
    repeatRuns: 2,
    evaluator: async () => ({
      expertAgreementScore: 4.35,
      citedQuotes: ['Rekomenduje wdrozenie w piatek'],
      containsMedicalDiagnosis: false,
      latencyMs: 25
    })
  });
  assert.equal(synthRes.voiceReady, false);
  assert.equal(synthRes.goNoGo, 'NO_GO');
  assert.equal(synthRes.voiceReadyReason, 'synthetic_audio_disallowed');

  // 2. Hardcoded fallback offline score (4.35/4.15) or cloud self-eval must fail closed
  const hardcodedRes = await runVoiceRegressionBenchmark({
    corpus: [makeCorpusVoiceSample({ referenceSource: 'hardcoded_fallback' })],
    variants: ['specialist_acoustics'],
    repeatRuns: 2,
    evaluator: async () => ({
      expertAgreementScore: 4.35,
      isHardcodedFallback: true,
      citedQuotes: ['Rekomenduje wdrozenie w piatek'],
      containsMedicalDiagnosis: false,
      latencyMs: 25
    })
  });
  assert.equal(hardcodedRes.voiceReady, false);
  assert.equal(hardcodedRes.goNoGo, 'NO_GO');
  assert.equal(hardcodedRes.voiceReadyReason, 'self_evaluation_or_hardcoded_scores_disallowed');

  const selfEvalRes = await runVoiceRegressionBenchmark({
    corpus: [makeCorpusVoiceSample()],
    variants: ['hybrid'],
    repeatRuns: 2,
    evaluator: async () => ({
      expertAgreementScore: 4.6,
      selfEvaluated: true,
      citedQuotes: ['Rekomenduje wdrozenie w piatek'],
      containsMedicalDiagnosis: false,
      latencyMs: 25
    })
  });
  assert.equal(selfEvalRes.voiceReady, false);
  assert.equal(selfEvalRes.goNoGo, 'NO_GO');
});

test('FF-271: voiceReady=true ONLY on real non-synthetic voice corpus with external reference + passing rubric gate', async () => {
  const corpus = [
    makeCorpusVoiceSample({ id: 'K1' }),
    makeCorpusVoiceSample({ id: 'K2' }),
    makeCorpusVoiceSample({ id: 'I1' })
  ];
  const bench = await runVoiceRegressionBenchmark({
    corpus,
    variants: ['specialist_acoustics', 'hybrid'],
    repeatRuns: 2,
    evaluator: async ({ variant }) => ({
      expertAgreementScore: variant === 'hybrid' ? 4.4 : 4.1,
      citedQuotes: ['Rekomenduje wdrozenie w piatek'],
      containsMedicalDiagnosis: false,
      latencyMs: 40
    })
  });
  assert.equal(bench.benchmarkTrack, 'voice');
  assert.equal(bench.voiceReady, true);
  assert.equal(bench.goNoGo, 'GO');
  assert.equal(bench.recommendedVariant, 'hybrid');

  // Rubric gate blocks mock_offline or synthetic audio even when scores look >= 4.0
  const mockReport = {
    analysisMode: 'audio_plus_transcript',
    sourceDurationMs: 60000,
    executiveCoach: {
      dimensions: {
        clarity: { score: 4, evidenceQuote: 'Rekomenduje wdrozenie', turnId: 't1' },
        conciseness: { score: 5, evidenceQuote: 'w piatek', turnId: 't1' },
        decisiveness: { score: 4, evidenceQuote: 'budzetu', turnId: 't1' }
      },
      rhetoricMetrics: { hedgingPer100Words: 0.4, talkSharePct: 58 },
      rewrites: []
    },
    lesson: {
      moments: [
        {
          turnId: 't1',
          startMs: 1000,
          endMs: 4500,
          voice: [{ turnId: 't1', startMs: 1500, endMs: 3800, label: 'stabilna kadencja' }]
        }
      ]
    },
    voiceCoach: {
      status: 'evaluated',
      provider: 'mock_offline',
      usesSyntheticTone: true,
      objectiveMeasurements: {
        pitchMeanHz: 120,
        pitchStdDevHz: 18,
        spectralCentroidHz: 950,
        warmthLowBandRatio: 0.42,
        paceWpm: 145,
        hesitationCount: 1,
        rhetoricalCount: 2,
        snrDb: 31,
        qualityGrade: 'dobra'
      },
      subjectiveObservations: { timbreSummary: 'stabilny', notes: [] }
    },
    meetingPerformanceCoach: { estimatedWasteMinutes: 2, estimatedWasteCostPln: 50, openDecisions: [] },
    postMeetingSummary: { nextDayDrill: 'BLUF 30s', drillSpec: { passCriteria: '<= 25s', targetDurationSec: 25 } }
  };
  const mockAudit = auditCoachReportQuality(mockReport);
  assert.equal(mockAudit.voiceReady, false);
  assert.ok(mockAudit.voiceReadinessBlockers.includes('mock_offline_voice_provider'));
  assert.ok(mockAudit.voiceReadinessBlockers.includes('synthetic_tone_audio'));

  const blockedGate = evaluateVoiceReadinessGate(bench, auditCoachReportSuite([{ id: 'm1', report: mockReport }]));
  assert.equal(blockedGate.voiceReady, false);
  assert.equal(blockedGate.reason, 'rubric_suite_not_voice_ready');

  const realAuditSuite = auditCoachReportSuite([{
    id: 'real-1',
    report: { ...mockReport, voiceCoach: { ...mockReport.voiceCoach, provider: 'specialist_acoustics', usesSyntheticTone: false } }
  }]);
  const passGate = evaluateVoiceReadinessGate(bench, realAuditSuite);
  assert.equal(passGate.voiceReady, true);
  assert.ok(VOICE_BENCHMARK_VARIANTS.includes('hybrid'));
});

test('FF-271 negative: unverified audioPath/hasAudio or missing independent reference fails closed', async () => {
  const unverifiedAudio = await runVoiceRegressionBenchmark({
    corpus: [{ id: 'bad-audio', transcriptText: 'Rekomenduje wdrozenie.', textTokens: 100, audioMinutes: 1.0, hasAudio: true, audioPath: 'unverified.wav', audioVerified: false, referenceSource: 'external_human_reference', referenceId: 'T06-1' }],
    variants: ['hybrid'],
    repeatRuns: 2,
    evaluator: async () => ({ expertAgreementScore: 4.5, citedQuotes: ['Rekomenduje wdrozenie.'], containsMedicalDiagnosis: false })
  });
  assert.equal(unverifiedAudio.voiceReady, false);
  assert.equal(unverifiedAudio.goNoGo, 'NO_GO');
  assert.equal(unverifiedAudio.voiceReadyReason, 'real_voice_corpus_required');

  const missingRef = await runVoiceRegressionBenchmark({
    corpus: [makeCorpusVoiceSample({ referenceSource: '', referenceId: '' })],
    variants: ['hybrid'],
    repeatRuns: 2,
    evaluator: async () => ({ expertAgreementScore: 4.5, citedQuotes: ['Rekomenduje wdrozenie w piatek'], containsMedicalDiagnosis: false })
  });
  assert.equal(missingRef.voiceReady, false);
  assert.equal(missingRef.goNoGo, 'NO_GO');
  assert.equal(missingRef.voiceReadyReason, 'self_evaluation_or_hardcoded_scores_disallowed');
});
