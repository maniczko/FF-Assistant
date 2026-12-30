import test from 'node:test';
import assert from 'node:assert/strict';
import {createTimeline,createCaptureStats,nextDelay} from '../capture/capture-policy.mjs';
import {createAutoSuggestions} from '../live/auto-suggestions.mjs';

test('1000 rolling samples are bounded, corrected and separated by source',()=>{
  const t=createTimeline();
  const row=(sec,text='sample')=>({sec,text,speaker:'A'});
  let rows;
  for(let i=0;i<1000;i++)rows=t.update('a',[row(i),row(i)],1000*i);
  assert.equal(rows.length,901);
  assert.equal(t.update('a',[row(999,'corrected')],999100).at(-1).text,'corrected');
  assert.equal(t.update('b',[row(1000)],1000000).length,1);
  assert.equal(t.update('b',[row(1)],1001000).length,1);
  assert.deepEqual(t.update('b',[row(3),row(2)],1002000),[]);
});
test('rolling metrics ignore invalid paths and omit content',()=>{
  const s=createCaptureStats();
  for(let i=0;i<=100;i++)s.add('dock',true,i);
  s.add('private',true,1);
  assert.deepEqual(s.summary(),{attempts:100,success:100,p50:50,p95:95,passive:100});
  assert.deepEqual([0,5000,15000,60000].map(nextDelay),[850,1500,3000,5000]);
});
function setup(){
  let next,at=0;
  const events=[];
  const frame={ok:true,sourceId:'passive:1:A',meetingHint:'meeting012',text:'Start.\nDrugi punkt.\nRoboczy fragment.',restore:{panel:'not_needed'},effects:{clipboard:'untouched'}};
  const auto=createAutoSuggestions({now:()=>at,emit:e=>events.push(e),canRead:()=>true,
    setTimer:fn=>(next=fn,1),clearTimer:()=>{next=null},
    reader:{capture:()=>events.push('forbidden'),readPassive:async()=>frame.missing?null:{...frame,capturedAt:at}},
    generate:()=>events.push('forbidden')});
  assert.ok(auto.start({token:'a'.repeat(32),seconds:2,paid:false,selfNames:['Iwo']}));
  return {auto,events,frame,sleep:()=>{at+=60000},tick:async()=>{at+=2000;const fn=next;next=null;await fn();}};
}
test('revision with two anchors triggers one local card, one vote and no active capture',async()=>{
  const {frame,tick,auto,events}=setup();
  await tick();frame.text=frame.text.replace('Roboczy fragment.','Ryzyko opóźnienia.');
  await tick();await tick();
  assert.equal(events.filter(x=>x.type==='auto.suggestion').length,1);
  assert.ok(auto.rate('helpful'));assert.ok(!auto.rate('unhelpful'));
  assert.deepEqual(auto.ratings(),{helpful:1,unhelpful:0});
  assert.ok(!events.includes('forbidden'));
});
test('silence stays active, missing surface pauses with no fallback',async()=>{
  const {frame,tick,auto,events}=setup();
  await tick();frame.quiet=true;
  for(let i=0;i<8;i++)await tick();
  assert.ok(auto.isActive());frame.missing=true;
  for(let i=0;i<5;i++)await tick();
  assert.ok(!auto.isActive());assert.ok(!events.includes('forbidden'));
});
test('own response suppresses earlier question',async()=>{
  const {frame,tick,events,auto}=setup();await tick();
  frame.text+='\nKto zatwierdzi?\nJa zatwierdzę.';
  frame.speakers=[['Anna','Kto zatwierdzi?'],['Iwo','Ja zatwierdzę.']];
  await tick();assert.ok(auto.isActive());assert.ok(!events.some(e=>e.type==='auto.suggestion'));
});
test('a later reply withdraws a visible card and disables its rating',async()=>{
  const {frame,tick,events,auto}=setup();await tick();
  frame.text+='\nRyzyko opóźnienia.';await tick();
  frame.text+='\nSprawdzę.';frame.speakers=[['Iwo','Sprawdzę.']];await tick();
  assert.ok(events.some(e=>e.type==='auto.suggestion.withdrawn'));
  assert.equal(auto.rate('helpful'),false);
});
test('2s without profile requires confirmation and checks for corrections before spending',async()=>{
  let next,requests=0;
  const events=[];
  const frame={ok:true,sourceId:'passive:1:A',capturedAt:100,meetingHint:'meeting012',text:'Start.',restore:{panel:'not_needed'},effects:{clipboard:'untouched'}};
  const auto=createAutoSuggestions({now:()=>100,emit:e=>events.push(e),canRead:()=>true,
    setTimer:fn=>(next=fn,1),clearTimer:()=>{},
    reader:{readPassive:async()=>({...frame}),verify:async()=>({ok:true})},
    generate:async()=>{requests++;return {ok:true,text:'test'}}});
  assert.ok(auto.start({token:'a'.repeat(32),seconds:2,paid:true}));
  await next();frame.text+='\nRyzyko opóźnienia.';await next();
  const offer=events.find(e=>e.type==='auto.offer');
  assert.ok(offer);assert.equal(requests,0);
  frame.text='Start.\nBez zmian.';
  await auto.accept(offer.offerId);
  assert.equal(requests,0);
  assert.ok(events.some(e=>e.type==='auto.offer.rejected'));
});

test('passive-only routing never opens the panel or retries a changed source',async()=>{
  const {readTranscript}=await import('../capture/capture-policy.mjs');
  const reader={capture(){assert.fail('active capture')},takePassive:()=>({ok:false,code:'source_changed'})};
  assert.equal(await readTranscript(reader,{},{mode:'passive'}),null);
  assert.equal((await readTranscript(reader,{},{mode:'prefer'})).code,'source_changed');
});
test('unfinished risk waits for the correction',async()=>{
  const {frame,tick,events}=setup();await tick();
  frame.text+='\nRyzyko opóźnienia,';
  await tick();await tick();
  assert.ok(!events.some(e=>e.type==='auto.suggestion'));
  frame.text+=' brakuje testów.';
  await tick();
  assert.equal(events.filter(e=>e.type==='auto.suggestion').length,1);
});
test('resume establishes a quiet baseline instead of replaying missed questions',async()=>{
  const {frame,tick,events,sleep}=setup();await tick();
  sleep();frame.text+='\nRyzyko opóźnienia.';await tick();
  assert.ok(!events.some(e=>e.type==='auto.suggestion'));
});
test('bounded preview never emits a split emoji',async()=>{
  const {createDeltaEmitter}=await import('../live/manual-hint-service.mjs');
  const events=[];
  const stream=createDeltaEmitter({emit:e=>events.push(e),maxStreamChars:4});
  stream.push({jobId:'test',delta:'abc😀'});
  assert.equal(events[0].delta,'abc');assert.ok(events[0].truncated);stream.stop();
});

test('1000 passive suggestion cycles including a rolling window never invoke active capture or AI',async()=>{
  const {frame,tick,auto,events}=setup();
  const lines=['Start.'];
  for(let i=0;i<1000;i++){
    lines.push('Neutralna wypowiedź numer '+i+'.');
    frame.text=lines.slice(-20).join('\n');
    await tick();
    assert.ok(auto.isActive(),'cycle '+i);
  }
  assert.ok(!events.includes('forbidden'));auto.stop();
});
