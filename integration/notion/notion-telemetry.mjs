/**
 * Notion Q&A end-to-end telemetry & unified UI metadata contract (Wave 1 P0).
 * Records stage latencies (sync, embed, retrieval, queue, ttft, generation, render, total),
 * token counts, estimated USD cost with pricing version, and P50/P95 aggregates.
 * Strictly zero-PII: never stores query text, answer text, client names, or API tokens.
 */

const ALLOWED_OUTCOMES = new Set(['ok', 'error', 'cancelled', 'no_matches', 'needs_client_pick']);
const ALLOWED_MODES = new Set(['notion_only', 'meeting_plus_notion', 'meeting_only', 'brief']);
const ALLOWED_META_STATUSES = new Set(['ready', 'no_matches', 'disabled', 'ambiguous', 'unmatched', 'error']);
const ALLOWED_ORIGINS = new Set(['current_retrieval', 'history', 'memory', 'cache']);

function toNonNegMs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

function toNonNegInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function toNonNegUsd(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(6)) : 0;
}

function sanitizeCode(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  // Only safe machine error codes (alphanumeric + underscore/colon/dash, max 48 chars).
  return /^[a-zA-Z0-9_.:-]{1,48}$/.test(s) ? s : 'redacted_code';
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

/**
 * Normalizes Notion retrieval metadata into one atomic, invariant-checked object
 * shared between the Node worker and WPF UI (eliminating "brak trafień" + N1 mismatch).
 */
export function buildNotionMeta(notionCtx, { sourceOrigin = 'current_retrieval' } = {}) {
  const origin = ALLOWED_ORIGINS.has(sourceOrigin) ? sourceOrigin : 'current_retrieval';
  if (!notionCtx || typeof notionCtx !== 'object') {
    return Object.freeze({
      used: false,
      status: 'disabled',
      sourceOrigin: origin,
      resolvedClient: null,
      indexVersion: 0,
      indexComplete: null,
      truncatedBlocks: 0,
      sources: Object.freeze([]),
      conflicts: Object.freeze([]),
      label: ''
    });
  }

  const rawSources = Array.isArray(notionCtx.snippets)
    ? notionCtx.snippets
    : (Array.isArray(notionCtx.sources) ? notionCtx.sources : []);
  const cleanSources = rawSources
    .filter(s => s && typeof s === 'object' && (s.title || s.url || s.excerpt))
    .map((s, idx) => Object.freeze({
      ref: `N${idx + 1}`,
      pageId: s.pageId ? String(s.pageId) : '',
      title: String(s.title || 'Notatka Notion'),
      url: String(s.url || ''),
      heading: s.heading ? String(s.heading) : '',
      meetingDate: s.meetingDate ? String(s.meetingDate) : '',
      updatedAt: s.updatedAt ? String(s.updatedAt) : '',
      evidenceKind: String(s.evidenceKind || 'note'),
      excerpt: String(s.excerpt || ''),
      score: Number.isFinite(Number(s.score)) ? Number(s.score) : null
    }));

  const rawStatus = String(notionCtx.status || (cleanSources.length > 0 ? 'ready' : 'no_matches'));
  let status = ALLOWED_META_STATUSES.has(rawStatus) ? rawStatus : (cleanSources.length > 0 ? 'ready' : 'no_matches');

  // Strict UI invariant:
  // 1) If status is NOT 'ready' (e.g. 'no_matches', 'ambiguous', 'error', 'disabled'), sources MUST be [].
  // 2) If status IS 'ready' but cleanSources is empty, downgrade to 'no_matches'.
  let sources = status === 'ready' ? cleanSources : [];
  if (status === 'ready' && sources.length === 0) {
    status = 'no_matches';
  }

  const resolvedClient = notionCtx.resolvedClient ? String(notionCtx.resolvedClient).trim() : null;
  const conflicts = status === 'ready' && Array.isArray(notionCtx.conflicts)
    ? Object.freeze(notionCtx.conflicts)
    : Object.freeze([]);
  const indexComplete = notionCtx.indexComplete === undefined ? null : Boolean(notionCtx.indexComplete);
  const truncatedBlocks = toNonNegInt(notionCtx.truncatedBlocks);

  let label = '';
  if (status === 'ready') {
    const originTag = origin === 'history' ? ' · historia' : (origin === 'cache' ? ' · cache' : '');
    const clientTag = resolvedClient ? `, ${resolvedClient}` : '';
    const partialTag = indexComplete === false ? ' · indeks niepełny' : '';
    label = `Notion (${sources.length}${clientTag}${originTag}${partialTag})`;
  } else if (status === 'no_matches') {
    label = resolvedClient ? `Notion (brak trafień, ${resolvedClient})` : 'Notion (brak trafień)';
  } else if (status === 'ambiguous' || status === 'unmatched') {
    label = 'Notion (wybierz klienta)';
  } else if (status === 'error') {
    label = 'Notion (błąd odczytu)';
  }

  return Object.freeze({
    used: status !== 'disabled',
    status,
    sourceOrigin: origin,
    resolvedClient,
    indexVersion: toNonNegInt(notionCtx.indexVersion),
    indexComplete,
    truncatedBlocks,
    sources: Object.freeze(sources),
    conflicts,
    label
  });
}

export function createNotionTelemetry({ maxSamples = 200, pricingVersion = '2027-01-v1', now = () => Date.now() } = {}) {
  const cap = Number.isInteger(maxSamples) && maxSamples > 0 ? Math.min(1000, maxSamples) : 200;
  const samples = [];

  function record(raw = {}) {
    const mode = ALLOWED_MODES.has(raw.mode) ? raw.mode : 'meeting_plus_notion';
    const outcome = ALLOWED_OUTCOMES.has(raw.outcome) ? raw.outcome : 'ok';
    const syncMs = toNonNegMs(raw.syncMs);
    const embedMs = toNonNegMs(raw.embedMs);
    const retrievalMs = toNonNegMs(raw.retrievalMs);
    const queueMs = toNonNegMs(raw.queueMs);
    const ttftMs = toNonNegMs(raw.ttftMs);
    const generationMs = toNonNegMs(raw.generationMs);
    const renderMs = toNonNegMs(raw.renderMs);
    const computedTotal = toNonNegMs(syncMs + embedMs + retrievalMs + queueMs + ttftMs + generationMs + renderMs);
    const totalMs = raw.totalMs !== undefined && raw.totalMs !== null ? toNonNegMs(raw.totalMs) : computedTotal;

    const entry = Object.freeze({
      ts: new Date(now()).toISOString(),
      operationId: sanitizeCode(raw.operationId) || `op-${samples.length + 1}`,
      mode,
      outcome,
      errorCode: outcome === 'error' ? (sanitizeCode(raw.errorCode) || 'unknown_error') : null,
      cacheHit: Boolean(raw.cacheHit),
      sourceCount: toNonNegInt(raw.sourceCount),
      indexVersion: toNonNegInt(raw.indexVersion),
      model: sanitizeCode(raw.model) || 'none',
      pricingVersion: sanitizeCode(raw.pricingVersion) || pricingVersion,
      syncMs,
      embedMs,
      retrievalMs,
      queueMs,
      ttftMs,
      generationMs,
      renderMs,
      totalMs,
      inputTokens: toNonNegInt(raw.inputTokens),
      outputTokens: toNonNegInt(raw.outputTokens),
      cachedTokens: toNonNegInt(raw.cachedTokens),
      estimatedCostUsd: toNonNegUsd(raw.estimatedCostUsd)
    });

    samples.push(entry);
    if (samples.length > cap) samples.shift();
    return entry;
  }

  function summary() {
    const byOutcome = { ok: 0, error: 0, cancelled: 0, no_matches: 0, needs_client_pick: 0 };
    const syncArr = [];
    const retArr = [];
    const ttftArr = [];
    const totArr = [];
    let sumIn = 0;
    let sumOut = 0;
    let sumCached = 0;
    let sumCost = 0;
    let cacheHits = 0;

    for (const s of samples) {
      byOutcome[s.outcome] = (byOutcome[s.outcome] || 0) + 1;
      syncArr.push(s.syncMs);
      retArr.push(s.retrievalMs);
      ttftArr.push(s.ttftMs);
      totArr.push(s.totalMs);
      sumIn += s.inputTokens;
      sumOut += s.outputTokens;
      sumCached += s.cachedTokens;
      sumCost += s.estimatedCostUsd;
      if (s.cacheHit) cacheHits++;
    }
    syncArr.sort((a, b) => a - b);
    retArr.sort((a, b) => a - b);
    ttftArr.sort((a, b) => a - b);
    totArr.sort((a, b) => a - b);

    const n = samples.length;
    return Object.freeze({
      count: n,
      pricingVersion,
      byOutcome: Object.freeze(byOutcome),
      cacheHitRatePct: n > 0 ? Number(((cacheHits / n) * 100).toFixed(1)) : 0,
      p50: Object.freeze({
        syncMs: percentile(syncArr, 50),
        retrievalMs: percentile(retArr, 50),
        ttftMs: percentile(ttftArr, 50),
        totalMs: percentile(totArr, 50)
      }),
      p95: Object.freeze({
        syncMs: percentile(syncArr, 95),
        retrievalMs: percentile(retArr, 95),
        ttftMs: percentile(ttftArr, 95),
        totalMs: percentile(totArr, 95)
      }),
      avgInputTokens: n > 0 ? Math.round(sumIn / n) : 0,
      avgOutputTokens: n > 0 ? Math.round(sumOut / n) : 0,
      totalCachedTokens: sumCached,
      totalEstimatedCostUsd: Number(sumCost.toFixed(6))
    });
  }

  return {
    record,
    summary,
    recent: (limit = 20) => samples.slice(-Math.max(1, limit)),
    clear: () => { samples.length = 0; }
  };
}
