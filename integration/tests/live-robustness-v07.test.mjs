import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {TranscriptBuffer} from '../../modules/live-copilot/src/transcript-buffer.js';
import {ManualHintService} from '../live/manual-hint-service.mjs';
import {createHeartbeatReporter} from '../live/heartbeat.mjs';

const root=resolve(import.meta.dirname,'../..');
const file=rel=>readFileSync(resolve(root,rel),'utf8');
const events=JSON.parse(file('modules/live-copilot/fixtures/demo-events.json'));
const makeSession=()=>{const b=new TranscriptBuffer({meetingId:events[0].transcript_id}); for(const e of events)b.ingest(e); return {buffer:b,safeSnapshot:opts=>({ok:true,snapshot:b.snapshot(opts)})};};
function deferred(){let resolve; const promise=new Promise(r=>{resolve=r});return {promise,resolve};}
function fakeIntervalScheduler(){const slots=new Map();let id=0;return {slots, setInterval(f,ms){slots.set(++id,{f,ms});return id;},clearInterval(n){slots.delete(n);},tick(){for(const v of [...slots.values()])v.f();}};}

test('metadata-only heartbeats have increasing counters and no transcript/secrets',()=>{
 const scheduler=fakeIntervalScheduler(); const messages=[];
 const h=createHeartbeatReporter({emit:m=>messages.push(m),getStatus:()=> 'connected', scheduler,intervalMs:1000});
 assert.equal(h.start(),true);assert.equal(h.start(),false);assert.equal(scheduler.slots.size,1);
 scheduler.tick();scheduler.tick();assert.deepEqual(messages.map(m=>m.count),[1,2]);
 assert.deepEqual(Object.keys(messages[0]).sort(),['count','sessionStatus','type']);
 assert.equal(messages[0].sessionStatus,'connected');assert.ok(Object.isFrozen(messages[0]));
 assert.doesNotMatch(JSON.stringify(messages),/secret|transcript|token|Czy możemy/i);
 h.stop();assert.equal(h.running,false);assert.equal(scheduler.slots.size,0);
 scheduler.tick();assert.equal(messages.length,2);
});
test('heartbeat never treats a provider fault as connected',()=>{
 let status='reconnecting';const events=[];const scheduler=fakeIntervalScheduler();
 const h=createHeartbeatReporter({emit:m=>events.push(m),getStatus:()=>status,scheduler,intervalMs:5000});
 h.start();scheduler.tick();assert.equal(events[0].sessionStatus,'reconnecting');
 status='unknown-provider-status';scheduler.tick();assert.equal(events[1].sessionStatus,'error');h.stop();
});
test('heartbeat callbacks do not run twice when started twice and stop is idempotent',()=>{
 const scheduler=fakeIntervalScheduler();let calls=0;
 const h=createHeartbeatReporter({emit:()=>calls++,getStatus:()=> 'connected',scheduler});
 h.start();h.start();scheduler.tick();assert.equal(calls,1);h.stop();h.stop();assert.equal(h.start(),false);
});
test('heartbeat validates timer settings and observer contracts',()=>{
 assert.throws(()=>createHeartbeatReporter({emit:null,getStatus:()=> 'connected'}),/observer/);
 assert.throws(()=>createHeartbeatReporter({emit:()=>{},getStatus:null}),/observer/);
 assert.throws(()=>createHeartbeatReporter({emit:()=>{},getStatus:()=> 'connected',intervalMs:50}),/interval/);
 assert.throws(()=>createHeartbeatReporter({emit:()=>{},getStatus:()=> 'connected',scheduler:{}}),/scheduler/);
});
test('jobId matches between accepted event and successful response',async()=>{
 const accepted=[];
 const s=new ManualHintService({session:makeSession(),generate:async()=> 'Safe answer',enabled:true});
 const result=await s.request({onAccepted:m=>accepted.push(m)});
 assert.equal(result.ok,true);assert.equal(accepted[0].jobId,result.hint.jobId);
 assert.match(accepted[0].jobId,/^manual-\d+$/);assert.equal(accepted[0].requestNumber,1);
 assert.doesNotMatch(JSON.stringify(accepted),/Czy możemy/);
});
test('cancelled request returns matching jobId, no text or stale result',async()=>{
 const d=deferred();const accepted=[];
 const s=new ManualHintService({session:makeSession(),generate:()=>d.promise,enabled:true});
 const pending=s.request({onAccepted:x=>accepted.push(x)});
 assert.equal(s.cancel(),true);d.resolve('Must be suppressed');
 const r=await pending;assert.equal(r.ok,false);assert.equal(r.code,'cancelled');
 assert.equal(r.jobId,accepted[0].jobId);assert.doesNotMatch(JSON.stringify(r),/Must be suppressed/);
});
test('stale corrected transcript carries rejected job id, never returns previous hint',async()=>{
 const d=deferred(),session=makeSession(),seen=[];
 const s=new ManualHintService({session,generate:()=>d.promise,enabled:true});
 const p=s.request({onAccepted:x=>seen.push(x)});
 session.buffer.ingest({...events[0],text:'corrected after request accepted'});
 d.resolve('Old answer');const r=await p;
 assert.equal(r.code,'stale_context');assert.equal(r.jobId,seen[0].jobId);assert.equal(r.ok,false);
});
test('immediate busy has no jobId and never consumes another accepted request',async()=>{
 const d=deferred(),seen=[];
 const s=new ManualHintService({session:makeSession(),generate:()=>d.promise,enabled:true});
 const p=s.request({onAccepted:x=>seen.push(x)});
 assert.deepEqual(await s.request({onAccepted:x=>seen.push(x)}),{ok:false,code:'busy'});
 assert.equal(seen.length,1);d.resolve('Done');await p;
});
test('generation failure carries job id for correlation and redacts provider exception',async()=>{
 const s=new ManualHintService({session:makeSession(),generate:async()=>{throw Error('SECRET FROM PROVIDER');},enabled:true});
 const r=await s.request();assert.deepEqual(r,{ok:false,code:'ai_unavailable',jobId:'manual-1'});
});
test('Windows UI validates job identity and watchdog without changing connected on heartbeat',()=>{
 const ui=file('apps/desktop-windows-test/LiveManualUi.ps1');
 assert.match(ui,/\$state\.PendingJobId = \[string\]\$msg\.jobId/);
 assert.match(ui,/\[string\]\$msg\.jobId -ne \$state\.PendingJobId/);
 assert.match(ui,/\$state\.CancelRequested/);
 assert.match(ui,/\$msg\.type -eq 'session\.heartbeat'/);
 assert.match(ui,/\.TotalSeconds -gt 16/);
 assert.match(ui,/heartbeat never changes Connected/i);
 assert.match(ui,/\& \$terminate 'worker nie odpowiada/);
});
test('real Windows smoke expects hint.started before hint.ready',()=>{
 const ps=file('ci/test-windows-live-manual.ps1');
 assert.match(ps,/\$accepted\.type -ne 'hint\.started'/);
 assert.match(ps,/\$hint\.jobId -ne \$accepted\.jobId/);
 assert.doesNotMatch(ps,/FIREFLIES_API_KEY|OPENAI_API_KEY|Get-Clipboard/);
});

test('real demo worker sends process heartbeat without connecting to network',async()=>{
 const {spawn}=await import('node:child_process');
 const p=spawn(process.execPath,[resolve(root,'integration/live-manual.mjs'),'--demo'],{
   stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}
 });
 const lines=[];let text='';let ended=false;
 const endedPromise=new Promise((res,rej)=>{p.once('error',rej);p.once('close',code=>{ended=true;res(code);});});
 p.stdout.setEncoding('utf8');
 p.stdout.on('data',str=>{
  text+=str;
  while(text.includes('\n')){
   const i=text.indexOf('\n'), line=text.slice(0,i);text=text.slice(i+1);
   if(!line.trim())continue;
   const msg=JSON.parse(line);lines.push(msg);
   if(msg.type==='session.heartbeat'&&msg.count===1)p.stdin.write('stop\n');
  }
 });
 const deadline=setTimeout(()=>p.kill(),7500);
 try{
  assert.equal(await endedPromise,0);
  assert.equal(lines[0]?.status,'connected');
  assert.equal(lines.find(m=>m.type==='session.heartbeat')?.sessionStatus,'connected');
  assert.equal(lines.find(m=>m.type==='session.heartbeat')?.count,1);
  assert.equal(lines.at(-1)?.status,'stopped');
  assert.doesNotMatch(JSON.stringify(lines),/transcript_id|apiKey|Czy możemy/);
 }finally{clearTimeout(deadline);if(!ended)p.kill();}
});
test('Windows launcher fails closed through read-only preflight before creating WinForms host',()=>{
 const startup=file('scripts/Start-Windows-LiveManual.ps1');
 const preflight=file('scripts/Preflight-Windows.ps1');
 assert.match(startup,/Preflight-Windows\.ps1/);
 assert.match(startup,/LASTEXITCODE -ne 0/);
 assert.match(preflight,/Get-FileHash -LiteralPath/);
 assert.doesNotMatch(startup,/SetEnvironmentVariable\([^\n]*(?:'User'|'Machine')\)/);
 assert.match(startup,/SetEnvironmentVariable\(\$name,\$value,'Process'\)/);
});
