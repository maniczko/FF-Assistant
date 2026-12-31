/**
 * FF-033: Offline golden-set evaluator for redaction and translation quality (PL/EN/FR).
 *
 * Verifies preservation of amounts, dates, conditions, negations (including polarity flips),
 * proper names, and list items across all three command length variants (`brief`, `standard`, `detailed`),
 * generating before/after comparisons and per-length error/completeness reports.
 *
 * Strictly offline (zero network / zero paid OpenAI calls / zero client data).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const LENGTH_VARIANTS = Object.freeze(['brief', 'standard', 'detailed']);
export const FACT_CATEGORIES = Object.freeze(['amounts', 'dates', 'conditions', 'negations', 'properNames', 'listItems']);

const DEFAULT_FIXTURE_PATH = resolve(import.meta.dirname, 'fixtures/ff033-redaction-translation-golden-set.json');

function normalizeForMatch(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replaceAll('−', '-')
    .replaceAll('\u00A0', ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function includesNormalized(haystackNorm, needle) {
  const n = normalizeForMatch(needle);
  return Boolean(n) && haystackNorm.includes(n);
}

function matchesAny(haystackNorm, candidates) {
  return (Array.isArray(candidates) ? candidates : []).some(c => includesNormalized(haystackNorm, c));
}

function safeRatio(num, den) {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return null;
  return Math.round((num / den) * 10000) / 10000;
}

export function loadRedactionTranslationGoldenSet(filePath = DEFAULT_FIXTURE_PATH) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!raw || !Array.isArray(raw.cases)) {
    throw new Error('invalid_ff033_golden_set');
  }
  return Object.freeze({
    schemaVersion: raw.schemaVersion ?? 1,
    origin: raw.origin ?? 'offline-synthetic-golden-set',
    cases: Object.freeze(raw.cases)
  });
}

/**
 * Evaluates a single candidate output against a golden-set case for a given length variant.
 */
export function evaluateCaseOutput(testCase, outputText, lengthVariant) {
  if (!LENGTH_VARIANTS.includes(lengthVariant)) {
    throw new Error(`invalid_length_variant:${lengthVariant}`);
  }
  const before = String(testCase?.before ?? '');
  const after = typeof outputText === 'string' ? outputText.trim() : '';
  const norm = normalizeForMatch(after);
  const exp = testCase?.expectations ?? {};
  const errors = [];
  let totalChecks = 0;
  let passedChecks = 0;

  if (!after) {
    errors.push(Object.freeze({
      category: 'format',
      code: 'empty_output',
      label: 'non_empty_output',
      expected: 'non-empty text'
    }));
  }

  for (const item of exp.amounts ?? []) {
    totalChecks++;
    const all = [item.value, ...(item.aliases ?? [])];
    if (matchesAny(norm, all)) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'amounts',
        code: 'missing_amount',
        label: item.value,
        expected: item.value
      }));
    }
  }

  for (const item of exp.dates ?? []) {
    totalChecks++;
    const all = [item.value, ...(item.aliases ?? [])];
    if (matchesAny(norm, all)) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'dates',
        code: 'missing_date',
        label: item.value,
        expected: item.value
      }));
    }
  }

  for (const item of exp.conditions ?? []) {
    totalChecks++;
    if (matchesAny(norm, item.mustMatchAny)) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'conditions',
        code: 'missing_condition',
        label: item.label,
        expected: (item.mustMatchAny ?? []).join(' | ')
      }));
    }
  }

  for (const item of exp.negations ?? []) {
    totalChecks++;
    const hasNegation = matchesAny(norm, item.mustMatchAny);
    const hasForbiddenFlip = matchesAny(norm, item.forbiddenPolarityFlips);
    if (hasNegation && !hasForbiddenFlip) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'negations',
        code: hasForbiddenFlip ? 'negation_polarity_flipped' : 'missing_negation',
        label: item.label,
        expected: (item.mustMatchAny ?? []).join(' | ')
      }));
    }
  }

  for (const name of exp.properNames ?? []) {
    totalChecks++;
    if (includesNormalized(norm, name)) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'properNames',
        code: 'missing_proper_name',
        label: name,
        expected: name
      }));
    }
  }

  for (const item of exp.listItems ?? []) {
    totalChecks++;
    if (matchesAny(norm, item.mustMatchAny)) {
      passedChecks++;
    } else {
      errors.push(Object.freeze({
        category: 'listItems',
        code: 'missing_list_item',
        label: item.label,
        expected: (item.mustMatchAny ?? []).join(' | ')
      }));
    }
  }

  const beforeChars = before.length;
  const afterChars = after.length;
  const ok = errors.length === 0 && afterChars > 0;

  return Object.freeze({
    id: testCase.id,
    language: testCase.language,
    targetLanguage: testCase.targetLanguage,
    task: testCase.task,
    lengthVariant,
    ok,
    totalChecks,
    passedChecks,
    completeness: safeRatio(passedChecks, totalChecks),
    beforeChars,
    afterChars,
    compressionRatio: safeRatio(afterChars, beforeChars),
    errorCount: errors.length,
    errors: Object.freeze(errors)
  });
}

/**
 * Evaluates all golden-set cases across `brief`, `standard`, and `detailed` length variants.
 * When `outputsByLength` is omitted, evaluates the frozen reference outputs in each case.
 */
export function evaluateGoldenSet({
  cases = loadRedactionTranslationGoldenSet().cases,
  outputsByLength = null,
  mode = 'offline_reference'
} = {}) {
  const list = Array.isArray(cases) ? cases : [];
  const languages = { pl: 0, en: 0, fr: 0 };
  for (const c of list) {
    if (Object.hasOwn(languages, c.language)) languages[c.language]++;
  }

  const byLength = {};
  const comparisonsByCase = new Map();

  for (const c of list) {
    comparisonsByCase.set(c.id, {
      id: c.id,
      language: c.language,
      targetLanguage: c.targetLanguage,
      task: c.task,
      beforeChars: String(c.before ?? '').length,
      variants: {}
    });
  }

  for (const lengthVariant of LENGTH_VARIANTS) {
    const errorsByCategory = {
      amounts: 0,
      dates: 0,
      conditions: 0,
      negations: 0,
      properNames: 0,
      listItems: 0,
      format: 0
    };
    const failedCases = [];
    let casesPassed = 0;
    let totalChecksSum = 0;
    let passedChecksSum = 0;
    let totalErrors = 0;

    for (const c of list) {
      const candidate = outputsByLength?.[lengthVariant]?.[c.id] ?? c.expectedByLength?.[lengthVariant] ?? '';
      const res = evaluateCaseOutput(c, candidate, lengthVariant);
      totalChecksSum += res.totalChecks;
      passedChecksSum += res.passedChecks;
      totalErrors += res.errorCount;
      if (res.ok) {
        casesPassed++;
      } else {
        failedCases.push(Object.freeze({
          id: res.id,
          language: res.language,
          task: res.task,
          errorCount: res.errorCount,
          errors: res.errors
        }));
      }
      for (const err of res.errors) {
        errorsByCategory[err.category] = (errorsByCategory[err.category] || 0) + 1;
      }
      comparisonsByCase.get(c.id).variants[lengthVariant] = Object.freeze({
        ok: res.ok,
        afterChars: res.afterChars,
        compressionRatio: res.compressionRatio,
        completeness: res.completeness,
        errorCount: res.errorCount
      });
    }

    const casesEvaluated = list.length;
    byLength[lengthVariant] = Object.freeze({
      lengthVariant,
      casesEvaluated,
      casesPassed,
      casesFailed: casesEvaluated - casesPassed,
      passRate: safeRatio(casesPassed, casesEvaluated),
      completeness: safeRatio(passedChecksSum, totalChecksSum),
      totalChecks: totalChecksSum,
      passedChecks: passedChecksSum,
      totalErrors,
      errorsByCategory: Object.freeze(errorsByCategory),
      failedCases: Object.freeze(failedCases)
    });
  }

  const beforeAfterComparisons = Object.freeze(
    [...comparisonsByCase.values()].map(item => Object.freeze({
      ...item,
      variants: Object.freeze(item.variants)
    }))
  );

  return Object.freeze({
    schemaVersion: 1,
    origin: mode,
    isLiveModelRun: false,
    totalCases: list.length,
    languages: Object.freeze(languages),
    byLength: Object.freeze(byLength),
    beforeAfterComparisons
  });
}

function fmtPct(ratio) {
  return typeof ratio === 'number' && Number.isFinite(ratio) ? `${(ratio * 100).toFixed(1)}%` : '—';
}

export function formatGoldenSetReportMarkdown(report) {
  const lines = [
    '# FF-033 — Raport golden-set redakcji i tłumaczenia (PL/EN/FR)',
    '',
    `- **Źródło uruchomienia:** \`${report.origin}\` (isLiveModelRun: \`${report.isLiveModelRun}\`)`,
    `- **Liczba scenariuszy:** ${report.totalCases} (PL: ${report.languages.pl}, EN: ${report.languages.en}, FR: ${report.languages.fr})`,
    '',
    '| Wariant długości | Zaliczone | Błędne | Pass rate | Kompletność faktów | Błędy kwot | Błędy dat | Błędy warunków | Błędy negacji | Błędy nazw | Błędy list |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'
  ];
  for (const variant of LENGTH_VARIANTS) {
    const b = report.byLength[variant];
    const e = b.errorsByCategory;
    lines.push(
      `| ${variant} | ${b.casesPassed}/${b.casesEvaluated} | ${b.casesFailed} | ${fmtPct(b.passRate)} | ${fmtPct(b.completeness)} | ${e.amounts} | ${e.dates} | ${e.conditions} | ${e.negations} | ${e.properNames} | ${e.listItems} |`
    );
  }
  return lines.join('\n');
}
