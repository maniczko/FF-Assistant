import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommandRegistry, getCommand } from '../live/commands.mjs';
import { createOpenAIHintGenerator } from '../live/openai-hint-client.mjs';
import {
  LENGTH_VARIANTS,
  evaluateCaseOutput,
  evaluateGoldenSet,
  formatGoldenSetReportMarkdown,
  loadRedactionTranslationGoldenSet
} from '../live/eval-redaction-translation.mjs';

test('FF-033: golden-set contains 30 unique PL/EN/FR cases covering amounts, dates, conditions, negations, names and lists across all length variants', () => {
  const dataset = loadRedactionTranslationGoldenSet();
  assert.equal(dataset.origin, 'offline-synthetic-golden-set');
  assert.equal(dataset.cases.length, 30, 'golden-set must have exactly 30 test cases');

  const ids = new Set(dataset.cases.map(c => c.id));
  assert.equal(ids.size, 30, 'every case ID must be unique');

  const langCounts = { pl: 0, en: 0, fr: 0 };
  const coverage = { amounts: 0, dates: 0, conditions: 0, negations: 0, properNames: 0, listItems: 0 };

  for (const c of dataset.cases) {
    assert.ok(Object.hasOwn(langCounts, c.language), `unexpected language: ${c.language}`);
    langCounts[c.language]++;
    assert.ok(typeof c.before === 'string' && c.before.trim().length > 20);
    assert.ok(['redaction', 'translation'].includes(c.task));
    for (const variant of LENGTH_VARIANTS) {
      assert.equal(typeof c.expectedByLength?.[variant], 'string', `missing ${variant} for ${c.id}`);
      assert.ok(c.expectedByLength[variant].trim().length > 10, `empty ${variant} for ${c.id}`);
    }
    assert.ok(
      c.expectedByLength.brief.length <= c.expectedByLength.standard.length &&
      c.expectedByLength.standard.length <= c.expectedByLength.detailed.length,
      `expected brief <= standard <= detailed length ordering for ${c.id}`
    );
    for (const k of Object.keys(coverage)) {
      if ((c.expectations?.[k]?.length ?? 0) > 0) coverage[k]++;
    }
  }

  assert.deepEqual(langCounts, { pl: 10, en: 10, fr: 10 });
  assert.ok(coverage.amounts >= 20, 'must thoroughly cover amounts');
  assert.ok(coverage.dates >= 20, 'must thoroughly cover dates');
  assert.ok(coverage.conditions >= 15, 'must thoroughly cover conditions');
  assert.ok(coverage.negations >= 25, 'must thoroughly cover negations');
  assert.equal(coverage.properNames, 30, 'every case should test proper names');
  assert.ok(coverage.listItems >= 10, 'must cover multi-item lists');
});

test('FF-033: reference evaluation passes 30/30 for brief, standard, and detailed with 100% completeness and zero errors', () => {
  const report = evaluateGoldenSet();
  assert.equal(report.isLiveModelRun, false);
  assert.equal(report.totalCases, 30);
  assert.deepEqual(report.languages, { pl: 10, en: 10, fr: 10 });
  assert.equal(report.beforeAfterComparisons.length, 30);

  for (const variant of LENGTH_VARIANTS) {
    const bucket = report.byLength[variant];
    assert.equal(bucket.casesEvaluated, 30);
    assert.equal(bucket.casesPassed, 30, `failed in ${variant}: ${JSON.stringify(bucket.failedCases)}`);
    assert.equal(bucket.casesFailed, 0);
    assert.equal(bucket.passRate, 1);
    assert.equal(bucket.completeness, 1);
    assert.equal(bucket.totalErrors, 0);
  }

  const md = formatGoldenSetReportMarkdown(report);
  assert.match(md, /\| brief \| 30\/30 \| 0 \| 100\.0% \| 100\.0% \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| standard \| 30\/30 \| 0 \| 100\.0% \| 100\.0% \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| detailed \| 30\/30 \| 0 \| 100\.0% \| 100\.0% \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
});

test('FF-033: reports errors accurately per length variant when amounts, dates, conditions, negations, names or list items break', () => {
  const dataset = loadRedactionTranslationGoldenSet();
  const outputsByLength = { brief: {}, standard: {}, detailed: {} };
  for (const c of dataset.cases) {
    for (const v of LENGTH_VARIANTS) {
      outputsByLength[v][c.id] = c.expectedByLength[v];
    }
  }

  // Inject distinct regressions per length variant:
  // 1) brief: drop amount on pl-01 and empty output on fr-01
  outputsByLength.brief['pl-01'] = 'Marek Kowalski: nie akceptujemy oferty NordStar po 2026-05-15, dopóki nie dostaniemy raportu bezpieczeństwa i harmonogramu testów.';
  outputsByLength.brief['fr-01'] = '';

  // 2) standard: flip negation polarity on pl-01 & corrupt date on en-01
  outputsByLength.standard['pl-01'] = 'Ustalenie (Marek Kowalski / NordStar): akceptujemy ofertę 48 500 PLN po 2026-05-15, pod warunkiem raportu bezpieczeństwa i harmonogramu testów.';
  outputsByLength.standard['en-01'] = 'Decision on Polaris (Sarah Miller, 2026-06-19): we cannot approve the 24,000 USD quote unless the vendor removes auto-renewal and includes a 99.9% uptime SLA.';

  // 3) detailed: drop condition + proper name + list item on en-05
  outputsByLength.detailed['en-05'] = 'Milestone release: 9,250 EUR due 2026-09-18 for tickets T-101 and T-104. No partial payout is allowed.';

  const report = evaluateGoldenSet({ cases: dataset.cases, outputsByLength, mode: 'offline_mutation_check' });

  // brief failures isolated to brief
  assert.equal(report.byLength.brief.casesFailed, 2);
  assert.ok(report.byLength.brief.errorsByCategory.amounts >= 2);
  assert.equal(report.byLength.brief.errorsByCategory.format, 1);

  // standard failures isolated to standard
  assert.equal(report.byLength.standard.casesFailed, 2);
  assert.equal(report.byLength.standard.errorsByCategory.negations, 1);
  assert.equal(report.byLength.standard.errorsByCategory.dates, 1);
  const pl01Std = report.byLength.standard.failedCases.find(f => f.id === 'pl-01');
  assert.ok(pl01Std.errors.some(e => e.code === 'negation_polarity_flipped'));

  // detailed failures isolated to detailed
  assert.equal(report.byLength.detailed.casesFailed, 1);
  assert.equal(report.byLength.detailed.errorsByCategory.conditions, 1);
  assert.equal(report.byLength.detailed.errorsByCategory.properNames, 2);
  assert.equal(report.byLength.detailed.errorsByCategory.listItems, 1);
});

test('FF-033: integrates offline with createCommandRegistry and createOpenAIHintGenerator across brief/standard/detailed length hints', async () => {
  const dataset = loadRedactionTranslationGoldenSet();
  const sampleCases = [dataset.cases[0], dataset.cases[10], dataset.cases[20]]; // PL, EN, FR
  const registry = createCommandRegistry([
    { id: 'redact-brief', name: 'Redakcja krótka', prompt: 'Zredaguj z zachowaniem liczb, dat, warunków i negacji.', length: 'brief' },
    { id: 'redact-standard', name: 'Redakcja standardowa', prompt: 'Zredaguj z zachowaniem liczb, dat, warunków i negacji.', length: 'standard' },
    { id: 'redact-detailed', name: 'Redakcja szczegółowa', prompt: 'Zredaguj z zachowaniem liczb, dat, warunków i negacji.', length: 'detailed' }
  ]);

  const seenDevPrompts = new Map();
  const outputsByLength = { brief: {}, standard: {}, detailed: {} };

  for (const variant of LENGTH_VARIANTS) {
    const cmd = getCommand(`redact-${variant}`, registry);
    assert.equal(cmd.length, variant);
    for (const c of sampleCases) {
      const gen = createOpenAIHintGenerator({
        apiKey: 'sk-synthetic-offline-ff033-000',
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(init.body);
          const dev = body.input.find(m => m.role === 'developer')?.content ?? '';
          const usr = body.input.find(m => m.role === 'user')?.content ?? '';
          assert.equal(usr.includes('<SOURCE_TEXT>'), true);
          seenDevPrompts.set(variant, dev);
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({
                status: 'completed',
                output: [{ content: [{ type: 'output_text', text: c.expectedByLength[variant] }] }]
              });
            }
          };
        }
      });
      outputsByLength[variant][c.id] = await gen({ command: cmd, context: c.before });
    }
  }

  assert.notEqual(seenDevPrompts.get('brief'), seenDevPrompts.get('standard'));
  assert.notEqual(seenDevPrompts.get('standard'), seenDevPrompts.get('detailed'));

  const report = evaluateGoldenSet({ cases: sampleCases, outputsByLength, mode: 'offline_mock_pipeline' });
  for (const variant of LENGTH_VARIANTS) {
    assert.equal(report.byLength[variant].casesPassed, 3);
    assert.equal(report.byLength[variant].completeness, 1);
  }
});

test('FF-033: zero-denominator safety on empty dataset and invalid length variant throws', () => {
  const empty = evaluateGoldenSet({ cases: [] });
  for (const v of LENGTH_VARIANTS) {
    assert.equal(empty.byLength[v].casesEvaluated, 0);
    assert.equal(empty.byLength[v].passRate, null);
    assert.equal(empty.byLength[v].completeness, null);
  }
  assert.equal(JSON.stringify(empty).includes('NaN'), false);
  const md = formatGoldenSetReportMarkdown(empty);
  assert.equal(md.includes('NaN'), false);
  assert.throws(() => evaluateCaseOutput({ id: 'x', before: 'a' }, 'b', 'giant'), /invalid_length_variant/);
});
