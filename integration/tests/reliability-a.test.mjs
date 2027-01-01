import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createReliability,circuit} from '../capture/reliability.mjs';
import {createHealth} from '../capture/p0-health.mjs';
import {run} from '../../scripts/p0-soak.mjs';
const errors={
 source:'fireflies_not_running no_active_recording source_changed source_unconfirmed transcript_closed transcript_tab_required multiple_windows empty_context',
 reader:'capture_timeout capture_unavailable clipboard_changed clipboard_empty clipboard_owner_missing clipboard_not_restored copy_unavailable reader_failed worker_crash restore_unconfirmed multiple_controls',
 api:'ai_timeout ai_rate_limited ai_unavailable api_timeout network_error stream_interrupted provider_error openai_request_failed',
 other:'notion_unauthorized notion_token_required stale_context quota_exceeded'
};
for(const [kind,codes] of Object.entries(errors))for(const code of codes.split(' ')){
 test('A-46 simulated error: '+code,()=>{
   const h=createHealth(),m=createReliability();
   const event={type:'desktop.error',code,diag:'Private XYZ',text:'Private XYZ'};
   h.observe(event);m.observe(event);
   assert.equal(h.summary().diagnosis,kind);assert.ok(h.summary().advice);
   assert.equal(m.snapshot().state,'idle');assert.equal(m.snapshot().session.failed,1);
   assert.ok(!JSON.stringify(m.snapshot()).includes('Private'));
 });
}
test('A-14 circuit cooldown and reset',()=>{
 let t=100;
 const b=circuit({now:()=>t});
 for(let i=0;i<3;i++)b.finish({code:'capture_timeout'});
 assert.ok(!b.ready());t+=15000;assert.ok(b.ready());
 b.finish({ok:true});assert.ok(b.ready());
});
test('A-41..45 seven UTC days and only 200 allowlisted incidents, no content',()=>{
 let t=Date.UTC(2026,1,1);
 const dir=mkdtempSync(join(tmpdir(),'ff-health-'));
 const m=createReliability({dir,now:()=>t});
 for(let i=0;i<9;i++){
   for(let j=0;j<40;j++)m.observe({type:'desktop.error',code:'<script>PRIVATE</script>'});
   t+=86400000;
 }
 m.sample();m.retry(true);assert.ok(m.save());assert.ok(m.exportReport());
 const other=createReliability({dir,now:()=>t}).snapshot();
 assert.equal(other.incidents.length,200);assert.equal(Object.keys(other.days).length,7);
 for(const path of ['report.json','report.html','reliability.json'])assert.ok(!readFileSync(join(dir,path),'utf8').includes('PRIVATE'));
});
test('A-31 delays and A-27 sustained growth',()=>{
 let t=100,mb=100;
 const m=createReliability({now:()=>t,rss:()=>mb*1048576});
 for(let i=0;i<20;i++)m.sample();mb=130;
 for(let i=0;i<5;i++)m.sample();
 m.observe({type:'hint.started',jobId:'a'});t+=750;
 m.observe({type:'hint.delta',jobId:'a'});t+=900;
 m.observe({type:'hint.delta',jobId:'a'});m.observe({type:'hint.ready',jobId:'a'});
 const h=m.snapshot();assert.equal(h.firstTextP95,750);assert.equal(h.session.longestGapMs,900);assert.equal(h.growthPct,30);
});
test('A-49 growing RAM blocks simulated acceptance',async()=>{
 let t=0;
 const r=await run({now:()=>t,rss:()=>100,sleep:ms=>{t+=ms},poll:()=>({ok:true,key:'dock',sourceId:'42.123',
 rows:[['Jan','0:05','synthetic']],rss:t>30000000?200:100,focusChanged:false,clipboardChanged:false})});
 assert.equal(r.state,'review');assert.equal(r.ramGrowthPct,50);
});

import {gate} from '../../scripts/reliability-gate.mjs';
test('A-50 fail closed for absent evidence and synthetic runs',()=>{
 const r={attempts:1000,success:999,elapsedMs:43200000,state:'completed',clockGaps:0,ramGrowthPct:10,focusChanges:0,clipboardChanges:0};
 const e={regression:true,simulatedFailures:31,commands:100,duplicates:0,focusVerified:true,clipboardVerified:true,freezes:0,restarts:0,crossMeeting:0,staleSends:0,faults:100,recovered:99,recoveryP95Ms:2500,hangDetectedMs:4200,kvm:true,sleep:true,lock:true,usb:true};
 assert.equal(gate(r,e).decision,'FAIL');
 r.origin='fireflies-desktop';
 assert.equal(gate(r,e).decision,'FAIL');
 r.checks={transcriptProgress:true};r.progressEvents=999;
 assert.equal(gate(r,e).decision,'FAIL');
 r.memoryScope='desktop-tree';r.maxAppProcesses=3;
 assert.equal(gate(r,e).decision,'PASS');
 for(const k in e){const partial={...e};delete partial[k];assert.equal(gate(r,partial).decision,'FAIL',k)}
});

import {readTranscript} from '../capture/capture-policy.mjs';
test('P0: stale terminal and stage events do not corrupt a newer stream',()=>{
 const m=createReliability();
 m.begin('old');m.end('old');m.begin('current');
 m.observe({type:'hint.started',operationId:'current',jobId:'a'});
 m.observe({type:'hint.delta',operationId:'current',jobId:'a'});
 for(const event of [{type:'desktop.error',operationId:'old'},{type:'desktop.preview',operationId:'current'},{type:'hint.ready',operationId:'current',jobId:'b'}])m.observe(event);
 assert.equal(m.snapshot().state,'streaming');
 for(let i=0;i<2;i++)m.observe({type:'hint.ready',operationId:'current',jobId:'a'});
 assert.equal(m.snapshot().session.completed,1);assert.equal(m.snapshot().session.failed,0);
 assert.equal(m.snapshot().state,'idle');
});
test('P0: component signals expire independently and exclude payloads',async()=>{
 let t=0;const m=createReliability({now:()=>t});m.sample();
 m.observe({type:'health.sample'});m.observe({type:'notion.connection',ok:false});
 await readTranscript({monitor:m,capture:async()=>({ok:true,text:'SECRET'})},{});
 assert.deepEqual(m.snapshot().components,{ui:'ok',reader:'ok',process:'ok',notion:'error',api:'unknown'});
 t=80000;m.sample();assert.equal(m.snapshot().components.ui,'stale');
 assert.equal(m.snapshot().components.reader,'ok');assert.ok(!JSON.stringify(m.snapshot()).includes('SECRET'));
});
test('P0: a hang discovered during passive capture prevents active fallback',async()=>{
 let hung=false;
 const r={isHung:()=>hung,takePassive:async()=>{hung=true;return null},capture:()=>assert.fail()};
 for(const mode of ['prefer','passive','standard'])assert.equal((await readTranscript(r,{},{mode})).code,'fireflies_hung');
});
test('P0: cancelled clipboard or passive reads never deliver late results',async()=>{
 for(const mode of ['standard','passive','prefer']){
  const ctl=new AbortController(),read=async()=>{ctl.abort();return {ok:true,text:'stale'}};
  assert.deepEqual(await readTranscript({capture:read,readPassive:read,takePassive:read},{signal:ctl.signal},{mode}),{ok:false,code:'cancelled'});
 }
});

import {PassThrough} from 'node:stream';
import {readFrames} from '../capture/capture-policy.mjs';
test('P0: split UTF-8, CRLF and missing delimiters are bounded',()=>{
 const input=new PassThrough(),frames=[];let faults=0;
 readFrames(input,x=>frames.push(x),()=>faults++,4);
 const bytes=Buffer.from('żaba\r\nOK\n');
 input.write(bytes.subarray(0,1));input.write(bytes.subarray(1));
 input.write('123');input.write('456');input.write('\nignored\n');
 assert.deepEqual(frames,['żaba','OK']);assert.equal(faults,1);
});

import {createWindowsTextReader} from '../capture/windows-text-reader.mjs';
import {EventEmitter} from 'node:events';
import {createPassiveObserver} from '../capture/passive-observer.mjs';
function fakeReader(frame){
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
 child.stdin.on('data',()=>child.stdout.write(JSON.stringify(frame)+'\n'));
 return child;
}
test('P0: clipboard worker honors requested limit and validates source',async()=>{
 for(const sourceId of ['1.2','invalid']){
  const r=createWindowsTextReader({spawnReader:()=>fakeReader({ok:true,sourceId,clipboardText:'test '.repeat(400)})});
  const result=await readTranscript(r,{maxChars:150});r.stop();
  if(sourceId==='invalid')assert.equal(result.code,'source_unconfirmed');
  else assert.ok(result.ok&&result.text.length<=150);
 }
});
test('P0: real observer protocol blocks capture only during hang backoff',async()=>{
 let t=100;
 const observer=createPassiveObserver({launch:()=>fakeReader({state:'hung',ok:false}),now:()=>t});
 await observer.fresh();assert.equal(observer.isHung(),true);
 t+=1100;assert.equal(observer.isHung(),false);observer.stop();
});
