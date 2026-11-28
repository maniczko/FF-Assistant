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

test('FF-158: pipelined fast mode starts OpenAI before restore resolves and aborts cleanly if restore fails', async () => {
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
  assert.ok(aiStartedAt > 0 && captureDoneAt > 0 && aiStartedAt < captureDoneAt, 'OpenAI started in parallel before capture/restore ended');
  const ready = eventsOk.find(e => e.type === 'hint.ready');
  assert.ok(ready);
  assert.equal(ready.latency.restore_ms, 45);
  assert.equal(ready.latency.observe_ms, 10);

  const sessionFail = new DesktopSession();
  const eventsFail = [];
  let aiAborted = false;
  const serviceFail = new ManualHintService({
    session: sessionFail,
    enabled: true,
    cooldownMs: 0,
    generate: ({ signal }) => new Promise((_res, rej) => {
      signal.addEventListener('abort', () => { aiAborted = true; rej(Error('abort')); }, { once: true });
    })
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
  assert.equal(aiAborted, true, 'in-flight OpenAI request aborted on restore failure');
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

  // Pipelined captured event followed by restore_unconfirmed must abort generation and block hint.ready.
  const sessionAbort = new DesktopSession();
  const eventsAbort = [];
  let signalAborted = false;
  let releaseGenerate;
  const generateGate = new Promise(r => { releaseGenerate = r; });
  const svcAbort = new ManualHintService({
    session: sessionAbort,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ signal, onDelta }) => {
      signal.addEventListener('abort', () => { signalAborted = true; releaseGenerate(); }, { once: true });
      onDelta?.({ delta: 'Wczesny token', text: 'Wczesny token' });
      await generateGate;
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
  assert.equal(signalAborted, true);
  assert.equal(eventsAbort.some(e => e.type === 'hint.ready'), false);
  assert.equal(eventsAbort.at(-1).type, 'desktop.error');
  assert.equal(eventsAbort.at(-1).code, 'restore_unconfirmed');
});
