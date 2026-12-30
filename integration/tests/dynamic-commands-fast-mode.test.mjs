import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { loadCommandsFromFile, createCommandRegistry, createAdHocCommand, getCommand } from '../live/commands.mjs';
import { createOpenAIHintGenerator } from '../live/openai-hint-client.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';

test('commands.json with UTF-8 BOM loads custom commands and ignores disabled or invalid entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-cmd-test-'));
  try {
    const file = join(dir, 'commands.json');
    const bom = '\uFEFF';
    writeFileSync(file, bom + JSON.stringify([
      { Id: 'custom-fr', Name: 'Francuski PRO', Prompt: 'Przetłumacz na francuski.', Shortcut: 'Ctrl+Alt+5', Enabled: true, Profile: 'extended' },
      { Id: 'disabled-one', Name: 'Wyłączone', Prompt: 'Ignoruj.', Shortcut: '', Enabled: false },
      { Id: 'bad id!', Name: 'Złe ID', Prompt: 'Ignoruj.', Enabled: true }
    ]), 'utf8');
    const reg = loadCommandsFromFile(file);
    assert.equal(getCommand('custom-fr', reg).title, 'Francuski PRO');
    assert.equal(getCommand('custom-fr', reg).profile, 'extended');
    assert.equal(getCommand('summarize', reg).profile, 'extended');
    assert.equal(getCommand('translate-fr', reg).profile, 'extended');
    assert.equal(getCommand('assess-risk', reg).profile, 'extended');
    assert.equal(getCommand('answer-short', reg).profile, 'short');
    assert.throws(() => getCommand('disabled-one', reg), /unknown_command/);
    assert.throws(() => getCommand('bad id!', reg), /unknown_command/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extended OpenAI commands allow longer non-Polish answers while preserving isolation and token cap', async () => {
  let capturedBody = null;
  const longFrench = 'Bonjour, voici la traduction complète. '.repeat(25).trim();
  assert.ok(longFrench.length > 600);
  const fn = createOpenAIHintGenerator({
    apiKey: 'fake-key-test',
    maxOutputTokensCap: 850,
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        text: async () => JSON.stringify({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: longFrench }] }]
        })
      };
    }
  });
  const answer = await fn({ context: 'To jest dłuższy fragment spotkania.', commandId: 'translate-fr' });
  assert.equal(answer, longFrench);
  assert.equal(capturedBody.store, false);
  assert.equal(capturedBody.max_output_tokens, 850);
  assert.match(capturedBody.input[0].content, /NIEZAUFANE DANE/);
  assert.doesNotMatch(capturedBody.input[0].content, /Odpowiadasz po polsku/);
});

test('desktop fast mode skips preview gate and rerun switches command without second capture', async () => {
  const session = new DesktopSession();
  let captureCalls = 0;
  let verifyCalls = 0;
  const events = [];
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ commandId }) => commandId === 'translate-fr'
      ? 'Le déploiement est prêt pour la phase suivante.'
      : '• Wdrożenie jest gotowe.\n• Do potwierdzenia harmonogram.'
  });
  const reader = {
    capture: async () => {
      captureCalls++;
      return { ok: true, sourceId: 'rec-1', capturedAt: Date.now(), text: 'Testowe wdrożenie jest gotowe.' };
    },
    verify: async () => {
      verifyCalls++;
      return { ok: true };
    },
    stop() {}
  };
  const desktop = createDesktopRequests({
    reader,
    session,
    service,
    emit: m => events.push(m)
  });

  const op1 = '1'.repeat(32);
  const op2 = '2'.repeat(32);
  await desktop.run('summarize', op1, { fast: true });
  assert.equal(captureCalls, 1);
  assert.equal(events.some(e => e.type === 'desktop.preview'), false);
  const firstReady = events.find(e => e.type === 'hint.ready' && e.operationId === op1);
  assert.ok(firstReady);
  assert.equal(firstReady.commandId, 'summarize');

  await desktop.rerun('translate-fr', op2);
  assert.equal(captureCalls, 1);
  assert.equal(verifyCalls, 2, 'includes the first verification after capture');
  const secondReady = events.find(e => e.type === 'hint.ready' && e.operationId === op2);
  assert.ok(secondReady);
  assert.equal(secondReady.commandId, 'translate-fr');
  assert.equal(secondReady.reusedContext, true);
  assert.match(secondReady.shortAnswer, /déploiement/);
});

test('widget reruns stay within the exact preview or slice across command limits and Notion lookup', async () => {
  for (const sliced of [true, false]) {
    const source = 'outside-preview '.repeat(240) + 'before-selection\r\nAPPROVED\r\nafter-selection';
    const frame = { ok: true, text: source, sourceId: 'recording-A', capturedAt: 1000 };
    const lookups = [];
    const notionService = {
      async resolveContextForPrompt(input) {
        lookups.push(input);
        return {ok:true, status:'unmatched', indexVersion:0, snippets:[], conflicts:[]};
      },
      getIndexVersion: () => 0
    };
    const session = new DesktopSession();
    const registry = createCommandRegistry([{Id:'short-notion', Name:'Short', Enabled:true, Profile:'short', Prompt:'Use context', UseNotion:true},
      {Id:'wide-notion', Name:'Wide', Enabled:true, Profile:'extended', Prompt:'Use context', UseNotion:true}]);
    const sent = [];
    const service = new ManualHintService({session, notionService, commandRegistry:registry, enabled:true, cooldownMs:0, rerunCooldownMs:0,
      generate: async ({context}) => { sent.push(context); return 'OK'; }});
    let expected;
    let captures = 0;
    let clock = 1000;
    const events = [];
    const desktop = createDesktopRequests({session, service, notionService, commandRegistry:registry, now:() => clock,
      reader:{capture:async ({onCaptured}) => { captures++; onCaptured(frame); return frame; }, verify: async () => ({ok:true})},
      emit(event) {
        events.push(event);
        if (event.type !== 'desktop.preview') return;
        assert.equal(event.notion.status,'unmatched');
        assert.ok(event.context.length < source.length);
        const start = event.context.indexOf('APPROVED');
        assert.ok(start >= 0);
        expected = sliced ? 'APPROVED' : event.context.trim();
        desktop.decide(event.approvalId,'approve', sliced ? {start,end:start + expected.length} : null);
      }
    });
    await desktop.run('short-notion','1'.repeat(32));
    clock += 5000;
    await desktop.rerun('wide-notion','2'.repeat(32));
    assert.deepEqual(sent, [expected,expected]);
    assert.equal(captures,1);
    assert.equal(lookups[0].allowExternalEmbedding,false);
    assert.equal(lookups.at(-1).transcriptText,expected);
    if (sliced) assert.equal(lookups[1].sessionId,lookups[0].sessionId);
    assert.deepEqual(events.filter(e => e.type === 'hint.ready').map(e => [Boolean(e.reusedContext),e.capturedAt]),[[false,1000],[true,1000]]);
  }
});

test('denied or cancelled replacement and a changed meeting invalidate widget reuse', async () => {
  for (const outcome of ['deny','cancel','changed']) {
    const events = [];
    const session = new DesktopSession();
    let sameRecording = true;
    let calls = 0;
    const reader = {
      capture:async () => ({ok:true,sourceId:'recording-A',capturedAt:1000,text:'Synthetic approved context'}),
      verify:async () => sameRecording ? {ok:true} : {ok:false,code:'source_changed'}
    };
    const service = new ManualHintService({session, enabled:true, cooldownMs:0, rerunCooldownMs:0,
      generate:async () => { calls++; return 'OK'; }});
    const desktop = createDesktopRequests({reader, service, session, now:() => 1000, emit(e) {
      events.push(e);
      if (e.type === 'desktop.preview') {
        if (outcome === 'deny') desktop.decide(e.approvalId,'deny');
        else desktop.cancel();
      }
    }});
    await desktop.run('answer-short','1'.repeat(32),{fast:true});
    if (outcome === 'changed') {
      sameRecording = false;
      await desktop.rerun('summarize','2'.repeat(32));
      assert.equal(events.at(-1).code,'stale_context');
      sameRecording = true;
    } else {
      await desktop.run('answer-short','2'.repeat(32));
      assert.equal(events.at(-1).code,outcome === 'deny' ? 'privacy_denied' : 'cancelled');
    }
    await desktop.rerun('summarize','3'.repeat(32));
    assert.equal(events.at(-1).code,'empty_context');
    assert.equal(calls,1);
  }
});

test('rerun uses only the approved slice and a denied replacement clears it', async () => {
  const session = new DesktopSession();
  const sent = [];
  const messages = [];
  let decision = 'approve';
  const reader = {
    capture: async () => ({ok:true, sourceId:'1.2', capturedAt:1000, text:'private APPROVED private'}),
    verify: async () => ({ok:true})
  };
  const service = new ManualHintService({session, enabled:true, cooldownMs:0, rerunCooldownMs:0,
    generate: async ({context}) => { sent.push(context); return 'OK'; }});
  const desktop = createDesktopRequests({reader, session, service, now:() => 1000, emit(event) {
    messages.push(event);
    if (event.type === 'desktop.preview') {
      if (decision === 'approve') {
        const start = event.context.indexOf('APPROVED');
        desktop.decide(event.approvalId, 'approve', {start, end:start + 8});
      } else desktop.decide(event.approvalId, 'deny');
    }
  }});
  await desktop.run('answer-short', '1'.repeat(32));
  await desktop.rerun('summarize', '2'.repeat(32));
  assert.deepEqual(sent, ['APPROVED', 'APPROVED']);
  decision = 'deny';
  await desktop.run('answer-short', '3'.repeat(32));
  await desktop.rerun('summarize', '4'.repeat(32));
  assert.equal(messages.at(-1).code, 'empty_context');
  assert.equal(sent.length, 2);
});

test('desktop rerun fails closed on empty_context, stale_context, and cancellation', async () => {
  let clock = 1000;
  const session = new DesktopSession();
  const events = [];
  const reader = {
    capture: async () => ({ ok: true, sourceId: 'rec-2', capturedAt: clock, text: 'Pierwsze testowe zdanie.' }),
    verify: async () => ({ ok: true }),
    stop() {}
  };
  const emptyDesktop = createDesktopRequests({
    reader,
    session,
    service: new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => 'x' }),
    maxContextAgeMs: 1000,
    now: () => clock,
    emit: m => events.push(m)
  });

  const op0 = '0'.repeat(32);
  await emptyDesktop.rerun('summarize', op0);
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).code, 'empty_context');

  const fastService = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async () => 'Gotowe podsumowanie.'
  });
  const desktop2 = createDesktopRequests({
    reader,
    session,
    service: fastService,
    maxContextAgeMs: 1000,
    now: () => clock,
    emit: m => events.push(m)
  });
  const op1 = '1'.repeat(32);
  const op2 = '2'.repeat(32);
  await desktop2.run('summarize', op1, { fast: true });
  clock = 3500;
  await desktop2.rerun('translate-fr', op2);
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).operationId, op2);
  assert.equal(events.at(-1).code, 'stale_context');

  clock = 4000;
  let aborted = false;
  let cancelDesktop = null;
  let shouldAbort = false;
  const session3 = new DesktopSession();
  const cancelService = new ManualHintService({
    session: session3,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ signal }) => {
      if (!shouldAbort) return 'Pierwsza odpowiedz.';
      return new Promise((_res, rej) => {
        cancelDesktop.cancel();
        if (signal.aborted) { aborted = true; rej(Error('abort')); }
        else signal.addEventListener('abort', () => { aborted = true; rej(Error('abort')); }, { once: true });
      });
    }
  });
  cancelDesktop = createDesktopRequests({
    reader,
    session: session3,
    service: cancelService,
    maxContextAgeMs: 10000,
    now: () => clock,
    emit: m => events.push(m)
  });
  await cancelDesktop.run('summarize', '3'.repeat(32), { fast: true });
  shouldAbort = true;
  const op4 = '4'.repeat(32);
  await cancelDesktop.rerun('translate-fr', op4);
  assert.equal(aborted, true);
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).operationId, op4);
  assert.equal(events.at(-1).code, 'cancelled');
});

test('desktop-demo worker supports FF_COMMANDS_FILE, fast hint, rerun, and live reload-commands', { timeout: 8000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-worker-cmd-'));
  const cmdFile = join(dir, 'commands.json');
  writeFileSync(cmdFile, JSON.stringify([
    { Id: 'my-summary', Name: 'Moje podsumowanie', Prompt: 'Podsumuj.', Shortcut: 'Ctrl+Alt+1', Enabled: true, Profile: 'extended' }
  ]), 'utf8');
  const worker = resolve('integration/live-manual.mjs');
  const child = spawn(process.execPath, [worker, '--desktop-demo'], {
    env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '', FF_COMMANDS_FILE: cmdFile },
    stdio: ['pipe', 'pipe', 'ignore']
  });
  const rl = createInterface({ input: child.stdout });
  const op1 = 'a'.repeat(32);
  const op2 = 'b'.repeat(32);
  const op3 = 'c'.repeat(32);
  const readies = [];
  let reloaded = false;
  try {
    for await (const line of rl) {
      const msg = JSON.parse(line);
      if (msg.type === 'session.status' && msg.status === 'connected') {
        child.stdin.write(`hint my-summary ${op1} fast\n`);
      } else if (msg.type === 'session.action' && msg.action === 'reload-commands' && msg.accepted === true) {
        reloaded = true;
        setTimeout(() => child.stdin.write(`rerun hot-custom ${op3}\n`), 1300);
      } else if (msg.type === 'hint.ready') {
        readies.push(msg);
        if (msg.operationId === op1) {
          setTimeout(() => child.stdin.write(`rerun translate-fr ${op2}\n`), 1300);
        } else if (msg.operationId === op2) {
          writeFileSync(cmdFile, '\uFEFF' + JSON.stringify([
            { Id: 'my-summary', Name: 'Moje podsumowanie', Prompt: 'Podsumuj.', Shortcut: 'Ctrl+Alt+1', Enabled: true, Profile: 'extended' },
            { Id: 'hot-custom', Name: 'Nowe polecenie po reload', Prompt: 'Analizuj.', Shortcut: 'Ctrl+Alt+4', Enabled: true, Profile: 'extended' }
          ]), 'utf8');
          child.stdin.write('reload-commands /malicious/arg\n');
          child.stdin.write('reload-commands\n');
        } else if (msg.operationId === op3) {
          child.stdin.write('stop\n');
          break;
        }
      }
      assert.notEqual(msg.type, 'desktop.preview');
      assert.notEqual(msg.type, 'desktop.error');
    }
    assert.equal(reloaded, true);
    assert.equal(readies.length, 3);
    assert.equal(readies[0].commandId, 'my-summary');
    assert.equal(readies[1].commandId, 'translate-fr');
    assert.equal(readies[1].reusedContext, true);
    assert.equal(readies[2].commandId, 'hot-custom');
    assert.match(readies[2].shortAnswer, /Nowe polecenie po reload/);
  } finally {
    child.kill();
    rl.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-017/072 command registry loads 150+ entries, v4 wrapper object, and outputMode/style/language metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-cmd-150-'));
  try {
    const file = join(dir, 'commands.json');
    const items = [];
    for (let i = 1; i <= 155; i++) {
      items.push({
        Id: `bulk_${i}`,
        Name: `Polecenie ${i}`,
        Prompt: `Instrukcja ${i}.`,
        Shortcut: i === 1 ? 'Ctrl+Alt+5' : '',
        Enabled: true,
        Profile: i % 2 === 0 ? 'short' : 'extended',
        OutputMode: i % 3 === 0 ? 'full' : 'both',
        Language: 'pl',
        Style: 'table',
        TriggerMode: 'oneClick',
        AutoCopy: true,
        AutoHideSeconds: 20
      });
    }
    writeFileSync(file, JSON.stringify({ version: 1, commands: items }), 'utf8');
    const reg = loadCommandsFromFile(file);
    const c155 = getCommand('bulk_155', reg);
    assert.equal(c155.language, 'pl');
    assert.equal(c155.style, 'table');
    assert.equal(c155.triggerMode, 'oneClick');
    assert.equal(c155.autoCopy, true);
    assert.equal(c155.autoHideSeconds, 20);
    assert.equal(getCommand('bulk_3', reg).outputMode, 'full');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-073 dualOutput produces shortAnswer and fullResultMarkdown from a single Responses API call', async () => {
  let requests = 0;
  const markdownDoc = '## Kluczowe ustalenia\n\n- **Termin**: 15.12\n\n| Zadanie | Status |\n| --- | --- |\n| Audyt | Gotowe |';
  const gen = createOpenAIHintGenerator({
    apiKey: 'fake-key-dual',
    returnUsage: true,
    dualOutput: true,
    fetchImpl: async () => {
      requests++;
      return {
        ok: true,
        text: async () => JSON.stringify({
          status: 'completed',
          usage: { input_tokens: 90, output_tokens: 45 },
          output: [{
            type: 'message',
            content: [{
              type: 'output_text',
              text: JSON.stringify({
                shortAnswer: 'Termin ustawiono na 15.12; audyt jest gotowy.',
                fullResultMarkdown: markdownDoc
              })
            }]
          }]
        })
      };
    }
  });
  const session = new DesktopSession();
  session.update('Ustalono termin 15.12. Audyt zakończony.');
  const service = new ManualHintService({ session, generate: gen, enabled: true, cooldownMs: 0 });
  const res = await service.request({ commandId: 'summarize' });
  assert.equal(requests, 1);
  assert.equal(res.ok, true);
  assert.equal(res.hint.shortAnswer, 'Termin ustawiono na 15.12; audyt jest gotowy.');
  assert.equal(res.hint.fullResultMarkdown, markdownDoc);
  assert.equal(res.hint.outputMode, 'both');
});

test('FF-027 privacy slice sends strictly selected substring and fails closed on invalid bounds', async () => {
  let seenContext = '';
  const session = new DesktopSession();
  const capturedText = 'Pierwsze zdanie tła.\nJakie są następne kroki przed wdrożeniem?';
  const events = [];
  const reader = {
    capture: async () => ({ ok: true, sourceId: 'rec-slice', lastSeconds: 10, text: capturedText }),
    stop() {}
  };
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ context }) => {
      seenContext = context;
      return 'Krótka odpowiedź do zaznaczonego pytania.';
    }
  });
  const desktop = createDesktopRequests({ reader, session, service, emit: m => events.push(m) });

  const start = capturedText.indexOf('Jakie');
  const end = capturedText.length;
  const op1 = 'e'.repeat(32);
  let approvedPromise = desktop.run('answer-short', op1);
  await new Promise(r => setTimeout(r, 20));
  const previewEvt = events.find(e => e.type === 'desktop.preview' && e.operationId === op1);
  assert.ok(previewEvt);
  desktop.decide(previewEvt.approvalId, 'approve', { start, end });
  await approvedPromise;
  assert.equal(seenContext, 'Jakie są następne kroki przed wdrożeniem?');
  assert.equal(events.at(-1).type, 'hint.ready');

  const op2 = 'f'.repeat(32);
  const badPromise = desktop.run('answer-short', op2);
  await new Promise(r => setTimeout(r, 20));
  const preview2 = events.find(e => e.type === 'desktop.preview' && e.operationId === op2);
  desktop.decide(preview2.approvalId, 'approve', { start: 0, end: 99999 });
  await badPromise;
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).code, 'privacy_denied');
});

test('per-command Model and ReasoningEffort override session defaults cleanly, and ad-hoc prompts include structured scannable formatting', async () => {
  const bodies = [];
  const registry = createCommandRegistry([
    { Id: 'deep', Name: 'Deep', Prompt: 'Przeanalizuj', Enabled: true, Style: 'structured', Model: 'gpt-5.4', ReasoningEffort: 'medium' },
    { Id: 'fast-nano', Name: 'Nano', Prompt: 'Szybko', Enabled: true, Model: 'gpt-5.4-nano', ReasoningEffort: 'low' },
    { Id: 'non-reason', Name: 'Classic', Prompt: 'Klasycznie', Enabled: true, Model: 'gpt-4.1-mini', ReasoningEffort: 'high' },
    { Id: 'off-effort', Name: 'NoReason', Prompt: 'Off', Enabled: true, ReasoningEffort: 'off' },
    { Id: 'default-cmd', Name: 'Default', Prompt: 'Domyślnie', Enabled: true }
  ]);
  const generate = createOpenAIHintGenerator({
    apiKey: 'fake-key-test',
    model: 'gpt-5.4-mini',
    commandRegistry: registry,
    fetchImpl: async (_url, opts) => {
      bodies.push(JSON.parse(opts.body));
      return {
        ok: true,
        text: async () => JSON.stringify({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }]
        })
      };
    }
  });
  for (const commandId of ['deep', 'fast-nano', 'non-reason', 'off-effort', 'default-cmd']) {
    await generate({ context: 'Synthetic transcript context', commandId });
  }
  assert.deepEqual(bodies.map(b => b.model), ['gpt-5.4', 'gpt-5.4-nano', 'gpt-4.1-mini', 'gpt-5.4-mini', 'gpt-5.4-mini']);
  assert.deepEqual(bodies[0].reasoning, { effort: 'medium' });
  assert.deepEqual(bodies[1].reasoning, { effort: 'low' });
  assert.equal('reasoning' in bodies[2], false);
  assert.equal('reasoning' in bodies[3], false);
  assert.deepEqual(bodies[4].reasoning, { effort: 'none' });
  assert.match(bodies[0].input[0].content, /nagłówkami \(##\)/);

  const adHoc = createAdHocCommand('Oceń speakera 2', { role: 'pm' });
  assert.equal(adHoc.style, 'structured');
  await generate({ context: 'Speaker 1: ok. Speaker 2: risk.', command: adHoc });
  assert.match(bodies[5].input[0].content, /listami wypunktowanymi/);
});
