import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionClient, extractOriginNotionPageId } from '../notion/notion-client.mjs';
import { createNotionService } from '../notion/notion-service.mjs';

const DB_ID = '429e1de1-f67a-81ec-b7bc-fe81a13375bc';
const STUB_ID = '429e1de1-f67a-8185-8781-e9756912ddd4';
const ORIGIN_ID = '430e1de1-f67a-8195-95be-d3c8f6db7092';
const ORIGIN_HEX = ORIGIN_ID.replace(/-/g, '');

test('extractOriginNotionPageId parses safe Notion URLs and blocks SSRF / self-links', () => {
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { 'Oryginał': { type: 'url', url: `https://app.notion.com/p/${ORIGIN_HEX}` } } }),
    ORIGIN_ID
  );
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { Original: { type: 'url', url: `https://www.notion.so/Spotkanie-Test-${ORIGIN_HEX}` } } }),
    ORIGIN_ID
  );
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { Link: { type: 'url', url: `https://team.notion.site/${ORIGIN_ID}` } } }),
    ORIGIN_ID
  );
  // Self-link rejected
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { 'Oryginał': { type: 'url', url: `https://app.notion.com/p/${STUB_ID.replace(/-/g, '')}` } } }),
    ''
  );
  // External / non-HTTPS / SSRF URLs strictly rejected
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { 'Oryginał': { type: 'url', url: `https://evil.example.com/p/${ORIGIN_HEX}` } } }),
    ''
  );
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { 'Oryginał': { type: 'url', url: `http://app.notion.com/p/${ORIGIN_HEX}` } } }),
    ''
  );
  assert.equal(
    extractOriginNotionPageId({ id: STUB_ID, properties: { 'Oryginał': { type: 'url', url: `http://127.0.0.1/p/${ORIGIN_HEX}` } } }),
    ''
  );
});

test('syncAllowlistedNotes dereferences short catalog stub Oryginał URL into full_body chunks and degrades gracefully on 403', async () => {
  const calls = [];
  const jsonRes = (obj, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(obj),
    json: async () => obj
  });
  const makeFetch = ({ originStatus = 200, stubBodyLen = 120 } = {}) => async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes(`/databases/${DB_ID}/query`)) {
      return jsonRes({
        has_more: false,
        results: [{
          id: STUB_ID,
          url: `https://app.notion.com/p/${STUB_ID.replace(/-/g, '')}`,
          last_edited_time: '2026-12-10T10:00:00.000Z',
          properties: {
            Notatka: { type: 'title', title: [{ plain_text: 'Spotkanie Testowe Klienta' }] },
            Klient: { type: 'select', select: { name: 'AlphaClient' } },
            'Data w tytule': { type: 'date', date: { start: '2026-12-10' } },
            'Oryginał': { type: 'url', url: `https://app.notion.com/p/${ORIGIN_HEX}` }
          }
        }]
      });
    }
    if (u.includes(`/blocks/${STUB_ID}/children`)) {
      return jsonRes({
        has_more: false,
        results: [{
          id: 'b-stub-1',
          type: 'paragraph',
          has_children: false,
          paragraph: { rich_text: [{ plain_text: 'Krótki wpis katalogowy. '.repeat(Math.max(1, Math.ceil(stubBodyLen / 24))) }] }
        }]
      });
    }
    if (u.includes(`/blocks/${ORIGIN_ID}/children`)) {
      if (originStatus !== 200) {
        return jsonRes({ code: 'restricted_resource' }, originStatus);
      }
      return jsonRes({
        has_more: false,
        results: [
          { id: 'b-o-1', type: 'heading_2', has_children: false, heading_2: { rich_text: [{ plain_text: 'Kluczowe decyzje' }] } },
          { id: 'b-o-2', type: 'bulleted_list_item', has_children: false, bulleted_list_item: { rich_text: [{ plain_text: 'Zatwierdzono budżet 145 000 PLN i harmonogram odbioru na 18 stycznia.' }] } },
          { id: 'b-o-3', type: 'heading_2', has_children: false, heading_2: { rich_text: [{ plain_text: 'Otwarte ryzyka' }] } },
          { id: 'b-o-4', type: 'bulleted_list_item', has_children: false, bulleted_list_item: { rich_text: [{ plain_text: 'Wymagana akceptacja bezpieczeństwa sieci przed wdrożeniem produkcyjnym.' }] } }
        ]
      });
    }
    return jsonRes({}, 404);
  };

  const config = {
    accessScope: 'allowlist',
    sources: [{ id: DB_ID, kind: 'database', enabled: true, label: 'Spotkania Fireflies' }]
  };

  // 1. Short catalog stub follows Oryginał -> upgrades note to full_body and indexes full decisions
  const svc = createNotionService({ token: 'ntn_test_token_only', config, fetchImpl: makeFetch({ originStatus: 200 }) });
  const syncRes = await svc.sync({ force: true });
  assert.equal(syncRes.ok, true);
  const cov = svc.auditCoverage({ client: 'AlphaClient' });
  assert.equal(cov.totalNotes, 1);
  assert.equal(cov.fullBodyCount, 1, 'stub note upgraded to full_body via Oryginał dereference');
  assert.equal(cov.summaryOnlyCount, 0);
  svc.setPinnedClient('AlphaClient');
  const ctx = await svc.resolveContextForPrompt({ query: 'jaki budżet zatwierdzono?', client: 'AlphaClient', notionOnly: true, autoSync: false });
  assert.ok(ctx.snippets.some(s => String(s.text || s.excerpt || '').includes('145 000 PLN')));

  // 2. 403 on linked origin page degrades gracefully without failing sync
  const client403 = createNotionClient({ token: 'ntn_test_token_only', fetchImpl: makeFetch({ originStatus: 403 }) });
  const res403 = await client403.syncAllowlistedNotes({ config });
  assert.equal(res403.ok, true);
  assert.equal(res403.notes.length, 1);
  assert.equal(res403.stats.originLinksFollowed, 0);

  // 3. Long note (>= 450 chars) does NOT waste extra API calls dereferencing Oryginał
  calls.length = 0;
  const clientLong = createNotionClient({ token: 'ntn_test_token_only', fetchImpl: makeFetch({ originStatus: 200, stubBodyLen: 600 }) });
  const resLong = await clientLong.syncAllowlistedNotes({ config });
  assert.equal(resLong.stats.originLinksFollowed, 0);
  assert.ok(!calls.some(u => u.includes(ORIGIN_ID)), 'no extra origin API call for already-full notes');
});

test('parent-page discovery prioritizes newest child_page blocks when maxPagesPerSource caps Stage-1 sync', async () => {
  const PARENT_ID = '416e1de1-f67a-8003-bce0-ff431967e1d3';
  const OLD_ID = '416e1de1-f67a-8001-0000-000000000001';
  const MID_ID = '416e1de1-f67a-8001-0000-000000000002';
  const NEW_ID = '416e1de1-f67a-8001-0000-000000000003';
  const NEWEST_ID = '416e1de1-f67a-8001-0000-000000000004';
  const metaById = {
    [OLD_ID]: { title: 'Spotkanie 2026-12-01', edited: '2026-12-01T09:00:00.000Z' },
    [MID_ID]: { title: 'Spotkanie 2026-12-15', edited: '2026-12-15T09:00:00.000Z' },
    [NEW_ID]: { title: 'Spotkanie 2027-01-01', edited: '2027-01-01T14:00:00.000Z' },
    [NEWEST_ID]: { title: 'Spotkanie 2027-01-02', edited: '2027-01-02T09:30:00.000Z' }
  };
  const jsonRes = (obj, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(obj),
    json: async () => obj
  });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes(`/blocks/${PARENT_ID}/children`)) {
      // Notion returns child pages oldest-first (top-to-bottom creation order)
      return jsonRes({
        has_more: false,
        results: [OLD_ID, MID_ID, NEW_ID, NEWEST_ID].map(id => ({
          id,
          type: 'child_page',
          has_children: false,
          last_edited_time: metaById[id].edited,
          child_page: { title: metaById[id].title }
        }))
      });
    }
    for (const [id, info] of Object.entries(metaById)) {
      if (u.endsWith(`/pages/${id}`)) {
        return jsonRes({
          id,
          url: `https://app.notion.com/p/${id.replace(/-/g, '')}`,
          last_edited_time: info.edited,
          properties: { title: { type: 'title', title: [{ plain_text: info.title }] } }
        });
      }
      if (u.includes(`/blocks/${id}/children`)) {
        return jsonRes({
          has_more: false,
          results: [{
            id: `b-${id}`,
            type: 'paragraph',
            has_children: false,
            paragraph: { rich_text: [{ plain_text: `Pełna treść notatki ${info.title}. ` + 'Ustalenia projektowe. '.repeat(25) }] }
          }]
        });
      }
    }
    return jsonRes({}, 404);
  };

  const client = createNotionClient({ token: 'ntn_test_token_only', fetchImpl });
  const res = await client.syncAllowlistedNotes({
    config: {
      accessScope: 'allowlist',
      sources: [{ id: PARENT_ID, kind: 'page', enabled: true, label: 'Fireflies (pełne notatki)' }]
    },
    maxPagesPerSource: 2
  });
  assert.equal(res.ok, true);
  assert.equal(res.complete, false, 'capped sync must remain marked incomplete so full background sync follows');
  assert.deepEqual(
    res.notes.map(n => n.pageId),
    [NEWEST_ID, NEW_ID],
    'Stage-1 capped parent-page sync must fetch the newest child pages first'
  );
});
