import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_SCORE_ANCHORS,
  speechEvents,
  contextForClip,
  combineAudio
} from '../coach/audio-review.mjs';
import { AUDIO_SCHEMA, mergeAudio } from '../coach/audio-evidence.mjs';
import { analyzeJournalistProsody } from '../coach/prosody-score.mjs';
import { analyzePolishOrthophony, AUDIO_ONLY_CATEGORIES } from '../coach/polish-orthophony.mjs';

const POLISH_ARTICULATION_KINDS = Object.freeze([
  'ending_swallowing',
  'nasal_endings',
  'sibilant_series_merge',
  'consonant_cluster_reduction',
  'vowel_reduction',
  'lexical_stress'
]);

const VALID_METRICS = Object.freeze({
  durationMs: 12000,
  speechMs: 9000,
  speechRatioPct: 75,
  rmsDb: -19,
  peakDb: -4,
  clippingPct: 0,
  snrDb: 22,
  phraseCount: 4,
  paceWpm: 145
});

function makeEvent(overrides = {}) {
  return {
    targetSound: '',
    heardSound: '',
    turnId: 't1',
    startMs: 1000,
    endMs: 1600,
    kind: 'ending_swallowing',
    word: 'piętnaście',
    expectedWord: '',
    note: 'Końcówka wyrazu cichnie w nagraniu.',
    correction: 'Domknij ostatnią sylabę na stałym oddechu.',
    exercise: 'Powtórz frazę wolniej o 10%.',
    criterion: 'Ostatnia sylaba wyraźnie słyszalna.',
    confidence: 'high',
    asrSuspect: false,
    ...overrides
  };
}

test('FF-274: contextForClip includes 1/3/5 scale anchors on overview clips and requests logical_stress + 6 Polish articulation categories', () => {
  const windows = [
    { turnId: 't1', localStartMs: 0, localEndMs: 8000, sourceStartMs: 10000, sourceEndMs: 18000, text: 'Wydatki na rozwój wzrosną o piętnaście procent.' }
  ];
  const overview = contextForClip({ kind: 'overview', startMs: 0, endMs: 8000 }, windows, 'Wydatki na rozwój wzrosną o piętnaście procent.', 'pl');

  for (const dim of ['dictionScore', 'intonationScore', 'sentenceEndingsQualityScore', 'timbreScore']) {
    assert.ok(AUDIO_SCORE_ANCHORS[dim].includes('1=') && AUDIO_SCORE_ANCHORS[dim].includes('3=') && AUDIO_SCORE_ANCHORS[dim].includes('5='));
    assert.ok(overview.hint.includes(dim), `Missing anchor for ${dim}`);
  }
  assert.ok(overview.hint.includes('logical_stress'));
  assert.ok(overview.hint.includes('expectedWord'));
  for (const kind of POLISH_ARTICULATION_KINDS) {
    assert.ok(speechEvents.includes(kind), `speechEvents missing ${kind}`);
    assert.ok(overview.hint.includes(kind), `hint missing ${kind}`);
  }

  // Detail pass must not ask for global 1..5 scale scoring
  const detail = contextForClip({ kind: 'detail', startMs: 0, endMs: 8000 }, windows, 'Wydatki na rozwój wzrosną o piętnaście procent.', 'pl');
  assert.ok(!detail.hint.includes('Scale anchors (1..5'));
  assert.ok(detail.hint.includes('not a global score'));
  assert.equal(AUDIO_SCHEMA.additionalProperties, false);
});

test('FF-274: full chain contextForClip -> combineAudio -> mergeAudio -> prosody-score + polish-orthophony propagates logical_stress and all 6 Polish categories', () => {
  const turnText = 'Zatwierdziliśmy budżet z ceną bezwzględnie wyższą o piętnaście procent na matematyka.';
  const windows = [
    { turnId: 't1', localStartMs: 0, localEndMs: 10000, sourceStartMs: 60000, sourceEndMs: 70000, text: turnText }
  ];
  const spans = [{ slicedStartMs: 0, slicedEndMs: 10000, originalStartMs: 60000, originalEndMs: 70000 }];
  const clip = { kind: 'overview', startMs: 0, endMs: 10000 };

  const promptCtx = contextForClip(clip, windows, turnText, 'pl');
  assert.ok(promptCtx.transcriptText.includes('piętnaście'));

  const events = [
    makeEvent({ kind: 'logical_stress', word: 'budżet', expectedWord: 'piętnaście', startMs: 1200, endMs: 1800, note: 'Akcent padł na budżet zamiast piętnaście.' }),
    makeEvent({ kind: 'ending_swallowing', word: 'Zatwierdziliśmy', startMs: 100, endMs: 800 }),
    makeEvent({ kind: 'nasal_endings', word: 'ceną', startMs: 2100, endMs: 2600, targetSound: 'ɔ̃', heardSound: 'ɔm' }),
    makeEvent({ kind: 'sibilant_series_merge', word: 'wyższą', startMs: 4200, endMs: 4800, targetSound: 'ʂ', heardSound: 'ɕ' }),
    makeEvent({ kind: 'consonant_cluster_reduction', word: 'bezwzględnie', startMs: 3000, endMs: 3900 }),
    makeEvent({ kind: 'vowel_reduction', word: 'procent', startMs: 6200, endMs: 6900 }),
    makeEvent({ kind: 'lexical_stress', word: 'matematyka', startMs: 7500, endMs: 8400 })
  ];

  const combined = combineAudio([{
    clip,
    usage: { input_tokens: 1800, output_tokens: 320, input_tokens_details: { audio_tokens: 1200 } },
    rawReport: {
      voiceCoach: {
        status: 'evaluated',
        objectiveMeasurements: { fillerWordCount: 1 },
        subjectiveObservations: {
          dictionScore: 3.5,
          intonationScore: 3.0,
          sentenceEndingsQualityScore: 3.5,
          timbreScore: 4.0,
          timbreSummary: 'Wyraźna barwa.',
          strengthToKeep: 'Równe tempo w środku zdania.',
          strengthTimeMs: 2000,
          motorFixes: [],
          phonationOnset: { dominant: 'soft', examples: [] },
          notes: ['00:01–00:03 – wyraźniejszy akcent na liczbie'],
          timings: [],
          events
        }
      }
    }
  }]);

  assert.equal(combined.coverage.complete, true);
  assert.equal(combined.coverage.confirmed, true);
  assert.equal(combined.rawReport.voiceCoach.subjectiveObservations.dictionScore, 3.5);
  assert.equal(combined.rawReport.voiceCoach.subjectiveObservations.events.length, 7);

  const merged = mergeAudio({ polishCoach: { status: 'evaluated' } }, combined.rawReport.voiceCoach, spans, windows, VALID_METRICS, 10000);
  assert.equal(merged.prosody.observations.length, 1);
  assert.equal(merged.prosody.observations[0].stressedWord, 'budżet');
  assert.equal(merged.prosody.observations[0].expectedWord, 'piętnaście');
  assert.equal(merged.prosody.observations[0].timestampMs, 61200);

  assert.equal(merged.polishCoach.audioObservations.length, 6);
  assert.deepEqual(merged.polishCoach.audioObservations.map(o => o.category), [...POLISH_ARTICULATION_KINDS]);

  // Verify downstream prosody-score integration
  const prosody = analyzeJournalistProsody({
    mode: 'audio_plus_transcript',
    hasAudio: true,
    acousticMetrics: VALID_METRICS,
    transcriptText: turnText,
    aiProsody: merged.prosody
  });
  assert.equal(prosody.logicalStress.status, 'ai_observation');
  assert.equal(prosody.logicalStress.observations.length, 1);
  assert.match(prosody.logicalStress.observations[0].text, /budżet.*piętnaście/);
  assert.ok(prosody.priorities.some(p => p.id === 'logical_stress' && p.drill.includes('*piętnaście*')));

  // Verify downstream polish-orthophony integration for AUDIO_ONLY_CATEGORIES
  const orthophony = analyzePolishOrthophony({
    transcriptText: `Alpha 01:00: ${turnText}`,
    userSpeaker: 'Alpha',
    hasAudio: true,
    aiAudioObservations: merged.polishCoach.audioObservations
  });
  assert.equal(orthophony.acoustic.status, 'ai_observation_only');
  assert.equal(orthophony.acoustic.items.length, AUDIO_ONLY_CATEGORIES.length);
  assert.deepEqual(orthophony.acoustic.items.map(o => o.category), [...AUDIO_ONLY_CATEGORIES]);
});

test('FF-274 fail-closed: rejects asrSuspect, low confidence, ungrounded quotes, zero audioTokens and text-only mode', () => {
  const turnText = 'Zatwierdziliśmy budżet o piętnaście procent.';
  const windows = [
    { turnId: 't1', localStartMs: 0, localEndMs: 8000, sourceStartMs: 0, sourceEndMs: 8000, text: turnText }
  ];
  const clip = { kind: 'overview', startMs: 0, endMs: 8000 };

  const badEvents = [
    makeEvent({ kind: 'logical_stress', word: 'budżet', expectedWord: 'piętnaście', asrSuspect: true }),
    makeEvent({ kind: 'nasal_endings', word: 'piętnaście', confidence: 'low' }),
    makeEvent({ kind: 'ending_swallowing', word: 'WYMYSLONE_SLOWO_SPOZA_TEKSTU' }),
    makeEvent({ kind: 'logical_stress', word: 'budżet', expectedWord: 'NIEISTNIEJACE' }),
    makeEvent({ kind: 'vowel_reduction', word: 'procent', note: 'Diagnoza: zapalenie krtani i guzki strun głosowych.' })
  ];

  const combined = combineAudio([{
    clip,
    usage: { input_tokens: 1200, output_tokens: 200, input_tokens_details: { audio_tokens: 800 } },
    rawReport: {
      voiceCoach: {
        status: 'evaluated',
        objectiveMeasurements: { fillerWordCount: 0 },
        subjectiveObservations: {
          dictionScore: 4,
          intonationScore: 4,
          sentenceEndingsQualityScore: 4,
          timbreScore: 4,
          notes: [],
          events: badEvents
        }
      }
    }
  }]);

  const merged = mergeAudio({}, combined.rawReport.voiceCoach, [], windows, VALID_METRICS, 8000);
  assert.equal(merged.polishCoach.audioObservations.length, 0);
  // Event #4 had valid word 'budżet' in turnText, so mergeAudio passes it, then prosody-score rejects ungrounded expectedWord 'NIEISTNIEJACE'
  const prosody = analyzeJournalistProsody({
    mode: 'audio_plus_transcript',
    hasAudio: true,
    acousticMetrics: VALID_METRICS,
    transcriptText: turnText,
    aiProsody: merged.prosody
  });
  assert.equal(prosody.logicalStress.observations.length, 0);
  assert.equal(prosody.logicalStress.status, 'not_measured');

  // audioTokens === 0 must block the entire clip
  const zeroTokens = combineAudio([{
    clip,
    usage: { input_tokens: 1200, output_tokens: 200, input_tokens_details: { audio_tokens: 0 } },
    rawReport: {
      voiceCoach: {
        status: 'evaluated',
        objectiveMeasurements: { fillerWordCount: 0 },
        subjectiveObservations: {
          dictionScore: 4,
          intonationScore: 4,
          sentenceEndingsQualityScore: 4,
          timbreScore: 4,
          notes: [],
          events: [makeEvent({ kind: 'ending_swallowing', word: 'budżet' })]
        }
      }
    }
  }]);
  assert.equal(zeroTokens.coverage.complete, false);
  assert.equal(zeroTokens.coverage.confirmed, false);
  assert.equal(zeroTokens.coverage.parts[0].state, 'no_audio');
  assert.equal(zeroTokens.rawReport.voiceCoach.status, 'not_evaluated');

  // Text-only mode must never emit acoustic/logical_stress observations
  const textOnly = analyzeJournalistProsody({
    mode: 'text_only',
    hasAudio: false,
    acousticMetrics: VALID_METRICS,
    transcriptText: turnText,
    aiProsody: { observations: [{ kind: 'logical_stress', quote: turnText, stressedWord: 'budżet', expectedWord: 'piętnaście' }] }
  });
  assert.equal(textOnly.status, 'no_acoustic_measurement');
  assert.equal(textOnly.logicalStress.observations.length, 0);
});
