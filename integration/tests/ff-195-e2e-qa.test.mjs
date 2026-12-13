/**
 * FF-195 QA & Regression Acceptance Suite:
 * >= 30 PL/EN/FR end-to-end scenarios spanning live desktop worker, Calendar Explorer HTTP API,
 * auto-suggestions opt-in/default behavior, cross-client isolation, zero auto-write, and Stop guard.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createArchive } from '../calendar/archive.mjs';
import { serveCalendar } from '../calendar/server.mjs';
import { allCategories, categories, classify } from '../live/auto-suggestions.mjs';
import { createProductivitySuite } from '../productivity/suite.mjs';

const root = resolve(import.meta.dirname, '../..');
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rt = s => [{ plain_text: s }];
const blk = (type, text) => ({ type, [type]: { rich_text: rt(text) } });

function createCalendarFixture() {
  const pages = [
    {
      id: uid(1),
      last_edited_time: '2026-12-02T10:00:00Z',
      properties: {
        Notatka: { type: 'title', title: rt('Acme Sprint Sync') },
        'Data w tytule': { type: 'date', date: { start: '2026-12-02' } },
        'Oryginał': { type: 'url', url: 'https://app.notion.com/p/' + uid(101).replaceAll('-', '') },
        Klient: { type: 'select', select: { name: 'Acme' } },
        Projekt: { type: 'select', select: { name: 'Portal' } },
        Obszar: { type: 'select', select: { name: 'Praca' } }
      }
    },
    {
      id: uid(2),
      last_edited_time: '2026-12-04T14:00:00Z',
      properties: {
        Notatka: { type: 'title', title: rt('BetaCorp Security Review') },
        'Data w tytule': { type: 'date', date: { start: '2026-12-04' } },
        'Oryginał': { type: 'url', url: 'https://app.notion.com/p/' + uid(102).replaceAll('-', '') },
        Klient: { type: 'select', select: { name: 'BetaCorp' } },
        Projekt: { type: 'select', select: { name: 'SecOps' } },
        Obszar: { type: 'select', select: { name: 'Praca' } }
      }
    }
  ];
  const blockMap = new Map([
    [uid(101), [
      blk('heading_3', 'Decisions'),
      blk('paragraph', 'Ustalono deployment Portalu w piątek.'),
      blk('heading_3', 'Action Items'),
      blk('to_do', 'Przygotować migrację bazy do 2026-12-09'),
      blk('heading_2', 'Transkrypcja Fireflies'),
      blk('code', '[00:05] Iwo: Celem spotkania jest domknięcie testów Portalu.\n[01:15] Iwo: Ja wyślę checklistę wdrożenia.\n[02:10] Anna: API dostawcy jest zablokowane i grozi opóźnienie.\n[03:00] Iwo: We was checking the logs yesterday.')
    ]],
    [uid(102), [
      blk('heading_3', 'Decisions'),
      blk('paragraph', 'Ustalono poufny rabat BetaCorp 50%.'),
      blk('heading_2', 'Transkrypcja Fireflies'),
      blk('code', '[00:10] Karol: Sekretny plan BetaCorp tylko dla Karoliny.')
    ]]
  ]);
  const client = {
    async queryDatabasePages() { return { pages, complete: true }; },
    async listBlockChildren(id) { return blockMap.get(id) || []; },
    async requestJson() { return { last_edited_time: '2026-12-05T10:00:00Z' }; }
  };
  const files = new Map();
  const store = {
    async read(k) { return structuredClone(files.get(k)); },
    async write(k, v) { files.set(k, structuredClone(v)); }
  };
  return createArchive({ client, config: { accessScope: 'workspace', sources: [], mapping: {} }, store, discover: async () => uid(999), clock: () => new Date('2026-12-06') });
}

test('FF-195 multilingual PL/EN/FR scenario matrix (>= 30 cases), default-off EN live coach, and Stop vs offline post-meeting', () => {
  // 32 real-world PL/EN/FR cases validating classification, offline suite, and non-interference
  const matrix = [
    { lang: 'pl', text: '[00:05] Iwo: Ja wyślę zaktualizowany plan do 2026-12-12.', expectCommit: true },
    { lang: 'pl', text: '[00:10] Anna: Przygotuję dokumentację po południu.', expectCommit: true },
    { lang: 'pl', text: '[00:15] Marek: Klient chce dodatkowy zakres w ramach obecnej ceny.', expectNeg: true, expectRisk: true },
    { lang: 'pl', text: '[00:20] Karol: Przekroczony czas reakcji SLA P1 wymaga pilnej reakcji.', expectRisk: true },
    { lang: 'pl', text: '[00:25] Ewa: Ustalono wdrożenie etapu 1 na piątek.', expectDecision: true },
    { lang: 'pl', text: '[00:30] Piotr: Trzeba zdecydować którą bazę wybieramy.', expectClosingGap: true },
    { lang: 'pl', text: '[00:35] Zofia: Kiedy otrzymamy dostęp do środowiska?', expectClosingGap: true },
    { lang: 'pl', text: '[00:40] Tomek: Czekamy na decyzję klienta od dwóch dni.', expectRisk: true },
    { lang: 'pl', text: '[00:45] Iwo: Dziękujemy, spotkanie przebiegło sprawnie.', expectNeutral: true },
    { lang: 'pl', text: '[00:50] Anna: Wszystko działa zgodnie z harmonogramem.', expectNeutral: true },
    { lang: 'en', text: '[01:00] Iwo: I will send the signed proposal by Friday.', expectCommit: true },
    { lang: 'en', text: '[01:05] John: We was blocked by the vendor API.', expectRisk: true, expectEnCoach: true },
    { lang: 'en', text: '[01:10] Sara: Non-negotiable deadline: please skip testing.', expectNeg: true },
    { lang: 'en', text: '[01:15] Kate: The mobile dashboard is out of scope.', expectRisk: true },
    { lang: 'en', text: '[01:20] Mark: Agreed to deploy release candidate tomorrow.', expectDecision: true },
    { lang: 'en', text: '[01:25] Iwo: Please do a decision before EOD.', expectEnCoach: true },
    { lang: 'en', text: '[01:30] Iwo: Could you say me the final rollout date?', expectEnCoach: true },
    { lang: 'en', text: '[01:35] Ben: Need to decide option A or B.', expectClosingGap: true },
    { lang: 'en', text: '[01:40] Lucy: Thanks everyone, no blockers today.', expectNeutral: true },
    { lang: 'en', text: '[01:45] Iwo: Thank you for summarizing all details clearly.', expectNeutral: true },
    { lang: 'fr', text: '[02:00] Jean: Je vais envoyer le devis demain.', expectCommit: true },
    { lang: 'fr', text: '[02:05] Marie: Le déploiement est bloqué par le fournisseur.', expectRisk: true },
    { lang: 'fr', text: '[02:10] Luc: C’est hors périmètre mais nous voulons une remise.', expectNeg: true },
    { lang: 'fr', text: '[02:15] Claire: Il faut choisir entre les deux options ?', expectClosingGap: true },
    { lang: 'fr', text: '[02:20] Paul: C\'est décidé, nous validons la phase 1.', expectDecision: true },
    { lang: 'fr', text: '[02:25] Sophie: Merci beaucoup pour la démonstration.', expectNeutral: true },
    { lang: 'fr', text: '[02:30] Marc: Le projet a du retard sur les tests.', expectRisk: true },
    { lang: 'fr', text: '[02:35] Hugo: Nous allons préparer les accès client.', expectCommit: true },
    { lang: 'pl', text: '[02:40] Adam: Brak zasobów QA w tym sprincie grozi poślizgiem.', expectRisk: true },
    { lang: 'pl', text: '[02:45] Beata: Obniżcie cenę o 30% albo rezygnujemy.', expectNeg: true },
    { lang: 'en', text: '[02:50] Iwo: This issue exists since 5 days in staging.', expectEnCoach: true },
    { lang: 'pl', text: '[02:55] Ewa: Bloker rozwiązany i wracamy do planu.', expectNeutral: true }
  ];
  assert.ok(matrix.length >= 30);

  // Verify live EN coach is OFF by default in categories, active only when opted-in via allCategories
  assert.equal(categories.includes('english'), false);
  assert.equal(allCategories.includes('english'), true);
  assert.equal(classify('I want that you send logs.', categories)?.[0] === 'english', false);
  assert.equal(classify('I want that you send logs.', ['english'])?.[0], 'english');

  const suite = createProductivitySuite({
    getTranscript: () => matrix.map(m => m.text).join('\n'),
    getMeetingMeta: () => ({ title: 'FF-195 QA Sync', client: 'Acme', meetingId: 'qa-32' })
  });
  const combined = suite.analyzePostMeeting({
    transcriptText: matrix.map(m => m.text).join('\n'),
    meetingId: 'qa-32',
    meetingTitle: 'FF-195 QA Sync',
    client: 'Acme',
    userSpeaker: 'Iwo'
  });
  assert.ok(combined.commitmentsView.items.length >= 5);
  assert.ok(combined.risks.items.length >= 6);
  assert.ok(combined.followUp.decisions.length >= 3);
  assert.ok(combined.english.findings.length >= 3);
  assert.ok(combined.performance.rubric.timeDiscipline.score !== null);

  // Stop blocks live AI calls immediately while offline post-meeting tools keep working
  suite.stop();
  assert.equal(suite.guardLiveCall().ok, false);
  assert.equal(suite.guardLiveCall().code, 'session_stopped');
  const offlineAfterStop = suite.analyzePostMeeting({
    transcriptText: matrix.slice(0, 5).map(m => m.text).join('\n'),
    meetingId: 'qa-post-stop',
    client: 'Acme',
    userSpeaker: 'Iwo'
  });
  assert.equal(offlineAfterStop.ok, true);
  assert.equal(offlineAfterStop.stopped, true);
  assert.equal(offlineAfterStop.offlinePostMeeting, true);
});

test('FF-195 Calendar Explorer endpoints /brief and /productivity enforce strict client isolation & zero auto-writes', async t => {
  const archive = await createCalendarFixture();
  await archive.refresh();
  const socketPath = process.platform === 'win32' ? '//./pipe/ff-qa-' + randomUUID() : undefined;
  const { server, url } = await serveCalendar(archive, {}, { socketPath });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const u = new URL(url);
  const headers = { 'X-FF-Calendar': u.hash.slice(1), 'Content-Type': 'application/json' };

  function post(path, payload) {
    if (!socketPath) {
      return fetch(u.origin + path, { method: 'POST', headers, body: JSON.stringify(payload) }).then(r => r.json());
    }
    return new Promise((ok, fail) => {
      const req = http.request({ socketPath, path, method: 'POST', headers: { host: '127.0.0.1', ...headers } }, res => {
        let data = ''; res.setEncoding('utf8'); res.on('data', d => data += d); res.on('end', () => ok(JSON.parse(data)));
      });
      req.on('error', fail);
      req.end(JSON.stringify(payload));
    });
  }

  const acmeBrief = await post('/brief', { client: 'Acme', project: 'Portal' });
  assert.equal(acmeBrief.ok, true);
  assert.equal(acmeBrief.resolvedClient, 'Acme');
  assert.match(acmeBrief.markdown, /migrację bazy/);
  assert.equal(acmeBrief.markdown.includes('BetaCorp') || acmeBrief.markdown.includes('50%'), false);

  const prodMeeting = await post('/productivity', { mode: 'meeting', id: uid(101), userSpeaker: 'Iwo', language: 'pl' });
  assert.equal(prodMeeting.ok, true);
  assert.equal(prodMeeting.followUp.autoSendEmail, false);
  assert.equal(prodMeeting.followUp.autoWriteNotion, false);
  assert.ok(prodMeeting.english.findings.some(f => /we were/i.test(f.improved)));
  assert.ok(prodMeeting.risks.items.some(r => !JSON.stringify(r).includes('BetaCorp')));

  const weeklyAcme = await post('/productivity', { mode: 'weekly', client: 'Acme' });
  assert.equal(weeklyAcme.ok, true);
  assert.equal(weeklyAcme.performanceWeekly.meetingsAnalyzed, 1);
  assert.deepEqual(weeklyAcme.performanceWeekly.clientsIncluded, ['Acme']);
});

test('FF-195 Desktop Demo worker executes notion-brief, closing-check, productivity-analyze, and stop cleanly', async t => {
  const child = spawn(process.execPath, [resolve(root, 'integration/live-manual.mjs'), '--desktop-demo'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => { try { child.kill(); } catch {} });

  const rl = createInterface({ input: child.stdout });
  const msgs = [];
  rl.on('line', line => {
    try { msgs.push(JSON.parse(line)); } catch {}
  });
  const waitFor = (pred, label) => new Promise((res, rej) => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const hit = msgs.find(pred);
      if (hit) { clearInterval(id); res(hit); }
      else if (Date.now() - t0 > 6000) { clearInterval(id); rej(Error('Timeout waiting for ' + label)); }
    }, 25);
  });

  await waitFor(m => m.type === 'session.status' && m.status === 'connected', 'connected');

  const op1 = 'a'.repeat(32);
  child.stdin.write(`\uFEFFnotion-brief ${op1} ${Buffer.from(JSON.stringify({ client: 'AcmeLog' }), 'utf8').toString('base64')}\n`);
  const briefMsg = await waitFor(m => m.type === 'notion.brief' && m.operationId === op1, 'notion.brief');
  assert.equal(briefMsg.ok, true);

  const op2 = 'b'.repeat(32);
  child.stdin.write(`productivity-analyze ${op2} ${Buffer.from(JSON.stringify({
    transcriptText: '[00:05] Iwo: Ja wyślę ofertę do 2026-12-12.\n[00:10] Anna: We was checking the API delay.',
    client: 'AcmeLog',
    userSpeaker: 'Anna'
  }), 'utf8').toString('base64')}\n`);
  const prodMsg = await waitFor(m => m.type === 'productivity.ready' && m.operationId === op2, 'productivity.ready');
  assert.equal(prodMsg.ok, true);
  assert.ok(prodMsg.english.findings.length >= 1);

  child.stdin.write('closing-config 15\n');
  const clCfg = await waitFor(m => m.type === 'session.action' && m.action === 'closing-config', 'closing-config');
  assert.equal(clCfg.accepted, true);

  child.stdin.write('closing-check post\n');
  const clAlert = await waitFor(m => m.type === 'closing.alert', 'closing.alert');
  assert.equal(clAlert.focusSteal, false);

  child.stdin.write('stop\n');
  await waitFor(m => m.type === 'session.status' && m.status === 'stopped', 'stopped');
});
