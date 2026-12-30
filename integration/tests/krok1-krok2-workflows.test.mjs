import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { createMeetingMemory } from '../live/meeting-memory.mjs';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import {
  parseNotionWriteTarget,
  markdownToNotionBlocks,
  buildNotionWritePreview,
  inspectNotionWriteTarget,
  commitNotionWrite
} from '../notion/notion-writer.mjs';
import { createNotionClient } from '../notion/notion-client.mjs';
import { normalizeNotionSourcesConfig } from '../notion/notion-config.mjs';

test('Krok 2 Running Context: createMeetingMemory deduplicates overlaps, tracks speakers/signals, and resets on meeting change', () => {
  const mem = createMeetingMemory({ maxLines: 50, maxChars: 12000 });
  const s1 = mem.ingestCapture({
    meetingId: 'mtg-alpha',
    epoch: 1,
    capturedAt: 1000,
    text: [
      'Anna Nowak · 00:10 Ustalamy budżet wdrożenia na 45 000 PLN.',
      'Jan Kowalski · 00:25 Wyślę projekt harmonogramu do piątku.',
      'Anna Nowak · 00:40 Uwaga na ryzyko opóźnienia po stronie integracji SSO.'
    ].join('\n')
  });
  assert.equal(s1.enabled, true);
  assert.equal(s1.active, true);
  assert.equal(s1.utteranceCount, 3);
  assert.deepEqual(s1.speakers, ['Anna Nowak', 'Jan Kowalski']);

  // Second capture overlaps the last line and adds two newer utterances
  const s2 = mem.ingestCapture({
    meetingId: 'mtg-alpha',
    epoch: 1,
    capturedAt: 2000,
    text: [
      'Anna Nowak · 00:40 Uwaga na ryzyko opóźnienia po stronie integracji SSO.',
      'Jan Kowalski · 01:05 Co robimy ze środowiskiem testowym?',
      'Anna Nowak · 01:20 Zatwierdzam testy integracyjne na wtorek.'
    ].join('\n')
  });
  assert.equal(s2.utteranceCount, 5);
  assert.equal(s2.captureCount, 2);

  // Build digest excluding only the newest two lines
  const digest = mem.buildMemoryDigest({
    recentText: 'Jan Kowalski · 01:05 Co robimy ze środowiskiem testowym?\nAnna Nowak · 01:20 Zatwierdzam testy integracyjne na wtorek.'
  });
  assert.equal(digest.hasEarlierMemory, true);
  assert.ok(digest.earlierLinesCount >= 3);
  assert.match(digest.digestText, /Ustalamy budżet|Początek spotkania/);

  // Epoch / meeting change isolates transcript completely
  const s3 = mem.ingestCapture({
    meetingId: 'mtg-beta',
    epoch: 0,
    capturedAt: 3000,
    text: 'Marta · 00:05 Nowe spotkanie bez historii z poprzedniego.'
  });
  assert.equal(s3.utteranceCount, 1);
  assert.equal(s3.meetingId, 'mtg-beta');
  assert.deepEqual(s3.speakers, ['Marta']);

  // Disable purges RAM and reset clears meeting metadata
  const disabled = mem.setEnabled(false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.utteranceCount, 0);
  mem.setEnabled(true);
  mem.reset();
  assert.equal(mem.getStats().meetingId, null);
});

test('Krok 1 + Krok 2 desktop-requests: multi-turn follow-up, external clipboard assist & rerun without Fireflies verify, and memory wrap-up', async () => {
  const session = new DesktopSession();
  const memory = createMeetingMemory();
  const calls = [];
  const events = [];
  let verifyCalls = 0;
  let captureCalls = 0;

  const reader = {
    capture: async () => {
      captureCalls++;
      return {
        ok: true,
        sourceId: 'ff-1',
        capturedAt: 5000,
        meetingMeta: { meetingId: 'mtg-q4', epoch: 0, stability: 'confirmed' },
        text: [
          'Anna · 01:00 Decyzja: migrujemy API v2 do 15 stycznia.',
          'Piotr · 01:30 Zadanie: przygotuję checklistę wdrożenia do środy.'
        ].join('\n')
      };
    },
    verify: async () => {
      verifyCalls++;
      return { ok: true };
    }
  };

  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ command, context, memoryContext, followUpContext, wrapUpMode }) => {
      calls.push({ id: command.id, instruction: command.instruction, context, memoryContext, followUpContext, wrapUpMode });
      if (wrapUpMode) {
        return {
          text: '- Zatwierdzono migrację **API v2** do 15 stycznia.',
          title: 'Podsumowanie wdrożenia API v2',
          summaryMarkdown: '- Zatwierdzono migrację **API v2** do 15 stycznia.',
          actionItemsMarkdown: '- [ ] Piotr: Checklista wdrożenia (środa)',
          emailDraftMarkdown: 'Cześć,\n\npodsumowując ustalenia: migrujemy API v2 do 15 stycznia.'
        };
      }
      if (followUpContext) {
        return `Follow-up (${followUpContext.turns.length} tury): ${command.instruction}`;
      }
      return `Wynik bazowy dla: ${context.slice(0, 60)}`;
    }
  });

  const desktop = createDesktopRequests({
    reader,
    session,
    service,
    meetingMemory: memory,
    now: () => 5000,
    emit: ev => {
      events.push(ev);
      if (ev.type === 'desktop.preview') {
        desktop.decide(ev.approvalId, 'approve');
      }
    }
  });

  // 1. Follow-up without any previous answer fails closed
  await desktop.followup('f'.repeat(32), { adHocInstruction: 'Rozwiń temat' });
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).code, 'empty_context');

  // 2. Initial Fireflies capture feeds memory and lastExchange
  await desktop.run('summarize', '1'.repeat(32), { fast: true });
  assert.equal(captureCalls, 1);
  assert.equal(memory.getStats().utteranceCount, 2);

  // 3. Two chained follow-ups stay in RAM and verify the active source without reading the transcript again
  await desktop.followup('2'.repeat(32), { adHocInstruction: 'Wypunktuj dla zarządu' });
  const fu1 = events.findLast(e => e.type === 'hint.ready');
  assert.equal(fu1.followUp, true);
  assert.match(calls.at(-1).followUpContext.previousAnswer, /Wynik bazowy/);
  assert.ok(calls.at(-1).followUpContext.turns.length >= 1);

  await desktop.followup('3'.repeat(32), { adHocInstruction: 'Dodaj ryzyka' });
  assert.ok(calls.at(-1).followUpContext.turns.length >= 3);
  assert.equal(captureCalls, 1);
  assert.equal(verifyCalls, 3, 'includes the first verification after capture');

  // 4. External clipboard text in preview mode + rerun without Fireflies verify
  await desktop.runExternalText('summarize', '4'.repeat(32), {
    fast: false,
    sourceKind: 'selection',
    text: 'Klient prosi o skrócenie terminu dostawy o 5 dni roboczych oraz doprecyzowanie SLA.'
  });
  const extReady = events.findLast(e => e.type === 'hint.ready');
  assert.equal(extReady.externalSource, true);
  assert.equal(extReady.sourceKind, 'selection');
  assert.equal(captureCalls, 1);
  assert.equal(verifyCalls, 3, 'includes the first verification after capture');

  await desktop.rerun('ask-risk', '5'.repeat(32));
  const rerunExt = events.findLast(e => e.type === 'hint.ready');
  assert.equal(rerunExt.externalSource, true);
  assert.equal(verifyCalls, 3, 'includes the first verification after capture');

  // 5. Wrap-up uses accumulated Running Context from meetingMemory even after clipboard assist
  await desktop.runWrapUp('6'.repeat(32), {});
  const wrapEvt = events.findLast(e => e.type === 'wrapup.ready');
  assert.ok(wrapEvt);
  assert.equal(wrapEvt.schemaVersion, 1);
  assert.match(wrapEvt.summaryMarkdown, /API v2/);
  assert.match(wrapEvt.actionItemsMarkdown, /Piotr/);
  assert.match(wrapEvt.emailDraftMarkdown, /Cześć/);
  assert.equal(wrapEvt.stats.hasAiDigest, true);
});

test('Krok 2 Notion writer builds safe preview/blocks, handles database/data_source/page writes, and leaves read-only client isolated', async () => {
  const target = parseNotionWriteTarget({
    id: 'https://www.notion.so/myteam/Spotkania-416e1de1f67a8003bce0ff431967e1d3?pvs=4',
    kind: 'database',
    label: 'Baza Spotkań'
  });
  assert.equal(target.id, '416e1de1-f67a-8003-bce0-ff431967e1d3');
  assert.equal(target.kind, 'database');

  const blocks = markdownToNotionBlocks([
    '## Ustalenia',
    '- [ ] Wysłać ofertę',
    '- Punkt zwykły',
    '1. Kolejny krok',
    '> Cytat klienta',
    '---',
    'Akapit końcowy'
  ].join('\n'));
  assert.deepEqual(blocks.map(b => b.type), [
    'heading_2',
    'to_do',
    'bulleted_list_item',
    'numbered_list_item',
    'quote',
    'divider',
    'paragraph'
  ]);
  assert.equal(blocks[1].to_do.checked, false);

  const preview = buildNotionWritePreview({
    target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'page', label: 'Dziennik' },
    title: 'Sync Q4',
    contentMarkdown: '- Ustalono plan',
    clientName: 'Klient Alfa',
    dateIso: '2026-12-04'
  });
  assert.equal(preview.targetKind, 'page');
  assert.ok(preview.blockCount >= 4);

  // Database write discovers title property + maps client/date
  const reqLog = [];
  const dbRes = await commitNotionWrite({
    token: 'ntn_test_write_token',
    target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'database', label: 'Notatki' },
    title: 'Status wdrożenia',
    clientName: 'Klient Alfa',
    dateIso: '2026-12-04',
    contentMarkdown: '## Podsumowanie\n- Wdrożenie na produkcji w poniedziałek.',
    fetchImpl: async (url, init) => {
      reqLog.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/databases/416e1de1-f67a-8003-bce0-ff431967e1d3')) {
        return new Response(JSON.stringify({
          properties: {
            Temat: { type: 'title' },
            Klient: { type: 'select' },
            Data: { type: 'date' }
          }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: '99999999-9999-4999-8999-999999999901',
        url: 'https://www.notion.so/Status-wdrozenia-99999999999949998999999999999901'
      }), { status: 200 });
    }
  });
  assert.equal(dbRes.ok, true);
  assert.equal(dbRes.targetKind, 'database');
  assert.equal(reqLog.length, 2);
  assert.equal(reqLog[1].body.parent.database_id, '416e1de1-f67a-8003-bce0-ff431967e1d3');
  assert.equal(reqLog[1].body.properties.Temat.title[0].text.content, 'Status wdrożenia');
  assert.equal(reqLog[1].body.properties.Klient.select.name, 'Klient Alfa');
  assert.equal(reqLog[1].body.properties.Data.date.start, '2026-12-04');

  // Data source write uses Notion-Version 2025-09-03 and data_source_id parent
  const dsReq = [];
  const dsRes = await commitNotionWrite({
    token: 'ntn_test_write_token',
    target: { id: '55555555-5555-4555-8555-555555555501', kind: 'data_source', label: 'DS' },
    title: 'DS Note',
    contentMarkdown: '- OK',
    fetchImpl: async (url, init) => {
      dsReq.push({ url, version: init.headers['Notion-Version'], body: init.body ? JSON.parse(init.body) : null });
      if (url.includes('/data_sources/')) return new Response(JSON.stringify({ properties: { Name: { type: 'title' } } }), { status: 200 });
      return new Response(JSON.stringify({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), { status: 200 });
    }
  });
  assert.equal(dsRes.ok, true);
  assert.equal(dsReq[0].version, '2025-09-03');
  assert.equal(dsReq[1].body.parent.type, 'data_source_id');

  // Permission error mapping & validation
  const denied = await commitNotionWrite({
    token: 'ntn_test_write_token',
    target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'page' },
    title: 'Blocked',
    contentMarkdown: '- Test',
    fetchImpl: async () => new Response('{}', { status: 403 })
  });
  assert.deepEqual(denied, { ok: false, code: 'notion_write_permission_denied' });

  const missingTok = await commitNotionWrite({
    token: '',
    target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'page' },
    title: 'NoToken',
    contentMarkdown: '- Test'
  });
  assert.deepEqual(missingTok, { ok: false, code: 'notion_token_required' });

  // Verify read-only client isolation remains completely untouched
  const roClient = createNotionClient({ token: 'secret_test_read_only_token_123456' });
  assert.equal(typeof roClient.appendBlockChildren, 'undefined');
  assert.equal(typeof roClient.createPage, 'undefined');
  assert.equal(normalizeNotionSourcesConfig({}).readOnly, true);
  const roSource = readFileSync(resolve(import.meta.dirname, '../notion/notion-client.mjs'), 'utf8');
  assert.doesNotMatch(roSource, /notion-writer|method:\s*['"](?:PATCH|PUT|DELETE)['"]/i);
});

test('E2E desktop-demo worker protocol handles external preview, followup, memory controls, wrapup, and notion-write preview commit', { timeout: 12000 }, async () => {
  const child = spawn(process.execPath, [resolve('integration/live-manual.mjs'), '--desktop-demo'], {
    env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const lines = createInterface({ input: child.stdout });
  const opExt = 'a'.repeat(32);
  const opFu = 'b'.repeat(32);
  const opWu = 'c'.repeat(32);
  const opNw = 'd'.repeat(32);
  const seen = { ext: null, fu: null, wu: null, nw: null, memOff: null, memReset: null };
  let stage = 0;

  try {
    for await (const line of lines) {
      const ev = JSON.parse(line);
      if (ev.type === 'desktop.error' || ev.type === 'command.error') {
        assert.fail(`Unexpected worker error: ${ev.type} ${ev.code}`);
      }
      if (ev.type === 'desktop.preview' && ev.approvalId) {
        child.stdin.write(`decide ${ev.approvalId} approve\n`);
      }
      if (ev.type === 'session.status' && ev.status === 'connected' && stage === 0) {
        stage = 1;
        const extJson = Buffer.from(JSON.stringify({ text: 'Klient pyta o harmonogram i budżet wdrożenia.', sourceKind: 'clipboard' }), 'utf8').toString('base64');
        child.stdin.write(`external ${opExt} summarize preview ${extJson}\n`);
      } else if (ev.type === 'hint.ready' && ev.operationId === opExt && stage === 1) {
        seen.ext = ev;
        stage = 2;
        await sleep(320);
        const fuB64 = Buffer.from('Rozpisz to w 2 krótkich punktach dla klienta.', 'utf8').toString('base64');
        child.stdin.write(`adhoc ${opFu} followup ${fuB64}\n`);
      } else if (ev.type === 'hint.ready' && ev.operationId === opFu && stage === 2) {
        seen.fu = ev;
        stage = 3;
        await sleep(320);
        child.stdin.write(`wrapup ${opWu}\n`);
      } else if (ev.type === 'wrapup.ready' && ev.operationId === opWu && stage === 3) {
        seen.wu = ev;
        stage = 4;
        const nwJson = Buffer.from(JSON.stringify({
          target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'database', label: 'Demo DB' },
          title: 'Demo Wrap-Up',
          contentMarkdown: ev.notionBodyMarkdown,
          clientName: 'Klient Alfa',
          dateIso: '2026-12-04'
        }), 'utf8').toString('base64');
        child.stdin.write(`notion-write ${opNw} ${nwJson}\n`);
      } else if (ev.type === 'notion.written' && ev.operationId === opNw && stage === 4) {
        seen.nw = ev;
        stage = 5;
        child.stdin.write('memory-toggle off\n');
      } else if (ev.type === 'memory.status' && ev.enabled === false && stage === 5) {
        seen.memOff = ev;
        stage = 6;
        child.stdin.write('memory-toggle on\n');
        child.stdin.write('memory-reset\n');
      } else if (ev.type === 'memory.status' && ev.enabled === true && ev.utteranceCount === 0 && stage === 6) {
        seen.memReset = ev;
        break;
      }
    }
    assert.equal(seen.ext?.externalSource, true);
    assert.equal(seen.ext?.reusableContext, true);
    assert.equal(seen.fu?.followUp, true);
    assert.ok(seen.wu?.summaryMarkdown && seen.wu?.actionItemsMarkdown && seen.wu?.emailDraftMarkdown);
    assert.equal(seen.nw?.ok, true);
    assert.equal(seen.nw?.demo, true);
    assert.ok(seen.nw?.blocksWritten >= 1);
    assert.equal(seen.memOff?.enabled, false);
    assert.equal(seen.memReset?.utteranceCount, 0);
  } finally {
    child.kill();
    lines.close();
  }
});

test('UX upgrades: memory getLines/removeLine, silent refresh, wrap-up model+refine, Notion schema inspect & windowTitle', async () => {
  const mem = createMeetingMemory();
  mem.ingestCapture({
    meetingId: 'mtg-ux',
    epoch: 0,
    capturedAt: 1000,
    text: 'Anna · 00:01 Dzien dobry.\nPiotr · 00:05 Szum testowy.\nAnna · 00:10 Ustalono budżet 50k PLN.'
  });
  const lines0 = mem.getLines();
  assert.equal(lines0.length, 3);
  const del = mem.removeLine(1);
  assert.equal(del.removed, true);
  assert.equal(del.stats.utteranceCount, 2);
  assert.deepEqual(del.stats.speakers, ['Anna']);

  const session = new DesktopSession();
  const capturedCalls = [];
  const emitted = [];
  const serviceCalls = [];
  const reader = {
    capture: async () => {
      capturedCalls.push(1);
      return {
        ok: true,
        sourceId: 'ff-ux',
        capturedAt: 7000,
        meetingMeta: { meetingId: 'mtg-ux2', epoch: 0, stability: 'confirmed' },
        text: 'Marek · 01:00 Decyzja o wdrożeniu w poniedziałek.\nAnna · 01:15 Wysyłam maila do klienta.'
      };
    },
    verify: async () => ({ ok: true })
  };
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ command, wrapUpMode, followUpContext }) => {
      serviceCalls.push({ model: command.model, instr: command.instruction, wrapUpMode, followUpContext });
      if (wrapUpMode) {
        return {
          text: 'English wrapup',
          title: 'Monday Rollout Recap',
          summaryMarkdown: '- Go-live approved for Monday.',
          actionItemsMarkdown: '- Anna: Send client email.',
          emailDraftMarkdown: 'Subject: Monday Go-Live'
        };
      }
      return 'Krótki wynik zewnętrzny.';
    }
  });
  const desktop = createDesktopRequests({
    reader,
    session,
    service,
    meetingMemory: mem,
    now: () => 7000,
    emit: ev => emitted.push(ev)
  });

  // Silent refresh updates RAM cleanly with zero OpenAI calls
  const silentRes = await desktop.refreshMemorySilently();
  assert.equal(silentRes.ok, true);
  assert.equal(capturedCalls.length, 1);
  assert.equal(serviceCalls.length, 0);
  assert.equal(emitted.at(-1).type, 'memory.status');
  assert.equal(emitted.at(-1).silentCapture, true);
  assert.equal(emitted.at(-1).utteranceCount, 2);

  // External assist forwards windowTitle
  await desktop.runExternalText('summarize', '1'.repeat(32), {
    fast: true,
    sourceKind: 'clipboard',
    windowTitle: 'Microsoft Teams | Project Sync',
    text: 'Klient prosi o potwierdzenie terminu.'
  });
  assert.equal(emitted.findLast(e => e.type === 'hint.ready').windowTitle, 'Microsoft Teams | Project Sync');

  // Wrap-Up supports explicit modelOverride + refineInstruction
  await desktop.runWrapUp('2'.repeat(32), { modelOverride: 'gpt-5.4', refineInstruction: 'Translate to English' });
  const wu = emitted.findLast(e => e.type === 'wrapup.ready');
  assert.equal(wu.modelId, 'gpt-5.4');
  assert.equal(wu.refined, true);
  assert.equal(wu.title, 'Monday Rollout Recap');
  assert.equal(serviceCalls.at(-1).model, 'gpt-5.4');

  // Schema inspector & extended database properties (project, status, tags)
  const demoSchema = await inspectNotionWriteTarget({ demo: true, target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'database', label: 'Demo' } });
  assert.equal(demoSchema.ok, true);
  assert.ok(demoSchema.fields.some(f => f.role === 'status' && f.options.includes('Zakończone')));

  let writtenProps = null;
  const liveWrite = await commitNotionWrite({
    token: 'ntn_live_test_token',
    target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'database', label: 'CRM' },
    title: 'Sync UX',
    clientName: 'Klient Alfa',
    projectName: 'CPA',
    statusName: 'do przeglądu',
    tags: ['MoM', 'Urgent'],
    dateIso: '2026-12-04',
    contentMarkdown: '- Wdrożono poprawki.',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/databases/416e1de1-f67a-8003-bce0-ff431967e1d3')) {
        return new Response(JSON.stringify({
          properties: {
            Name: { type: 'title' },
            Klient: { type: 'select' },
            Projekt: { type: 'select' },
            Status: { type: 'status', status: { options: [{ name: 'Nowe' }, { name: 'Do przeglądu' }] } },
            Tagi: { type: 'multi_select' },
            Termin: { type: 'date' }
          }
        }), { status: 200 });
      }
      writtenProps = JSON.parse(init.body).properties;
      return new Response(JSON.stringify({ id: '77777777-7777-4777-8777-777777777701' }), { status: 200 });
    }
  });
  assert.equal(liveWrite.ok, true);
  assert.equal(writtenProps.Projekt.select.name, 'CPA');
  assert.equal(writtenProps.Status.status.name, 'Do przeglądu');
  assert.deepEqual(writtenProps.Tagi.multi_select.map(x => x.name), ['MoM', 'Urgent']);
  assert.equal(writtenProps.Termin.date.start, '2026-12-04');
});

test('E2E desktop-demo worker: notion-write-inspect, memory-refresh/dump/delete-line & wrapup refine', { timeout: 12000 }, async () => {
  const child = spawn(process.execPath, [resolve('integration/live-manual.mjs'), '--desktop-demo'], {
    env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const lines = createInterface({ input: child.stdout });
  const opIns = 'e'.repeat(32);
  const opWuEn = 'f'.repeat(32);
  let step = 0;
  let schemaEv = null;
  let linesBefore = 0;
  let linesAfter = 0;
  let enWrapUp = null;

  try {
    for await (const raw of lines) {
      const ev = JSON.parse(raw);
      if (ev.type === 'session.status' && ev.status === 'connected' && step === 0) {
        step = 1;
        const insJson = Buffer.from(JSON.stringify({ target: { id: '416e1de1f67a8003bce0ff431967e1d3', kind: 'database', label: 'Demo DB' } }), 'utf8').toString('base64');
        child.stdin.write(`notion-write-inspect ${opIns} ${insJson}\n`);
      } else if (ev.type === 'notion.write_schema' && ev.operationId === opIns && step === 1) {
        schemaEv = ev;
        step = 2;
        child.stdin.write('memory-refresh\n');
      } else if (ev.type === 'memory.status' && ev.silentCapture === true && step === 2) {
        step = 3;
        child.stdin.write('memory-dump\n');
      } else if (ev.type === 'memory.lines' && step === 3) {
        linesBefore = ev.lines.length;
        step = 4;
        child.stdin.write('memory-delete-line 0\n');
      } else if (ev.type === 'memory.lines' && step === 4) {
        linesAfter = ev.lines.length;
        step = 5;
        const b64Prompt = Buffer.from('Translate to English', 'utf8').toString('base64');
        child.stdin.write(`wrapup ${opWuEn} model:gpt-5.4 b64prompt:${b64Prompt}\n`);
      } else if (ev.type === 'wrapup.ready' && ev.operationId === opWuEn && step === 5) {
        enWrapUp = ev;
        break;
      }
    }
    assert.equal(schemaEv?.ok, true);
    assert.ok(schemaEv?.fields?.some(f => f.role === 'title'));
    assert.ok(linesBefore >= 1);
    assert.equal(linesAfter, linesBefore - 1);
    assert.equal(enWrapUp?.modelId, 'gpt-5.4');
    assert.equal(enWrapUp?.refined, true);
    assert.match(enWrapUp?.title || '', /Meeting Summary/);
  } finally {
    child.kill();
    lines.close();
  }
});

test('E2E desktop-demo worker: hint runs immediately without blocking on notion-sync or memory-refresh', { timeout: 12000 }, async () => {
  const child = spawn(process.execPath, [resolve('integration/live-manual.mjs'), '--desktop-demo'], {
    env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const lines = createInterface({ input: child.stdout });
  const opHint = 'a'.repeat(32);
  let readyEv = null;

  try {
    for await (const raw of lines) {
      const ev = JSON.parse(raw);
      if (ev.type === 'session.status' && ev.status === 'connected') {
        child.stdin.write('notion-sync\n');
        child.stdin.write('memory-refresh\n');
        child.stdin.write(`hint translate-fr ${opHint} fast\n`);
      } else if (ev.type === 'hint.ready' && ev.operationId === opHint) {
        readyEv = ev;
        child.stdin.write('stop\n');
        break;
      }
    }
    assert.ok(readyEv, 'Expected hint.ready without queue stall');
    assert.equal(readyEv.commandId, 'translate-fr');
  } finally {
    child.kill();
    lines.close();
  }
});
