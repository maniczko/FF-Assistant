/**
 * FF-172..FF-181 Coordinator: manages Notion REST client lifecycle, RAM index,
 * active client pinning/disambiguation, metered optional embeddings, and PrivacyGate metadata.
 */
import { loadNotionSourcesConfigFromFile, normalizeNotionSourcesConfig } from './notion-config.mjs';
import { createNotionClient } from './notion-client.mjs';
import { createNotionKnowledgeIndex } from './knowledge-index.mjs';
import { formatNotionSnippetsForPrompt, isSafeNotionUrl } from './notion-privacy.mjs';
import { DEMO_NOTION_SOURCE_CONFIG, buildDemoNotionNotes } from './demo-fixtures.mjs';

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
  let lastErrorCode = '';
  let cachedPageUpdated = new Map();
  let initializedDemo = false;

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
  }

  function reloadConfig(nextPath = configPath, nextToken = undefined) {
    if (typeof nextToken === 'string') {
      effectiveToken = demo ? '' : nextToken.trim();
      if (!effectiveToken && !demo) {
        lastErrorCode = '';
        cachedPageUpdated.clear();
        index.invalidate('notion_token_required');
      } else if (effectiveToken && lastErrorCode === 'notion_token_required') {
        lastErrorCode = '';
      }
    }
    if (!demo) {
      effectiveConfig = loadNotionSourcesConfigFromFile(nextPath || configPath);
      const enabledIds = effectiveConfig.sources.filter(s => s.enabled).map(s => s.id);
      index.setAllowedSources(effectiveConfig.accessScope === 'workspace' ? [] : enabledIds);
      if (effectiveConfig.accessScope === 'allowlist' && enabledIds.length === 0) {
        cachedPageUpdated.clear();
        index.clear();
      }
    }
    return status();
  }

  function setPinnedClient(nextClient = '') {
    const clean = String(nextClient ?? '').trim();
    if (!clean || clean === 'auto' || clean === 'clear') {
      pinnedClient = '';
    } else {
      pinnedClient = clean.slice(0, 80);
    }
    return status();
  }

  function clear() {
    pinnedClient = '';
    lastErrorCode = '';
    cachedPageUpdated.clear();
    initializedDemo = false;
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
      errorCode: lastErrorCode || st.errorCode || null
    });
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
      const client = createNotionClient({ token: effectiveToken, fetchImpl });
      const res = await client.testConnection({ config: effectiveConfig, signal });
      lastErrorCode = '';
      return res;
    } catch (err) {
      const code = err?.message || 'notion_unavailable';
      if (code === 'notion_unauthorized') {
        lastErrorCode = 'notion_unauthorized';
        cachedPageUpdated.clear();
        index.invalidate('notion_unauthorized');
      } else {
        lastErrorCode = code;
      }
      return { ok: false, code, previews: [] };
    }
  }

  async function sync({ force = false, signal } = {}) {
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
      const client = createNotionClient({ token: effectiveToken, fetchImpl });
      const updatedMap = force ? new Map() : cachedPageUpdated;
      const synced = await client.syncAllowlistedNotes({
        config: effectiveConfig,
        existingUpdatedAt: updatedMap,
        signal
      });
      const nextMap = new Map();
      for (const pid of synced.unchangedPageIds) {
        const ts = cachedPageUpdated.get(pid);
        if (ts) nextMap.set(pid, ts);
      }
      for (const note of synced.notes) {
        nextMap.set(note.pageId, note.updatedAt);
      }
      cachedPageUpdated = nextMap;
      index.applySync({
        notes: synced.notes,
        unchangedPageIds: synced.unchangedPageIds,
        activeSourceIds: effectiveConfig.accessScope === 'workspace' ? [] : enabledSources.map(s => s.id)
      });
      lastErrorCode = '';
      return { ok: true, ...status(), syncMs: Number((performance.now() - t0).toFixed(3)) };
    } catch (err) {
      const code = err?.message || 'notion_unavailable';
      lastErrorCode = code;
      if (code === 'notion_unauthorized') {
        cachedPageUpdated.clear();
        index.invalidate('notion_unauthorized');
      }
      return { ok: false, code, ...status() };
    }
  }

  async function resolveContextForPrompt({
    transcriptText = '',
    sessionId = '',
    meetingTitle = '',
    attendees = [],
    allowExternalEmbedding = true,
    command = {}
  } = {}) {
    if (demo) ensureDemoLoaded();
    if (lastErrorCode === 'notion_unauthorized' || index.status().state === 'invalidated') {
      return { ok: false, code: 'notion_unauthorized' };
    }
    const st = index.status();
    if (!demo && st.noteCount === 0) {
      if (!effectiveToken) return { ok: false, code: 'notion_token_required' };
      if (effectiveConfig.accessScope !== 'workspace' && effectiveConfig.sources.filter(s => s.enabled).length === 0) {
        return { ok: false, code: 'notion_no_sources' };
      }
      // Lazily perform an initial sync only when Notion is explicitly enabled for this command.
      const syncRes = await sync();
      if (!syncRes.ok) return { ok: false, code: syncRes.code || 'notion_unavailable' };
    }

    // Metered external embeddings if explicitly provided (FF-181 shares budgetGuard ledger).
    if (allowExternalEmbedding && typeof embedFn === 'function' && budgetGuard && transcriptText.trim()) {
      const embReserve = budgetGuard.reserve({
        meetingId: `notion-embed-${pinnedClient || 'auto'}`,
        context: transcriptText.slice(0, 1200)
      });
      if (!embReserve?.ok) {
        return { ok: false, code: embReserve?.code || 'budget_cost_limit' };
      }
      let settled = false;
      try {
        const embRes = await embedFn(transcriptText.slice(0, 1200));
        budgetGuard.settle({ reservationId: embReserve.reservationId, usage: embRes?.usage || null });
        settled = true;
      } catch {
        if (!settled) budgetGuard.settle({ reservationId: embReserve.reservationId });
      }
    }

    const resolution = index.resolveMeetingContext({
      sessionId,
      meetingTitle,
      attendees,
      recentText: transcriptText,
      pinnedClient
    });

    const allowWorkspaceUntagged = !demo && effectiveConfig.accessScope === 'workspace' &&
      resolution.status === 'unmatched' && index.hasUntaggedNotes();

    if (resolution.status === 'ambiguous' || (resolution.status === 'unmatched' && !allowWorkspaceUntagged)) {
      return {
        ok: true,
        status: resolution.status,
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
      query: transcriptText,
      recentText: transcriptText,
      client: allowWorkspaceUntagged ? null : resolution.client,
      mode: command.notionMode || 'auto',
      limit: command.notionLimit || 5,
      requireClientWhenTagged: true,
      excludeTaggedClients: allowWorkspaceUntagged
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
    if (lastErrorCode === 'notion_unauthorized' || index.status().state === 'invalidated') {
      return { ok: false, code: 'notion_unauthorized', items: [], conflicts: [] };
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

  return {
    status,
    reloadConfig,
    setPinnedClient,
    testConnection,
    sync,
    resolveContextForPrompt,
    searchManual,
    getIndexVersion: () => index.status().indexVersion,
    clear
  };
}
