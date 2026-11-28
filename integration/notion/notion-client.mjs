/**
 * FF-172 / FF-173 / REQ-N01 / REQ-N02 / REQ-N11:
 * Strictly READ-ONLY Notion REST API v1 client.
 * Enforces allowlisted source IDs, read-only verbs (GET or /query only), 401/403 fail-closed,
 * pagination, retry/backoff on 429, and never logs API tokens or raw user content.
 */
import { normalizeNotionId } from './notion-config.mjs';
import { normalizeNotionPageToNote } from './fireflies-note-parser.mjs';

const NOTION_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const READ_ONLY_POST_RE = /^\/(?:search|(?:databases|data_sources)\/[a-f0-9-]{32,36}\/query)$/i;

function assertReadOnlyRequest(method, path) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET') return;
  if (m === 'POST' && READ_ONLY_POST_RE.test(path)) return;
  throw Error('notion_read_only_violation');
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createNotionClient({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 12000,
  sleep = defaultSleep,
  maxRetries429 = 2
} = {}) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken || trimmedToken.length < 10) {
    throw Error('notion_token_required');
  }
  if (typeof fetchImpl !== 'function') throw TypeError('fetch_required');

  async function requestJson(path, { method = 'GET', body = null, signal } = {}) {
    assertReadOnlyRequest(method, path);
    const url = `${NOTION_BASE}${path}`;
    for (let attempt = 0; attempt <= maxRetries429; attempt++) {
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const effSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          signal: effSig,
          headers: {
            Authorization: `Bearer ${trimmedToken}`,
            'Notion-Version': NOTION_VERSION,
            ...(body ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
      } catch (err) {
        if (timeoutSig.aborted && !signal?.aborted) throw Error('notion_timeout');
        if (signal?.aborted) throw Error('cancelled');
        throw Error('notion_unavailable');
      }

      if (res.status === 401 || res.status === 403) {
        throw Error('notion_unauthorized');
      }
      if (res.status === 404) {
        throw Error('notion_not_found');
      }
      if (res.status === 429) {
        if (attempt >= maxRetries429) throw Error('notion_rate_limited');
        const retrySec = Number.parseFloat(res.headers?.get?.('retry-after') || '1');
        const waitMs = Number.isFinite(retrySec) && retrySec > 0 ? Math.min(4000, Math.round(retrySec * 1000)) : 500;
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        throw Error('notion_request_failed');
      }
      const rawText = await res.text();
      if (rawText.length > 2_000_000) throw Error('notion_oversized_response');
      return JSON.parse(rawText);
    }
    throw Error('notion_unavailable');
  }

  async function listBlockChildren(blockId, { signal, depth = 0, maxDepth = 3, maxBlocks = 250, collected = 0 } = {}) {
    const id = normalizeNotionId(blockId);
    if (!id) return [];
    const blocks = [];
    let cursor = undefined;
    let totalCount = collected;

    do {
      const qs = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : '?page_size=100';
      const data = await requestJson(`/blocks/${id}/children${qs}`, { signal });
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const blk of results) {
        if (totalCount >= maxBlocks) break;
        totalCount++;
        if (blk.has_children && blk.type !== 'child_page' && blk.type !== 'child_database' && depth < maxDepth) {
          blk.children = await listBlockChildren(blk.id, {
            signal,
            depth: depth + 1,
            maxDepth,
            maxBlocks,
            collected: totalCount
          });
        }
        blocks.push(blk);
      }
      cursor = data?.has_more && totalCount < maxBlocks ? data.next_cursor : undefined;
    } while (cursor);

    return blocks;
  }

  async function discoverChildPagesFromParentPage(parentPageId, { signal, maxPages = 150 } = {}) {
    const blocks = await listBlockChildren(parentPageId, { signal, depth: 0, maxDepth: 2, maxBlocks: 500 });
    const childRefs = [];
    const scan = list => {
      for (const b of list) {
        if (childRefs.length >= maxPages) break;
        if (b?.type === 'child_page') {
          childRefs.push({
            id: normalizeNotionId(b.id),
            title: String(b.child_page?.title || ''),
            last_edited_time: String(b.last_edited_time || '')
          });
        }
        if (Array.isArray(b?.children)) scan(b.children);
      }
    };
    scan(blocks);
    return { parentBlocks: blocks, childRefs };
  }

  async function queryDatabasePages(dbId, { signal, maxPages = 150 } = {}) {
    const id = normalizeNotionId(dbId);
    const pages = [];
    let cursor = undefined;
    do {
      const data = await requestJson(`/databases/${id}/query`, {
        method: 'POST',
        signal,
        body: {
          page_size: 100,
          sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
          ...(cursor ? { start_cursor: cursor } : {})
        }
      });
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const p of results) {
        if (pages.length >= maxPages) break;
        pages.push(p);
      }
      cursor = data?.has_more && pages.length < maxPages ? data.next_cursor : undefined;
    } while (cursor);
    return pages;
  }

  async function mapWithConcurrency(items, concurrency, fn) {
    const out = new Array(items.length);
    let cursorIdx = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, items.length)) }, async () => {
      while (cursorIdx < items.length) {
        const idx = cursorIdx++;
        out[idx] = await fn(items[idx], idx);
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function searchWorkspaceObjects({ filterObject = '', signal, maxItems = 200 } = {}) {
    const found = [];
    let cursor = undefined;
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
      cursor = data?.has_more && found.length < maxItems ? data.next_cursor : undefined;
    } while (cursor);
    return found;
  }

  async function testConnection({ config, signal } = {}) {
    const me = await requestJson('/users/me', { signal });
    if (config?.accessScope === 'workspace') {
      const visible = await searchWorkspaceObjects({ signal, maxItems: 25 });
      let pagesDetected = 0;
      let databasesDetected = 0;
      const sampleTitles = [];
      for (const item of visible) {
        if (item?.object === 'page') pagesDetected++;
        else databasesDetected++;
        if (sampleTitles.length < 6) {
          const parsedMeta = normalizeNotionPageToNote({ page: item, blocksOrMarkdown: [], mapping: config?.mapping });
          if (parsedMeta?.title) sampleTitles.push(parsedMeta.title);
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
          const db = await requestJson(`/databases/${src.id}`, { signal });
          const schemaFields = Object.keys(db?.properties || {});
          const sampleRows = await requestJson(`/databases/${src.id}/query`, {
            method: 'POST',
            signal,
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
            label: src.label || page?.properties?.title?.title?.[0]?.plain_text || 'Strona Notion',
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

  async function syncAllowlistedNotes({ config, existingUpdatedAt = new Map(), signal, maxPagesPerSource = 200 } = {}) {
    if (config?.accessScope === 'workspace') {
      const allPages = await searchWorkspaceObjects({ filterObject: 'page', signal, maxItems: maxPagesPerSource });
      const notes = [];
      const unchangedPageIds = [];
      const toFetch = [];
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

      const fetched = await mapWithConcurrency(toFetch, 3, async ({ p, pid }) => {
        if (signal?.aborted) throw Error('cancelled');
        const blocks = await listBlockChildren(pid, { signal });
        return normalizeNotionPageToNote({ page: p, blocksOrMarkdown: blocks, sourceConfig: workspaceSrc, mapping: config.mapping });
      });
      for (const parsed of fetched) {
        if (parsed) notes.push(parsed);
      }
      return { ok: true, accessScope: 'workspace', notes, unchangedPageIds };
    }

    const sources = Array.isArray(config?.sources) ? config.sources.filter(s => s.enabled) : [];
    if (sources.length === 0) {
      return { ok: true, notes: [], unchangedPageIds: [], removedSources: false };
    }

    const notes = [];
    const unchangedPageIds = [];

    for (const src of sources) {
      if (signal?.aborted) throw Error('cancelled');
      if (src.kind === 'database' || src.kind === 'data_source') {
        const pages = await queryDatabasePages(src.id, { signal, maxPages: maxPagesPerSource });
        for (const p of pages) {
          const pid = normalizeNotionId(p.id);
          const updatedAt = String(p.last_edited_time || '');
          if (pid && existingUpdatedAt.get(pid) === updatedAt && updatedAt) {
            unchangedPageIds.push(pid);
            continue;
          }
          const blocks = await listBlockChildren(pid, { signal });
          const parsed = normalizeNotionPageToNote({ page: p, blocksOrMarkdown: blocks, sourceConfig: src, mapping: config.mapping });
          if (parsed) notes.push(parsed);
        }
      } else {
        const parentPage = await requestJson(`/pages/${src.id}`, { signal });
        const { parentBlocks, childRefs } = await discoverChildPagesFromParentPage(src.id, { signal, maxPages: maxPagesPerSource });
        if (childRefs.length > 0) {
          for (const ref of childRefs) {
            if (signal?.aborted) throw Error('cancelled');
            const cachedAt = existingUpdatedAt.get(ref.id);
            const fullPage = await requestJson(`/pages/${ref.id}`, { signal });
            const updatedAt = String(fullPage?.last_edited_time || '');
            if (cachedAt && updatedAt && cachedAt === updatedAt) {
              unchangedPageIds.push(ref.id);
              continue;
            }
            const blocks = await listBlockChildren(ref.id, { signal });
            const parsed = normalizeNotionPageToNote({ page: fullPage, blocksOrMarkdown: blocks, sourceConfig: src, mapping: config.mapping });
            if (parsed) notes.push(parsed);
          }
        } else {
          const updatedAt = String(parentPage?.last_edited_time || '');
          if (existingUpdatedAt.get(src.id) === updatedAt && updatedAt) {
            unchangedPageIds.push(src.id);
          } else {
            const parsed = normalizeNotionPageToNote({ page: parentPage, blocksOrMarkdown: parentBlocks, sourceConfig: src, mapping: config.mapping });
            if (parsed) notes.push(parsed);
          }
        }
      }
    }

    return { ok: true, notes, unchangedPageIds };
  }

  return {
    requestJson,
    testConnection,
    syncAllowlistedNotes
  };
}
