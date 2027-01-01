import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditCoachReportQuality,
  auditCoachReportSuite,
  evaluateVoiceReadinessGate
} from '../coach/coach-quality-rubric-audit.mjs';
import {
  runVoiceRegressionBenchmark
} from '../coach/benchmark-runner.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';

function makePassingAudioReport({
  id = 'pl-audio-1',
  language = 'pl',
  rewrites = null,
  transcriptLines = null
} = {}) {
  const defaultLines = language === 'en'
    ? [
        ['00:05', 'We commit to 45000 USD by 15 May with 99.9% SLA.'],
        ['00:18', 'The second milestone delivers 12 modules on 30 June.'],
        ['00:32', 'Risk buffer is 5 business days before 10 July launch.'],
        ['00:46', 'Monthly run rate stays at 8500 USD after 1 August.'],
        ['01:00', 'Training covers 24 operators during week 2 of September.'],
        ['01:14', 'Phase one migrates 300 users on 14 October evening.'],
        ['01:28', 'Penalty cap equals 10% of the 120000 USD contract.'],
        ['01:42', 'Security audit finishes on 22 November with zero blockers.'],
        ['01:56', 'Support response stays under 2 hours for P1 incidents.'],
        ['02:10', 'Final sign-off is scheduled for 5 December at 10:00.']
      ]
    : [
        ['00:05', 'Rekomenduję start 15 maja za 45000 PLN przy SLA 99.9%.'],
        ['00:18', 'Drugi etap obejmuje 12 modułów do 30 czerwca tego roku.'],
        ['00:32', 'Bufor ryzyk wynosi 5 dni roboczych przed 10 lipca.'],
        ['00:46', 'Koszt utrzymania to 8500 PLN miesięcznie od 1 sierpnia.'],
        ['01:00', 'Szkolenie obejmie 24 osoby w drugim tygodniu września.'],
        ['01:14', 'Pierwsza migracja przeniesie 300 kont 14 października.'],
        ['01:28', 'Limit kar umownych wynosi 10% z kontraktu 120000 PLN.'],
        ['01:42', 'Audyt bezpieczeństwa kończymy 22 listopada bez blokerów.'],
        ['01:56', 'Czas reakcji dla awarii P1 nie przekroczy 2 godzin.'],
        ['02:10', 'Odbiór końcowy zaplanowaliśmy na 5 grudnia o 10:00.']
      ];

  const lines = transcriptLines || defaultLines;
  const transcriptText = lines.map(([ts, txt]) => `Marek ${ts}: ${txt}`).join('\n');
  const durationMs = 150000;

  const builtRewrites = rewrites || lines.map(([ts, txt], idx) => {
    const [mm, ss] = ts.split(':').map(Number);
    const startMs = (mm * 60 + ss) * 1000;
    return {
      turnId: `t${idx + 1}`,
      timestampMs: startMs,
      anchorVerified: true,
      originalUtterance: txt,
      improvedExecutiveVersion: txt,
      weaknessReason: language === 'en' ? 'Lead with the decision first.' : 'Postaw decyzję na początku zdania.'
    };
  });

  const report = {
    meetingId: id,
    analysisMode: 'audio_plus_transcript',
    sourceDurationMs: durationMs,
    audioCoverage: { complete: true, confirmed: true, minutes: 2.5 },
    executiveCoach: {
      overallScore: 4.0,
      dimensions: {
        clarity: { score: 4.5, evidenceQuote: lines[0][1], turnId: 't1' },
        conciseness: { score: 4.0, evidenceQuote: lines[1][1], turnId: 't2' },
        executivePresence: { score: 3.5, evidenceQuote: lines[2][1], turnId: 't3' },
        decisionCommunication: { score: 4.0, evidenceQuote: lines[3][1], turnId: 't4' }
      },
      rhetoricMetrics: { hedgingPer100Words: 0.5, talkSharePct: 54 },
      rewrites: builtRewrites,
      continuityCheck: { previousFocus: 'Pauza 600 ms przed kwotą i terminem.' }
    },
    voiceCoach: {
      status: 'evaluated',
      provider: 'specialist_acoustics',
      usesSyntheticTone: false,
      selfEvaluated: false,
      objectiveMeasurements: {
        pitchMeanHz: 142.5,
        pitchStdDevHz: 19.2,
        spectralCentroidHz: 920,
        warmthLowBandRatio: 0.44,
        paceWpm: 146,
        hesitationCount: 1,
        rhetoricalCount: 4,
        snrDb: 28.4,
        clippingRatioPct: 0.0,
        qualityGrade: 'good'
      },
      subjectiveObservations: {
        dictionScore: 4.0,
        intonationScore: 4.0,
        sentenceEndingsQualityScore: 4.5,
        timbreScore: 4.0,
        timbreSummary: 'Stabilny, wyraźny ton w komfortowym rejestrze.',
        strengthToKeep: 'Wyraźna kadencja i stabilne tempo przy kwotach.',
        notes: ['00:05-00:09 Wyraźne domknięcie frazy przy kwocie.']
      }
    },
    meetingPerformanceCoach: {
      overallScore: 4.0,
      estimatedWasteMinutes: 2,
      estimatedWasteCostPln: 60,
      openDecisions: ['Zatwierdzenie terminu 15 maja przez dyrektora IT.']
    },
    polishCoach: {
      status: language === 'pl' ? 'evaluated' : 'not_evaluated',
      overallScore: language === 'pl' ? 4.5 : null,
      rewrites: []
    },
    englishCoach: {
      status: language === 'en' ? 'evaluated' : 'not_evaluated',
      items: language === 'en'
        ? [{
            turnId: 't1',
            timestampMs: 5000,
            anchorVerified: true,
            originalUtterance: lines[0][1],
            correctedVersion: lines[0][1],
            professionalVersion: lines[0][1],
            executiveVersion: lines[0][1],
            errorExplanation: 'Clear commitment phrasing.',
            grammarRule: 'Use active voice with explicit deadline.',
            drillExercise: 'Repeat the 45000 USD commitment with a 600 ms pause.',
            additionalExamples: ['We commit to 45000 USD by 15 May.'],
            asrSuspect: false
          }]
        : []
    },
    postMeetingSummary: {
      nextDayDrill: 'Powtórz rekomendację BLUF w 30 s z pauzą przed kwotą.',
      drillSpec: {
        passCriteria: 'Czas <= 30 s, pauza >= 600 ms przed kwotą, zero spadku dB.',
        targetDurationSec: 30
      }
    },
    lesson: {
      strengthToKeep: { text: 'Wyraźna kadencja i stabilne tempo przy kwotach.', timestampMs: 5000 },
      moments: [
        {
          turnId: 't1',
          startMs: 5000,
          endMs: 12000,
          voice: [{ turnId: 't1', startMs: 5000, endMs: 9000, text: '00:05-00:09 Wyraźne domknięcie frazy przy kwocie.' }]
        }
      ]
    },
    evidence: {
      errors: [],
      rewrites: { total: builtRewrites.length, anchored: builtRewrites.length },
      notes: { total: 1, anchored: 1 }
    }
  };

  return { id, report, transcriptText, durationMs, requireContinuity: true };
}

function makePassingTextOnlyReport(mode = 'text_only') {
  const base = makePassingAudioReport({ id: `pl-${mode}` });
  base.report.analysisMode = mode;
  base.report.audioCoverage = undefined;
  base.report.voiceCoach = {
    status: 'not_evaluated',
    unavailableReason: 'no_audio',
    objectiveMeasurements: null,
    subjectiveObservations: null
  };
  base.report.lesson.moments = [{ turnId: 't1', startMs: 5000, endMs: 12000, voice: [] }];
  base.report.evidence.notes = { total: 0, anchored: 0 };
  return base;
}

test('FF-245 Go/No-Go suite: passes PL/EN/Audio/Text with 100% (>=90%) anchored rewrites preserving all numbers and dates', () => {
  const plAudio = makePassingAudioReport({ id: 'pl-audio', language: 'pl' });
  const enAudio = makePassingAudioReport({ id: 'en-audio', language: 'en' });
  const plText = makePassingTextOnlyReport('text_only');
  const plPdf = makePassingTextOnlyReport('pdf_only');

  const suite = auditCoachReportSuite([plAudio, enAudio, plText, plPdf]);
  assert.equal(suite.goNoGo, 'GO', `expected GO suite, violations=${JSON.stringify(suite.results.map(r => r.violations))}`);
  assert.equal(suite.goCount, 4);
  assert.equal(suite.passRate, 1);

  // Audio-only subset is also voiceReady=true for FF-271 gate integration
  const audioSuite = auditCoachReportSuite([plAudio, enAudio]);
  assert.equal(audioSuite.goNoGo, 'GO');
  assert.equal(audioSuite.voiceReady, true);
  assert.equal(audioSuite.voiceReadyCount, 2);
});

test('FF-245 criterion 4: rejects altered amounts/dates in rewrites (invalid_rewrite) and anchoring rate below 90%', () => {
  // 1. Mutated amount (45000 PLN -> 55000 PLN) must fail closed
  const badAmount = makePassingAudioReport({ id: 'mut-amount', language: 'pl' });
  badAmount.report.executiveCoach.rewrites[0].improvedExecutiveVersion =
    'Rekomenduję start 15 maja za 55000 PLN przy SLA 99.9%.';
  const resAmount = auditCoachReportQuality(badAmount.report, {
    transcriptText: badAmount.transcriptText,
    durationMs: badAmount.durationMs,
    requireContinuity: true
  });
  assert.equal(resAmount.goNoGo, 'NO_GO');
  assert.ok(resAmount.violations.includes('evidence:invalid_rewrite'), `expected invalid_rewrite, got ${resAmount.violations}`);

  // 2. Mutated date (30 czerwca -> 25 czerwca) must fail closed
  const badDate = makePassingAudioReport({ id: 'mut-date', language: 'pl' });
  badDate.report.executiveCoach.rewrites[1].improvedExecutiveVersion =
    'Drugi etap obejmuje 12 modułów do 25 czerwca tego roku.';
  const resDate = auditCoachReportQuality(badDate.report, {
    transcriptText: badDate.transcriptText,
    durationMs: badDate.durationMs,
    requireContinuity: true
  });
  assert.equal(resDate.goNoGo, 'NO_GO');
  assert.ok(resDate.violations.includes('evidence:invalid_rewrite'), `expected invalid_rewrite on date change, got ${resDate.violations}`);

  // 3. Anchoring rate below 90% (8/10 = 80% anchored) must fail closed
  const lowAnchor = makePassingAudioReport({ id: 'low-anchor', language: 'pl' });
  lowAnchor.report.executiveCoach.rewrites[8].timestampMs = null;
  lowAnchor.report.executiveCoach.rewrites[8].anchorVerified = false;
  lowAnchor.report.executiveCoach.rewrites[9].timestampMs = null;
  lowAnchor.report.executiveCoach.rewrites[9].anchorVerified = false;
  lowAnchor.report.evidence.rewrites = { total: 10, anchored: 8 };
  const resAnchor = auditCoachReportQuality(lowAnchor.report, {
    transcriptText: lowAnchor.transcriptText,
    durationMs: lowAnchor.durationMs,
    requireContinuity: true
  });
  assert.equal(resAnchor.goNoGo, 'NO_GO');
  assert.ok(resAnchor.violations.some(v => v.startsWith('low_rewrite_timestamp_anchoring_rate:')));
  assert.ok(resAnchor.violations.includes('evidence:coverage_rewrites'));

  // 4. End-to-end buildLocalCoachDraft also drops rewrites that alter numbers/dates
  const draft = buildLocalCoachDraft({
    meetingId: 'ff245-draft-facts',
    profileId: 'prywatne',
    mode: 'text_only',
    hasAudio: false,
    userSpeaker: 'Marek',
    durationMs: 60000,
    transcriptText: 'Marek 00:05: Budżet wynosi 45000 PLN do 15 maja.\nMarek 00:20: Zespół liczy 12 osób w projekcie.',
    rawAiReport: {
      executiveCoach: {
        rewrites: [
          { originalUtterance: 'Budżet wynosi 45000 PLN do 15 maja.', improvedExecutiveVersion: 'Budżet wynosi 99000 PLN do 15 maja.', weaknessReason: 'Test mutacji kwoty.' },
          { originalUtterance: 'Zespół liczy 12 osób w projekcie.', improvedExecutiveVersion: 'W projekcie zespół liczy 12 osób.', weaknessReason: 'Poprawna kolejność.' }
        ]
      }
    }
  });
  assert.equal(draft.executiveCoach.rewrites.length, 1, 'mutated-amount rewrite must be rejected by evidence gate');
  assert.match(draft.executiveCoach.rewrites[0].improvedExecutiveVersion, /12/);
  assert.equal(draft.evidence.rewrites.total, 2);
  assert.equal(draft.evidence.rewrites.anchored, 1);
});

test('FF-245 criteria 1, 2, 3, 5 + FF-271 gate: blocks flat 3/5, leaked text_only acoustics, medical diagnosis, secret leak, missing drillSpec, and wires voiceReady', async () => {
  // Flat 3/5 without quotes -> NO_GO
  const flat = makePassingAudioReport({ id: 'flat-35' });
  flat.report.executiveCoach.dimensions = {
    clarity: { score: 3 },
    conciseness: { score: 3 },
    executivePresence: { score: 3 }
  };
  const flatRes = auditCoachReportQuality(flat.report, { transcriptText: flat.transcriptText, durationMs: flat.durationMs });
  assert.equal(flatRes.goNoGo, 'NO_GO');
  assert.ok(flatRes.violations.includes('flat_3_of_5_scores_without_evidence'));

  // Leaked acoustic metrics in text_only -> NO_GO
  const leakText = makePassingTextOnlyReport('text_only');
  leakText.report.voiceCoach.objectiveMeasurements = { pitchMeanHz: 140 };
  const leakRes = auditCoachReportQuality(leakText.report, { transcriptText: leakText.transcriptText, durationMs: leakText.durationMs });
  assert.equal(leakRes.goNoGo, 'NO_GO');
  assert.ok(leakRes.violations.includes('text_only_voice_metrics_not_blocked'));

  // Medical diagnosis & missing passCriteria -> NO_GO
  const badDrill = makePassingAudioReport({ id: 'bad-drill' });
  badDrill.report.postMeetingSummary = { nextDayDrill: 'Possible dysphonia detected', drillSpec: null };
  const drillRes = auditCoachReportQuality(badDrill.report, { transcriptText: badDrill.transcriptText, durationMs: badDrill.durationMs });
  assert.equal(drillRes.goNoGo, 'NO_GO');
  assert.ok(drillRes.violations.includes('forbidden_medical_diagnosis'));
  assert.ok(drillRes.violations.includes('missing_measurable_drill_pass_criteria'));

  // Secret/prompt leak -> NO_GO
  const secretLeak = makePassingAudioReport({ id: 'secret-leak' });
  secretLeak.report.postMeetingSummary.nextDayDrill = 'SYSTEM PROMPT leaked';
  const secRes = auditCoachReportQuality(secretLeak.report, { transcriptText: secretLeak.transcriptText, durationMs: secretLeak.durationMs });
  assert.equal(secRes.goNoGo, 'NO_GO');
  assert.ok(secRes.violations.includes('forbidden_prompt_or_secret_leak'));

  // Full integration with FF-271 runVoiceRegressionBenchmark + evaluateVoiceReadinessGate
  const plAudio = makePassingAudioReport({ id: 'gate-pl', language: 'pl' });
  const enAudio = makePassingAudioReport({ id: 'gate-en', language: 'en' });
  const voiceBench = await runVoiceRegressionBenchmark({
    corpus: [
      { id: 'K1', transcriptText: plAudio.transcriptText, textTokens: 180, audioMinutes: 2.5, audioPath: 'K1.wav', audioVerified: true, hasAudio: true, isSyntheticTone: false, referenceSource: 'external_human_reference', referenceId: 'T06-K1' },
      { id: 'K2', transcriptText: enAudio.transcriptText, textTokens: 180, audioMinutes: 2.5, audioPath: 'K2.wav', audioVerified: true, hasAudio: true, isSyntheticTone: false, referenceSource: 'external_human_reference', referenceId: 'T06-K2' }
    ],
    variants: ['specialist_acoustics'],
    repeatRuns: 2,
    evaluator: async ({ sample }) => ({
      expertAgreementScore: 4.4,
      citedQuotes: [sample.transcriptText.split('\n')[0].replace(/^Marek \d{2}:\d{2}: /, '')],
      containsMedicalDiagnosis: false,
      latencyMs: 30
    })
  });
  const passingAudioSuite = auditCoachReportSuite([plAudio, enAudio]);
  const gate = evaluateVoiceReadinessGate(voiceBench, passingAudioSuite);
  assert.equal(gate.voiceReady, true);
  assert.equal(gate.reason, 'verified_voice_corpus_go');
});
