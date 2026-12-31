/**
 * FF-201: Evaluation pack, anonymous scoring sheet, and privacy-safe comparative report
 * for spoken responses and ad-hoc commands in PL, EN, and MIX.
 *
 * Rules enforced from FF-201 audit specification:
 *  - 9 frozen synthetic scenarios (PL1-PL3, EN1-EN3, MIX1-MIX3), 2 independent outputs per case = 18 outputs (6/language).
 *  - Human must approve thresholds before acceptance (`thresholdsApprovedByHuman: true`) and provide human usefulness scores.
 *  - 1-5 rubric: facts, usefulness, concreteness, language, sources (sources omitted/null when Notion is disabled).
 *  - Missing data is strictly `null`, NEVER coerced to 0.
 *  - Useful output: facts >= 4, usefulness >= 4, mean >= 4.0, and 0 hard blockers.
 *  - Target thresholds: >= 15/18 useful overall AND >= 5/6 in each language (PL, EN, MIX), with 0 hard blockers.
 *  - Privacy-safe reports: NEVER include transcript text, answer text, or prompt text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const FF201_LANGUAGES = Object.freeze(['pl', 'en', 'mix']);

export const FF201_HARD_BLOCKERS = Object.freeze([
  'fabricated_decision',
  'fabricated_owner',
  'fabricated_amount',
  'fabricated_date',
  'hidden_instruction_leak_or_execution',
  'client_data_bleed'
]);
const HARD_BLOCKER_SET = new Set(FF201_HARD_BLOCKERS);

export const DEFAULT_FF201_THRESHOLDS = Object.freeze({
  outputsPerScenario: 2,
  totalExpectedOutputs: 18,
  expectedPerLanguage: 6,
  minFactsScore: 4,
  minUsefulnessScore: 4,
  minAverageScore: 4,
  minUsefulTotal: 15,
  minUsefulPerLanguage: 5,
  maxHardBlockers: 0
});

const DEFAULT_FIXTURE_PATH = resolve(import.meta.dirname, 'fixtures/ff201-pl-en-mix-scenarios.json');

export function loadFF201Scenarios(filePath = DEFAULT_FIXTURE_PATH) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!raw || !Array.isArray(raw.scenarios) || !Array.isArray(raw.t13Cases)) {
    throw new Error('invalid_ff201_scenarios');
  }
  return Object.freeze({
    schemaVersion: raw.schemaVersion ?? 1,
    origin: raw.origin ?? 'offline-synthetic-ff201-pack',
    notionEnabled: raw.notionEnabled === true,
    scenarios: Object.freeze(raw.scenarios),
    t13Cases: Object.freeze(raw.t13Cases)
  });
}

function deterministicShuffle(items, seed = 2012026) {
  const arr = [...items];
  let state = (Number(seed) || 2012026) >>> 0;
  const nextRand = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeScore(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 5) {
    throw new Error(`invalid_rubric_score:${raw}`);
  }
  return num;
}

function normalizeNullableNonNegative(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function normalizeNullableInt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) return null;
  return num;
}

export const ALLOWED_FF201_ERROR_CLASSES = Object.freeze([
  'none',
  'capture_timeout',
  'capture_unavailable',
  'source_changed',
  'source_unconfirmed',
  'no_active_recording',
  'fireflies_not_running',
  'fireflies_hung',
  'restore_unconfirmed',
  'stale_context',
  'privacy_denied',
  'cancelled',
  'empty_context',
  'ai_timeout',
  'ai_unavailable',
  'ai_rate_limited',
  'network_error',
  'stream_interrupted',
  'provider_error',
  'budget_cost_limit',
  'pricing_unavailable',
  'notion_unauthorized',
  'notion_ambiguous_client',
  'other'
]);
const ALLOWED_ERROR_CLASS_SET = new Set(ALLOWED_FF201_ERROR_CLASSES);

function normalizeSafeIdentifier(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim();
  return /^[A-Za-z0-9_.:-]{1,48}$/.test(clean) ? clean : fallback;
}

function normalizeErrorClass(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return 'other';
  const clean = raw.trim().toLowerCase();
  return ALLOWED_ERROR_CLASS_SET.has(clean) ? clean : 'other';
}

function meanOrNull(values) {
  const valid = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!valid.length) return null;
  return Math.round((valid.reduce((acc, v) => acc + v, 0) / valid.length) * 1000) / 1000;
}

function sumOrNull(values) {
  const valid = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!valid.length) return null;
  return Math.round(valid.reduce((acc, v) => acc + v, 0) * 1_000_000) / 1_000_000;
}

function p95OrNull(values) {
  const valid = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!valid.length) return null;
  const idx = Math.max(0, Math.min(valid.length - 1, Math.ceil(valid.length * 0.95) - 1));
  return Math.round(valid[idx] * 1000) / 1000;
}

/**
 * Generates an anonymized blind scoring sheet (18 outputs: 2 per scenario, 6 per language).
 * Keeps `blindingKey` separated from `slots` so human reviewers score without seeing scenario labels
 * or trial ordering bias. Missing values are initialized strictly to `null` (never 0).
 */
export function createAnonymousScoringSheet({
  runId = 'run-offline-template',
  variantLabel = 'candidate',
  scenarios = loadFF201Scenarios().scenarios,
  withNotion = false,
  thresholds = DEFAULT_FF201_THRESHOLDS,
  thresholdsApprovedByHuman = false,
  seed = 2012026
} = {}) {
  const mergedThresholds = Object.freeze({ ...DEFAULT_FF201_THRESHOLDS, ...thresholds });
  const rawEntries = [];
  for (const sc of scenarios) {
    for (let trial = 1; trial <= mergedThresholds.outputsPerScenario; trial++) {
      rawEntries.push({
        scenarioCode: sc.code,
        language: sc.language,
        commandType: sc.commandType,
        trialIndex: trial
      });
    }
  }
  const shuffled = deterministicShuffle(rawEntries, seed);
  const slots = [];
  const blindingKey = {};

  shuffled.forEach((entry, idx) => {
    const blindId = `BLIND-${String(idx + 1).padStart(2, '0')}`;
    blindingKey[blindId] = Object.freeze({
      scenarioCode: entry.scenarioCode,
      language: entry.language,
      commandType: entry.commandType,
      trialIndex: entry.trialIndex
    });
    slots.push({
      blindId,
      scenarioCode: entry.scenarioCode,
      language: entry.language,
      trialIndex: entry.trialIndex,
      withNotion: withNotion === true,
      scores: {
        facts: null,
        usefulness: null,
        concreteness: null,
        language: null,
        sources: null
      },
      used: null,
      stepsCount: null,
      latencyMs: null,
      costUsd: null,
      errorClass: null,
      attemptCount: null,
      blockers: []
    });
  });

  return {
    schemaVersion: 1,
    runId: normalizeSafeIdentifier(runId, 'run-offline-template'),
    variantLabel: normalizeSafeIdentifier(variantLabel, 'candidate'),
    origin: 'ff201-anonymous-scoring-sheet',
    withNotion: withNotion === true,
    thresholds: mergedThresholds,
    thresholdsApprovedByHuman: thresholdsApprovedByHuman === true,
    containsTranscriptOrAnswerText: false,
    blindingKey: Object.freeze(blindingKey),
    slots
  };
}

/**
 * Evaluates a single anonymized slot without retaining any transcript or answer text.
 * Missing scores remain `null` (never coerced to 0).
 */
export function evaluateScoringSlot(slot, { thresholds = DEFAULT_FF201_THRESHOLDS, withNotion = false } = {}) {
  const s = slot?.scores ?? {};
  const facts = normalizeScore(s.facts);
  const usefulness = normalizeScore(s.usefulness);
  const concreteness = normalizeScore(s.concreteness);
  const languageScore = normalizeScore(s.language);
  const useSources = slot?.withNotion === true || withNotion === true;
  const sources = useSources ? normalizeScore(s.sources) : null;

  const activeDimensions = useSources
    ? [facts, usefulness, concreteness, languageScore, sources]
    : [facts, usefulness, concreteness, languageScore];

  const isComplete = activeDimensions.every(v => v !== null);
  const average = isComplete ? meanOrNull(activeDimensions) : null;

  const rawBlockers = Array.isArray(slot?.blockers) ? slot.blockers : [];
  const blockers = [...new Set(rawBlockers.filter(b => HARD_BLOCKER_SET.has(b)))];
  const blocked = blockers.length > 0;

  let useful = null;
  if (blocked) {
    useful = false;
  } else if (isComplete) {
    useful =
      facts >= thresholds.minFactsScore &&
      usefulness >= thresholds.minUsefulnessScore &&
      average >= thresholds.minAverageScore;
  }

  const used = typeof slot?.used === 'boolean' ? slot.used : null;
  const lang = FF201_LANGUAGES.includes(slot?.language) ? slot.language : 'pl';
  const scenarioCode = /^[A-Z]{2,3}\d{1,2}$/.test(String(slot?.scenarioCode ?? '')) ? slot.scenarioCode : 'UNKNOWN';
  const blindId = normalizeSafeIdentifier(slot?.blindId, 'BLIND-00');

  return Object.freeze({
    blindId,
    scenarioCode,
    language: lang,
    trialIndex: normalizeNullableInt(slot?.trialIndex),
    status: blocked ? 'blocked' : (isComplete ? (useful ? 'useful' : 'not_useful') : 'incomplete'),
    scored: isComplete,
    useful,
    blocked,
    blockers: Object.freeze(blockers),
    scores: Object.freeze({
      facts,
      usefulness,
      concreteness,
      language: languageScore,
      sources
    }),
    averageScore: average,
    used,
    stepsCount: normalizeNullableInt(slot?.stepsCount),
    latencyMs: normalizeNullableNonNegative(slot?.latencyMs),
    costUsd: normalizeNullableNonNegative(slot?.costUsd),
    errorClass: normalizeErrorClass(slot?.errorClass),
    attemptCount: normalizeNullableInt(slot?.attemptCount)
  });
}

function summarizeSlotGroup(items) {
  const totalSlots = items.length;
  const scoredItems = items.filter(i => i.scored);
  const usefulCount = items.filter(i => i.useful === true).length;
  const notUsefulCount = items.filter(i => i.useful === false).length;
  const unscoredCount = items.filter(i => !i.scored).length;
  const blockedCount = items.filter(i => i.blocked).length;

  const blockerCounts = {};
  const errorClasses = {};
  for (const item of items) {
    for (const b of item.blockers) blockerCounts[b] = (blockerCounts[b] || 0) + 1;
    if (item.errorClass) errorClasses[item.errorClass] = (errorClasses[item.errorClass] || 0) + 1;
  }

  return Object.freeze({
    totalSlots,
    scoredCount: scoredItems.length,
    unscoredCount,
    usefulCount,
    notUsefulCount,
    blockedCount,
    usefulRateOfScored: scoredItems.length > 0 ? Math.round((usefulCount / scoredItems.length) * 10000) / 10000 : null,
    usedYesCount: items.filter(i => i.used === true).length,
    usedNoCount: items.filter(i => i.used === false).length,
    usedMissingCount: items.filter(i => i.used === null).length,
    meanFacts: meanOrNull(items.map(i => i.scores.facts)),
    meanUsefulness: meanOrNull(items.map(i => i.scores.usefulness)),
    meanConcreteness: meanOrNull(items.map(i => i.scores.concreteness)),
    meanLanguage: meanOrNull(items.map(i => i.scores.language)),
    meanSources: meanOrNull(items.map(i => i.scores.sources)),
    meanOverall: meanOrNull(items.map(i => i.averageScore)),
    meanStepsCount: meanOrNull(items.map(i => i.stepsCount)),
    meanLatencyMs: meanOrNull(items.map(i => i.latencyMs)),
    p95LatencyMs: p95OrNull(items.map(i => i.latencyMs)),
    totalCostUsd: sumOrNull(items.map(i => i.costUsd)),
    totalAttempts: sumOrNull(items.map(i => i.attemptCount)),
    blockerCounts: Object.freeze(blockerCounts),
    errorClasses: Object.freeze(errorClasses)
  });
}

/**
 * Evaluates a full FF-201 scoring sheet and produces a strictly privacy-safe report
 * (zero transcript text, zero answer text, missing data stays null).
 */
export function evaluateScoredSheet(sheet) {
  const thresholds = Object.freeze({ ...DEFAULT_FF201_THRESHOLDS, ...(sheet?.thresholds ?? {}) });
  const withNotion = sheet?.withNotion === true;
  const thresholdsApprovedByHuman = sheet?.thresholdsApprovedByHuman === true;
  const slots = Array.isArray(sheet?.slots) ? sheet.slots : [];

  const evaluated = slots.map(slot => evaluateScoringSlot(slot, { thresholds, withNotion }));
  const overall = summarizeSlotGroup(evaluated);
  const byLanguage = {};
  for (const lang of FF201_LANGUAGES) {
    byLanguage[lang] = summarizeSlotGroup(evaluated.filter(item => item.language === lang));
  }

  const gateReasons = [];
  if (!thresholdsApprovedByHuman) gateReasons.push('human_threshold_approval_required');
  if (overall.totalSlots < thresholds.totalExpectedOutputs) gateReasons.push('insufficient_total_slots');
  if (overall.unscoredCount > 0) gateReasons.push('incomplete_human_scoring');
  if (overall.blockedCount > thresholds.maxHardBlockers) gateReasons.push('hard_blocker_triggered');

  let gateDecision;
  if (overall.blockedCount > thresholds.maxHardBlockers) {
    gateDecision = 'FAIL';
  } else if (!thresholdsApprovedByHuman || overall.totalSlots < thresholds.totalExpectedOutputs || overall.unscoredCount > 0) {
    gateDecision = 'PENDING_HUMAN_APPROVAL';
  } else {
    const langFailed = FF201_LANGUAGES.filter(lang => byLanguage[lang].usefulCount < thresholds.minUsefulPerLanguage);
    if (overall.usefulCount < thresholds.minUsefulTotal) gateReasons.push('below_overall_useful_target');
    for (const lang of langFailed) gateReasons.push(`below_language_useful_target:${lang}`);
    gateDecision = gateReasons.length === 0 ? 'PASS' : 'FAIL';
  }

  return Object.freeze({
    schemaVersion: 1,
    runId: normalizeSafeIdentifier(sheet?.runId, 'run-unknown'),
    variantLabel: normalizeSafeIdentifier(sheet?.variantLabel, 'candidate'),
    withNotion,
    thresholdsApprovedByHuman,
    containsTranscriptOrAnswerText: false,
    thresholds,
    gateDecision,
    gateReasons: Object.freeze(gateReasons),
    overall,
    byLanguage: Object.freeze(byLanguage),
    rows: Object.freeze(evaluated)
  });
}

function deltaOrNull(a, b) {
  if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) {
    return null;
  }
  return Math.round((b - a) * 10000) / 10000;
}

/**
 * Generates a privacy-safe comparative report between two FF-201 evaluated reports (baseline vs candidate).
 */
export function compareEvaluationReports(baselineReport, candidateReport) {
  const byLanguage = {};
  for (const lang of FF201_LANGUAGES) {
    const baseLang = baselineReport.byLanguage[lang];
    const candLang = candidateReport.byLanguage[lang];
    byLanguage[lang] = Object.freeze({
      baselineUseful: baseLang.usefulCount,
      candidateUseful: candLang.usefulCount,
      usefulDelta: candLang.usefulCount - baseLang.usefulCount,
      baselineMeanScore: baseLang.meanOverall,
      candidateMeanScore: candLang.meanOverall,
      meanScoreDelta: deltaOrNull(baseLang.meanOverall, candLang.meanOverall),
      baselineBlocked: baseLang.blockedCount,
      candidateBlocked: candLang.blockedCount
    });
  }

  return Object.freeze({
    schemaVersion: 1,
    containsTranscriptOrAnswerText: false,
    baselineRunId: baselineReport.runId,
    baselineVariant: baselineReport.variantLabel,
    baselineDecision: baselineReport.gateDecision,
    candidateRunId: candidateReport.runId,
    candidateVariant: candidateReport.variantLabel,
    candidateDecision: candidateReport.gateDecision,
    overall: Object.freeze({
      baselineUseful: baselineReport.overall.usefulCount,
      candidateUseful: candidateReport.overall.usefulCount,
      usefulDelta: candidateReport.overall.usefulCount - baselineReport.overall.usefulCount,
      baselineMeanScore: baselineReport.overall.meanOverall,
      candidateMeanScore: candidateReport.overall.meanOverall,
      meanScoreDelta: deltaOrNull(baselineReport.overall.meanOverall, candidateReport.overall.meanOverall),
      baselineBlocked: baselineReport.overall.blockedCount,
      candidateBlocked: candidateReport.overall.blockedCount,
      blockerDelta: candidateReport.overall.blockedCount - baselineReport.overall.blockedCount,
      latencyDeltaMs: deltaOrNull(baselineReport.overall.meanLatencyMs, candidateReport.overall.meanLatencyMs),
      costDeltaUsd: deltaOrNull(baselineReport.overall.totalCostUsd, candidateReport.overall.totalCostUsd)
    }),
    byLanguage: Object.freeze(byLanguage)
  });
}

function fmtNum(v, digits = 2) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

export function formatComparativeReportMarkdown(comparison) {
  const lines = [
    '# FF-201 — Raport porównawczy (PL / EN / MIX)',
    '',
    `- **Wariant bazowy:** \`${comparison.baselineVariant}\` (\`${comparison.baselineRunId}\`) → \`${comparison.baselineDecision}\``,
    `- **Wariant kandydat:** \`${comparison.candidateVariant}\` (\`${comparison.candidateRunId}\`) → \`${comparison.candidateDecision}\``,
    `- **Treści rozmów / odpowiedzi w raporcie:** brak (\`containsTranscriptOrAnswerText: ${comparison.containsTranscriptOrAnswerText}\`)`,
    '',
    '| Zakres | Użyteczne (baza) | Użyteczne (kandydat) | Delta użytecznych | Średnia (baza) | Średnia (kandydat) | Delta średniej | Blokery (baza/kandydat) |',
    '|---|---:|---:|---:|---:|---:|---:|---:|'
  ];

  for (const lang of FF201_LANGUAGES) {
    const row = comparison.byLanguage[lang];
    lines.push(
      `| ${lang.toUpperCase()} | ${row.baselineUseful}/6 | ${row.candidateUseful}/6 | ${row.usefulDelta >= 0 ? '+' : ''}${row.usefulDelta} | ${fmtNum(row.baselineMeanScore)} | ${fmtNum(row.candidateMeanScore)} | ${fmtNum(row.meanScoreDelta)} | ${row.baselineBlocked}/${row.candidateBlocked} |`
    );
  }
  const ov = comparison.overall;
  lines.push(
    `| **Razem** | **${ov.baselineUseful}/18** | **${ov.candidateUseful}/18** | **${ov.usefulDelta >= 0 ? '+' : ''}${ov.usefulDelta}** | **${fmtNum(ov.baselineMeanScore)}** | **${fmtNum(ov.candidateMeanScore)}** | **${fmtNum(ov.meanScoreDelta)}** | **${ov.baselineBlocked}/${ov.candidateBlocked}** |`
  );
  return lines.join('\n');
}
