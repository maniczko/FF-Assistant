import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionService } from '../notion/notion-service.mjs';
import { NOTION_QUICK_PILLS, mapNotionError } from '../notion/notion-errors.mjs';
import { createLiveContradictionDetector } from '../notion/live-contradiction-detector.mjs';

test('Wave 4 E2E Acceptance: 20-query PL/EN/FR benchmark (Notion-only & Meeting+Notion), zero cross-client leaks, zero brak-trafien+N1 mismatch, zero PII', async () => {
  let embedCalls = 0;
  const svc = createNotionService({
    demo: true,
    budgetGuard: { reserve: () => ({ ok: true, reservationId: 'res-e2e' }), settle: () => {} },
    embedFn: async () => { embedCalls++; return { usage: { total_tokens: 15 } }; }
  });
  const clients = svc.status().clients;
  assert.ok(clients.length >= 2);
  const [clientA, clientB] = clients;

  const queries = [
    // 10 Notion-only queries (simple + latest + synthesis + repeated + negative)
    { q: 'Kiedy było ostatnie spotkanie?', mode: 'notion_only', client: clientA },
    { q: 'Jaki budżet ustalono?', mode: 'notion_only', client: clientA },
    { q: 'Jaki budżet ustalono?', mode: 'notion_only', client: clientA, expectCache: true },
    { q: 'Podsumuj wszystkie decyzje i ryzyka.', mode: 'notion_only', client: clientA },
    { q: 'What is the deployment deadline?', mode: 'notion_only', client: clientA },
    { q: 'Quel est le prix convenu?', mode: 'notion_only', client: clientA },
    { q: 'Nieistniejący temat xyzzy999', mode: 'notion_only', client: clientA, expectNoMatch: true },
    ...NOTION_QUICK_PILLS.slice(0, 3).map(p => ({ q: p.query, mode: 'notion_only', client: clientA, notionMode: p.notionMode })),
    // 10 Meeting + Notion queries (including client switch & conflict check)
    { q: 'Jakie ryzyka są otwarte?', mode: 'meeting_plus_notion', client: clientA, transcript: `Rozmowa z ${clientA} o ryzykach wdrożenia.` },
    { q: 'Jakie są terminy?', mode: 'meeting_plus_notion', client: clientA, transcript: `Rozmowa z ${clientA} o terminach.` },
    { q: 'Jakie są terminy?', mode: 'meeting_plus_notion', client: clientA, transcript: `Rozmowa z ${clientA} o terminach.`, expectCache: true },
    { q: 'Kto odpowiada za odbiór?', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB}: kto odpowiada za odbiór?`, switchBoundary: true },
    { q: 'Jaki budżet?', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB} o budżecie.` },
    { q: 'Jaki budżet?', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB} o budżecie.`, expectCache: true },
    { q: 'Podsumuj decyzje.', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB}: decyzje.` },
    { q: 'Kiedy było ostatnie spotkanie?', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB}.` },
    { q: 'Nieistniejący temat qwert123', mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB}.`, expectNoMatch: true },
    { q: NOTION_QUICK_PILLS[3].query, mode: 'meeting_plus_notion', client: clientB, transcript: `Spotkanie z ${clientB}.`, notionMode: NOTION_QUICK_PILLS[3].notionMode }
  ];

  assert.equal(queries.length, 20);
  let mismatchCount = 0;
  let crossClientLeaks = 0;
  let cacheHits = 0;

  for (const item of queries) {
    if (item.switchBoundary) {
      svc.resetPinnedClientOnBoundary({ reason: 'meeting_boundary' });
    }
    svc.setPinnedClient(item.client);
    const res = await svc.resolveContextForPrompt({
      queryText: item.q,
      transcriptText: item.transcript || '',
      notionOnly: item.mode === 'notion_only',
      command: { id: 'adhoc', useNotion: true, notionMode: item.notionMode || 'auto', notionLimit: 5 }
    });
    assert.equal(res.ok, true);
    if (item.expectCache) assert.equal(res.cacheHit, true, `Expected cache hit for repeated query: ${item.q}`);
    if (res.cacheHit) cacheHits++;

    // Invariant: never "brak trafień" when sources.length > 0, never sources > 0 when status === 'no_matches'
    if (res.notionMeta.status === 'no_matches' && res.notionMeta.sources.length > 0) mismatchCount++;
    if (res.notionMeta.sources.length > 0 && /brak trafień/i.test(res.notionMeta.label)) mismatchCount++;

    // Isolation: zero snippets from another client
    for (const s of res.snippets || []) {
      if (s.client && s.client.toLowerCase() !== item.client.toLowerCase()) crossClientLeaks++;
    }
  }

  const tel = svc.getTelemetrySummary();
  const report = Object.freeze({
    runKind: 'offline_simulated', // strictly separated from live runs
    queriesExecuted: queries.length,
    mismatchCount,
    crossClientLeaks,
    cacheHits,
    embedCalls,
    telemetry: tel,
    coverageClientA: svc.auditCoverage({ client: clientA }).totalNotes,
    errorSample429: mapNotionError('notion_rate_limited', { retryAfterSec: 5 }).canRetry,
    contradictionDetectorReady: typeof createLiveContradictionDetector === 'function'
  });

  assert.equal(report.mismatchCount, 0);
  assert.equal(report.crossClientLeaks, 0);
  assert.ok(report.cacheHits >= 3);
  assert.ok(report.embedCalls < queries.length, 'Cache must reduce external embedding calls');
  assert.equal(report.telemetry.count, 20);
  assert.equal(report.runKind, 'offline_simulated');

  // Strict PII check on telemetry report
  const json = JSON.stringify(report.telemetry);
  assert.doesNotMatch(json, new RegExp(`${clientA}|${clientB}|xyzzy999|qwert123`, 'i'));
});
