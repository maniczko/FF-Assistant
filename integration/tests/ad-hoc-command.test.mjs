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
