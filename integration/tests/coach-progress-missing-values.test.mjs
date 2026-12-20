import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeProfileProgress } from '../coach/training-planner.mjs';

test('missing scores and voice measurements do not become zero in progress', () => {
  const reports = [
    { meetingId: 'missing', generatedAtUtc: '2026-12-19T10:00:00Z', executiveCoach: { overallScore: null }, voiceCoach: { status: 'evaluated', objectiveMeasurements: { paceWpm: null, rhetoricalPauseRatioPct: '' } } },
    { meetingId: 'measured', generatedAtUtc: '2026-12-20T10:00:00Z', executiveCoach: { overallScore: 4 }, voiceCoach: { status: 'evaluated', objectiveMeasurements: { paceWpm: 120, rhetoricalPauseRatioPct: 0 } } }
  ];
  const vault = {
    listProfileRecordIds: () => reports.map((_, i) => String(i)),
    readEncryptedRecord: ({ recordId }) => ({ report: reports[Number(recordId)] })
  };
  const result = summarizeProfileProgress({ vault, profileId: 'test', now: new Date('2026-12-20T12:00:00Z') });
  assert.equal(result.overallAvgExecutiveScore, 4);
  assert.equal(result.avgPaceWpm, 120);
  assert.equal(result.series[0].executiveScore, null);
  assert.equal(result.series[0].paceWpm, null);
  assert.equal(result.series[0].rhetoricalPauseRatioPct, null);
  assert.equal(result.series[1].rhetoricalPauseRatioPct, 0);
});

