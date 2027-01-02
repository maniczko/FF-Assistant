import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOpenAIHintGenerator, createPersistentHttpsTransport} from '../live/openai-hint-client.mjs';
function fakeResponse(text='Możesz doprecyzować termin?'){
 return {ok:true, text:async()=>JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]})};
}
test('Responses API: store false, no tools, capped output, untrusted data isolated',async()=>{
 let called=0;
 const key='test-only-key-NOT-A-REAL-TOKEN';
 const fn=createOpenAIHintGenerator({apiKey:key,fetchImpl:async (url,opts)=>{
  called++;
  assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(opts.headers.Authorization,'Bearer '+key);
  const body=JSON.parse(opts.body);
  assert.equal(body.store,false);assert.equal(body.max_output_tokens,240);
  assert.equal(body.input[0].role,'developer');assert.equal(body.input[1].role,'user');
  assert.ok(!Object.hasOwn(body,'tools'));
  assert.match(body.input[1].content,/tajny testowy kontekst/);
  assert.match(body.input[0].content,/NIEZAUFANE DANE/);
  return fakeResponse();
 }});
 assert.equal(await fn({context:'tajny testowy kontekst',commandId:'ask-risk'}),'Możesz doprecyzować termin?');
 assert.equal(called,1);
});
test('provider HTTP error never gets printed by client',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>({ok:false,status:401,text:async()=>'{"private":"secret"}'})});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'next-step'}),e=>e.message==='openai_unauthorized');
});
test('provider timeout is sanitized',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',timeoutMs:500,fetchImpl:async (_url,opts)=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('private provider details'))))});
 const keepAlive=setTimeout(()=>{},1000);
 try {await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),e=>e.message==='openai_timeout');}
 finally {clearTimeout(keepAlive);}
});
test('incomplete response rejected',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:'incomplete',output:[]})})});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),/incomplete_response/);
});
test('overlong output rejected',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>fakeResponse('x'.repeat(501))});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),/invalid_answer/);
});
test('invalid API model and missing key rejected locally',()=>{
 assert.throws(()=>createOpenAIHintGenerator({apiKey:''}),/openai_key_required/);
 assert.throws(()=>createOpenAIHintGenerator({apiKey:'fake',model:'https://evil.example'}),/invalid_model_name/);
});
test('abort signal is propagated to HTTP fetch',async()=>{
 const controller=new AbortController();
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async (_url,opts)=>{
  assert.equal(opts.signal.aborted,false);
  controller.abort();
  assert.equal(opts.signal.aborted,true);
  throw Error('abort');
 }});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short',signal:controller.signal}),/abort/);
});

test('Responses API optionally returns metered usage for persistent cost settlement',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'test-not-real',returnUsage:true,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:'completed',usage:{input_tokens:120,output_tokens:20},output:[{type:'message',content:[{type:'output_text',text:'Odpowiedz krótko.'}]}]})})});
 assert.deepEqual(await fn({context:'Fikcyjne pytanie',commandId:'answer-short'}),{text:'Odpowiedz krótko.',usage:{input_tokens:120,output_tokens:20}});
});

test('live opt-in without a valid price file fails before any Fireflies connection',()=>{
 const worker=new URL('../live-manual.mjs',import.meta.url);
 const env={PATH:process.env.PATH,FIREFLIES_API_KEY:'fake-only',FIREFLIES_TRANSCRIPT_ID:'synthetic-only',OPENAI_API_KEY:'fake-only',FF_OPENAI_MODEL:'gpt-test-only'};
 const result=spawnSync(process.execPath,[fileURLToPath(worker),'--live','--consent','--send-to-openai'],{encoding:'utf8',timeout:3000,env});
 assert.equal(result.status,2);
 assert.equal(result.stdout,'');
 assert.match(result.stderr,/cost guard requires/i);
 assert.doesNotMatch(result.stderr,/fake-only|synthetic-only/);
});

test('live preflight rejects missing or invalid prices, missing consent and missing key without network',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ff-guard-'));
 try {
  const worker=fileURLToPath(new URL('../live-manual.mjs',import.meta.url));
  const hook=new URL('../test-fixtures/block-network.mjs',import.meta.url).href;
  const invalid=join(dir,'invalid.json'); writeFileSync(invalid,'{"invalid":true}');
  const marker=join(dir,'network-attempt');
  const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,FIREFLIES_API_KEY:'fake-only',FIREFLIES_TRANSCRIPT_ID:'synthetic-only',OPENAI_API_KEY:'fake-only',FF_OPENAI_MODEL:'gpt-test-only',FF_TEST_NETWORK_MARKER:marker};
  const flags=['--live','--consent','--send-to-openai'];
  const cases=[
   {args:flags,env:{...env,FF_LIVE_BUDGET_FILE:join(dir,'missing.json')},reason:/cost guard requires/i},
   {args:flags,env:{...env,FF_LIVE_BUDGET_FILE:invalid},reason:/cost guard requires/i},
   {args:['--live'],env,reason:/requires BOTH/i},
   {args:flags,env:{...env,OPENAI_API_KEY:''},reason:/Missing FIREFLIES_API_KEY/i},
  ];
  for(const c of cases){
   const result=spawnSync(process.execPath,['--import',hook,worker,...c.args],{encoding:'utf8',timeout:5000,env:c.env});
   assert.equal(result.status,2,result.stderr); assert.equal(result.stdout,'');
   assert.match(result.stderr,c.reason); assert.equal(existsSync(marker),false,'network operation attempted');
  }
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('FF-155 / FF-149: gpt-5 defaults reasoning.effort=none, respects off override, and measures headers_ms via timings', async () => {
  const { createOpenAIHintGenerator } = await import('../live/openai-hint-client.mjs');
  const seenBodies = [];
  const fakeFetch = async (_url, init) => {
    seenBodies.push(JSON.parse(init.body));
    return {
      ok: true,
      async text() {
        return JSON.stringify({
          status: 'completed',
          output: [{ content: [{ type: 'output_text', text: 'Krótka odpowiedź testowa.' }] }],
          usage: { input_tokens: 90, output_tokens: 15, output_tokens_details: { reasoning_tokens: 0 } }
        });
      }
    };
  };

  const timings = {};
  const genGpt5 = createOpenAIHintGenerator({ apiKey: 'fake-key', model: 'gpt-5.4-mini', fetchImpl: fakeFetch, returnUsage: true });
  const r1 = await genGpt5({ context: 'Testowy fragment rozmowy.', commandId: 'answer-short', timings });
  assert.equal(r1.text, 'Krótka odpowiedź testowa.');
  assert.equal('timings' in r1, false);
  assert.equal(typeof timings.headers_ms, 'number');
  assert.ok(timings.headers_ms >= 0);
  assert.deepEqual(seenBodies[0].reasoning, { effort: 'none' });

  const genOff = createOpenAIHintGenerator({ apiKey: 'fake-key', model: 'gpt-5.4-mini', fetchImpl: fakeFetch, reasoningEffort: 'off' });
  await genOff({ context: 'Testowy fragment rozmowy.', commandId: 'answer-short' });
  assert.equal('reasoning' in seenBodies[1], false);

  const gen41 = createOpenAIHintGenerator({ apiKey: 'fake-key', model: 'gpt-4.1-mini', fetchImpl: fakeFetch });
  await gen41({ context: 'Testowy fragment rozmowy.', commandId: 'answer-short' });
  assert.equal('reasoning' in seenBodies[2], false);
});

test('FF-162 / FF-163: single-Markdown output omits JSON wrapper by default, derives preview, and exposes prewarm/close', async () => {
  const { createOpenAIHintGenerator } = await import('../live/openai-hint-client.mjs');
  const bodies = [];
  const longMd = '## Kluczowe ustalenia\n\n- Pierwszy ważny punkt dotyczący harmonogramu i odpowiedzialności zespołu.\n- Drugi bardzo rozbudowany punkt o ryzykach wdrożenia, zależnościach od dostawców oraz wymaganej akceptacji prawnej.\n- Trzeci szczegółowy punkt z datami, kosztami oraz warunkami brzegowymi na kolejne tygodnie pracy.\n- Czwarty szczegółowy punkt przekraczający limit krótkiego podglądu dla karty widgetu FF Assistant.\n- Piąty końcowy punkt z pytaniem otwartym do decyzji zarządu i potwierdzeniem terminu.\n- Szósty dodatkowy punkt z pełną listą kontrolną weryfikacji końcowej przed wdrożeniem.';
  assert.ok(longMd.length > 480);
  let replyText = 'Bonjour, le déploiement est validé pour vendredi.';
  const gen = createOpenAIHintGenerator({
    apiKey: 'fake-key',
    dualOutput: true,
    returnUsage: true,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        async text() {
          return JSON.stringify({
            status: 'completed',
            output: [{ content: [{ type: 'output_text', text: replyText }] }],
            usage: { input_tokens: 80, output_tokens: 30 }
          });
        }
      };
    }
  });
  assert.equal(typeof gen.prewarm, 'function');
  assert.equal(typeof gen.close, 'function');
  gen.close();
  assert.doesNotThrow(() => gen.prewarm());

  const tr = await gen({ context: 'Wdrożenie jest potwierdzone na piątek.', commandId: 'translate-fr' });
  assert.doesNotMatch(bodies[0].input[0].content, /zwróć WYŁĄCZNIE poprawny obiekt JSON/);
  assert.equal(tr.text, replyText);
  assert.equal(tr.fullText, replyText);
  assert.equal(tr.shortComplete, true);
  assert.equal(tr.needsFull, false);

  replyText = longMd;
  const sum = await gen({ context: 'Długie spotkanie projektowe.', commandId: 'summarize' });
  assert.doesNotMatch(bodies[1].input[0].content, /zwróć WYŁĄCZNIE poprawny obiekt JSON/);
  assert.match(bodies[1].input[0].content, /czystym, zwięzłym Markdownem/);
  assert.equal(sum.fullText, longMd);
  assert.ok(sum.text.length <= 480 && sum.text.length > 50);
  assert.equal(sum.shortComplete, false);
  assert.equal(sum.needsFull, true);

  const prevEnv = process.env.FF_OPENAI_DUAL_OUTPUT;
  process.env.FF_OPENAI_DUAL_OUTPUT = 'json';
  try {
    await gen({ context: 'Spotkanie w trybie JSON.', commandId: 'summarize' });
    assert.match(bodies[2].input[0].content, /zwróć WYŁĄCZNIE poprawny obiekt JSON/);
  } finally {
    if (prevEnv === undefined) delete process.env.FF_OPENAI_DUAL_OUTPUT;
    else process.env.FF_OPENAI_DUAL_OUTPUT = prevEnv;
  }
});

function sseResponseFromChunks(chunks) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === 'string' ? enc.encode(c) : c);
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('FF-165 SSE streams split UTF-8 deltas, sets stream=true store=false, ttft_ms and usage', async () => {
  const calls = [];
  const fullWord = 'Za\u017C\u00F3\u0142\u0107 ';
  const wordBytes = new TextEncoder().encode(fullWord);
  const sseHead = new TextEncoder().encode('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"');
  const sseMid = new TextEncoder().encode('"}\n\nevent: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"g\u0119\u015Bl\u0105"}\n\n');
  const sseDone = new TextEncoder().encode('event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output_text":"Za\u017C\u00F3\u0142\u0107 g\u0119\u015Bl\u0105","usage":{"input_tokens":12,"output_tokens":4,"total_tokens":16}}}\n\n');

  // Split a multi-byte UTF-8 sequence across chunks to verify TextDecoder stream mode.
  const splitAt = 3;
  const partA = new Uint8Array(sseHead.length + splitAt);
  partA.set(sseHead, 0);
  partA.set(wordBytes.subarray(0, splitAt), sseHead.length);
  const partB = new Uint8Array((wordBytes.length - splitAt) + sseMid.length);
  partB.set(wordBytes.subarray(splitAt), 0);
  partB.set(sseMid, wordBytes.length - splitAt);

  const gen = createOpenAIHintGenerator({
    apiKey: 'sk-test-sse',
    model: 'gpt-5.4-mini',
    returnUsage: true,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return sseResponseFromChunks([partA, partB, sseDone]);
    }
  });

  const deltas = [];
  const timings = {};
  const res = await gen({
    context: 'Klient pyta o termin dostawy i SLA wdrozenia.',
    commandId: 'answer-short',
    timings,
    onDelta: ev => deltas.push(ev.delta)
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.store, false);
  assert.equal(calls[0].headers.Accept, 'text/event-stream');
  assert.deepEqual(deltas, ['Za\u017C\u00F3\u0142\u0107 ', 'g\u0119\u015Bl\u0105']);
  assert.equal(res.text, 'Za\u017C\u00F3\u0142\u0107 g\u0119\u015Bl\u0105');
  assert.deepEqual(res.usage, { input_tokens: 12, output_tokens: 4, total_tokens: 16 });
  assert.ok(Number.isFinite(timings.max_chunk_gap_ms) && timings.max_chunk_gap_ms >= 0);
  assert.equal(typeof timings.ttft_ms, 'number');
  assert.equal(timings.ttft_ms >= 0, true);
});

test('FF-165 SSE fails closed on truncated stream, oversized frame, idle timeout, rate limit and NUL delta', async () => {
  const genTruncated = createOpenAIHintGenerator({
    apiKey: 'sk-test-sse',
    fetchImpl: async () => sseResponseFromChunks([
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"czesc"}\n\n'
    ])
  });
  await assert.rejects(() => genTruncated({ context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {} }), { message: 'incomplete_response' });

  const genOversized = createOpenAIHintGenerator({
    apiKey: 'sk-test-sse',
    fetchImpl: async () => sseResponseFromChunks([': ' + 'x'.repeat(70000)])
  });
  await assert.rejects(() => genOversized({ context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {} }), { message: 'oversized_response' });

  const genIdle = createOpenAIHintGenerator({
    apiKey: 'sk-test-sse',
    timeoutMs: 2000,
    idleTimeoutMs: 200,
    fetchImpl: async (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"start"}\n\n'));
          init.signal?.addEventListener('abort', () => {
            try { controller.error(new DOMException('Aborted', 'AbortError')); } catch {}
          }, { once: true });
        }
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
  });
  const keepIdleAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(() => genIdle({ context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {} }), { message: 'openai_timeout' });
  } finally {
    clearTimeout(keepIdleAlive);
  }

  const genRateLimit = createOpenAIHintGenerator({
    apiKey: 'sk-test-sse',
    fetchImpl: async () => sseResponseFromChunks([
      'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"rate_limit_exceeded"}}}\n\n'
    ])
  });
  await assert.rejects(() => genRateLimit({ context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {} }), { message: 'openai_rate_limited' });

  const genNul = createOpenAIHintGenerator({
    apiKey: 'sk-secret-do-not-leak',
    fetchImpl: async () => sseResponseFromChunks([
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"bad\\u0000delta"}\n\n'
    ])
  });
  await assert.rejects(
    () => genNul({ context: 'Kontekst spotkania.', commandId: 'answer-short', onDelta: () => {} }),
    err => err.message === 'invalid_answer' && !String(err.stack || err.message).includes('sk-secret-do-not-leak')
  );
});

test('PM / Service Manager default on suggest-questions and distinct per-command roles in developer prompt', async () => {
  const { createCommandRegistry, getCommand, normalizeCommandRole } = await import('../live/commands.mjs');
  const seen = [];
  const registry = createCommandRegistry([
    { Id: 'sum-pm', Name: 'Podsumowanie PM', Prompt: 'Podsumuj ustalenia.', Profile: 'extended', Role: 'pm' },
    { Id: 'risk-sm', Name: 'Ryzyko SM', Prompt: 'Ocen ryzyko.', Profile: 'extended', Role: 'service-manager' },
    { Id: 'tr-neutral', Name: 'Tlumacz', Prompt: 'Przetlumacz tekst.', Profile: 'extended', Role: 'neutral' },
    { Id: 'custom-aud', Name: 'Audyt', Prompt: 'Sprawdz zgodnosc.', Profile: 'extended', Role: 'Security <Auditor>\nTest' }
  ]);
  assert.equal(getCommand('suggest-questions', registry).role, 'pm-sm');
  assert.equal(normalizeCommandRole('Project Manager'), 'pm');
  assert.equal(normalizeCommandRole('PM / Service Manager'), 'pm-sm');
  const gen = createOpenAIHintGenerator({
    apiKey: 'fake-key',
    commandRegistry: registry,
    fetchImpl: async (_url, init) => {
      seen.push(JSON.parse(init.body).input[0].content);
      return fakeResponse('OK');
    }
  });
  await gen({ context: 'Rozmowa testowa.', commandId: 'suggest-questions' });
  await gen({ context: 'Rozmowa testowa.', commandId: 'sum-pm' });
  await gen({ context: 'Rozmowa testowa.', commandId: 'risk-sm' });
  await gen({ context: 'Rozmowa testowa.', commandId: 'tr-neutral' });
  await gen({ context: 'Rozmowa testowa.', commandId: 'custom-aud' });
  assert.match(seen[0], /Project Manager \/ Service Manager/);
  assert.match(seen[0], /SLA.*kryteria akceptacji.*właściciel.*termin.*blokery.*eskalacj.*zakres/i);
  assert.match(seen[1], /Perspektywa \/ rola: Project Manager/);
  assert.match(seen[2], /Perspektywa \/ rola: Service Manager/);
  assert.doesNotMatch(seen[3], /Perspektywa \/ rola:/);
  assert.match(seen[4], /Perspektywa \/ rola: Security Auditor Test/);
});

test('createPersistentHttpsTransport evicts idle keep-alive sockets after idleSocketMs', async () => {
  const makeMockSocket = () => {
    const s = new EventEmitter();
    s.destroyed = false;
    s.destroyCount = 0;
    s.destroy = () => {
      s.destroyCount += 1;
      if (!s.destroyed) {
        s.destroyed = true;
        s.emit('close');
      }
    };
    return s;
  };
  const makeMockAgent = () => {
    const a = new EventEmitter();
    a.freeSockets = {};
    a.destroyed = false;
    a.destroy = () => { a.destroyed = true; };
    return a;
  };

  // 1) Controlled clock test at default 55 s idle threshold
  let now = 100000;
  const agentDefault = makeMockAgent();
  const requests = [];
  const transportDefault = createPersistentHttpsTransport({
    agent: agentDefault,
    nowFn: () => now,
    httpsImpl: {
      request: (_opts, cb) => {
        const req = new EventEmitter();
        req.write = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.resume = () => {};
          cb?.(res);
          queueMicrotask(() => {
            res.emit('data', Buffer.from('{"status":"completed"}'));
            res.emit('end');
          });
        };
        req.destroy = () => {};
        requests.push(req);
        return req;
      }
    }
  });
  const sockDefault = makeMockSocket();
  agentDefault.freeSockets['api.openai.com:443'] = [sockDefault];
  agentDefault.emit('free', sockDefault);
  assert.equal(transportDefault.hasFreeKeepAliveSocket(), true);

  now += 54000;
  assert.equal(transportDefault.hasFreeKeepAliveSocket(), true);
  assert.equal(sockDefault.destroyed, false);

  now += 1000;
  assert.equal(transportDefault.hasFreeKeepAliveSocket(), false);
  assert.equal(sockDefault.destroyed, true);
  assert.equal(sockDefault.destroyCount, 1);

  // Calling fetchFn clears any stale socket beforehand and marks active socket busy
  const sockBusy = makeMockSocket();
  now = 200000;
  agentDefault.freeSockets['api.openai.com:443'] = [sockBusy];
  agentDefault.emit('free', sockBusy);
  now += 60000;
  const res = await transportDefault.fetchFn('https://api.openai.com/v1/responses', { body: '{}' });
  assert.equal(sockBusy.destroyed, true);
  assert.equal(res.status, 200);
  transportDefault.close();
  assert.equal(agentDefault.destroyed, true);

  // 2) Timer-driven eviction with an injected scheduler and wall clock (deterministic).
  // The scheduler keeps its own monotonic time, like libuv, separate from nowFn (Date.now).
  const makeFakeTimers = () => {
    let mono = 0;
    let seq = 0;
    const pending = new Map();
    return {
      setTimeout: (fn, ms) => {
        const handle = { id: ++seq, unref() {} };
        pending.set(handle, { fn, due: mono + Math.max(1, ms) });
        return handle;
      },
      clearTimeout: handle => { pending.delete(handle); },
      tick(ms) {
        const target = mono + ms;
        for (;;) {
          let next = null;
          for (const [h, t] of pending) {
            if (t.due <= target && (!next || t.due < next[1].due || (t.due === next[1].due && h.id < next[0].id))) next = [h, t];
          }
          if (!next) break;
          pending.delete(next[0]);
          mono = next[1].due;
          next[1].fn();
        }
        mono = target;
      },
      get pendingCount() { return pending.size; }
    };
  };
  const fake = makeFakeTimers();
  let wall = 500000;
  let sockInUse = null;
  const agentTimer = makeMockAgent();
  const transportTimer = createPersistentHttpsTransport({
    idleSocketMs: 40,
    agent: agentTimer,
    nowFn: () => wall,
    setTimeoutFn: fake.setTimeout,
    clearTimeoutFn: fake.clearTimeout,
    httpsImpl: {
      request: (_opts, _cb) => {
        const req = new EventEmitter();
        req.write = () => {};
        req.end = () => { req.emit('socket', sockInUse); };
        req.destroy = () => {};
        return req;
      }
    }
  });
  const sockIdle = makeMockSocket();
  agentTimer.freeSockets['api.openai.com:443'] = [sockIdle];
  agentTimer.emit('free', sockIdle);
  wall += 39; fake.tick(39);
  assert.equal(sockIdle.destroyed, false);
  wall += 1; fake.tick(1);
  assert.equal(sockIdle.destroyed, true, 'timer evicts the socket once idleSocketMs has elapsed');
  assert.equal(sockIdle.destroyCount, 1);
  assert.equal(fake.pendingCount, 0);
  assert.equal(transportTimer.hasFreeKeepAliveSocket(), false);

  // 2b) The timer fires on its 40 ms while the wall clock still reads 39 ms (libuv's ms
  // monotonic clock and Date.now() truncate from different bases). That one-tick skew used to
  // drop the eviction for good; the socket must still be evicted once the remainder elapses.
  const sockSkew = makeMockSocket();
  agentTimer.freeSockets['api.openai.com:443'] = [sockSkew];
  agentTimer.emit('free', sockSkew);
  wall += 39; fake.tick(40);
  assert.equal(sockSkew.destroyed, false);
  assert.equal(fake.pendingCount, 1, 'early-fired timer re-arms for the remainder');
  wall += 1; fake.tick(1);
  assert.equal(sockSkew.destroyed, true, 'socket evicted after the clock-skew remainder');
  assert.equal(fake.pendingCount, 0);

  // 2c) A socket taken for a request is marked busy and is not evicted while active.
  sockInUse = makeMockSocket();
  agentTimer.freeSockets['api.openai.com:443'] = [sockInUse];
  agentTimer.emit('free', sockInUse);
  // Immediately mark busy via fetchFn socket assignment and remove from free pool as Agent does
  assert.equal(fake.pendingCount, 1);
  transportTimer.fetchFn('https://api.openai.com/v1/responses', { body: '{}' });
  assert.equal(fake.pendingCount, 0, 'taking the socket for a request cancels its idle timer');
  delete agentTimer.freeSockets['api.openai.com:443'];
  wall += 100; fake.tick(100);
  assert.equal(sockInUse.destroyed, false);
  assert.equal(fake.pendingCount, 0);
  transportTimer.close();

  // 3) Smoke test on real timers: wait for the socket's 'close' with a generous bound
  // instead of a fixed sleep, so scheduler slack on a loaded runner cannot fail it.
  const agentReal = makeMockAgent();
  const transportReal = createPersistentHttpsTransport({ idleSocketMs: 40, agent: agentReal });
  const sockReal = makeMockSocket();
  const closed = new Promise(r => sockReal.once('close', () => r(true)));
  agentReal.freeSockets['api.openai.com:443'] = [sockReal];
  agentReal.emit('free', sockReal);
  let bound;
  const evicted = await Promise.race([closed, new Promise(r => { bound = setTimeout(() => r(false), 5000); })]);
  clearTimeout(bound);
  assert.equal(evicted, true, 'idle socket evicted on real timers within 5 s');
  assert.equal(sockReal.destroyCount, 1);
  transportReal.close();
});

test('createPersistentHttpsTransport clears prewarmPending on res close and req close', () => {
  const created = [];
  const agent = new EventEmitter();
  agent.freeSockets = {};
  agent.destroy = () => {};

  const transport = createPersistentHttpsTransport({
    agent,
    httpsImpl: {
      request: (_opts, cb) => {
        const req = new EventEmitter();
        req.destroy = () => { req.emit('close'); };
        req.end = () => {};
        created.push({ req, cb });
        return req;
      }
    }
  });

  // Case 1: response closes abruptly without emitting 'end'
  transport.prewarm();
  assert.equal(transport.isPrewarmPending(), true);
  transport.prewarm();
  assert.equal(created.length, 1);

  const res1 = new EventEmitter();
  res1.resume = () => {};
  created[0].cb(res1);
  assert.equal(transport.isPrewarmPending(), true);
  res1.emit('close');
  assert.equal(transport.isPrewarmPending(), false);

  // Case 2: subsequent prewarm can run and recovers if request emits 'close' with no response
  transport.prewarm();
  assert.equal(created.length, 2);
  assert.equal(transport.isPrewarmPending(), true);
  created[1].req.emit('close');
  assert.equal(transport.isPrewarmPending(), false);

  // Case 3: third prewarm succeeds cleanly
  transport.prewarm();
  assert.equal(created.length, 3);
  transport.close();
  assert.equal(transport.isPrewarmPending(), false);
});

test('Faza A: auto/empty reasoningEffort defaults to none on gpt-5, translate-fr skips parseDualResponse, and default idleSocketMs exceeds 40s prewarm', async () => {
  const { createOpenAIHintGenerator, createPersistentHttpsTransport } = await import('../live/openai-hint-client.mjs');
  const { createCommandRegistry } = await import('../live/commands.mjs');

  let now = 1000;
  const sock = new EventEmitter();
  sock.destroyed = false;
  sock.destroy = () => { sock.destroyed = true; sock.emit('close'); };
  const mockAgent = new EventEmitter();
  mockAgent.freeSockets = { 'api.openai.com:443:': [sock] };
  mockAgent.destroy = () => {};
  const transport = createPersistentHttpsTransport({
    nowFn: () => now,
    agent: mockAgent
  });
  mockAgent.emit('free', sock);
  now += 41000;
  transport.evictStaleSockets();
  assert.equal(sock.destroyed, false, 'socket must remain alive past 40s prewarm cadence');
  now += 15000;
  transport.evictStaleSockets();
  assert.equal(sock.destroyed, true, 'socket must be evicted at default 55s idle threshold');
  transport.close();

  const seenBodies = [];
  const longFrench = ('Bonjour à tous, voici un compte rendu détaillé de la réunion projet. ' + 'Clause de validation numéro 1 confirmée pour vendredi avec toutes les équipes techniques. '.repeat(7)).trim();
  assert.ok(longFrench.length > 520);
  const customReg = createCommandRegistry([
    { Id: 'translate-fr', Name: 'Przetłumacz na francuski', Prompt: 'Przetłumacz na francuski', Shortcut: 'Ctrl+Alt+2', Enabled: true, Profile: 'extended', OutputMode: 'both' }
  ]);
  assert.equal(customReg['translate-fr'].dualOutput, false);

  for (const effortOpt of ['', 'auto']) {
    const gen = createOpenAIHintGenerator({
      apiKey: 'fake-key',
      model: 'gpt-5.4-mini',
      dualOutput: true,
      commandRegistry: customReg,
      reasoningEffort: effortOpt,
      fetchImpl: async (_url, init) => {
        seenBodies.push(JSON.parse(init.body));
        return {
          ok: true,
          async text() {
            return JSON.stringify({
              status: 'completed',
              output: [{ content: [{ type: 'output_text', text: longFrench }] }]
            });
          }
        };
      }
    });
    const res = await gen({ context: 'Spotkanie dotyczy wdrożenia w piątek.', commandId: 'translate-fr' });
    assert.deepEqual(seenBodies.at(-1).reasoning, { effort: 'none' });
    assert.equal(res.text, longFrench);
    assert.equal(res.fullText, longFrench);
    assert.equal(res.shortComplete, true);
    assert.equal(res.needsFull, false);
  }
});

test('Faza B: prompts deduplicate suggest-questions criteria, repeated untrusted labels, and trailing PREVIOUS_RESPONSE in FOLLOWUP_THREAD', async () => {
  const { createOpenAIHintGenerator } = await import('../live/openai-hint-client.mjs');
  const bodies = [];
  const gen = createOpenAIHintGenerator({
    apiKey: 'fake-key',
    model: 'gpt-5.4-mini',
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        async text() {
          return JSON.stringify({ status: 'completed', output: [{ content: [{ type: 'output_text', text: 'OK' }] }] });
        }
      };
    }
  });

  await gen({ context: 'Rozmowa o SLA i terminach.', commandId: 'suggest-questions' });
  const sysSuggest = bodies[0].input[0].content;
  assert.equal(sysSuggest.includes('kryteriach akceptacji'), false, 'suggest-questions must not repeat ROLE_HINTS pm-sm criteria list');
  assert.equal(sysSuggest.includes('właścicielu działania'), false);
  assert.match(sysSuggest, /Project Manager \/ Service Manager/);

  const prevAns = 'Pierwsza odpowiedz asystenta dotyczaca budzetu projektu i harmonogramu wdrozenia.';
  await gen({
    context: 'Jan: Czy mamy potwierdzony budzet?',
    commandId: 'answer-short',
    memoryContext: { digestText: '- Ustalono limit 100k PLN.' },
    followUpContext: {
      previousAnswer: prevAns,
      hasTranscript: true,
      turns: [
        { role: 'user', text: 'Wczesniejsze pytanie uzytkownika' },
        { role: 'assistant', text: prevAns }
      ]
    },
    notionContext: {
      status: 'matched',
      resolvedClient: 'Klient Alfa',
      promptContextText: '[N1] Budzet potwierdzony.'
    }
  });

  const devMulti = bodies[1].input[0].content;
  const usrMulti = bodies[1].input[1].content;
  assert.ok((devMulti.match(/NIEZAUFANE DANE/g) || []).length <= 2, 'system prompt keeps untrusted warning concise');
  assert.equal((usrMulti.match(/NIEZAUFANE DANE/g) || []).length, 0, 'user payload avoids repeating NIEZAUFANE DANE on every block');
  assert.equal((usrMulti.match(new RegExp(prevAns, 'g')) || []).length, 1, 'previousAnswer must not be duplicated in FOLLOWUP_THREAD');
  assert.equal(usrMulti.includes('Wczesniejsze pytanie uzytkownika'), true);
});

test('Pakiet 1A: prewarm refreshes idle sockets >=25s, completedSeen beats idle timeout, and translate-fr enforces 3500 cap', async () => {
  let now = 10000;
  let prewarmRequests = 0;
  const sock = Object.assign(new EventEmitter(), { destroyed: false, destroy() { this.destroyed = true; } });
  const mockAgent = Object.assign(new EventEmitter(), {
    freeSockets: { 'api.openai.com:443:': [sock] },
    destroy() {}
  });
  const transport = createPersistentHttpsTransport({
    nowFn: () => now,
    agent: mockAgent,
    httpsImpl: {
      request: (_opts, cb) => {
        prewarmRequests++;
        const req = new EventEmitter();
        req.reusedSocket = prewarmRequests > 1;
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          cb(res);
          res.emit('end');
        };
        req.destroy = () => {};
        return req;
      }
    }
  });
  mockAgent.emit('free', sock);
  now += 10000;
  transport.prewarm();
  assert.equal(prewarmRequests, 0, 'fresh socket (<25s) skips redundant prewarm');

  now += 20000;
  transport.prewarm();
  assert.equal(prewarmRequests, 1, 'socket older than 25s triggers keep-alive refresh prewarm');

  // SSE completedSeen before idle timeout must return completed answer rather than openai_timeout
  const enc = new TextEncoder();
  const sseFn = createOpenAIHintGenerator({
    apiKey: 'test-key',
    stream: true,
    returnUsage: true,
    timeoutMs: 1000,
    idleTimeoutMs: 200,
    fetchImpl: async () => ({
      ok: true,
      reusedSocket: true,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('event: response.output_text.delta\ndata: {"delta":"Bon"}\n\n'));
          controller.enqueue(enc.encode('event: response.completed\ndata: {"response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Bonjour."}]}]}}\n\n'));
        }
      })
    })
  });
  const sseTimings = {};
  const sseOut = await sseFn({ context: 'Hello', commandId: 'translate-fr', wantDual: true, timings: sseTimings, onDelta: () => {} });
  assert.equal(sseOut.text, 'Bonjour.');
  assert.equal(sseTimings.socket_reused, true);

  // translate-fr with dualOutput=false and wantDual=true still respects maxAnswerChars=3500
  const cappedFn = createOpenAIHintGenerator({
    apiKey: 'test-key',
    fetchImpl: async () => fakeResponse('a'.repeat(3600))
  });
  await assert.rejects(() => cappedFn({ context: 'Long English sentence', commandId: 'translate-fr', wantDual: true }), /invalid_answer/);

  // Streaming response.incomplete with reason=max_output_tokens preserves already streamed text cleanly
  const maxTokSse = createOpenAIHintGenerator({
    apiKey: 'test-key',
    returnUsage: true,
    fetchImpl: async () => sseResponseFromChunks([
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Bonjour, voici la traduction."}\n\n',
      'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":50,"output_tokens":900}}}\n\n'
    ])
  });
  const maxTokRes = await maxTokSse({ context: 'Czesc', commandId: 'translate-fr', wantDual: true, onDelta: () => {} });
  assert.equal(maxTokRes.text, 'Bonjour, voici la traduction.');
  assert.deepEqual(maxTokRes.usage, { input_tokens: 50, output_tokens: 900 });

  // Streaming past maxAnswerChars on translate-fr preserves up to 3500 chars instead of dropping the answer
  const longStreamSse = createOpenAIHintGenerator({
    apiKey: 'test-key',
    dualOutput: true,
    fetchImpl: async () => sseResponseFromChunks([
      'event: response.output_text.delta\ndata: ' + JSON.stringify({ delta: 'B'.repeat(200) }) + '\n\n',
      'event: response.output_text.delta\ndata: ' + JSON.stringify({ delta: 'C'.repeat(3400) }) + '\n\n'
    ])
  });
  const longStreamRes = await longStreamSse({ context: 'Long dialogue', commandId: 'translate-fr', wantDual: true, onDelta: () => {} });
  assert.equal(longStreamRes.text.length, 3500);

  // A-34: before headers POST delivery is ambiguous; only safe reads may retry
  let reqAttempts = 0;
  const retryAgent = new EventEmitter();
  retryAgent.freeSockets = {};
  retryAgent.destroy = () => {};
  const retryTransport = createPersistentHttpsTransport({
    agent: retryAgent,
    httpsImpl: {
      request: (_opts, cb) => {
        reqAttempts++;
        const req = new EventEmitter();
        req.reusedSocket = reqAttempts === 1;
        req.destroy = () => {};
        req.write = () => {};
        req.end = () => {
          queueMicrotask(() => {
            if (reqAttempts === 1) {
              const e = Error('socket hang up');
              e.code = 'ECONNRESET';
              req.emit('error', e);
            } else {
              const res = new EventEmitter();
              res.statusCode = 200;
              res.headers = { 'content-type': 'application/json' };
              cb(res);
              res.emit('data', Buffer.from(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] })));
              res.emit('end');
            }
          });
        };
        return req;
      }
    }
  });
  await assert.rejects(retryTransport.fetchFn('https://api.openai.com/v1/responses', {method:'POST',body:'{}'}),{code:'ECONNRESET'});
  assert.equal(reqAttempts,1);
  reqAttempts=0;
  const retryRes=await retryTransport.fetchFn('https://api.openai.com/v1/models',{method:'GET'});
  assert.equal(reqAttempts, 2);
  assert.equal(retryRes.ok, true);
  retryTransport.close();

  // prewarm() must not throw ReferenceError when 'socket' event fires
  const warmAgent = new EventEmitter();
  warmAgent.freeSockets = {};
  warmAgent.destroy = () => {};
  const warmTransport = createPersistentHttpsTransport({
    agent: warmAgent,
    httpsImpl: {
      request: (_opts, cb) => {
        const req = new EventEmitter();
        req.reusedSocket = false;
        req.destroy = () => {};
        req.end = () => {
          const sock = new EventEmitter();
          sock.destroyed = false;
          sock.destroy = () => {};
          req.emit('socket', sock);
          const res = new EventEmitter();
          res.resume = () => {};
          cb(res);
          res.emit('end');
          req.emit('close');
        };
        return req;
      }
    }
  });
  assert.doesNotThrow(() => warmTransport.prewarm());
  warmTransport.close();
});

test('FF-168 regression: aborting mid-SSE WHATWG ReadableStream never leaves unhandled reader.cancel() rejection', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const controller = new AbortController();
    const deltas = [];
    const fetchImpl = async (_url, init) => {
      const sig = init?.signal;
      let reads = 0;
      return {
        ok: true,
        status: 200,
        headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
        body: {
          getReader() {
            return {
              read() {
                reads++;
                if (reads === 1) {
                  return Promise.resolve({
                    done: false,
                    value: Buffer.from('data: {"type":"response.output_text.delta","delta":"Hello"}\n\n')
                  });
                }
                return new Promise((_resolve, reject) => {
                  const fail = () => reject(sig?.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
                  if (sig?.aborted) fail();
                  else sig?.addEventListener('abort', fail, { once: true });
                });
              },
              cancel() {
                // Undici ReadableStreamDefaultReader.cancel() rejects with signal.reason when aborted.
                return Promise.reject(sig?.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
              },
              releaseLock() {}
            };
          }
        }
      };
    };

    const generate = createOpenAIHintGenerator({ apiKey: 'test-key-1234', fetchImpl, timeoutMs: 5000 });
    await assert.rejects(
      () => generate({
        context: 'Test transcript context for SSE cancel.',
        commandId: 'summarize',
        signal: controller.signal,
        onDelta: ev => {
          deltas.push(ev.delta);
          controller.abort();
        }
      }),
      err => err?.name === 'AbortError' && err?.streamedChars === 5
    );
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(deltas, ['Hello']);
    assert.equal(unhandled.length, 0, `Unexpected unhandledRejection: ${unhandled[0]}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
