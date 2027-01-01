import test from 'node:test';
import assert from 'node:assert/strict';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {createProgress} from '../capture/incremental-context.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';
import {getCommand} from '../live/commands.mjs';

const base='CONFIDENTIAL-FIRST. '+'Earlier sentence. '.repeat(40)+'Final sentence.';
function fixture(){
 const session=new DesktopSession(),inputs=[],events=[],bills=[];
 let i=0;
 const frame={ok:true,sourceId:'42.123',capturedAt:1000,meetingHint:'meeting001',text:base};
 const options={decision:'approve'};
 const service=new ManualHintService({session,enabled:true,cooldownMs:0,rerunCooldownMs:0,
   budgetGuard:{reserve(x){bills.push(x);return {ok:true,reservationId:'test'}},settle(){return true}},
   generate:async x=>{inputs.push(x);if(options.fail)throw Error('ai_unavailable');if(options.cancel)desktop.cancel();return 'Result '+inputs.length;}});
 const desktop=createDesktopRequests({session,service,incremental:true,confirmBoundaries:true,now:()=>1000,
  reader:{capture:async({onCaptured})=>{onCaptured?.(frame);return frame},verify:async()=>({ok:true})},
  emit:e=>{events.push(e);if(e.type==='desktop.preview')desktop.decide(e.approvalId,options.decision)}});
 async function run(cmd='summarize',opts={},method='run'){
   await desktop[method](cmd,(++i).toString(16).padStart(32,'0'),{fast:true,...opts});
   return events.at(-1);
 }
 return {run,inputs,events,frame,bills,options,desktop};
}
for(const id of ['summarize','translate-fr','assess-risk'])for(const fast of [true,false]){
 test('incremental '+id+' fast='+fast,async()=>{
  const {run,frame,inputs,bills,events}=fixture();
  const first=await run(id,{fast});assert.equal(first.type,'hint.ready',first.code);
  assert.equal(inputs[0].context,base);
  const repeated=await run(id,{fast});
  assert.equal(repeated.type,'desktop.skipped');
  assert.equal(repeated.previousAnswer,first.shortAnswer);
  assert.equal(repeated.commandId,id);
  assert.equal(repeated.reusableContext,true);
  assert.equal(bills.length,1);
  frame.text+='\nNew total 200 EUR.';
  const second=await run(id,{fast});
  assert.equal(second.type,'hint.ready',second.code);
  assert.ok(second.range.delta);assert.ok(second.range.estimatedTokensSaved>0);
  assert.doesNotMatch(inputs[1].context,/CONFIDENTIAL-FIRST/);
  assert.match(inputs[1].context,/New total 200 EUR/);
  assert.match(inputs[1].context,id==='translate-fr'?/Final sentence/:/Result 1/);
  assert.equal(bills[1].context,inputs[1].context);
  if(!fast)assert.equal(events.filter(x=>x.type==='desktop.preview').at(-1).context,inputs[1].context);
  frame.text=frame.text.replace('200 EUR','220 EUR');
  await run(id,{fast});assert.equal(inputs[2].context,frame.text);
  await run(id,{fast,forceFull:true});assert.equal(inputs[3].context,frame.text);
 });
}
for(const problem of ['fail','cancel','deny'])test('retry after '+problem,async()=>{
 const {run,frame,inputs,options}=fixture();
 await run();frame.text+='\nNot yet processed.';
 if(problem==='deny')options.decision='deny';else options[problem]=true;
 await run('summarize',{fast:problem!=='deny'});
 options.decision='approve';options[problem]=false;
 const event=await run();assert.equal(event.type,'hint.ready',event.code);
 assert.match(inputs.at(-1).context,/Not yet processed/);assert.match(inputs.at(-1).context,/Result 1/);
});
test('command, meeting and reset isolation',async()=>{
 const {run,frame,inputs,desktop}=fixture();
 await run();await run('translate-fr',{},'rerun');assert.equal(inputs[1].context,base);
 frame.meetingHint='meeting002';frame.text+='\nNew client';
 await run();assert.equal(inputs[2].context,frame.text);
 desktop.resetMemory();await run();assert.equal(inputs[3].context,frame.text);
});
test('switch command on retained capture and force full without double billing',async()=>{
 const {run,frame,inputs}=fixture();
 await run('translate-fr',{fast:false});
 frame.text+='\nKSeF new fact.';
 await run('translate-fr',{fast:false});
 assert.equal((await run('translate-fr',{},'rerun')).type,'desktop.skipped');
 assert.equal(inputs.length,2);
 await run('summarize',{},'rerun');
 assert.equal(inputs.at(-1).context,frame.text);
 await run('translate-fr',{forceFull:true},'rerun');
 assert.equal(inputs.at(-1).context,frame.text);
});
test('switches restore only the matching answer, never a different client',async()=>{
 const {run,frame,bills}=fixture();
 await run('translate-fr');await run('summarize');
 assert.equal((await run('translate-fr',{},'rerun')).previousAnswer,'Result 1');
 assert.equal((await run('summarize')).previousAnswer,'Result 2');
 assert.equal(bills.length,2);
 frame.meetingHint='meeting999';
 const next=await run('translate-fr');
 assert.equal(next.previousAnswer,undefined);assert.equal(next.shortAnswer,'Result 3');
});
test('client re-selection resets previous results',async()=>{
 const {run,inputs,desktop,frame}=fixture();
 await run();desktop.clearProgress();frame.text+='\nA different company.';
 await run();assert.equal(inputs.at(-1).context,frame.text);
});
test('rolling window, missing anchor, reset during generation and Notion',()=>{
 const p=createProgress(),m={meetingId:'x',epoch:1},cmd=getCommand('summarize');
 const shared='A long stable sentence with the number 301.\nAnother unique sentence and the date Monday.';
 p.plan(cmd,m,'First.\n'+shared).commit({shortAnswer:'previous'});
 assert.ok(p.plan(cmd,m,shared+'\nNext.').delta);
 assert.ok(!p.plan(cmd,m,'Unrelated.').delta);
 assert.equal(p.plan({...cmd,useNotion:true},m,shared),null);
 const stale=p.plan(cmd,m,shared);p.clear();stale.commit({shortAnswer:'stale'});assert.equal(p.has(cmd.id),false);
});
