import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionKnowledgeIndex, classifyNotionQueryComplexity } from '../notion/knowledge-index.mjs';
import { createNotionService } from '../notion/notion-service.mjs';

test('Wave 2 P1-7: latest-meeting query sorts strictly by explicit meetingDate DESC (editing old note today never beats newer meeting)', () => {
  const idx = createNotionKnowledgeIndex();
  idx.applySync({
    activeSourceIds: ['src-1'],
    notes: [
      {
        pageId: 'p-old-edited',
        sourceId: 'src-1',
        title: 'Spotkanie Vastint — styczeń',
        url: 'https://www.notion.so/old',
        client: 'Vastint',
        project: 'Portal',
        meetingDate: '2026-01-10',
        updatedAt: '2027-01-01T18:00:00Z', // edited TODAY!
        chunks: [{ chunkId: 'c1', heading: 'Decyzje', evidenceKind: 'decision', text: 'Vastint spotkanie oferta budzet 45000 PLN' }]
      },
      {
        pageId: 'p-newest',
        sourceId: 'src-1',
        title: 'Spotkanie Vastint — grudzień',
        url: 'https://www.notion.so/new',
        client: 'Vastint',
        project: 'Portal',
        meetingDate: '2026-12-20',
        updatedAt: '2026-12-20T15:00:00Z',
        chunks: [{ chunkId: 'c2', heading: 'Podsumowanie', evidenceKind: 'decision', text: 'Zatwierdzono wdrożenie 42000 PLN.' }]
      },
      {
        pageId: 'p-undated',
        sourceId: 'src-1',
        title: 'Luźna notatka Vastint',
        url: 'https://www.notion.so/undated',
        client: 'Vastint',
        project: 'Portal',
        meetingDate: '',
        updatedAt: '2027-01-01T19:00:00Z',
        chunks: [{ chunkId: 'c3', heading: 'Notatka', evidenceKind: 'note', text: 'Uwagi robocze bez daty spotkania.' }]
      }
    ]
  });

  const res = idx.search({ query: 'Kiedy było ostatnie spotkanie z Vastint?', client: 'Vastint', limit: 3 });
  assert.equal(res.chronologicalMode, true);
  assert.equal(res.missingMeetingDateCount, 1);
  assert.equal(res.items[0].pageId, 'p-newest', 'Explicit meetingDate 2026-12-20 must rank above 2026-01-10 edited today');
  assert.equal(res.items[0].meetingDate, '2026-12-20');

  const summary = idx.listNotesSummary({ client: 'Vastint' });
  assert.equal(summary[0].pageId, 'p-newest');
});

test('Wave 2 P1-6: classifyNotionQueryComplexity reduces context budget for simple facts while preserving synthesis depth', () => {
  const simple = classifyNotionQueryComplexity('Jaki termin wdrożenia?');
  assert.equal(simple.kind, 'simple_fact');
  assert.equal(simple.suggestedLimit, 3);
  assert.ok(simple.maxCharsBudget <= 1800);

  const latest = classifyNotionQueryComplexity('Kiedy było ostatnie spotkanie z Vastint?');
  assert.equal(latest.kind, 'date_lookup');
  assert.equal(latest.isLatestMeetingQuery, true);

  const synth = classifyNotionQueryComplexity('Podsumuj wszystkie decyzje i ryzyka z ostatnich miesięcy');
  assert.equal(synth.kind, 'synthesis');
  assert.equal(synth.suggestedLimit, 5);
  assert.ok(synth.maxCharsBudget >= 3000);
});

test('Wave 2 P1-8: RAM LRU cache serves repeated query with 0 extra embedFn calls and invalidates on pin/clear', async () => {
  let embedCalls = 0;
  const fakeBudget = {
    reserve: () => ({ ok: true, reservationId: 'r1' }),
    settle: () => {}
  };
  const svc = createNotionService({
    demo: true,
    budgetGuard: fakeBudget,
    embedFn: async () => { embedCalls++; return { usage: { total_tokens: 12 } }; }
  });
  const firstClient = svc.status().clients[0];
  svc.setPinnedClient(firstClient);

  const r1 = await svc.resolveContextForPrompt({
    queryText: 'Jaki budżet?',
    notionOnly: true,
    command: { id: 'adhoc', useNotion: true, notionMode: 'auto', notionLimit: 5 }
  });
  assert.equal(r1.cacheHit, false);
  assert.equal(embedCalls, 1);

  const r2 = await svc.resolveContextForPrompt({
    queryText: 'Jaki budżet?',
    notionOnly: true,
    command: { id: 'adhoc', useNotion: true, notionMode: 'auto', notionLimit: 5 }
  });
  assert.equal(r2.cacheHit, true);
  assert.equal(r2.notionMeta.sourceOrigin, 'cache');
  assert.equal(embedCalls, 1, 'Repeated identical query must NOT call embedFn again');
  assert.ok(svc.getTelemetrySummary().cacheHitRatePct > 0);

  // Pin change invalidates cache
  svc.resetPinnedClientOnBoundary({ reason: 'meeting_boundary' });
  svc.setPinnedClient(firstClient);
  const r3 = await svc.resolveContextForPrompt({
    queryText: 'Jaki budżet?',
    notionOnly: true,
    command: { id: 'adhoc', useNotion: true, notionMode: 'auto', notionLimit: 5 }
  });
  assert.equal(r3.cacheHit, false);
  assert.equal(embedCalls, 2);
});

test('Wave 2 P2-5: buildDecisionTimeline orders proposal -> negotiation -> decision strictly by meetingDate ASC', () => {
  const idx = createNotionKnowledgeIndex();
  idx.applySync({
    activeSourceIds: ['src-1'],
    notes: [
      {
        pageId: 'n3', sourceId: 'src-1', title: 'Oferta 1', url: 'https://www.notion.so/n3',
        client: 'Vastint', project: 'P', meetingDate: '2026-11-12', updatedAt: '2027-01-01T18:00:00Z',
        chunks: [{ chunkId: 'c1', heading: 'Oferta', evidenceKind: 'proposal', text: 'Propozycja ceny 45000 PLN.' }]
      },
      {
        pageId: 'n1', sourceId: 'src-1', title: 'Akceptacja', url: 'https://www.notion.so/n1',
        client: 'Vastint', project: 'P', meetingDate: '2026-12-19', updatedAt: '2026-12-19T12:00:00Z',
        chunks: [{ chunkId: 'c3', heading: 'Decyzja', evidenceKind: 'decision', text: 'Zatwierdzono cenę 42000 PLN.' }]
      },
      {
        pageId: 'n2', sourceId: 'src-1', title: 'Negocjacje', url: 'https://www.notion.so/n2',
        client: 'Vastint', project: 'P', meetingDate: '2026-12-04', updatedAt: '2026-12-04T12:00:00Z',
        chunks: [{ chunkId: 'c2', heading: 'Zmiana', evidenceKind: 'unconfirmed', text: 'Negocjacja ceny 42000 PLN.' }]
      },
      {
        pageId: 'other', sourceId: 'src-1', title: 'Inny klient', url: 'https://www.notion.so/other',
        client: 'OtherCorp', project: 'X', meetingDate: '2026-12-22', updatedAt: '2026-12-22T12:00:00Z',
        chunks: [{ chunkId: 'c4', heading: 'Decyzja', evidenceKind: 'decision', text: 'Cena 999999 PLN.' }]
      }
    ]
  });

  const tl = idx.buildDecisionTimeline({ client: 'Vastint', topicQuery: 'cena 42000' });
  assert.equal(tl.ok, true);
  assert.equal(tl.entries.length, 3);
  assert.deepEqual(tl.entries.map(e => e.meetingDate), ['2026-11-12', '2026-12-04', '2026-12-19']);
  assert.equal(tl.entries[0].stage, 'propozycja');
  assert.equal(tl.entries[2].stage, 'decyzja');
  assert.ok(tl.entries.every(e => e.pageId !== 'other'));
});
