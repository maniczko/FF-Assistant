import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createRecoverableReader} from '../capture/recoverable-reader.mjs';
import {createCaptureStats,readTranscript} from '../capture/capture-policy.mjs';
import {categories,classifyWithSpeaker,classify} from '../live/auto-suggestions.mjs';
import {compareLatency} from '../../scripts/summarize-latency.mjs';

test('10000 synthetic operations: cancellation, source changes, hung reader and fallbacks',async()=>{
  let standard=0;
  const stats=createCaptureStats();
  for(let i=0;i<10000;i++){
    const kind=i%5;
    const reader={
      isHung:()=>kind===1,
      takePassive:async()=>kind===2?{ok:false,code:'source_changed'}:kind===3?null:{ok:true,passiveMethod:'dock'},
      capture:async()=>{standard++;return {ok:true}}
    };
    const r=await readTranscript(reader,{signal:kind===0?AbortSignal.abort():undefined},{mode:'prefer'});
    assert.equal(r.code??'ok',['cancelled','fireflies_hung','source_changed','ok','ok'][kind]);
    stats.add(r.passiveMethod??'standard',r.ok,i);
  }
  assert.equal(standard,2000);
  assert.equal(stats.summary().attempts,100);
  assert.equal(stats.summary().success,40);
});
test('Capture trend isolates paths and forgets history on reset',()=>{
  const s=createCaptureStats();
  for(let i=0;i<20;i++){s.add('dock',true,i<10?100:350);s.add('panel',true,700)}
  assert.equal(s.trend().reason,'slower');
  s.reset();assert.equal(s.trend(),null);
  for(let i=0;i<20;i++)s.add('standard',i<16,200);
  assert.equal(s.trend().reason,'failures');
});
test('Warm reader replaces idle child without opening a recording and stops on shutdown',async t=>{
  const children=[],commands=[];
  const reader=createRecoverableReader({journal:{},validate:()=>{},spawnRestorer:()=>{},spawnWorker(){
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
    child.stdin.on('data',d=>commands.push(JSON.parse(d).cmd));
    children.push(child);return child;
  }});
  t.after(()=>reader.stop());
  reader.warmUp();children[0].emit('close');
  await new Promise(r=>setTimeout(r,700));
  assert.deepEqual(commands,['ping','ping']);
  children[1].emit('close');await reader.stop();
  await new Promise(r=>setTimeout(r,1100));
  assert.equal(children.length,2);
});
test('Personalised replies in PL EN FR, no takeover of other speakers',()=>{
  const ctx={speaker:'Adam',selfNames:['Anna'],participants:['Adam','Anna','Iwo']};
  for(const text of ['Anno, czy mozesz potwierdzic wynik?','Anna, can you check this invoice?','Anna, peux-tu confirmer le paiement ?']){
    assert.equal(classifyWithSpeaker(text,categories,ctx)?.[0],'reply',text);
  }
  assert.equal(classifyWithSpeaker('Iwo, what is the deadline?',categories,ctx),null);
  assert.equal(classifyWithSpeaker('Anna, can you approve?',categories,{...ctx,speaker:'Anna'}),null);
  assert.equal(classify('I will send the invoice tomorrow.',categories)[0],'action');
  assert.equal(classify('We need an escalation to the client.',categories)[0],'risk');
  assert.equal(classify('New date is 14 instead of 12 June.',categories)[0],'conflict');
});
test('Compare only sufficiently populated latency samples of the same mode and outcome',()=>{
  const rows=(n,v)=>Array.from({length:n},()=>({mode:'fireflies_desktop',outcome:'shown',capture_ms:v}));
  assert.deepEqual(compareLatency(rows(9,200),rows(20,700)),[]);
  assert.equal(compareLatency(rows(10,200),rows(10,700))[0].regression,true);
  assert.equal(compareLatency(rows(10,200),rows(10,225))[0].regression,false);
});

import {readerWarning} from '../capture/reliability.mjs';
import {suggestionCommand} from '../live/auto-suggestions.mjs';

test('local readiness reports one warning, recovers and never exports raw data',()=>{
  let stuck=true, cooling=true;
  const reader={isHung:()=>stuck,coolingDown:()=>cooling};
  const trend={reason:'failures'};
  assert.equal(readerWarning(reader,trend),'hung');
  stuck=false;
  assert.equal(readerWarning(reader,trend),'cooldown');
  cooling=false;
  assert.equal(readerWarning(reader,trend),'errors');
  assert.equal(readerWarning(reader,{reason:'slower'}),'slower');
  assert.equal(readerWarning(reader,{reason:'private text'}),'');
  assert.equal(readerWarning(null,null),'');
});

test('category guidance preserves base instructions, language, Notion opt-in and profile isolation',()=>{
  const base=Object.freeze({instruction:'SKIP',language:'pl',useNotion:false});
  for(const [category,phrase] of Object.entries({risk:'SLA',action:'owner',conflict:'proposal',reply:'directly'})){
    const c=suggestionCommand(base,category,'short','fr');
    assert.ok(c.instruction.startsWith('SKIP ')&&c.instruction.includes(phrase));
    assert.equal(c.language,'fr');
    assert.equal(c.length,'short');
    assert.equal(c.useNotion,false);
  }
  assert.deepEqual(suggestionCommand(base,'unknown'),base);
});
