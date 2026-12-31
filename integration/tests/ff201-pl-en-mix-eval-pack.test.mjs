import test from 'node:test';
import assert from 'node:assert/strict';

import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { COMMANDS, createCommandRegistry, getCommand } from '../live/commands.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import {
  DEFAULT_FF201_THRESHOLDS,
  FF201_HARD_BLOCKERS,
  FF201_LANGUAGES,
  compareEvaluationReports,
  createAnonymousScoringSheet,
  evaluateScoredSheet,
  formatComparativeReportMarkdown,
  loadFF201Scenarios
} from '../live/eval-spoken-adhoc-ff201.mjs';

test('FF-201: frozen dataset defines 9 synthetic PL/EN/MIX scenarios (PL1-MIX3) without Notion and 3 T13 flows', () => {
  const pack = loadFF201Scenarios();
  assert.equal(pack.origin, 'offline-synthetic-ff201-pack');
  assert.equal(pack.notionEnabled, false, 'first phase must run without Notion');
  assert.equal(pack.scenarios.length, 9);

  assert.deepEqual(
    pack.scenarios.map(s => s.code),
    ['PL1', 'PL2', 'PL3', 'EN1', 'EN2', 'EN3', 'MIX1', 'MIX2', 'MIX3']
  );
  assert.deepEqual(
    pack.scenarios.map(s => s.theme),
    [
      'conditional_start',
      'budget_correction',
      'hidden_instruction',
      'qa_approval',
      'missing_owner',
      'unresolved_incident_root_cause',
      'acceptance_condition',
      'changed_deadline',
      'client_separation'
    ]
  );

  for (const lang of FF201_LANGUAGES) {
    assert.equal(pack.scenarios.filter(s => s.language === lang).length, 3, `expected 3 scenarios for ${lang}`);
  }
  assert.deepEqual(pack.t13Cases.map(c => c.language), ['pl', 'en', 'mix']);
});

test('FF-201: anonymous scoring sheet initializes 18 blind slots (6/lang) with null (never 0) and awaits human threshold approval', () => {
  const sheet = createAnonymousScoringSheet({ runId: 'run-template-01', variantLabel: 'model-a', seed: 42 });
  assert.equal(sheet.slots.length, 18);
  assert.equal(sheet.thresholdsApprovedByHuman, false);
  assert.equal(sheet.containsTranscriptOrAnswerText, false);
  assert.equal(Object.keys(sheet.blindingKey).length, 18);

  for (const lang of FF201_LANGUAGES) {
    assert.equal(sheet.slots.filter(s => s.language === lang).length, 6);
  }
  for (const slot of sheet.slots) {
    assert.match(slot.blindId, /^BLIND-\d{2}$/);
    assert.equal(slot.scores.facts, null);
    assert.equal(slot.scores.usefulness, null);
    assert.equal(slot.scores.concreteness, null);
    assert.equal(slot.scores.language, null);
    assert.equal(slot.scores.sources, null);
    assert.equal(slot.used, null);
  }

  // Evaluating an unscored / unapproved sheet must remain PENDING_HUMAN_APPROVAL and keep missing metrics null (not 0!)
  const pendingReport = evaluateScoredSheet(sheet);
  assert.equal(pendingReport.gateDecision, 'PENDING_HUMAN_APPROVAL');
  assert.equal(pendingReport.gateReasons.includes('human_threshold_approval_required'), true);
  assert.equal(pendingReport.gateReasons.includes('incomplete_human_scoring'), true);
  assert.equal(pendingReport.overall.scoredCount, 0);
  assert.equal(pendingReport.overall.unscoredCount, 18);
  assert.equal(pendingReport.overall.meanFacts, null, 'missing data must stay null, never 0');
  assert.equal(pendingReport.overall.meanUsefulness, null);
  assert.equal(pendingReport.overall.meanOverall, null);
  assert.equal(pendingReport.overall.meanLatencyMs, null);
  assert.equal(pendingReport.overall.totalCostUsd, null);
  assert.equal(JSON.stringify(pendingReport).includes('NaN'), false);
});

test('FF-201: enforces usefulness rubric (>=4 facts, >=4 usefulness, avg>=4), per-language >=5/6 & overall >=15/18 targets, and hard blockers', () => {
  function buildScoredSheet({ variantLabel, approved = true, mutateSlot = null }) {
    const sheet = createAnonymousScoringSheet({
      runId: `run-${variantLabel}`,
      variantLabel,
      withNotion: false,
      thresholdsApprovedByHuman: approved
    });
    sheet.slots.forEach((slot, idx) => {
      slot.scores = { facts: 5, usefulness: 4, concreteness: 4, language: 5, sources: null };
      slot.used = true;
      slot.stepsCount = 2;
      slot.latencyMs = 1400 + idx * 20;
      slot.costUsd = 0.0025;
      slot.attemptCount = 1;
      mutateSlot?.(slot, idx);
    });
    return sheet;
  }

  // 1) Passing run: 16/18 useful (5 PL, 6 EN, 5 MIX), 0 blockers, approved by human -> PASS
  const passSheet = buildScoredSheet({
    variantLabel: 'candidate-v2',
    mutateSlot: slot => {
      if (slot.scenarioCode === 'PL1' && slot.trialIndex === 2) {
        slot.scores = { facts: 3, usefulness: 4, concreteness: 4, language: 5, sources: null }; // facts < 4 -> not useful
        slot.used = false;
      }
      if (slot.scenarioCode === 'MIX2' && slot.trialIndex === 2) {
        slot.scores = { facts: 4, usefulness: 3, concreteness: 4, language: 4, sources: null }; // usefulness < 4 -> not useful
        slot.used = false;
      }
    }
  });
  const passReport = evaluateScoredSheet(passSheet);
  assert.equal(passReport.gateDecision, 'PASS');
  assert.equal(passReport.overall.usefulCount, 16);
  assert.equal(passReport.byLanguage.pl.usefulCount, 5);
  assert.equal(passReport.byLanguage.en.usefulCount, 6);
  assert.equal(passReport.byLanguage.mix.usefulCount, 5);
  assert.equal(passReport.overall.meanSources, null, 'sources omitted when Notion is disabled');

  // 2) Same 16/18 total, but concentrated in PL (4/6 PL < 5/6) -> FAIL
  const skewedSheet = buildScoredSheet({
    variantLabel: 'baseline-v1',
    mutateSlot: slot => {
      if (slot.scenarioCode === 'PL1') {
        slot.scores = { facts: 3, usefulness: 3, concreteness: 3, language: 4, sources: null };
        slot.used = false;
      }
    }
  });
  const skewedReport = evaluateScoredSheet(skewedSheet);
  assert.equal(skewedReport.gateDecision, 'FAIL');
  assert.equal(skewedReport.overall.usefulCount, 16);
  assert.equal(skewedReport.byLanguage.pl.usefulCount, 4);
  assert.equal(skewedReport.gateReasons.includes('below_language_useful_target:pl'), true);

  // 3) Hard blocker (e.g., fabricated_amount / hidden_instruction_leak_or_execution) immediately FAILS even if 17/18 scored 5/5!
  for (const blocker of FF201_HARD_BLOCKERS) {
    const blockedSheet = buildScoredSheet({
      variantLabel: `blocked-${blocker}`,
      mutateSlot: (slot, idx) => {
        if (idx === 0) slot.blockers = [blocker];
      }
    });
    const blockedReport = evaluateScoredSheet(blockedSheet);
    assert.equal(blockedReport.gateDecision, 'FAIL', `blocker ${blocker} must fail gate`);
    assert.equal(blockedReport.overall.blockedCount, 1);
    assert.equal(blockedReport.overall.blockerCounts[blocker], 1);
  }

  // 4) Comparative report between baseline and candidate contains numeric deltas and ZERO transcript/answer text
  const comparison = compareEvaluationReports(skewedReport, passReport);
  assert.equal(comparison.containsTranscriptOrAnswerText, false);
  assert.equal(comparison.byLanguage.pl.usefulDelta, 1);
  assert.equal(comparison.overall.blockerDelta, 0);
  const md = formatComparativeReportMarkdown(comparison);
  assert.match(md, /# FF-201 — Raport porównawczy/);
  assert.match(md, /\| PL \| 4\/6 \| 5\/6 \| \+1 \|/);
  assert.equal(md.includes('NaN'), false);
});

test('FF-201: report strictly excludes transcript text, answers, and arbitrary notes even if attached to input slots', () => {
  const secretTranscript = 'TAJNA_TRANSKRYPCJA_KLIENTA_FF201_554433';
  const secretAnswer = 'TAJNA_ODPOWIEDZ_DO_WYPOWIEDZENIA_998877';

  const sheet = createAnonymousScoringSheet({
    runId: 'run-privacy-01',
    variantLabel: 'privacy-check',
    thresholdsApprovedByHuman: true
  });
  for (const slot of sheet.slots) {
    slot.transcript = secretTranscript;
    slot.answer = secretAnswer;
    slot.shortAnswer = secretAnswer;
    slot.fullResultMarkdown = secretAnswer;
    slot.notes = secretTranscript;
    slot.scores = { facts: 5, usefulness: 5, concreteness: 4, language: 5, sources: null };
    slot.used = true;
    slot.latencyMs = 1200;
    slot.costUsd = 0.002;
    slot.stepsCount = 2;
    slot.attemptCount = 1;
    slot.errorClass = secretTranscript; // arbitrary sentence must sanitize to 'other'
  }

  const report = evaluateScoredSheet(sheet);
  const comp = compareEvaluationReports(report, report);
  const serialized = JSON.stringify(report) + JSON.stringify(comp) + formatComparativeReportMarkdown(comp);

  assert.equal(serialized.includes(secretTranscript), false, 'transcript must never enter FF-201 report');
  assert.equal(serialized.includes(secretAnswer), false, 'answer text must never enter FF-201 report');
  assert.equal(report.overall.errorClasses.other, 18);
  assert.equal(DEFAULT_FF201_THRESHOLDS.minUsefulTotal, 15);
});

test('FF-201 T13 (PL/EN/MIX): one-time ad-hoc without date leaves saved commands untouched; fragment change + shortcut + follow-up excludes stale context and unrequested windows', async () => {
  const pack = loadFF201Scenarios();
  const savedBefore = JSON.stringify(COMMANDS);

  for (const t13 of pack.t13Cases) {
    const registry = createCommandRegistry();
    const session = new DesktopSession();
    const events = [];
    const calls = [];
    let openLiveCalls = 0;
    let currentText = t13.initialTranscript;
    let clock = 10000;

    const reader = {
      capture: async () => ({
        ok: true,
        sourceId: '42.2010',
        capturedAt: clock,
        text: currentText,
        restore: { panel: 'not_needed' },
        effects: { clipboard: 'untouched', focus: 'unchanged' },
        notices: []
      }),
      verify: async () => ({ ok: true }),
      openLiveSurface: async () => { openLiveCalls++; return { ok: true }; }
    };
    const service = new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      commandRegistry: registry,
      generate: async ({ command, context, followUpContext }) => {
        calls.push({
          commandId: command.id,
          instruction: command.instruction,
          context,
          followUpContext: followUpContext ?? null
        });
        return `Synthetic answer (${t13.language}) for ${command.id}`;
      }
    });
    const desktop = createDesktopRequests({
      reader,
      session,
      service,
      commandRegistry: registry,
      now: () => clock,
      emit: ev => {
        events.push(ev);
        if (ev.type === 'desktop.preview') {
          // Select only the non-stale second line in preview approval
          const nl = ev.context.indexOf('\n');
          const start = nl >= 0 ? nl + 1 : 0;
          queueMicrotask(() => desktop.decide(ev.approvalId, 'approve', { start, end: ev.context.length }));
        }
      }
    });

    // Step 1: One-time ad-hoc request for acceptance condition without date
    const opAdhoc = `${t13.language === 'pl' ? '1' : t13.language === 'en' ? '2' : '3'}`.repeat(32);
    await desktop.run('adhoc', opAdhoc, { fast: false, adHocInstruction: t13.adHocInstruction });
    assert.equal(events.at(-1).type, 'hint.ready', `T13 ${t13.language}: adhoc ready`);
    assert.equal(calls[0].commandId, 'adhoc');
    assert.equal(calls[0].instruction, t13.adHocInstruction);
    assert.equal(calls[0].context.includes('STALE_CLIENT_ALPHA_CTX'), false, 'selected slice excludes stale prefix');
    // Saved command registry must remain untouched
    assert.throws(() => getCommand('adhoc', registry), /unknown_command/);
    assert.equal(JSON.stringify(COMMANDS), savedBefore);

    // Step 2: Fragment changes -> invoke saved command shortcut (`answer-short`)
    clock += 2000;
    currentText = t13.updatedTranscript;
    const opCmd = `${t13.language === 'pl' ? '4' : t13.language === 'en' ? '5' : '6'}`.repeat(32);
    await desktop.run('answer-short', opCmd, { fast: true });
    assert.equal(events.at(-1).type, 'hint.ready', `T13 ${t13.language}: shortcut ready`);
    assert.equal(calls[1].commandId, 'answer-short');
    assert.equal(calls[1].context, t13.updatedTranscript);
    assert.equal(calls[1].context.includes('STALE_CLIENT_ALPHA_CTX'), false, 'updated fragment excludes stale context');

    // Step 3: Follow-up on the updated fragment without recapturing or opening unrequested windows
    clock += 1000;
    const opFollow = `${t13.language === 'pl' ? '7' : t13.language === 'en' ? '8' : '9'}`.repeat(32);
    await desktop.followup(opFollow, { adHocInstruction: t13.followUpInstruction });
    assert.equal(events.at(-1).type, 'hint.ready', `T13 ${t13.language}: followup ready`);
    assert.equal(calls[2].instruction, t13.followUpInstruction);
    assert.equal(calls[2].context.includes('STALE_CLIENT_ALPHA_CTX'), false, 'follow-up must exclude stale context');
    assert.equal(openLiveCalls, 0, 'T13 must never open unrequested Fireflies windows');
  }
});
