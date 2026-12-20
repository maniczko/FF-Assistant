import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  ANONYMIZED_INPUT_FIXTURES,
  BENCHMARK_COMMAND_IDS,
  formatModelBenchmarkMarkdown,
  loadPricingEntriesFromBudgetConfig,
  percentileStats,
  runModelLengthBenchmark
} from '../live/model-benchmark.mjs';

test('FF-068: benchmark loads official pricing and produces 3x3 matrix per model without auto-switching', async () => {
  const pricing = loadPricingEntriesFromBudgetConfig(resolve('config/acceptance-budget-2026-11-24.json'));
  assert.ok(pricing.length >= 3);
  const report = await runModelLengthBenchmark({
    pricingEntries: pricing,
    commandIds: BENCHMARK_COMMAND_IDS,
    inputSizes: ['short', 'medium', 'long'],
    iterations: 5,
    mode: 'offline_simulation',
    now: () => Date.parse('2026-12-20T12:00:00Z')
  });
  assert.equal(report.autoSwitchApplied, false);
  assert.equal(report.recommendationPolicy, 'manual_decision_only');
  assert.equal(report.anonymizedFixturesOnly, true);
  assert.equal(report.isLiveMeasurement, false);
  assert.equal(report.measurementOrigin, 'offline_simulation');
  assert.equal(report.semanticQualityEvaluated, false);
  assert.equal(report.rows.length, pricing.length * 3 * 3);

  for (const row of report.rows) {
    assert.equal(row.mode, 'offline_simulation');
    assert.equal(row.measurementOrigin, 'offline_simulation');
    assert.equal(row.isLiveMeasurement, false);
    assert.ok(row.p50Ms > 0 && row.p95Ms >= row.p50Ms);
    assert.ok(row.ttftP50Ms > 0 && row.ttftP95Ms >= row.ttftP50Ms);
    assert.ok(row.avgInputTokens > 0 && row.avgOutputTokens > 0);
    assert.ok(row.estimatedUsdPerCall > 0);
    assert.equal(row.formatComplianceRate, 1);
    assert.equal(row.semanticQualityEvaluated, false);
    assert.equal(row.semanticQualityPassRate, null);
  }
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /ClientSecret|Iwo|@/);

  const md = formatModelBenchmarkMarkdown(report);
  assert.match(md, /offline_simulation/);
  assert.match(md, /Zgodność formatu/);
  assert.match(md, /nieoceniana/);
  assert.match(md, /gpt-5\.4-mini/);
  assert.match(md, /gpt-5\.4-nano/);
});

test('FF-068: percentileStats handles even/odd counts and invalid, negative, expired, or unconfigured live mode fail closed', async () => {
  assert.deepEqual(percentileStats([10, 30, 20, 40]), { n: 4, p50: 25, p95: 40 });
  assert.deepEqual(percentileStats([5, 15, 10]), { n: 3, p50: 10, p95: 15 });
  const now = () => Date.parse('2026-12-20T12:00:00Z');
  await assert.rejects(
    () => runModelLengthBenchmark({ pricingEntries: [{ modelId: 'broken', inputUsdPerMillionTokens: NaN, outputUsdPerMillionTokens: 1, validUntil: '2026-12-30' }], now }),
    /invalid_pricing_broken/
  );
  await assert.rejects(
    () => runModelLengthBenchmark({ pricingEntries: [{ modelId: 'neg', inputUsdPerMillionTokens: -0.5, outputUsdPerMillionTokens: 1, validUntil: '2026-12-30' }], now }),
    /invalid_pricing_neg/
  );
  await assert.rejects(
    () => runModelLengthBenchmark({ pricingEntries: [{ modelId: 'expired', inputUsdPerMillionTokens: 0.5, outputUsdPerMillionTokens: 1, validUntil: '2026-12-10' }], now }),
    /expired_or_invalid_pricing_expired/
  );
  await assert.rejects(
    () => runModelLengthBenchmark({ pricingEntries: [{ modelId: 'live-sim', inputUsdPerMillionTokens: 0.5, outputUsdPerMillionTokens: 1, validUntil: '2026-12-30' }], mode: 'openai_live', now }),
    /live_benchmark_requires_real_runner_and_consent/
  );
  await assert.rejects(
    () => runModelLengthBenchmark({ pricingEntries: [{ modelId: 'live-no-consent', inputUsdPerMillionTokens: 0.5, outputUsdPerMillionTokens: 1, validUntil: '2026-12-30' }], mode: 'openai_live', runner: async () => ({}), now }),
    /live_benchmark_requires_real_runner_and_consent/
  );
  assert.ok(ANONYMIZED_INPUT_FIXTURES.short.text.length < ANONYMIZED_INPUT_FIXTURES.medium.text.length);
  assert.ok(ANONYMIZED_INPUT_FIXTURES.medium.text.length < ANONYMIZED_INPUT_FIXTURES.long.text.length);
});
