/**
 * FF-172..FF-181 Coordinator: manages Notion REST client lifecycle, RAM index,
 * active client pinning/disambiguation, metered optional embeddings, and PrivacyGate metadata.
 */
import { loadNotionSourcesConfigFromFile, normalizeNotionSourcesConfig } from './notion-config.mjs';
import { createNotionClient } from './notion-client.mjs';
import { createNotionKnowledgeIndex } from './knowledge-index.mjs';
import { formatNotionSnippetsForPrompt, isSafeNotionUrl } from './notion-privacy.mjs';
import { DEMO_NOTION_SOURCE_CONFIG, buildDemoNotionNotes } from './demo-fixtures.mjs';
import { buildPreMeetingBrief } from './meeting-brief.mjs';

export function createNotionService({
  token = '',
  configPath = '',
  config = null,
  demo = false,
  fetchImpl = undefined,
  budgetGuard = null,
  embedFn = null,
  now = () => Date.now()
} = {}) {
  const index = createNotionKnowledgeIndex({ now });
  let effectiveToken = demo ? '' : String(token || '').trim();
  let effectiveConfig = config
    ? normalizeNotionSourcesConfig(config)
    : (demo ? DEMO_NOTION_SOURCE_CONFIG : loadNotionSourcesConfigFromFile(configPath));
  let pinnedClient = '';
  let pinRevision = 0;
  let lastErrorCode = '';
  let cachedPageUpdated = new Map();
  let cachedChildrenByParent = new Map();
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
        index.clear();
      }
      if (effectiveToken && (oldToken !== effectiveToken || oldConfig !== JSON.stringify(effectiveConfig))) {
        generation++;
        syncController?.abort();
        lastErrorCode = '';
        cachedPageUpdated.clear();
        cachedChildrenByParent.clear();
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
    if (previous !== pinnedClient) pinRevision++;
    return status();
  }

  function clear() {
    generation++;
    syncController?.abort();
    setPinnedClient();
    lastErrorCode = '';
    cachedPageUpdated.clear();
    cachedChildrenByParent.clear();
    initializedDemo = false;
    indexComplete = null;
    lastSyncIncomplete = false;
    lastSyncStats = Object.freeze({ truncatedPages: 0, truncatedBlocks: 0 });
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

  async function performSync({ force = false, signal } = {}, startGeneration) {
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
      const synced = await client.syncAllowlistedNotes({
        config: effectiveConfig,
        existingUpdatedAt: updatedMap,
        existingChildRefs: childRefsMap,
        signal
      });
      if (startGeneration !== generation || signal?.aborted) {
        return { ok: false, code: 'cancelled', ...status() };
      }
      lastSyncStats = Object.freeze({
        truncatedPages: Number(synced?.stats?.truncatedPages || 0),
        truncatedBlocks: Number(synced?.stats?.truncatedBlocks || 0)
      });
      if (synced.complete === false && indexComplete === true) {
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
      indexComplete = synced.complete !== false;
      lastSyncIncomplete = !indexComplete;
      lastErrorCode = '';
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
      // Lazily perform an initial sync only when Notion is explicitly enabled for this command.
      let onAbort = null;
      const syncRes = await (signal
        ? Promise.race([
            sync({ signal }),
            new Promise(resolve => {
              onAbort = () => resolve({ ok: false, code: 'cancelled' });
              signal.addEventListener('abort', onAbort, { once: true });
            })
          ]).finally(() => {
            if (onAbort) signal.removeEventListener('abort', onAbort);
          })
        : sync());
      if (signal?.aborted) return { ok: false, code: 'cancelled' };
      if (!syncRes.ok) return { ok: false, code: syncRes.code || 'notion_unavailable' };
    }

    const explicitQuery = String(queryText || (command?.id === 'adhoc' ? command?.instruction : '') || '').trim();
    const embedInput = [explicitQuery, transcriptText].filter(Boolean).join('\n').slice(0, 1200);

    // Metered external embeddings if explicitly provided (FF-181 shares budgetGuard ledger).
    if (allowExternalEmbedding && typeof embedFn === 'function' && budgetGuard && embedInput.trim()) {
      const embReserve = budgetGuard.reserve({
        meetingId: `notion-embed-${pinnedClient || 'auto'}`,
        context: embedInput
      });
      if (!embReserve?.ok) {
        return { ok: false, code: embReserve?.code || 'budget_cost_limit' };
      }
      let settled = false;
      try {
        const embRes = await embedFn(embedInput);
        budgetGuard.settle({ reservationId: embReserve.reservationId, usage: embRes?.usage || null });
        settled = true;
      } catch {
        if (!settled) budgetGuard.settle({ reservationId: embReserve.reservationId });
      }
    }

    const resolutionText = [explicitQuery, transcriptText].filter(Boolean).join(' ');
    if (requestedPinRevision !== pinRevision) return {ok:false,code:'stale_notion_index'};
    const resolution = index.resolveMeetingContext({
      sessionId,
      meetingTitle,
      attendees,
      recentText: resolutionText,
      pinnedClient
    });

    if (resolution.status === 'ambiguous' || resolution.status === 'unmatched' || !resolution.client) {
      const needsPick = resolution.status === 'ambiguous' ||
        (resolution.status === 'unmatched' && Array.isArray(resolution.candidates) && resolution.candidates.length > 0);
      return {
        ok: true,
        status: resolution.status,
        pinRevision,
        needsClientPick: needsPick,
        notionOnly: Boolean(notionOnly),
        indexVersion: index.status().indexVersion,
        resolvedClient: null,
        candidates: resolution.candidates,
        snippets: [],
        conflicts: [],
        retrievalMs: 0,
        promptContextText: ''
      };
    }

    const searchRes = index.search({
      query: explicitQuery || transcriptText,
      recentText: transcriptText,
      client: resolution.client,
      mode: command.notionMode || 'auto',
      limit: command.notionLimit || 5,
      requireClientWhenTagged: true
    });

    const sanitizedSnippets = searchRes.items
      .filter(it => !it.url || isSafeNotionUrl(it.url))
      .map(it => Object.freeze({
        title: it.title,
        url: it.url,
        meetingDate: it.meetingDate,
        client: it.client,
        project: it.project,
        heading: it.heading,
        evidenceKind: it.evidenceKind,
        excerpt: it.excerpt,
        score: it.score
      }));

    return {
      ok: true,
      status: sanitizedSnippets.length > 0 ? 'ready' : 'no_matches',
      pinRevision,
      needsClientPick: false,
      notionOnly: Boolean(notionOnly),
      indexVersion: searchRes.indexVersion,
      resolvedClient: resolution.client,
      candidates: resolution.candidates,
      snippets: Object.freeze(sanitizedSnippets),
      conflicts: Object.freeze(searchRes.conflicts || []),
      retrievalMs: searchRes.retrievalMs,
      promptContextText: formatNotionSnippetsForPrompt(sanitizedSnippets)
    };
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

  return {
    status,
    reloadConfig,
    setPinnedClient,
    discoverSources,
    testConnection,
    sync,
    resolveContextForPrompt,
    searchManual,
    buildBrief,
    projectNotes(client,project,options){
      if(!pinnedClient||client!==pinnedClient||lastErrorCode||lastSyncIncomplete)return [];
      return index.projectNotes(client,project,options);
    },
    getIndexVersion: () => index.status().indexVersion,
    getPinRevision: () => pinRevision,
    clear
  };
}
