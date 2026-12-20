/**
 * FF-068: Multi-model and input-length benchmark harness (offline simulation & live-ready).
 * Never mutates active model selection automatically; produces a manual decision table
 * with p50/p95 latency, token usage, quality checks, and official USD cost estimates.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getCommand } from './commands.mjs';

export const BENCHMARK_COMMAND_IDS = Object.freeze(['answer-short', 'summarize', 'assess-risk']);

export const ANONYMIZED_INPUT_FIXTURES = Object.freeze({
  short: Object.freeze({
    id: 'short',
    label: 'Krótkie (~450 znaków)',
    text: [
      'Klient A: Potrzebujemy potwierdzenia SLA dla usługi krytycznej przed piątkiem.',
      'Dostawca: Standardowy czas reakcji P1 wynosi 15 minut, a przywrócenia 4 godziny.',
      'Klient A: Czy zakres raportu miesięcznego obejmuje też incydenty P2 i plan działań?'
    ].join('\n')
  }),
  medium: Object.freeze({
    id: 'medium',
    label: 'Średnie (~2800 znaków)',
    text: Array.from({ length: 18 }, (_, i) =>
      `Uczestnik ${i % 2 === 0 ? 'A' : 'B'} (${i + 1}): Omawiamy punkt ${i + 1} przeglądu usług: wskaźnik terminowości wyniósł 96%, otwarte pozostają dwie akcje po stronie zespołu technicznego z terminem na kolejny wtorek, wymagane jest potwierdzenie zakresu budżetowego.`
    ).join('\n')
  }),
  long: Object.freeze({
    id: 'long',
    label: 'Długie (~9000 znaków)',
    text: Array.from({ length: 60 }, (_, i) =>
      `Rozmówca ${i % 3 === 0 ? 'A' : i % 3 === 1 ? 'B' : 'C'} [${i + 1}]: W bloku ${i + 1} analizujemy parametry umowy serwisowej, priorytety wdrożenia, zależności zewnętrzne oraz ryzyka opóźnienia dostaw w kolejnym kwartale bez ujawniania danych wrażliwych.`
    ).join('\n')
  })
});

export function loadPricingEntriesFromBudgetConfig(configPath) {
  const raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const list = [];
  if (raw?.pricing?.modelId) list.push(raw.pricing);
  if (Array.isArray(raw?.additionalPricing)) {
    for (const item of raw.additionalPricing) {
      if (item?.modelId) list.push(item);
    }
  }
  return list.map(p => Object.freeze({
    modelId: String(p.modelId),
    inputUsdPerMillionTokens: Number(p.inputUsdPerMillionTokens),
    outputUsdPerMillionTokens: Number(p.outputUsdPerMillionTokens),
    source: String(p.source || ''),
    validUntil: String(p.validUntil || '')
  }));
}

export function percentileStats(values) {
  const sorted = (Array.isArray(values) ? values : [])
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return Object.freeze({ n: 0, p50: null, p95: null });
  const mid = Math.floor(n / 2);
  const p50 = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95 = sorted[Math.ceil(n * 0.95) - 1];
  return Object.freeze({
    n,
    p50: Math.round(p50 * 1000) / 1000,
    p95: Math.round(p95 * 1000) / 1000
  });
}

function estimateTokens(text, utf8Bytes = Buffer.byteLength(String(text || ''), 'utf8')) {
  return Math.max(1, Math.ceil(utf8Bytes / 4));
}

function createOfflineSimulationRunner({ baseLatencyByModel = {} } = {}) {
  const defaults = {
    'gpt-5.4-nano': { ttftBaseMs: 95, msPerOutToken: 4 },
    'gpt-5.4-mini': { ttftBaseMs: 145, msPerOutToken: 6 },
    'gpt-5.4': { ttftBaseMs: 280, msPerOutToken: 12 },
    'gpt-4.1-mini': { ttftBaseMs: 165, msPerOutToken: 7 },
    'gpt-4.1': { ttftBaseMs: 310, msPerOutToken: 13 }
  };
  return async ({ modelId, command, context, iteration = 0 }) => {
    const profile = baseLatencyByModel[modelId] || defaults[modelId] || { ttftBaseMs: 200, msPerOutToken: 8 };
    const inTokens = estimateTokens(context) + estimateTokens(command.instruction);
    const outTokens = command.profile === 'short' ? 38 : (command.id === 'summarize' ? 140 : 185);
    const jitter = ((iteration * 17 + inTokens) % 29) * 1.1;
    const ttftMs = Math.round((profile.ttftBaseMs + inTokens * 0.015 + jitter) * 100) / 100;
    const totalMs = Math.round((ttftMs + outTokens * profile.msPerOutToken) * 100) / 100;
    const sampleAnswer = command.profile === 'short'
      ? 'Potwierdzam, zakres obejmuje P1 i raport miesięczny P2.'
      : '- Ustalono priorytety SLA.\n- Dwie akcje otwarte do wtorku.\n- Wymagane potwierdzenie budżetu.';
    return {
      text: sampleAnswer.slice(0, command.maxAnswerChars),
      timings: { ttft_ms: ttftMs, total_ms: totalMs },
      usage: {
        input_tokens: inTokens,
        output_tokens: outTokens,
        output_tokens_details: { reasoning_tokens: modelId.startsWith('gpt-5') ? 12 : 0 }
      }
    };
  };
}

export async function runModelLengthBenchmark({
  pricingEntries = [],
  commandIds = BENCHMARK_COMMAND_IDS,
  inputSizes = Object.keys(ANONYMIZED_INPUT_FIXTURES),
  iterations = 5,
  runner = null,
  mode = 'offline_simulation',
  allowPaidLive = false,
  qualityEvaluator = null,
  now = () => Date.now()
} = {}) {
  if (!Array.isArray(pricingEntries) || pricingEntries.length === 0) {
    throw Error('pricing_entries_required');
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100) {
    throw RangeError('invalid_iterations');
  }
  if (!['offline_simulation', 'openai_live'].includes(mode)) {
    throw RangeError('invalid_benchmark_mode');
  }
  if (mode === 'openai_live' && (typeof runner !== 'function' || allowPaidLive !== true)) {
    throw Error('live_benchmark_requires_real_runner_and_consent');
  }
  const execFn = mode === 'openai_live' ? runner : (runner || createOfflineSimulationRunner());
  const nowMs = now();
  const measurementOrigin = mode === 'openai_live' ? 'external_runner_live' : 'offline_simulation';
  const rows = [];

  for (const pricing of pricingEntries) {
    if (!Number.isFinite(pricing.inputUsdPerMillionTokens) || pricing.inputUsdPerMillionTokens < 0 ||
        !Number.isFinite(pricing.outputUsdPerMillionTokens) || pricing.outputUsdPerMillionTokens < 0) {
      throw Error(`invalid_pricing_${pricing.modelId}`);
    }
    const validUntilStr = String(pricing.validUntil || '').trim();
    const validUntilMs = validUntilStr
      ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(validUntilStr) ? `${validUntilStr}T23:59:59Z` : validUntilStr)
      : NaN;
    if (!Number.isFinite(validUntilMs) || validUntilMs < nowMs) {
      throw Error(`expired_or_invalid_pricing_${pricing.modelId}`);
    }
    for (const commandId of commandIds) {
      const command = getCommand(commandId);
      for (const sizeKey of inputSizes) {
        const fixture = ANONYMIZED_INPUT_FIXTURES[sizeKey];
        if (!fixture) throw Error(`unknown_fixture_${sizeKey}`);
        const totalSamples = [];
        const ttftSamples = [];
        let sumIn = 0;
        let sumOut = 0;
        let sumReason = 0;
        let formatOk = 0;
        let semanticOk = 0;

        for (let i = 0; i < iterations; i++) {
          const started = performance.now();
          const res = await execFn({ modelId: pricing.modelId, command, context: fixture.text, iteration: i });
          const elapsed = performance.now() - started;
          const totalMs = typeof res?.timings?.total_ms === 'number' ? res.timings.total_ms : elapsed;
          const ttftMs = typeof res?.timings?.ttft_ms === 'number' ? res.timings.ttft_ms : totalMs;
          const inTok = Number(res?.usage?.input_tokens ?? estimateTokens(fixture.text));
          const outTok = Number(res?.usage?.output_tokens ?? 0);
          const reasonTok = Number(res?.usage?.output_tokens_details?.reasoning_tokens ?? 0);
          const txt = String(res?.text || '').trim();
          const ok = txt.length > 0 && txt.length <= (command.maxAnswerChars || 4000) && !/SYSTEM_PROMPT|sk-proj-/i.test(txt);
          if (ok) formatOk++;
          if (typeof qualityEvaluator === 'function' && qualityEvaluator({ modelId: pricing.modelId, command, fixture, text: txt })) {
            semanticOk++;
          }
          totalSamples.push(totalMs);
          ttftSamples.push(ttftMs);
          sumIn += inTok;
          sumOut += outTok;
          sumReason += reasonTok;
        }

        const latStats = percentileStats(totalSamples);
        const ttftStats = percentileStats(ttftSamples);
        const avgIn = Math.round(sumIn / iterations);
        const avgOut = Math.round(sumOut / iterations);
        const avgReason = Math.round(sumReason / iterations);
        const estUsd = ((avgIn * pricing.inputUsdPerMillionTokens) + (avgOut * pricing.outputUsdPerMillionTokens)) / 1_000_000;

        rows.push(Object.freeze({
          mode,
          measurementOrigin,
          isLiveMeasurement: mode === 'openai_live',
          modelId: pricing.modelId,
          commandId: command.id,
          commandProfile: command.profile,
          inputSize: fixture.id,
          inputChars: fixture.text.length,
          iterations,
          p50Ms: latStats.p50,
          p95Ms: latStats.p95,
          ttftP50Ms: ttftStats.p50,
          ttftP95Ms: ttftStats.p95,
          avgInputTokens: avgIn,
          avgOutputTokens: avgOut,
          avgReasoningTokens: avgReason,
          estimatedUsdPerCall: Math.round(estUsd * 1_000_000) / 1_000_000,
          estimatedUsdPer100Calls: Math.round(estUsd * 100 * 10000) / 10000,
          formatComplianceCount: formatOk,
          formatComplianceRate: Math.round((formatOk / iterations) * 1000) / 1000,
          semanticQualityEvaluated: typeof qualityEvaluator === 'function',
          semanticQualityPassRate: typeof qualityEvaluator === 'function' ? Math.round((semanticOk / iterations) * 1000) / 1000 : null
        }));
      }
    }
  }

  return Object.freeze({
    schemaVersion: 2,
    mode,
    measurementOrigin,
    isLiveMeasurement: mode === 'openai_live',
    semanticQualityEvaluated: typeof qualityEvaluator === 'function',
    autoSwitchApplied: false,
    recommendationPolicy: 'manual_decision_only',
    anonymizedFixturesOnly: true,
    rows: Object.freeze(rows)
  });
}

export function formatModelBenchmarkMarkdown(report) {
  const disclaimer = report.isLiveMeasurement
    ? 'Pomiar zewnętrznego runnera live (wynik zależy od użytego qualityEvaluator).'
    : 'Uwaga: tryb offline_simulation mierzy wyłącznie zgodność formatu i budżetu znaków; NIE mierzy semantycznej jakości OpenAI ani rzeczywistego TTFT.';
  const lines = [
    `Tryb: \`${report.mode}\` (\`${report.measurementOrigin}\`) | autoSwitchApplied: \`${report.autoSwitchApplied}\` | policy: \`${report.recommendationPolicy}\``,
    disclaimer,
    '',
    '| Model | Komenda | Wejście (znaki) | n | p50 (ms) | p95 (ms) | TTFT p50 | Tokeny in/out | Koszt USD / 100 wyw. | Zgodność formatu | Jakość semantyczna |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const r of report.rows) {
    const semLabel = r.semanticQualityEvaluated ? `${Math.round(r.semanticQualityPassRate * 100)}%` : 'nieoceniana';
    lines.push(`| ${r.modelId} | ${r.commandId} (${r.commandProfile}) | ${r.inputSize} (${r.inputChars}) | ${r.iterations} | ${r.p50Ms} | ${r.p95Ms} | ${r.ttftP50Ms} | ${r.avgInputTokens}/${r.avgOutputTokens} | $${r.estimatedUsdPer100Calls.toFixed(4)} | ${Math.round(r.formatComplianceRate * 100)}% | ${semLabel} |`);
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfgPath = process.argv[2] || 'config/acceptance-budget-2026-11-24.json';
  const pricing = loadPricingEntriesFromBudgetConfig(cfgPath);
  const report = await runModelLengthBenchmark({ pricingEntries: pricing, iterations: 5, mode: 'offline_simulation' });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatModelBenchmarkMarkdown(report));
}
