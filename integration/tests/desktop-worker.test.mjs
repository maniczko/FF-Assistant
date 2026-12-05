import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';

const worker=resolve('integration/live-manual.mjs');
const operationId='a'.repeat(32);

test('desktop paid worker requires consent and configured key', () => {
  for (const args of [['--desktop'],['--desktop','--consent','--send-to-openai']]) {
    const result=spawnSync(process.execPath,[worker,...args],{
      env:{...process.env,OPENAI_API_KEY:'',NODE_OPTIONS:''},encoding:'utf8',timeout:5000
    });
    assert.equal(result.status,2);
  }
});

test('desktop paid worker refuses to start without a cost limit even with a key', () => {
  const result=spawnSync(process.execPath,[worker,'--desktop','--consent','--send-to-openai'],{
    env:{...process.env,OPENAI_API_KEY:'synthetic-key',FF_LIVE_BUDGET_FILE:'',NODE_OPTIONS:''},encoding:'utf8',timeout:5000
  });
  assert.equal(result.status,2);
  assert.match(result.stderr,/requires FF_LIVE_BUDGET_FILE/);
  assert.doesNotMatch(result.stderr+result.stdout,/synthetic-key/);
});

test('desktop UI protocol publishes a preview, then accepts only its matching decision', {timeout:8000}, async () => {
  const child=spawn(process.execPath,[worker,'--desktop-demo'],{
    env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:''},stdio:['pipe','pipe','ignore']
  });
  const output=createInterface({input:child.stdout});
  const messages=[];
  try {
    for await (const line of output) {
      const message=JSON.parse(line);
      messages.push(message.type);
      if (message.type==='session.status') {
        child.stdin.write('{"type":"desktop.hint","privacyApproved":true,"text":"Unapproved"}\n');
        child.stdin.write('hint ask-risk '+operationId+'\n');
        child.stdin.write('hint answer-short '+operationId+'\n');
      }
      if (message.type==='desktop.preview') {
        assert.equal(message.operationId,operationId);
        assert.match(message.context,/Jakie są następne kroki\?/);
        assert.ok(!messages.includes('hint.started'));
        child.stdin.write('decide wrong approve\n');
        child.stdin.write('decide '+message.approvalId+' approve\n');
        child.stdin.write('decide '+message.approvalId+' approve\n');
      }
      if (message.type==='hint.ready') {
        assert.equal(message.operationId,operationId);
        assert.equal(message.commandId,'ask-risk');
        assert.ok(Number.isFinite(message.latency.capture_ms));
        break;
      }
      assert.notEqual(message.type,'desktop.error');
    }
    assert.deepEqual(messages.filter(type=>!type.startsWith('session.')),
      ['desktop.preview','hint.started','hint.ready']);
  } finally {
    child.kill();
    output.close();
  }
});

test('desktop coordinator revalidates approved text and blocks stale or cancelled requests', async () => {
  for (const outcome of ['sent','stale_context','cancelled','no_active_recording']) {
    const session=new DesktopSession();
    const approvedText='Pierwsze zdanie.\nJaki jest termin?';
    const messages=[];
    let generations=0;
    let reads=0;
    const service=new ManualHintService({session,enabled:true,generate:async({context})=>{
      generations++;
      assert.equal(context,approvedText);
      return 'Odpowiedź testowa';
    }});
    const reader={capture:async()=>{
      reads++;
      if(outcome==='no_active_recording') return {ok:false,code:outcome,diag:'obs:no_stop_button'};
      return {ok:true,sourceId:'5.6',lastSeconds:10,
        text:reads===2&&outcome==='stale_context'?'Nowa wypowiedź':approvedText};
    }};
    const desktop=createDesktopRequests({reader,session,service,approvalMs:500,emit(message){
      messages.push(message);
      if (message.type==='desktop.preview') queueMicrotask(() => {
        if (outcome==='cancelled') desktop.cancel();
        else desktop.decide(message.approvalId,'approve');
      });
    }});
    await desktop.run('answer-short',operationId);
    if(outcome==='sent') {
      assert.equal(generations,1);
      assert.equal(messages.at(-1).type,'hint.ready');
      await desktop.run('answer-short',operationId);
      assert.equal(generations,1);
    } else {
      assert.equal(generations,0);
      assert.equal(messages.at(-1).code,outcome);
      if (outcome==='no_active_recording') assert.equal(messages.at(-1).diag,'obs:no_stop_button');
    }
  }
});

test('FF-158: fast mode sends only after capture and restoration succeed', async () => {
  const sessionOk = new DesktopSession();
  const eventsOk = [];
  let aiStartedAt = 0;
  let captureDoneAt = 0;
  const serviceOk = new ManualHintService({
    session: sessionOk,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ context }) => {
      aiStartedAt = performance.now();
      assert.equal(context, 'Czy budżet jest zatwierdzony?');
      return 'Potwierdź budżet na piśmie.';
    }
  });
  let capturedOpts = null;
  const readerOk = {
    capture: async (opts) => {
      capturedOpts = opts;
      const { onCaptured } = opts;
      onCaptured?.({
        ok: true,
        sourceId: 'rec-fast',
        capturedAt: Date.now(),
        text: 'Czy budżet jest zatwierdzony?',
        timing: { observe_ms: 10, expand_ms: 15, read_ms: 5, obs_count: 1, reader: 'v2' },
        notices: []
      });
      await new Promise(r => setTimeout(r, 60));
      captureDoneAt = performance.now();
      return {
        ok: true,
        sourceId: 'rec-fast',
        capturedAt: Date.now(),
        text: 'Czy budżet jest zatwierdzony?',
        timing: { settle_ms: 0, restore_ms: 45 },
        notices: []
      };
    },
    stop() {}
  };
  let prewarmed = 0;
  const desktopOk = createDesktopRequests({
    reader: readerOk,
    session: sessionOk,
    service: serviceOk,
    prewarmAi: () => { prewarmed++; },
    emit: m => eventsOk.push(m)
  });
  await desktopOk.run('answer-short', '1'.repeat(32), { fast: true });
  assert.equal(prewarmed, 1);
  assert.ok(Number.isInteger(capturedOpts?.maxTokens) && capturedOpts.maxTokens >= 600 && capturedOpts.maxTokens <= 1500);
  assert.ok(Number.isInteger(capturedOpts?.maxChars) && capturedOpts.maxChars >= 36000);
  assert.ok(aiStartedAt >= captureDoneAt && captureDoneAt > 0, 'OpenAI starts after capture and restoration');
  const ready = eventsOk.find(e => e.type === 'hint.ready');
  assert.ok(ready);
  assert.equal(ready.latency.restore_ms, 45);
  assert.equal(ready.latency.observe_ms, 10);

  const sessionFail = new DesktopSession();
  const eventsFail = [];
  let generationCalls = 0;
  const serviceFail = new ManualHintService({
    session: sessionFail,
    enabled: true,
    cooldownMs: 0,
    generate: async () => { generationCalls++; return 'unexpected'; }
  });
  const readerFail = {
    capture: async ({ onCaptured }) => {
      onCaptured?.({ ok: true, sourceId: 'rec-fail', capturedAt: Date.now(), text: 'Tekst przed błędem restore', notices: [] });
      await new Promise(r => setTimeout(r, 40));
      return { ok: false, code: 'restore_unconfirmed', diag: 'restore:failed' };
    },
    stop() {}
  };
  const desktopFail = createDesktopRequests({
    reader: readerFail,
    session: sessionFail,
    service: serviceFail,
    emit: m => eventsFail.push(m)
  });
  await desktopFail.run('answer-short', '2'.repeat(32), { fast: true });
  assert.equal(generationCalls, 0, 'restore failure must prevent the OpenAI request');
  assert.equal(serviceFail.stats.active, false);
  assert.equal(eventsFail.some(e => e.type === 'hint.ready'), false);
  const errEvt = eventsFail.at(-1);
  assert.equal(errEvt.type, 'desktop.error');
  assert.equal(errEvt.code, 'restore_unconfirmed');

  const sessionPrev = new DesktopSession();
  const eventsPrev = [];
  let previewEmittedBeforeCaptureDone = false;
  let captureFinished = false;
  const desktopPrev = createDesktopRequests({
    reader: {
      capture: async ({ onCaptured }) => {
        onCaptured?.({ ok: true, sourceId: 'rec-prev', capturedAt: Date.now(), text: 'Podgląd podczas zwijania.', notices: [] });
        await new Promise(r => setTimeout(r, 50));
        captureFinished = true;
        return { ok: true, sourceId: 'rec-prev', capturedAt: Date.now(), text: 'Podgląd podczas zwijania.', notices: [] };
      },
      verify: async () => ({ ok: true }),
      stop() {}
    },
    session: sessionPrev,
    service: new ManualHintService({ session: sessionPrev, enabled: true, cooldownMs: 0, generate: async () => 'OK' }),
    emit: m => {
      eventsPrev.push(m);
      if (m.type === 'desktop.preview') {
        previewEmittedBeforeCaptureDone = !captureFinished;
        queueMicrotask(() => desktopPrev.decide(m.approvalId, 'approve'));
      }
    }
  });
  await desktopPrev.run('answer-short', '3'.repeat(32), { fast: false });
  assert.equal(previewEmittedBeforeCaptureDone, true);
  assert.equal(eventsPrev.at(-1).type, 'hint.ready');
});

test('FF-166/FF-168 desktop fast stream emits hint.delta before hint.ready, supports rerun deltas, and aborts cleanly on restore_unconfirmed', async () => {
  const sessionFast = new DesktopSession();
  const eventsFast = [];
  const svcFast = new ManualHintService({
    session: sessionFast,
    enabled: true,
    cooldownMs: 0,
    rerunCooldownMs: 0,
    generate: async ({ commandId, onDelta }) => {
      onDelta?.({ delta: 'Krok 1 ', text: 'Krok 1 ' });
      onDelta?.({ delta: 'gotowy.', text: 'Krok 1 gotowy.' });
      return { text: `Odpowiedz [${commandId}]`, usage: { input_tokens: 10, output_tokens: 5 } };
    }
  });
  const desktopFast = createDesktopRequests({
    reader: {
      capture: async ({ onCaptured }) => {
        onCaptured?.({ ok: true, sourceId: 'rec-fast', capturedAt: Date.now(), text: 'Klient pyta o harmonogram wdrozenia i SLA.', notices: [] });
        return { ok: true, sourceId: 'rec-fast', capturedAt: Date.now(), text: 'Klient pyta o harmonogram wdrozenia i SLA.', notices: [] };
      },
      verify: async () => ({ ok: true }),
      stop() {}
    },
    session: sessionFast,
    service: svcFast,
    emit: m => eventsFast.push(m)
  });

  await desktopFast.run('answer-short', 'a'.repeat(32), { fast: true });
  const types = eventsFast.map(e => e.type);
  assert.equal(types.includes('hint.delta'), true);
  assert.equal(types.indexOf('hint.started') < types.indexOf('hint.delta'), true);
  assert.equal(types.indexOf('hint.delta') < types.indexOf('hint.ready'), true);
  assert.equal(eventsFast.find(e => e.type === 'hint.delta').commandId, 'answer-short');

  eventsFast.length = 0;
  await desktopFast.rerun('ask-risk', 'b'.repeat(32));
  const rerunTypes = eventsFast.map(e => e.type);
  assert.equal(rerunTypes.includes('hint.delta'), true);
  assert.equal(eventsFast.find(e => e.type === 'hint.delta').commandId, 'ask-risk');
  assert.equal(eventsFast.at(-1).type, 'hint.ready');

  // A captured event followed by restore_unconfirmed must never start generation.
  const sessionAbort = new DesktopSession();
  const eventsAbort = [];
  let generationCalls = 0;
  const svcAbort = new ManualHintService({
    session: sessionAbort,
    enabled: true,
    cooldownMs: 0,
    generate: async () => {
      generationCalls++;
      return { text: 'Niepowinno dotrzec' };
    }
  });
  const desktopAbort = createDesktopRequests({
    reader: {
      capture: async ({ onCaptured }) => {
        onCaptured?.({ ok: true, sourceId: 'rec-abort', capturedAt: Date.now(), text: 'Transkrypcja captured przed restore.', notices: [] });
        await new Promise(r => setTimeout(r, 20));
        return { ok: false, code: 'restore_unconfirmed', diag: 'restore:failed' };
      },
      verify: async () => ({ ok: true }),
      stop() {}
    },
    session: sessionAbort,
    service: svcAbort,
    emit: m => eventsAbort.push(m)
  });
  await desktopAbort.run('answer-short', 'c'.repeat(32), { fast: true });
  assert.equal(generationCalls, 0);
  assert.equal(eventsAbort.some(e => e.type === 'hint.ready'), false);
  assert.equal(eventsAbort.at(-1).type, 'desktop.error');
  assert.equal(eventsAbort.at(-1).code, 'restore_unconfirmed');
});

test('Stage 1 reliability: emits explicit busy error for new operationId while active, and aborts silent refresh before manual capture', async () => {
  const { createMeetingMemory } = await import('../live/meeting-memory.mjs');
  const session = new DesktopSession();
  const events = [];
  const memory = createMeetingMemory();
  memory.setEnabled(true);

  let releaseCapture = null;
  let silentCaptureAborted = false;
  let captureCount = 0;
  let activeInCapture = false;

  const reader = {
    capture: ({ signal }) => new Promise(resolve => {
      captureCount++;
      const callNum = captureCount;
      if (activeInCapture) {
        resolve({ ok: false, code: 'busy' });
        return;
      }
      activeInCapture = true;
      if (callNum === 1) {
        // First capture is silent background refresh: holds reader until aborted.
        const finishSilent = () => {
          silentCaptureAborted = true;
          activeInCapture = false;
          resolve({ ok: false, code: 'cancelled' });
        };
        if (signal?.aborted) finishSilent();
        else signal?.addEventListener('abort', finishSilent, { once: true });
        return;
      }
      releaseCapture = () => {
        activeInCapture = false;
        resolve({ ok: true, sourceId: 'rec-stage1', capturedAt: Date.now(), text: 'Klient pyta o status.', notices: [] });
      };
    }),
    verify: async () => ({ ok: true }),
    stop() {}
  };

  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ context }) => `OK: ${context.slice(0, 20)}`
  });

  const desktop = createDesktopRequests({
    reader,
    session,
    service,
    meetingMemory: memory,
    emit: e => events.push(e)
  });

  // 1) Start background silent memory refresh; manual run arrives while silent refresh holds capture.
  const silentPromise = desktop.refreshMemorySilently();
  await new Promise(r => setTimeout(r, 10));
  const op1 = '1'.repeat(32);
  const op2 = '2'.repeat(32);
  const runPromise = desktop.run('answer-short', op1, { fast: true });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(silentCaptureAborted, true, 'manual run must abort ongoing silent memory refresh');

  const silentResult = await silentPromise;
  assert.equal(silentResult.ok, false);
  assert.equal(typeof releaseCapture, 'function', 'manual run should acquire capture cleanly after silent abort');

  // 2) While manual op1 is still active, a new distinct operationId receives explicit busy error (not silent hang).
  await desktop.rerun('summarize', op2);
  const busyEvt = events.find(e => e.type === 'desktop.error' && e.operationId === op2);
  assert.ok(busyEvt, 'distinct operationId must receive explicit desktop.error when active is occupied');
  assert.equal(busyEvt.code, 'busy');

  releaseCapture();
  await runPromise;
  const readyEvt = events.find(e => e.type === 'hint.ready' && e.operationId === op1);
  assert.ok(readyEvt, 'manual run must complete cleanly after aborting silent refresh');
});

test('Stage 2 latency: Fast +notion resolves Notion in parallel during restore and suppresses ambiguous emits on restore failure', async () => {
  const session = new DesktopSession();
  const events = [];
  let resolveNotionStartedBeforeRestore = false;
  let restoreFinished = false;
  let generateCount = 0;
  let resolveCalls = 0;

  const mockNotionService = {
    resolveContextForPrompt: async () => {
      resolveCalls++;
      resolveNotionStartedBeforeRestore = !restoreFinished;
      return {
        ok: true,
        status: 'ready',
        needsClientPick: false,
        indexVersion: 1,
        resolvedClient: 'Klient Alfa',
        candidates: ['Klient Alfa'],
        snippets: [{ title: 'Umowa', url: 'https://www.notion.so/p1', meetingDate: '2026-12-01', evidenceKind: 'decision', excerpt: 'Budżet 50k.' }],
        conflicts: [],
        retrievalMs: 2,
        promptContextText: '[N1] Umowa: Budżet 50k.'
      };
    },
    getIndexVersion: () => 1,
    status: () => ({ state: 'ready', indexVersion: 1 })
  };

  const desktopOk = createDesktopRequests({
    reader: {
      capture: async ({ onCaptured }) => {
        onCaptured?.({
          ok: true,
          sourceId: 'rec-fast-notion',
          capturedAt: Date.now(),
          meetingTitle: 'Klient Alfa sync',
          text: 'Marek: Sprawdźmy ustalenia budżetowe dla Klient Alfa.',
          notices: []
        });
        await new Promise(r => setTimeout(r, 35));
        restoreFinished = true;
        return {
          ok: true,
          sourceId: 'rec-fast-notion',
          capturedAt: Date.now(),
          text: 'Marek: Sprawdźmy ustalenia budżetowe dla Klient Alfa.',
          notices: []
        };
      },
      stop() {}
    },
    session,
    service: new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      notionService: mockNotionService,
      generate: async ({ notionContext }) => {
        generateCount++;
        assert.equal(notionContext?.resolvedClient, 'Klient Alfa');
        return 'OK z Notion';
      }
    }),
    notionService: mockNotionService,
    emit: e => events.push(e)
  });

  await desktopOk.run('answer-short', 'd'.repeat(32), { fast: true, useNotion: true });
  assert.equal(resolveNotionStartedBeforeRestore, true, 'Fast +notion must start Notion resolution concurrently before restore ends');
  assert.equal(resolveCalls, 1, 'Precomputed Notion context must not trigger duplicate resolve call');
  assert.equal(generateCount, 1);
  assert.equal(events.at(-1)?.type, 'hint.ready');

  // If restore fails after onCaptured, ambiguous picker must NOT be emitted; restore_unconfirmed wins.
  const failEvents = [];
  const desktopFail = createDesktopRequests({
    reader: {
      capture: async ({ onCaptured }) => {
        onCaptured?.({ ok: true, sourceId: 'rec-fail-notion', capturedAt: Date.now(), text: 'Nieznany temat.', notices: [] });
        await new Promise(r => setTimeout(r, 15));
        return { ok: false, code: 'restore_unconfirmed' };
      },
      stop() {}
    },
    session: new DesktopSession(),
    service: new ManualHintService({ session: new DesktopSession(), enabled: true, cooldownMs: 0, generate: async () => 'unexpected' }),
    notionService: {
      resolveContextForPrompt: async () => ({
        ok: true,
        status: 'ambiguous',
        needsClientPick: true,
        candidates: ['Klient A', 'Klient B'],
        snippets: [],
        conflicts: [],
        promptContextText: ''
      })
    },
    emit: e => failEvents.push(e)
  });
  await desktopFail.run('answer-short', 'e'.repeat(32), { fast: true, useNotion: true });
  assert.equal(failEvents.some(e => e.type === 'notion.ambiguous'), false, 'restore failure must suppress early ambiguous emit');
  assert.equal(failEvents.at(-1)?.code, 'restore_unconfirmed');
});

test('Faza A: runWrapUp fallback capture records capture_ms and capture timing metrics', async () => {
  const wuEvents = [];
  const wuSession = new DesktopSession();
  const desktop = createDesktopRequests({
    reader: {
      capture: async () => {
        await new Promise(r => setTimeout(r, 15));
        return {
          ok: true,
          sourceId: 'rec-wu',
          capturedAt: Date.now(),
          text: 'Rozmowa koncowa: zatwierdzono wdrozenie na piatek.',
          timing: { observe_ms: 11, read_ms: 22, restore_ms: 33 }
        };
      },
      stop() {}
    },
    session: wuSession,
    service: new ManualHintService({
      session: wuSession,
      enabled: true,
      cooldownMs: 0,
      rerunCooldownMs: 0,
      generate: async () => ({
        title: 'Podsumowanie',
        summaryMarkdown: '- Zatwierdzono piatek.',
        actionItemsMarkdown: '- Brak',
        emailDraftMarkdown: 'Temat: OK',
        notionBodyMarkdown: '## OK',
        text: '- Zatwierdzono piatek.',
        fullText: '- Zatwierdzono piatek.'
      })
    }),
    emit: e => wuEvents.push(e)
  });

  await desktop.runWrapUp('f'.repeat(32), {});
  const ready = wuEvents.find(e => e.type === 'wrapup.ready');
  assert.ok(ready);
  assert.equal(typeof ready.latency.capture_ms, 'number');
  assert.ok(ready.latency.capture_ms > 0);
  assert.equal(ready.latency.observe_ms, 11);
  assert.equal(ready.latency.read_ms, 22);
  assert.equal(ready.latency.restore_ms, 33);
});
