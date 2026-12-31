import test from 'node:test';
import assert from 'node:assert/strict';
import {
  T14_INTERVALS_SEC,
  T14_CRITICAL_PAIRS,
  T15_CRITICAL_PAIRS,
  S_AND_X6_MATRIX,
  runContextComparisonMatrix,
  runT14PeriodicQuestions,
  runT15AutoSuggestions,
  evaluateFf199T14T15
} from '../live/eval-ff199-t14-t15.mjs';

test('FF-199 precondition: S1-S8 and X6 comparison matrix passes 9/9', () => {
  const matrix = runContextComparisonMatrix(S_AND_X6_MATRIX);
  assert.equal(matrix.status, 'PASS');
  assert.equal(matrix.total, 9);
  assert.equal(matrix.passed, 9);
  assert.equal(matrix.failed, 0);
});

test('FF-199 T14: periodic questions (60 s / 120 s / 300 s) pass 2 cycles + 2 critical pairs with 0 extra requests and untouched clipboard', async () => {
  const report = await runT14PeriodicQuestions();
  assert.equal(report.status, 'PASS');
  assert.deepEqual(report.intervalsSec, [...T14_INTERVALS_SEC]);
  assert.equal(report.intervalResults.length, 3);
  assert.equal(report.missedCorrections, 0);
  assert.equal(report.extraPaidRequests, 0);
  assert.equal(report.clipboardMutations, 0);

  for (const row of report.intervalResults) {
    assert.equal(row.passed, true, `T14 failed for ${row.intervalSec}s`);
    assert.equal(row.baselineCalls, 1);
    assert.equal(row.silenceCalls, 0);
    assert.equal(row.silenceRetainedCard, true);
    assert.equal(row.hesitationCalls, 0);
    assert.equal(row.clipboardUntouched, true);
    assert.equal(row.pairOutcomes.length, T14_CRITICAL_PAIRS.length);
    for (const pair of row.pairOutcomes) {
      assert.equal(pair.correctionCalls, 1, `${row.intervalSec}s ${pair.id} correction`);
      assert.equal(pair.baseRepeatCalls, 0, `${row.intervalSec}s ${pair.id} base repeat`);
      assert.equal(pair.afterRepeatCalls, 0, `${row.intervalSec}s ${pair.id} after repeat`);
    }
  }
});

test('FF-199 T15: FF-178 auto-suggestions matrix passes all critical pairs and separates text comparison vs source/continuity faults', async () => {
  const report = await runT15AutoSuggestions();
  assert.equal(report.status, 'PASS');
  assert.equal(report.missedCorrections, 0);
  assert.equal(report.duplicateSuggestions, 0);
  assert.equal(report.extraPaidRequests, 0);
  assert.equal(report.passiveConfirmZeroCost, true);
  assert.equal(report.pairResults.length, T15_CRITICAL_PAIRS.length);
  assert.equal(report.errorClassification.textComparisonErrors, 0);
  assert.equal(report.errorClassification.sourceOrContinuityFaultsTested, 4);
  assert.equal(report.errorClassification.sourceOrContinuityBlocked, 4);

  for (const fault of report.sourceFaultScenarios) {
    assert.equal(fault.errorClass, 'source_or_continuity');
    assert.equal(fault.blocked, true, `Source fault not blocked: ${fault.id}`);
    assert.equal(fault.actualReason, fault.expectedReason);
  }
});

test('FF-199 combined offline report contains zero raw conversation transcripts', async () => {
  const report = await evaluateFf199T14T15();
  assert.equal(report.overall, 'PASS');
  assert.equal(report.counters.missedCorrections, 0);
  assert.equal(report.counters.duplicateSuggestions, 0);
  assert.equal(report.counters.extraPaidRequests, 0);
  assert.equal(report.counters.clipboardMutations, 0);
  assert.equal(report.counters.comparisonErrors, 0);

  const json = JSON.stringify(report);
  for (const phrase of ['korektę marży', 'moduł rozliczeń', 'Anchor linia pierwsza', 'projektu Alfa', 'projektu Delta']) {
    assert.ok(!json.includes(phrase), `Report leaked transcript phrase: ${phrase}`);
  }
});
