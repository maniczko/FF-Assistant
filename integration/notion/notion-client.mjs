/**
 * FF-172 / FF-173 / REQ-N01 / REQ-N02 / REQ-N11:
 * Strictly READ-ONLY Notion REST API v1 client.
 * Enforces allowlisted source IDs, read-only verbs (GET or /query only), 401/403 fail-closed,
 * pagination, retry/backoff on 429, and never logs API tokens or raw user content.
 */
import { DEFAULT_FIELD_MAPPING, normalizeNotionId } from './notion-config.mjs';
import { normalizeNotionPageToNote, extractRichTextPlain, collectRelationIdsFromPage } from './fireflies-note-parser.mjs';
import { isSafeNotionUrl } from './notion-privacy.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const ORIGIN_URL_PROP_RE = /^(?:orygina[łl]|original|źr[oó]d[łl]o|source|pe[łl]na\s*notatka|notatka\s*źr[oó]d[łl]owa|link\s*do\s*notatki|source\s*url|original\s*url|transcript|meeting\s*note)$/i;
const NOTION_PAGE_ID_IN_PATH_RE = /([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})(?:\/)?$/i;
const STUB_BODY_MAX_CHARS = 450;

export function extractOriginNotionPageId(page) {
  const props = page?.properties;
  if (!props || typeof props !== 'object') return '';
  const selfId = normalizeNotionId(page?.id || '');
  const extractIdFromSafeUrl = (rawUrl) => {
    if (!isSafeNotionUrl(rawUrl)) return '';
    try {
      const parsed = new URL(rawUrl.trim());
      const m = NOTION_PAGE_ID_IN_PATH_RE.exec(parsed.pathname);
      if (!m) return '';
      const targetId = normalizeNotionId(m[1]);
      return targetId && targetId !== selfId ? targetId : '';
    } catch {
      return '';
    }
  };
  let fallbackUrl = '';
  let urlPropCount = 0;
  for (const [key, val] of Object.entries(props)) {
    if (!val || val.type !== 'url' || typeof val.url !== 'string' || !val.url.trim()) continue;
    urlPropCount += 1;
    if (ORIGIN_URL_PROP_RE.test(key.trim())) {
      const id = extractIdFromSafeUrl(val.url);
      if (id) return id;
    } else if (!fallbackUrl) {
      fallbackUrl = val.url;
    }
  }
  // Fallback: if a catalog stub has exactly one URL property and it points to a Notion page
  if (urlPropCount === 1 && fallbackUrl) {
    return extractIdFromSafeUrl(fallbackUrl);
  }
  return '';
}

function estimateBlocksTextLength(blocks) {
  let total = 0;
  const walk = (list) => {
    if (!Array.isArray(list)) return;
    for (const b of list) {
      if (!b || typeof b !== 'object') continue;
      const payload = b[b.type];
      if (Array.isArray(payload?.rich_text)) {
        total += extractRichTextPlain(payload.rich_text).trim().length;
      }
      if (Array.isArray(b.children) && total < STUB_BODY_MAX_CHARS) walk(b.children);
      if (total >= STUB_BODY_MAX_CHARS) return;
    }
  };
  walk(blocks);
  return total;
}

const NOTION_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const NOTION_DATA_SOURCE_VERSION = '2025-09-03';
const READ_ONLY_POST_RE = /^\/(?:search|(?:databases|data_sources)\/[a-f0-9-]{32,36}\/query)$/i;

function assertReadOnlyRequest(method, path) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET') return;
  if (m === 'POST' && READ_ONLY_POST_RE.test(path)) return;
  throw Error('notion_read_only_violation');
}

async function defaultSleep(ms, signal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (err) {
    if (signal?.aborted) throw Error('cancelled');
    throw err;
  }
}

function extractNotionObjectTitle(item) {
  if (!item || typeof item !== 'object') return '';
  if (Array.isArray(item.title)) {
    const t = extractRichTextPlain(item.title).trim();
    if (t) return t;
  }
  const meta = normalizeNotionPageToNote({ page: item, blocksOrMarkdown: [] });
  return String(meta?.title || '').trim();
}

function assertPaginationCursor(data, seenCursors) {
  if (!data?.has_more) return;
  if (!data.next_cursor || seenCursors.has(data.next_cursor)) {
    throw Error('notion_invalid_pagination');
  }
  seenCursors.add(data.next_cursor);
}

function suggestMappingFromSchema(schemaFields = []) {
  const fields = Array.isArray(schemaFields) ? schemaFields.filter(Boolean) : [];
  if (fields.length === 0) return null;
  const pick = aliases => {
    for (const alias of aliases) {
      const hit = fields.find(f => f.trim().toLowerCase() === alias);
      if (hit) return hit;
    }
    return '';
  };
  const clientAliases = DEFAULT_FIELD_MAPPING.client.toLowerCase().split('|').concat(['kontrahent', 'konto', 'company']);
  const projectAliases = DEFAULT_FIELD_MAPPING.project.toLowerCase().split('|').concat(['temat', 'obszar']);
  const dateAliases = DEFAULT_FIELD_MAPPING.date.toLowerCase().split('|').concat(['data spotkania', 'kiedy']);
  const suggested = {
    client: pick(clientAliases),
    project: pick(projectAliases),
    date: pick(dateAliases)
  };
  return (suggested.client || suggested.project || suggested.date) ? suggested : null;
}

export function createNotionClient({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 12000,
  sleep = defaultSleep,
  maxRetries429 = 4,
  maxRetriesTransient = 2,
  minRequestIntervalMs = fetchImpl === globalThis.fetch ? 260 : 0,
  sharedCooldown = null
} = {}) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken || trimmedToken.length < 10) {
    throw Error('notion_token_required');
  }
  if (typeof fetchImpl !== 'function') throw TypeError('fetch_required');
  let nextRequestAt = 0;
  const cooldownState = sharedCooldown && typeof sharedCooldown === 'object' ? sharedCooldown : { until: 0 };
  if (!Number.isFinite(cooldownState.until)) cooldownState.until = 0;
  let gate = Promise.resolve();

  async function waitForSlot(signal) {
    const previous = gate;
    let release;
    gate = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      if (signal?.aborted) throw Error('cancelled');
      const wait = Math.max(0, nextRequestAt - Date.now(), cooldownState.until - Date.now());
      if (wait > 0) await sleep(wait, signal);
      if (signal?.aborted) throw Error('cancelled');
      nextRequestAt = Date.now() + minRequestIntervalMs;
    } finally {
      release();
    }
  }

  const TRANSIENT_HTTP_STATUSES = new Set([500, 502, 503, 504]);

  async function requestJson(path, { method = 'GET', body = null, signal, notionVersion = NOTION_VERSION } = {}) {
    assertReadOnlyRequest(method, path);
    const url = `${NOTION_BASE}${path}`;
    let rateLimitAttempt = 0;
    let transientAttempt = 0;
    const maxLoop = Math.max(1, maxRetries429 + maxRetriesTransient + 1);
    for (let iter = 0; iter < maxLoop; iter++) {
      await waitForSlot(signal);
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const effSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          signal: effSig,
          headers: {
            Authorization: `Bearer ${trimmedToken}`,
            'Notion-Version': notionVersion,
            ...(body ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
      } catch (err) {
        if (signal?.aborted) throw Error('cancelled');
        const errCode = timeoutSig.aborted ? 'notion_timeout' : 'notion_unavailable';
        if (transientAttempt < maxRetriesTransient) {
          transientAttempt++;
          const waitMs = fetchImpl === globalThis.fetch ? 250 * (2 ** (transientAttempt - 1)) : 1;
          await sleep(waitMs, signal);
          if (signal?.aborted) throw Error('cancelled');
          continue;
        }
        throw Error(errCode);
      }

      if (res.status === 401 || res.status === 403) {
        throw Error('notion_unauthorized');
      }
      if (res.status === 404) {
        throw Error('notion_not_found');
      }
      if (res.status === 429) {
        if (rateLimitAttempt >= maxRetries429) throw Error('notion_rate_limited');
        rateLimitAttempt++;
        const retrySec = Number.parseFloat(res.headers?.get?.('retry-after') || '1');
        const waitMs = Number.isFinite(retrySec) && retrySec > 0 ? Math.ceil(retrySec * 1000) : 1000 * (2 ** (rateLimitAttempt - 1));
        if (waitMs > 60000) throw Error('notion_rate_limited');
        cooldownState.until = Math.max(cooldownState.until, Date.now() + waitMs);
        await sleep(waitMs, signal);
        if (signal?.aborted) throw Error('cancelled');
        continue;
      }
      if (!res.ok) {
        if (TRANSIENT_HTTP_STATUSES.has(res.status) && transientAttempt < maxRetriesTransient && !signal?.aborted) {
          transientAttempt++;
          const waitMs = fetchImpl === globalThis.fetch ? 250 * (2 ** (transientAttempt - 1)) : 1;
          await sleep(waitMs, signal);
          if (signal?.aborted) throw Error('cancelled');
          continue;
        }
        throw Error('notion_request_failed');
      }
      const rawText = await res.text();
      if (rawText.length > 2_000_000) throw Error('notion_oversized_response');
      return JSON.parse(rawText);
    }
    throw Error('notion_unavailable');
  }

  async function listBlockChildren(blockId, { signal, depth = 0, maxDepth = 3, maxBlocks = 250, tracker = { count: 0, complete: true } } = {}) {
    const id = normalizeNotionId(blockId);
    if (!id) return [];
    const blocks = [];
    let cursor = undefined;
    const seenCursors = new Set();

    do {
      const qs = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : '?page_size=100';
      const data = await requestJson(`/blocks/${id}/children${qs}`, { signal });
      const results = Array.isArray(data?.results) ? data.results : [];
      const childJobs = [];
      for (const blk of results) {
        if (tracker.count >= maxBlocks) {
          tracker.complete = false;
          break;
        }
        tracker.count++;
        if (blk.has_children && blk.type !== 'child_page' && blk.type !== 'child_database' && depth < maxDepth) {
          childJobs.push({ blk, targetId: blk.id, ignoreNonAuth: false });
        } else if (blk.type === 'synced_block' && blk.synced_block?.synced_from?.block_id && depth < maxDepth) {
          childJobs.push({ blk, targetId: blk.synced_block.synced_from.block_id, ignoreNonAuth: true });
        } else if (blk.has_children && blk.type !== 'child_page' && blk.type !== 'child_database' && depth >= maxDepth) {
          tracker.complete = false;
        }
        blocks.push(blk);
      }
      if (childJobs.length > 0) {
        await mapWithConcurrency(childJobs, 3, async job => {
          if (signal?.aborted) throw Error('cancelled');
          if (tracker.count >= maxBlocks) {
            tracker.complete = false;
            return;
          }
          try {
            job.blk.children = await listBlockChildren(job.targetId, {
              signal,
              depth: depth + 1,
              maxDepth,
              maxBlocks,
              tracker
            });
          } catch (err) {
            if (!job.ignoreNonAuth || err?.message === 'notion_unauthorized' || err?.message === 'cancelled') throw err;
          }
        });
      }
      assertPaginationCursor(data, seenCursors);
      if (data?.has_more && tracker.count >= maxBlocks) tracker.complete = false;
      cursor = data?.has_more && tracker.count < maxBlocks ? data.next_cursor : undefined;
    } while (cursor);

    return blocks;
  }

  function extractChildPageRefs(blocks, { seenIds, limit, tracker }) {
    const allRefs = [];
    const localSeen = new Set();
    const scan = list => {
      for (const b of list) {
        if (b?.type === 'child_page') {
          const cid = normalizeNotionId(b.id);
          if (cid && !seenIds.has(cid) && !localSeen.has(cid)) {
            localSeen.add(cid);
            allRefs.push({
              id: cid,
              title: String(b.child_page?.title || ''),
              last_edited_time: String(b.last_edited_time || '')
            });
          }
        }
        if (Array.isArray(b?.children)) scan(b.children);
      }
    };
    scan(blocks);
    // Notion returns child_page blocks in top-to-bottom creation order (often oldest first).
    // Sort newest-edited first so Stage-1 / capped syncs always prioritize the latest meetings.
    allRefs.sort((a, b) => {
      const ta = a.last_edited_time;
      const tb = b.last_edited_time;
      if (ta && tb) return tb.localeCompare(ta);
      if (tb) return 1;
      if (ta) return -1;
      return 0;
    });
    const cap = Math.max(0, Number(limit) || 0);
    const limited = allRefs.length > cap ? allRefs.slice(0, cap) : allRefs;
    if (allRefs.length > cap && tracker) tracker.complete = false;
    for (const ref of limited) seenIds.add(ref.id);
    return limited;
  }

  async function discoverChildPagesFromParentPage(parentPageId, { signal, maxPages = 150 } = {}) {
    const tracker = { count: 0, complete: true };
    const blocks = await listBlockChildren(parentPageId, { signal, depth: 0, maxDepth: 2, maxBlocks: 2500, tracker });
    const seenIds = new Set([normalizeNotionId(parentPageId)]);
    const childRefs = extractChildPageRefs(blocks, { seenIds, limit: maxPages, tracker });
    return { parentBlocks: blocks, childRefs, complete: tracker.complete };
  }

  async function querySingleEndpoint(path, notionVersion, { signal, maxPages = 150, editedSince = '' } = {}) {
    const pages = [];
    let cursor = undefined;
    const seenCursors = new Set();
    do {
      const data = await requestJson(path, {
        method: 'POST',
        signal,
        notionVersion,
        body: {
          page_size: Math.min(100, Math.max(1, maxPages - pages.length)),
          sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
          ...(editedSince ? { filter: { timestamp: 'last_edited_time', last_edited_time: { on_or_after: editedSince } } } : {}),
          ...(cursor ? { start_cursor: cursor } : {})
        }
      });
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const p of results) {
        if (pages.length >= maxPages) break;
        pages.push(p);
      }
      assertPaginationCursor(data, seenCursors);
      if (data?.has_more && pages.length >= maxPages) return { pages, complete: false };
      cursor = data?.has_more ? data.next_cursor : undefined;
    } while (cursor);
    return { pages, complete: true };
  }

  async function queryDatabasePages(dbId, { signal, maxPages = 150, kind = 'database', editedSince = '' } = {}) {
    const id = normalizeNotionId(dbId);
    if (kind === 'data_source') {
      return querySingleEndpoint(`/data_sources/${id}/query`, NOTION_DATA_SOURCE_VERSION, { signal, maxPages, editedSince });
    }
    try {
      return await querySingleEndpoint(`/databases/${id}/query`, NOTION_VERSION, { signal, maxPages, editedSince });
    } catch (primaryErr) {
      if (primaryErr?.message !== 'notion_not_found' && primaryErr?.message !== 'notion_request_failed') {
        throw primaryErr;
      }
      // Notion API 2025-09-03 databases expose child data_sources[], or caller may have supplied a data_source ID directly.
      let dbMeta = null;
      try {
        dbMeta = await requestJson(`/databases/${id}`, { signal, notionVersion: NOTION_DATA_SOURCE_VERSION });
      } catch (metaErr) {
        if (metaErr?.message === 'notion_unauthorized' || metaErr?.message === 'cancelled') throw metaErr;
      }
      const dataSources = Array.isArray(dbMeta?.data_sources) ? dbMeta.data_sources : [];
      if (dataSources.length > 0) {
        const merged = [];
        const seenPageIds = new Set();
        let complete = true;
        for (const ds of dataSources) {
          const dsId = normalizeNotionId(ds?.id);
          if (!dsId) continue;
          const remaining = Math.max(0, maxPages - merged.length);
          if (remaining === 0) {
            complete = false;
            break;
          }
          const part = await querySingleEndpoint(`/data_sources/${dsId}/query`, NOTION_DATA_SOURCE_VERSION, { signal, maxPages: remaining, editedSince });
          if (!part.complete) complete = false;
          for (const p of part.pages) {
            const pid = normalizeNotionId(p?.id);
            if (!pid || seenPageIds.has(pid)) continue;
            seenPageIds.add(pid);
            merged.push(p);
          }
        }
        return { pages: merged, complete };
      }
      try {
        return await querySingleEndpoint(`/data_sources/${id}/query`, NOTION_DATA_SOURCE_VERSION, { signal, maxPages, editedSince });
      } catch (dsErr) {
        if (dsErr?.message === 'notion_unauthorized' || dsErr?.message === 'cancelled') throw dsErr;
        throw primaryErr;
      }
    }
  }

  async function mapWithConcurrency(items, concurrency, fn) {
    const out = new Array(items.length);
    let cursorIdx = 0;
    let stopped = false;
    const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, items.length)) }, async () => {
      while (!stopped && cursorIdx < items.length) {
        const idx = cursorIdx++;
        try {
          out[idx] = await fn(items[idx], idx);
        } catch (err) {
          stopped = true;
          throw err;
        }
      }
    });
    const results = await Promise.allSettled(workers);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return out;
  }

  async function searchWorkspaceObjects({ filterObject = '', signal, maxItems = 200 } = {}) {
    const found = [];
    let cursor = undefined;
    const seenCursors = new Set();
    do {
      const body = {
        page_size: Math.min(100, Math.max(1, maxItems - found.length)),
        sort: { timestamp: 'last_edited_time', direction: 'descending' },
        ...(filterObject ? { filter: { property: 'object', value: filterObject } } : {}),
        ...(cursor ? { start_cursor: cursor } : {})
      };
      const data = await requestJson('/search', { method: 'POST', signal, body });
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const item of results) {
        if (found.length >= maxItems) break;
        if (item?.archived || item?.in_trash) continue;
        found.push(item);
      }
      assertPaginationCursor(data, seenCursors);
      if (data?.has_more && found.length >= maxItems) return { items: found, complete: false };
      cursor = data?.has_more ? data.next_cursor : undefined;
    } while (cursor);
    return { items: found, complete: true };
  }

  async function discoverSharedSources({ signal, maxItems = 100 } = {}) {
    const { items: rawItems, complete } = await searchWorkspaceObjects({ signal, maxItems });
    const mapped = [];
    const seenIds = new Set();
    for (const item of rawItems) {
      const id = normalizeNotionId(item?.id);
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      const obj = String(item?.object || '').toLowerCase();
      const kind = obj === 'data_source' ? 'data_source' : (obj === 'database' ? 'database' : 'page');
      const title = extractNotionObjectTitle(item) || (kind === 'page' ? 'Strona Notion' : 'Baza Notion');
      mapped.push(Object.freeze({
        id,
        kind,
        title,
        url: typeof item?.url === 'string' ? item.url : '',
        lastEditedTime: String(item?.last_edited_time || '')
      }));
    }
    return { ok: true, complete, items: mapped };
  }

  async function probeDatabasePreview(srcId, candidateKind, fallbackLabel, { signal } = {}) {
    const isDataSource = candidateKind === 'data_source';
    const notionVersion = isDataSource ? NOTION_DATA_SOURCE_VERSION : NOTION_VERSION;
    const basePath = isDataSource ? `/data_sources/${srcId}` : `/databases/${srcId}`;
    try {
      const db = await requestJson(basePath, { signal, notionVersion });
      const sampleRows = await requestJson(`${basePath}/query`, {
        method: 'POST',
        signal,
        notionVersion,
        body: { page_size: 3 }
      });
      const schemaFields = Object.keys(db?.properties || {}).slice(0, 20);
      return {
        id: srcId,
        kind: candidateKind,
        label: fallbackLabel || extractNotionObjectTitle(db) || 'Baza Notion',
        accessible: true,
        schemaFields,
        suggestedMapping: suggestMappingFromSchema(schemaFields),
        sampleCount: Array.isArray(sampleRows?.results) ? sampleRows.results.length : 0
      };
    } catch (err) {
      if (isDataSource || (err?.message !== 'notion_not_found' && err?.message !== 'notion_request_failed')) {
        throw err;
      }
      // Retry via 2025-09-03 database -> child data_sources[] for multi-source databases.
      const dbV2 = await requestJson(`/databases/${srcId}`, { signal, notionVersion: NOTION_DATA_SOURCE_VERSION });
      const dsList = Array.isArray(dbV2?.data_sources) ? dbV2.data_sources : [];
      if (dsList.length === 0) throw err;
      const firstDsId = normalizeNotionId(dsList[0]?.id);
      if (!firstDsId) throw err;
      const dsMeta = await requestJson(`/data_sources/${firstDsId}`, { signal, notionVersion: NOTION_DATA_SOURCE_VERSION });
      const sampleRows = await requestJson(`/data_sources/${firstDsId}/query`, {
        method: 'POST',
        signal,
        notionVersion: NOTION_DATA_SOURCE_VERSION,
        body: { page_size: 3 }
      });
      const schemaFields = Object.keys(dsMeta?.properties || {}).slice(0, 20);
      return {
        id: srcId,
        kind: dsList.length === 1 ? 'data_source' : 'database',
        resolvedDataSourceIds: dsList.map(d => normalizeNotionId(d?.id)).filter(Boolean),
        dataSourceCount: dsList.length,
        label: fallbackLabel || extractNotionObjectTitle(dbV2) || extractNotionObjectTitle(dsMeta) || 'Baza Notion',
        accessible: true,
        schemaFields,
        suggestedMapping: suggestMappingFromSchema(schemaFields),
        sampleCount: Array.isArray(sampleRows?.results) ? sampleRows.results.length : 0
      };
    }
  }

  async function probeSingleSource(src, { signal } = {}) {
    const order = src.kind === 'database'
      ? ['database', 'data_source', 'page']
      : src.kind === 'data_source'
        ? ['data_source', 'database', 'page']
        : ['page', 'database', 'data_source'];
    let firstError = null;
    for (let i = 0; i < order.length; i++) {
      const candidateKind = order[i];
      try {
        let preview;
        if (candidateKind === 'page') {
          const page = await requestJson(`/pages/${src.id}`, { signal });
          const disc = await discoverChildPagesFromParentPage(src.id, { signal, maxPages: 10 });
          preview = {
            id: src.id,
            kind: 'page',
            label: src.label || extractNotionObjectTitle(page) || 'Strona Notion',
            accessible: true,
            childPagesDetected: disc.childRefs.length,
            sampleTitles: disc.childRefs.slice(0, 5).map(c => c.title)
          };
        } else {
          preview = await probeDatabasePreview(src.id, candidateKind, src.label, { signal });
        }
        const detectedKind = preview.kind;
        const kindMismatch = detectedKind !== src.kind;
        return {
          ...preview,
          configuredKind: src.kind,
          detectedKind,
          ...(kindMismatch ? { kindMismatch: true } : {})
        };
      } catch (err) {
        if (err?.message === 'notion_unauthorized' || err?.message === 'cancelled') throw err;
        if (!firstError) firstError = err;
        if (err?.message !== 'notion_not_found' && err?.message !== 'notion_request_failed') break;
      }
    }
    return {
      id: src.id,
      kind: src.kind,
      label: src.label,
      accessible: false,
      errorCode: firstError?.message || 'notion_source_error'
    };
  }

  async function testConnection({ config, signal } = {}) {
    const me = await requestJson('/users/me', { signal });
    if (config?.accessScope === 'workspace') {
      const { items: visible } = await searchWorkspaceObjects({ signal, maxItems: 25 });
      let pagesDetected = 0;
      let databasesDetected = 0;
      const sampleTitles = [];
      for (const item of visible) {
        if (item?.object === 'page') pagesDetected++;
        else databasesDetected++;
        if (sampleTitles.length < 6) {
          const title = extractNotionObjectTitle(item);
          if (title) sampleTitles.push(title);
        }
      }
      return {
        ok: true,
        accessScope: 'workspace',
        botType: String(me?.type || 'bot'),
        sourcesChecked: 1,
        accessibleCount: visible.length,
        pagesDetected,
        databasesDetected,
        previews: [{
          id: 'workspace',
          kind: 'workspace',
          label: 'Całe Notion (Connections)',
          accessible: true,
          accessibleCount: visible.length,
          pagesDetected,
          databasesDetected,
          sampleTitles
        }]
      };
    }

    const sources = Array.isArray(config?.sources) ? config.sources.filter(s => s.enabled) : [];
    const previews = await mapWithConcurrency(sources, 3, src => probeSingleSource(src, { signal }));

    return {
      ok: true,
      botType: String(me?.type || 'bot'),
      sourcesChecked: sources.length,
      previews
    };
  }

  async function resolveRelationTitles(pages, mapping, relationTitles, signal, maxRelationLookups = 120, relationInFlight = null) {
    if (!Array.isArray(pages) || pages.length === 0 || relationTitles.size >= maxRelationLookups) return;
    const toLookup = [];
    const seen = new Set();
    for (const p of pages) {
      for (const rid of collectRelationIdsFromPage(p, mapping)) {
        if (!relationTitles.has(rid) && !seen.has(rid)) {
          seen.add(rid);
          toLookup.push(rid);
          if (relationTitles.size + toLookup.length >= maxRelationLookups) break;
        }
      }
      if (relationTitles.size + toLookup.length >= maxRelationLookups) break;
    }
    if (toLookup.length === 0) return;
    await mapWithConcurrency(toLookup, 3, async rid => {
      if (signal?.aborted) throw Error('cancelled');
      if (relationTitles.has(rid)) return;
      if (relationInFlight?.has(rid)) {
        await relationInFlight.get(rid);
        return;
      }
      const task = (async () => {
        try {
          const relPage = await requestJson(`/pages/${rid}`, { signal });
          const t = extractNotionObjectTitle(relPage);
          if (t) relationTitles.set(rid, t);
        } catch (err) {
          if (err?.message === 'notion_unauthorized' || err?.message === 'cancelled') throw err;
        } finally {
          relationInFlight?.delete(rid);
        }
      })();
      relationInFlight?.set(rid, task);
      await task;
    });
  }

  async function fetchPagesWithBlocks(toFetch, src, { relationTitles, relationInFlight, mapping, signal, maxBlockDepth = 3, maxBlocksPerPage = 250, maxRelationLookups = 120, followOriginLinks = true } = {}) {
    if (!Array.isArray(toFetch) || toFetch.length === 0) {
      return { notes: [], complete: true, truncatedBlocks: 0, originLinksFollowed: 0 };
    }
    await resolveRelationTitles(toFetch.map(x => x.p), mapping, relationTitles, signal, maxRelationLookups, relationInFlight);
    let complete = true;
    let truncatedBlocks = 0;
    let originLinksFollowed = 0;
    const originVisited = new Set(toFetch.map(x => normalizeNotionId(x.pid)).filter(Boolean));
    const fetched = await mapWithConcurrency(toFetch, 4, async ({ p, pid }) => {
      if (signal?.aborted) throw Error('cancelled');
      const tracker = { count: 0, complete: true };
      let blocks = await listBlockChildren(pid, { signal, maxDepth: maxBlockDepth, maxBlocks: maxBlocksPerPage, tracker });
      // When a database catalog row is only a short stub (< 450 chars) pointing via a safe Notion URL
      // property (e.g. "Oryginał" -> app.notion.com/p/<id>), dereference its full body via read-only Notion API.
      if (followOriginLinks && estimateBlocksTextLength(blocks) < STUB_BODY_MAX_CHARS) {
        const originPageId = extractOriginNotionPageId(p);
        if (originPageId && !originVisited.has(originPageId)) {
          originVisited.add(originPageId);
          try {
            const remainingBlocks = Math.min(180, Math.max(20, maxBlocksPerPage - tracker.count));
            const originBlocks = await listBlockChildren(originPageId, {
              signal,
              maxDepth: Math.min(2, maxBlockDepth),
              maxBlocks: remainingBlocks,
              tracker
            });
            if (originBlocks.length > 0) {
              blocks = [...blocks, ...originBlocks];
              originLinksFollowed += 1;
            }
          } catch (originErr) {
            if (originErr?.message === 'cancelled') throw originErr;
            // Access-denied (403 restricted_resource) or missing linked page (404) degrades gracefully to the catalog stub.
          }
        }
      }
      if (!tracker.complete) {
        complete = false;
        truncatedBlocks++;
      }
      return normalizeNotionPageToNote({ page: p, blocksOrMarkdown: blocks, sourceConfig: src, mapping, relationTitles });
    });
    return { notes: fetched.filter(Boolean), complete, truncatedBlocks, originLinksFollowed };
  }

  async function syncAllowlistedNotes({ config, existingUpdatedAt = new Map(), existingChildRefs = null, existingRelationTitles = null, signal, maxPagesPerSource = 2000, maxBlockDepth = 3, maxBlocksPerPage = 250, maxRelationLookups = 120 } = {}) {
    let truncatedBlocks = 0;
    let truncatedPages = 0;
    const relationTitles = existingRelationTitles instanceof Map ? existingRelationTitles : new Map();
    const relationInFlight = new Map();
    const childRefsByParent = new Map();
    const readCachedChildRefs = parentId => {
      if (existingChildRefs instanceof Map) return existingChildRefs.get(parentId) || [];
      if (existingChildRefs && typeof existingChildRefs === 'object' && Array.isArray(existingChildRefs[parentId])) return existingChildRefs[parentId];
      return [];
    };

    if (config?.accessScope === 'workspace') {
      const { items: allPages, complete: pagesComplete } = await searchWorkspaceObjects({ filterObject: 'page', signal, maxItems: maxPagesPerSource });
      const unchangedPageIds = [];
      const toFetch = [];
      let complete = pagesComplete;
      if (!pagesComplete) truncatedPages++;
      const workspaceSrc = { id: 'workspace', label: 'Całe Notion', clientHint: '', projectHint: '' };

      for (const p of allPages) {
        if (signal?.aborted) throw Error('cancelled');
        const pid = normalizeNotionId(p.id);
        if (!pid) continue;
        const updatedAt = String(p.last_edited_time || '');
        if (updatedAt && existingUpdatedAt.get(pid) === updatedAt) {
          unchangedPageIds.push(pid);
          continue;
        }
        toFetch.push({ p, pid });
      }

      const bodyRes = await fetchPagesWithBlocks(toFetch, workspaceSrc, {
        relationTitles,
        relationInFlight,
        mapping: config.mapping,
        signal,
        maxBlockDepth,
        maxBlocksPerPage,
        maxRelationLookups
      });
      if (!bodyRes.complete) complete = false;
      truncatedBlocks += bodyRes.truncatedBlocks;
      return {
        ok: true,
        accessScope: 'workspace',
        notes: bodyRes.notes,
        unchangedPageIds,
        complete,
        stats: { truncatedPages, truncatedBlocks, originLinksFollowed: bodyRes.originLinksFollowed || 0 }
      };
    }

    const sources = Array.isArray(config?.sources) ? config.sources.filter(s => s.enabled) : [];
    if (sources.length === 0) {
      return { ok: true, notes: [], unchangedPageIds: [], removedSources: false, complete: true, stats: { truncatedPages: 0, truncatedBlocks: 0 } };
    }

    const syncOneSource = async src => {
      if (signal?.aborted) throw Error('cancelled');
      const localNotes = [];
      const localUnchanged = [];
      const localChildRefs = [];
      let localComplete = true;
      let localTruncatedPages = 0;
      let localTruncatedBlocks = 0;
      let localOriginLinksFollowed = 0;

      if (src.kind === 'database' || src.kind === 'data_source') {
        const pageResult = await queryDatabasePages(src.id, { signal, maxPages: maxPagesPerSource, kind: src.kind });
        if (!pageResult.complete) {
          localComplete = false;
          localTruncatedPages++;
        }
        const toFetch = [];
        for (const p of pageResult.pages) {
          const pid = normalizeNotionId(p.id);
          const updatedAt = String(p.last_edited_time || '');
          if (pid && existingUpdatedAt.get(pid) === updatedAt && updatedAt) {
            localUnchanged.push(pid);
            continue;
          }
          if (pid) toFetch.push({ p, pid });
        }
        const bodyRes = await fetchPagesWithBlocks(toFetch, src, {
          relationTitles,
          relationInFlight,
          mapping: config.mapping,
          signal,
          maxBlockDepth,
          maxBlocksPerPage,
          maxRelationLookups
        });
        if (!bodyRes.complete) localComplete = false;
        localTruncatedBlocks += bodyRes.truncatedBlocks;
        localOriginLinksFollowed += bodyRes.originLinksFollowed || 0;
        localNotes.push(...bodyRes.notes);
      } else {
        const { parentBlocks, childRefs, complete: childrenComplete } = await discoverChildPagesFromParentPage(src.id, { signal, maxPages: maxPagesPerSource });
        if (!childrenComplete) {
          localComplete = false;
          localTruncatedPages++;
        }
        if (childRefs.length > 0) {
          const seenPageIds = new Set([normalizeNotionId(src.id), ...childRefs.map(r => r.id)]);
          let frontier = childRefs;
          for (let pageDepth = 0; pageDepth < 2 && frontier.length > 0; pageDepth++) {
            const nextFrontier = [];
            const fetchedChildren = await mapWithConcurrency(frontier, 3, async ref => {
              if (signal?.aborted) throw Error('cancelled');
              const cachedAt = existingUpdatedAt.get(ref.id);
              const refEdited = String(ref.last_edited_time || '');
              const reusedNested = pageDepth === 0 ? readCachedChildRefs(ref.id).filter(nr => nr?.id && !seenPageIds.has(nr.id)) : [];
              for (const nr of reusedNested) seenPageIds.add(nr.id);
              if (cachedAt && refEdited && cachedAt === refEdited) {
                if (pageDepth === 0) localChildRefs.push([ref.id, reusedNested]);
                return { unchangedId: ref.id, note: null, nestedRefs: reusedNested };
              }
              const fullPage = await requestJson(`/pages/${ref.id}`, { signal });
              const updatedAt = String(fullPage?.last_edited_time || '');
              if (cachedAt && updatedAt && cachedAt === updatedAt) {
                if (pageDepth === 0) localChildRefs.push([ref.id, reusedNested]);
                return { unchangedId: ref.id, note: null, nestedRefs: reusedNested };
              }
              const tracker = { count: 0, complete: true };
              const blocks = await listBlockChildren(ref.id, { signal, maxDepth: maxBlockDepth, maxBlocks: maxBlocksPerPage, tracker });
              if (!tracker.complete) {
                localComplete = false;
                localTruncatedBlocks++;
              }
              const remainingSlots = Math.max(0, maxPagesPerSource - seenPageIds.size + 1);
              const nestedTracker = { complete: true };
              const nestedRefs = pageDepth === 0 && remainingSlots > 0
                ? extractChildPageRefs(blocks, { seenIds: seenPageIds, limit: remainingSlots, tracker: nestedTracker })
                : [];
              if (pageDepth === 0) localChildRefs.push([ref.id, nestedRefs]);
              if (!nestedTracker.complete) {
                localComplete = false;
                localTruncatedPages++;
              }
              await resolveRelationTitles([fullPage], config.mapping, relationTitles, signal, 120, relationInFlight);
              const parsed = normalizeNotionPageToNote({ page: fullPage, blocksOrMarkdown: blocks, sourceConfig: src, mapping: config.mapping, relationTitles });
              return { unchangedId: null, note: parsed, nestedRefs };
            });
            for (const entry of fetchedChildren) {
              if (entry.unchangedId) localUnchanged.push(entry.unchangedId);
              if (entry.note) localNotes.push(entry.note);
              for (const nr of entry.nestedRefs) nextFrontier.push(nr);
            }
            frontier = nextFrontier;
          }
        } else {
          const parentPage = await requestJson(`/pages/${src.id}`, { signal });
          const updatedAt = String(parentPage?.last_edited_time || '');
          if (existingUpdatedAt.get(src.id) === updatedAt && updatedAt) {
            localUnchanged.push(src.id);
          } else {
            await resolveRelationTitles([parentPage], config.mapping, relationTitles, signal, 120, relationInFlight);
            const parsed = normalizeNotionPageToNote({ page: parentPage, blocksOrMarkdown: parentBlocks, sourceConfig: src, mapping: config.mapping, relationTitles });
            if (parsed) localNotes.push(parsed);
          }
        }
      }

      return {
        notes: localNotes,
        unchangedPageIds: localUnchanged,
        childRefsEntries: localChildRefs,
        complete: localComplete,
        truncatedPages: localTruncatedPages,
        truncatedBlocks: localTruncatedBlocks,
        originLinksFollowed: localOriginLinksFollowed
      };
    };

    const perSourceResults = await mapWithConcurrency(sources, 3, syncOneSource);
    const notes = [];
    const unchangedPageIds = [];
    const seenSyncedPageIds = new Set();
    let complete = true;
    let originLinksFollowed = 0;

    for (const part of perSourceResults) {
      if (!part.complete) complete = false;
      truncatedPages += part.truncatedPages;
      truncatedBlocks += part.truncatedBlocks;
      originLinksFollowed += part.originLinksFollowed || 0;
      for (const [parentId, refs] of part.childRefsEntries) {
        childRefsByParent.set(parentId, refs);
      }
      for (const pid of part.unchangedPageIds) {
        if (!seenSyncedPageIds.has(pid)) {
          seenSyncedPageIds.add(pid);
          unchangedPageIds.push(pid);
        }
      }
      for (const note of part.notes) {
        if (!seenSyncedPageIds.has(note.pageId)) {
          seenSyncedPageIds.add(note.pageId);
          notes.push(note);
        }
      }
    }

    return { ok: true, notes, unchangedPageIds, childRefsByParent, complete, stats: { truncatedPages, truncatedBlocks, originLinksFollowed } };
  }

  return {
    requestJson,
    queryDatabasePages,
    listBlockChildren,
    discoverSharedSources,
    testConnection,
    syncAllowlistedNotes
  };
}
