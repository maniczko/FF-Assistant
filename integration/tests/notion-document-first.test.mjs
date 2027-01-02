import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionService } from '../notion/notion-service.mjs';
import { createNotionKnowledgeIndex, parseDocumentReference } from '../notion/knowledge-index.mjs';
import { normalizeNotionPageToNote } from '../notion/fireflies-note-parser.mjs';
import { createDpapiNotionCacheStore, encodeCachePayload, decodeCachePayload } from '../notion/dpapi-cache-store.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

function makeMockNotionFetch(pagesByDb) {
  return async (url, init = {}) => {
    const u = String(url);
    for (const [dbId, pages] of Object.entries(pagesByDb)) {
      if (u.endsWith(`/databases/${dbId}/query`)) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ results: pages.map(p => p.page), has_more: false })
        };
      }
      for (const p of pages) {
        if (u.includes(`/blocks/${p.page.id}/children`)) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ results: p.blocks, has_more: false })
          };
        }
        for (const blk of p.blocks || []) {
          if (blk.has_children && Array.isArray(blk.children) && u.includes(`/blocks/${blk.id}/children`)) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({ results: blk.children, has_more: false })
            };
          }
        }
      }
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };
}

test('N-DOC-01 & N-DOC-04 & N-DOC-10: parseDocumentReference handles @doc, #section, natural PL/EN, and @A vs @B', () => {
  const r1 = parseDocumentReference('@"Specyfikacja SLA" #Czas_reakcji jaki jest opis?');
  assert.equal(r1.type, 'direct');
  assert.equal(r1.docQuery, 'Specyfikacja SLA');
  assert.equal(r1.sectionQuery, 'Czas reakcji');
  assert.equal(r1.remainingQuery, 'jaki jest opis?');

  const r2 = parseDocumentReference('w dokumencie Procedura wdrozenia jaki jest opis etapu 2?');
  assert.equal(r2.type, 'direct');
  assert.equal(r2.docQuery, 'Procedura wdrozenia');

  const r3 = parseDocumentReference('porównaj @"Oferta v1" vs @"Oferta v2" ceny');
  assert.equal(r3.type, 'compare');
  assert.deepEqual(r3.docs, ['Oferta v1', 'Oferta v2']);
});

test('N-DOC-01..04, 07..10: Document-first lookup, #section, table priority, instant lookup (<50ms, $0), knowledge_base isolation, outline, pinnedDocs, and @A vs @B', async () => {
  const dbClients = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const dbKb = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const pClient1 = '11111111-1111-4111-8111-111111111101';
  const pClient2 = '11111111-1111-4111-8111-111111111102';
  const pKb1 = '22222222-2222-4222-8222-222222222201';
  const pKb2 = '22222222-2222-4222-8222-222222222202';

  let blkSeq = 1;
  const nextUuid = () => `44444444-4444-4444-8444-${String(blkSeq++).padStart(12, '0')}`;
  const makeHeading = (level, text) => ({
    id: nextUuid(),
    type: `heading_${level}`,
    has_children: false,
    [`heading_${level}`]: { rich_text: [{ plain_text: text }] }
  });
  const makePara = text => ({
    id: nextUuid(),
    type: 'paragraph',
    has_children: false,
    paragraph: { rich_text: [{ plain_text: text }] }
  });
  const makeTable = rows => ({
    id: nextUuid(),
    type: 'table',
    has_children: true,
    table: { has_column_header: true },
    children: rows.map(cells => ({
      id: nextUuid(),
      type: 'table_row',
      table_row: { cells: cells.map(c => [{ plain_text: c }]) }
    }))
  });

  const fetchImpl = makeMockNotionFetch({
    [dbClients]: [
      {
        page: {
          id: pClient1, url: 'https://www.notion.so/c1', last_edited_time: '2026-12-20T10:00:00Z',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Oferta Vastint v1' }] },
            Klient: { type: 'select', select: { name: 'Vastint' } },
            Data: { type: 'date', date: { start: '2026-12-10' } }
          }
        },
        blocks: [
          makeHeading(1, 'Warunki handlowe'),
          makeHeading(2, 'Cennik'),
          makePara('Cena bazowa wynosi 45 000 PLN netto za pakiet startowy.')
        ]
      },
      {
        page: {
          id: pClient2, url: 'https://www.notion.so/c2', last_edited_time: '2026-12-21T10:00:00Z',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Oferta Vastint v2' }] },
            Klient: { type: 'select', select: { name: 'Vastint' } },
            Data: { type: 'date', date: { start: '2026-12-21' } }
          }
        },
        blocks: [
          makeHeading(1, 'Warunki handlowe'),
          makeHeading(2, 'Cennik'),
          makePara('Po negocjacjach cena wynosi 42 000 PLN netto z wdrożeniem w lutym.')
        ]
      }
    ],
    [dbKb]: [
      {
        page: {
          id: pKb1, url: 'https://www.notion.so/kb1', last_edited_time: '2026-12-18T10:00:00Z',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Specyfikacja SLA' }] },
            Data: { type: 'date', date: { start: '2026-12-18' } }
          }
        },
        blocks: [
          makeHeading(1, 'Wsparcie techniczne'),
          makeHeading(2, 'Czasy reakcji'),
          makeTable([
            ['Priorytet', 'Opis'],
            ['P1 Krytyczny', 'Reakcja do 15 minut 24/7 i dedykowany inżynier dyżurny.'],
            ['P2 Wysoki', 'Reakcja do 2 godzin w dni robocze.']
          ]),
          makeHeading(2, 'Eskalacja'),
          makePara('Eskalacja poziomu 2 trafia bezpośrednio do architekta systemu.')
        ]
      },
      {
        page: {
          id: pKb2, url: 'https://www.notion.so/kb2', last_edited_time: '2026-12-15T10:00:00Z',
          properties: {
            Name: { type: 'title', title: [{ plain_text: 'Procedura wdrozenia' }] },
            Data: { type: 'date', date: { start: '2026-12-15' } }
          }
        },
        blocks: [
          makeHeading(2, 'Etap 2'),
          makePara('Etap 2 obejmuje konfigurację SSO oraz testy akceptacyjne na środowisku staging.')
        ]
      }
    ]
  });

  const svc = createNotionService({
    token: 'secret_test_token_1234567890',
    config: {
      accessScope: 'allowlist',
      pinnedDocs: ['Specyfikacja SLA'],
      sources: [
        { id: dbClients, kind: 'database', role: 'client_notes', label: 'Spotkania', enabled: true },
        { id: dbKb, kind: 'database', role: 'knowledge_base', label: 'Baza wiedzy', enabled: true }
      ]
    },
    fetchImpl
  });

  const syncRes = await svc.sync();
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.noteCount, 4);

  // N-DOC-02 & N-DOC-08: listTitles puts pinned doc first and filters by query
  const titlesAll = svc.listTitles({ query: '' });
  assert.equal(titlesAll.ok, true);
  assert.equal(titlesAll.items[0].title, 'Specyfikacja SLA');
  assert.equal(titlesAll.items[0].pinned, true);
  const titlesFiltered = svc.listTitles({ query: 'vastint' });
  assert.equal(titlesFiltered.items.length, 2);

  // N-DOC-01 & N-DOC-04: Direct document lookup without pinnedClient
  const directRes = await svc.resolveContextForPrompt({
    queryText: 'w dokumencie Procedura wdrozenia jaki jest opis etapu 2?',
    notionOnly: true,
    command: { useNotion: true }
  });
  assert.equal(directRes.ok, true);
  assert.equal(directRes.status, 'ready');
  assert.equal(directRes.directDocumentMode, true);
  assert.equal(directRes.needsClientPick, false);
  assert.match(directRes.snippets[0].excerpt, /SSO/);

  // N-DOC-03 & N-DOC-04: Instant section lookup ($0, < 50ms) with #section & table row
  const inst = svc.instantLookup({ queryText: '@"Specyfikacja SLA" #"Czasy reakcji" P1 Krytyczny' });
  assert.equal(inst.ok, true);
  assert.equal(inst.status, 'ready');
  assert.equal(inst.mode, 'instant_no_llm');
  assert.match(inst.content, /15 minut/);
  assert.ok(inst.outline.some(h => /Czasy reakcji/.test(h)));
  assert.ok(inst.retrievalMs < 50, `Expected instant lookup < 50ms, got ${inst.retrievalMs}ms`);

  // N-DOC-07: knowledge_base query works with no client pinned AND leaks 0 client_notes
  const kbRes = await svc.resolveContextForPrompt({
    queryText: 'Jak przebiega eskalacja poziomu 2?',
    notionOnly: true,
    command: { useNotion: true }
  });
  assert.equal(kbRes.ok, true);
  assert.equal(kbRes.status, 'ready');
  assert.equal(kbRes.knowledgeBaseMode, true);
  assert.ok(kbRes.snippets.every(s => s.title === 'Specyfikacja SLA'));

  // N-DOC-09: Outline returns full H1>H2 hierarchy and section bodies
  const outline = svc.getDocumentOutline({ pageId: pKb1 });
  assert.equal(outline.ok, true);
  assert.equal(outline.title, 'Specyfikacja SLA');
  assert.ok(outline.sections.some(s => s.headingPath.includes('Wsparcie techniczne > Czasy reakcji')));

  // N-DOC-10: Compare two documents @A vs @B
  const cmp = await svc.resolveContextForPrompt({
    queryText: 'Porównaj @"Oferta Vastint v1" vs @"Oferta Vastint v2" ceny',
    notionOnly: true,
    command: { useNotion: true }
  });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.status, 'ready');
  assert.equal(cmp.comparisonMode, true);
  assert.deepEqual(cmp.comparedDocuments, ['Oferta Vastint v1', 'Oferta Vastint v2']);
  assert.match(cmp.promptContextText, /45 000/);
  assert.match(cmp.promptContextText, /42 000/);

  // N-DOC-08: setPinnedDocs updates status().pinnedDocs
  const pinSt = svc.setPinnedDocs(['Procedura wdrozenia', 'Specyfikacja SLA']);
  assert.deepEqual([...pinSt.pinnedDocs], ['Procedura wdrozenia', 'Specyfikacja SLA']);
});

test('N-DOC-05: encrypted DPAPI cache store hydrates index on restart and invalidates on token change or clear()', async () => {
  const memVault = new Map();
  const codec = {
    async write(p, raw) { memVault.set(p, Buffer.from(raw, 'utf8').toString('base64')); },
    async read(p) { return memVault.has(p) ? Buffer.from(memVault.get(p), 'base64').toString('utf8') : ''; },
    clear(p) { memVault.delete(p); }
  };
  const cachePath = join(tmpdir(), `ff-test-cache-${randomBytes(4).toString('hex')}.dpapi`);
  const cacheStore = createDpapiNotionCacheStore({ filePath: cachePath, codec });
  const dbId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const pid = '33333333-3333-4333-8333-333333333301';
  const fetchImpl = makeMockNotionFetch({
    [dbId]: [{
      page: {
        id: pid, url: 'https://www.notion.so/cached1', last_edited_time: '2026-12-22T10:00:00Z',
        properties: { Name: { type: 'title', title: [{ plain_text: 'Dokument z cache' }] } }
      },
      blocks: [{ id: 'b1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Opis dostępny natychmiast z cache.' }] } }]
    }]
  });
  const cfg = { accessScope: 'allowlist', sources: [{ id: dbId, kind: 'database', role: 'knowledge_base', label: 'KB', enabled: true }] };

  const svc1 = createNotionService({ token: 'secret_tok_aaaaaaaaaaaa', config: cfg, fetchImpl, cacheStore });
  await svc1.sync();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(memVault.has(cachePath), true, 'Cache should be persisted after sync');

  // Restart with same token -> hydrates without calling fetchImpl
  let fetchCalled = 0;
  const svc2 = createNotionService({
    token: 'secret_tok_aaaaaaaaaaaa',
    config: cfg,
    fetchImpl: async () => { fetchCalled++; throw new Error('should not fetch'); },
    cacheStore
  });
  const hyd = await svc2.hydrateFromCache();
  assert.equal(hyd.ok, true);
  assert.equal(hyd.hydrated, true);
  assert.equal(hyd.noteCount, 1);
  assert.equal(fetchCalled, 0);

  // Different token -> fingerprint mismatch -> refuses to hydrate
  const svcWrong = createNotionService({ token: 'secret_tok_bbbbbbbbbbbb', config: cfg, fetchImpl, cacheStore });
  const hydWrong = await svcWrong.hydrateFromCache();
  assert.equal(hydWrong.hydrated, false);

  // Graceful process shutdown clears RAM but preserves encrypted DPAPI cache for fast restart
  svc2.clear({ preserveDiskCache: true });
  assert.equal(svc2.status().noteCount, 0);
  assert.equal(memVault.has(cachePath), true, 'preserveDiskCache=true must keep encrypted disk cache on normal shutdown');

  // Explicit clear() wipes disk cache immediately (logout / security wipe)
  svc2.clear();
  assert.equal(memVault.has(cachePath), false);

  // Gzip compression shrinks large cache payloads and remains backward-compatible with raw UTF-8 JSON
  const largeJson = JSON.stringify({ notes: Array.from({ length: 200 }, (_, i) => ({ id: `p-${i}`, text: 'Pełna treść spotkania z ustaleniami i zadaniami. '.repeat(20) })) });
  const gzBuf = encodeCachePayload(largeJson);
  assert.ok(Buffer.isBuffer(gzBuf) && gzBuf[0] === 0x1f && gzBuf[1] === 0x8b);
  assert.ok(gzBuf.length < Buffer.byteLength(largeJson, 'utf8') / 4, 'gzip should shrink repetitive meeting JSON by >4x');
  assert.equal(decodeCachePayload(gzBuf), largeJson);
  assert.equal(decodeCachePayload(Buffer.from(largeJson, 'utf8')), largeJson, 'legacy uncompressed JSON stays readable');
});
