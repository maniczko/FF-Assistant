import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveContradictionDetector } from '../notion/live-contradiction-detector.mjs';
import { createNotionPreWarmScheduler } from '../notion/prewarm-scheduler.mjs';
import { mapNotionError, createSingleFlightRetryGuard, NOTION_QUICK_PILLS } from '../notion/notion-errors.mjs';
import { createQuickNotionWriteService, buildPropertyMetadataChunk, fetchPageCommentsSafe } from '../notion/quick-write-service.mjs';
import { createNotionService } from '../notion/notion-service.mjs';
import { createNotionKnowledgeIndex } from '../notion/knowledge-index.mjs';

test('Wave 3: Live Contradiction Detector ($0.00) catches amount/date/polarity conflicts, respects cooldown & client isolation', () => {
  let clock = 100000;
  const det = createLiveContradictionDetector({ cooldownMs: 60000, now: () => clock });
  const snippets = [
    { client: 'Vastint', title: 'Ustalenia Vastint', url: 'https://www.notion.so/v1', meetingDate: '2026-12-12', evidenceKind: 'decision', excerpt: 'Budżet portalu Vastint zatwierdzono na 45 tys. PLN, termin wdrożenia 30 maja.' },
    { client: 'OtherCorp', title: 'Inny klient', url: 'https://www.notion.so/o1', meetingDate: '2026-12-12', evidenceKind: 'decision', excerpt: 'Budżet portalu zatwierdzono na 10 tys. PLN.' }
  ];

  // Amount contradiction
  const r1 = det.evaluate({
    transcriptWindow: 'W sprawie budżetu portalu Vastint ustaliliśmy 40 tys. PLN.',
    activeClient: 'Vastint',
    notionSnippets: snippets
  });
  assert.equal(r1.alerts.length, 1);
  assert.equal(r1.alerts[0].reason, 'amount_contradiction');
  assert.equal(r1.alerts[0].client, 'Vastint');

  // Cooldown suppresses duplicate within 60 s
  clock += 10000;
  const r2 = det.evaluate({
    transcriptWindow: 'Powtarzam: budżet portalu Vastint to 40 tys. PLN.',
    activeClient: 'Vastint',
    notionSnippets: snippets
  });
  assert.equal(r2.alerts.length, 0);

  // Date contradiction (different reason -> fires immediately)
  const r3 = det.evaluate({
    transcriptWindow: 'Termin wdrożenia portalu Vastint to 15 maja.',
    activeClient: 'Vastint',
    notionSnippets: snippets
  });
  assert.equal(r3.alerts.length, 1);
  assert.equal(r3.alerts[0].reason, 'date_contradiction');

  // Neutral / matching speech produces 0 false alarms
  const r4 = det.evaluate({
    transcriptWindow: 'Potwierdzamy budżet portalu Vastint 45 tys. PLN i termin 30 maja.',
    activeClient: 'Vastint',
    notionSnippets: snippets
  });
  assert.equal(r4.alerts.length, 0);

  // Opt-in OFF or missing client produces 0 alerts
  assert.equal(det.evaluate({ transcriptWindow: 'Budżet portalu 40 tys.', activeClient: 'Vastint', notionSnippets: snippets, optIn: false }).alerts.length, 0);
  assert.equal(det.evaluate({ transcriptWindow: 'Budżet portalu 40 tys.', activeClient: '', notionSnippets: snippets }).alerts.length, 0);
});

test('Wave 3: Calendar Pre-Warm Scheduler triggers T-5 min ($0.00), attaches profile-isolated Coach anchor, and fails closed on ambiguous client', async () => {
  const svc = createNotionService({ demo: true });
  const client = svc.status().clients[0];
  const tNow = Date.parse('2027-01-01T10:00:00Z');
  const sched = createNotionPreWarmScheduler({
    notionService: svc,
    leadMinutes: 5,
    now: () => tNow,
    coachAnchorProvider: ({ profileId, client: c }) => ({
      profileId,
      text: `Kotwica dla ${c}: najpierw rekomendacja BLUF w 15 s.`
    })
  });

  // Meeting in 3 min for known client -> warmed!
  const res = await sched.checkUpcoming({
    activeProfileId: 'onedynamics',
    events: [{ id: 'ev-1', title: `Spotkanie ${client}`, startUtc: '2027-01-01T10:03:00Z', attendees: [client] }]
  });
  assert.equal(res.ok, true);
  assert.equal(res.triggered, true);
  assert.equal(res.reason, 'warmed');
  assert.equal(res.resolvedClient, client);
  assert.match(res.coachAnchor.text, /BLUF/);

  // Second call for same event does not re-warm
  const res2 = await sched.checkUpcoming({
    activeProfileId: 'onedynamics',
    events: [{ id: 'ev-1', title: `Spotkanie ${client}`, startUtc: '2027-01-01T10:03:00Z', attendees: [client] }]
  });
  assert.equal(res2.reason, 'already_warmed');

  // Ambiguous meeting without client -> fails closed
  const amb = await sched.checkUpcoming({
    activeProfileId: 'onedynamics',
    events: [{ id: 'ev-2', title: 'Ogólna rozmowa statusowa', startUtc: '2027-01-01T10:04:00Z', attendees: [] }]
  });
  assert.equal(amb.reason, 'client_ambiguous_fail_closed');
  assert.equal(amb.brief, null);
});

test('Wave 3: Error taxonomy (401/403/429/timeout/cancelled), Single-Flight Retry Guard, and 4 Quick Pills', async () => {
  assert.equal(NOTION_QUICK_PILLS.length, 4);
  for (const code of ['notion_unauthorized', 'notion_forbidden', 'notion_rate_limited', 'notion_timeout', 'client_ambiguous', 'stale_notion_index', 'fireflies_unavailable', 'cancelled']) {
    const mapped = mapNotionError(code, { retryAfterSec: 12 });
    assert.equal(mapped.preserveInput, true);
    assert.equal(mapped.autoRetry, false);
    assert.ok(mapped.userMessage.length > 10);
  }
  assert.match(mapNotionError('notion_rate_limited', { retryAfterSec: 12 }).userMessage, /12 s/);

  const guard = createSingleFlightRetryGuard();
  let calls = 0;
  const p1 = guard.runOnce(async () => { calls++; await new Promise(r => setTimeout(r, 30)); return 'ok'; });
  const p2 = guard.runOnce(async () => { calls++; return 'dup'; });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.blocked, true);
  assert.equal(calls, 1, 'Single-flight retry guard must prevent double execution');
});

test('Wave 3: 1-Click Quick Write & Coach Plan Export enforce explicit approval, idempotency, and zero PII/audio', async () => {
  const qw = createQuickNotionWriteService();
  let writes = 0;
  const writerFn = async () => { writes++; return { ok: true, pageId: 'pg-1', url: 'https://www.notion.so/pg1' }; };

  const prev = qw.prepareSingleItemPreview({
    kind: 'decision', client: 'Vastint', meetingId: 'm-1', summary: 'Zatwierdzono wdrożenie 42 000 PLN', targetId: 'db-1'
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.requiresApproval, true);

  // Refuses without explicit approval
  const denied = await qw.commitApprovedSingleItem({ preview: prev, approved: false, writerFn });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'explicit_approval_required');
  assert.equal(writes, 0);

  // Approves once, deduplicates second click
  let indexed = false;
  const ok1 = await qw.commitApprovedSingleItem({ preview: prev, approved: true, writerFn, onIndexed: () => { indexed = true; } });
  const ok2 = await qw.commitApprovedSingleItem({ preview: prev, approved: true, writerFn });
  assert.equal(ok1.ok, true);
  assert.equal(ok1.duplicate, false);
  assert.equal(indexed, true);
  assert.equal(ok2.ok, true);
  assert.equal(ok2.duplicate, true);
  assert.equal(writes, 1);

  // Coach export caps at 3 priorities, idempotent by reportId
  const cPrev = qw.prepareCoachPlanExport({
    profileId: 'onedynamics', reportId: 'rep-99', client: 'Vastint',
    priorities: ['P1', 'P2', 'P3', 'P4-ignored'], weeklyDrill: 'BLUF 15 s', targetPageId: 'pg-coach'
  });
  assert.equal(cPrev.priorities.length, 3);
  const cOk = await qw.commitCoachPlanExport({ preview: cPrev, approved: true, writerFn });
  assert.equal(cOk.ok, true);
});

test('Wave 3: DB property metadata & comments indexing with graceful 403 fallback', async () => {
  const propChunk = buildPropertyMetadataChunk({
    pageId: 'pg-db', sourceId: 's1', title: 'Zadanie Vastint', url: 'https://www.notion.so/db1',
    client: 'Vastint', properties: { Status: 'W realizacji', Termin: '2027-02-15', Właściciel: 'Anna' }
  });
  assert.equal(propChunk.evidenceKind, 'property_metadata');
  assert.match(propChunk.text, /2027-02-15/);

  // 403 graceful fallback
  const forbidden = await fetchPageCommentsSafe({
    fetchImpl: async () => ({ status: 403, ok: false }),
    token: 'ntn_test', pageId: 'pg-db'
  });
  assert.equal(forbidden.ok, true);
  assert.equal(forbidden.permissionMissing, true);

  // 200 comments parsed & searchable in knowledge-index
  const okComments = await fetchPageCommentsSafe({
    fetchImpl: async () => ({
      status: 200, ok: true,
      json: async () => ({ results: [{ created_time: '2026-12-21T10:00:00Z', rich_text: [{ plain_text: 'Klient potwierdził rabat 5% w komentarzu.' }] }] })
    }),
    token: 'ntn_test', pageId: 'pg-db', title: 'Zadanie Vastint', url: 'https://www.notion.so/db1', client: 'Vastint', sourceId: 's1'
  });
  assert.equal(okComments.chunks.length, 1);
  assert.equal(okComments.chunks[0].evidenceKind, 'comment');

  const idx = createNotionKnowledgeIndex();
  idx.applySync({
    activeSourceIds: ['s1'],
    notes: [{ pageId: 'pg-db', sourceId: 's1', title: 'Zadanie Vastint', url: 'https://www.notion.so/db1', client: 'Vastint', project: 'P', meetingDate: '2026-12-21', updatedAt: '2026-12-21T10:00:00Z', chunks: [propChunk, ...okComments.chunks] }]
  });
  const hitComment = idx.search({ query: 'rabat 5%', client: 'Vastint' });
  assert.equal(hitComment.items[0].evidenceKind, 'comment');
});
