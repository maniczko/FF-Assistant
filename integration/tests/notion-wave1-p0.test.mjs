import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionService } from '../notion/notion-service.mjs';
import { buildNotionMeta, createNotionTelemetry } from '../notion/notion-telemetry.mjs';

test('Wave 1 P0-1: buildNotionMeta enforces strict invariant (no_matches never shows N1, ready never says brak trafień)', () => {
  // Stale snippet accidentally attached to no_matches must be stripped.
  const noMatch = buildNotionMeta({
    status: 'no_matches',
    resolvedClient: 'Vastint',
    snippets: [{ title: 'Stara notatka', url: 'https://www.notion.so/1', excerpt: 'stare' }]
  });
  assert.equal(noMatch.status, 'no_matches');
  assert.equal(noMatch.sources.length, 0);
  assert.match(noMatch.label, /brak trafień/);

  // Ready with 0 snippets must downgrade to no_matches.
  const downgraded = buildNotionMeta({ status: 'ready', resolvedClient: 'Vastint', snippets: [] });
  assert.equal(downgraded.status, 'no_matches');
  assert.equal(downgraded.sources.length, 0);

  // Ready with 2 snippets produces N1, N2 and label without "brak trafień".
  const ready = buildNotionMeta({
    status: 'ready',
    resolvedClient: 'Vastint',
    indexVersion: 3,
    indexComplete: true,
    snippets: [
      { title: 'Spotkanie Vastint 1', url: 'https://www.notion.so/v1', meetingDate: '2026-12-20', evidenceKind: 'decision', excerpt: 'Ustalono budżet 120 000 PLN' },
      { title: 'Spotkanie Vastint 2', url: 'https://www.notion.so/v2', meetingDate: '2026-12-10', evidenceKind: 'task', excerpt: 'Wysłać umowę do piątku' }
    ]
  }, { sourceOrigin: 'history' });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.sources.length, 2);
  assert.equal(ready.sources[0].ref, 'N1');
  assert.equal(ready.sources[1].ref, 'N2');
  assert.doesNotMatch(ready.label, /brak trafień/);
  assert.match(ready.label, /Notion \(2, Vastint · historia\)/);
});

test('Wave 1 P0-2: pinnedClient conflict on meeting switch fails closed (0 snippets leaked) and resetPinnedClientOnBoundary clears pin', async () => {
  const svc = createNotionService({ demo: true });
  const st = svc.status();
  assert.ok(st.clients.length >= 2, 'Demo fixture must contain at least 2 clients');
  const [clientA, clientB] = st.clients;

  svc.setPinnedClient(clientA);
  assert.equal(svc.status().pinnedClient, clientA);

  // Simulate meeting switch: transcript clearly names clientB while clientA is still pinned.
  const conflictCtx = await svc.resolveContextForPrompt({
    transcriptText: `Rozmowa z ${clientB}: omawiamy budżet i termin wdrożenia dla ${clientB}.`,
    meetingTitle: `Spotkanie ${clientB}`,
    command: { useNotion: true, notionMode: 'auto', notionLimit: 5 }
  });
  assert.equal(conflictCtx.ok, true);
  assert.equal(conflictCtx.status, 'ambiguous');
  assert.equal(conflictCtx.needsClientPick, true);
  assert.equal(conflictCtx.conflictWithPinned, true);
  assert.equal(conflictCtx.snippets.length, 0);
  assert.equal(conflictCtx.promptContextText, '');
  assert.equal(conflictCtx.notionMeta.sources.length, 0);

  // Boundary reset clears pin cleanly and allows auto-resolution of clientB.
  const reset = svc.resetPinnedClientOnBoundary({ reason: 'meeting_boundary' });
  assert.equal(reset.cleared, true);
  assert.equal(reset.previousClient, clientA);
  assert.equal(svc.status().pinnedClient, null);

  const okCtx = await svc.resolveContextForPrompt({
    transcriptText: `Rozmowa z ${clientB}: omawiamy decyzje dla ${clientB}.`,
    meetingTitle: `Spotkanie ${clientB}`,
    command: { useNotion: true, notionMode: 'auto', notionLimit: 5 }
  });
  assert.equal(okCtx.resolvedClient, clientB);
  assert.ok(okCtx.snippets.every(s => s.client === clientB));
});

test('Wave 1 P0-3: createNotionTelemetry computes P50/P95 and strips all PII/secrets/text', () => {
  const tel = createNotionTelemetry({ maxSamples: 50, pricingVersion: '2027-01-v1' });
  for (let i = 1; i <= 20; i++) {
    tel.record({
      operationId: `op-${i}`,
      mode: i % 2 === 0 ? 'notion_only' : 'meeting_plus_notion',
      outcome: i === 20 ? 'error' : (i === 19 ? 'cancelled' : 'ok'),
      errorCode: i === 20 ? 'notion_rate_limited' : null,
      syncMs: i === 1 ? 1200 : 0,
      retrievalMs: 2 + i * 0.5,
      ttftMs: 200 + i * 15,
      generationMs: 400 + i * 20,
      inputTokens: 800 + i * 25,
      outputTokens: 150 + i * 5,
      estimatedCostUsd: 0.0012,
      // Attempt to sneak PII / secret fields — must never appear in stored entry.
      queryText: 'Tajne pytanie o Vastint 500000 PLN',
      clientName: 'Vastint',
      token: 'ntn_secret_123456'
    });
  }
  const sum = tel.summary();
  assert.equal(sum.count, 20);
  assert.equal(sum.byOutcome.ok, 18);
  assert.equal(sum.byOutcome.cancelled, 1);
  assert.equal(sum.byOutcome.error, 1);
  assert.ok(sum.p50.totalMs > 0 && sum.p95.totalMs >= sum.p50.totalMs);
  assert.ok(sum.totalEstimatedCostUsd > 0);
  const serialized = JSON.stringify({ sum, recent: tel.recent(20) });
  assert.doesNotMatch(serialized, /Vastint|Tajne pytanie|ntn_secret|500000/);
});

test('Wave 1 P0-4: auditCoverage reports indexing depth, missing dates, and completeness per client', () => {
  const svc = createNotionService({ demo: true });
  const firstClient = svc.status().clients[0];
  const cov = svc.auditCoverage({ client: firstClient });
  assert.equal(cov.client, firstClient);
  assert.ok(cov.totalNotes >= 1);
  assert.equal(cov.indexComplete, true);
  assert.equal(cov.truncatedPages, 0);
  assert.equal(cov.truncatedBlocks, 0);
  assert.equal(cov.metadataOnlyCount + cov.summaryOnlyCount + cov.fullBodyCount, cov.totalNotes);
  assert.ok(cov.pages.every(p => p.client === firstClient && ['metadata_only', 'summary_only', 'full_body'].includes(p.depth)));
});
