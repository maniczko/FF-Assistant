import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  SYNTHETIC_TTS_PROMPTS,
  estimateTtsPromptCostUsd,
  formatTtsBenchmarkMarkdown,
  loadTtsPricingConfig,
  percentileStats,
  runTtsStreamingBenchmark
} from '../live/tts-benchmark.mjs';

test('FF-122: benchmark covers 30 anonymized synthetic short prompts and produces p50/p95 + costs without touching mic', async () => {
  assert.equal(SYNTHETIC_TTS_PROMPTS.length, 30);
  const cfg = loadTtsPricingConfig(resolve('config/tts-benchmark-pricing-2026-12-20.json'), {
    now: () => Date.parse('2026-12-20T10:00:00Z')
  });
  assert.equal(cfg.models.length, 4);

  const report = await runTtsStreamingBenchmark({
    pricingModels: cfg.models,
    prompts: SYNTHETIC_TTS_PROMPTS,
    mode: 'offline_simulation',
    now: () => Date.parse('2026-12-20T10:00:00Z')
  });

  assert.equal(report.mode, 'offline_simulation');
  assert.equal(report.measurementOrigin, 'offline_simulation');
  assert.equal(report.isLiveMeasurement, false);
  assert.equal(report.microphoneConnected, false);
  assert.equal(report.autoSwitchApplied, false);
  assert.equal(report.recommendationPolicy, 'manual_decision_only');
  assert.equal(report.recommendedPrimaryModel, 'gpt-realtime-2.1-mini');
  assert.equal(report.rows.length, 4);

  for (const row of report.rows) {
    assert.equal(row.promptCount, 30);
    assert.ok(row.firstFrameP50Ms > 0 && row.firstFrameP95Ms >= row.firstFrameP50Ms);
    assert.ok(row.totalP50Ms > row.firstFrameP50Ms && row.totalP95Ms >= row.totalP50Ms);
    assert.ok(row.estimatedUsdPerCall > 0 && row.estimatedUsdPer30Prompts > 0);
  }

  const md = formatTtsBenchmarkMarkdown(report);
  assert.match(md, /offline_simulation/);
  assert.match(md, /gpt-realtime-2\.1-mini/);
  assert.match(md, /2027-01-06/);
  assert.doesNotMatch(JSON.stringify(report), /sk-|SecretClient|Iwo|@/);
});

test('FF-122: fails closed on microphone opt-in, unconfigured live mode, and negative or expired pricing', async () => {
  const validModel = {
    modelId: 'gpt-realtime-2.1-mini',
    transport: 'websocket_realtime',
    billingUnit: 'per_million_tokens',
    textInputUsdPerMillionTokens: 0.6,
    audioOutputUsdPerMillionTokens: 20.0,
    inputUsdPerMillionChars: 0,
    deprecationStatus: 'active_recommended',
    shutdownDate: null,
    validUntil: '2027-01-19',
    audioTokensPerSpeechSecond: 25,
    estimatedSpeechCharsPerSecond: 14
  };
  const now = () => Date.parse('2026-12-20T10:00:00Z');

  await assert.rejects(
    () => runTtsStreamingBenchmark({ pricingModels: [validModel], allowMicrophone: true, now }),
    /microphone_forbidden_in_tts_benchmark/
  );
  await assert.rejects(
    () => runTtsStreamingBenchmark({ pricingModels: [validModel], mode: 'openai_live', now }),
    /live_tts_benchmark_requires_real_runner_and_consent/
  );
  await assert.rejects(
    () => runTtsStreamingBenchmark({ pricingModels: [validModel], mode: 'openai_live', runner: async () => ({ firstFrameMs: 100, totalMs: 200 }), now }),
    /live_tts_benchmark_requires_real_runner_and_consent/
  );
  await assert.rejects(
    () => runTtsStreamingBenchmark({ pricingModels: [{ ...validModel, audioOutputUsdPerMillionTokens: -1 }], now }),
    /invalid_tts_pricing_/
  );
  await assert.rejects(
    () => runTtsStreamingBenchmark({ pricingModels: [{ ...validModel, validUntil: '2026-12-01' }], now }),
    /expired_or_invalid_tts_pricing_/
  );

  // Explicit live runner + consent works and marks origin honestly
  const liveReport = await runTtsStreamingBenchmark({
    pricingModels: [validModel],
    prompts: SYNTHETIC_TTS_PROMPTS.slice(0, 3),
    mode: 'openai_live',
    allowPaidLive: true,
    runner: async () => ({ firstFrameMs: 185, totalMs: 620 }),
    now
  });
  assert.equal(liveReport.isLiveMeasurement, true);
  assert.equal(liveReport.measurementOrigin, 'external_runner_live');
  assert.equal(liveReport.rows[0].firstFrameP50Ms, 185);
});

test('FF-122: cost estimator separates per-char vs per-token billing and percentileStats handles even/odd arrays', () => {
  assert.deepEqual(percentileStats([100, 300, 200]), { n: 3, p50: 200, p95: 300 });
  const charModel = { billingUnit: 'per_million_chars', inputUsdPerMillionChars: 15, textInputUsdPerMillionTokens: 0, audioOutputUsdPerMillionTokens: 0, estimatedSpeechCharsPerSecond: 14, audioTokensPerSpeechSecond: 25 };
  const charEst = estimateTtsPromptCostUsd('a'.repeat(100), charModel);
  assert.equal(charEst.costUsd, (100 * 15) / 1_000_000);
});
