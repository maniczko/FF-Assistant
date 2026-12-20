import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';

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

test('FF-257: completed hybrid batch without voice observations does not invent scores', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff257-batch-'));
  try {
    const vault = { listProfileRecordIds: () => [], saveEncryptedRecord: () => 'saved' };
    const audioProvider = { fetchBatchResult: async () => ({ completed: true, rawReport: {} }) };
    const orchestrator = new CoachOrchestrator({ vault, budgetGuard: {}, audioProvider, stateDir: dir });
    orchestrator._saveJobState('missing-voice', {
      status: 'queued_batch', batchId: 'batch-test', meetingId: 'meeting-test', profileId: 'prywatne',
      effectiveMode: 'audio_plus_transcript', terraRawReport: { executiveCoach: { overallScore: 4 } },
      transcriptText: 'Iwo 00:01: Omawiamy projekt.', userSpeaker: 'Iwo'
    });
    const result = await orchestrator.pollBatchJob({ jobId: 'missing-voice' });
    assert.equal(result.status, 'completed');
    assert.equal(result.report.analysisProvider, null, 'an unlabelled provider must remain unknown');
    assert.equal(result.report.analysisModelId, null, 'an unlabelled model must remain unknown');
    const observations = result.report.voiceCoach.subjectiveObservations;
    assert.equal(observations.dictionScore, null);
    assert.equal(observations.intonationScore, null);
    assert.equal(observations.sentenceEndingsQualityScore, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pace provenance distinguishes transcript estimates from model values', () => {
  const measured = buildLocalCoachDraft({ meetingId: 't', hasAudio: true,
    acousticMetrics: { paceWpm: 120, paceSource: 'transcript' } });
  assert.equal(measured.voiceCoach.objectiveMeasurements.paceSource, 'transcript');
  const model = buildLocalCoachDraft({ meetingId: 't', hasAudio: true,
    rawAiReport: { voiceCoach: { objectiveMeasurements: { paceWpm: 130 } } } });
  assert.equal(model.voiceCoach.objectiveMeasurements.paceSource, 'ai');
});
