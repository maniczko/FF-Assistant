/**
 * FF-309: Privacy-safe per-category suggestion quality aggregator.
 *
 * Aggregates helpful, unhelpful (rejected), and unrated suggestion counts and shares
 * per allowlisted category and overall, with strict zero-denominator handling (null, never NaN),
 * single-vote enforcement per suggestion ID, and zero retention/emission of conversation text.
 *
 * Card/UI integration is intentionally excluded and must be agreed separately.
 */
import { allCategories } from './auto-suggestions.mjs';

export const ALLOWED_SUGGESTION_CATEGORIES = Object.freeze([...allCategories]);
const ALLOWED_CATEGORY_SET = new Set(ALLOWED_SUGGESTION_CATEGORIES);
const FALLBACK_CATEGORY = 'other';

function normalizeCategory(raw) {
  if (typeof raw !== 'string') return FALLBACK_CATEGORY;
  const clean = raw.trim().toLowerCase();
  return ALLOWED_CATEGORY_SET.has(clean) ? clean : FALLBACK_CATEGORY;
}

function normalizeRating(raw) {
  if (raw === null || raw === undefined || raw === '' || raw === 'unrated' || raw === 'none') {
    return null;
  }
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase();
  if (clean === 'helpful' || clean === 'up' || clean === 'positive') return 'helpful';
  if (clean === 'unhelpful' || clean === 'rejected' || clean === 'down' || clean === 'negative') return 'unhelpful';
  return undefined;
}

function normalizeOpaqueId(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim();
  // Restrict IDs to compact opaque tokens so arbitrary sentences can never enter reports or logs.
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(clean) ? clean : null;
}

function safeRatio(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Math.round((numerator / denominator) * 10000) / 10000;
}

function safePercent(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Math.round((numerator / denominator) * 1000) / 10;
}

function finalizeBucket(category, counts) {
  const helpful = counts.helpful;
  const unhelpful = counts.unhelpful;
  const unrated = counts.unrated;
  const rated = helpful + unhelpful;
  const shown = rated + unrated;

  return Object.freeze({
    category,
    shown,
    rated,
    helpful,
    unhelpful,
    rejected: unhelpful,
    unrated,
    helpfulShareOfShown: safeRatio(helpful, shown),
    unhelpfulShareOfShown: safeRatio(unhelpful, shown),
    rejectedShareOfShown: safeRatio(unhelpful, shown),
    unratedShareOfShown: safeRatio(unrated, shown),
    ratedShareOfShown: safeRatio(rated, shown),
    helpfulShareOfRated: safeRatio(helpful, rated),
    unhelpfulShareOfRated: safeRatio(unhelpful, rated),
    rejectedShareOfRated: safeRatio(unhelpful, rated),
    helpfulPctOfShown: safePercent(helpful, shown),
    unhelpfulPctOfShown: safePercent(unhelpful, shown),
    unratedPctOfShown: safePercent(unrated, shown),
    helpfulPctOfRated: safePercent(helpful, rated),
    unhelpfulPctOfRated: safePercent(unhelpful, rated)
  });
}

/**
 * Stateless aggregator over suggestion records: [{ id?, category, rating? }].
 *
 * - Never reads or copies transcript/suggestion text, speaker names, or sources.
 * - Deduplicates repeated votes for the same suggestion `id` (first valid vote wins; subsequent votes are blocked).
 * - Returns null (never NaN/Infinity) for any share/percentage whose denominator is 0.
 */
export function summarizeSuggestionQuality(records = [], {
  categories = ALLOWED_SUGGESTION_CATEGORIES,
  includeEmptyCategories = false
} = {}) {
  const list = Array.isArray(records) ? records : [];
  const allowedOrder = Array.isArray(categories)
    ? [...new Set(categories.map(normalizeCategory))]
    : [...ALLOWED_SUGGESTION_CATEGORIES];

  const byId = new Map();
  const anonymousItems = [];
  let duplicateVotesBlocked = 0;
  let invalidRecordsIgnored = 0;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') {
      invalidRecordsIgnored++;
      continue;
    }
    const category = normalizeCategory(raw.category);
    const rating = normalizeRating(raw.rating ?? raw.vote ?? null);
    if (rating === undefined) {
      invalidRecordsIgnored++;
      continue;
    }
    const opaqueId = normalizeOpaqueId(raw.id ?? raw.suggestionId ?? null);
    if (!opaqueId) {
      anonymousItems.push({ category, rating });
      continue;
    }
    const existing = byId.get(opaqueId);
    if (!existing) {
      byId.set(opaqueId, { category, rating });
      continue;
    }
    // Same suggestion ID appeared again:
    // - If previously unrated and now rated, apply first vote.
    // - If already rated, block double voting regardless of whether the new vote is same or opposite.
    if (existing.rating === null && rating !== null) {
      existing.rating = rating;
    } else if (rating !== null) {
      duplicateVotesBlocked++;
    }
  }

  const countsByCategory = new Map();
  const ensureBucket = cat => {
    let b = countsByCategory.get(cat);
    if (!b) {
      b = { helpful: 0, unhelpful: 0, unrated: 0 };
      countsByCategory.set(cat, b);
    }
    return b;
  };

  if (includeEmptyCategories) {
    for (const cat of allowedOrder) ensureBucket(cat);
  }

  const totalCounts = { helpful: 0, unhelpful: 0, unrated: 0 };
  const allItems = [...byId.values(), ...anonymousItems];
  for (const item of allItems) {
    const bucket = ensureBucket(item.category);
    if (item.rating === 'helpful') {
      bucket.helpful++;
      totalCounts.helpful++;
    } else if (item.rating === 'unhelpful') {
      bucket.unhelpful++;
      totalCounts.unhelpful++;
    } else {
      bucket.unrated++;
      totalCounts.unrated++;
    }
  }

  const orderedKeys = [
    ...allowedOrder.filter(cat => countsByCategory.has(cat)),
    ...[...countsByCategory.keys()].filter(cat => !allowedOrder.includes(cat)).sort()
  ];

  const byCategory = {};
  const rows = [];
  for (const cat of orderedKeys) {
    const finalized = finalizeBucket(cat, countsByCategory.get(cat));
    byCategory[cat] = finalized;
    rows.push(finalized);
  }

  return Object.freeze({
    schemaVersion: 1,
    containsConversationText: false,
    overall: finalizeBucket('overall', totalCounts),
    byCategory: Object.freeze(byCategory),
    categories: Object.freeze(rows),
    duplicateVotesBlocked,
    invalidRecordsIgnored
  });
}

/**
 * Stateful session tracker enforcing single-vote semantics per shown suggestion
 * and safe observation of `createAutoSuggestions` events without retaining any text.
 */
export function createSuggestionQualityTracker({ categories = ALLOWED_SUGGESTION_CATEGORIES } = {}) {
  const entries = new Map();
  let seq = 0;
  let activeId = null;
  let activeRatable = false;
  let duplicateVotesBlocked = 0;

  function recordSuggestion({ id = null, category } = {}) {
    const safeCat = normalizeCategory(category);
    const opaqueId = id !== null && id !== undefined ? normalizeOpaqueId(id) : `s-${++seq}`;
    if (!opaqueId) {
      return Object.freeze({ ok: false, code: 'invalid_suggestion_id' });
    }
    if (entries.has(opaqueId)) {
      return Object.freeze({ ok: false, code: 'duplicate_suggestion_id' });
    }
    entries.set(opaqueId, { id: opaqueId, category: safeCat, rating: null });
    activeId = opaqueId;
    activeRatable = true;
    return Object.freeze({ ok: true, id: opaqueId, category: safeCat });
  }

  function rateSuggestion(id, value) {
    const opaqueId = normalizeOpaqueId(id);
    if (!opaqueId || !entries.has(opaqueId)) {
      return Object.freeze({ ok: false, code: 'unknown_suggestion' });
    }
    const rating = normalizeRating(value);
    if (rating !== 'helpful' && rating !== 'unhelpful') {
      return Object.freeze({ ok: false, code: 'invalid_rating' });
    }
    const entry = entries.get(opaqueId);
    if (entry.rating !== null) {
      duplicateVotesBlocked++;
      return Object.freeze({ ok: false, code: 'already_rated' });
    }
    entry.rating = rating;
    if (activeId === opaqueId) activeRatable = false;
    return Object.freeze({ ok: true, id: opaqueId, category: entry.category, rating });
  }

  function rateLatest(value) {
    const rating = normalizeRating(value);
    if (rating !== 'helpful' && rating !== 'unhelpful') {
      return Object.freeze({ ok: false, code: 'invalid_rating' });
    }
    if (!activeId || !entries.has(activeId)) {
      return Object.freeze({ ok: false, code: 'no_active_suggestion' });
    }
    const entry = entries.get(activeId);
    if (entry.rating !== null) {
      duplicateVotesBlocked++;
      return Object.freeze({ ok: false, code: 'already_rated' });
    }
    if (!activeRatable) {
      return Object.freeze({ ok: false, code: 'suggestion_not_ratable' });
    }
    entry.rating = rating;
    activeRatable = false;
    return Object.freeze({ ok: true, id: activeId, category: entry.category, rating });
  }

  function withdrawActive() {
    activeRatable = false;
  }

  /**
   * Observes events emitted by `createAutoSuggestions`.
   * Reads ONLY `type`, `category`, and `offerId` — never `text`, `sources`, or transcript payloads.
   */
  function observeAutoEvent(event) {
    if (!event || typeof event !== 'object') return false;
    if (event.type === 'auto.suggestion') {
      const id = normalizeOpaqueId(event.offerId) ? `offer-${event.offerId}-${++seq}` : `s-${++seq}`;
      recordSuggestion({ id, category: event.category });
      return true;
    }
    if (event.type === 'auto.suggestion.withdrawn') {
      withdrawActive();
      return true;
    }
    if (event.type === 'auto.status' && (event.state === 'off' || event.state === 'paused')) {
      withdrawActive();
      return true;
    }
    return false;
  }

  function summarize({ includeEmptyCategories = false } = {}) {
    const base = summarizeSuggestionQuality([...entries.values()], {
      categories,
      includeEmptyCategories
    });
    return Object.freeze({
      ...base,
      duplicateVotesBlocked: base.duplicateVotesBlocked + duplicateVotesBlocked
    });
  }

  function reset() {
    entries.clear();
    seq = 0;
    activeId = null;
    activeRatable = false;
    duplicateVotesBlocked = 0;
  }

  return Object.freeze({
    recordSuggestion,
    rateSuggestion,
    rateLatest,
    withdrawActive,
    observeAutoEvent,
    summarize,
    reset
  });
}

function fmtPct(pct) {
  return typeof pct === 'number' && Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '—';
}

/**
 * Formats a privacy-safe Polish Markdown table from `summarizeSuggestionQuality` output.
 * Zero denominators render as `—` (never `NaN%`). Contains zero conversation text.
 */
export function formatSuggestionQualitySummary(summary) {
  const s = summary && typeof summary === 'object' ? summary : summarizeSuggestionQuality([]);
  const lines = [
    '| Kategoria | Pokazane | Ocenione | Pomocne | Niepomocne | Bez oceny | Pomocne (ocenione) | Niepomocne (ocenione) | Bez oceny (pokazane) |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
  ];
  for (const row of s.categories ?? []) {
    lines.push(
      `| ${row.category} | ${row.shown} | ${row.rated} | ${row.helpful} | ${row.unhelpful} | ${row.unrated} | ${fmtPct(row.helpfulPctOfRated)} | ${fmtPct(row.unhelpfulPctOfRated)} | ${fmtPct(row.unratedPctOfShown)} |`
    );
  }
  const ov = s.overall;
  lines.push(
    `| **Razem** | **${ov.shown}** | **${ov.rated}** | **${ov.helpful}** | **${ov.unhelpful}** | **${ov.unrated}** | **${fmtPct(ov.helpfulPctOfRated)}** | **${fmtPct(ov.unhelpfulPctOfRated)}** | **${fmtPct(ov.unratedPctOfShown)}** |`
  );
  return lines.join('\n');
}
