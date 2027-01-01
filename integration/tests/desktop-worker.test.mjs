import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createDesktopReader} from '../capture/desktop-reader.mjs';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {createMeetingIdentityResolver} from '../capture/meeting-identity.mjs';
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
  const identity=createMeetingIdentityResolver();
  const saved=identity.resolve({sourceId:'rec-prev',text:'Previous meeting',externalMeetingId:'clientAlpha'});
  const readerFail = {
    capture: async ({ onCaptured }) => {
      onCaptured?.({ ok: true, sourceId: 'rec-fail', meetingHint:'clientBeta', capturedAt: Date.now(), text: 'Tekst przed błędem restore', notices: [] });
      await new Promise(r => setTimeout(r, 40));
      return { ok: false, code: 'restore_unconfirmed', diag: 'restore:failed' };
    },
    stop() {}
  };
  const desktopFail = createDesktopRequests({
    reader: readerFail,meetingIdentity:identity,
    session: sessionFail,
    service: serviceFail,
    emit: m => eventsFail.push(m)
  });
  await desktopFail.run('answer-short', '2'.repeat(32), { fast: true });
  assert.equal(identity.current().meetingId,saved.meetingId);
  assert.equal(identity.current().epoch,saved.epoch);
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

test('Pakiet 1A: runWrapUp retains emailDraftMarkdown in follow-up state and getEmotionFallbackContext skips clipboard captures', async () => {
  const wuEvents = [];
  const followContexts = [];
  let currentClock = 1000;
  let currentSource = "m-p1a";
  let seq = 1;
  const sess = new DesktopSession();
  const desktop = createDesktopRequests({
    now: () => currentClock,
    reader: {
      async capture({ source } = {}) {
        seq++;
        return {
          ok: true,
          captureVersion: seq,
          sourceId: 'm-p1a',
          capturedAt: currentClock,
          text: 'Ustalono termin 15 stycznia oraz budzet 50000 PLN.'
        };
      },
      async verify({ sourceId }) { return { ok: sourceId === currentSource }; },
      async stop() {}
    },
    session: sess,
    service: new ManualHintService({
      session: sess,
      enabled: true,
      cooldownMs: 0,
      rerunCooldownMs: 0,
      generate: async ({ wrapUpMode, followUpContext }) => {
        if (followUpContext) followContexts.push(followUpContext);
        if (wrapUpMode) {
          return {
            title: 'Podsumowanie',
            summaryMarkdown: '- Termin 15 stycznia.',
            actionItemsMarkdown: '- Brak',
            emailDraftMarkdown: 'Temat: Podsumowanie Q1\nBudzet 50000 PLN potwierdzony.',
            notionBodyMarkdown: '## Q1',
            text: '- Termin 15 stycznia.',
            fullText: '- Termin 15 stycznia.'
          };
        }
        return { text: 'Potwierdzam szkic z kwota 50000 PLN.', fullText: 'Potwierdzam szkic z kwota 50000 PLN.' };
      }
    }),
    emit: e => wuEvents.push(e)
  });

  await desktop.runWrapUp('e'.repeat(32), {});
  const ready = wuEvents.find(e => e.type === 'wrapup.ready');
  assert.ok(ready);
  assert.match(desktop.getEmotionFallbackContext()?.text || '', /15 stycznia/);

  await desktop.followup('b'.repeat(32), { adHocInstruction: 'Jak brzmi szkic email?' });
  assert.equal(followContexts.length, 1);
  assert.match(followContexts[0].previousAnswer, /Temat: Podsumowanie Q1/);

  currentSource = 'another-meeting';
  await desktop.followup('d'.repeat(32), { adHocInstruction: 'Repeat the draft' });
  assert.equal(wuEvents.at(-1).code, 'stale_context');
  assert.equal(followContexts.length, 1);

  // External clipboard capture must replace lastCaptured with clipboard source so getEmotionFallbackContext skips it
  await desktop.runExternalText('answer-short', 'c'.repeat(32), { text: 'Skopiowany obcy tekst ze schowka spoza spotkania.', fast: true });
  assert.equal(desktop.getEmotionFallbackContext().text, '');
});

test('manual request auto-opens Fireflies Live pill on obs:live_panel_closed while automatic background mode stays passive', async () => {
  const sessionManual = new DesktopSession();
  const manualEvents = [];
  let captureAttempt = 0;
  let openCalls = 0;
  const desktopManual = createDesktopRequests({
    reader: {
      async capture({ onCaptured } = {}) {
        captureAttempt++;
        if (captureAttempt === 1) {
          return { ok: false, code: 'no_active_recording', diag: 'obs:live_panel_closed,windows=2' };
        }
        const frame = {
          ok: true,
          sourceId: 'rec-auto-open',
          capturedAt: Date.now(),
          text: 'Klient prosi o oferte do piatku.',
          diag: 'v2:ok,root=live',
          notices: []
        };
        onCaptured?.(frame);
        return frame;
      },
      async openLiveSurface() {
        openCalls++;
        return { ok: true, code: null };
      },
      async stop() {}
    },
    session: sessionManual,
    service: new ManualHintService({
      session: sessionManual,
      enabled: true,
      cooldownMs: 0,
      generate: async ({ context }) => `Odpowiedz: ${context}`
    }),
    emit: ev => manualEvents.push(ev)
  });

  await desktopManual.run('answer-short', 'd'.repeat(32), { fast: true, automatic: false });
  assert.equal(openCalls, 1);
  assert.equal(captureAttempt, 2);
  assert.ok(manualEvents.some(e => e.type === 'desktop.stage' && e.stage === 'opening_live_panel'));
  const ready = manualEvents.find(e => e.type === 'hint.ready');
  assert.ok(ready);
  assert.match(ready.latency?.diag || '', /auto_open_live=1/);

  // Background automatic checks never auto-open Fireflies Live Assist windows.
  const sessionAuto = new DesktopSession();
  const autoEvents = [];
  let autoOpenCalls = 0;
  const desktopAuto = createDesktopRequests({
    reader: {
      async capture() {
        return { ok: false, code: 'no_active_recording', diag: 'obs:live_panel_closed,windows=2' };
      },
      async openLiveSurface() {
        autoOpenCalls++;
        return { ok: true, code: null };
      },
      async stop() {}
    },
    session: sessionAuto,
    service: new ManualHintService({
      session: sessionAuto,
      enabled: true,
      cooldownMs: 0,
      generate: async () => 'unused'
    }),
    emit: ev => autoEvents.push(ev)
  });

  await desktopAuto.run('suggest-questions', 'e'.repeat(32), { fast: true, automatic: true });
  assert.equal(autoOpenCalls, 0);
  const autoErr = autoEvents.find(e => e.type === 'desktop.error');
  assert.equal(autoErr?.code, 'no_active_recording');
  assert.equal(autoErr?.diag, 'obs:live_panel_closed,windows=2');

  // If auto-opening fails, keep the explicit live_panel_closed error for manual fix button fallback.
  const sessionFailOpen = new DesktopSession();
  const failOpenEvents = [];
  let failOpenCaptureCalls = 0;
  const desktopFailOpen = createDesktopRequests({
    reader: {
      async capture() {
        failOpenCaptureCalls++;
        return { ok: false, code: 'no_active_recording', diag: 'obs:live_panel_closed,windows=2' };
      },
      async openLiveSurface() {
        return { ok: false, code: 'open_failed' };
      },
      async stop() {}
    },
    session: sessionFailOpen,
    service: new ManualHintService({
      session: sessionFailOpen,
      enabled: true,
      cooldownMs: 0,
      generate: async () => 'unused'
    }),
    emit: ev => failOpenEvents.push(ev)
  });

  await desktopFailOpen.run('answer-short', 'f'.repeat(32), { fast: true, automatic: false });
  assert.equal(failOpenCaptureCalls, 1);
  const failErr = failOpenEvents.find(e => e.type === 'desktop.error');
  assert.equal(failErr?.code, 'no_active_recording');
  assert.equal(failErr?.diag, 'obs:live_panel_closed,windows=2');
});

test('captureWithAutoOpen handles docked Open Fireflies pill (dock=open_fireflies) for manual requests only', async () => {
  const dockDiag = 'obs:live_panel_closed,dock=open_fireflies,sz=1434x153,w=1,b=2,sr=0,n=0,t=0';

  const sessionManual = new DesktopSession();
  const manualEvents = [];
  let manualAttempt = 0;
  let manualOpenCalls = 0;
  const desktopManual = createDesktopRequests({
    reader: {
      async capture({ onCaptured } = {}) {
        manualAttempt++;
        if (manualAttempt === 1) {
          return { ok: false, code: 'no_active_recording', diag: dockDiag };
        }
        const frame = {
          ok: true,
          sourceId: 'rec-dock-open',
          capturedAt: Date.now(),
          text: 'Potwierdzam uruchomienie Live Assist z dokowanej pastylki.',
          diag: 'v2:ok,root=live',
          notices: []
        };
        onCaptured?.(frame);
        return frame;
      },
      async openLiveSurface() {
        manualOpenCalls++;
        return { ok: true, code: null };
      },
      async stop() {}
    },
    session: sessionManual,
    service: new ManualHintService({
      session: sessionManual,
      enabled: true,
      cooldownMs: 0,
      generate: async ({ context }) => `Odpowiedz: ${context}`
    }),
    emit: ev => manualEvents.push(ev)
  });

  await desktopManual.run('answer-short', '1'.repeat(32), { fast: true, automatic: false });
  assert.equal(manualOpenCalls, 1);
  assert.equal(manualAttempt, 2);
  const ready = manualEvents.find(e => e.type === 'hint.ready');
  assert.ok(ready);
  assert.match(ready.latency?.diag || '', /auto_open_live=1/);

  const sessionAuto = new DesktopSession();
  const autoEvents = [];
  let autoOpenCalls = 0;
  const desktopAuto = createDesktopRequests({
    reader: {
      async capture() {
        return { ok: false, code: 'no_active_recording', diag: dockDiag };
      },
      async openLiveSurface() {
        autoOpenCalls++;
        return { ok: true, code: null };
      },
      async stop() {}
    },
    session: sessionAuto,
    service: new ManualHintService({
      session: sessionAuto,
      enabled: true,
      cooldownMs: 0,
      generate: async () => 'unused'
    }),
    emit: ev => autoEvents.push(ev)
  });

  await desktopAuto.run('suggest-questions', '2'.repeat(32), { fast: true, automatic: true });
  assert.equal(autoOpenCalls, 0);
  const autoErr = autoEvents.find(e => e.type === 'desktop.error');
  assert.equal(autoErr?.code, 'no_active_recording');
  assert.equal(autoErr?.diag, dockDiag);
});

test('createDesktopReader writes bounded privacy-safe diagnostics to FF_CAPTURE_DIAG_LOG without leaking text or usernames', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-diag-log-'));
  const diagLogPath = join(dir, 'capture-diag.jsonl');
  try {
    const reader = createDesktopReader({
      env: {
        ...process.env,
        FF_CAPTURE_JOURNAL_DIR: dir,
        FF_CAPTURE_DIAG_LOG: diagLogPath
      },
      spawnProcess: () => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.kill = () => {};
        queueMicrotask(() => {
          child.stderr.end('At C:\\Users\\SecretPerson\\AppData\\script.ps1:1\n');
          child.stdout.end(JSON.stringify({
            ok: false,
            code: 'open_failed',
            meta: {
              pidCount: 1,
              winCount: 1,
              windows: [{
                kind: 'Fireflies.ai',
                off: false,
                sz: '1280x800',
                controls: { Recording: 'on', Copy_transcript: 'disabled', SecretSpeech: 'on' }
              }]
            }
          }) + '\n');
          child.emit('close', 2);
        });
        return child;
      }
    });
    const res = await reader.openLiveSurface();
    assert.deepEqual(res, { ok: false, code: 'open_failed' });
    const lines = readFileSync(diagLogPath, 'utf8').trim().split(/\r?\n/);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.kind, 'open_live');
    assert.equal(entry.ok, false);
    assert.equal(entry.code, 'open_failed');
    assert.equal(entry.meta.windows[0].kind, 'Fireflies.ai');
    assert.equal(entry.meta.windows[0].controls.Recording, 'on');
    assert.equal(entry.meta.windows[0].controls.Copy_transcript, 'disabled');
    assert.equal(entry.meta.windows[0].controls.SecretSpeech, undefined); // non-allowlisted control keys stripped
    assert.ok(!lines[0].includes('SecretPerson'), 'username path must be redacted in stderr');
    assert.match(entry.stderr, /<user>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createDesktopReader.openLiveSurface spawns Open-FirefliesLiveSurface.ps1 without secrets and handles abort', async () => {
  let seenArgs = null;
  let seenEnv = null;
  const readerOk = createDesktopReader({
    env: { ...process.env, OPENAI_API_KEY: 'sk-test-secret', FIREFLIES_API_KEY: 'ff-secret', NOTION_API_KEY: 'ntn-secret' },
    spawnProcess: (_exe, args, opts) => {
      seenArgs = args;
      seenEnv = opts.env;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end('{"ok":true,"code":null}\n');
        child.emit('close', 0);
      });
      return child;
    }
  });
  const okRes = await readerOk.openLiveSurface();
  assert.deepEqual(okRes, { ok: true, code: null });
  assert.ok(Array.isArray(seenArgs) && seenArgs.some(a => String(a).endsWith('Open-FirefliesLiveSurface.ps1')));
  assert.equal(seenEnv.OPENAI_API_KEY, undefined);
  assert.equal(seenEnv.FIREFLIES_API_KEY, undefined);
  assert.equal(seenEnv.NOTION_API_KEY, undefined);

  let killed = false;
  const ac = new AbortController();
  const readerAbort = createDesktopReader({
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.kill = () => { killed = true; };
      return child;
    }
  });
  const p = readerAbort.openLiveSurface({ signal: ac.signal });
  ac.abort();
  const cancelRes = await p;
  assert.deepEqual(cancelRes, { ok: false, code: 'cancelled' });
  assert.equal(killed, true);
});

test('FF-178: BOM on the first desktop command preserves the current suggestion baseline', {timeout:8000}, async () => {
  const child=spawn(process.execPath,[worker,'--desktop-demo'],{
    env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:'',NOTION_API_KEY:''},stdio:['pipe','pipe','ignore']
  });
  const output=createInterface({input:child.stdout});
  const token='b'.repeat(32);
  try {
    child.stdin.write('\uFEFFauto-start '+token+' 30 local negotiation,conflict,action,reply,question,risk,language,english\r\n');
    for await(const line of output){
      const msg=JSON.parse(line);
      if(msg.type!=='auto.status') continue;
      assert.equal(msg.token,token);
      assert.equal(msg.state,'active');
      if(msg.reason==='baseline') return;
    }
    assert.fail('Missing suggestion baseline');
  } finally { output.close(); child.kill(); }
});

test('FF-119: worker starts suggestions with a per-category profile and refuses a damaged one', {timeout:8000}, async () => {
  const {encodeProfileArg}=await import('../live/suggestion-profile.mjs');
  const child=spawn(process.execPath,[worker,'--desktop-demo'],{
    env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:'',NOTION_API_KEY:''},stdio:['pipe','pipe','ignore']
  });
  const output=createInterface({input:child.stdout});
  const [bad,allOff,good]=['a','b','c'].map(c=>c.repeat(32));
  const off=Object.fromEntries(['question','risk','action','conflict','reply','language','negotiation','english'].map(c=>[c,{level:'off'}]));
  const seen=[];
  // A missing event must fail the test, not hang it: the worker is killed and the loop ends.
  const guard=setTimeout(()=>child.kill(),6000);
  try {
    child.stdin.write('auto-start '+bad+' 30 local question '+Buffer.from('{"version":2}').toString('base64')+'\n');
    child.stdin.write('auto-start '+allOff+' 30 local question '+encodeProfileArg({categories:off})+'\n');
    child.stdin.write('auto-start '+good+' 30 local question '+encodeProfileArg({seconds:30,categories:{question:{level:'auto',threshold:'strict'}}})+'\n');
    for await(const line of output){
      const msg=JSON.parse(line);
      if(msg.type!=='auto.status') continue;
      seen.push([msg.token[0],msg.state,msg.reason]);
      if(msg.token===good&&msg.reason==='baseline') break;
    }
    assert.deepEqual(seen.filter(s=>s[0]!=='c'),[['a','off','invalid_profile'],['b','off','unavailable']]);
    assert.ok(seen.some(s=>s[0]==='c'&&s[2]==='baseline'));
  } finally { clearTimeout(guard); output.close(); child.kill(); }
});

test('FF-116: worker accepts auto-accept/auto-dismiss only with an offer id; a stale click sends nothing', {timeout:8000}, async () => {
  const child=spawn(process.execPath,[worker,'--desktop-demo'],{
    env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:'',NOTION_API_KEY:''},stdio:['pipe','pipe','ignore']
  });
  const output=createInterface({input:child.stdout});
  const token='d'.repeat(32);
  const seen=[];
  try {
    child.stdin.write('auto-accept o1\n');                       // nothing running yet
    child.stdin.write('auto-accept ../etc\nauto-dismiss o1 extra\n');   // malformed: ignored
    child.stdin.write('auto-start '+token+' 30 paid question,action\n');
    for await(const line of output){
      const msg=JSON.parse(line);
      if(!/^auto\./.test(msg.type)) continue;
      seen.push(msg);
      if(msg.type==='auto.status'&&msg.reason==='baseline'){ child.stdin.write('auto-accept o7\n'); continue; }
      if(msg.type==='auto.offer.rejected'&&msg.offerId==='o7') break;
    }
    const rejected=seen.filter(m=>m.type==='auto.offer.rejected');
    assert.deepEqual(rejected.map(m=>[m.offerId,m.reason]),[['o1','stopped'],['o7','withdrawn']]);
    assert.equal(seen.some(m=>m.type==='auto.suggestion'),false);
  } finally { output.close(); child.kill(); }
});

test('followup succeeds across extended conversation age up to 4x maxContextAgeMs while still enforcing verify', async () => {
  const session = new DesktopSession();
  let clock = 1000;
  let verifyOk = true;
  const events = [];
  const desktop = createDesktopRequests({
    reader: {
      capture: async () => ({
        ok: true,
        sourceId: 'v2-rec-1',
        capturedAt: clock,
        meetingMeta: { meetingId: 'mtg-1', epoch: 0, stability: 'confirmed' },
        text: 'Klient pyta o termin uruchomienia projektu w styczniu.'
      }),
      verify: async () => (verifyOk ? { ok: true } : { ok: false, code: 'source_changed' })
    },
    session,
    maxContextAgeMs: 1000,
    now: () => clock,
    service: new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      generate: async ({ followUpContext }) => (followUpContext ? 'Odpowiedź follow-up.' : 'Odpowiedź bazowa.')
    }),
    emit: e => events.push(e)
  });

  await desktop.run('answer-short', '1'.repeat(32), { fast: true });
  // Advance past maxContextAgeMs (1000ms) but within 4x followUpVerifyWindowMs (4000ms)
  clock += 2500;
  await desktop.followup('2'.repeat(32), { adHocInstruction: 'Doprecyzuj datę' });
  assert.equal(events.findLast(e => e.type === 'hint.ready')?.followUp, true);

  // If recording actually changed, followup still fails closed with stale_context
  verifyOk = false;
  await desktop.followup('3'.repeat(32), { adHocInstruction: 'Kolejne pytanie' });
  assert.equal(events.at(-1).code, 'stale_context');
});
test('Preview overlaps local lookup with restoration but hides stale or unverified results',async()=>{
  for(const mode of ['normal','switch','failure','title']){
    let restored=false,revision=1;
    const calls=[],events=[];
    const frame={ok:true,sourceId:'123.45',text:'Synthetic review of project costs.',meetingTitle:'Alpha',capturedAt:Date.now()};
    const host=createDesktopRequests({
      reader:{async capture({onCaptured}){
        onCaptured(frame);
        restored=true;
        if(mode==='switch')revision++;
        if(mode==='failure')return {ok:false,code:'restore_failed'};
        return mode==='title'?{...frame,meetingTitle:'Beta'}:frame;
      },stop(){}},
      session:{clear(){}},service:{cancel(){},request(){assert.fail('denied preview must not send')}},
      notionService:{
        getPinRevision:()=>revision,
        async resolveContextForPrompt(opts){
          calls.push([restored,opts.meetingTitle,opts.allowExternalEmbedding]);
          return {ok:true,status:'ready',pinRevision:revision,resolvedClient:opts.meetingTitle,snippets:[]};
        }},
      emit(ev){
        events.push(ev);
        if(ev.type==='desktop.preview')queueMicrotask(()=>host.decide(ev.approvalId,'deny'));
      }});
    await host.run('answer-short','b'.repeat(32),{useNotion:true});
    assert.deepEqual(calls[0],[false,'Alpha',false]);
    assert.equal(calls.length,mode==='title'?2:1);
    const preview=events.find(e=>e.type==='desktop.preview');
    if(mode==='switch'||mode==='failure')assert.equal(preview,undefined);
    else assert.equal(preview.notion.client,mode==='title'?'Beta':'Alpha');
    if(mode==='switch')assert.ok(events.some(e=>e.code==='stale_notion_index'));
    await host.stop();
  }
});
