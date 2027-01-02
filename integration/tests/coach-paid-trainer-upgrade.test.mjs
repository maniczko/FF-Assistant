import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unsafeAdvice, speakable, markSpeech } from '../coach/coach-evidence.mjs';
import { buildCoachCrossCorrelation } from '../coach/coach-cross-correlation.mjs';
import { buildLocalCoachDraft, computeRhetoricMetrics } from '../coach/coach-report-engine.mjs';
import { auditCoachReportQuality } from '../coach/coach-quality-rubric-audit.mjs';
import { TERRA_REPORT_JSON_SCHEMA, buildHybridTerraInstruction } from '../coach/coach-orchestrator.mjs';
import { AUDIO_SCHEMA } from '../coach/audio-evidence.mjs';
import { analyzePolishOrthophony, AUDIO_ONLY_CATEGORIES, detectSeries } from '../coach/polish-orthophony.mjs';
import { analyzeEnglishCommunication } from '../productivity/english-coach.mjs';
import { analyzeMeetingPerformance } from '../productivity/performance-coach.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { analyzePhonation } from '../coach/phonation-onset.mjs';
import { analyzeJournalistProsody, evaluateScoreReading } from '../coach/prosody-score.mjs';
import { analyzeSssTake } from '../coach/voice-warmup.mjs';
import { buildVoiceBaselineProfile, summarizeVoiceTrial } from '../coach/voice-baseline.mjs';
import { PROGRAM_STAGES, createProgramState, buildDailySession, recordProgramSession, getExerciseCriteria } from '../coach/voice-program.mjs';
import { compareTakes, lessonMemory } from '../coach/lesson-practice.mjs';
import { blindCards, scoreBlind, BLIND_CALIBRATION_THRESHOLDS } from '../coach/blind-assessment.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const SR = 16000;
const ROOT = path.resolve(import.meta.dirname, '../..');

function makeVoiceSignal({ sec = 2, f0 = 155, amp = 9000, sr = SR } = {}) {
  const n = Math.round(sec * sr);
  const out = new Int16Array(n);
  let ph = 0;
  for (let i = 0; i < n; i += 1) {
    ph += (2 * Math.PI * f0) / sr;
    const env = 0.65 + 0.35 * Math.abs(Math.sin((2 * Math.PI * 3.8 * i) / sr));
    out[i] = Math.round(amp * env * (Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.15 * Math.sin(3 * ph)) / 1.5);
  }
  return out;
}

test('Package A: unsafeAdvice allows negated safety instructions while blocking forced pitch lowering and medical diagnoses', () => {
  assert.equal(unsafeAdvice('Mruczanka 2 min w naturalnym tonie — bez obniżania głosu.'), false);
  assert.equal(unsafeAdvice('Domykaj kadencją bez obniżania rejestru i nie dociskaj krtani.'), false);
  assert.equal(unsafeAdvice('Keep natural projection without lowering pitch or squeezing larynx.'), false);
  assert.equal(unsafeAdvice('Mów niżej, żeby brzmieć poważniej.'), true);
  assert.equal(unsafeAdvice('Obniż głos o tercję na spotkaniu.'), true);
  assert.equal(unsafeAdvice('Masz zapalenie krtani i guzki głosowe.'), true);
});

test('Package A: speakable supports BLUF fact reordering & Polish date stems while guarding commitments, numbers and essay prose', () => {
  assert.equal(speakable('Wdrożymy moduł w piątek za 120 PLN.', 'Za 120 PLN | wdrożymy moduł do **piątku**.'), true);
  assert.equal(speakable('Możemy wdrożyć w piątek.', 'Wdrożymy w piątek.'), false);
  assert.equal(speakable('Po akceptacji zapłacę 20 PLN.', 'Zapłacę 20 PLN.'), false);
  assert.equal(speakable('Koszt to 120 PLN.', 'Koszt to 150 PLN.'), false);
  // Reject ChatGPT 4-sentence mini-essay
  assert.equal(speakable('Koszt to 120 PLN.', 'Koszt to 120 PLN. Zdanie dwa. Zdanie trzy. Zdanie cztery.'), false);
  // markSpeech preserves multi-word bold focus and explicit | pause
  const marked = markSpeech('Rekomenduję etap pierwszy | za **120 PLN** do piątku.');
  assert.ok(marked.includes('|') && marked.includes('**120 PLN**'), marked);
});

test('Package A: cross-correlation never stamps global averages onto unmeasured turns and synthesizes primaryMechanism', () => {
  const turns = [
    { turnId: 't0', speaker: 'Klient', mine: false, startMs: 0, endMs: 4000, text: 'Czy mamy agendę na dziś?' },
    { turnId: 't1', speaker: 'Alpha', mine: true, startMs: 4000, endMs: 10000, text: 'Chyba możemy zacząć od statusu projektu.' }
  ];
  const report = {
    analysisMode: 'audio_plus_transcript',
    voiceCoach: {
      status: 'evaluated',
      audioQualityBlocked: false,
      objectiveMeasurements: { qualityGrade: 'good', snrDb: 24, clippingRatioPct: 0, paceWpm: 195, endingCadenceDropPct: 60 }
    },
    executiveCoach: {
      rewrites: [{
        turnId: 't1',
        timestampMs: 4000,
        framework: 'BLUF',
        originalUtterance: 'Chyba możemy zacząć od statusu projektu.',
        improvedExecutiveVersion: 'Zaczynamy od statusu projektu.',
        weaknessReason: 'Zbędne zmiękczenie na otwarciu.'
      }]
    },
    voiceReview: { practice: [], keep: [], signals: [] },
    evidence: { notesByTurn: [] }
  };
  // No turn-level windows metrics and no turn-level voice signals -> MUST NOT invent correlation from global averages
  const ccUnmeasured = buildCoachCrossCorrelation({ report, windows: [], turns });
  assert.equal(ccUnmeasured.status, 'insufficient_overlap');
  assert.deepEqual(ccUnmeasured.items, []);

  // With turn-level measurement -> produces correlated item & primaryMechanism
  const ccMeasured = buildCoachCrossCorrelation({
    report,
    windows: [{ turnId: 't1', sourceStartMs: 4000, sourceEndMs: 10000, localStartMs: 0, localEndMs: 6000, metrics: { status: 'measured', paceWpm: 185, fadePct: 50, pauseCount600ms: 0, blufLatencySec: 7 } }],
    turns
  });
  assert.equal(ccMeasured.status, 'evaluated');
  assert.equal(ccMeasured.items[0].jak.afterObjection, false, 'neutral question is not classified as hard objection');
  assert.ok(typeof ccMeasured.primaryMechanism === 'string' && ccMeasured.primaryMechanism.length > 20);
});

test('Package A: calibration caps polite-AI scores, protects PHONIATRIC_ALERT, gates English/Polish accurately, caps schemas', () => {
  const heavyHedgeTranscript = [
    'Alpha 00:02: Wydaje mi się, że chyba może w sumie tak jakby zrobimy ten etap za 120 PLN do piątku.',
    'Alpha 00:18: Szczerze mówiąc chyba może w sumie ewentualnie tak naprawdę będziemy gotowi na odbiór.',
    'Beta 00:35: The timeline is fine and we agree with the budget.'
  ].join('\n');
  const rm = computeRhetoricMetrics({ transcriptText: heavyHedgeTranscript, userSpeaker: 'Alpha', durationMs: 45000 });
  assert.equal(rm.longestMonologueMeasured, true);

  const draft = buildLocalCoachDraft({
    meetingId: 'mtg-cal-1',
    mode: 'audio_plus_transcript',
    hasAudio: true,
    userSpeaker: 'Alpha',
    durationMs: 45000,
    transcriptText: heavyHedgeTranscript,
    acousticMetrics: {
      qualityGrade: 'good', snrDb: 25, clippingRatioPct: 0, paceWpm: 145, pitchMeanHz: 155,
      pitchStdDevHz: 20, spectralCentroidHz: 600, warmthLowBandRatio: 1.2, hesitationCount: 1,
      rhetoricalCount: 2, endingCadenceDropPct: 60, evaluatedEndings: 5,
      phonation: { dominantOnset: 'hard', roughnessFlag: true, hnrDbMedian: 5.2 }
    },
    rawAiReport: {
      executiveCoach: {
        overallScore: 4.5,
        dimensions: Object.fromEntries(['clarity', 'conciseness', 'executivePresence', 'decisionCommunication'].map(k => [k, { score: 4.5, evidenceQuote: 'etap za 120 PLN do piątku', assessment: 'OK' }])),
        rewrites: [{
          turnId: 't0',
          originalUtterance: 'Wydaje mi się, że chyba może w sumie tak jakby zrobimy ten etap za 120 PLN do piątku.',
          improvedExecutiveVersion: 'Chyba zrobimy etap za 120 PLN do piątku.',
          weaknessReason: 'Nadmiar zmiękczeń przed decyzją.'
        }]
      },
      voiceCoach: {
        status: 'evaluated',
        subjectiveObservations: {
          dictionScore: 4, intonationScore: 4, sentenceEndingsQualityScore: 4.5, timbreScore: 4,
          timbreSummary: '00:02–00:10 stabilna barwa.',
          notes: ['00:02–00:10 – wyraźna dykcja'],
          motorFixes: [
            { title: 'Fix AI 1', rootCause: 'a', drill: 'b', targetCue: 'c' },
            { title: 'Fix AI 2', rootCause: 'a', drill: 'b', targetCue: 'c' }
          ]
        }
      },
      meetingPerformanceCoach: { overallScore: 4.5, evidenceQuote: 'etap za 120 PLN do piątku', goalAchieved: false, ownersAssigned: false, estimatedWasteMinutes: 0 },
      postMeetingSummary: {
        topImprovements: ['1', '2', '3', '4', '5'],
        topActions: ['a', 'b', 'c', 'd'],
        nextDayDrill: 'Mów niżej na spotkaniu.'
      }
    }
  });
  assert.equal(draft.executiveCoach.overallScore, 3.5, 'polite-AI 4.5 capped under heavy hedging');
  assert.equal(draft.voiceCoach.subjectiveObservations.sentenceEndingsQualityScore, 3.0, 'polite-AI 4.5 ending score capped when DSP fade >= 50%');
  assert.equal(draft.meetingPerformanceCoach.overallScore, 3.0, 'MP score capped when goal & owners missing');
  assert.equal(draft.postMeetingSummary.topImprovements.length, 3);
  assert.equal(draft.postMeetingSummary.topActions.length, 3);
  assert.ok(draft.postMeetingSummary.nextDayDrill.length > 20 && !unsafeAdvice(draft.postMeetingSummary.nextDayDrill), 'nextDayDrill is safe and populated');
  const drillFallbackDraft = buildLocalCoachDraft({
    meetingId: 'mtg-drill-fallback', mode: 'text_only', hasAudio: false, userSpeaker: 'Alpha', durationMs: 30000,
    transcriptText: 'Alpha 00:01: Rekomenduję ten plan.',
    rawAiReport: { postMeetingSummary: { nextDayDrill: 'Mów niżej na spotkaniu.' } }
  });
  assert.ok(drillFallbackDraft.postMeetingSummary.nextDayDrill.includes('bez obniżania głosu'), 'safe fallback drill survives unsafeAdvice');
  assert.ok(draft.voiceCoach.subjectiveObservations.motorFixes.some(f => /foniatr/i.test(f.drill)), 'PHONIATRIC_ALERT never truncated');
  assert.equal(draft.englishCoach.status, 'not_applicable', 'English by another speaker does not trigger user English Coach');

  // Text-only gets contentStrengthToKeep and no false missing_estimated_waste_minutes penalty
  const textDraft = buildLocalCoachDraft({
    meetingId: 'mtg-txt-1',
    mode: 'text_only',
    hasAudio: false,
    userSpeaker: 'Alpha',
    durationMs: 45000,
    transcriptText: heavyHedgeTranscript,
    rawAiReport: {
      executiveCoach: {
        overallScore: 4.0,
        dimensions: {
          clarity: { score: 4.5, evidenceQuote: 'etap za 120 PLN do piątku', assessment: 'Konkretny termin i kwota w jednej myśli.' },
          conciseness: { score: 3.0, evidenceQuote: 'etap za 120 PLN do piątku', assessment: 'Zbyt wiele wypełniaczy.' },
          executivePresence: { score: 3.5, evidenceQuote: 'etap za 120 PLN do piątku', assessment: 'Umiarkowana pewność.' },
          decisionCommunication: { score: 4.0, evidenceQuote: 'etap za 120 PLN do piątku', assessment: 'Jasny kierunek.' }
        },
        rewrites: [{
          turnId: 't0',
          originalUtterance: 'Wydaje mi się, że chyba może w sumie tak jakby zrobimy ten etap za 120 PLN do piątku.',
          improvedExecutiveVersion: 'Chyba zrobimy etap za 120 PLN do piątku.',
          weaknessReason: 'Nadmiar zmiękczeń.'
        }]
      },
      meetingPerformanceCoach: { overallScore: 3.5, evidenceQuote: 'etap za 120 PLN do piątku', estimatedWasteMinutes: null }
    }
  });
  assert.ok(textDraft.lesson.contentStrengthToKeep?.text.includes('Konkretny termin'));
  assert.ok(!textDraft.quality.violations.includes('missing_estimated_waste_minutes'));

  // Anti-polite-AI flat 4.0 check in rubric auditor
  const flatPolite = structuredClone(draft);
  for (const k of Object.keys(flatPolite.executiveCoach.dimensions)) flatPolite.executiveCoach.dimensions[k].score = 4.0;
  const auditPolite = auditCoachReportQuality(flatPolite, { transcriptText: heavyHedgeTranscript, durationMs: 45000 });
  assert.ok(auditPolite.violations.includes('polite_ai_overrated_flat_scores'));

  // Schema maxItems caps & meetingType prompt grounding
  assert.equal(TERRA_REPORT_JSON_SCHEMA.properties.executiveCoach.properties.rewrites.maxItems, 5);
  assert.equal(AUDIO_SCHEMA.properties.voiceCoach.properties.subjectiveObservations.properties.events.maxItems, 12);
  assert.match(buildHybridTerraInstruction({ userSpeaker: 'Alpha', meetingType: 'negotiation' }), /MEETING_TYPE: negotiation/);

  // Legacy PL/EN fixes
  assert.ok(AUDIO_ONLY_CATEGORIES.includes('vowel_reduction') && AUDIO_ONLY_CATEGORIES.includes('lexical_stress'));
  const ortho = analyzePolishOrthophony({ transcriptText: 'Alpha 00:01: Z tą ofertą idę dalej, tą idę jutro.', userSpeaker: 'Alpha' });
  assert.deepEqual(ortho.findings, [], 'no false positive on instrumental "z tą" or verb "idę"');
  assert.ok(!detectSeries('siano').includes('hissing'), '"si" is soft series, not double-counted as hissing');
  const enPolishOnly = analyzeEnglishCommunication({ transcriptText: 'Alpha 00:01: Dzisiaj omawiamy budżet projektu.', userSpeaker: 'Alpha' });
  assert.equal(enPolishOnly.analyzedTurns, 0, 'Polish ASCII words are not counted as English turns');
  const mpLegacy = analyzeMeetingPerformance({ transcriptText: '[00:01] Alpha: Cel spotkania to budżet.\n[05:30] Alpha: Ustalono plan.', durationMinutes: 2 });
  assert.equal(mpLegacy.rubric.timeDiscipline.score, 2, 'durationMinutes alias works in performance-coach');
});

test('Package B: DSP $0 fixes pause bias, FFT timbre, reverb proxy, SNR-gated roughness, strided F0 instability, sss exhale', () => {
  // 1. Exact 600 ms pause counted even with default hangoverMs = 120
  const s1 = makeVoiceSignal({ sec: 1.2, f0: 150 });
  const pause600 = new Int16Array(Math.round(0.6 * SR));
  const s2 = makeVoiceSignal({ sec: 1.2, f0: 165 });
  const joined = new Int16Array(s1.length + pause600.length + s2.length);
  joined.set(s1, 0); joined.set(pause600, s1.length); joined.set(s2, s1.length + pause600.length);
  const vad = computeVadAndAcoustics({ pcm16Samples: joined, sampleRateHz: SR }); // default hangoverMs = 120
  assert.equal(vad.objectiveMetrics.pauseCount600ms, 1, '600 ms pause not shrunk by 120 ms hangover');
  assert.ok(Number.isFinite(vad.objectiveMetrics.alphaRatioDb), 'FFT alphaRatioDb computed');
  assert.ok(Number.isFinite(vad.objectiveMetrics.speakersFormantRatio), 'FFT speakersFormantRatio computed');
  assert.ok(Number.isFinite(vad.objectiveMetrics.crestFactorDb), 'crestFactorDb computed');
  assert.equal(vad.objectiveMetrics.highReverb, false);

  // 2. Strided F0 instability on >20 s clip & SNR-gated roughness
  const longPcm = makeVoiceSignal({ sec: 20, f0: 155 });
  const phonLong = analyzePhonation({
    pcm16Samples: longPcm,
    sampleRateHz: SR,
    segments: [{ startMs: 0, endMs: 20000, durationMs: 20000 }],
    maxHnrWindows: 60,
    snrDb: 13
  });
  assert.ok(phonLong.f0InstabilityPct !== null, 'strided F0 instability still computed');
  assert.ok(phonLong.cppDbMedian !== null, 'CPP computed');
  assert.ok(phonLong.h1MinusH2DbMedian !== null, 'H1-H2 computed');
  assert.equal(phonLong.roughnessFlag, false, 'low room SNR (13 dB) does not trigger false roughnessFlag');
  assert.equal(phonLong.roughnessUnreliableReason, 'low_room_snr');

  // 3. Prosody personal baseline + long_breath_run + pace_spikes + approximate score alignment
  const prosody = analyzeJournalistProsody({
    hasAudio: true,
    acousticMetrics: { phraseCount: 6, paceWpm: 165, maxBreathRunMs: 11200, paceSpikeCount: 4, rhetoricalCount: 2, hesitationCount: 1, speechMs: 30000 },
    baseline: { map: { wpm: 145 } }
  });
  assert.equal(prosody.tempo.baselineDeltaWpm, 20);
  assert.ok(prosody.priorities.some(p => p.id === 'long_breath_run'));
  assert.ok(prosody.priorities.some(p => p.id === 'pace_spikes'));

  const approx = evaluateScoreReading({
    markup: 'Pierwsza fraza / druga fraza / trzecia fraza / czwarta fraza ↓ //',
    analysis: {
      durationMs: 6000,
      speechMs: 4800,
      segments: [
        { startMs: 0, endMs: 1400, durationMs: 1400, ending: { contour: 'level' } },
        { startMs: 1900, endMs: 3300, durationMs: 1400, ending: { contour: 'level' } },
        { startMs: 3900, endMs: 5600, durationMs: 1700, ending: { contour: 'fall' } }
      ]
    },
    allowApproximate: true
  });
  assert.equal(approx.alignment, 'approximate');
  assert.equal(approx.units.length, 4);

  // 4. Local "sss" fricative exhale measurement ($0.00)
  const sssSamples = new Int16Array(Math.round(5.5 * SR));
  let seed = 42;
  let prevNoise = 0;
  for (let i = Math.round(0.3 * SR); i < Math.round(4.8 * SR); i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    // Simple high-pass difference -> strong 3-7.5 kHz fricative spectrum
    const hp = (white - prevNoise) * 0.5;
    prevNoise = white;
    sssSamples[i] = Math.round(hp * 7000);
  }
  const sss = analyzeSssTake({ pcm16Samples: sssSamples, sampleRateHz: SR });
  assert.ok(sss.durationSec >= 4.0 && sss.durationSec <= 5.0, `sss duration ${sss.durationSec}`);
  assert.equal(sss.verdict, 'steady');
});

test('Package B: safe 12-week program, habit-driven ranking, meeting_vs_drill A/B, FF-267 thresholds & Vault blind export', async () => {
  // Zero "korek między zębami"
  const allLevels = PROGRAM_STAGES.flatMap(s => s.exercises.flatMap(e => e.levels)).join(' ');
  assert.doesNotMatch(allLevels, /korek między zębami/i);
  assert.ok(getExerciseCriteria('breath_costal').length >= 2);

  // Habit drives exercise selection & criteria exposed on daily drill
  const st = createProgramState({ now: new Date('2026-12-20T08:00:00Z') });
  const daily = buildDailySession({
    state: st,
    baseline: null,
    habit: { id: 'endings', text: 'Domykaj końcówki.' },
    now: new Date('2026-12-21T08:00:00Z')
  });
  assert.equal(daily.elements[1].exerciseId, 'breath_costal');
  assert.ok(Array.isArray(daily.elements[1].criteria) && daily.elements[1].criteria.length >= 2);

  // Auto-validated level progression via complete_program_session
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-paid-trainer-'));
  try {
    const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'test-paid-trainer-0123456789' });
    const api = createCoachApiHandler({ vault, recordingsDir: path.join(dir, 'rec') });
    await api({ action: 'start_voice_program', profileId: 'prywatne' });
    const res1 = await api({
      action: 'complete_program_session',
      profileId: 'prywatne',
      exerciseId: 'breath_costal',
      measurements: { endingFadeCount: 0, integratedLufs: -18 }
    });
    assert.equal(res1.ok, true);
    const savedState = vault.readEncryptedRecord({ profileId: 'prywatne', kind: 'voice_program', recordId: 'state' });
    assert.equal(savedState.sessions[0].evaluation.status, 'passed');
    assert.equal(savedState.sessions[0].evaluation.source, 'validated_metrics');

    // meeting_vs_drill A/B mode allows short 8s meeting clip vs 12s drill take with explicit note
    const cmp = compareTakes(
      { status: 'measured', durationSec: 8, paceWpm: 182, fadePct: 50, pauseCount600ms: 0 },
      { status: 'measured', durationSec: 12, paceWpm: 146, fadePct: 10, pauseCount600ms: 2 },
      { sameContent: true, sameSetup: false, mode: 'meeting_vs_drill' }
    );
    assert.equal(cmp.status, 'comparable_approximate');
    assert.ok(cmp.setupDifferenceNote && cmp.setupDifferenceNote.includes('orientacyjne'));
    assert.equal(cmp.rows.find(r => r.key === 'paceWpm').delta, -36);

    // FF-267 blind calibration thresholds & Vault blind export (zero PII)
    const { cards, key } = blindCards(Array.from({ length: 20 }, (_, i) => ({
      permission: 'synthetic',
      scenario: i % 2 ? 'objection' : 'decision',
      language: i % 2 ? 'pl' : 'en',
      scores: { voice: 1 + (i % 5) }
    })));
    for (const c of cards.flat()) {
      c.timestampMs = 5000; c.strength = 'Pauza przed liczbą'; c.exercise = 'Powtórz z pauzą';
      c.confidence = 'high'; c.wrongSpeaker = false; c.unsupportedAudio = false;
      c.scores.voice = 1 + (key[c.code].index % 5);
    }
    const goodBlind = scoreBlind(key, cards, Array.from({ length: 20 }, (_, i) => ({ voice: 1 + (i % 5) })));
    assert.equal(goodBlind.calibration.meetsThresholds, true);
    assert.deepEqual(goodBlind.calibration.thresholdBlockers, []);
    assert.equal(goodBlind.thresholds.minSpearman, BLIND_CALIBRATION_THRESHOLDS.minSpearman);

    // Vault blind pack export
    vault.saveEncryptedRecord({
      profileId: 'prywatne',
      kind: 'reports',
      recordId: 'rep-blind-1',
      payload: {
        title: 'Secret Client Name Deal',
        report: {
          language: 'pl',
          meetingGroup: 'negotiation',
          executiveCoach: { overallScore: 3.5 },
          voiceCoach: { subjectiveObservations: { dictionScore: 4.0, intonationScore: 3.5 } },
          meetingPerformanceCoach: { overallScore: 3.0 },
          polishCoach: { overallScore: 3.5 }
        }
      }
    });
    const exp = await api({ action: 'export_vault_blind_pack', profileId: 'prywatne', permission: 'synthetic' });
    assert.equal(exp.ok, true);
    assert.equal(exp.sampleCount, 1);
    assert.doesNotMatch(JSON.stringify(exp), /Secret Client Name/);

    // Voice baseline captures timbre/breath/phonation and emits uptalk/hesitations priorities
    const baseTrials = ['reading', 'spontaneous', 'pressure'].map(id => summarizeVoiceTrial({
      trialId: id,
      analysis: {
        durationMs: 30000, speechMs: 24000,
        objectiveMetrics: {
          pitchMinHz: 110, pitchMaxHz: 220, pitchMeanHz: 155, pitchStdDevHz: 22,
          pitchComfortLowHz: 135, pitchComfortHighHz: 175, pitchRangeSemitones: 12,
          syllableRateHz: 4.5, endingCadenceDropPct: 20, endingUptalkCount: 2, hesitationCount: 4,
          maxBreathRunMs: 7500, avgPauseMs: 500, warmthLowBandRatio: 1.3, alphaRatioDb: -8.5,
          integratedLufs: -18.2, snrDb: 26, qualityGrade: 'good',
          phonation: { dominantOnset: 'soft', hnrDbMedian: 14.5, cppDbMedian: 11.2 }
        }
      }
    }));
    const bp = buildVoiceBaselineProfile({ profileId: 'prywatne', trials: baseTrials });
    assert.ok(bp.priorities.some(p => p.id === 'uptalk'));
    assert.ok(bp.priorities.some(p => p.id === 'hesitations'));
    assert.equal(bp.map.endingCadenceDropPct, 20);
    const mem = lessonMemory(
      { profileId: 'prywatne', meetingId: 'm2', generatedAtUtc: '2026-12-25T00:00:00Z', analysisMode: 'audio_plus_transcript', evidence: {},
        voiceCoach: { objectiveMeasurements: { paceWpm: 150, pitchMeanHz: 160, endingCadenceDropPct: 10, avgPauseMs: 650 } } },
      [],
      bp
    );
    assert.equal(mem.baseline.endingFadeDeltaPct, -10);
    assert.equal(mem.baseline.pauseDeltaMs, 150);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Package C: Coach Web UI renders 1-screen mechanism, partytura cues, baseline strip, spoken Executive delivery and A/B workshop wiring', () => {
  const js = fs.readFileSync(path.join(ROOT, 'integration/calendar/web/coach.mjs'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'integration/calendar/web/coach.css'), 'utf8');
  assert.ok(js.includes('1 główny mechanizm'));
  assert.ok(js.includes('lesson-mechanism-badge'));
  assert.ok(js.includes('lesson-cues-strip'));
  assert.ok(js.includes('lesson-baseline-strip'));
  assert.ok(js.includes('contentStrengthToKeep'));
  assert.ok(js.includes('scrollIntoView'));
  assert.ok(js.includes("mode:isMeetingVsDrill?'meeting_vs_drill':'strict'"));
  assert.ok(js.includes('criteria: Array.isArray(drill.criteria)'));
  assert.ok(css.includes('.lesson-cues-strip') && css.includes('.lesson-baseline-strip'));
});
