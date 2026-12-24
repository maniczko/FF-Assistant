/**
 * FF-234: 5-Variant Quality & Cost Benchmark Harness for Executive Communication Coach.
 * Enforces $2.00 PoC spend cap via CoachBudgetGuard and evaluates Go/No-Go gates.
 */

export const BENCHMARK_VARIANTS = Object.freeze([
  'transcript_only',
  'astra_audio',
  'astra_audio_plus_transcript',
  'specialist_acoustics',
  'hybrid'
]);

const DEFAULT_GATES = Object.freeze({
  minAccuracyScore: 4.0,
  minQuoteMatchRate: 0.90,
  maxHallucinationRate: 0.05,
  maxRepeatabilityStdDev: 0.50
});

const VARIANT_MODEL_MAP = Object.freeze({
  transcript_only: { modelId: 'gpt-6.1-terra', usesAudio: false },
  astra_audio: { modelId: 'gpt-6.3-astra', usesAudio: true },
  astra_audio_plus_transcript: { modelId: 'gpt-6.3-astra', usesAudio: true },
  specialist_acoustics: { modelId: null, usesAudio: false },
  hybrid: { modelId: 'gpt-6.3-astra', usesAudio: true }
});

function stdDev(values) {
  if (!values.length) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Number(Math.sqrt(variance).toFixed(4));
}

function p95(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[idx];
}

function verifyQuotesAgainstTranscript(quotes = [], transcriptText = '') {
  if (!Array.isArray(quotes) || !quotes.length) return { matched: 0, total: 0, unverified: 0 };
  const hay = String(transcriptText || '').toLowerCase();
  let matched = 0;
  let unverified = 0;
  for (const q of quotes) {
    const needle = String(q || '').trim().toLowerCase();
    if (needle && hay.includes(needle)) matched += 1;
    else unverified += 1;
  }
  return { matched, total: quotes.length, unverified };
}

export async function runCoachBenchmark({
  dataset = [],
  variants = BENCHMARK_VARIANTS,
  evaluator,
  budgetGuard = null,
  gates = DEFAULT_GATES,
  executionMode = 'batch',
  repeatRuns = 2,
  maxOutputTokens = 800
} = {}) {
  if (!Array.isArray(dataset) || !dataset.length) {
    throw Error('benchmark_dataset_empty');
  }
  if (typeof evaluator !== 'function') {
    throw Error('benchmark_evaluator_required');
  }

  const results = {};
  let stoppedForBudget = false;
  let stopReason = null;

  for (const variant of variants) {
    if (!BENCHMARK_VARIANTS.includes(variant)) {
      throw Error(`unknown_benchmark_variant:${variant}`);
    }
    const spec = VARIANT_MODEL_MAP[variant];
    const accuracies = [];
    const latencies = [];
    const repeatDeltas = [];
    let totalQuotes = 0;
    let matchedQuotes = 0;
    let hallucinations = 0;
    let totalCostUsd = 0;
    let evaluatedCount = 0;

    for (const sample of dataset) {
      if (stoppedForBudget) break;

      const scoresForSample = [];
      for (let runIdx = 0; runIdx < Math.max(1, repeatRuns); runIdx += 1) {
        let reservationId = null;
        if (budgetGuard && spec.modelId) {
          const audioMinutes = spec.usesAudio ? Number(sample.audioMinutes ?? 1.0) : 0;
          const res = budgetGuard.reserve({
            meetingId: `bench-${variant}-${sample.id}-r${runIdx}`,
            modelId: spec.modelId,
            audioMinutes,
            textInputTokens: Number(sample.textTokens ?? 600),
            maxOutputTokens,
            mode: executionMode,
            isPoc: true,
            allowDuplicate: true
          });
          if (!res.allowed) {
            stoppedForBudget = true;
            stopReason = res.reason;
            break;
          }
          reservationId = res.reservationId;
        }

        const t0 = performance.now();
        let output;
        try {
          output = await evaluator({ variant, sample, runIndex: runIdx });
        } catch (err) {
          if (reservationId && budgetGuard) {
            budgetGuard.settle({ reservationId, failed: true, errorCode: err?.message });
          }
          throw err;
        }
        const elapsedMs = Math.max(1, Math.round(Number(output?.latencyMs ?? (performance.now() - t0))));
        latencies.push(elapsedMs);

        if (reservationId && budgetGuard) {
          const settled = budgetGuard.settle({
            reservationId,
            usage: output?.usage ?? {
              input_tokens: Number(sample.textTokens ?? 600),
              output_tokens: 700
            },
            failed: false,
            reportId: `bench-${variant}-${sample.id}-${runIdx}`
          });
          totalCostUsd += settled.chargedUsd;
        } else {
          totalCostUsd += Number(output?.costUsd ?? 0);
        }

        const accuracy = Number.isFinite(output?.expertAgreementScore) ? output.expertAgreementScore : null;
        if (runIdx === 0) {
          if(accuracy!=null) accuracies.push(accuracy);
          evaluatedCount += 1;
        }
        if(accuracy!=null) scoresForSample.push(accuracy);

        const qCheck = verifyQuotesAgainstTranscript(output?.citedQuotes, sample.transcriptText);
        totalQuotes += qCheck.total;
        matchedQuotes += qCheck.matched;
        const medicalHallucination = Boolean(output?.containsMedicalDiagnosis);
        if (qCheck.unverified > 0 || medicalHallucination) {
          hallucinations += 1;
        }
      }

      if (scoresForSample.length > 1) {
        repeatDeltas.push(stdDev(scoresForSample));
      }
    }

    const totalIterations = Math.max(1, evaluatedCount * Math.max(1, repeatRuns));
    const avgAccuracy = accuracies.length===evaluatedCount && evaluatedCount
      ? Number((accuracies.reduce((a, b) => a + b, 0) / evaluatedCount).toFixed(3))
      : null;
    const quoteMatchRate = totalQuotes > 0
      ? Number((matchedQuotes / totalQuotes).toFixed(4))
      : 0;
    const hallucinationRate = Number((hallucinations / totalIterations).toFixed(4));
    const repeatabilityStdDev = repeatDeltas.length
      ? Number((repeatDeltas.reduce((a, b) => a + b, 0) / repeatDeltas.length).toFixed(4))
      : 0;

    const passesGates =
      evaluatedCount === dataset.length &&
      avgAccuracy >= gates.minAccuracyScore &&
      quoteMatchRate >= gates.minQuoteMatchRate &&
      hallucinationRate <= gates.maxHallucinationRate &&
      repeatabilityStdDev <= gates.maxRepeatabilityStdDev;

    results[variant] = {
      variant,
      evaluatedCount,
      targetCount: dataset.length,
      avgAccuracy,
      quoteMatchRate,
      hallucinationRate,
      repeatabilityStdDev,
      p95LatencyMs: p95(latencies),
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      avgCostUsd: evaluatedCount ? Number((totalCostUsd / evaluatedCount).toFixed(6)) : 0,
      goNoGo: avgAccuracy==null ? 'NOT_EVALUATED' : passesGates ? 'GO' : 'NO_GO'
    };
  }

  return {
    evaluatedAtUtc: new Date().toISOString(),
    gates,
    stoppedForBudget,
    stopReason,
    variants: results,
    recommendedVariant: Object.values(results)
      .filter(r => r.goNoGo === 'GO')
      .sort((a, b) => b.avgAccuracy - a.avgAccuracy || a.avgCostUsd - b.avgCostUsd)[0]?.variant || null
  };
}
