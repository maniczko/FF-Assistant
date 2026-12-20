/**
 * FF-122: Streaming TTS / Realtime engine latency & cost benchmark for short spoken hints.
 * Strictly zero microphone capture and zero live playback; supports offline simulation and explicit paid live runner.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SYNTHETIC_TTS_PROMPTS = Object.freeze([
  'Potwierdź właściciela działania i termin do piątku.',
  'Zapytaj klienta o kryteria akceptacji pierwszego etapu.',
  'Poproś o przerwę przed decyzją budżetową.',
  'Podsumuj trzy ryzyka: zasoby, termin i dostęp do testów.',
  'Zaproponuj krótki test pilotażowy na jednym dziale.',
  'Wskaż konkretny wpływ na czas obsługi zgłoszeń.',
  'Dopytaj, kto zatwierdza zmianę po stronie klienta.',
  'Przejdź do wniosku i zaproponuj kolejny krok.',
  'Potwierdź brak blokad prawnych przed startem wdrożenia.',
  'Zaproponuj podział dostawy na dwa mniejsze kamienie milowe.',
  'Confirm the owner and target date before closing.',
  'Ask what unblocks security sign-off this week.',
  'State the recommendation in one sentence first.',
  'Clarify whether the SLA target includes weekend hours.',
  'Offer two rollout options: pilot team or full department.',
  'Verify the budget approval threshold before committing.',
  'Highlight the operational risk of skipping staging.',
  'Request a follow-up owner for the API credentials.',
  'Check whether training is needed for support agents.',
  'Pin down the go-live freeze window next Thursday.',
  'Précisez qui valide le budget avant vendredi.',
  'Proposez un pilote sur une seule équipe support.',
  'Confirmez le délai maximal acceptable pour le client.',
  'Rappelez le plan de repli en cas d’incident critique.',
  'Demandez quels indicateurs valident le passage en production.',
  'Zaznacz jasno, że obecna cena dotyczy zakresu bazowego.',
  'Zapytaj o maksymalny czas przestoju w oknie serwisowym.',
  'Oddziel problem techniczny od decyzji biznesowej sponsora.',
  'Powtórz ustaloną datę i poproś o potwierdzenie w czacie.',
  'Zakończ konkretnym pytaniem o decyzję: akceptujemy wariant A?'
].map((text, index) => Object.freeze({ id: `tts-${String(index + 1).padStart(2, '0')}`, text })));

export function percentileStats(values) {
  if (!Array.isArray(values) || values.length === 0) return { n: 0, p50: null, p95: null };
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return { n: 0, p50: null, p95: null };
  const mid = Math.floor(sorted.length / 2);
  const p50 = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return {
    n: sorted.length,
    p50: Math.round(p50 * 100) / 100,
    p95: Math.round(sorted[p95Idx] * 100) / 100
  };
}

export function loadTtsPricingConfig(configPath, { now = () => Date.now() } = {}) {
  if (typeof configPath !== 'string' || !configPath.trim()) throw Error('tts_pricing_config_required');
  const raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.models) || raw.models.length === 0) {
    throw Error('tts_pricing_models_required');
  }
  const source = String(raw.source || '').trim();
  if (!/^https:\/\//i.test(source)) throw Error('invalid_tts_pricing_source');
  const validUntilStr = String(raw.validUntil || '').trim();
  const validUntilMs = validUntilStr
    ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(validUntilStr) ? `${validUntilStr}T23:59:59Z` : validUntilStr)
    : NaN;
  if (!Number.isFinite(validUntilMs) || validUntilMs < now()) {
    throw Error('expired_or_invalid_tts_pricing');
  }
  const speechCharsPerSec = Number(raw.estimatedSpeechCharsPerSecond ?? 14);
  const audioTokensPerSec = Number(raw.audioTokensPerSpeechSecond ?? 25);
  if (!Number.isFinite(speechCharsPerSec) || speechCharsPerSec <= 0 || !Number.isFinite(audioTokensPerSec) || audioTokensPerSec <= 0) {
    throw Error('invalid_tts_speech_rate_constants');
  }
  const models = raw.models.map(item => {
    const modelId = String(item?.modelId || '').trim();
    if (!modelId) throw Error('invalid_tts_model_id');
    const billingUnit = String(item.billingUnit || '');
    if (!['per_million_chars', 'per_million_tokens'].includes(billingUnit)) {
      throw Error(`invalid_tts_billing_unit_${modelId}`);
    }
    const textIn = Number(item.textInputUsdPerMillionTokens ?? 0);
    const audioOut = Number(item.audioOutputUsdPerMillionTokens ?? 0);
    const charsIn = Number(item.inputUsdPerMillionChars ?? 0);
    if (![textIn, audioOut, charsIn].every(v => Number.isFinite(v) && v >= 0)) {
      throw Error(`invalid_tts_pricing_${modelId}`);
    }
    return Object.freeze({
      modelId,
      transport: String(item.transport || 'unknown'),
      billingUnit,
      textInputUsdPerMillionTokens: textIn,
      audioOutputUsdPerMillionTokens: audioOut,
      inputUsdPerMillionChars: charsIn,
      deprecationStatus: String(item.deprecationStatus || 'unknown'),
      shutdownDate: item.shutdownDate ? String(item.shutdownDate) : null,
      validUntil: validUntilStr,
      source,
      audioTokensPerSpeechSecond: audioTokensPerSec,
      estimatedSpeechCharsPerSecond: speechCharsPerSec
    });
  });
  return Object.freeze({
    updatedAt: String(raw.updatedAt || ''),
    validUntil: validUntilStr,
    source,
    models: Object.freeze(models)
  });
}

export function estimateTtsPromptCostUsd(promptText, modelPricing) {
  const chars = String(promptText || '').length;
  const textInputTokens = Math.max(1, Math.ceil(chars / 4));
  const estimatedSpeechSeconds = Math.max(1.0, Math.round((chars / (modelPricing.estimatedSpeechCharsPerSecond || 14)) * 100) / 100);
  const estimatedAudioTokens = Math.max(10, Math.round(estimatedSpeechSeconds * (modelPricing.audioTokensPerSpeechSecond || 25)));

  let costUsd = 0;
  if (modelPricing.billingUnit === 'per_million_chars') {
    costUsd = (chars * modelPricing.inputUsdPerMillionChars) / 1_000_000;
  } else {
    costUsd =
      ((textInputTokens * modelPricing.textInputUsdPerMillionTokens) +
      (estimatedAudioTokens * modelPricing.audioOutputUsdPerMillionTokens)) / 1_000_000;
  }
  return Object.freeze({
    chars,
    textInputTokens,
    estimatedSpeechSeconds,
    estimatedAudioTokens,
    costUsd
  });
}

function createOfflineTtsSimulationRunner() {
  const profileByModel = {
    'gpt-realtime-2.1-mini': { firstBaseMs: 240, firstSpanMs: 80, totalPerSecMs: 210 },
    'gpt-realtime-2.1': { firstBaseMs: 310, firstSpanMs: 95, totalPerSecMs: 250 },
    'gpt-4o-mini-tts': { firstBaseMs: 340, firstSpanMs: 110, totalPerSecMs: 260 },
    'tts-1': { firstBaseMs: 370, firstSpanMs: 120, totalPerSecMs: 240 }
  };
  return async ({ modelPricing, prompt, index }) => {
    const p = profileByModel[modelPricing.modelId] ?? { firstBaseMs: 350, firstSpanMs: 100, totalPerSecMs: 250 };
    const est = estimateTtsPromptCostUsd(prompt.text, modelPricing);
    const jitter = ((index * 17) % 10) / 10;
    const firstFrameMs = Math.round(p.firstBaseMs + jitter * p.firstSpanMs);
    const totalMs = Math.round(firstFrameMs + est.estimatedSpeechSeconds * p.totalPerSecMs);
    return {
      firstFrameMs,
      totalMs,
      ...est
    };
  };
}

export async function runTtsStreamingBenchmark({
  pricingModels = [],
  prompts = SYNTHETIC_TTS_PROMPTS,
  runner = null,
  mode = 'offline_simulation',
  allowPaidLive = false,
  allowMicrophone = false,
  now = () => Date.now()
} = {}) {
  if (allowMicrophone === true) {
    throw Error('microphone_forbidden_in_tts_benchmark');
  }
  if (!Array.isArray(pricingModels) || pricingModels.length === 0) {
    throw Error('tts_pricing_models_required');
  }
  if (!Array.isArray(prompts) || prompts.length === 0) {
    throw Error('tts_prompts_required');
  }
  if (!['offline_simulation', 'openai_live'].includes(mode)) {
    throw RangeError('invalid_tts_benchmark_mode');
  }
  if (mode === 'openai_live' && (typeof runner !== 'function' || allowPaidLive !== true)) {
    throw Error('live_tts_benchmark_requires_real_runner_and_consent');
  }
  const nowMs = now();
  for (const m of pricingModels) {
    const validUntilStr = String(m?.validUntil || '').trim();
    const validUntilMs = validUntilStr
      ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(validUntilStr) ? `${validUntilStr}T23:59:59Z` : validUntilStr)
      : NaN;
    if (!Number.isFinite(validUntilMs) || validUntilMs < nowMs) {
      throw Error(`expired_or_invalid_tts_pricing_${m?.modelId || 'unknown'}`);
    }
    if (![m.textInputUsdPerMillionTokens ?? 0, m.audioOutputUsdPerMillionTokens ?? 0, m.inputUsdPerMillionChars ?? 0].every(v => Number.isFinite(v) && v >= 0)) {
      throw Error(`invalid_tts_pricing_${m?.modelId || 'unknown'}`);
    }
  }

  const execFn = mode === 'openai_live' ? runner : (runner || createOfflineTtsSimulationRunner());
  const measurementOrigin = mode === 'openai_live' ? 'external_runner_live' : 'offline_simulation';
  const rows = [];

  for (const modelPricing of pricingModels) {
    const firstFrames = [];
    const totals = [];
    let sumChars = 0;
    let sumSpeechSec = 0;
    let sumAudioTok = 0;
    let sumUsd = 0;

    for (let i = 0; i < prompts.length; i++) {
      const prompt = prompts[i];
      const est = estimateTtsPromptCostUsd(prompt.text, modelPricing);
      const res = await execFn({ modelPricing, prompt, index: i });
      const ff = Number(res?.firstFrameMs);
      const tot = Number(res?.totalMs);
      if (!Number.isFinite(ff) || ff < 0 || !Number.isFinite(tot) || tot < ff) {
        throw Error(`invalid_tts_runner_timings_${modelPricing.modelId}`);
      }
      firstFrames.push(ff);
      totals.push(tot);
      sumChars += est.chars;
      sumSpeechSec += est.estimatedSpeechSeconds;
      sumAudioTok += est.estimatedAudioTokens;
      sumUsd += Number.isFinite(res?.costUsd) ? Number(res.costUsd) : est.costUsd;
    }

    const ffStats = percentileStats(firstFrames);
    const totalStats = percentileStats(totals);
    const avgCost = sumUsd / prompts.length;

    rows.push(Object.freeze({
      modelId: modelPricing.modelId,
      transport: modelPricing.transport,
      billingUnit: modelPricing.billingUnit,
      deprecationStatus: modelPricing.deprecationStatus,
      shutdownDate: modelPricing.shutdownDate,
      promptCount: prompts.length,
      avgPromptChars: Math.round((sumChars / prompts.length) * 10) / 10,
      avgEstimatedSpeechSeconds: Math.round((sumSpeechSec / prompts.length) * 100) / 100,
      avgEstimatedAudioTokens: Math.round(sumAudioTok / prompts.length),
      firstFrameP50Ms: ffStats.p50,
      firstFrameP95Ms: ffStats.p95,
      totalP50Ms: totalStats.p50,
      totalP95Ms: totalStats.p95,
      estimatedUsdPerCall: Math.round(avgCost * 1_000_000) / 1_000_000,
      estimatedUsdPer30Prompts: Math.round(sumUsd * 1_000_000) / 1_000_000,
      estimatedUsdPer100Calls: Math.round(avgCost * 100 * 10_000) / 10_000,
      estimatedUsdPerMonth1kCalls: Math.round(avgCost * 1000 * 1_000) / 1_000
    }));
  }

  return Object.freeze({
    schemaVersion: 1,
    mode,
    measurementOrigin,
    isLiveMeasurement: mode === 'openai_live',
    microphoneConnected: false,
    autoSwitchApplied: false,
    recommendationPolicy: 'manual_decision_only',
    recommendedPrimaryModel: 'gpt-realtime-2.1-mini',
    recommendedRationale: 'Active non-deprecated WebSocket Realtime model (~$0.002/short hint); legacy tts-1 and gpt-4o-mini-tts face 2027-01-06 deprecation shutdown.',
    rows: Object.freeze(rows)
  });
}

export function formatTtsBenchmarkMarkdown(report) {
  const disclaimer = report.isLiveMeasurement
    ? 'Pomiar zewnętrznego runnera live (rzeczywisty first-frame z OpenAI API).'
    : 'Uwaga: tryb offline_simulation modeluje koszty z cennika oraz syntetyczne czasy first-frame; nie zastępuje pomiaru TTFA z żywym kluczem OpenAI API.';
  const lines = [
    `Tryb: \`${report.mode}\` (\`${report.measurementOrigin}\`) | mikrofon: \`${report.microphoneConnected}\` | decyzja: \`${report.recommendationPolicy}\``,
    `Rekomendacja strategiczna: \`${report.recommendedPrimaryModel}\` (${report.recommendedRationale})`,
    disclaimer,
    '',
    '| Model | Transport | Status / wycofanie | N pytań | First frame p50 / p95 (ms) | Total p50 / p95 (ms) | Koszt / 30 pytań (USD) | Koszt / 1000 wyw. (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const r of report.rows) {
    const dep = r.shutdownDate ? `wycofanie ${r.shutdownDate}` : 'aktywny';
    lines.push(`| ${r.modelId} | ${r.transport} | ${dep} | ${r.promptCount} | ${r.firstFrameP50Ms} / ${r.firstFrameP95Ms} | ${r.totalP50Ms} / ${r.totalP95Ms} | $${r.estimatedUsdPer30Prompts.toFixed(5)} | $${r.estimatedUsdPerMonth1kCalls.toFixed(3)} |`);
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfgPath = process.argv[2] || 'config/tts-benchmark-pricing-2026-12-20.json';
  const cfg = loadTtsPricingConfig(cfgPath);
  const report = await runTtsStreamingBenchmark({ pricingModels: cfg.models, mode: 'offline_simulation' });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatTtsBenchmarkMarkdown(report));
}
