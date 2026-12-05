/**
 * FF-172 / FF-173 / REQ-N01 / REQ-N02 / REQ-N11:
 * Strictly READ-ONLY Notion REST API v1 client.
 * Enforces allowlisted source IDs, read-only verbs (GET or /query only), 401/403 fail-closed,
 * pagination, retry/backoff on 429, and never logs API tokens or raw user content.
 */
import { normalizeNotionId } from './notion-config.mjs';
import { normalizeNotionPageToNote, extractRichTextPlain, collectRelationIdsFromPage } from './fireflies-note-parser.mjs';
import { setTimeout as delay } from 'node:timers/promises';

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

export function createNotionClient({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 12000,
  sleep = defaultSleep,
  maxRetries429 = 4,
  maxRetriesTransient = 2,
  minRequestIntervalMs = fetchImpl === globalThis.fetch ? 350 : 0
} = {}) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken || trimmedToken.length < 10) {
    throw Error('notion_token_required');
  }
  if (typeof fetchImpl !== 'function') throw TypeError('fetch_required');
  let nextRequestAt = 0;
  let sharedCooldownUntil = 0;
  let gate = Promise.resolve();

  async function waitForSlot(signal) {
    const previous = gate;
    let release;
    gate = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      if (signal?.aborted) throw Error('cancelled');
      const wait = Math.max(0, nextRequestAt - Date.now(), sharedCooldownUntil - Date.now());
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
        sharedCooldownUntil = Math.max(sharedCooldownUntil, Date.now() + waitMs);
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
    const childRefs = [];
    const scan = list => {
      for (const b of list) {
        if (childRefs.length >= limit) {
          if (tracker) tracker.complete = false;
          break;
        }
        if (b?.type === 'child_page') {
          const cid = normalizeNotionId(b.id);
          if (cid && !seenIds.has(cid)) {
            seenIds.add(cid);
            childRefs.push({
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
    return childRefs;
  }

  async function discoverChildPagesFromParentPage(parentPageId, { signal, maxPages = 150 } = {}) {
    const tracker = { count: 0, complete: true };
    const blocks = await listBlockChildren(parentPageId, { signal, depth: 0, maxDepth: 2, maxBlocks: 2500, tracker });
    const seenIds = new Set([normalizeNotionId(parentPageId)]);
    const childRefs = extractChildPageRefs(blocks, { seenIds, limit: maxPages, tracker });
    return { parentBlocks: blocks, childRefs, complete: tracker.complete };
  }

  async function queryDatabasePages(dbId, { signal, maxPages = 150, kind = 'database', editedSince = '' } = {}) {
    const id = normalizeNotionId(dbId);
    const pages = [];
    let cursor = undefined;
    const seenCursors = new Set();
    const isDataSource = kind === 'data_source';
    const path = isDataSource ? `/data_sources/${id}/query` : `/databases/${id}/query`;
    const notionVersion = isDataSource ? NOTION_DATA_SOURCE_VERSION : NOTION_VERSION;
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
    const previews = [];

    for (const src of sources) {
      try {
        if (src.kind === 'database' || src.kind === 'data_source') {
          const isDataSource = src.kind === 'data_source';
          const notionVersion = isDataSource ? NOTION_DATA_SOURCE_VERSION : NOTION_VERSION;
          const basePath = isDataSource ? `/data_sources/${src.id}` : `/databases/${src.id}`;
          const db = await requestJson(basePath, { signal, notionVersion });
          const schemaFields = Object.keys(db?.properties || {});
          const sampleRows = await requestJson(`${basePath}/query`, {
            method: 'POST',
            signal,
            notionVersion,
            body: { page_size: 3 }
          });
          previews.push({
            id: src.id,
            kind: src.kind,
            label: src.label,
            accessible: true,
            schemaFields: schemaFields.slice(0, 20),
            sampleCount: Array.isArray(sampleRows?.results) ? sampleRows.results.length : 0
          });
        } else {
          const page = await requestJson(`/pages/${src.id}`, { signal });
          const disc = await discoverChildPagesFromParentPage(src.id, { signal, maxPages: 10 });
          previews.push({
            id: src.id,
            kind: 'page',
            label: src.label || extractNotionObjectTitle(page) || 'Strona Notion',
            accessible: true,
            childPagesDetected: disc.childRefs.length,
            sampleTitles: disc.childRefs.slice(0, 5).map(c => c.title)
          });
        }
      } catch (err) {
        if (err?.message === 'notion_unauthorized') throw err;
        previews.push({
          id: src.id,
          kind: src.kind,
          label: src.label,
          accessible: false,
          errorCode: err?.message || 'notion_source_error'
        });
      }
    }

    return {
      ok: true,
      botType: String(me?.type || 'bot'),
      sourcesChecked: sources.length,
      previews
    };
  }

  async function resolveRelationTitles(pages, mapping, relationTitles, signal, maxRelationLookups = 30) {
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
      try {
        const relPage = await requestJson(`/pages/${rid}`, { signal });
        const t = extractNotionObjectTitle(relPage);
        if (t) relationTitles.set(rid, t);
      } catch (err) {
        if (err?.message === 'notion_unauthorized' || err?.message === 'cancelled') throw err;
      }
    });
  }

  async function syncAllowlistedNotes({ config, existingUpdatedAt = new Map(), signal, maxPagesPerSource = 2000 } = {}) {
    let truncatedBlocks = 0;
    let truncatedPages = 0;
    const relationTitles = new Map();

    if (config?.accessScope === 'workspace') {
      const { items: allPages, complete: pagesComplete } = await searchWorkspaceObjects({ filterObject: 'page', signal, maxItems: maxPagesPerSource });
      const notes = [];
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

      await resolveRelationTitles(toFetch.map(x => x.p), config.mapping, relationTitles, signal);

      const fetched = await mapWithConcurrency(toFetch, 3, async ({ p, pid }) => {
        if (signal?.aborted) throw Error('cancelled');
        const tracker = { count: 0, complete: true };
        const blocks = await listBlockChildren(pid, { signal, tracker });
        if (!tracker.complete) {
          complete = false;
          truncatedBlocks++;
        }
        return normalizeNotionPageToNote({ page: p, blocksOrMarkdown: blocks, sourceConfig: workspaceSrc, mapping: config.mapping, relationTitles });
      });
      for (const parsed of fetched) {
        if (parsed) notes.push(parsed);
      }
      return {
        ok: true,
        accessScope: 'workspace',
        notes,
        unchangedPageIds,
        complete,
        stats: { truncatedPages, truncatedBlocks }
      };
    }

    const sources = Array.isArray(config?.sources) ? config.sources.filter(s => s.enabled) : [];
    if (sources.length === 0) {
      return { ok: true, notes: [], unchangedPageIds: [], removedSources: false, complete: true, stats: { truncatedPages: 0, truncatedBlocks: 0 } };
    }

    const notes = [];
    const unchangedPageIds = [];
    let complete = true;

    for (const src of sources) {
      if (signal?.aborted) throw Error('cancelled');
      if (src.kind === 'database' || src.kind === 'data_source') {
        const pageResult = await queryDatabasePages(src.id, { signal, maxPages: maxPagesPerSource, kind: src.kind });
        const pages = pageResult.pages;
        if (!pageResult.complete) {
          complete = false;
          truncatedPages++;
        }
        const toFetch = [];
        for (const p of pages) {
          const pid = normalizeNotionId(p.id);
          const updatedAt = String(p.last_edited_time || '');
          if (pid && existingUpdatedAt.get(pid) === updatedAt && updatedAt) {
            unchangedPageIds.push(pid);
            continue;
          }
          if (pid) toFetch.push({ p, pid });
        }
        await resolveRelationTitles(toFetch.map(x => x.p), config.mapping, relationTitles, signal);
        const fetched = await mapWithConcurrency(toFetch, 3, async ({ p, pid }) => {
          if (signal?.aborted) throw Error('cancelled');
          const tracker = { count: 0, complete: true };
          const blocks = await listBlockChildren(pid, { signal, tracker });
          if (!tracker.complete) {
            complete = false;
            truncatedBlocks++;
          }
          return normalizeNotionPageToNote({ page: p, blocksOrMarkdown: blocks, sourceConfig: src, mapping: config.mapping, relationTitles });
        });
        for (const parsed of fetched) {
          if (parsed) notes.push(parsed);
        }
      } else {
        const { parentBlocks, childRefs, complete: childrenComplete } = await discoverChildPagesFromParentPage(src.id, { signal, maxPages: maxPagesPerSource });
        if (!childrenComplete) {
          complete = false;
          truncatedPages++;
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
              if (cachedAt && refEdited && cachedAt === refEdited) {
                return { unchangedId: ref.id, note: null, nestedRefs: [] };
              }
              const fullPage = await requestJson(`/pages/${ref.id}`, { signal });
              const updatedAt = String(fullPage?.last_edited_time || '');
              if (cachedAt && updatedAt && cachedAt === updatedAt) {
                return { unchangedId: ref.id, note: null, nestedRefs: [] };
              }
              const tracker = { count: 0, complete: true };
              const blocks = await listBlockChildren(ref.id, { signal, tracker });
              if (!tracker.complete) {
                complete = false;
                truncatedBlocks++;
              }
              const remainingSlots = Math.max(0, maxPagesPerSource - seenPageIds.size + 1);
              const nestedRefs = pageDepth === 0 && remainingSlots > 0
                ? extractChildPageRefs(blocks, { seenIds: seenPageIds, limit: remainingSlots, tracker })
                : [];
              if (!tracker.complete) {
                complete = false;
                truncatedPages++;
              }
              await resolveRelationTitles([fullPage], config.mapping, relationTitles, signal);
              const parsed = normalizeNotionPageToNote({ page: fullPage, blocksOrMarkdown: blocks, sourceConfig: src, mapping: config.mapping, relationTitles });
              return { unchangedId: null, note: parsed, nestedRefs };
            });
            for (const entry of fetchedChildren) {
              if (entry.unchangedId) unchangedPageIds.push(entry.unchangedId);
              if (entry.note) notes.push(entry.note);
              for (const nr of entry.nestedRefs) nextFrontier.push(nr);
            }
            frontier = nextFrontier;
          }
        } else {
          const parentPage = await requestJson(`/pages/${src.id}`, { signal });
          const updatedAt = String(parentPage?.last_edited_time || '');
          if (existingUpdatedAt.get(src.id) === updatedAt && updatedAt) {
            unchangedPageIds.push(src.id);
          } else {
            await resolveRelationTitles([parentPage], config.mapping, relationTitles, signal);
            const parsed = normalizeNotionPageToNote({ page: parentPage, blocksOrMarkdown: parentBlocks, sourceConfig: src, mapping: config.mapping, relationTitles });
            if (parsed) notes.push(parsed);
          }
        }
      }
    }

    return { ok: true, notes, unchangedPageIds, complete, stats: { truncatedPages, truncatedBlocks } };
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
