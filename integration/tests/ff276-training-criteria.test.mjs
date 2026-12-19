import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTrainingCriteria } from '../coach/training-criteria.mjs';
import { TrainingPlanner } from '../coach/training-planner.mjs';

const criteria = [
  { metric: 'durationSec', operator: 'max', value: 35 },
  { metric: 'paceWpm', operator: 'min', value: 130 },
  { metric: 'paceWpm', operator: 'max', value: 155 },
  { metric: 'pauseCount600ms', operator: 'min', value: 2 }
];
test('FF-276: explicit measured criteria pass at boundaries and fail outside', () => {
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: 35, paceWpm: 130, pauseCount600ms: 2 }).status, 'passed');
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: 36, paceWpm: 130, pauseCount600ms: 2 }).status, 'failed');
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: 30, paceWpm: 156, pauseCount600ms: 2 }).status, 'failed');
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: 30, paceWpm: 140, pauseCount600ms: 1 }).status, 'failed');
});
test('FF-276: missing data and unsupported conditions never become a pass', () => {
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: 30, paceWpm: 140 }).status, 'not_evaluated');
  assert.equal(evaluateTrainingCriteria(criteria, { durationSec: null, paceWpm: 140, pauseCount600ms: 2 }).status, 'not_evaluated');
  assert.equal(evaluateTrainingCriteria([], {}).status, 'not_evaluated');
  assert.equal(evaluateTrainingCriteria([{ metric: 'accent', operator: 'min', value: 1 }], { accent: 2 }).status, 'not_evaluated');
});

test('FF-276: only the known default card receives numerical rules', () => {
  let saved;
  const vault = {
    readEncryptedRecord: () => saved || null,
    saveEncryptedRecord: ({ payload }) => { saved = payload; }
  };
  const planner = new TrainingPlanner({ vault });
  const base = { reportId: 'r1', postMeetingSummary: { nextDayDrill: 'Default drill' } };
  const first = planner.ingestReport({ profileId: 'prywatne', report: base });
  assert.equal(first.added[0].validationRules.length, 4);
  assert.equal(saved.cards[0].validationRules[3].value, 2);
  const custom = planner.ingestReport({ profileId: 'prywatne', report: { reportId: 'r2',
    postMeetingSummary: { nextDayDrill: 'Custom drill', drillSpec: { passCriteria: 'Ocena trenera' } } } });
  assert.equal(custom.added[0].validationRules, null);
  const diction = planner.ingestReport({ profileId: 'prywatne', report: { reportId: 'r3',
    voiceCoach: { status: 'evaluated' } } }).added.find(c => c.category === 'diction');
  assert.match(diction.prompt, /pauzę co najmniej 600 ms przed liczbami/);
  assert.match(diction.passCriteria, /600 ms/);
  assert.equal(diction.validationRules, null, 'pause location before a number is not inferred from a raw count');
});
