/**
 * FF-172..FF-181 Coordinator: manages Notion REST client lifecycle, RAM index,
 * active client pinning/disambiguation, metered optional embeddings, and PrivacyGate metadata.
 */
import { createHash } from 'node:crypto';
import { loadNotionSourcesConfigFromFile, normalizeNotionSourcesConfig } from './notion-config.mjs';
import { createNotionClient } from './notion-client.mjs';
import { createNotionKnowledgeIndex, classifyNotionQueryComplexity } from './knowledge-index.mjs';
import { formatNotionSnippetsForPrompt, isSafeNotionUrl } from './notion-privacy.mjs';
import { DEMO_NOTION_SOURCE_CONFIG, buildDemoNotionNotes } from './demo-fixtures.mjs';
import { buildPreMeetingBrief } from './meeting-brief.mjs';
import { buildNotionMeta, createNotionTelemetry } from './notion-telemetry.mjs';

export function createNotionService({
  token = '',
  configPath = '',
  config = null,
  demo = false,
  fetchImpl = undefined,
  budgetGuard = null,
  embedFn = null,
  fastInitialPages = 0,
  cacheStore = null,
  now = () => Date.now()
} = {}) {
  const index = createNotionKnowledgeIndex({ now });
  const telemetry = createNotionTelemetry({ now });
  const retrievalCache = new Map(); // RAM-only LRU cache (max 32, TTL 5 min, zero disk writes)
  const CACHE_MAX = 32;
  const CACHE_TTL_MS = 5 * 60 * 1000;

  function clearRetrievalCache() {
    retrievalCache.clear();
  }

  function makeRetrievalCacheKey({ query, transcript, client, notionOnly, mode, limit, indexVer, pinRev, model = '' }) {
    const enabledIds = effectiveConfig.accessScope === 'workspace'
      ? ['workspace']
      : effectiveConfig.sources.filter(s => s.enabled).map(s => s.id).sort();
    const payload = JSON.stringify([
      String(query || '').trim().toLowerCase(),
      String(transcript || '').trim().toLowerCase().slice(-400),
      String(client || '').trim().toLowerCase(),
      effectiveConfig.accessScope,
      enabledIds,
      indexVer,
      pinRev,
      Boolean(notionOnly),
      String(mode || 'auto'),
      Number(limit || 0),
      String(model || '')
    ]);
    return createHash('sha256').update(payload).digest('hex');
  }

  function getCachedRetrieval(key) {
    const hit = retrievalCache.get(key);
    if (!hit) return null;
    if ((now() - hit.storedAt) > CACHE_TTL_MS) {
      retrievalCache.delete(key);
      return null;
    }
    // Refresh LRU order
    retrievalCache.delete(key);
    retrievalCache.set(key, hit);
    return hit.value;
  }

  function putCachedRetrieval(key, value) {
    if (retrievalCache.size >= CACHE_MAX) {
      const oldest = retrievalCache.keys().next().value;
      if (oldest) retrievalCache.delete(oldest);
    }
    retrievalCache.set(key, { storedAt: now(), value });
  }
  let effectiveToken = demo ? '' : String(token || '').trim();
  let effectiveConfig = config
    ? normalizeNotionSourcesConfig(config)
    : (demo ? DEMO_NOTION_SOURCE_CONFIG : loadNotionSourcesConfigFromFile(configPath));
  let pinnedClient = '';
  let pinnedDocs = [...(effectiveConfig.pinnedDocs || [])];
  let pinRevision = 0;
  let lastErrorCode = '';
  let cachedPageUpdated = new Map();
  let cachedChildrenByParent = new Map();
  let cachedRelationTitles = new Map();
  const sharedCooldown = { until: 0 };
  let initializedDemo = false;
  let indexComplete = null;
  let lastSyncIncomplete = false;
  let syncInFlight = null;
  let syncController = null;
  let generation = 0;
  let lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });

  index.setAllowedSources(effectiveConfig.accessScope === 'workspace' ? [] : effectiveConfig.sources.filter(s => s.enabled).map(s => s.id));

  function ensureDemoLoaded() {
    if (!demo || initializedDemo) return;
    initializedDemo = true;
    const notes = buildDemoNotionNotes();
    cachedPageUpdated = new Map(notes.map(n => [n.pageId, n.updatedAt]));
    index.applySync({
      notes,
      activeSourceIds: effectiveConfig.sources.filter(s => s.enabled).map(s => s.id)
    });
    indexComplete = true;
    lastSyncIncomplete = false;
    lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });
  }

  function reloadConfig(nextPath = configPath, nextToken = undefined) {
    const oldToken = effectiveToken;
    const oldConfig = JSON.stringify(effectiveConfig);
    if (typeof nextToken === 'string') {
      effectiveToken = demo ? '' : nextToken.trim();
      if (!effectiveToken && !demo) {
        generation++;
        syncController?.abort();
        lastErrorCode = '';
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        cachedRelationTitles.clear();
        cacheStore?.clear?.();
        index.invalidate('notion_token_required');
        indexComplete = null;
        lastSyncIncomplete = false;
        lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });
      } else if (effectiveToken && lastErrorCode === 'notion_token_required') {
        lastErrorCode = '';
      }
    }
    if (!demo) {
      effectiveConfig = loadNotionSourcesConfigFromFile(nextPath || configPath);
      if (oldToken !== effectiveToken || oldConfig !== JSON.stringify(effectiveConfig)) setPinnedClient();
      const enabledIds = effectiveConfig.sources.filter(s => s.enabled).map(s => s.id);
      index.setAllowedSources(effectiveConfig.accessScope === 'workspace' ? [] : enabledIds);
      if (effectiveConfig.accessScope === 'allowlist' && enabledIds.length === 0) {
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        cachedRelationTitles.clear();
        index.clear();
      }
      if (effectiveToken && (oldToken !== effectiveToken || oldConfig !== JSON.stringify(effectiveConfig))) {
        generation++;
        syncController?.abort();
        lastErrorCode = '';
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        cachedRelationTitles.clear();
        cacheStore?.clear?.();
        index.invalidate('configuration_changed');
        indexComplete = null;
        lastSyncIncomplete = false;
        lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });
      }
    }
    return status();
  }

  function setPinnedClient(nextClient = '') {
    const previous = pinnedClient;
    const clean = String(nextClient ?? '').trim();
    if (!clean || clean === 'auto' || clean === 'clear') {
      pinnedClient = '';
    } else {
      pinnedClient = clean.slice(0, 80);
    }
    if (previous !== pinnedClient) {
      pinRevision++;
      clearRetrievalCache();
    }
    return status();
  }

  function resetPinnedClientOnBoundary({ reason = 'meeting_boundary' } = {}) {
    const previousClient = pinnedClient || null;
    const cleared = Boolean(pinnedClient);
    if (cleared) setPinnedClient('');
    return Object.freeze({ cleared, previousClient, reason: String(reason || 'meeting_boundary'), pinRevision });
  }

  function clear({ preserveDiskCache = false } = {}) {
    generation++;
    syncController?.abort();
    setPinnedClient();
    lastErrorCode = '';
    cachedPageUpdated.clear();
    cachedChildrenByParent.clear();
    cachedRelationTitles.clear();
    if (!preserveDiskCache) cacheStore?.clear?.();
    initializedDemo = false;
    indexComplete = null;
    lastSyncIncomplete = false;
    lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });
    clearRetrievalCache();
    index.clear();
  }

  function status() {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    return Object.freeze({
      ...st,
      demo: Boolean(demo),
      accessScope: demo ? 'allowlist' : effectiveConfig.accessScope,
      hasToken: Boolean(effectiveToken),
      sourcesCount: effectiveConfig.accessScope === 'workspace' ? 1 : effectiveConfig.sources.filter(s => s.enabled).length,
      pinnedClient: pinnedClient || null,
      pinnedDocs: Object.freeze([...pinnedDocs]),
      indexComplete,
      lastSyncIncomplete,
      syncInProgress: syncInFlight !== null,
      truncatedPages: lastSyncStats.truncatedPages,
      truncatedBlocks: lastSyncStats.truncatedBlocks,
      errorCode: lastErrorCode || st.errorCode || null
    });
  }

  async function discoverSources({ signal, maxItems = 100 } = {}) {
    if (demo) {
      return {
        ok: true,
        demo: true,
        complete: true,
        items: effectiveConfig.sources.map(s => ({
          id: s.id,
          kind: s.kind,
          title: s.label,
          url: '',
          lastEditedTime: ''
        }))
      };
    }
    if (!effectiveToken) return { ok: false, code: 'notion_token_required', items: [] };
    try {
      const client = createNotionClient({ token: effectiveToken, fetchImpl, sharedCooldown });
      const res = await client.discoverSharedSources({ signal, maxItems });
      return { ok: true, complete: Boolean(res.complete), items: res.items || [] };
    } catch (err) {
      const code = err?.message || 'notion_unavailable';
      if (code === 'notion_unauthorized') {
        generation++;
        syncController?.abort();
        lastErrorCode = 'notion_unauthorized';
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        setPinnedClient();
        index.invalidate('notion_unauthorized');
        indexComplete = null;
        lastSyncIncomplete = true;
      }
      return { ok: false, code, items: [] };
    }
  }

  async function testConnection({ signal } = {}) {
    if (demo) {
      ensureDemoLoaded();
      return {
        ok: true,
        demo: true,
        botType: 'demo-synthetic',
        sourcesChecked: effectiveConfig.sources.length,
        previews: effectiveConfig.sources.map(s => ({
          id: s.id,
          kind: s.kind,
          label: s.label,
          accessible: true,
          childPagesDetected: index.status().noteCount,
          sampleTitles: index.listNotesSummary({ limit: 4 }).map(n => n.title)
        }))
      };
    }
    if (!effectiveToken) return { ok: false, code: 'notion_token_required', previews: [] };
    const enabledSources = effectiveConfig.sources.filter(s => s.enabled);
    if (effectiveConfig.accessScope !== 'workspace' && enabledSources.length === 0) {
      return { ok: false, code: 'notion_no_sources', previews: [] };
    }

    try {
      const client = createNotionClient({ token: effectiveToken, fetchImpl, sharedCooldown });
      const res = await client.testConnection({ config: effectiveConfig, signal });
      lastErrorCode = '';
      return res;
    } catch (err) {
      const code = err?.message || 'notion_unavailable';
      if (code === 'notion_unauthorized') {
        generation++;
        syncController?.abort();
        lastErrorCode = 'notion_unauthorized';
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        setPinnedClient();
        index.invalidate('notion_unauthorized');
        indexComplete = null;
        lastSyncIncomplete = true;
      } else {
        lastErrorCode = code;
      }
      return { ok: false, code, previews: [] };
    }
  }

  function sync(options = {}) {
    if (syncInFlight) return syncInFlight;
    const startGeneration = generation;
    syncController = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, syncController.signal]) : syncController.signal;
    const task = performSync({ ...options, signal }, startGeneration);
    syncInFlight = task.then(result => ({ ...result, syncInProgress: false })).finally(() => {
      syncInFlight = null;
      syncController = null;
    });
    return syncInFlight;
  }

  async function performSync({ force = false, signal, maxPagesPerSource = 2000, maxBlockDepth = 3, maxBlocksPerPage = 250, maxRelationLookups = 120, fastWarmup = false } = {}, startGeneration) {
    const t0 = performance.now();
    if (demo) {
      initializedDemo = false;
      ensureDemoLoaded();
      lastErrorCode = '';
      return { ok: true, ...status(), syncMs: Number((performance.now() - t0).toFixed(3)) };
    }
    if (!effectiveToken) {
      lastErrorCode = 'notion_token_required';
      return { ok: false, code: 'notion_token_required', ...status() };
    }
    const enabledSources = effectiveConfig.sources.filter(s => s.enabled);
    if (effectiveConfig.accessScope !== 'workspace' && enabledSources.length === 0) {
      lastErrorCode = 'notion_no_sources';
      index.setAllowedSources([]);
      return { ok: false, code: 'notion_no_sources', ...status() };
    }
    try {
      const client = createNotionClient({ token: effectiveToken, fetchImpl, sharedCooldown });
      const updatedMap = force ? new Map() : cachedPageUpdated;
      const childRefsMap = force ? new Map() : cachedChildrenByParent;
      if (force) cachedRelationTitles.clear();
      const synced = await client.syncAllowlistedNotes({
        config: effectiveConfig,
        existingUpdatedAt: updatedMap,
        existingChildRefs: childRefsMap,
        existingRelationTitles: cachedRelationTitles,
        maxPagesPerSource,
        maxBlockDepth,
        maxBlocksPerPage,
        maxRelationLookups,
        signal
      });
      if (startGeneration !== generation || signal?.aborted) {
        return { ok: false, code: 'cancelled', ...status() };
      }
      lastSyncStats = Object.freeze({
        truncatedPages: Number(synced?.stats?.truncatedPages || 0),
        truncatedBlocks: Number(synced?.stats?.truncatedBlocks || 0)
      });
      if (synced.complete === false && indexComplete === true && !fastWarmup) {
        lastSyncIncomplete = true;
        lastErrorCode = 'notion_sync_incomplete';
        return { ok: false, code: 'notion_sync_incomplete', ...status(), syncMs: Number((performance.now() - t0).toFixed(3)) };
      }
      const nextMap = new Map();
      for (const pid of synced.unchangedPageIds) {
        const ts = cachedPageUpdated.get(pid);
        if (ts) nextMap.set(pid, ts);
      }
      for (const note of synced.notes) {
        nextMap.set(note.pageId, note.updatedAt);
      }
      cachedPageUpdated = synced.complete === false ? new Map() : nextMap;
      cachedChildrenByParent = synced.complete === false
        ? new Map()
        : (synced.childRefsByParent instanceof Map ? synced.childRefsByParent : new Map());
      index.applySync({
        notes: synced.notes,
        unchangedPageIds: synced.unchangedPageIds,
        activeSourceIds: effectiveConfig.accessScope === 'workspace' ? [] : enabledSources.map(s => s.id)
      });
      clearRetrievalCache();
      indexComplete = synced.complete !== false;
      lastSyncIncomplete = !indexComplete;
      lastErrorCode = '';
      if (cacheStore && typeof cacheStore.save === 'function' && effectiveToken) {
        const snap = {
          ...index.exportSnapshot(),
          cachedPageUpdated: [...cachedPageUpdated.entries()],
          cachedRelationTitles: [...cachedRelationTitles.entries()],
          indexComplete
        };
        void cacheStore.save(snap, { token: effectiveToken, config: effectiveConfig }).catch(() => {});
      }
      return { ok: true, ...status(), syncMs: Number((performance.now() - t0).toFixed(3)) };
    } catch (err) {
      const code = err?.message || 'notion_unavailable';
      if (startGeneration !== generation || code === 'cancelled' || signal?.aborted) {
        return { ok: false, code: 'cancelled', ...status() };
      }
      lastSyncIncomplete = true;
      lastErrorCode = code;
      if (code === 'notion_unauthorized') {
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
        cachedRelationTitles.clear();
        cacheStore?.clear?.();
        setPinnedClient();
        index.invalidate('notion_unauthorized');
        indexComplete = null;
      }
      return { ok: false, code, ...status() };
    }
  }

  async function resolveContextForPrompt({
    transcriptText = '',
    queryText = '',
    sessionId = '',
    meetingTitle = '',
    attendees = [],
    allowExternalEmbedding = true,
    notionOnly = false,
    command = {},
    signal = undefined
  } = {}) {
    const requestedPinRevision = pinRevision;
    const tTotalStart = performance.now();
    let syncMs = 0;
    let embedMs = 0;
    const telemetryMode = notionOnly ? 'notion_only' : 'meeting_plus_notion';
    if (signal?.aborted) {
      telemetry.record({ mode: telemetryMode, outcome: 'cancelled', totalMs: performance.now() - tTotalStart });
      return { ok: false, code: 'cancelled' };
    }
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: 'notion_unauthorized', totalMs: performance.now() - tTotalStart });
      return { ok: false, code: 'notion_unauthorized' };
    }
    if (st.state === 'invalidated') {
      const hasReadyConfig = !demo && Boolean(effectiveToken) &&
        (effectiveConfig.accessScope === 'workspace' || effectiveConfig.sources.some(s => s.enabled));
      if (!(st.errorCode === 'configuration_changed' && hasReadyConfig)) {
        const errCode = st.errorCode || 'configuration_changed';
        telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: errCode, totalMs: performance.now() - tTotalStart });
        return { ok: false, code: errCode };
      }
    }
    if (!demo && st.noteCount === 0) {
      if (!effectiveToken) {
        telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: 'notion_token_required', totalMs: performance.now() - tTotalStart });
        return { ok: false, code: 'notion_token_required' };
      }
      if (effectiveConfig.accessScope !== 'workspace' && effectiveConfig.sources.filter(s => s.enabled).length === 0) {
        telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: 'notion_no_sources', totalMs: performance.now() - tTotalStart });
        return { ok: false, code: 'notion_no_sources' };
      }
      // Lazily perform an initial sync only when Notion is explicitly enabled for this command.
      // When fastInitialPages > 0, fetch the newest N pages quickly (~3-5s) and hydrate the rest in the background.
      const tSync0 = performance.now();
      const useFastInitial = Number.isInteger(fastInitialPages) && fastInitialPages > 0;
      const syncOpts = useFastInitial
        ? { maxPagesPerSource: fastInitialPages, maxBlockDepth: 1, maxBlocksPerPage: 80, maxRelationLookups: 20, fastWarmup: true, signal }
        : { signal };
      let onAbort = null;
      const syncRes = await (signal
        ? Promise.race([
            sync(syncOpts),
            new Promise(resolve => {
              onAbort = () => resolve({ ok: false, code: 'cancelled' });
              signal.addEventListener('abort', onAbort, { once: true });
            })
          ]).finally(() => {
            if (onAbort) signal.removeEventListener('abort', onAbort);
          })
        : sync(syncOpts));
      syncMs = Number((performance.now() - tSync0).toFixed(2));
      if (signal?.aborted) {
        telemetry.record({ mode: telemetryMode, outcome: 'cancelled', syncMs, totalMs: performance.now() - tTotalStart });
        return { ok: false, code: 'cancelled' };
      }
      if (!syncRes.ok) {
        const errCode = syncRes.code || 'notion_unavailable';
        telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: errCode, syncMs, totalMs: performance.now() - tTotalStart });
        return { ok: false, code: errCode };
      }
      if (useFastInitial && syncRes.indexComplete === false) {
        const bgGen = generation;
        setTimeout(() => {
          if (bgGen === generation && !syncInFlight && effectiveToken) {
            void sync().catch(() => {});
          }
        }, 250).unref?.();
      }
    }

    const explicitQuery = String(queryText || (command?.id === 'adhoc' ? command?.instruction : '') || '').trim();
    const queryClass = classifyNotionQueryComplexity(explicitQuery || transcriptText);
    const adaptiveLimit = Number.isInteger(command.notionLimit) && command.notionLimit > 0
      ? (queryClass.kind === 'simple_fact' || queryClass.kind === 'date_lookup'
        ? Math.min(command.notionLimit, queryClass.suggestedLimit)
        : command.notionLimit)
      : queryClass.suggestedLimit;
    const effectiveMode = command.notionMode || 'auto';
    const currentIndexVersion = index.status().indexVersion;
    const cacheKey = makeRetrievalCacheKey({
      query: explicitQuery,
      transcript: transcriptText,
      client: pinnedClient || meetingTitle || '',
      notionOnly,
      mode: effectiveMode,
      limit: adaptiveLimit,
      indexVer: currentIndexVersion,
      pinRev: pinRevision,
      model: command.model || ''
    });
    const cachedHit = getCachedRetrieval(cacheKey);
    if (cachedHit) {
      const cachedOut = {
        ...cachedHit,
        cacheHit: true,
        syncMs: 0,
        embedMs: 0,
        retrievalMs: 0,
        notionMeta: buildNotionMeta(cachedHit, { sourceOrigin: 'cache' })
      };
      telemetry.record({
        mode: telemetryMode,
        outcome: cachedOut.status === 'ready' ? 'ok' : (cachedOut.status === 'no_matches' ? 'no_matches' : 'needs_client_pick'),
        cacheHit: true,
        sourceCount: (cachedOut.snippets || []).length,
        indexVersion: cachedOut.indexVersion,
        totalMs: performance.now() - tTotalStart
      });
      return cachedOut;
    }

    const embedInput = [explicitQuery, transcriptText].filter(Boolean).join('\n').slice(0, 1200);

    // Metered external embeddings if explicitly provided (FF-181 shares budgetGuard ledger).
    if (allowExternalEmbedding && typeof embedFn === 'function' && budgetGuard && embedInput.trim()) {
      const tEmb0 = performance.now();
      const embReserve = budgetGuard.reserve({
        meetingId: `notion-embed-${pinnedClient || 'auto'}`,
        context: embedInput
      });
      if (!embReserve?.ok) {
        const errCode = embReserve?.code || 'budget_cost_limit';
        telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: errCode, syncMs, totalMs: performance.now() - tTotalStart });
        return { ok: false, code: errCode };
      }
      let settled = false;
      try {
        const embRes = await embedFn(embedInput);
        budgetGuard.settle({ reservationId: embReserve.reservationId, usage: embRes?.usage || null });
        settled = true;
      } catch {
        if (!settled) budgetGuard.settle({ reservationId: embReserve.reservationId });
      }
      embedMs = Number((performance.now() - tEmb0).toFixed(2));
    }

    const resolutionText = [explicitQuery, transcriptText].filter(Boolean).join(' ');
    if (requestedPinRevision !== pinRevision) {
      telemetry.record({ mode: telemetryMode, outcome: 'error', errorCode: 'stale_notion_index', syncMs, embedMs, totalMs: performance.now() - tTotalStart });
      return { ok: false, code: 'stale_notion_index' };
    }

    // N-DOC-01 / N-DOC-04 / N-DOC-10: Direct document lookup (@Doc / "w dokumencie XYZ") and @DocA vs @DocB comparison
    if (explicitQuery) {
      const directDoc = index.resolveDirectDocument({ query: explicitQuery });
      if (directDoc.status === 'ambiguous') {
        const ctxOut = {
          ok: true,
          status: 'ambiguous',
          pinRevision,
          needsClientPick: true,
          directDocumentAmbiguous: true,
          notionOnly: Boolean(notionOnly),
          indexVersion: index.status().indexVersion,
          indexComplete,
          truncatedBlocks: lastSyncStats.truncatedBlocks,
          resolvedClient: null,
          candidates: directDoc.candidates,
          snippets: [],
          conflicts: [],
          syncMs,
          embedMs,
          retrievalMs: 0,
          promptContextText: ''
        };
        ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
        return ctxOut;
      }
      if (directDoc.status === 'compare' && Array.isArray(directDoc.notes) && directDoc.notes.length === 2) {
        const [noteA, noteB] = directDoc.notes;
        const srA = index.search({ query: directDoc.remainingQuery || explicitQuery, pageIds: [noteA.pageId], limit: 3, requireClientWhenTagged: false });
        const srB = index.search({ query: directDoc.remainingQuery || explicitQuery, pageIds: [noteB.pageId], limit: 3, requireClientWhenTagged: false });
        const combinedItems = [...srA.items, ...srB.items]
          .filter(it => !it.url || isSafeNotionUrl(it.url))
          .map(it => Object.freeze({
            pageId: it.pageId,
            title: it.title,
            url: it.url,
            meetingDate: it.meetingDate,
            updatedAt: it.updatedAt || '',
            client: it.client,
            project: it.project,
            heading: it.headingPath || it.heading,
            evidenceKind: it.evidenceKind,
            excerpt: it.excerpt,
            score: it.score
          }));
        const ctxOut = {
          ok: true,
          status: combinedItems.length > 0 ? 'ready' : 'no_matches',
          comparisonMode: true,
          comparedDocuments: [noteA.title, noteB.title],
          pinRevision,
          needsClientPick: false,
          notionOnly: Boolean(notionOnly),
          cacheHit: false,
          queryComplexity: 'synthesis',
          chronologicalMode: false,
          missingMeetingDateCount: 0,
          indexVersion: index.status().indexVersion,
          indexComplete,
          truncatedBlocks: lastSyncStats.truncatedBlocks,
          resolvedClient: noteA.client || noteB.client || null,
          candidates: [noteA.title, noteB.title],
          snippets: Object.freeze(combinedItems),
          conflicts: Object.freeze([]),
          syncMs,
          embedMs,
          retrievalMs: Number(((srA.retrievalMs || 0) + (srB.retrievalMs || 0)).toFixed(3)),
          promptContextText: `Porównanie dokumentów: "${noteA.title}" vs "${noteB.title}".\n` + formatNotionSnippetsForPrompt(combinedItems, { maxChars: Math.max(2400, queryClass.maxCharsBudget) })
        };
        ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
        putCachedRetrieval(cacheKey, ctxOut);
        return ctxOut;
      }
      if (directDoc.status === 'matched' && directDoc.note) {
        const srDoc = index.search({
          query: directDoc.remainingQuery || explicitQuery,
          pageIds: [directDoc.note.pageId],
          sectionQuery: directDoc.sectionQuery || '',
          limit: Math.max(4, adaptiveLimit),
          requireClientWhenTagged: false
        });
        const docSnippets = srDoc.items
          .filter(it => !it.url || isSafeNotionUrl(it.url))
          .map(it => Object.freeze({
            pageId: it.pageId,
            title: it.title,
            url: it.url,
            meetingDate: it.meetingDate,
            updatedAt: it.updatedAt || '',
            client: it.client,
            project: it.project,
            heading: it.headingPath || it.heading,
            evidenceKind: it.evidenceKind,
            excerpt: it.excerpt,
            score: it.score
          }));
        const ctxOut = {
          ok: true,
          status: docSnippets.length > 0 ? 'ready' : 'no_matches',
          directDocumentMode: true,
          directDocumentTitle: directDoc.note.title,
          pinRevision,
          needsClientPick: false,
          notionOnly: Boolean(notionOnly),
          cacheHit: false,
          queryComplexity: queryClass.kind,
          chronologicalMode: false,
          missingMeetingDateCount: directDoc.note.meetingDate ? 0 : 1,
          indexVersion: srDoc.indexVersion,
          indexComplete,
          truncatedBlocks: lastSyncStats.truncatedBlocks,
          resolvedClient: directDoc.note.client || null,
          candidates: [directDoc.note.title],
          snippets: Object.freeze(docSnippets),
          conflicts: Object.freeze(srDoc.conflicts || []),
          syncMs,
          embedMs,
          retrievalMs: srDoc.retrievalMs,
          promptContextText: formatNotionSnippetsForPrompt(docSnippets, { maxChars: Math.max(2200, queryClass.maxCharsBudget) })
        };
        ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
        putCachedRetrieval(cacheKey, ctxOut);
        return ctxOut;
      }
    }

    // Wave 1 P0: fail-closed when pinnedClient conflicts with an unambiguously detected client in the active meeting/query.
    if (pinnedClient && (meetingTitle || transcriptText || explicitQuery)) {
      const autoDetected = index.resolveMeetingContext({
        sessionId,
        meetingTitle,
        attendees,
        recentText: resolutionText,
        pinnedClient: ''
      });
      if (autoDetected.status === 'resolved' && autoDetected.client &&
          autoDetected.client.toLowerCase() !== pinnedClient.toLowerCase()) {
        const conflictCandidates = [autoDetected.client, pinnedClient];
        const ctxOut = {
          ok: true,
          status: 'ambiguous',
          pinRevision,
          needsClientPick: true,
          conflictWithPinned: true,
          pinnedClient,
          detectedClient: autoDetected.client,
          notionOnly: Boolean(notionOnly),
          indexVersion: index.status().indexVersion,
          indexComplete,
          truncatedBlocks: lastSyncStats.truncatedBlocks,
          resolvedClient: null,
          candidates: conflictCandidates,
          snippets: [],
          conflicts: [],
          syncMs,
          embedMs,
          retrievalMs: 0,
          promptContextText: ''
        };
        ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
        telemetry.record({ mode: telemetryMode, outcome: 'needs_client_pick', syncMs, embedMs, indexVersion: ctxOut.indexVersion, totalMs: performance.now() - tTotalStart });
        return ctxOut;
      }
    }

    const resolution = index.resolveMeetingContext({
      sessionId,
      meetingTitle,
      attendees,
      recentText: resolutionText,
      pinnedClient
    });

    if (resolution.status === 'ambiguous' || resolution.status === 'unmatched' || !resolution.client) {
      // N-DOC-07: If client wasn't matched (unmatched / allowlist_untagged) and knowledge_base docs exist,
      // search strictly inside knowledge_base without leaking any client_notes.
      if (resolution.status !== 'ambiguous' && index.hasKnowledgeBaseNotes()) {
        const kbSearch = index.search({
          query: explicitQuery || transcriptText,
          recentText: transcriptText,
          mode: effectiveMode,
          limit: adaptiveLimit,
          onlyKnowledgeBase: true,
          requireClientWhenTagged: false
        });
        if (kbSearch.items.length > 0) {
          const kbSnippets = kbSearch.items
            .filter(it => !it.url || isSafeNotionUrl(it.url))
            .map(it => Object.freeze({
              pageId: it.pageId,
              title: it.title,
              url: it.url,
              meetingDate: it.meetingDate,
              updatedAt: it.updatedAt || '',
              client: it.client,
              project: it.project,
              heading: it.headingPath || it.heading,
              evidenceKind: it.evidenceKind,
              excerpt: it.excerpt,
              score: it.score
            }));
          const ctxOut = {
            ok: true,
            status: 'ready',
            knowledgeBaseMode: true,
            pinRevision,
            needsClientPick: false,
            notionOnly: Boolean(notionOnly),
            cacheHit: false,
            queryComplexity: queryClass.kind,
            chronologicalMode: false,
            missingMeetingDateCount: Number(kbSearch.missingMeetingDateCount || 0),
            indexVersion: kbSearch.indexVersion,
            indexComplete,
            truncatedBlocks: lastSyncStats.truncatedBlocks,
            resolvedClient: null,
            candidates: [],
            snippets: Object.freeze(kbSnippets),
            conflicts: Object.freeze(kbSearch.conflicts || []),
            syncMs,
            embedMs,
            retrievalMs: kbSearch.retrievalMs,
            promptContextText: formatNotionSnippetsForPrompt(kbSnippets, { maxChars: queryClass.maxCharsBudget })
          };
          ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
          putCachedRetrieval(cacheKey, ctxOut);
          return ctxOut;
        }
      }
      const needsPick = resolution.status === 'ambiguous' ||
        (resolution.status === 'unmatched' && Array.isArray(resolution.candidates) && resolution.candidates.length > 0);
      const ctxOut = {
        ok: true,
        status: resolution.status,
        pinRevision,
        needsClientPick: needsPick,
        notionOnly: Boolean(notionOnly),
        indexVersion: index.status().indexVersion,
        indexComplete,
        truncatedBlocks: lastSyncStats.truncatedBlocks,
        resolvedClient: null,
        candidates: resolution.candidates,
        snippets: [],
        conflicts: [],
        syncMs,
        embedMs,
        retrievalMs: 0,
        promptContextText: ''
      };
      ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
      telemetry.record({ mode: telemetryMode, outcome: 'needs_client_pick', syncMs, embedMs, indexVersion: ctxOut.indexVersion, totalMs: performance.now() - tTotalStart });
      return ctxOut;
    }

    const searchRes = index.search({
      query: explicitQuery || transcriptText,
      recentText: transcriptText,
      client: resolution.client,
      mode: effectiveMode,
      limit: adaptiveLimit,
      requireClientWhenTagged: true
    });

    const sanitizedSnippets = searchRes.items
      .filter(it => !it.url || isSafeNotionUrl(it.url))
      .map(it => Object.freeze({
        pageId: it.pageId,
        title: it.title,
        url: it.url,
        meetingDate: it.meetingDate,
        updatedAt: it.updatedAt || '',
        client: it.client,
        project: it.project,
        heading: it.headingPath || it.heading,
        evidenceKind: it.evidenceKind,
        excerpt: it.excerpt,
        score: it.score
      }));

    const outStatus = sanitizedSnippets.length > 0 ? 'ready' : 'no_matches';
    const ctxOut = {
      ok: true,
      status: outStatus,
      pinRevision,
      needsClientPick: false,
      notionOnly: Boolean(notionOnly),
      cacheHit: false,
      queryComplexity: queryClass.kind,
      chronologicalMode: Boolean(searchRes.chronologicalMode),
      missingMeetingDateCount: Number(searchRes.missingMeetingDateCount || 0),
      indexVersion: searchRes.indexVersion,
      indexComplete,
      truncatedBlocks: lastSyncStats.truncatedBlocks,
      resolvedClient: resolution.client,
      candidates: resolution.candidates,
      snippets: Object.freeze(sanitizedSnippets),
      conflicts: Object.freeze(searchRes.conflicts || []),
      syncMs,
      embedMs,
      retrievalMs: searchRes.retrievalMs,
      promptContextText: formatNotionSnippetsForPrompt(sanitizedSnippets, { maxChars: queryClass.maxCharsBudget })
    };
    ctxOut.notionMeta = buildNotionMeta(ctxOut, { sourceOrigin: 'current_retrieval' });
    putCachedRetrieval(cacheKey, ctxOut);
    telemetry.record({
      mode: telemetryMode,
      outcome: outStatus === 'ready' ? 'ok' : 'no_matches',
      cacheHit: false,
      syncMs,
      embedMs,
      retrievalMs: searchRes.retrievalMs,
      sourceCount: sanitizedSnippets.length,
      indexVersion: searchRes.indexVersion,
      totalMs: performance.now() - tTotalStart
    });
    return ctxOut;
  }

  function searchManual({ query = '', client = '', project = '', dateFrom = '', dateTo = '', limit = 15 } = {}) {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      return { ok: false, code: 'notion_unauthorized', items: [], conflicts: [] };
    }
    if (st.state === 'invalidated') {
      return { ok: false, code: st.errorCode || 'configuration_changed', items: [], conflicts: [] };
    }
    const res = index.search({
      query,
      client: client || '',
      project,
      dateFrom,
      dateTo,
      limit,
      requireClientWhenTagged: false
    });
    return {
      ok: true,
      indexVersion: res.indexVersion,
      retrievalMs: res.retrievalMs,
      items: res.items,
      conflicts: res.conflicts,
      notes: index.listNotesSummary({ client, limit: 40 })
    };
  }

  async function buildBrief({
    client = '',
    project = '',
    meetingTitle = '',
    attendees = [],
    queryText = '',
    maxItems = 6,
    signal = undefined
  } = {}) {
    if (signal?.aborted) return { ok: false, code: 'cancelled' };
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      return { ok: false, code: 'notion_unauthorized' };
    }
    if (st.state === 'invalidated') {
      const hasReadyConfig = !demo && Boolean(effectiveToken) &&
        (effectiveConfig.accessScope === 'workspace' || effectiveConfig.sources.some(s => s.enabled));
      if (!(st.errorCode === 'configuration_changed' && hasReadyConfig)) {
        return { ok: false, code: st.errorCode || 'configuration_changed' };
      }
    }
    if (!demo && st.noteCount === 0) {
      if (!effectiveToken) return { ok: false, code: 'notion_token_required' };
      if (effectiveConfig.accessScope !== 'workspace' && effectiveConfig.sources.filter(s => s.enabled).length === 0) {
        return { ok: false, code: 'notion_no_sources' };
      }
      const syncRes = await sync({ signal });
      if (signal?.aborted) return { ok: false, code: 'cancelled' };
      if (!syncRes.ok) return { ok: false, code: syncRes.code || 'notion_unavailable' };
    }

    const effectivePin = String(client || pinnedClient || '').trim();
    const knownClients = index.listClients();
    let targetClient = effectivePin;
    if (!targetClient) {
      const res = index.resolveMeetingContext({
        meetingTitle,
        attendees,
        recentText: [meetingTitle, project, queryText].filter(Boolean).join(' '),
        pinnedClient: ''
      });
      if (res.status === 'ambiguous' || (res.status === 'unmatched' && knownClients.length > 0)) {
        return {
          ok: true,
          status: res.status,
          needsClientPick: true,
          resolvedClient: null,
          candidates: res.candidates,
          recentDecisions: [],
          openCommitments: [],
          openRisks: [],
          openQuestions: [],
          gaps: [],
          sources: [],
          markdown: ''
        };
      }
      targetClient = res.client || '';
    }

    const combined = [];
    const seenChunkIds = new Set();
    for (const mode of ['decisions', 'tasks', 'risks', 'auto']) {
      const sr = index.search({
        query: [queryText, project, meetingTitle].filter(Boolean).join(' '),
        recentText: meetingTitle,
        client: targetClient || null,
        project,
        mode,
        limit: 12,
        requireClientWhenTagged: true,
        excludeTaggedClients: !targetClient && effectiveConfig.accessScope === 'workspace'
      });
      for (const item of sr.items || []) {
        if (targetClient && (!item.client || item.client.toLowerCase() !== targetClient.toLowerCase())) continue;
        if (item.url && !isSafeNotionUrl(item.url)) continue;
        if (seenChunkIds.has(item.chunkId)) continue;
        seenChunkIds.add(item.chunkId);
        combined.push(item);
      }
    }

    return {
      ...buildPreMeetingBrief({
        client: targetClient,
        project,
        meetingTitle,
        attendees,
        knownClients,
        snippets: combined,
        maxItemsPerSection: maxItems
      }),
      indexVersion: index.status().indexVersion
    };
  }

  function auditCoverage({ client = '' } = {}) {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    const notes = index.listNotesSummary({ client, limit: 500 });
    let metadataOnlyCount = 0;
    let summaryOnlyCount = 0;
    let fullBodyCount = 0;
    let missingMeetingDateCount = 0;
    const pages = notes.map(n => {
      const chunks = Number(n.chunkCount || 0);
      const depth = chunks <= 0 ? 'metadata_only' : (chunks === 1 ? 'summary_only' : 'full_body');
      if (depth === 'metadata_only') metadataOnlyCount++;
      else if (depth === 'summary_only') summaryOnlyCount++;
      else fullBodyCount++;
      if (!n.meetingDate) missingMeetingDateCount++;
      return Object.freeze({
        pageId: n.pageId,
        title: n.title,
        client: n.client || null,
        meetingDate: n.meetingDate || null,
        updatedAt: n.updatedAt || null,
        chunkCount: chunks,
        depth
      });
    });
    return Object.freeze({
      client: client || null,
      indexVersion: st.indexVersion,
      lastSyncedAt: st.lastSyncedAt || '',
      indexComplete,
      lastSyncIncomplete,
      truncatedPages: lastSyncStats.truncatedPages,
      truncatedBlocks: lastSyncStats.truncatedBlocks,
      totalNotes: pages.length,
      metadataOnlyCount,
      summaryOnlyCount,
      fullBodyCount,
      missingMeetingDateCount,
      pages: Object.freeze(pages)
    });
  }

  function buildDecisionTimeline({ client = '', topicQuery = '', limit = 6 } = {}) {
    if (demo) ensureDemoLoaded();
    const targetClient = String(client || pinnedClient || '').trim();
    const res = index.buildDecisionTimeline({ client: targetClient, topicQuery, limit });
    return Object.freeze({
      ...res,
      indexComplete,
      incompleteWarning: indexComplete === false ? 'Indeks Notion jest niepełny — oś czasu może nie zawierać wszystkich ustaleń.' : null
    });
  }

  function listTitles({ query = '', limit = 12 } = {}) {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      return Object.freeze({ ok: false, code: 'notion_unauthorized', items: Object.freeze([]) });
    }
    return Object.freeze({
      ok: true,
      indexVersion: st.indexVersion,
      items: Object.freeze(index.listDocumentTitles({ query, limit, pinnedDocs }))
    });
  }

  function instantLookup({ queryText = '', client = '' } = {}) {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      return Object.freeze({ ok: false, code: 'notion_unauthorized' });
    }
    if (st.state === 'invalidated') {
      return Object.freeze({ ok: false, code: st.errorCode || 'configuration_changed' });
    }
    return index.instantSectionLookup({ query: queryText, client, pinnedClient });
  }

  function getDocumentOutline({ pageId = '', title = '' } = {}) {
    if (demo) ensureDemoLoaded();
    const st = index.status();
    if (lastErrorCode === 'notion_unauthorized' || st.errorCode === 'notion_unauthorized') {
      return Object.freeze({ ok: false, code: 'notion_unauthorized', sections: Object.freeze([]) });
    }
    return index.getDocumentOutline({ pageId, title });
  }

  function getPinnedDocs() {
    return Object.freeze([...pinnedDocs]);
  }

  function setPinnedDocs(nextDocs = []) {
    const clean = [];
    const seen = new Set();
    for (const d of (Array.isArray(nextDocs) ? nextDocs : [])) {
      if (clean.length >= 10) break;
      const s = String(d || '').replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 120);
      const k = s.toLowerCase();
      if (s && !seen.has(k)) {
        seen.add(k);
        clean.push(s);
      }
    }
    pinnedDocs = clean;
    return status();
  }

  async function hydrateFromCache() {
    if (demo || !effectiveToken || !cacheStore || typeof cacheStore.load !== 'function') {
      return Object.freeze({ ok: false, hydrated: false, noteCount: index.status().noteCount });
    }
    const snap = await cacheStore.load({ token: effectiveToken, config: effectiveConfig });
    if (!snap || !Array.isArray(snap.notes) || snap.notes.length === 0) {
      return Object.freeze({ ok: false, hydrated: false, noteCount: index.status().noteCount });
    }
    const loaded = index.importSnapshot(snap);
    if (!loaded) {
      return Object.freeze({ ok: false, hydrated: false, noteCount: index.status().noteCount });
    }
    if (Array.isArray(snap.cachedPageUpdated)) {
      cachedPageUpdated = new Map(snap.cachedPageUpdated.filter(e => Array.isArray(e) && e.length === 2));
    }
    if (Array.isArray(snap.cachedRelationTitles)) {
      cachedRelationTitles = new Map(snap.cachedRelationTitles.filter(e => Array.isArray(e) && e.length === 2));
    }
    indexComplete = snap.indexComplete === true;
    lastSyncIncomplete = !indexComplete;
    lastErrorCode = '';
    return Object.freeze({ ok: true, hydrated: true, ...status() });
  }

  return {
    status,
    reloadConfig,
    setPinnedClient,
    resetPinnedClientOnBoundary,
    discoverSources,
    testConnection,
    sync,
    hydrateFromCache,
    resolveContextForPrompt,
    searchManual,
    listTitles,
    instantLookup,
    getDocumentOutline,
    getPinnedDocs,
    setPinnedDocs,
    buildBrief,
    buildDecisionTimeline,
    auditCoverage,
    clearRetrievalCache,
    getTelemetrySummary: () => telemetry.summary(),
    getRecentTelemetry: (limit = 20) => telemetry.recent(limit),
    recordTelemetry: (sample) => telemetry.record(sample),
    projectNotes(client,project,options){
      if(!pinnedClient||client!==pinnedClient||lastErrorCode||lastSyncIncomplete)return [];
      return index.projectNotes(client,project,options);
    },
    getIndexVersion: () => index.status().indexVersion,
    getPinRevision: () => pinRevision,
    clear
  };
}
