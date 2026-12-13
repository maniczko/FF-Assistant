import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {TranscriptBuffer} from '../../modules/live-copilot/src/transcript-buffer.js';
import {ManualHintService} from '../live/manual-hint-service.mjs';

const root=resolve(import.meta.dirname,'../..');
const file=rel=>readFileSync(resolve(root,rel),'utf8');
const events=JSON.parse(file('modules/live-copilot/fixtures/demo-events.json'));
const buffer=()=>{const b=new TranscriptBuffer({meetingId:events[0].transcript_id});for(const e of events)b.ingest(e);return b;};
const makeSession=()=>{const b=buffer();return {safeSnapshot:opts=>({ok:true,snapshot:b.snapshot(opts)})};};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};}

test('acceptance callback contains only commandId and request number; no transcript',async()=>{
 const received=[];
 const service=new ManualHintService({session:makeSession(),generate:async()=> 'One safe sentence',enabled:true});
 const reply=await service.request({commandId:'next-step',onAccepted:x=>received.push(x)});
 assert.equal(reply.ok,true);
 assert.deepEqual(received,[{commandId:'next-step',requestNumber:1,jobId:'manual-1'}]);
 assert.ok(Object.isFrozen(received[0]));
 assert.doesNotMatch(JSON.stringify(received),/Czy możemy/);
});
test('busy requests never emit hint.started acceptance or a second paid operation',async()=>{
 const d=deferred(), accepted=[];
 const service=new ManualHintService({session:makeSession(),generate:()=>d.promise,enabled:true});
 const task=service.request({onAccepted:m=>accepted.push(m)});
 assert.equal((await service.request({onAccepted:m=>accepted.push(m)})).code,'busy');
 assert.equal(accepted.length,1);
 d.resolve('Hint.');await task;assert.equal(service.stats.requests,1);
});
test('cooldown, quota and empty-context rejections never acknowledge accepted calls',async()=>{
 let now=0;const accepted=[];
 const session=makeSession();
 const service=new ManualHintService({session,enabled:true,maxRequests:1,clock:()=>now,generate:async()=> 'Hint.'});
 assert.equal((await service.request({onAccepted:m=>accepted.push(m)})).ok,true);
 now+=1000;
 assert.equal((await service.request({onAccepted:m=>accepted.push(m)})).code,'cooldown');
 now+=9000;
 assert.equal((await service.request({onAccepted:m=>accepted.push(m)})).code,'quota_exceeded');
 assert.equal(accepted.length,1);
});
test('non-callable acceptance callback is rejected before spending',async()=>{
 const service=new ManualHintService({session:makeSession(),generate:async()=> 'test',enabled:true});
 await assert.rejects(()=>service.request({onAccepted:'not a function'}),/invalid_acceptance_callback/);
 assert.equal(service.stats.requests,0);
});
test('if UI acknowledgement throws, model generator is not called and error is sanitized',async()=>{
 let generateCalls=0;
 const service=new ManualHintService({session:makeSession(),enabled:true,generate:async()=>{generateCalls++;return 'test'}});
 assert.equal((await service.request({onAccepted:()=>{throw Error('sensitive meeting data')}})).code,'ai_unavailable');
 assert.equal(generateCalls,0);assert.equal(service.stats.requests,1);
});

test('command worker reports hint.started before hint.ready and only bounded metadata',async()=>{
 const child=spawn(process.execPath,[resolve(root,'integration/live-manual.mjs'),'--demo'],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}});
 const messages=[];let pending='';const logs=[];
 let closed=false;const closedPromise=new Promise((res,rej)=>{child.on('error',rej);child.on('close',code=>{closed=true;res(code)})});
 child.stdout.on('data',part=>{
  pending+=part.toString('utf8');
  while(pending.includes('\n')){
    const at=pending.indexOf('\n');const line=pending.slice(0,at);pending=pending.slice(at+1);
    if(!line)continue;const msg=JSON.parse(line);messages.push(msg);
    if(msg.type==='session.status'&&msg.status==='connected'&&messages.length===1)child.stdin.write('hint next-step\n');
    if(msg.type==='hint.ready')child.stdin.write('stop\n');
  }
 });
 child.stderr.on('data',x=>logs.push(x.toString('utf8')));
 const deadline=setTimeout(()=>child.kill(),3000);
 try{
   const code=await closedPromise;
   assert.equal(code,0,logs.join(''));
   const types=messages.map(m=>m.type);
   assert.ok(types.indexOf('hint.started')>=0);
   assert.ok(types.indexOf('hint.started')<types.indexOf('hint.ready'));
   const accepted=messages.find(m=>m.type==='hint.started');
   assert.deepEqual(Object.keys(accepted).sort(),['commandId','jobId','requestNumber','type']);
   assert.equal(accepted.requestNumber,1);
   assert.doesNotMatch(JSON.stringify(messages),/Czy możemy przesunąć/);
 }finally{clearTimeout(deadline);if(!closed)child.kill();}
});

test('Windows UI exposes Cancel as a separate control and preserves active job on busy',()=>{
 const ui=file('apps/desktop-windows-test/LiveManualUi.ps1');
 assert.match(ui,/FfLiveCancelButton/);
 assert.match(ui,/\$btnCancel\.Add_Click/);
 assert.match(ui,/\$sendCommand 'cancel'/);
 assert.match(ui,/\$code -eq 'busy' -and \$state\.ActiveHint/);
 assert.match(ui,/\$msg\.type -eq 'hint\.started'/);
 assert.match(ui,/\$state\.LastAnswer = ''/);
});
test('disconnected UI clears any old popup and prevents copying stale hint',()=>{
 const ui=file('apps/desktop-windows-test/LiveManualUi.ps1');
 assert.match(ui,/A disconnected session must never leave an old hint visible\/copyable/);
 assert.match(ui,/\$resultLabel\.Text = ''\s+\$popup\.Dismiss\(\)\s+\$state\.AwaitingConnection/);
});
test('preflight has no OpenAI/Fireflies calls, and installed comparison reads known ps1 only',()=>{
 const pre=file('scripts/Preflight-Windows.ps1');
 assert.match(pre,/\[System\.Management\.Automation\.Language\.Parser\]::ParseFile/);
 assert.match(pre,/Get-FileHash -LiteralPath/);
 assert.match(pre,/Get-ChildItem -LiteralPath \$baseline -File -Filter '\*\.ps1'/);
 assert.doesNotMatch(pre,/(Invoke-RestMethod|Invoke-WebRequest|\[Windows\.Forms\.Clipboard\]|\[IO\.File\]::ReadAllText\(\$InstalledRoot)/);
 assert.match(pre,/no.+secret reads/i);
 assert.match(file('RUN-WINDOWS-PREFLIGHT.cmd'),/Preflight-Windows\.ps1/);
});
test('GitHub Actions will run offline Windows preflight after parser and bridge tests',()=>{
 assert.match(file('.github/workflows/ci.yml'),/scripts\\Preflight-Windows\.ps1/);
});
