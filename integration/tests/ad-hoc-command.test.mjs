import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAdHocCommand, getCommand} from '../live/commands.mjs';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';

test('one-time command uses selected transcript without changing the saved command registry', async () => {
  const session = new DesktopSession();
  const calls = [];
  const events = [];
  const reader = {capture:async () => ({ok:true, sourceId:'1.2', capturedAt:1000, text:'Text ALPHA other'}), verify:async () => ({ok:true})};
  const service = new ManualHintService({session, enabled:true, cooldownMs:0, generate:async ({command,context}) => {
    calls.push({instruction:command.instruction,context}); return 'Result';
  }});
  const desktop = createDesktopRequests({reader, session, service, now:() => 1000, emit:event => {
    events.push(event);
    if (event.type === 'desktop.preview') {
      const start = event.context.indexOf('ALPHA');
      desktop.decide(event.approvalId, 'approve', {start,end:start+5});
    }
  }});
  await desktop.run('adhoc', 'a'.repeat(32), {adHocInstruction:'Find the next step'});
  assert.deepEqual(calls, [{instruction:'Find the next step',context:'ALPHA'}]);
  assert.equal(events.at(-1).type,'hint.ready');
  assert.throws(() => getCommand('adhoc'), /unknown_command/);
  assert.throws(() => createAdHocCommand('bad\nline'), /invalid_ad_hoc_command/);
  assert.throws(() => createAdHocCommand('x'.repeat(2001)), /invalid_ad_hoc_command/);
});

test('automatic questions skip duplicate transcript and run again when it changes', async () => {
  const session = new DesktopSession();
  let transcript = 'Synthetic meeting alpha';
  let calls = 0;
  const events = [];
  const reader = {capture:async () => ({ok:true,sourceId:'1.2',capturedAt:1000,text:transcript})};
  const service = new ManualHintService({session,enabled:true,cooldownMs:0,generate:async ({command}) => {
    calls++;
    assert.equal(command.id,'suggest-questions');
    return 'What is the next step?';
  }});
  const desktop = createDesktopRequests({reader,session,service,now:() => 1000,emit:event => events.push(event)});
  await desktop.run('suggest-questions','1'.repeat(32),{fast:true,automatic:true});
  await desktop.run('suggest-questions','2'.repeat(32),{fast:true,automatic:true});
  assert.equal(calls,1);
  assert.equal(events.at(-1).type,'desktop.skipped');
  transcript = 'Synthetic meeting beta';
  await desktop.run('suggest-questions','3'.repeat(32),{fast:true,automatic:true});
  assert.equal(calls,2);
  assert.equal(events.at(-1).type,'hint.ready');
});

test('one-time command works through the desktop worker protocol', {timeout:8000}, async () => {
  const child = spawn(process.execPath,[resolve('integration/live-manual.mjs'),'--desktop-demo'],
    {env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:''},stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input:child.stdout});
  const instruction = 'Przetłumacz wynik na francuski';
  const operation = 'a'.repeat(32);
  try {
    let ready = false;
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'session.status' && event.status === 'connected') {
        child.stdin.write(`adhoc ${operation} fast ${Buffer.from(instruction).toString('base64')}\n`);
      }
      if (event.type === 'desktop.error') assert.fail(event.code);
      if (event.type === 'hint.ready') {
        assert.equal(event.commandId,'adhoc');
        assert.equal(event.operationId,operation);
        ready = true;
        break;
      }
    }
    assert.equal(ready,true);
  } finally { child.kill(); lines.close(); }
});

test('automatic protocol skips unchanged transcript without generating a second hint', {timeout:8000}, async () => {
  const child = spawn(process.execPath,[resolve('integration/live-manual.mjs'),'--desktop-demo'],
    {env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:''},stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input:child.stdout});
  const first = 'b'.repeat(32), second = 'c'.repeat(32);
  try {
    let skipped = false;
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'session.status' && event.status === 'connected') child.stdin.write(`hint suggest-questions ${first} auto\n`);
      if (event.type === 'hint.ready' && event.operationId === first) child.stdin.write(`hint suggest-questions ${second} auto\n`);
      if (event.type === 'desktop.error') assert.fail(event.code);
      if (event.type === 'desktop.skipped' && event.operationId === second) { skipped = true; break; }
    }
    assert.equal(skipped,true);
  } finally { child.kill(); lines.close(); }
});

test('ad-hoc and automatic questions support explicit role override in desktop worker protocol', {timeout:10000}, async () => {
  const child = spawn(process.execPath,[resolve('integration/live-manual.mjs'),'--desktop-demo'],
    {env:{...process.env,NODE_OPTIONS:'',OPENAI_API_KEY:''},stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input:child.stdout});
  const op1 = 'd'.repeat(32), op2 = 'e'.repeat(32);
  let gotAdhoc = false, gotAuto = false;
  try {
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'session.status' && event.status === 'connected') {
        child.stdin.write(`adhoc ${op1} fast service-manager ${Buffer.from('Sprawdz SLA').toString('base64')}\n`);
      }
      if (event.type === 'desktop.error') assert.fail(event.code);
      if (event.type === 'hint.ready' && event.operationId === op1) {
        gotAdhoc = true;
        setTimeout(() => {
          try { child.stdin.write(`hint suggest-questions ${op2} auto pm\n`); } catch {}
        }, 1300);
      }
      if (event.type === 'hint.ready' && event.operationId === op2) {
        gotAuto = true;
        break;
      }
    }
    assert.equal(gotAdhoc,true);
    assert.equal(gotAuto,true);
  } finally { child.kill(); lines.close(); }
});

test('adhoc rerun evaluates new instruction on already-captured transcript without recapturing', {timeout:10000}, async () => {
  const session = new DesktopSession();
  const instructions = [];
  let captureCount = 0;
  let verifyCount = 0;
  const reader = {
    capture: async () => { captureCount++; return { ok: true, sourceId: '1.2', capturedAt: 1000, text: 'Speaker 1: Koszty rosna. Speaker 2: Mamy blokady.' }; },
    verify: async () => { verifyCount++; return { ok: true }; }
  };
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ command }) => { instructions.push(command.instruction); return `OK:${command.instruction}`; }
  });
  const events = [];
  const desktop = createDesktopRequests({ reader, session, service, now: () => 2000, emit: ev => events.push(ev) });
  await desktop.run('summarize', 'a'.repeat(32), { fast: true });
  assert.equal(captureCount, 1);
  await desktop.rerun('adhoc', 'b'.repeat(32), { adHocInstruction: 'ocen speakera 2' });
  assert.equal(captureCount, 1);
  assert.equal(verifyCount, 2, 'includes the first verification after capture');
  assert.equal(instructions.at(-1), 'ocen speakera 2');
  const lastEvt = events.at(-1);
  assert.equal(lastEvt.type, 'hint.ready');
  assert.equal(lastEvt.commandId, 'adhoc');
  assert.equal(lastEvt.reusedContext, true);

  // Worker stdin protocol test for `adhoc <id> rerun <b64>`
  const child = spawn(process.execPath, [resolve('integration/live-manual.mjs'), '--desktop-demo'],
    { env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const op1 = 'f'.repeat(32), op2 = '0'.repeat(32);
  let rerunReady = null;
  try {
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'session.status' && event.status === 'connected') {
        child.stdin.write(`hint summarize ${op1} fast\n`);
      }
      if (event.type === 'desktop.error') assert.fail(event.code);
      if (event.type === 'hint.ready' && event.operationId === op1) {
        setTimeout(() => {
          try { child.stdin.write(`adhoc ${op2} rerun ${Buffer.from('rozwiaz problem X').toString('base64')}\n`); } catch {}
        }, 400);
      }
      if (event.type === 'hint.ready' && event.operationId === op2) {
        rerunReady = event;
        break;
      }
    }
    assert.ok(rerunReady);
    assert.equal(rerunReady.commandId, 'adhoc');
    assert.equal(rerunReady.reusedContext, true);
  } finally { child.kill(); lines.close(); }
});

test('adhoc +notion searches Notion in desktop-demo and supports standalone notion mode without transcript', async () => {
  const child = spawn(process.execPath, [resolve('integration/live-manual.mjs'), '--desktop-demo'],
    { env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const opNotionOnly = '1'.repeat(32), opDiscover = '2'.repeat(32);
  let notionReady = null;
  let discovered = null;
  try {
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'session.status' && event.status === 'connected') {
        child.stdin.write(`notion-discover\n`);
        child.stdin.write(`adhoc ${opNotionOnly} notion ${Buffer.from('Klient Alfa SLA i budzet').toString('base64')}\n`);
      }
      if (event.type === 'notion.discovered') discovered = event;
      if (event.type === 'desktop.error') assert.fail(event.code);
      if (event.type === 'hint.ready' && event.operationId === opNotionOnly) {
        notionReady = event;
        break;
      }
    }
    assert.ok(discovered && discovered.ok === true && Array.isArray(discovered.items));
    assert.ok(notionReady);
    assert.equal(notionReady.commandId, 'adhoc');
    assert.equal(notionReady.notionOnly, true);
    assert.ok(Array.isArray(notionReady.notionSources) && notionReady.notionSources.length >= 1);
    assert.match(notionReady.fullResultMarkdown, /Klient Alfa|Notion/i);
  } finally { child.kill(); lines.close(); }
});
