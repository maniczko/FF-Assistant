import test from 'node:test';
import assert from 'node:assert/strict';

import { allCategories, createAutoSuggestions } from '../live/auto-suggestions.mjs';
import {
  ALLOWED_SUGGESTION_CATEGORIES,
  createSuggestionQualityTracker,
  formatSuggestionQualitySummary,
  summarizeSuggestionQuality
} from '../live/suggestion-quality-summary.mjs';

test('FF-309: existing auto-suggestions counter blocks double voting and non-ratable states', async () => {
  let clock = 10000;
  let queued = null;
  const events = [];
  const frame = {
    ok: true,
    sourceId: 'src-309',
    meetingHint: 'meeting-309-abc',
    text: 'Początek spotkania.',
    restore: { panel: 'not_needed' },
    effects: { clipboard: 'untouched' }
  };
  const auto = createAutoSuggestions({
    now: () => clock,
    emit: e => events.push(e),
    canRead: () => true,
    setTimer: fn => { queued = fn; return 1; },
    clearTimer: () => { queued = null; },
    reader: {
      capture: async () => ({ ...frame, capturedAt: clock }),
      verify: async () => ({ ok: true })
    },
    generate: async () => ({ ok: true, text: 'Syntetyczna podpowiedź' })
  });
  const tick = async line => {
    if (line) frame.text += '\n' + line;
    clock += 60000;
    const fn = queued;
    queued = null;
    await fn?.();
  };

  assert.equal(auto.rate('helpful'), false, 'cannot rate before start');
  assert.equal(auto.start({ token: 'a'.repeat(32), seconds: 60, paid: false }), true);
  await tick();
  assert.equal(auto.rate('helpful'), false, 'cannot rate before first suggestion');

  await tick('Ryzyko opóźnienia integracji.');
  assert.equal(auto.rate('invalid'), false, 'invalid rating rejected');
  assert.equal(auto.rate('helpful'), true, 'first vote accepted');
  assert.equal(auto.rate('helpful'), false, 'second identical vote blocked');
  assert.equal(auto.rate('unhelpful'), false, 'second opposite vote blocked');
  assert.deepEqual(auto.ratings(), { helpful: 1, unhelpful: 0 });

  await tick('Termin wdrożenia to 15 maja.');
  assert.equal(auto.rate('unhelpful'), true, 'new suggestion allows one vote');
  assert.equal(auto.rate('helpful'), false, 'second vote on second suggestion blocked');
  assert.deepEqual(auto.ratings(), { helpful: 1, unhelpful: 1 });
  auto.stop('done');
});

test('FF-309: aggregates counts and shares of helpful, unhelpful/rejected and unrated per category and overall', () => {
  const report = summarizeSuggestionQuality([
    { id: 's1', category: 'risk', rating: 'helpful' },
    { id: 's2', category: 'risk', rating: 'helpful' },
    { id: 's3', category: 'risk', rating: 'unhelpful' },
    { id: 's4', category: 'risk', rating: null },
    { id: 's5', category: 'action', rating: 'rejected' },
    { id: 's6', category: 'action', rating: null },
    { id: 's7', category: 'question', rating: null },
    { id: 's8', category: 'question', rating: null }
  ]);

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.containsConversationText, false);
  assert.equal(report.duplicateVotesBlocked, 0);
  assert.equal(report.invalidRecordsIgnored, 0);

  // risk: shown=4, rated=3 (2 helpful, 1 unhelpful), unrated=1
  const risk = report.byCategory.risk;
  assert.equal(risk.shown, 4);
  assert.equal(risk.rated, 3);
  assert.equal(risk.helpful, 2);
  assert.equal(risk.unhelpful, 1);
  assert.equal(risk.rejected, 1);
  assert.equal(risk.unrated, 1);
  assert.equal(risk.helpfulShareOfShown, 0.5);
  assert.equal(risk.unhelpfulShareOfShown, 0.25);
  assert.equal(risk.unratedShareOfShown, 0.25);
  assert.equal(risk.helpfulShareOfRated, 0.6667);
  assert.equal(risk.unhelpfulShareOfRated, 0.3333);
  assert.equal(risk.helpfulPctOfRated, 66.7);
  assert.equal(risk.unhelpfulPctOfRated, 33.3);
  assert.equal(risk.unratedPctOfShown, 25);

  // action: shown=2, rated=1 (0 helpful, 1 unhelpful), unrated=1
  const action = report.byCategory.action;
  assert.equal(action.shown, 2);
  assert.equal(action.rated, 1);
  assert.equal(action.helpful, 0);
  assert.equal(action.unhelpful, 1);
  assert.equal(action.unrated, 1);
  assert.equal(action.helpfulShareOfRated, 0);
  assert.equal(action.unhelpfulShareOfRated, 1);
  assert.equal(action.unratedShareOfShown, 0.5);

  // question: shown=2, rated=0, unrated=2 -> rated shares MUST be null (zero denominator)
  const question = report.byCategory.question;
  assert.equal(question.shown, 2);
  assert.equal(question.rated, 0);
  assert.equal(question.unrated, 2);
  assert.equal(question.helpfulShareOfShown, 0);
  assert.equal(question.unhelpfulShareOfShown, 0);
  assert.equal(question.unratedShareOfShown, 1);
  assert.equal(question.helpfulShareOfRated, null);
  assert.equal(question.unhelpfulShareOfRated, null);
  assert.equal(question.helpfulPctOfRated, null);
  assert.equal(question.unhelpfulPctOfRated, null);

  // overall: shown=8, rated=4 (2 helpful, 2 unhelpful), unrated=4
  assert.equal(report.overall.shown, 8);
  assert.equal(report.overall.rated, 4);
  assert.equal(report.overall.helpful, 2);
  assert.equal(report.overall.unhelpful, 2);
  assert.equal(report.overall.unrated, 4);
  assert.equal(report.overall.helpfulShareOfRated, 0.5);
  assert.equal(report.overall.unhelpfulShareOfRated, 0.5);
  assert.equal(report.overall.unratedShareOfShown, 0.5);
});

test('FF-309: handles zero denominators safely (empty dataset, zero-rated categories, includeEmptyCategories)', () => {
  const empty = summarizeSuggestionQuality([]);
  assert.equal(empty.overall.shown, 0);
  assert.equal(empty.overall.rated, 0);
  assert.equal(empty.overall.helpful, 0);
  assert.equal(empty.overall.unhelpful, 0);
  assert.equal(empty.overall.unrated, 0);
  assert.equal(empty.overall.helpfulShareOfShown, null);
  assert.equal(empty.overall.unhelpfulShareOfShown, null);
  assert.equal(empty.overall.unratedShareOfShown, null);
  assert.equal(empty.overall.helpfulShareOfRated, null);
  assert.equal(empty.overall.unhelpfulShareOfRated, null);
  assert.equal(empty.overall.helpfulPctOfRated, null);
  assert.equal(empty.overall.unhelpfulPctOfRated, null);
  assert.equal(JSON.stringify(empty).includes('NaN'), false);

  const emptyTable = formatSuggestionQualitySummary(empty);
  assert.equal(emptyTable.includes('NaN'), false);
  assert.equal(emptyTable.includes('Infinity'), false);
  assert.match(emptyTable, /\*\*Razem\*\* \| \*\*0\*\* \| \*\*0\*\* \| \*\*0\*\* \| \*\*0\*\* \| \*\*0\*\* \| \*\*—\*\* \| \*\*—\*\* \| \*\*—\*\*/);

  const withAll = summarizeSuggestionQuality([], { includeEmptyCategories: true });
  assert.deepEqual(
    withAll.categories.map(c => c.category),
    ALLOWED_SUGGESTION_CATEGORIES
  );
  assert.deepEqual(ALLOWED_SUGGESTION_CATEGORIES, [...allCategories]);
  for (const row of withAll.categories) {
    assert.equal(row.shown, 0);
    assert.equal(row.helpfulShareOfShown, null);
    assert.equal(row.helpfulShareOfRated, null);
    assert.equal(row.unratedShareOfShown, null);
  }
});

test('FF-309: blocks double voting in both stateless aggregator and stateful tracker wired to auto-suggestions', async () => {
  // Stateless deduplication by suggestion id
  const deduped = summarizeSuggestionQuality([
    { id: 'sug-1', category: 'conflict', rating: null },
    { id: 'sug-1', category: 'conflict', rating: 'helpful' },
    { id: 'sug-1', category: 'conflict', rating: 'helpful' },
    { id: 'sug-1', category: 'conflict', rating: 'unhelpful' }
  ]);
  assert.equal(deduped.overall.shown, 1);
  assert.equal(deduped.overall.rated, 1);
  assert.equal(deduped.overall.helpful, 1);
  assert.equal(deduped.overall.unhelpful, 0);
  assert.equal(deduped.overall.unrated, 0);
  assert.equal(deduped.duplicateVotesBlocked, 2);

  // Stateful tracker wired to real createAutoSuggestions events
  const tracker = createSuggestionQualityTracker();
  let clock = 10000;
  let queued = null;
  const frame = {
    ok: true,
    sourceId: 'src-live-309',
    meetingHint: 'meeting-live-309',
    text: 'Start.',
    restore: { panel: 'not_needed' },
    effects: { clipboard: 'untouched' }
  };
  const auto = createAutoSuggestions({
    now: () => clock,
    emit: ev => tracker.observeAutoEvent(ev),
    canRead: () => true,
    setTimer: fn => { queued = fn; return 1; },
    clearTimer: () => { queued = null; },
    reader: {
      capture: async () => ({ ...frame, capturedAt: clock }),
      verify: async () => ({ ok: true })
    },
    generate: async () => ({ ok: true, text: 'TAJNA_ROZMOWA_KLIENTA_999' })
  });
  const tick = async line => {
    if (line) frame.text += '\n' + line;
    clock += 60000;
    const fn = queued;
    queued = null;
    await fn?.();
  };

  auto.start({ token: 'b'.repeat(32), seconds: 60, paid: false });
  await tick();

  // 1st suggestion: risk -> rated helpful once, second vote blocked
  await tick('Ryzyko opóźnienia wdrożenia modułu płatności.');
  assert.equal(auto.rate('helpful'), true);
  assert.equal(tracker.rateLatest('helpful').ok, true);
  assert.equal(auto.rate('unhelpful'), false);
  assert.deepEqual(tracker.rateLatest('unhelpful'), { ok: false, code: 'already_rated' });

  // 2nd suggestion: action -> left unrated (superseded by 3rd)
  await tick('Termin wdrożenia to 20 maja.');

  // 3rd suggestion: conflict -> rated unhelpful once, duplicate blocked
  await tick('Wcześniej ustalono inny termin odbioru.');
  assert.equal(auto.rate('unhelpful'), true);
  assert.equal(tracker.rateLatest('unhelpful').ok, true);
  assert.deepEqual(tracker.rateLatest('unhelpful'), { ok: false, code: 'already_rated' });

  auto.stop('done');
  assert.equal(auto.ratings().helpful, 1);
  assert.equal(auto.ratings().unhelpful, 1);

  const summary = tracker.summarize();
  assert.equal(summary.overall.shown, 3);
  assert.equal(summary.overall.rated, 2);
  assert.equal(summary.overall.helpful, 1);
  assert.equal(summary.overall.unhelpful, 1);
  assert.equal(summary.overall.unrated, 1);
  assert.equal(summary.duplicateVotesBlocked, 2);
  assert.equal(summary.byCategory.risk.helpful, 1);
  assert.equal(summary.byCategory.action.unrated, 1);
  assert.equal(summary.byCategory.action.helpfulShareOfRated, null);
  assert.equal(summary.byCategory.conflict.unhelpful, 1);

  // Tracker explicit ID double-vote & reset behavior
  const r1 = tracker.recordSuggestion({ id: 'manual-1', category: 'language' });
  assert.equal(r1.ok, true);
  assert.deepEqual(tracker.recordSuggestion({ id: 'manual-1', category: 'language' }), { ok: false, code: 'duplicate_suggestion_id' });
  assert.equal(tracker.rateSuggestion('manual-1', 'helpful').ok, true);
  assert.deepEqual(tracker.rateSuggestion('manual-1', 'unhelpful'), { ok: false, code: 'already_rated' });
  tracker.reset();
  assert.equal(tracker.summarize().overall.shown, 0);
});

test('FF-309: zero conversation text, speaker names, or arbitrary payloads ever enter summary JSON or Markdown report', () => {
  const secretUtterance = 'KLIENT_ALFA_POUFNA_KWOTA_987654_PLN';
  const secretSpeaker = 'Janek Tajny';
  const secretCategoryInjection = 'Nie zatwierdzamy 987654 PLN dla Klient Alfa';

  const summary = summarizeSuggestionQuality([
    {
      id: 'id-1',
      category: 'risk',
      rating: 'helpful',
      text: secretUtterance,
      transcript: secretUtterance,
      utterance: secretUtterance,
      speaker: secretSpeaker,
      sources: [{ title: secretUtterance, excerpt: secretUtterance }]
    },
    {
      id: secretUtterance, // non-opaque sentence must not leak
      category: secretCategoryInjection, // non-allowlisted category maps to 'other'
      rating: 'unhelpful',
      prompt: secretUtterance
    }
  ]);

  const tracker = createSuggestionQualityTracker();
  tracker.observeAutoEvent({
    type: 'auto.suggestion',
    category: 'question',
    text: secretUtterance,
    sources: [{ title: secretUtterance, excerpt: secretUtterance }]
  });
  const trackedSummary = tracker.summarize();

  const blobs = [
    JSON.stringify(summary),
    formatSuggestionQualitySummary(summary),
    JSON.stringify(trackedSummary),
    formatSuggestionQualitySummary(trackedSummary)
  ];

  for (const blob of blobs) {
    assert.equal(blob.includes(secretUtterance), false, 'conversation text must never appear in report');
    assert.equal(blob.includes(secretSpeaker), false, 'speaker name must never appear in report');
    assert.equal(blob.includes('987654'), false, 'amounts from utterances must never appear in report');
    assert.equal(blob.includes('NaN'), false, 'never emit NaN');
  }

  assert.equal(summary.byCategory.other.unhelpful, 1, 'unknown category safely bucketed as other');
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.overall), true);
  assert.equal(Object.isFrozen(summary.byCategory), true);
});
