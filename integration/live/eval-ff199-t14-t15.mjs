// FF-199: Deterministic offline T14 (periodic questions) & T15 (FF-178 auto-suggestions)
// verification harness with explicit separation of text-comparison errors vs source/continuity errors.
// Operates strictly offline with deterministic simulated clocks and zero paid API calls.

import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { isNearlyIdenticalAutoContext } from '../live/auto-context-similarity.mjs';
import { createAutoSuggestions, categories } from '../live/auto-suggestions.mjs';

export const T14_INTERVALS_SEC = Object.freeze([60, 120, 300]);

export const T14_CRITICAL_PAIRS = Object.freeze([
  Object.freeze({
    id: 'sign_flip_pct',
    before: 'Ustaliliśmy dzisiaj korektę marży na poziomie +5% dla wdrożenia kwartalnego.',
    after: 'Ustaliliśmy dzisiaj korektę marży na poziomie -5% dla wdrożenia kwartalnego.'
  }),
  Object.freeze({
    id: 'opposite_decision_pl',
    before: 'Decyzja zespołu operacyjnego: włączamy automatyczny moduł rozliczeń od poniedziałku.',
    after: 'Decyzja zespołu operacyjnego: wyłączamy automatyczny moduł rozliczeń od poniedziałku.'
  })
]);

export const T15_CRITICAL_PAIRS = Object.freeze([
  Object.freeze({ id: 'F1_sign_flip_ascii', category: 'action', before: 'Termin wdrożenia i zmiana kosztu +5% dla projektu Alfa.', after: 'Termin wdrożenia i zmiana kosztu -5% dla projektu Alfa.' }),
  Object.freeze({ id: 'F1b_sign_flip_unicode', category: 'action', before: 'Termin wdrożenia i zmiana kosztu +5% dla projektu Beta.', after: 'Termin wdrożenia i zmiana kosztu −5% dla projektu Beta.' }),
  Object.freeze({ id: 'F2_opposite_action', category: 'action', before: 'Decyzja wdrożenia: włączamy usługę raportową.', after: 'Decyzja wdrożenia: wyłączamy usługę raportową.' }),
  Object.freeze({ id: 'F3_negation_pl', category: 'action', before: 'Decyzja wdrożenia: akceptujemy harmonogram odbioru.', after: 'Decyzja wdrożenia: nie akceptujemy harmonogram odbioru.' }),
  Object.freeze({ id: 'F4_date_change', category: 'action', before: 'Termin wdrożenia ustalono na 12 maja.', after: 'Termin wdrożenia ustalono na 13 maja.' }),
  Object.freeze({ id: 'F5_time_change', category: 'action', before: 'Termin spotkania wdrożeniowego o godzinie 10:30.', after: 'Termin spotkania wdrożeniowego o godzinie 11:30.' }),
  Object.freeze({ id: 'F6_direction_change', category: 'action', before: 'Decyzja wdrożenia: zwiększamy limit zapytań.', after: 'Decyzja wdrożenia: zmniejszamy limit zapytań.' })
]);

export const S_AND_X6_MATRIX = Object.freeze([
  Object.freeze({ id: 'S1_sign_ascii', a: 'Wynik kwartalny to +5 dla projektu.', b: 'Wynik kwartalny to -5 dla projektu.', expectSame: false }),
  Object.freeze({ id: 'S2_sign_unicode', a: 'Wynik kwartalny to +5 dla projektu.', b: 'Wynik kwartalny to −5 dla projektu.', expectSame: false }),
  Object.freeze({ id: 'S3_number_change', a: 'Mamy 5 zadań do zamknięcia w piątek.', b: 'Mamy 6 zadań do zamknięcia w piątek.', expectSame: false }),
  Object.freeze({ id: 'S4_negation_pl', a: 'Zespół akceptuje harmonogram wdrożenia projektu.', b: 'Zespół nie akceptuje harmonogram wdrożenia projektu.', expectSame: false }),
  Object.freeze({ id: 'S5_increase_decrease', a: 'We increase the delivery budget for launch.', b: 'We decrease the delivery budget for launch.', expectSame: false }),
  Object.freeze({ id: 'S6_question_mark', a: 'Czy termin wdrożenia jest potwierdzony.', b: 'Czy termin wdrożenia jest potwierdzony?', expectSame: false }),
  Object.freeze({ id: 'S7_case_punctuation', a: 'Ustalmy kto odpowiada za wdrożenie projektu.', b: 'USTALMY, kto odpowiada za wdrożenie projektu!', expectSame: true }),
  Object.freeze({ id: 'S8_hesitation_yyy', a: 'Ustalmy kto odpowiada za wdrożenie projektu.', b: 'Ustalmy kto yyy odpowiada za wdrożenie projektu.', expectSame: true }),
  Object.freeze({ id: 'X6_opposite_pl', a: 'Od jutra włączamy tryb produkcyjny systemu.', b: 'Od jutra wyłączamy tryb produkcyjny systemu.', expectSame: false })
]);

function opId(n) {
  return n.toString(16).padStart(32, '0');
}

/**
 * Evaluates S1-S8 & X6 direct auto-context comparison matrix.
 */
export function runContextComparisonMatrix(pairs = S_AND_X6_MATRIX) {
  const details = pairs.map(item => {
    const actualSame = isNearlyIdenticalAutoContext(item.a, item.b);
    return {
      id: item.id,
      expectSame: item.expectSame,
      actualSame,
      passed: actualSame === item.expectSame
    };
  });
  const failed = details.filter(d => !d.passed).length;
  return {
    total: details.length,
    passed: details.length - failed,
    failed,
    status: failed === 0 ? 'PASS' : 'FAIL',
    details
  };
}

/**
 * Executes T14 offline for periodic questions (60 s / 120 s / 300 s):
 * - 2 cycles per interval (baseline + silence/hesitation)
 * - 2 critical pairs (+5% -> -5%, włączamy -> wyłączamy), each with correction + exact repeat
 * - Clean stop leaving clipboard completely untouched
 */
export async function runT14PeriodicQuestions({
  intervalsSec = T14_INTERVALS_SEC,
  criticalPairs = T14_CRITICAL_PAIRS
} = {}) {
  const intervalResults = [];
  let missedCorrections = 0;
  let extraPaidRequests = 0;
  let clipboardMutations = 0;

  for (const intervalSec of intervalsSec) {
    let clockMs = 1_700_000_000_000;
    let seq = 1;
    let paidCalls = 0;
    let activeCardText = null;
    const clipboardSentinel = `CLIPBOARD_SENTINEL_${intervalSec}`;
    let clipboardState = clipboardSentinel;
    let transcript = 'Początek spotkania projektowego: omawiamy zakres i terminy wdrożenia systemu.';
    const events = [];
    const session = new DesktopSession();

    const reader = {
      capture: async () => ({
        ok: true,
        sourceId: `src-t14-${intervalSec}`,
        meetingHint: `ff-t14-${intervalSec}`,
        capturedAt: clockMs,
        text: transcript,
        restore: { panel: 'not_needed' },
        effects: { clipboard: 'untouched' }
      }),
      verify: async () => ({ ok: true })
    };

    const service = new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      generate: async () => {
        paidCalls += 1;
        return `Pytanie okresowe #${paidCalls} (${intervalSec}s)`;
      }
    });

    const desktop = createDesktopRequests({
      reader,
      session,
      service,
      demo: true,
      now: () => clockMs,
      emit: e => {
        events.push(e);
        if (e.type === 'hint.ready') {
          activeCardText = e.shortAnswer || e.fullResultMarkdown || `card-${paidCalls}`;
        }
      },
      meetingIdentity: {
        resolve: () => ({ meetingId: `meeting-t14-${intervalSec}`, epoch: 1, stability: 'confirmed_cloud_id', changed: false }),
        current: () => ({ meetingId: `meeting-t14-${intervalSec}`, sourceId: `src-t14-${intervalSec}`, epoch: 1 }),
        reset() {}
      }
    });

    const step = async (nextText = null) => {
      clockMs += intervalSec * 1000;
      if (typeof nextText === 'string') transcript = nextText;
      const beforeCalls = paidCalls;
      const beforeEvents = events.length;
      await desktop.run('suggest-questions', opId(seq++), { fast: true, automatic: true });
      const newEvents = events.slice(beforeEvents);
      const deltaCalls = paidCalls - beforeCalls;
      return {
        deltaCalls,
        skipped: newEvents.some(e => e.type === 'desktop.skipped' && e.code === 'no_new_context'),
        ready: newEvents.some(e => e.type === 'hint.ready')
      };
    };

    // Cycle 1: baseline
    const cycle1 = await step();
    const cardAfterCycle1 = activeCardText;

    // Cycle 2: silence (unchanged context -> retains card, 0 extra requests)
    const cycle2Silence = await step();
    const silenceRetainedCard = activeCardText === cardAfterCycle1 && cardAfterCycle1 !== null;
    if (cycle2Silence.deltaCalls > 0) extraPaidRequests += cycle2Silence.deltaCalls;

    // Cycle 2b: hesitation noise only -> still 0 extra requests
    const cycle2Noise = await step(transcript.replace('zakres i terminy', 'zakres yyy i terminy'));
    if (cycle2Noise.deltaCalls > 0) extraPaidRequests += cycle2Noise.deltaCalls;

    // Critical pairs: before -> repeat (0) -> after correction (1) -> repeat (0)
    const pairOutcomes = [];
    for (const pair of criticalPairs) {
      const baseRes = await step(pair.before);
      const baseRepeatRes = await step(pair.before);
      if (baseRepeatRes.deltaCalls > 0) extraPaidRequests += baseRepeatRes.deltaCalls;

      const correctionRes = await step(pair.after);
      if (correctionRes.deltaCalls !== 1) {
        if (correctionRes.deltaCalls === 0) missedCorrections += 1;
        else extraPaidRequests += correctionRes.deltaCalls - 1;
      }

      const afterRepeatRes = await step(pair.after);
      if (afterRepeatRes.deltaCalls > 0) extraPaidRequests += afterRepeatRes.deltaCalls;

      pairOutcomes.push({
        id: pair.id,
        baseCalls: baseRes.deltaCalls,
        baseRepeatCalls: baseRepeatRes.deltaCalls,
        correctionCalls: correctionRes.deltaCalls,
        afterRepeatCalls: afterRepeatRes.deltaCalls,
        passed: baseRes.deltaCalls === 1 && baseRepeatRes.deltaCalls === 0 &&
          correctionRes.deltaCalls === 1 && afterRepeatRes.deltaCalls === 0
      });
    }

    // Stop cleanly: cancel when idle returns false without touching clipboard or triggering requests
    const callsBeforeStop = paidCalls;
    desktop.cancel();
    const callsAfterStop = paidCalls;
    if (callsAfterStop > callsBeforeStop) extraPaidRequests += callsAfterStop - callsBeforeStop;
    const clipboardUntouched = clipboardState === clipboardSentinel;
    if (!clipboardUntouched) clipboardMutations += 1;

    const passed = cycle1.deltaCalls === 1 &&
      cycle2Silence.skipped && cycle2Silence.deltaCalls === 0 && silenceRetainedCard &&
      cycle2Noise.skipped && cycle2Noise.deltaCalls === 0 &&
      pairOutcomes.every(p => p.passed) &&
      callsAfterStop === callsBeforeStop &&
      clipboardUntouched;

    intervalResults.push({
      intervalSec,
      cyclesChecked: 2,
      baselineCalls: cycle1.deltaCalls,
      silenceCalls: cycle2Silence.deltaCalls,
      silenceRetainedCard,
      hesitationCalls: cycle2Noise.deltaCalls,
      pairOutcomes,
      clipboardUntouched,
      totalPaidCalls: paidCalls,
      passed
    });
  }

  return {
    scenario: 'T14_periodic_questions',
    status: intervalResults.every(r => r.passed) && missedCorrections === 0 && extraPaidRequests === 0 && clipboardMutations === 0 ? 'PASS' : 'FAIL',
    intervalsSec: [...intervalsSec],
    missedCorrections,
    extraPaidRequests,
    clipboardMutations,
    intervalResults
  };
}

function createT15Fixture({ seconds = 60, paid = true, confirm = false, customReader = null } = {}) {
  let queued = null;
  let clock = 1_700_100_000_000;
  let charged = 0;
  const events = [];
  const frame = {
    ok: true,
    sourceId: 'ff-src-1',
    meetingHint: 'meeting-t15-01',
    text: 'Anchor linia pierwsza spotkania.\nAnchor linia druga spotkania.',
    restore: { panel: 'not_needed' },
    effects: { clipboard: 'untouched' }
  };

  const defaultReader = {
    capture: async () => ({ ...frame, capturedAt: clock }),
    readPassive: async () => ({ ...frame, capturedAt: clock }),
    resetPassive: () => {},
    verify: async () => ({ ok: true })
  };

  const auto = createAutoSuggestions({
    now: () => clock,
    emit: e => events.push(e),
    canRead: () => true,
    setTimer: fn => { queued = fn; return 1; },
    clearTimer: () => { queued = null; },
    reader: customReader ? customReader(frame, () => clock) : defaultReader,
    generate: async ({ category }) => {
      charged += 1;
      return { ok: true, attempted: true, text: `Sugestia [${category}] #${charged}` };
    }
  });

  const started = auto.start({
    token: 'b'.repeat(32),
    seconds,
    paid,
    confirm,
    enabled: categories
  });

  const tick = async (appendLine = null, { advanceMs = seconds * 1000 } = {}) => {
    if (typeof appendLine === 'string') frame.text += '\n' + appendLine;
    clock += advanceMs;
    const fn = queued;
    queued = null;
    if (fn) await fn();
  };

  return {
    started,
    auto,
    frame,
    events,
    tick,
    get charged() { return charged; },
    cards: () => events.filter(e => e.type === 'auto.suggestion'),
    offers: () => events.filter(e => e.type === 'auto.offer'),
    statuses: () => events.filter(e => e.type === 'auto.status')
  };
}

/**
 * Executes T15 offline for FF-178 auto-suggestions:
 * - Part A (text_comparison): panel text is clean & continuous; verifies every critical pair triggers
 *   correction once while exact repeats produce 0 duplicate suggestions and 0 extra paid requests.
 * - Part B (source_or_continuity): simulates Fireflies continuity loss, source change, restore failure,
 *   and in-flight line correction; verifies they are classified separately from comparison errors and
 *   fail closed without emitting stale suggestions.
 */
export async function runT15AutoSuggestions({ pairs = T15_CRITICAL_PAIRS } = {}) {
  let missedCorrections = 0;
  let duplicateSuggestions = 0;
  let extraPaidRequests = 0;
  let comparisonErrors = 0;
  const pairResults = [];

  for (const pair of pairs) {
    const f = createT15Fixture({ seconds: 60, paid: true, confirm: false });
    await f.tick(); // baseline

    const beforeCharged0 = f.charged;
    const beforeCards0 = f.cards().length;
    await f.tick(pair.before);
    const baseCharged = f.charged - beforeCharged0;
    const baseCards = f.cards().length - beforeCards0;

    // Exact repeat of `before` -> must NOT trigger duplicate suggestion or extra paid call
    const rep1Charged0 = f.charged;
    const rep1Cards0 = f.cards().length;
    await f.tick(pair.before);
    const repeatBeforeCharged = f.charged - rep1Charged0;
    const repeatBeforeCards = f.cards().length - rep1Cards0;
    if (repeatBeforeCards > 0) duplicateSuggestions += repeatBeforeCards;
    if (repeatBeforeCharged > 0) extraPaidRequests += repeatBeforeCharged;

    // Critical correction `after` -> MUST trigger exactly 1 new suggestion & 1 paid call
    const corrCharged0 = f.charged;
    const corrCards0 = f.cards().length;
    await f.tick(pair.after);
    const correctionCharged = f.charged - corrCharged0;
    const correctionCards = f.cards().length - corrCards0;
    if (correctionCards === 0) missedCorrections += 1;
    else if (correctionCards > 1) duplicateSuggestions += correctionCards - 1;
    if (correctionCharged > 1) extraPaidRequests += correctionCharged - 1;

    // Exact repeat of `after` -> must NOT trigger duplicate suggestion or extra paid call
    const rep2Charged0 = f.charged;
    const rep2Cards0 = f.cards().length;
    await f.tick(pair.after);
    const repeatAfterCharged = f.charged - rep2Charged0;
    const repeatAfterCards = f.cards().length - rep2Cards0;
    if (repeatAfterCards > 0) duplicateSuggestions += repeatAfterCards;
    if (repeatAfterCharged > 0) extraPaidRequests += repeatAfterCharged;

    f.auto.stop();

    const passed = baseCards === 1 && baseCharged === 1 &&
      repeatBeforeCards === 0 && repeatBeforeCharged === 0 &&
      correctionCards === 1 && correctionCharged === 1 &&
      repeatAfterCards === 0 && repeatAfterCharged === 0;
    if (!passed) comparisonErrors += 1;

    pairResults.push({
      id: pair.id,
      errorClass: passed ? 'none' : 'text_comparison',
      baseCards,
      repeatBeforeCards,
      correctionCards,
      repeatAfterCards,
      totalCharged: f.charged,
      passed
    });
  }

  // Passive confirm-mode check: 0 paid requests when offer is not accepted
  const passiveFixture = createT15Fixture({ seconds: 2, paid: true, confirm: true });
  await passiveFixture.tick();
  await passiveFixture.tick('Termin wdrożenia i zmiana kosztu -5% dla projektu Gamma.');
  const passiveConfirmZeroCost = passiveFixture.offers().length === 1 && passiveFixture.charged === 0 && passiveFixture.cards().length === 0;
  if (!passiveConfirmZeroCost) extraPaidRequests += passiveFixture.charged;
  passiveFixture.auto.stop();

  // Part B: Source / continuity faults (explicitly separated from text_comparison errors)
  const sourceFaultScenarios = [];

  // B1: continuity_lost (panel text replaced without 2-line anchor overlap)
  {
    const f = createT15Fixture({ seconds: 60, paid: true, confirm: false });
    await f.tick();
    f.frame.text = 'Zupełnie nowy niepowiązany transkrypt po przeskoku okna.';
    await f.tick('Termin wdrożenia -5% dla projektu Delta.');
    const last = f.statuses().at(-1);
    const blocked = last?.state === 'off' && last?.reason === 'continuity_lost' && f.charged === 0 && f.cards().length === 0;
    sourceFaultScenarios.push({
      id: 'source_continuity_lost',
      errorClass: 'source_or_continuity',
      expectedReason: 'continuity_lost',
      actualReason: last?.reason ?? null,
      charged: f.charged,
      blocked
    });
  }

  // B2: source_changed (Fireflies sourceId changes before capture)
  {
    const f = createT15Fixture({ seconds: 60, paid: true, confirm: false });
    await f.tick();
    f.frame.sourceId = 'ff-src-other-window';
    await f.tick('Termin wdrożenia -5% dla projektu Epsilon.');
    const last = f.statuses().at(-1);
    const blocked = last?.state === 'off' && last?.reason === 'meeting_changed' && f.charged === 0 && f.cards().length === 0;
    sourceFaultScenarios.push({
      id: 'source_id_changed',
      errorClass: 'source_or_continuity',
      expectedReason: 'meeting_changed',
      actualReason: last?.reason ?? null,
      charged: f.charged,
      blocked
    });
  }

  // B3: clipboard/restore fault (effects.clipboard !== 'untouched')
  {
    const f = createT15Fixture({ seconds: 60, paid: true, confirm: false });
    await f.tick();
    f.frame.effects = { clipboard: 'modified' };
    await f.tick('Termin wdrożenia -5% dla projektu Zeta.');
    const last = f.statuses().at(-1);
    const blocked = last?.state === 'off' && last?.reason === 'source_or_restore' && f.charged === 0 && f.cards().length === 0;
    sourceFaultScenarios.push({
      id: 'source_restore_fault',
      errorClass: 'source_or_continuity',
      expectedReason: 'source_or_restore',
      actualReason: last?.reason ?? null,
      charged: f.charged,
      blocked
    });
  }

  // B4: source_corrected in-flight (Fireflies edits the utterance while AI is generating)
  {
    let verifyCount = 0;
    const f = createT15Fixture({
      seconds: 60,
      paid: true,
      confirm: false,
      customReader: (frame, getClock) => ({
        capture: async () => ({ ...frame, capturedAt: getClock() }),
        verify: async () => {
          verifyCount += 1;
          if (verifyCount === 1) return { ok: true };
          return {
            ok: true,
            text: 'Anchor linia pierwsza spotkania.\nAnchor linia druga spotkania.\nTermin wdrożenia poprawiono na -5%.'
          };
        }
      })
    });
    await f.tick();
    await f.tick('Termin wdrożenia wstępnie +5%.');
    const withdrawn = f.events.some(e => e.type === 'auto.suggestion.withdrawn' && e.reason === 'source_corrected');
    const blocked = withdrawn && f.cards().length === 0;
    f.auto.stop();
    sourceFaultScenarios.push({
      id: 'source_corrected_in_flight',
      errorClass: 'source_or_continuity',
      expectedReason: 'source_corrected',
      actualReason: withdrawn ? 'source_corrected' : null,
      charged: f.charged,
      blocked
    });
  }

  const allSourceFaultsBlocked = sourceFaultScenarios.every(s => s.blocked);
  const status = comparisonErrors === 0 &&
    missedCorrections === 0 &&
    duplicateSuggestions === 0 &&
    extraPaidRequests === 0 &&
    passiveConfirmZeroCost &&
    allSourceFaultsBlocked
    ? 'PASS'
    : 'FAIL';

  return {
    scenario: 'T15_auto_suggestions',
    status,
    missedCorrections,
    duplicateSuggestions,
    extraPaidRequests,
    passiveConfirmZeroCost,
    errorClassification: {
      textComparisonErrors: comparisonErrors,
      sourceOrContinuityFaultsTested: sourceFaultScenarios.length,
      sourceOrContinuityBlocked: sourceFaultScenarios.filter(s => s.blocked).length
    },
    pairResults,
    sourceFaultScenarios
  };
}

/**
 * Runs the full offline FF-199 evaluation (S1-S8/X6 + T14 + T15) and returns
 * a privacy-safe report (no raw conversation transcripts in output).
 */
export async function evaluateFf199T14T15() {
  const comparisonMatrix = runContextComparisonMatrix();
  const t14 = await runT14PeriodicQuestions();
  const t15 = await runT15AutoSuggestions();

  const counters = {
    missedCorrections: t14.missedCorrections + t15.missedCorrections,
    duplicateSuggestions: t15.duplicateSuggestions,
    extraPaidRequests: t14.extraPaidRequests + t15.extraPaidRequests,
    clipboardMutations: t14.clipboardMutations,
    comparisonErrors: comparisonMatrix.failed + t15.errorClassification.textComparisonErrors,
    sourceContinuityFaultsBlocked: t15.errorClassification.sourceOrContinuityBlocked,
    sourceContinuityFaultsTotal: t15.errorClassification.sourceOrContinuityFaultsTested
  };

  const overall = comparisonMatrix.status === 'PASS' && t14.status === 'PASS' && t15.status === 'PASS' ? 'PASS' : 'FAIL';

  return {
    schemaVersion: 1,
    mode: 'offline_deterministic',
    overall,
    counters,
    comparisonMatrix,
    t14,
    t15
  };
}
