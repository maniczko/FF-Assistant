import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';

test('missing audio observations do not produce invented scores or timbre feedback', () => {
  const report = buildLocalCoachDraft({ meetingId: 'ff257-test', hasAudio: true });
  const observations = report.voiceCoach.subjectiveObservations;
  assert.equal(observations.dictionScore, null);
  assert.equal(observations.intonationScore, null);
  assert.equal(observations.sentenceEndingsQualityScore, null);
  assert.equal(observations.timbreScore, null);
  assert.equal(observations.timbreSummary, null);
});

test('provided audio observations remain available', () => {
  const report = buildLocalCoachDraft({ meetingId: 'ff257-test', hasAudio: true,
    rawAiReport: { voiceCoach: { subjectiveObservations: { dictionScore: 4.2, intonationScore: 3.2 } } } });
  assert.equal(report.voiceCoach.subjectiveObservations.dictionScore, 4.2);
  assert.equal(report.voiceCoach.subjectiveObservations.intonationScore, 3.2);
});

test('pace provenance distinguishes transcript estimates from model values', () => {
  const measured = buildLocalCoachDraft({ meetingId: 't', hasAudio: true,
    acousticMetrics: { paceWpm: 120, paceSource: 'transcript' } });
  assert.equal(measured.voiceCoach.objectiveMeasurements.paceSource, 'transcript');
  const model = buildLocalCoachDraft({ meetingId: 't', hasAudio: true,
    rawAiReport: { voiceCoach: { objectiveMeasurements: { paceWpm: 130 } } } });
  assert.equal(model.voiceCoach.objectiveMeasurements.paceSource, 'ai');
});
