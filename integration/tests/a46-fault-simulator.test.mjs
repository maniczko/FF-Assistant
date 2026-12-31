import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FAULT_SCENARIOS,
  FRESH_MARKER,
  PRIVATE_MARKER,
  STALE_MARKER,
  runFaultSimulationSuite
} from './a46-fault-simulator.mjs';

test('A-46: fault simulator catalog defines >= 30 unique scenarios covering hung process, late response after restart, source loss, and bounded retries', () => {
  assert.ok(FAULT_SCENARIOS.length >= 30, `expected >= 30 scenarios, got ${FAULT_SCENARIOS.length}`);
  const ids = new Set(FAULT_SCENARIOS.map(s => s.id));
  assert.equal(ids.size, FAULT_SCENARIOS.length, 'every fault scenario id must be unique');

  const counts = {};
  for (const s of FAULT_SCENARIOS) counts[s.category] = (counts[s.category] || 0) + 1;
  assert.ok(counts.hung_process >= 5, 'must cover hung process scenarios');
  assert.ok(counts.late_response_after_restart >= 5, 'must cover late responses after restart');
  assert.ok(counts.source_loss >= 5, 'must cover source loss scenarios');
  assert.ok(counts.bounded_retries >= 5, 'must cover bounded retries & circuit breaker');
  assert.ok(counts.protocol_and_staleness >= 5, 'must cover protocol, staleness, and privacy resilience');
});

for (const scenario of FAULT_SCENARIOS) {
  test(`A-46 simulator [${scenario.category}]: ${scenario.id}`, async () => {
    const out = await scenario.run();
    assert.equal(out?.staleLeak ?? false, false, 'zero stale content leakage allowed');
    assert.equal(out?.privacyLeak ?? false, false, 'zero private marker leakage allowed');
  });
}

test('A-46: aggregate simulator report passes >= 30 scenarios with zero stale/privacy leaks and honest offline origin', async () => {
  const report = await runFaultSimulationSuite();
  assert.equal(report.origin, 'offline-synthetic-simulator');
  assert.equal(report.hardwareVerified, false);
  assert.ok(report.totalScenarios >= 30);
  assert.equal(report.failed, 0, JSON.stringify(report.results.filter(r => !r.ok)));
  assert.equal(report.passed, report.totalScenarios);
  assert.equal(report.staleContentLeaks, 0);
  assert.equal(report.privacyLeaks, 0);

  const json = JSON.stringify(report);
  assert.equal(json.includes(STALE_MARKER), false, 'report must not contain synthetic stale transcript text');
  assert.equal(json.includes(FRESH_MARKER), false, 'report must not contain synthetic fresh transcript text');
  assert.equal(json.includes(PRIVATE_MARKER), false, 'report must not contain synthetic private text');
});
