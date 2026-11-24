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
      if(outcome==='no_active_recording') return {ok:false,code:outcome};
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
    }
  }
});
