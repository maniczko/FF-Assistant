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
    rawAiReport: { voiceCoach: { subjectiveObservations: { dictionScore: 4.5, intonationScore: 3.5 } } } });
  assert.equal(report.voiceCoach.subjectiveObservations.dictionScore, 4.5);
  assert.equal(report.voiceCoach.subjectiveObservations.intonationScore, 3.5);
});

test('FF-257: normalize off-scale values to the half-point rubric', () => {
  const report = buildLocalCoachDraft({ meetingId: 'ff257-test', hasAudio: true,
    rawAiReport: { voiceCoach: { subjectiveObservations: { dictionScore: 4.2, intonationScore: 3.2 } } } });
  assert.equal(report.voiceCoach.subjectiveObservations.dictionScore, 4);
  assert.equal(report.voiceCoach.subjectiveObservations.intonationScore, 3);
});

test('FF-257: completed hybrid batch without voice observations does not invent scores', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff257-batch-'));
  try {
    const records = new Map();
    const key = ({profileId, kind, recordId}) => JSON.stringify([profileId, kind, recordId]);
    const vault = {
      listProfileRecordIds: () => [],
      saveEncryptedRecord(record) { records.set(key(record), structuredClone(record.payload)); return 'saved'; },
      readEncryptedRecord(record) { return records.get(key(record)); },
      deleteEncryptedRecord(record) { return records.delete(key(record)); }
    };
    const audioProvider = { fetchBatchResult: async () => ({ completed: true, rawReport: {} }) };
    const orchestrator = new CoachOrchestrator({ vault, budgetGuard: {}, audioProvider, stateDir: dir });
    orchestrator._saveJobState('missing-voice', {
      status: 'queued_batch', batchId: 'batch-test', meetingId: 'meeting-test', profileId: 'prywatne',
      effectiveMode: 'audio_plus_transcript', terraRawReport: { executiveCoach: { overallScore: 4 } },
      transcriptText: 'Iwo 00:01: Omawiamy projekt.', userSpeaker: 'Iwo'
    });
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'missing-voice.state.json'), 'utf8'));
    assert.equal(state.sealed, true);
    assert.equal(state.transcriptText, undefined);
    const result = await orchestrator.pollBatchJob({ jobId: 'missing-voice' });
    assert.equal(result.status, 'completed');
    assert.equal(vault.readEncryptedRecord({profileId: 'prywatne', kind: 'job_state', recordId: 'missing-voice'}), undefined);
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
